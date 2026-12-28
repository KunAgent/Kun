import { once } from 'node:events'
import { createServer } from 'node:http'
import { CodexTransport } from './codex-transport.js'
import { zstdDecompressSync } from 'node:zlib'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WebSocketServer, type WebSocket } from 'ws'
import { makeAssistantTextItem, makeToolCallItem, makeToolResultItem, makeUserItem } from '../../domain/item.js'
import { createImmutablePrefix } from '../../cache/immutable-prefix.js'
import { composeModelRequest } from '../../loop/model-request-composer.js'
import { kunAgentTransfer, kunUltraMode } from '../../ports/model-client.js'
import type { ModelRequest, ModelStreamChunk } from '../../ports/model-client.js'
import { bootstrapThread, makeHarness } from '../../../tests/loop-test-harness.js'
import { LocalToolHost } from '../tool/local-tool-host.js'
import { ContextCompactor } from '../../loop/context-compactor.js'
import { LlmDebugRecorder } from '../../services/llm-debug-recorder.js'
import { TrajectoryQueryService } from '../../services/trajectory-query-service.js'
import type { SessionStore } from '../../ports/session-store.js'
import { CompatModelClient, type CompatModelClientConfig } from './compat-model-client.js'
import { buildModelClientRouterInput } from '../../server/runtime-factory-model.js'
import { MultiProviderModelClient } from './multi-provider-model-client.js'
import * as wire from './codex-socket.js'
import * as proxy from './proxy-fetch.js'
import { codexCliRequestHeaders } from './provider-cli-identity.js'

const endpoint = 'https://chatgpt.com/backend-api/codex/responses'
const realOpen = wire.openCodexSocket
const servers: WebSocketServer[] = []
const ids = { threadId: 'thread', turnId: 'turn' }
const config: CompatModelClientConfig = {
  baseUrl: endpoint, model: 'gpt-6.2-sol', apiKey: 'fixture-secret', authType: 'oauth',
  headers: codexCliRequestHeaders({ accountId: 'fixture-account', sessionId: 'fixture-session' }),
  presetSource: 'codex', endpointFormat: 'custom_endpoint', codexTransport: 'websocket',
  retry: { maxAttempts: 0 }
}
const tool = { name: 'read', description: 'Read', inputSchema: { type: 'object' } }
const user = makeUserItem({ ...ids, id: 'user', text: 'stable history '.repeat(1000) })
const request = (step = 0, images = false, commentary = true): ModelRequest => {
  const history = [user]
  for (let n = 0; n < step; n++) {
    const fields = { ...ids, callId: 'c' + n, toolName: 'read' }
    if (commentary) history.push(makeAssistantTextItem({ ...ids, id: 'text' + n, text: 'reading', status: 'completed' }))
    history.push(makeToolCallItem({ ...fields, id: 'tool' + n, arguments: { n }, status: 'completed' }))
    history.push(makeToolResultItem({ ...fields, id: 'out' + n, output: images
      ? { kind: 'image', mime_type: 'image/png', data_base64: Buffer.from('fixture' + n).toString('base64') }
      : 'answer ' + n }))
  }
  return {
    ...composeModelRequest({
      ...ids, model: config.model, history, tools: [tool], immutablePrefix: createImmutablePrefix({ systemPrompt: 'system' }),
      contextInstructions: [], attachments: { imageAttachments: [], textFallbacks: [], documents: [] },
      promptCachePartition: 'stable', signal: new AbortController().signal
    }).request,
    [kunAgentTransfer]: () => undefined, trace: { roundId: 'round' + step, purpose: 'assistant', step }
  }
}
function output(n: number) {
  return { type: 'function_call', id: 'fc' + n, name: 'read', arguments: JSON.stringify({ n }), call_id: 'c' + n, status: 'completed' }
}
function frames(n: number, commentary = true) {
  return [
    { type: 'response.created', response: { id: 'r' + n } },
    ...(commentary ? [{ type: 'response.output_item.done', output_index: 0, item: {
      type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'reading' }]
    } }] : []),
    { type: 'response.output_item.done', output_index: commentary ? 1 : 0, item: output(n) },
    { type: 'response.completed', response: { id: 'r' + n, status: 'completed', output: [],
      usage: { input_tokens: 500, output_tokens: 12, total_tokens: 512, input_tokens_details: { cached_tokens: 400 } } } }
  ]
}
function respond(ws: WebSocket, n: number) {
  for (const frame of frames(n)) ws.send(JSON.stringify(frame))
}
function httpStub() {
  const bodies: Record<string, unknown>[] = []
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
    const n = bodies.length
    bodies.push(JSON.parse(String(init.body)))
    return new Response(frames(n).map(f => 'data: ' + JSON.stringify(f) + '\n\n').join(''),
      { headers: { 'content-type': 'text/event-stream' } })
  }))
  return bodies
}
async function server(handler: (ws: WebSocket, n: number) => void = respond) {
  const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 })
  servers.push(wss)
  await once(wss, 'listening')
  const address = wss.address()
  if (!address || typeof address === 'string') throw new Error('missing fixture port')
  const frames: Array<Record<string, unknown>> = []
  const headers: Array<Record<string, unknown>> = []
  wss.on('connection', (ws, req) => {
    headers.push(req.headers)
    ws.on('message', data => {
      frames.push(JSON.parse(data.toString()))
      handler(ws, frames.length - 1)
    })
  })
  const open = vi.spyOn(wire, 'openCodexSocket').mockImplementation((url, ...args) => {
    expect(url).toBe('wss://chatgpt.com/backend-api/codex/responses')
    return realOpen('ws://127.0.0.1:' + address.port, ...args)
  })
  return { frames, headers, open }
}
async function run(client: Pick<CompatModelClient, 'stream'>, input: ModelRequest) {
  const result: ModelStreamChunk[] = []
  for await (const chunk of client.stream(input)) result.push(chunk)
  return result
}
afterEach(async () => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  for (const s of servers.splice(0)) {
    for (const socket of s.clients) socket.terminate()
    await new Promise<void>(resolve => s.close(() => resolve()))
  }
})

