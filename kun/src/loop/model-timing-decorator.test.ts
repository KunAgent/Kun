import { describe, expect, it } from 'vitest'
import type { ModelClient, ModelStreamChunk } from '../ports/model-client.js'
import { emptyUsageSnapshot } from '../contracts/usage.js'
import { CompatModelClient } from '../adapters/model/compat-model-client.js'
import { normalizeCompatUsage } from '../adapters/model/compat-usage-normalizer.js'
import { UsageService } from '../services/usage-service-core.js'
import { LOCAL_MODEL_GATEWAY_PROVIDER_ID } from '../contracts/model-route-pool.js'
import { isPoolAliasActingRoute } from './model-step-preparation-helpers.js'
import { timeModelStream, withModelTiming } from './model-timing-decorator.js'

class FakeRoutedClient implements ModelClient {
  readonly provider = 'route-pool'
  constructor(
    private readonly chunks: ModelStreamChunk[],
    private readonly clock: { value: number }
  ) {}
  get model(): string { return 'alias-model' }
  selectsRouteTargetDuringStream(): boolean { return true }
  routePools(): Array<{ id: string }> { return [{ id: 'pool-1' }] }
  async *stream(): AsyncIterable<ModelStreamChunk> {
    for (const chunk of this.chunks) {
      this.clock.value += 250
      yield chunk
    }
  }
}

function makeClient(chunks: ModelStreamChunk[], clock: { value: number }): ModelClient {
  return {
    provider: 'test',
    model: 'test-model',
    async *stream() {
      for (const chunk of chunks) {
        // Simulate network/provider latency so the decorator observes
        // non-zero TTFT and generation durations.
        clock.value += 250
        yield chunk
      }
    }
  }
}

const usageChunk = (completionTokens = 10): ModelStreamChunk => ({
  kind: 'usage',
  usage: { ...emptyUsageSnapshot(), completionTokens, totalTokens: completionTokens }
})

async function drain(stream: AsyncIterable<ModelStreamChunk>): Promise<ModelStreamChunk[]> {
  const out: ModelStreamChunk[] = []
  for await (const chunk of stream) out.push(chunk)
  return out
}

