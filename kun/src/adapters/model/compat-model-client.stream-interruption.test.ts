import { describe, expect, it, vi } from 'vitest'
import { CompatModelClient } from './compat-model-client.js'
import { gatewaySafeModelChunk } from './gateway-model-privacy.js'
import type { ModelRequest, ModelStreamChunk } from '../../ports/model-client.js'

const request: ModelRequest = {
  threadId: 'thread', turnId: 'turn', model: 'test-model', systemPrompt: 'test',
  prefix: [], history: [], tools: [], abortSignal: new AbortController().signal
}

function interruptedStream(mode: 'read' | 'truncated' | 'idle'): Response {
  const encoder = new TextEncoder()
  let sent = false
  return new Response(new ReadableStream<Uint8Array>({
    pull(controller) {
      if (!sent) {
        sent = true
        controller.enqueue(encoder.encode(
          'data: {"type":"response.output_text.delta","delta":"部分 🐈"}\n\n'
        ))
      } else if (mode === 'read') controller.error(new Error('connection reset'))
      else if (mode === 'truncated') controller.close()
      else return new Promise<void>(() => {})
    }
  }), { status: 200, headers: { 'content-type': 'text/event-stream' } })
}

describe('partial stream delivery', () => {
  it.each([
    ['read', 'stream_read_error'],
    ['truncated', 'stream_truncated'],
    ['idle', 'stream_idle_timeout']
  ] as const)('does not replay visible text after %s failure', async (mode, code) => {
    const fetchImpl = vi.fn(async () => interruptedStream(mode))
    const client = new CompatModelClient({
      baseUrl: 'https://provider.example/v1/responses', apiKey: 'fixture', model: 'test-model',
      endpointFormat: 'responses', streamIdleTimeoutMs: 50,
      retry: { maxAttempts: 5, initialDelayMs: 0, httpStatusCodes: [429, 503] }, fetchImpl
    })
    const chunks: ModelStreamChunk[] = []
    for await (const chunk of client.stream(request)) chunks.push(chunk)
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(chunks.filter((chunk) => chunk.kind === 'assistant_text_delta')).toEqual([
      { kind: 'assistant_text_delta', text: '部分 🐈' }
    ])
    expect(chunks.at(-1)).toMatchObject({ kind: 'error', code,
      failure: { responsePhase: 'interrupted', partialOutput: true, failoverAllowed: false } })
    expect(chunks.some((chunk) => chunk.kind === 'completed' || chunk.kind === 'retrying')).toBe(false)
  })
})

function streamThenReadError(frame: string, message = 'original read failure'): Response {
  const encoder = new TextEncoder()
  let sent = false
  return new Response(new ReadableStream<Uint8Array>({
    pull(controller) {
      if (!sent) {
        sent = true
        controller.enqueue(encoder.encode(frame))
      } else {
        controller.error(new Error(message))
      }
    }
  }), { status: 200, headers: { 'content-type': 'text/event-stream' } })
}

function recoveryClient(fetchImpl: typeof fetch, maxAttempts = 2): CompatModelClient {
  return new CompatModelClient({
    baseUrl: 'https://provider.example/v1/responses', apiKey: 'fixture', model: 'test-model',
    endpointFormat: 'responses',
    retry: { maxAttempts, initialDelayMs: 0, httpStatusCodes: [503] }, fetchImpl
  })
}

async function collect(client: CompatModelClient, modelRequest = request): Promise<ModelStreamChunk[]> {
  const chunks: ModelStreamChunk[] = []
  for await (const chunk of client.stream(modelRequest)) chunks.push(chunk)
  return chunks
}