describe('Kun ChatGPT subscription transport', () => {
  it('observes on request with byte-identical HTTP bodies and no extra generation', async () => {
    const open = vi.spyOn(wire, 'openCodexSocket').mockRejectedValue(new Error('unexpected connection'))
    const recorder = new LlmDebugRecorder({ shouldCapture: () => false })
    const http = httpStub()
    const client = new CompatModelClient({ ...config, codexTransport: 'observe', debugSink: recorder })
    await run(client, request())
    await run(client, request(1))
    const baseline = httpStub()
    const plain = new CompatModelClient({ ...config, codexTransport: 'http' })
    await run(plain, request())
    await run(plain, request(1))
    expect(http.map(x => JSON.stringify(x))).toEqual(baseline.map(x => JSON.stringify(x)))
    expect(http).toHaveLength(2)
    expect(open).not.toHaveBeenCalled()
    const record = recorder.snapshot()[0].exchanges[0]
    expect(record.codexTransfer).toMatchObject({ strategy: 'observe', reason: 'append' })
    expect(record.codexTransfer!.incrementalBytes).toBeLessThan(record.codexTransfer!.fullBytes)
    expect(record.request?.body.text).toBe('')
    expect(JSON.stringify(record.codexTransfer)).not.toContain('fixture-secret')
    const query = new TrajectoryQueryService(recorder, { loadItems: async () => [] } as unknown as SessionStore)
    expect(await query.detail(ids.threadId, 'request:' + record.id, 'timing')).toMatchObject({
      state: 'available', content: { codexTransfer: { strategy: 'observe', reason: 'append' } }
    })
  })

  it('warms the default connection without generating and submits only after admission', async () => {
    const ws = await server()
    const http = httpStub()
    const debugSink = new LlmDebugRecorder({ shouldCapture: () => false })
    const client = new CompatModelClient({ ...config, codexTransport: undefined, debugSink })
    const admitted = vi.fn(async () => {
      expect(ws.headers).toHaveLength(1)
      expect(ws.frames).toHaveLength(0)
    })
    await run(client, { ...request(), beforeWireDispatch: admitted })
    expect(admitted).toHaveBeenCalledOnce()
    expect(ws.open.mock.calls[0][4]).toBe(10_000)
    expect(debugSink.snapshot()[0].exchanges[0].codexTransfer).toMatchObject({
      strategy: 'ws-full', connectMs: expect.any(Number), prepareMs: expect.any(Number)
    })
    const admittedDelta = vi.fn(async () => {})
    await run(client, { ...request(1), beforeWireDispatch: admittedDelta })
    expect(ws.open).toHaveBeenCalledOnce()
    expect(ws.frames.map(frame => frame.previous_response_id)).toEqual([undefined, 'r0'])
    expect(http).toHaveLength(0)
    const metrics = debugSink.snapshot()[0].exchanges[0].codexTransfer!
    expect(metrics.strategy).toBe('ws-delta')
    expect(metrics.sentBytes).toBeLessThan(metrics.fullBytes)
    expect(metrics.connectMs).toBeUndefined()
    expect(admittedDelta).toHaveBeenCalledWith(expect.objectContaining({
      estimatedTokens: Math.ceil(metrics.fullBytes / 3) + (ws.frames[1].max_output_tokens as number ?? 4096)
    }))
  })

  it('auto falls back immediately, keeps routing stable and cools down only the failed thread', async () => {
    const open = vi.spyOn(wire, 'openCodexSocket').mockRejectedValue(new Error('upgrade rejected'))
    const http = httpStub()
    const debugSink = new LlmDebugRecorder({ shouldCapture: () => false })
    const client = new CompatModelClient({ ...config, codexTransport: 'auto', retry: undefined, debugSink })
    const admitted = vi.fn(async () => {})
    const result = await run(client, { ...request(), beforeWireDispatch: admitted })
    expect(result.at(-1)?.kind).toBe('completed')
    expect(result.some(chunk => chunk.kind === 'retrying')).toBe(false)
    expect(admitted).toHaveBeenCalledOnce()
    expect(debugSink.snapshot()[0].exchanges[0].codexTransfer).toMatchObject({
      strategy: 'http-fallback', reason: 'handshake_failed', connectMs: expect.any(Number)
    })
    await run(client, request(1))
    expect(open).toHaveBeenCalledOnce()
    expect(debugSink.snapshot()[0].exchanges[0].codexTransfer?.reason).toBe('cooldown')
    await run(client, { ...request(), threadId: 'independent' })
    expect(open).toHaveBeenCalledTimes(2)
    expect(http).toHaveLength(3)
    const sessions = vi.mocked(fetch).mock.calls.map(([, init]) => new Headers(init?.headers).get('session_id'))
    expect(sessions[0]).toBe(open.mock.calls[0][1].session_id)
    expect(sessions[0]).not.toBe(config.headers?.session_id)
    expect(sessions[1]).toBe(sessions[0])
    expect(sessions[2]).not.toBe(sessions[0])
    expect(config.headers?.session_id).toBe('fixture-session')
    expect(http.every(body => !body.previous_response_id)).toBe(true)
  })

  it('bounds auto cooldown by account and route and skips it when no upgrade was attempted', async () => {
    const open = vi.spyOn(wire, 'openCodexSocket').mockRejectedValue(new Error('offline'))
    const transport = new CodexTransport()
    const attempt = async (account: string, providerId = 'a', deadline = Infinity) => {
      const transfer = await transport.prepare({ ...config, codexTransport: 'auto' },
        { ...request(), providerId }, endpoint, { authorization: 'Bearer fixture', 'chatgpt-account-id': account },
        { input: [], stream: true, store: false }, 'initial', undefined, deadline)
      transfer?.finish(false)
      return transfer?.metrics.reason
    }
    await attempt('one', 'a', 0)
    expect(open).not.toHaveBeenCalled()
    expect(await attempt('one')).toBe('handshake_failed')
    expect(await attempt('two')).toBe('handshake_failed')
    expect(await attempt('one', 'b')).toBe('handshake_failed')
    expect(await attempt('one')).toBe('cooldown')
    expect(open).toHaveBeenCalledTimes(3)
    for (let n = 0; n < 16; n++) await attempt(`other-${n}`)
    expect(await attempt('one')).toBe('handshake_failed')
  })

  it('reuses native HTTP connections for fully consumed auto fallback streams', async () => {
    const open = vi.spyOn(wire, 'openCodexSocket').mockRejectedValue(new Error('offline'))
    const nativeFetch = globalThis.fetch
    let connections = 0, requests = 0
    const local = createServer((req, res) => {
      req.resume()
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.end(frames(requests++).map(frame => `data: ${JSON.stringify(frame)}\n\n`).join(''))
    })
    local.on('connection', () => { connections++ })
    local.listen(0, '127.0.0.1')
    await once(local, 'listening')
    try {
      const address = local.address()
      if (!address || typeof address === 'string') throw new Error('missing fixture port')
      vi.stubGlobal('fetch', (_url: string, init: RequestInit) => nativeFetch(`http://127.0.0.1:${address.port}`, init))
      const client = new CompatModelClient({ ...config, codexTransport: 'auto' })
      for (let n = 0; n < 6; n++) expect((await run(client, request(n))).at(-1)?.kind).toBe('completed')
      expect(open).toHaveBeenCalledOnce()
      expect(requests).toBe(6)
      // Undici can start the next POST before returning the last socket to idle.
      expect(connections).toBeLessThanOrEqual(2)
    } finally {
      const closed = once(local, 'close')
      local.close()
      local.closeAllConnections()
      await closed
    }
  })

  it('fills in parallel calls only with direct agent consent and concrete model support', async () => {
    const http = httpStub()
    const client = new CompatModelClient({ ...config, codexTransport: 'http', modelCapabilities: id => ({
      id, supportsToolCalling: true, parallelTools: id === config.model,
      inputModalities: ['text'], outputModalities: ['text'], messageParts: ['text']
    }) })
    const allowed = { ...request(), [kunUltraMode]: { allowParallelTools: true } }
    await run(client, allowed)
    await run(client, { ...allowed, parallelToolCalls: false })
    await run(client, { ...allowed, model: 'unsupported' })
    await run(client, request())
    await run(client, { ...allowed, requiredToolName: tool.name })
    await run(client, { ...allowed, tools: [] })
    expect(http.map(body => body.parallel_tool_calls)).toEqual([true, false, undefined, undefined, false, undefined])
    expect(allowed.parallelToolCalls).toBeUndefined()
  })

  it('does not dispatch or fall back if the user stops during auto upgrade', async () => {
    const stop = new AbortController()
    const open = vi.spyOn(wire, 'openCodexSocket').mockImplementation(async () => {
      stop.abort()
      throw stop.signal.reason
    })
    const http = httpStub()
    const dispatch = vi.fn()
    await run(new CompatModelClient({ ...config, codexTransport: 'auto' }), {
      ...request(), abortSignal: stop.signal, onWireDispatch: dispatch
    })
    expect(open).toHaveBeenCalledOnce()
    expect(dispatch).not.toHaveBeenCalled()
    expect(http).toHaveLength(0)
  })

  it('runs a Kun tool once and completes the agent turn with the same logical history over WebSocket', async () => {
    const ws = await server((socket, n) => {
      if (n === 0) { respond(socket, n); return }
      socket.send(JSON.stringify({ type: 'response.completed', response: {
        id: 'final', status: 'completed', output: [{ type: 'message', role: 'assistant',
          content: [{ type: 'output_text', text: 'finished' }] }]
      } }))
    })
    const http = httpStub()
    const execute = vi.fn(async () => ({ output: 'answer 0' }))
    const h = makeHarness(new CompatModelClient(config), {
      compactor: new ContextCompactor({ softThreshold: 100_000, hardThreshold: 200_000 }),
      tools: [LocalToolHost.defineTool({
        ...tool, inputSchema: { type: 'object', properties: { n: { type: 'number' } } },
        toolKind: 'tool_call', policy: 'auto', execute
      })]
    })
    await bootstrapThread(h, { request: { prompt: 'Read and report', model: config.model } })
    expect(await h.loop.runTurn(h.threadId, h.turnId)).toBe('completed')
    expect(execute).toHaveBeenCalledOnce()
    expect(http).toHaveLength(0)
    expect(ws.frames).toHaveLength(2)
    expect(ws.frames[1].previous_response_id).toBe('r0')
    expect(JSON.stringify(ws.frames[1].input)).toContain('answer 0')
    expect(ws.frames[1].prompt_cache_key).toBe(ws.frames[0].prompt_cache_key)
    expect(ws.frames[1].tools).toEqual(ws.frames[0].tools)
  })

  it('reuses one authenticated socket, sends only the suffix and counts tools and usage once', async () => {
    const ws = await server()
    const http = httpStub()
    const debugSink = new LlmDebugRecorder({ shouldCapture: () => false })
    const client = new CompatModelClient({ ...config, authType: 'subscription', debugSink })
    const full = await run(client, request())
    const next = await run(client, request(1))
    expect(http).toHaveLength(0)
    expect(ws.headers).toHaveLength(1)
    expect(ws.headers[0]).toMatchObject({ authorization: 'Bearer fixture-secret', 'openai-beta': 'responses_websockets=2026-02-06' })
    expect(ws.frames[0]).toMatchObject({ type: 'response.create', store: false, prompt_cache_key: 'thread:stable' })
    expect(ws.frames[0].stream).toBeUndefined()
    expect(ws.frames[1]).toMatchObject({ previous_response_id: 'r0', tools: ws.frames[0].tools,
      input: [{ type: 'function_call_output', call_id: 'c0', output: 'answer 0' }] })
    for (const chunks of [full, next]) {
      expect(chunks.map(c => c.kind)).toEqual(['assistant_text_delta', 'tool_call_complete', 'usage', 'completed'])
      expect(chunks[2]).toMatchObject({ usage: { promptTokens: 500, completionTokens: 12, cacheHitTokens: 400 } })
    }
    expect(debugSink.snapshot()[0].exchanges[0]).toMatchObject({
      transport: 'websocket', request: { method: 'WS' }, codexTransfer: { strategy: 'ws-delta', firstEventMs: expect.any(Number) }
    })
  })

  it.each([
    ['API key at the same endpoint', { authType: 'api-key' }, {}],
    ['missing ChatGPT account', { headers: {} }, {}],
    ['unverified legacy credentials', { authType: undefined }, {}],
    ['different preset', { presetSource: 'custom' }, {}],
    ['ordinary OpenAI', { baseUrl: 'https://api.openai.com/v1/responses', endpointFormat: 'custom_endpoint' }, {}],
    ['relay', { baseUrl: 'https://relay.invalid/v1/responses' }, {}],
    ['other harness', {}, { [kunAgentTransfer]: undefined }],
    ['auxiliary request', {}, { trace: { purpose: 'title', roundId: 'aux', step: 0 } }],
    ['explicit HTTP', { codexTransport: 'http' }, {}],
    ['provider proxy', { modelProxyUrl: 'http://127.0.0.1:1' }, {}]
  ] as const)('keeps %s on HTTP', async (_name, override, extra) => {
    const http = httpStub()
    const open = vi.spyOn(wire, 'openCodexSocket').mockRejectedValue(new Error('unexpected connection'))
    vi.spyOn(proxy, 'createProxyFetch').mockReturnValue(null)
    const client = new CompatModelClient({ ...config, ...override })
    await run(client, { ...request(), ...extra })
    expect(open).not.toHaveBeenCalled()
    expect(http).toHaveLength(1)
  })

  it('routes through the production factory and defaults to auto only for the subscription profile', async () => {
    const ws = await server()
    const http = httpStub()
    const provider = {
      kind: 'http' as const, apiKey: config.apiKey, baseUrl: endpoint,
      endpointFormat: 'custom_endpoint' as const, headers: config.headers, presetSource: 'codex',
      models: [config.model]
    }
    const built = buildModelClientRouterInput({
      host: '127.0.0.1', port: 0, dataDir: '/tmp/fixture', runtimeToken: 'fixture', apiKey: provider.apiKey,
      baseUrl: endpoint, endpointFormat: provider.endpointFormat, headers: provider.headers, model: config.model,
      approvalPolicy: 'on-request', sandboxMode: 'workspace-write', tokenEconomyMode: false, insecure: false,
      activeProviderId: 'subscription',
      providers: {
        subscription: { ...provider, authType: 'oauth' },
        key: { ...provider, authType: 'api-key' }
      }
    }, id => ({ id, inputModalities: ['text'], outputModalities: ['text'], messageParts: ['text'], supportsToolCalling: true }))
    const router = new MultiProviderModelClient(built)
    await run(router, { ...request(), providerId: 'subscription' })
    await run(router, { ...request(), providerId: 'key', threadId: 'another', turnId: 'another' })
    expect(ws.frames).toHaveLength(1)
    expect(http).toHaveLength(1)
  })

  it('keeps concurrent threads on separate sockets and continues each own response', async () => {
    const ws = await server((socket, n) => respond(socket, n < 2 ? 0 : 1))
    httpStub()
    const client = new CompatModelClient(config)
    await Promise.all(['a', 'b'].map(threadId => run(client, { ...request(), threadId })))
    await Promise.all(['a', 'b'].map(threadId => run(client, { ...request(1), threadId })))
    expect(ws.headers).toHaveLength(2)
    expect(ws.frames.map(frame => frame.previous_response_id)).toEqual([undefined, undefined, 'r0', 'r0'])
  })

  it('reports slow submission through the host hook and stops the timer after the response', async () => {
    const waiting = vi.fn()
    const http = httpStub()
    const ws = await server(socket => { setTimeout(() => respond(socket, 0), 1_650) })
    const result = await run(new CompatModelClient(config), { ...request(), [kunAgentTransfer]: waiting })
    expect(result.at(-1)).toMatchObject({ kind: 'completed' })
    expect(waiting).toHaveBeenCalledWith('WebSocket')
    expect(ws.frames).toHaveLength(1)
    expect(http).toHaveLength(0)
  })

  it('drops a staged tool if the response is incomplete', async () => {
    await server(socket => {
      for (const frame of frames(0).slice(0, 3)) socket.send(JSON.stringify(frame))
      socket.send(JSON.stringify({ type: 'response.incomplete', response: { id: 'r0', status: 'incomplete' } }))
    })
    const http = httpStub()
    const chunks = await run(new CompatModelClient(config), request())
    expect(chunks.some(c => c.kind === 'tool_call_complete')).toBe(false)
    expect(chunks.at(-1)).toMatchObject({ kind: 'error', failure: { failoverAllowed: false } })
    expect(http).toHaveLength(0)
  })

  it('revalidates the selected account after the handshake and before generation', async () => {
    const ws = await server()
    const http = httpStub()
    const check = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValue(new Error('rotated'))
    const result = await run(new CompatModelClient(config), { ...request(), beforeProviderDispatch: check })
    expect(result.at(-1)).toMatchObject({ kind: 'error', code: 'provider_configuration_changed' })
    expect(ws.frames).toHaveLength(0)
    expect(http).toHaveLength(0)
  })

  it('uses a configured fetch unchanged even for a matching ChatGPT account', async () => {
    const open = vi.spyOn(wire, 'openCodexSocket').mockRejectedValue(new Error('unexpected connection'))
    const http = httpStub()
    await run(new CompatModelClient({ ...config, fetchImpl: globalThis.fetch }), request())
    expect(open).not.toHaveBeenCalled()
    expect(http).toHaveLength(1)
  })

  it('retries the WebSocket handshake five times before switching to HTTP and cooling down', async () => {
    vi.useFakeTimers()
    try {
      vi.spyOn(Math, 'random').mockReturnValue(0.5)
      const http = httpStub()
      const openedAt: number[] = []
      const open = vi.spyOn(wire, 'openCodexSocket').mockImplementation(async () => {
        expect(http).toHaveLength(0)
        openedAt.push(Date.now())
        throw new Error('upgrade rejected')
      })
      const client = new CompatModelClient({ ...config, retry: undefined })
      const runPromise = run(client, request())
      await vi.advanceTimersByTimeAsync(23_000)
      const chunks = await runPromise
      expect(open).toHaveBeenCalledTimes(6)
      expect(openedAt.map(at => at - openedAt[0])).toEqual([0, 3_000, 8_000, 13_000, 18_000, 23_000])
      expect(chunks.filter(c => c.kind === 'retrying').map(c => [c.attempt, c.maxAttempts])).toEqual([
        [1, 5], [2, 5], [3, 5], [4, 5], [5, 5]
      ])
      expect(chunks.at(-1)).toMatchObject({ kind: 'completed' })
      expect(http).toHaveLength(1)
      expect(http[0].previous_response_id).toBeUndefined()
      await run(client, request(1))
      expect(open).toHaveBeenCalledTimes(6)
      expect(http).toHaveLength(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps using WebSocket when a handshake retry succeeds', async () => {
    const ws = await server()
    ws.open.mockRejectedValueOnce(new Error('upgrade rejected'))
    const http = httpStub()
    const client = new CompatModelClient({ ...config, retry: { maxAttempts: 5, initialDelayMs: 0 } })
    const chunks = await run(client, request())
    expect(ws.open).toHaveBeenCalledTimes(2)
    expect(ws.frames).toHaveLength(1)
    expect(chunks.at(-1)).toMatchObject({ kind: 'completed' })
    expect(http).toHaveLength(0)
  })

  it('keeps a recovered WebSocket for the next tool result after a transient disconnect', async () => {
    const ws = await server((socket, n) => {
      if (n === 0) socket.terminate()
      else respond(socket, n - 1)
    })
    const http = httpStub()
    const client = new CompatModelClient({ ...config, retry: { maxAttempts: 1, initialDelayMs: 0 } })
    const recovered = await run(client, request())
    expect(recovered.at(-1)).toMatchObject({ kind: 'completed' })
    const next = await run(client, request(1))
    expect(next.at(-1)).toMatchObject({ kind: 'completed' })
    expect(http).toHaveLength(0)
    expect(ws.headers).toHaveLength(2)
    expect(ws.frames.map(frame => frame.previous_response_id)).toEqual([undefined, undefined, 'r0'])
  })

  it('keeps another thread on its healthy socket during reconnect backoff', async () => {
    const ws = await server((socket, n) => {
      if (n === 1) socket.terminate()
      else respond(socket, n === 2 ? 1 : 0)
    })
    const http = httpStub()
    const client = new CompatModelClient({ ...config, retry: { maxAttempts: 1, initialDelayMs: 0 } })
    await run(client, request())
    for await (const chunk of client.stream({ ...request(), threadId: 'other' })) {
      if (chunk.kind === 'retrying') await run(client, request(1))
    }
    expect(http).toHaveLength(0)
    expect(ws.frames.map(frame => frame.previous_response_id)).toEqual([undefined, undefined, 'r0', undefined])
  })

  it('cools down only the thread that exhausted reconnects, even when HTTP also fails', async () => {
    const ws = await server((socket, n) => {
      if (n === 1 || n === 2) socket.terminate()
      else respond(socket, n === 3 ? 1 : 0)
    })
    const http = httpStub()
    vi.mocked(fetch).mockRejectedValueOnce(new Error('offline'))
    const client = new CompatModelClient({ ...config, retry: { maxAttempts: 1, initialDelayMs: 0 } })
    await run(client, request())
    const other = { ...request(), threadId: 'other' }
    expect((await run(client, other)).at(-1)).toMatchObject({ kind: 'error' })
    await run(client, request(1))
    expect(ws.frames[3]?.previous_response_id).toBe('r0')
    await run(client, { ...request(), threadId: 'new' })
    expect(ws.frames).toHaveLength(5)
    expect(http).toHaveLength(0)
    await run(client, other)
    expect(http).toHaveLength(1)
    expect(ws.frames).toHaveLength(5)
  })

  it('skips handshake retries when the request retry budget is zero', async () => {
    const http = httpStub()
    const open = vi.spyOn(wire, 'openCodexSocket').mockRejectedValue(new Error('upgrade rejected'))
    const client = new CompatModelClient({ ...config, retry: undefined })
    const chunks = await run(client, { ...request(), maxRetryAttempts: 0 })
    expect(open).toHaveBeenCalledOnce()
    expect(http).toHaveLength(1)
    expect(chunks.some(c => c.kind === 'retrying')).toBe(false)
  })

  it('switches to one HTTP recovery after repeated long disconnects instead of five more uploads', async () => {
    let now = Date.now()
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    const ws = await server(socket => {
      now += 80_000
      socket.terminate()
    })
    const http = httpStub()
    const client = new CompatModelClient({ ...config, retry: { maxAttempts: 5, initialDelayMs: 0 } })
    const chunks = await run(client, request())
    expect(ws.frames).toHaveLength(2)
    expect(http).toHaveLength(1)
    expect(chunks.at(-1)).toMatchObject({ kind: 'completed' })
    expect(chunks.filter(chunk => chunk.kind === 'tool_call_complete')).toHaveLength(1)
  })

  it('gives a reconnect just the remaining first-frame wait and a full idle interval for streaming', async () => {
    let now = Date.now()
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    const send = vi.spyOn(wire, 'sendCodexFrame')
    await server((socket, n) => {
      if (n === 0) { now += 80_000; socket.terminate() }
      else respond(socket, 0)
    })
    const client = new CompatModelClient({ ...config, streamIdleTimeoutMs: 100_000,
      retry: { maxAttempts: 1, initialDelayMs: 0 } })
    expect((await run(client, request())).at(-1)).toMatchObject({ kind: 'completed' })
    expect(send.mock.calls.map(args => [args[4], args[6]])).toEqual([[100_000, 100_000], [100_000, 20_000]])
  })

  it.each([10, 11])('fits ten default HTTP retries into the Codex deadline with %i connect timeouts', async (timeouts) => {
    vi.useFakeTimers()
    try {
      vi.spyOn(Math, 'random').mockReturnValue(0.999999) // Maximum jitter after rounding.
      httpStub()
      for (let i = 0; i < timeouts; i++) {
        vi.mocked(fetch).mockImplementationOnce(async () => {
          await new Promise(resolve => setTimeout(resolve, 10_000))
          const cause = Object.assign(new Error('Connect Timeout Error (timeout: 10000ms)'), {
            code: 'UND_ERR_CONNECT_TIMEOUT'
          })
          throw new TypeError('fetch failed', { cause })
        })
      }
      const client = new CompatModelClient({ ...config, codexTransport: 'http', retry: undefined })
      const started = Date.now()
      const result = run(client, request()).then(chunks => ({ chunks, elapsed: Date.now() - started }))
      await vi.advanceTimersByTimeAsync(450_000)
      const { chunks, elapsed } = await result
      expect(fetch).toHaveBeenCalledTimes(11)
      const retries = chunks.filter(chunk => chunk.kind === 'retrying')
      // The first retry is quick and stays out of the conversation.
      expect(retries).toHaveLength(9)
      expect(retries[0]).toMatchObject({ attempt: 2, delayMs: 3_600 })
      expect(retries.at(-1)).toMatchObject({ attempt: 10, maxAttempts: 10, delayMs: 30_000, reason: 'network' })
      // 0.2 + 3.6 + 7.2 + 14.4 + 28.8 + 5 × 30 seconds of backoff.
      expect(elapsed).toBe(204_200 + timeouts * 10_000)
      if (timeouts === 10) {
        expect(chunks.at(-1)).toMatchObject({ kind: 'completed' })
      } else {
        expect(chunks.at(-1)).toMatchObject({
          kind: 'error', code: 'model_provider_unreachable', message: expect.stringContaining('UND_ERR_CONNECT_TIMEOUT'),
          failure: { category: 'timeout', failoverAllowed: true }
        })
      }
    } finally {
      vi.useRealTimers()
    }
  })

  it('recovers from one dropped HTTP connection without surfacing a retry', async () => {
    const http = httpStub()
    vi.mocked(fetch).mockRejectedValueOnce(new TypeError('fetch failed'))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const chunks = await run(new CompatModelClient({ ...config, codexTransport: 'http', retry: undefined }), request())
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(http).toHaveLength(1)
    expect(warn).toHaveBeenCalledOnce()
    expect(chunks.some(c => c.kind === 'retrying' || c.kind === 'error')).toBe(false)
    expect(chunks.at(-1)).toMatchObject({ kind: 'completed' })
  })

  it('uses the tolerant dispatcher only for direct subscription requests', async () => {
    httpStub()
    await run(new CompatModelClient({ ...config, codexTransport: 'http' }), request())
    await run(new CompatModelClient({ ...config, codexTransport: 'http', authType: 'api-key' }), request())
    await run(new CompatModelClient({ ...config, codexTransport: 'http', fetchImpl: fetch }), request())
    vi.stubEnv('NODE_USE_ENV_PROXY', '1')
    try {
      await run(new CompatModelClient({ ...config, codexTransport: 'http' }), request())
    } finally { vi.unstubAllEnvs() }
    expect(vi.mocked(fetch).mock.calls.map(([, init]) => !!init && 'dispatcher' in init)).toEqual([true, false, false, false])
  })

  it.each([false, true])('auto reconnects a dropped WebSocket before HTTP (reconnects refused %s)', async refused => {
    const ws = await server((socket, n) => { if (n === 0) socket.terminate(); else respond(socket, 0) })
    const http = httpStub()
    const connect = ws.open.getMockImplementation()!
    ws.open.mockImplementation((...args) => refused && ws.open.mock.calls.length > 1
      ? Promise.reject(new Error('upgrade rejected')) : connect(...args))
    const chunks = await run(new CompatModelClient({ ...config, codexTransport: 'auto',
      retry: { maxAttempts: 10, initialDelayMs: 0 } }), request())
    expect(ws.open).toHaveBeenCalledTimes(refused ? 3 : 2)
    expect(http).toHaveLength(refused ? 1 : 0)
    expect(chunks.at(-1)).toMatchObject({ kind: 'completed' })
  })

  it('shares the idle budget across slow HTTP headers timeouts and cancels the last pending request', async () => {
    vi.useFakeTimers()
    try {
      const post = vi.fn((_url, _init: RequestInit) => new Promise<Response>(() => {}))
        .mockImplementationOnce(async () => {
          await new Promise(resolve => setTimeout(resolve, 300_000))
          throw new Error('Headers Timeout Error')
        })
      vi.stubGlobal('fetch', post)
      const client = new CompatModelClient({ ...config, codexTransport: 'http',
        streamIdleTimeoutMs: 450_000, retry: { maxAttempts: 5, initialDelayMs: 0 } })
      const result = run(client, request())
      await vi.advanceTimersByTimeAsync(449_999)
      expect(post).toHaveBeenCalledTimes(2)
      const signal = post.mock.calls[1][1].signal!
      expect(signal.aborted).toBe(false)
      await vi.advanceTimersByTimeAsync(1)
      expect(signal.aborted).toBe(true)
      expect((await result).at(-1)).toMatchObject({ kind: 'error', failure: { category: 'timeout' } })
      expect(post).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not replay a lost HTTP request with a potentially executed hosted tool', async () => {
    const post = vi.fn(async (_url, _init: RequestInit) => { throw new Error('Headers Timeout Error') })
    vi.stubGlobal('fetch', post)
    const client = new CompatModelClient({ ...config, model: 'gpt-5.5', codexTransport: 'http',
      retry: { maxAttempts: 5, initialDelayMs: 0 } })
    const chunks = await run(client, { ...request(), model: client.model })
    expect(JSON.parse(String(post.mock.calls[0][1].body)).tools).toContainEqual({ type: 'image_generation' })
    expect(post).toHaveBeenCalledTimes(1)
    expect(chunks).toMatchObject([{ kind: 'error', failure: { category: 'timeout', failoverAllowed: false } }])
  })

  it('respects a disabled idle timeout and aborts an unresponsive HTTP request on user stop', async () => {
    vi.useFakeTimers()
    try {
      const stop = new AbortController()
      const post = vi.fn((_url, _init: RequestInit) => new Promise<Response>(() => {}))
      vi.stubGlobal('fetch', post)
      const client = new CompatModelClient({ ...config, codexTransport: 'http', streamIdleTimeoutMs: 0 })
      const result = run(client, { ...request(), abortSignal: stop.signal })
      await vi.advanceTimersByTimeAsync(600_000)
      expect(post.mock.calls[0][1].signal?.aborted).toBe(false)
      stop.abort()
      await expect(result).resolves.toEqual([])
      expect(post.mock.calls[0][1].signal?.aborted).toBe(true)
      expect(post).toHaveBeenCalledOnce()
    } finally {
      vi.useRealTimers()
    }
  })

  it.each(['http', 'websocket', 'auto'] as const)('compresses large text-only HTTP bodies in %s without changing the JSON', async codexTransport => {
    const history = [makeUserItem({ ...ids, id: 'long', text: '长上下文 for many tool steps. '.repeat(5000) })]
    const input = { ...request(), history }
    const plain = httpStub()
    await run(new CompatModelClient({ ...config, codexTransport: 'observe' }), input)
    const open = vi.spyOn(wire, 'openCodexSocket').mockRejectedValue(new Error('upgrade rejected'))
    const debugSink = new LlmDebugRecorder({ shouldCapture: () => false })
    const post = vi.fn(async (_url, _init: RequestInit) => new Response(
      frames(0).map(f => 'data: ' + JSON.stringify(f) + '\n\n').join(''),
      { headers: { 'content-type': 'text/event-stream' } }))
    vi.stubGlobal('fetch', post)
    const result = await run(new CompatModelClient({ ...config, debugSink, codexTransport }), input)
    expect(open).toHaveBeenCalledTimes(codexTransport === 'http' ? 0 : 1)
    expect(result.at(-1)).toMatchObject({ kind: 'completed' })
    expect(post).toHaveBeenCalledOnce()
    const init = post.mock.calls[0][1]
    expect(new Headers(init.headers).get('content-encoding')).toBe('zstd')
    const compressed = init.body as Buffer
    const json = JSON.stringify(plain[0])
    expect(zstdDecompressSync(compressed).toString()).toBe(json)
    expect(compressed.length).toBeLessThan(Buffer.byteLength(json))
    expect(debugSink.snapshot()[0].exchanges[0].codexTransfer).toMatchObject({
      fullBytes: Buffer.byteLength(json), sentBytes: compressed.length, compressMs: expect.any(Number)
    })
  })

  it('leaves HTTP bodies with images and custom transports uncompressed', async () => {
    vi.spyOn(wire, 'openCodexSocket').mockRejectedValue(new Error('upgrade rejected'))
    const http = httpStub()
    const history = [makeUserItem({ ...ids, id: 'long', text: 'long context '.repeat(6000) })]
    const image = request(1, true)
    await run(new CompatModelClient(config), { ...image, history: [...history, ...image.history] })
    await run(new CompatModelClient({ ...config, fetchImpl: fetch }), { ...request(), history })
    expect(http).toHaveLength(2)
    expect(JSON.stringify(http[0])).toContain('input_image')
    for (const [, init] of vi.mocked(fetch).mock.calls) {
      expect(typeof init?.body).toBe('string')
      expect(new Headers(init?.headers).has('content-encoding')).toBe(false)
    }
  })

  it('cancels during WebSocket backoff without reconnecting or switching to HTTP', async () => {
    vi.useFakeTimers()
    try {
      const http = httpStub()
      const open = vi.spyOn(wire, 'openCodexSocket').mockRejectedValue(new Error('upgrade rejected'))
      const stop = new AbortController()
      const client = new CompatModelClient({ ...config, retry: undefined })
      const stream = client.stream({ ...request(), abortSignal: stop.signal })[Symbol.asyncIterator]()
      await expect(stream.next()).resolves.toMatchObject({ value: { kind: 'retrying', attempt: 1 } })
      const pending = stream.next()
      await vi.advanceTimersByTimeAsync(1)
      stop.abort()
      await expect(pending).resolves.toMatchObject({ done: true })
      expect(open).toHaveBeenCalledOnce()
      expect(http).toHaveLength(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('continues a tool-only response without injecting a synthetic assistant message', async () => {
    const ws = await server((socket, n) => {
      for (const frame of frames(n, false)) socket.send(JSON.stringify(frame))
    })
    const http = httpStub()
    const client = new CompatModelClient(config)
    await run(client, request())
    await run(client, request(1, false, false))
    expect(ws.headers).toHaveLength(1)
    expect(ws.frames[1].previous_response_id).toBe('r0')
    expect(ws.frames[1].input).toEqual([{ type: 'function_call_output', call_id: 'c0', output: 'answer 0' }])
    expect(http).toHaveLength(0)
  })

  it('keeps the original HTTP history when a fourth image changes the old input', async () => {
    const ws = await server()
    const http = httpStub()
    const client = new CompatModelClient(config)
    for (let n = 0; n <= 4; n++) await run(client, request(n, true))
    expect(ws.frames).toHaveLength(4)
    expect(ws.frames[3].previous_response_id).toBe('r2')
    expect(http).toHaveLength(1)
    expect(http[0].previous_response_id).toBeUndefined()
    expect(JSON.stringify(http[0].input).match(/input_image/g)).toHaveLength(3)
  })

  it('rechecks a changed credential and never carries its predecessor across the boundary', async () => {
    const ws = await server()
    const http = httpStub()
    let apiKey = 'one'
    const client = new CompatModelClient({ ...config, resolveCredentials: async () => ({ apiKey, refreshable: false }) })
    await run(client, request())
    apiKey = 'two'
    await run(client, request(1))
    expect(ws.frames).toHaveLength(1)
    expect(http).toHaveLength(1)
    expect(http[0].previous_response_id).toBeUndefined()
  })

  it('retries a refused continuation once through normal HTTP admission when retries are disabled', async () => {
    const ws = await server((s, n) => n === 0 ? respond(s, n) :
      s.send(JSON.stringify({ type: 'error', error: { code: 'previous_response_not_found' } })))
    const http = httpStub()
    const debugSink = new LlmDebugRecorder({ shouldCapture: () => false })
    const client = new CompatModelClient({ ...config, debugSink })
    await run(client, request())
    const admitted = vi.fn()
    const dispatched = vi.fn()
    const result = await run(client, { ...request(1), beforeWireDispatch: admitted, onWireDispatch: dispatched })
    expect(ws.frames).toHaveLength(2)
    expect(http).toHaveLength(1)
    expect(http[0].previous_response_id).toBeUndefined()
    expect(admitted).toHaveBeenCalledTimes(2)
    expect(dispatched).toHaveBeenCalledTimes(2)
    expect(debugSink.snapshot()[0].exchanges.map(record => [record.transport, record.status]))
      .toEqual([['websocket', 'failed'], ['http', 'completed']])
    expect(result.filter(c => c.kind === 'tool_call_complete')).toHaveLength(1)
  })

  it('reconnects with a full WebSocket request after an explicit continuation refusal', async () => {
    const ws = await server((s, n) => {
      if (n === 1) s.send(JSON.stringify({ type: 'error', error: { code: 'previous_response_not_found' } }))
      else respond(s, n)
    })
    const http = httpStub()
    const client = new CompatModelClient({ ...config, retry: { maxAttempts: 5, initialDelayMs: 0 } })
    await run(client, request())
    const chunks = await run(client, request(1))
    expect(ws.headers).toHaveLength(2)
    expect(ws.frames.map(frame => frame.previous_response_id)).toEqual([undefined, 'r0', undefined])
    expect(JSON.stringify(ws.frames[2].input)).toContain('answer 0')
    expect(chunks.filter(c => c.kind === 'tool_call_complete')).toHaveLength(1)
    expect(http).toHaveLength(0)
  })

  it('does not retry when the server explicitly rejects WebSocket support', async () => {
    const ws = await server(s => s.send(JSON.stringify({ type: 'error', error: { code: 'websocket_not_supported' } })))
    const http = httpStub()
    const client = new CompatModelClient({ ...config, retry: { maxAttempts: 5, initialDelayMs: 0 } })
    const chunks = await run(client, request())
    expect(ws.frames).toHaveLength(1)
    expect(http).toHaveLength(1)
    expect(chunks.some(c => c.kind === 'retrying')).toBe(false)
  })

  it.each([false, true])('never replays after emitting text (full capture %s)', async (capture) => {
    const ws = await server(s => {
      for (const frame of frames(0).slice(0, 3)) s.send(JSON.stringify(frame))
      s.close()
    })
    const http = httpStub()
    const client = new CompatModelClient({ ...config, debugSink: new LlmDebugRecorder({ shouldCapture: () => capture }), retry: { maxAttempts: 3, initialDelayMs: 0 } })
    const chunks = await run(client, request())
    expect(chunks.some(c => c.kind === 'tool_call_complete')).toBe(false)
    expect(chunks.find(c => c.kind === 'error')).toMatchObject({ failure: { failoverAllowed: false } })
    expect(ws.frames).toHaveLength(1)
    expect(http).toHaveLength(0)
  })

  it.each([[false, false], [false, true], [true, false], [true, true]])(
    'recovers before visible output (received frames %s, full capture %s)', async (receivedFrames, capture) => {
    const ws = await server((s, n) => {
      if (n > 0) { respond(s, n); return }
      if (!receivedFrames) { s.terminate(); return }
      for (const frame of frames(0, false).slice(0, 2)) s.send(JSON.stringify(frame))
      s.close()
    })
    const http = httpStub()
    const client = new CompatModelClient({ ...config, debugSink: new LlmDebugRecorder({ shouldCapture: () => capture }),
      retry: { maxAttempts: 3, initialDelayMs: 0 } })
    const check = vi.fn()
    const sent = vi.fn()
    const chunks = await run(client, { ...request(), beforeWireDispatch: check, onWireDispatch: sent })
    expect(ws.headers).toHaveLength(2)
    expect(ws.frames).toHaveLength(2)
    expect(http).toHaveLength(0)
    expect(ws.frames[1].previous_response_id).toBeUndefined()
    expect(ws.frames[1].input).toEqual(ws.frames[0].input)
    expect(check).toHaveBeenCalledTimes(2)
    expect(sent).toHaveBeenCalledTimes(2)
    expect(chunks.filter(c => c.kind === 'retrying')).toMatchObject([{ attempt: 1, maxAttempts: 3 }])
    expect(chunks.filter(c => c.kind === 'tool_call_complete')).toMatchObject([{ callId: 'c1' }])
    expect(chunks.some(c => c.kind === 'error')).toBe(false)
    expect(chunks.at(-1)).toMatchObject({ kind: 'completed' })
  })

  it.each([0, 1])('shares five reconnects before using HTTP (pre-frame failure at dispatch %i)', async (preFrameFailure) => {
    const ws = await server((s, n) => {
      if (n === preFrameFailure) { s.terminate(); return }
      for (const frame of frames(n, false).slice(0, 2)) s.send(JSON.stringify(frame))
      s.close()
    })
    const connect = ws.open.getMockImplementation()!
    let connectionAttempts = 0
    ws.open.mockImplementation((...args) => {
      if ([1, 3].includes(++connectionAttempts)) return Promise.reject(new Error('upgrade rejected'))
      return connect(...args)
    })
    const http = httpStub()
    const client = new CompatModelClient({ ...config, retry: { initialDelayMs: 0 } })
    const chunks = await run(client, request())
    expect(ws.open).toHaveBeenCalledTimes(6)
    expect(ws.frames).toHaveLength(4)
    expect(ws.frames.every(frame => frame.previous_response_id === undefined)).toBe(true)
    expect(http).toHaveLength(1)
    expect(http[0].previous_response_id).toBeUndefined()
    expect(http[0].input).toEqual(ws.frames[0].input)
    expect(chunks.filter(c => c.kind === 'retrying').map(c => [c.attempt, c.maxAttempts])).toEqual([
      [1, 5], [2, 5], [3, 5], [4, 5], [5, 5], [1, 1]
    ])
    expect(chunks.filter(c => c.kind === 'tool_call_complete')).toMatchObject([{ callId: 'c0' }])
    expect(chunks.at(-1)).toMatchObject({ kind: 'completed' })
  })

  it.each(['Text/Event-Stream; charset=UTF-8', 'text/plain', 'application/octet-stream', 'application/json', undefined])(
    'recovers a real event stream after a refused handshake (Content-Type %s)', async contentType => {
      vi.spyOn(wire, 'openCodexSocket').mockRejectedValue(new Error('upgrade refused'))
      const payload = frames(0).map(frame => `data: ${JSON.stringify(frame)}\r\n\r\n`).join('')
      const fetch = vi.fn(async (_url: string, _init: RequestInit) => new Response(new ReadableStream({
        start(controller) {
          for (const part of ['\ufeff', 'da', 'ta:', payload.slice(5)]) controller.enqueue(Buffer.from(part))
          controller.close()
        }
      }), { headers: contentType ? { 'content-type': contentType } : {} }))
      vi.stubGlobal('fetch', fetch)
      const chunks = await run(new CompatModelClient(config), request())
      expect(chunks.filter(c => c.kind === 'error')).toEqual([])
      expect(chunks.filter(c => c.kind === 'assistant_text_delta')).toMatchObject([{ text: 'reading' }])
      expect(chunks.filter(c => c.kind === 'tool_call_complete')).toMatchObject([{ callId: 'c0' }])
      expect(chunks.at(-1)).toMatchObject({ kind: 'completed' })
      expect(fetch).toHaveBeenCalledOnce()
      const init = fetch.mock.calls[0][1]
      expect(new Headers(init.headers).get('accept')).toBe('text/event-stream')
      expect(JSON.parse(String(init.body)).stream).toBe(true)
    }
  )

  it('decodes mislabeled SSE after a broken WebSocket, not the abandoned tool call', async () => {
    const ws = await server(socket => {
      for (const frame of frames(0, false).slice(0, 2)) socket.send(JSON.stringify(frame))
      socket.close()
    })
    const payload = frames(1).map(f => `event: ${f.type}\ndata: ${JSON.stringify(f)}\n\n`).join('')
    const fetch = vi.fn(async () => new Response(': heartbeat\n\n' + payload, { headers: { 'content-type': 'application/json' } }))
    vi.stubGlobal('fetch', fetch)
    const client = new CompatModelClient({ ...config, retry: { maxAttempts: 1, initialDelayMs: 0 },
      debugSink: new LlmDebugRecorder({ shouldCapture: () => true }) })
    const chunks = await run(client, request())
    expect(ws.frames).toHaveLength(2)
    expect(fetch).toHaveBeenCalledOnce()
    expect(chunks.filter(c => c.kind === 'tool_call_complete')).toMatchObject([{ callId: 'c1' }])
    expect(chunks.at(-1)).toMatchObject({ kind: 'completed' })
  })

  it('makes only one HTTP attempt if all WebSocket handshakes fail', async () => {
    const open = vi.spyOn(wire, 'openCodexSocket').mockRejectedValue(new Error('upgrade rejected'))
    const fetch = vi.fn(async () => new Response('unavailable', { status: 503 }))
    vi.stubGlobal('fetch', fetch)
    const client = new CompatModelClient({ ...config, retry: { initialDelayMs: 0 } })
    const chunks = await run(client, request())
    expect(open).toHaveBeenCalledTimes(6)
    expect(fetch).toHaveBeenCalledOnce()
    expect(chunks.at(-1)).toMatchObject({ kind: 'error', failure: { failoverAllowed: false } })
  })

  it.each(['disabled', 'native-image', 'disabled-before-frame', 'native-image-before-frame', 'bad-frame', 'policy-close', 'reasoning'] as const)(
    'does not recover when replay is unsafe or disabled (%s)', async (reason) => {
      const ws = await server(s => {
        if (reason.endsWith('-before-frame')) { s.terminate(); return }
        s.send(JSON.stringify(frames(0)[0]))
        if (reason === 'bad-frame') s.send('{')
        else if (reason === 'reasoning') {
          s.send(JSON.stringify({ type: 'response.reasoning_summary_text.delta', delta: 'thinking' }))
          s.close()
        } else s.close(reason === 'policy-close' ? 1008 : 1000)
      })
      const http = httpStub()
      const nativeImage = reason.startsWith('native-image')
      const client = new CompatModelClient({ ...config, model: nativeImage ? 'gpt-5.5' : config.model,
        retry: { maxAttempts: 3, initialDelayMs: 0 } })
      const chunks = await run(client, { ...request(), model: client.model,
        ...(reason.startsWith('disabled') ? { maxRetryAttempts: 0 } : {}) })
      expect(ws.frames).toHaveLength(1)
      if (nativeImage) expect(ws.frames[0].tools).toContainEqual({ type: 'image_generation' })
      if (reason === 'reasoning') expect(chunks).toContainEqual({ kind: 'assistant_reasoning_delta', text: 'thinking' })
      expect(http).toHaveLength(0)
      expect(chunks.at(-1)).toMatchObject({ kind: 'error', failure: { failoverAllowed: false } })
    }
  )

  it.each(['http-status', 'incomplete', 'provider-error'] as const)(
    'does not retry a failed recovery again or emit staged tools (%s)', async (failure) => {
      const ws = await server(s => { s.send(JSON.stringify(frames(0)[0])); s.close() })
      const payload = frames(0, false).slice(0, 2).map(frame => `data: ${JSON.stringify(frame)}\n\n`).join('')
      const fetch = vi.fn(async () => failure === 'http-status' ? new Response('unavailable', { status: 503 })
        : new Response(payload + (failure === 'incomplete' ? 'data: [DONE]\n\n'
          : 'data: {"type":"error","error":{"message":"provider failed"}}\n\n'),
        { headers: { 'content-type': 'text/event-stream' } }))
      vi.stubGlobal('fetch', fetch)
      const client = new CompatModelClient({ ...config, retry: { maxAttempts: 5, initialDelayMs: 0 } })
      const chunks = await run(client, request())
      expect(ws.frames).toHaveLength(6)
      expect(fetch).toHaveBeenCalledOnce()
      expect(chunks.some(c => c.kind === 'tool_call_complete')).toBe(false)
      expect(chunks.find(c => c.kind === 'error')).toMatchObject({ failure: {
        failoverAllowed: false, firstStreamFailure: { code: 'stream_read_error' }
      } })
    }
  )

  it('times out the HTTP recovery before headers even without a cooperative fetch', async () => {
    await server(s => { s.send(JSON.stringify(frames(0)[0])); s.close() })
    let observedSignal: AbortSignal | null | undefined
    let onFetch!: () => void
    const fetching = new Promise<void>(resolve => { onFetch = resolve })
    const fetch = vi.fn((_url, init: RequestInit) => {
      observedSignal = init.signal
      onFetch()
      return new Promise<Response>(() => {})
    })
    vi.stubGlobal('fetch', fetch)
    const client = new CompatModelClient({ ...config, retry: { maxAttempts: 5, initialDelayMs: 0 } })
    const stream = client.stream(request())[Symbol.asyncIterator]()
    for (let attempt = 1; attempt <= 5; attempt++) {
      expect(await stream.next()).toMatchObject({ value: { kind: 'retrying', attempt, maxAttempts: 5 } })
    }
    expect(await stream.next()).toMatchObject({ value: { kind: 'retrying', attempt: 1, maxAttempts: 1 } })
    vi.useFakeTimers()
    try {
      const pending = stream.next()
      await fetching
      await vi.advanceTimersByTimeAsync(120_000)
      expect(await pending).toMatchObject({ value: { code: 'codex_http_recovery_headers_timeout', failure: {
        category: 'timeout', failoverAllowed: false, firstStreamFailure: { code: 'stream_read_error' }
      } } })
      expect(observedSignal?.aborted).toBe(true)
      expect(await stream.next()).toMatchObject({ done: true })
      expect(fetch).toHaveBeenCalledOnce()
    } finally {
      vi.useRealTimers()
    }
  })

  it('cancels the recovery without reconnecting or issuing HTTP at the retry notification', async () => {
    const ws = await server(s => { s.send(JSON.stringify(frames(0)[0])); s.close() })
    const http = httpStub()
    const stop = new AbortController()
    const client = new CompatModelClient({ ...config, retry: { maxAttempts: 3, initialDelayMs: 0 } })
    const stream = client.stream({ ...request(), abortSignal: stop.signal })[Symbol.asyncIterator]()
    expect(await stream.next()).toMatchObject({ value: { kind: 'retrying' } })
    stop.abort()
    expect(await stream.next()).toMatchObject({ done: true })
    expect(ws.open).toHaveBeenCalledOnce()
    expect(http).toHaveLength(0)
  })

  it('cancels an in-flight request without fallback', async () => {
    const stop = new AbortController()
    const ws = await server(() => stop.abort())
    const http = httpStub()
    const chunks = await run(new CompatModelClient(config), { ...request(), abortSignal: stop.signal })
    expect(ws.frames).toHaveLength(1)
    expect(http).toHaveLength(0)
    expect(chunks).toEqual([])
  })
})
