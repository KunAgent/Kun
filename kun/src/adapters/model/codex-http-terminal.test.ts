import { afterEach, describe, expect, it, vi } from 'vitest'
import { kunAgentTransfer, type ModelStreamChunk } from '../../ports/model-client.js'
import { LlmDebugRecorder } from '../../services/llm-debug-recorder.js'
import { codexHttpRecoveryResponse } from './codex-http-recovery.js'
import * as wire from './codex-socket.js'
import { CompatModelClient } from './compat-model-client.js'
import { codexCliRequestHeaders } from './provider-cli-identity.js'

const tool = { type: 'function_call', name: 'read', call_id: 'c1', arguments: '{}' }
const started = { type: 'response.created', response: { id: 'r1' } }
const staged = { type: 'response.output_item.done', output_index: 0, item: tool }
const completed = { type: 'response.completed', response: { id: 'r1', status: 'completed', output: [tool] } }
const failed = { type: 'response.failed', response: { id: 'r1', error: { code: 'rejected', message: 'failed' } } }

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

async function collect(recover: boolean, frames: unknown[], debugSink?: LlmDebugRecorder) {
  const open = vi.spyOn(wire, 'openCodexSocket').mockRejectedValue(new Error('upgrade refused'))
  const cancel = vi.fn()
  const fetch = vi.fn(async () => new Response(new ReadableStream({
    start(controller) {
      const text = frames.map(frame => 'data: ' + (frame === '[DONE]' ? frame : JSON.stringify(frame)) + '\n\n').join('')
      controller.enqueue(Buffer.from(text))
      // A gateway may keep the stream open even after the terminal event.
    },
    cancel
  }), { headers: { 'content-type': recover ? 'text/plain' : 'text/event-stream' } }))
  vi.stubGlobal('fetch', fetch)
  const client = new CompatModelClient({
    baseUrl: 'https://chatgpt.com/backend-api/codex/responses', model: 'gpt-6.2-sol', apiKey: 'fixture-secret',
    headers: codexCliRequestHeaders({ accountId: 'fixture-account', sessionId: 'fixture-session' }),
    authType: 'oauth', presetSource: 'codex', endpointFormat: 'custom_endpoint',
    codexTransport: recover ? 'websocket' : 'http', retry: { maxAttempts: 0 }, streamIdleTimeoutMs: 100, debugSink
  })
  const chunks: ModelStreamChunk[] = []
  for await (const chunk of client.stream({
    threadId: 'thread', turnId: 'turn', model: client.model, systemPrompt: 'test',
    prefix: [], history: [], tools: [], abortSignal: new AbortController().signal,
    [kunAgentTransfer]: () => undefined, trace: { roundId: 'round', purpose: 'assistant', step: 0 }
  })) chunks.push(chunk)
  expect(open).toHaveBeenCalledTimes(recover ? 1 : 0)
  expect(fetch).toHaveBeenCalledOnce()
  expect(cancel).toHaveBeenCalledOnce()
  return chunks
}

describe.each([true, false])('Codex HTTP terminal events (WebSocket fallback %s)', recover => {
  it('commits a validated completion once without waiting for EOF or [DONE]', async () => {
    const chunks = await collect(recover, [started, staged, completed])
    expect(chunks).toMatchObject([
      { kind: 'tool_call_complete', callId: 'c1' },
      { kind: 'completed', stopReason: 'tool_calls' }
    ])
  })

  it('settles the model call even when the full trace clone never gets EOF', async () => {
    const debug = new LlmDebugRecorder()
    const chunks = await collect(recover, [started, staged, completed], debug)
    expect(chunks.at(-1)).toMatchObject({ kind: 'completed', stopReason: 'tool_calls' })
    expect(debug.activeCaptureCount).toBe(0)
    expect(debug.snapshot()[0].exchanges.at(-1)).toMatchObject({
      status: 'completed', response: { body: { text: expect.stringContaining('response.completed'), truncated: true } }
    })
  }, 2_000)

  it.each([
    ['failed response', [started, staged, failed]],
    ['failure before completion', [started, staged, failed, completed]],
    ['buffered failure after completion', [started, staged, completed, failed]],
    ['missing terminal event', [started, staged, '[DONE]']],
    ['duplicate function call', [started, staged, staged, completed]],
    ['malformed response ID', [started, staged, { ...completed, response: { ...completed.response, id: null } }]],
    ['crossed response IDs', [started, staged, { ...completed, response: { ...completed.response, id: 'other' } }]],
    ['incomplete terminal event', [started, staged, { ...completed, response: { id: 'r1', status: 'incomplete' } }]]
  ] as const)('drops staged calls after %s', async (_name, frames) => {
    const chunks = await collect(recover, [...frames])
    expect(chunks.some(c => c.kind === 'tool_call_complete' || c.kind === 'retrying')).toBe(false)
    expect(chunks.find(c => c.kind === 'error')).toMatchObject({ kind: 'error' })
    expect(chunks.some(c => c.kind === 'error' && c.code === 'stream_idle_timeout')).toBe(false)
  })
})