describe('withModelTiming', () => {
  it('attaches TTFT and generation duration to the usage chunk of a text stream', async () => {
    const clock = { value: 0 }
    const client = withModelTiming(makeClient([
      { kind: 'assistant_text_delta', text: 'a' },
      { kind: 'assistant_text_delta', text: 'b' },
      usageChunk(),
      { kind: 'completed', stopReason: 'stop' }
    ], clock), { now: () => clock.value })

    const chunks = await drain(client.stream({
      threadId: 't', turnId: 'turn', model: 'm', prefix: [], history: [],
      tools: [], abortSignal: new AbortController().signal
    }))
    const usage = chunks.find((chunk) => chunk.kind === 'usage')
    expect(usage).toBeDefined()
    if (usage && usage.kind === 'usage') {
      // First text chunk arrived at 250ms; usage at 750ms.
      expect(usage.usage.requestTtftMs).toBe(250)
      expect(usage.usage.requestGenerationMs).toBe(500)
    }
  })

  it('falls back to the first tool chunk for pure tool-call rounds', async () => {
    const clock = { value: 0 }
    const client = withModelTiming(makeClient([
      { kind: 'tool_call_complete', callId: 'call_1', toolName: 'read', arguments: {} },
      usageChunk(5),
      { kind: 'completed', stopReason: 'tool_calls' }
    ], clock), { now: () => clock.value })

    const chunks = await drain(client.stream({
      threadId: 't', turnId: 'turn', model: 'm', prefix: [], history: [],
      tools: [], abortSignal: new AbortController().signal
    }))
    const usage = chunks.find((chunk) => chunk.kind === 'usage')
    if (usage && usage.kind === 'usage') {
      expect(usage.usage.requestTtftMs).toBe(250)
      expect(usage.usage.requestGenerationMs).toBe(250)
    }
  })

  it('passes streams without a usage chunk through unchanged', async () => {
    const clock = { value: 0 }
    const client = withModelTiming(makeClient([
      { kind: 'assistant_text_delta', text: 'hello' },
      { kind: 'completed', stopReason: 'stop' }
    ], clock), { now: () => clock.value })

    const chunks = await drain(client.stream({
      threadId: 't', turnId: 'turn', model: 'm', prefix: [], history: [],
      tools: [], abortSignal: new AbortController().signal
    }))
    expect(chunks).toEqual([
      { kind: 'assistant_text_delta', text: 'hello' },
      { kind: 'completed', stopReason: 'stop' }
    ])
  })

  it('does not time a stream that errors before any content chunk', async () => {
    const clock = { value: 0 }
    const client = withModelTiming(makeClient([
      { kind: 'error', message: 'boom' }
    ], clock), { now: () => clock.value })

    const chunks = await drain(client.stream({
      threadId: 't', turnId: 'turn', model: 'm', prefix: [], history: [],
      tools: [], abortSignal: new AbortController().signal
    }))
    expect(chunks).toEqual([{ kind: 'error', message: 'boom' }])
  })

  it('preserves chunk metadata such as route identity', async () => {
    const clock = { value: 0 }
    const route = { routePoolId: 'p', targetId: 'x', providerId: 'prov', modelId: 'm', requestedModelId: 'alias' }
    const client = withModelTiming(makeClient([
      { kind: 'assistant_text_delta', text: 'a' },
      { ...usageChunk(), route }
    ], clock), { now: () => clock.value })

    const chunks = await drain(client.stream({
      threadId: 't', turnId: 'turn', model: 'm', prefix: [], history: [],
      tools: [], abortSignal: new AbortController().signal
    }))
    const usage = chunks.find((chunk) => chunk.kind === 'usage')
    expect(usage?.route).toEqual({ routePoolId: 'p', targetId: 'x', providerId: 'prov', modelId: 'm', requestedModelId: 'alias' })
  })

  it('preserves prototype methods, accessors, and the timing wrapper on class-based clients', async () => {
    const clock = { value: 0 }
    const client = withModelTiming(new FakeRoutedClient([
      { kind: 'assistant_text_delta', text: 'a' },
      usageChunk(),
      { kind: 'completed', stopReason: 'stop' }
    ], clock), { now: () => clock.value })

    // Regression for route pools frozen under their public alias: object
    // spread dropped every prototype member, so these probes vanished.
    expect(client.selectsRouteTargetDuringStream?.({ model: 'alias-model', providerId: LOCAL_MODEL_GATEWAY_PROVIDER_ID })).toBe(true)
    expect(client.model).toBe('alias-model')
    expect(client.provider).toBe('route-pool')
    expect((client as unknown as FakeRoutedClient).routePools()).toEqual([{ id: 'pool-1' }])

    const chunks = await drain(client.stream({
      threadId: 't', turnId: 'turn', model: 'alias-model', prefix: [], history: [],
      tools: [], abortSignal: new AbortController().signal
    }))
    const usage = chunks.find((chunk) => chunk.kind === 'usage')
    if (usage && usage.kind === 'usage') {
      expect(usage.usage.requestTtftMs).toBe(250)
      expect(usage.usage.requestGenerationMs).toBe(250)
    }
  })
})

describe('isPoolAliasActingRoute', () => {
  const target = {
    routePoolId: 'pool-1',
    targetId: 'target-2',
    providerId: 'kimi',
    modelId: 'kimi-k3',
    requestedModelId: 'kk'
  }

  it('accepts a local-gateway alias resolving to a pool target', () => {
    expect(isPoolAliasActingRoute(
      { model: 'kk', providerId: LOCAL_MODEL_GATEWAY_PROVIDER_ID },
      target
    )).toBe(true)
  })

  it('accepts a route-pool provider alias resolving to its own pool target', () => {
    expect(isPoolAliasActingRoute(
      { model: 'kk', providerId: 'Route-Pool:pool-1' },
      target
    )).toBe(true)
  })

  it('rejects a concrete frozen route, another pool, or a different alias', () => {
    expect(isPoolAliasActingRoute({ model: 'kimi-k3', providerId: 'kimi' }, target)).toBe(false)
    expect(isPoolAliasActingRoute({ model: 'kk', providerId: 'route-pool:other' }, target)).toBe(false)
    expect(isPoolAliasActingRoute({ model: 'other-alias', providerId: LOCAL_MODEL_GATEWAY_PROVIDER_ID }, target)).toBe(false)
  })
})