describe('stream recovery failure boundaries', () => {
  it('stops silently if the turn is aborted while posting a recovery request', async () => {
    const controller = new AbortController()
    const fetchImpl = vi.fn(async () => {
      if (fetchImpl.mock.calls.length === 1) {
        return new Response('', { headers: { 'content-type': 'text/event-stream' } })
      }
      controller.abort()
      throw new Error('cancelled while reconnecting')
    })
    const chunks = await collect(recoveryClient(fetchImpl), { ...request, abortSignal: controller.signal })
    expect(fetchImpl).toHaveBeenCalledTimes(2)
    expect(chunks.some((chunk) => chunk.kind === 'error')).toBe(false)
  })

  it('describes a shared retry budget consumed by HTTP failures without claiming stream retries', async () => {
    const fetchImpl = vi.fn(async () => fetchImpl.mock.calls.length === 1
      ? new Response('unavailable', { status: 503 })
      : new Response('', { headers: { 'content-type': 'text/event-stream' } }))
    const chunks = await collect(recoveryClient(fetchImpl, 1))
    const error = [...chunks].reverse().find((chunk) => chunk.kind === 'error')
    expect(fetchImpl).toHaveBeenCalledTimes(2)
    expect(error?.kind === 'error' ? error.message : '').toContain('all 1 configured request retries were exhausted')
    expect(error?.kind === 'error' ? error.message : '').not.toContain('stream retries')
  })

  it.each(['stream_read_error', 'provider_rejected'])(
    'preserves provider error %s when the transport subsequently fails', async (code) => {
      const fetchImpl = vi.fn(async () => streamThenReadError(
        `data: ${JSON.stringify({ error: { code, message: 'provider rejected request' } })}\n\n`
      ))
      const chunks = await collect(recoveryClient(fetchImpl))
      expect(fetchImpl).toHaveBeenCalledTimes(1)
      expect(chunks.filter((chunk) => chunk.kind === 'retrying')).toEqual([])
      expect(chunks.filter((chunk) => chunk.kind === 'error')).toEqual([
        expect.objectContaining({ kind: 'error', code, message: 'provider rejected request',
          failure: expect.objectContaining({ responseReceived: true }) })
      ])
    }
  )
})


describe('preserving the first interrupted stream failure', () => {
  it('retains a sanitized first cause when a later reconnect fails', async () => {
    const fetchImpl = vi.fn(async () => {
      if (fetchImpl.mock.calls.length === 1) {
        return streamThenReadError(
          'data: {"type":"response.reasoning_summary_text.delta","delta":"plan"}\n\n',
          'original read failure fixture'
        )
      }
      throw new Error('reconnection failed')
    })
    const chunks = await collect(recoveryClient(fetchImpl, 1))
    const error = [...chunks].reverse().find((chunk) => chunk.kind === 'error')
    expect(error).toMatchObject({ kind: 'error', code: 'model_provider_unreachable',
      failure: { firstStreamFailure: { code: 'stream_read_error', message: expect.stringContaining('original read failure') } } })
    expect(JSON.stringify(error)).not.toContain('fixture')
    expect(JSON.stringify(gatewaySafeModelChunk(error!))).not.toContain('original read failure')
  })

  it.each(['bodyless', 'oversized-http', 'invalid-json', 'provider-json'] as const)(
    'retains the initial stream failure if recovery returns %s', async (kind) => {
      const fetchImpl = vi.fn(async () => {
        if (fetchImpl.mock.calls.length === 1) return streamThenReadError(
          'data: {"type":"response.reasoning_summary_text.delta","delta":"plan"}\n\n',
          'original read failure fixture'
        )
        if (kind === 'bodyless') return new Response(null, { status: 204 })
        if (kind === 'oversized-http') return new Response('x'.repeat(1024 * 1024 + 1), { status: 400 })
        const json = kind === 'invalid-json'
          ? '{broken'
          : JSON.stringify({ error: { code: 'provider_rejected', message: 'provider rejected' } })
        return new Response(json, { headers: { 'content-type': 'application/json' } })
      })
      const chunks = await collect(recoveryClient(fetchImpl, 1))
      const error = [...chunks].reverse().find((chunk) => chunk.kind === 'error')
      expect(fetchImpl).toHaveBeenCalledTimes(2)
      expect(error).toMatchObject({ kind: 'error', failure: { firstStreamFailure: {
        code: 'stream_read_error', message: expect.stringContaining('original read failure')
      } } })
      expect(JSON.stringify(error)).not.toContain('fixture')
      expect(JSON.stringify(gatewaySafeModelChunk(error!))).not.toContain('original read failure')
      if (kind === 'provider-json') expect(error).toMatchObject({
        code: 'provider_rejected', message: 'provider rejected'
      })
    }
  )

  it('redacts the configured credential from a terminal partial-stream error', async () => {
    const fetchImpl = vi.fn(async () => streamThenReadError(
      'data: {"type":"response.output_text.delta","delta":"visible"}\n\n',
      'socket reset fixture'
    ))
    const chunks = await collect(recoveryClient(fetchImpl))
    const error = [...chunks].reverse().find((chunk) => chunk.kind === 'error')
    expect(JSON.stringify(error)).toContain('socket reset')
    expect(JSON.stringify(error)).not.toContain('fixture')
  })
})