it('does not replay interrupted Codex HTTP when a hosted tool may have run', async () => {
  const fetchImpl = vi.fn(async () => new Response(
    `data: ${JSON.stringify(started)}\n\ndata: ${JSON.stringify(staged)}\n\n`,
    { headers: { 'content-type': 'text/event-stream' } }
  ))
  const client = new CompatModelClient({
    baseUrl: 'https://chatgpt.com/backend-api/codex/responses', model: 'gpt-5.5', apiKey: 'fixture-secret',
    endpointFormat: 'custom_endpoint', codexTransport: 'http', fetchImpl,
    retry: { maxAttempts: 2, initialDelayMs: 0 }
  })
  const chunks: ModelStreamChunk[] = []
  for await (const chunk of client.stream({
    threadId: 'thread', turnId: 'turn', model: client.model, systemPrompt: 'test',
    prefix: [], history: [], tools: [], abortSignal: new AbortController().signal
  })) chunks.push(chunk)
  expect(fetchImpl).toHaveBeenCalledOnce()
  expect(chunks).toMatchObject([{ kind: 'error', code: 'stream_truncated', failure: { failoverAllowed: false } }])
})

describe('Codex HTTP recovery response probe', () => {
  it.each([
    ['text/plain', '<html>private-value</html>'],
    ['application/json', JSON.stringify({ ...completed.response, output_text: 'private-value' })],
    ['application/problem+json', JSON.stringify({ error: { message: 'private-value', code: 'private-value' } })]
  ])('rejects a non-streaming %s body without disclosing it', async (type, body) => {
    const response = new Response(body, { headers: { 'content-type': type } })
    const result = await codexHttpRecoveryResponse(response, 'handshake_failed', new AbortController().signal, 2048, 100)
    expect(result).toMatchObject({ kind: 'error', failure: { failoverAllowed: false } })
    expect(JSON.stringify(result)).not.toContain('private-value')
  })

  it('stops probing at the byte limit even if the sender holds the connection open', async () => {
    const cancel = vi.fn()
    const response = new Response(new ReadableStream({
      start(controller) { controller.enqueue(Buffer.from(' '.repeat(32))) }, cancel
    }))
    const result = await codexHttpRecoveryResponse(response, 'handshake_failed', new AbortController().signal, 32, 100)
    expect(result).toMatchObject({ kind: 'error', failure: { category: 'unavailable', failoverAllowed: false } })
    expect(cancel).toHaveBeenCalledOnce()
  })

  it('propagates cancellation while waiting for the first bytes without awaiting a stuck cancel', async () => {
    const stop = new AbortController()
    const cancel = vi.fn(() => new Promise<void>(() => {}))
    const pending = codexHttpRecoveryResponse(new Response(new ReadableStream({ cancel })),
      'handshake_failed', stop.signal, 2048, 30_000)
    stop.abort()
    expect(await pending).toMatchObject({ kind: 'error', failure: { failoverAllowed: false } })
    expect(cancel).toHaveBeenCalledOnce()
  })
})