describe('stream generation speed', () => {
  function response(output: number, reasoning: number): ModelStreamChunk {
    return {
      kind: 'usage',
      usage: normalizeCompatUsage({
        providerBaseUrl: 'https://chatgpt.com/backend-api/codex', model: 'gpt-test',
        usage: {
          input_tokens: 39_500 - output, output_tokens: output,
          output_tokens_details: { reasoning_tokens: reasoning }
        }
      })
    }
  }

  it('does not divide hidden reasoning and replayed tools by the text stream duration', async () => {
    const service = new UsageService()
    let now = 0
    async function* request(toolOnly: boolean): AsyncIterable<ModelStreamChunk> {
      now += 19_800
      if (toolOnly) {
        // The compatibility client replays a synthetic delta and completion at the end.
        yield { kind: 'tool_call_delta', callId: 'c', argumentsDelta: '{}' }
        yield { kind: 'tool_call_complete', callId: 'c', toolName: 'read', arguments: {} }
        yield response(1_200, 1_100)
      } else {
        yield { kind: 'assistant_text_delta', text: 'first' }
        now += 3_000
        yield { kind: 'assistant_text_delta', text: 'last' }
        yield response(2_015, 1_805)
      }
    }
    for (let i = 0; i < 4; i++) {
      for await (const chunk of timeModelStream(request(i > 0), () => now)) {
        if (chunk.kind === 'usage') service.record('t', chunk.usage, undefined, 'turn')
      }
    }
    // Previously (2015 + 3 * 1200) / 3 = 1871.7 tok/s. Only 210 tokens were timed.
    expect(service.forThread('t')).toMatchObject({
      totalTokens: 158_000, completionTokens: 5_615, turns: 4, avgTtftMs: 19_800, avgTokensPerSecond: 70
    })
    expect(service.turnModelTiming('t', 'turn')).toEqual({ avgTtftMs: 19_800, avgTokensPerSecond: 70 })
  })

  it('times the answer separately from a reasoning summary without changing TTFT', async () => {
    const clock = { value: 0 }
    const client = withModelTiming(makeClient([
      { kind: 'assistant_reasoning_delta', text: 'summary' },
      { kind: 'assistant_text_delta', text: 'start' },
      { kind: 'assistant_text_delta', text: 'end' },
      response(1_030, 1_000)
    ], clock), { now: () => clock.value })
    const chunks = await drain(client.stream({} as never))
    const result = chunks.find(chunk => chunk.kind === 'usage')
    expect(result?.usage).toMatchObject({
      completionTokens: 1_030, reasoningTokens: 1_000, requestTtftMs: 250,
      requestGenerationMs: 500, requestGenerationTokens: 30
    })
  })

  it('does not turn a single buffered output or a millisecond burst into a speed', async () => {
    for (const span of [0, 1]) {
      let now = 0
      async function* stream(): AsyncIterable<ModelStreamChunk> {
        now += 2_000
        yield { kind: 'assistant_text_delta', text: 'buffered' }
        if (span) {
          now += span
          yield { kind: 'assistant_text_delta', text: 'tail' }
        }
        now += 500 // waiting for the usage trailer is not proof of streaming
        yield usageChunk(1_000)
      }
      const chunks = await drain(timeModelStream(stream(), () => now))
      const result = chunks.find(chunk => chunk.kind === 'usage')!
      const snapshot = new UsageService().record('t', result.usage, undefined, 'turn')
      expect(snapshot).toMatchObject({
        completionTokens: 1_000, avgTtftMs: 2_000, avgTokensPerSecond: null, turnAvgTokensPerSecond: null
      })
    }
  })

  it('ignores multi-tool replay bursts separated by consumer persistence delays', async () => {
    let now = 0
    async function* replayedTools(): AsyncIterable<ModelStreamChunk> {
      now += 15_000
      yield { kind: 'tool_call_delta', callId: 'c1', toolName: 'edit', argumentsDelta: '{"a":1}' }
      yield { kind: 'tool_call_complete', callId: 'c1', toolName: 'edit', arguments: { a: 1 } }
      // Simulate async persistence between drained tool calls.
      now += 150
      yield { kind: 'tool_call_delta', callId: 'c2', toolName: 'edit', argumentsDelta: '{"b":2}' }
      yield { kind: 'tool_call_complete', callId: 'c2', toolName: 'edit', arguments: { b: 2 } }
      now += 150
      yield { kind: 'tool_call_delta', callId: 'c3', toolName: 'edit', argumentsDelta: '{"c":3}' }
      yield { kind: 'tool_call_complete', callId: 'c3', toolName: 'edit', arguments: { c: 3 } }
      yield response(1_500, 500)
    }
    const chunks = await drain(timeModelStream(replayedTools(), () => now))
    const usage = chunks.find(chunk => chunk.kind === 'usage')!
    const snapshot = new UsageService().record('t', usage.usage, undefined, 'turn')
    expect(usage.usage.requestGenerationTokens).toBe(0)
    expect(snapshot).toMatchObject({
      completionTokens: 1_500, avgTtftMs: 15_000, avgTokensPerSecond: null, turnAvgTokensPerSecond: null
    })
  })

  it('times a live-streamed tool call when the same call receives deltas over time', async () => {
    let now = 0
    async function* liveTool(): AsyncIterable<ModelStreamChunk> {
      now += 1_000
      yield { kind: 'tool_call_delta', callId: 'c1', toolName: 'write', argumentsDelta: '{"path":' }
      now += 1_000
      yield { kind: 'tool_call_delta', callId: 'c1', toolName: 'write', argumentsDelta: '"a.ts"}' }
      yield { kind: 'tool_call_complete', callId: 'c1', toolName: 'write', arguments: { path: 'a.ts' } }
      yield response(1_080, 1_000)
    }
    const chunks = await drain(timeModelStream(liveTool(), () => now))
    const usage = chunks.find(chunk => chunk.kind === 'usage')!
    const snapshot = new UsageService().record('t', usage.usage, undefined, 'turn')
    expect(snapshot).toMatchObject({
      completionTokens: 1_080, avgTtftMs: 1_000, avgTokensPerSecond: 80, turnAvgTokensPerSecond: 80
    })
  })

  it('resets per-attempt content markers on retry and route switch', async () => {
    for (const resetChunk of [
      { kind: 'retrying', attempt: 1, maxAttempts: 2, delayMs: 500 } as const,
      {
        kind: 'route_switching',
        from: { providerId: 'p1', modelId: 'm1' },
        to: { providerId: 'p2', modelId: 'm2' }
      } as const
    ]) {
      let now = 0
      async function* stream(): AsyncIterable<ModelStreamChunk> {
        now += 500
        yield { kind: 'assistant_reasoning_delta', text: 'abandoned thought' }
        now += 1_500
        yield resetChunk
        now += 1_000
        // Winning attempt returns a single buffered text frame; must not use pre-retry reasoning as start.
        yield { kind: 'assistant_text_delta', text: 'buffered answer' }
        yield usageChunk(600)
      }
      const chunks = await drain(timeModelStream(stream(), () => now))
      const usage = chunks.find(chunk => chunk.kind === 'usage')!
      expect(usage.usage.requestTtftMs).toBe(3_000)
      expect(usage.usage.requestGenerationTokens).toBe(0)
    }
  })

  it('produces accurate TPS end-to-end through CompatModelClient Responses SSE and replay buffer', async () => {
    let now = 0
    const encoder = new TextEncoder()
    const sse = (frames: Array<{ delayMs: number; payload: unknown }>): Response => {
      let index = 0
      const body = new ReadableStream<Uint8Array>({
        pull(controller) {
          if (index >= frames.length) {
            controller.close()
            return
          }
          const next = frames[index++]!
          now += next.delayMs
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(next.payload)}\n\n`))
        }
      }, { highWaterMark: 0 })
      return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } })
    }
    let call = 0
    const fetchImpl = (async () => {
      call += 1
      if (call === 1) {
        return sse([
          { delayMs: 19_800, payload: { type: 'response.output_text.delta', item_id: 'msg_1', output_index: 0, content_index: 0, delta: 'Visible ' } },
          { delayMs: 3_000, payload: { type: 'response.output_text.delta', item_id: 'msg_1', output_index: 0, content_index: 0, delta: 'answer.' } },
          {
            delayMs: 0,
            payload: {
              type: 'response.completed',
              response: {
                id: 'resp_1', status: 'completed', output: [],
                usage: { input_tokens: 37_485, output_tokens: 2_015, output_tokens_details: { reasoning_tokens: 1_805 } }
              }
            }
          }
        ])
      }
      return sse([
        { delayMs: 19_000, payload: { type: 'response.output_item.added', output_index: 0, item: { type: 'function_call', id: `fc_${call}`, call_id: `call_${call}`, name: 'read' } } },
        { delayMs: 400, payload: { type: 'response.function_call_arguments.delta', item_id: `fc_${call}`, call_id: `call_${call}`, output_index: 0, delta: '{"path":' } },
        { delayMs: 400, payload: { type: 'response.function_call_arguments.delta', item_id: `fc_${call}`, call_id: `call_${call}`, output_index: 0, delta: '"a.ts"}' } },
        { delayMs: 0, payload: { type: 'response.output_item.done', output_index: 0, item: { type: 'function_call', id: `fc_${call}`, call_id: `call_${call}`, name: 'read', arguments: '{"path":"a.ts"}' } } },
        {
          delayMs: 0,
          payload: {
            type: 'response.completed',
            response: {
              id: `resp_${call}`, status: 'completed', output: [],
              usage: { input_tokens: 38_300, output_tokens: 1_200, output_tokens_details: { reasoning_tokens: 1_100 } }
            }
          }
        }
      ])
    }) as unknown as typeof fetch

    const client = withModelTiming(new CompatModelClient({
      baseUrl: 'https://chatgpt.com/backend-api/codex',
      apiKey: 'sk-test',
      model: 'gpt-test',
      endpointFormat: 'responses',
      fetchImpl
    }), { now: () => now })
    const service = new UsageService()
    for (let i = 0; i < 4; i++) {
      for await (const chunk of client.stream({
        threadId: 't', turnId: 'turn', model: 'gpt-test', prefix: [], history: [],
        tools: [], abortSignal: new AbortController().signal
      })) {
        if (chunk.kind === 'usage') service.record('t', chunk.usage, undefined, 'turn')
      }
    }
    expect(service.forThread('t')).toMatchObject({
      totalTokens: 158_000,
      completionTokens: 5_615,
      reasoningTokens: 5_105,
      turns: 4,
      avgTtftMs: 19_800,
      avgTokensPerSecond: 70
    })
    expect(service.turnModelTiming('t', 'turn')).toEqual({ avgTtftMs: 19_800, avgTokensPerSecond: 70 })
  })
})

describe('timeModelStream', () => {
  it('stamps the usage chunk with the same TTFT and generation time as the wrapped client', async () => {
    const clock = { value: 0 }
    const source = makeClient([
      { kind: 'assistant_text_delta', text: 'hi' },
      usageChunk(40),
      { kind: 'completed', stopReason: 'stop' }
    ], clock).stream({} as never)
    const seen: ModelStreamChunk[] = []
    for await (const chunk of timeModelStream(source, () => clock.value)) seen.push(chunk)
    const usage = seen.find((chunk) => chunk.kind === 'usage')
    expect(usage && usage.kind === 'usage' && usage.usage).toMatchObject({
      completionTokens: 40, requestTtftMs: 250, requestGenerationMs: 250
    })
  })

  it('passes return() straight to a provider that is still waiting, instead of queueing it behind next()', async () => {
    let returned = 0
    const hanging: AsyncIterable<ModelStreamChunk> = {
      [Symbol.asyncIterator]: () => ({
        next: () => new Promise<IteratorResult<ModelStreamChunk>>(() => undefined),
        return: async () => { returned += 1; return { done: true, value: undefined } }
      })
    }
    const iterator = timeModelStream(hanging)[Symbol.asyncIterator]()
    void iterator.next()
    await iterator.return!()
    expect(returned).toBe(1)
  })
})