const overload = {
  type: 'error', code: 'server_is_overloaded', message: 'Please try again later.'
}
const completed = { type: 'response.completed', response: { id: 'r1', status: 'completed' } }
const output = { type: 'response.output_text.delta', delta: 'answer' }

function responsesSse(events: unknown[], retryAfter?: string): Response {
  return new Response(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join(''), {
    headers: { 'content-type': 'text/event-stream', ...(retryAfter ? { 'retry-after': retryAfter } : {}) }
  })
}

describe('in-band Responses HTTP overload', () => {
  it.each([
    overload,
    { error: { code: overload.code, message: overload.message } },
    { type: 'response.failed', response: { status: 'failed', output: [], error: {
      code: overload.code, message: overload.message
    } } }
  ])('replays an explicit pre-output refusal and delivers only the successful attempt', async (refusal) => {
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(responsesSse([
        { type: 'response.created', response: { id: 'r0', status: 'in_progress', output: [] } }, refusal
      ]))
      .mockResolvedValueOnce(responsesSse([output, completed]))
    const chunks = await collect(recoveryClient(fetchImpl))
    expect(fetchImpl).toHaveBeenCalledTimes(2)
    expect(chunks).toEqual([
      expect.objectContaining({ kind: 'retrying', attempt: 1, delayMs: 0 }),
      { kind: 'assistant_text_delta', text: 'answer' },
      { kind: 'completed', stopReason: 'stop' }
    ])
  })

  it('caps repeated overloads at two retries and retains the final provider diagnostic', async () => {
    let attempt = 0
    const fetchImpl = vi.fn(async () => responsesSse([{ ...overload, message: `overloaded ${++attempt}` }]))
    const chunks = await collect(recoveryClient(fetchImpl, 5))
    expect(fetchImpl).toHaveBeenCalledTimes(3)
    expect(chunks.filter(c => c.kind === 'retrying').map(c => c.attempt)).toEqual([1, 2])
    expect(chunks.filter(c => c.kind === 'error')).toEqual([expect.objectContaining({
      code: overload.code, message: 'overloaded 3', failure: expect.objectContaining({
        reason: 'overloaded', providerCode: overload.code,
        firstStreamFailure: { code: overload.code, message: 'overloaded 1' }
      })
    })])
  })

  it('shares the retry budget already spent on HTTP failures', async () => {
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('unavailable', { status: 503 }))
      .mockResolvedValueOnce(responsesSse([overload]))
    const chunks = await collect(recoveryClient(fetchImpl, 1))
    expect(fetchImpl).toHaveBeenCalledTimes(2)
    expect(chunks.filter(c => c.kind === 'retrying')).toHaveLength(1)
    expect(chunks.find(c => c.kind === 'error')).toMatchObject({ code: overload.code })
  })

  it.each([
    ['text', [output]],
    ['reasoning', [{ type: 'response.reasoning_summary_text.delta', delta: 'plan' }]],
    ['server tool', [{ type: 'response.output_item.added', item: { type: 'web_search_call' } }]],
    ['opaque reasoning', [{ type: 'response.output_item.done', item: { type: 'reasoning', encrypted_content: 'fixture' } }]],
    ['generated media', [{ type: 'response.output_item.done', item: { type: 'image_generation_call', result: 'AA==' } }]],
    ['already completed', [completed]],
    ['unrecognized state', [{ type: 'response.future_event' }]],
    ['nonempty failed-response snapshot', [{
      type: 'response.failed', response: { status: 'failed', output: [{ type: 'web_search_call' }] }
    }]],
    ['an earlier provider error', [{ type: 'error', code: 'invalid_request', message: 'no' }]]
  ] as const)('does not replay or permit route failover after %s', async (_name, before) => {
    const fetchImpl = vi.fn(async () => responsesSse([...before, overload]))
    const chunks = await collect(recoveryClient(fetchImpl), { ...request, failover: { alternatives: 1 } })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(chunks.some(c => c.kind === 'retrying')).toBe(false)
    expect(chunks.find(c => c.kind === 'error' && c.code === overload.code)).toMatchObject({
      failure: { failoverAllowed: false }
    })
  })

  it('does not release a duplicate tool call after a terminal frame followed by overload', async () => {
    const fetchImpl = vi.fn(async () => responsesSse([
      { ...completed, response: { ...completed.response, output: [
        { type: 'function_call', id: 'fc1', call_id: 'c1', name: 'read', arguments: '{}' }
      ] } },
      overload
    ]))
    const chunks = await collect(recoveryClient(fetchImpl))
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(chunks.filter(c => c.kind === 'tool_call_complete')).toEqual([
      expect.objectContaining({ callId: 'c1', toolName: 'read' })
    ])
    expect(chunks.find(c => c.kind === 'error')).toMatchObject({ code: overload.code })
  })

  it.each([['gpt-6.2-sol', 2], ['gpt-5.4', 1]] as const)(
    'on explicit Codex HTTP, only retries %s when no hosted tools are advertised', async (model, attempts) => {
      const fetchImpl = vi.fn<typeof fetch>()
        .mockResolvedValueOnce(responsesSse([overload]))
        .mockResolvedValueOnce(responsesSse([output, completed]))
      const client = new CompatModelClient({
        baseUrl: 'https://chatgpt.com/backend-api/codex/responses', apiKey: 'fixture', model,
        endpointFormat: 'custom_endpoint', codexTransport: 'http',
        retry: { maxAttempts: 2, initialDelayMs: 0, httpStatusCodes: [503] }, fetchImpl
      })
      const chunks = await collect(client, { ...request, model })
      const sent = JSON.parse(String(fetchImpl.mock.calls[0]?.[1]?.body))
      expect(fetchImpl).toHaveBeenCalledTimes(attempts)
      if (attempts === 1) {
        expect(sent.tools).toContainEqual({ type: 'image_generation' })
        expect(chunks.find(c => c.kind === 'error')).toMatchObject({ code: overload.code })
      } else {
        expect(sent.tools).toBeUndefined()
        expect(chunks.at(-1)).toEqual({ kind: 'completed', stopReason: 'stop' })
      }
    }
  )

  it('does not replay when the replacement stream ends ambiguously', async () => {
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(responsesSse([overload]))
      .mockResolvedValueOnce(responsesSse([]))
    const chunks = await collect(recoveryClient(fetchImpl, 5))
    expect(fetchImpl).toHaveBeenCalledTimes(2)
    expect(chunks.find(c => c.kind === 'error')).toMatchObject({ code: 'stream_truncated', failure: {
      failoverAllowed: false, firstStreamFailure: { code: overload.code }
    } })
  })

  it('does not replay an error whose message merely mentions overload', async () => {
    const fetchImpl = vi.fn(async () => responsesSse([{
      type: 'response.failed', response: { error: { code: 'provider_rejected', message: 'server_is_overloaded' } }
    }]))
    const chunks = await collect(recoveryClient(fetchImpl))
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(chunks.find(c => c.kind === 'error')).toMatchObject({ code: 'provider_rejected' })
  })

  it.each([[0, undefined], [5, 0]] as const)('honors disabled retries (configured %s, request %s)', async (config, limit) => {
    const fetchImpl = vi.fn(async () => responsesSse([overload]))
    const chunks = await collect(recoveryClient(fetchImpl, config), {
      ...request, maxRetryAttempts: limit, failover: { alternatives: 1 }
    })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(chunks.find(c => c.kind === 'error')).toMatchObject({ code: overload.code,
      failure: { failoverAllowed: false } })
  })

  it('cancels the refused stream before opening the replacement request', async () => {
    const cancel = vi.fn()
    const refused = new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(overload)}\n\n`))
      },
      cancel
    }), { headers: { 'content-type': 'text/event-stream' } })
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(refused)
      .mockImplementationOnce(async () => {
        expect(cancel).toHaveBeenCalledTimes(1)
        return responsesSse([output, completed])
      })
    const chunks = await collect(recoveryClient(fetchImpl))
    expect(fetchImpl).toHaveBeenCalledTimes(2)
    expect(chunks.at(-1)).toEqual({ kind: 'completed', stopReason: 'stop' })
  })

  it('aborts during Retry-After without resubmitting', async () => {
    const controller = new AbortController()
    const fetchImpl = vi.fn(async () => responsesSse([overload], '2'))
    const stream = recoveryClient(fetchImpl).stream({ ...request, abortSignal: controller.signal })[Symbol.asyncIterator]()
    expect(await stream.next()).toMatchObject({ value: { kind: 'retrying', delayMs: 2_000 } })
    const waiting = stream.next()
    controller.abort()
    expect(await waiting).toMatchObject({ done: true })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('does not retry when Retry-After exceeds the remaining request deadline', async () => {
    const fetchImpl = vi.fn(async () => responsesSse([overload], '30'))
    const chunks = await collect(recoveryClient(fetchImpl), { ...request, deadlineAt: Date.now() + 5_000 })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(chunks).toEqual([expect.objectContaining({ kind: 'error', code: overload.code })])
  })

  it('allows one same-target retry before yielding to an alternative', async () => {
    const fetchImpl = vi.fn(async () => responsesSse([overload]))
    const chunks = await collect(recoveryClient(fetchImpl, 5), { ...request, failover: { alternatives: 1 } })
    expect(fetchImpl).toHaveBeenCalledTimes(2)
    expect(chunks.filter(c => c.kind === 'retrying')).toEqual([
      expect.objectContaining({ attempt: 1, maxAttempts: 1 })
    ])
    expect(chunks.find(c => c.kind === 'error')).toMatchObject({ code: overload.code,
      failure: { failoverAllowed: true, reason: 'overloaded' } })
  })

  it('prefers an alternative over violating a long Retry-After', async () => {
    const fetchImpl = vi.fn(async () => responsesSse([overload], '30'))
    const chunks = await collect(recoveryClient(fetchImpl), { ...request, failover: { alternatives: 1 } })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(chunks).toEqual([expect.objectContaining({ kind: 'error', code: overload.code,
      failure: expect.objectContaining({ failoverAllowed: true, retryAfterMs: 30_000 }) })])
  })
})

class AnomalousStreamClient extends CompatModelClient {
  constructor(private readonly scriptedChunks: ModelStreamChunk[], fetchImpl: typeof fetch) {
    super({
      baseUrl: 'https://provider.example/v1/responses', apiKey: 'fixture', model: 'test-model',
      endpointFormat: 'responses',
      retry: { maxAttempts: 2, initialDelayMs: 0, httpStatusCodes: [] }, fetchImpl
    })
  }

  protected override async *streamSse(): AsyncIterable<ModelStreamChunk> {
    yield* this.scriptedChunks
  }
}

describe('anomalous terminal ordering', () => {
  it.each(['usage', 'completed'] as const)(
    'does not retry committed tool/media or report success when %s precedes an error',
    async (boundary) => {
      const fetchImpl = vi.fn(async () => new Response('', { headers: { 'content-type': 'text/event-stream' } }))
      const tool: ModelStreamChunk = { kind: 'tool_call_complete', callId: 'call_1', toolName: 'edit', arguments: {} }
      const image: ModelStreamChunk = { kind: 'image_generation_complete', imageBase64: 'aW1hZ2U=', mimeType: 'image/png' }
      const marker: ModelStreamChunk = boundary === 'usage'
        ? { kind: 'usage', usage: { promptTokens: 0, completionTokens: 1, totalTokens: 1, cacheHitRate: null, turns: 1 } }
        : { kind: 'completed', stopReason: 'stop' }
      const error: ModelStreamChunk = { kind: 'error', code: 'stream_read_error', message: 'late read error',
        failure: { category: 'network', failoverAllowed: true, responsePhase: 'interrupted' } }
      const chunks = await collect(new AnomalousStreamClient([tool, image, marker, error], fetchImpl))
      expect(fetchImpl).toHaveBeenCalledTimes(1)
      expect(chunks.filter((chunk) => chunk.kind === 'tool_call_complete')).toEqual([tool])
      expect(chunks.filter((chunk) => chunk.kind === 'image_generation_complete')).toEqual([image])
      expect(chunks.some((chunk) => chunk.kind === 'completed' || chunk.kind === 'retrying')).toBe(false)
      expect(chunks.at(-1)).toMatchObject({ kind: 'error', code: 'stream_read_error',
        failure: { failoverAllowed: false } })
    }
  )
})
