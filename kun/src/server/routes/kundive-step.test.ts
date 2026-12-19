import { describe, expect, it, vi } from 'vitest'
import { CompatModelClient } from '../../adapters/model/compat-model-client.js'
import { GeminiCodeAssistModelClient } from '../../adapters/model/gemini-code-assist-model-client.js'
import { MultiProviderModelClient } from '../../adapters/model/multi-provider-model-client.js'
import { RoutePoolModelClient } from '../../adapters/model/route-pool-model-client.js'
import type { ModelCapabilityMetadata } from '../../contracts/capabilities-core.js'
import type { ModelConnectionProfile } from '../../contracts/model-connections.js'
import { emptyUsageSnapshot } from '../../contracts/usage.js'
import type { ModelClient, ModelRequest, ModelStreamChunk } from '../../ports/model-client.js'
import { LlmDebugRecorder } from '../../services/llm-debug-recorder.js'
import type { JsonResponse } from '../response.js'
import { Router } from '../router.js'
import { registerModelUtilityRoutes } from './model-utility.js'
import type { ServerRuntime } from './server-runtime.js'

const path = '/v1/internal/kundive-step'
const input = { purpose: 'kundive-step', revision: 7, metadataRevision: 5, providerId: 'default', accountId: 'account:one', model: 'planner',
  messages: [{ role: 'system', content: 'private system' }, { role: 'user', content: 'private window' }], timeoutMs: 30_000 }
// One black pixel, encoded locally.
const image = { mimeType: 'image/jpeg', data: '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAABAAEDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAj/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFAEBAAAAAAAAAAAAAAAAAAAAAP/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/AJ/AB//Z' }
const vision: ModelCapabilityMetadata = { id: input.model, inputModalities: ['text', 'image'], outputModalities: ['text'],
  supportsToolCalling: false, messageParts: ['text', 'image_url'] }
const profile: ModelConnectionProfile = { id: input.providerId, accountId: input.accountId, name: 'One', kind: 'http',
  endpointFormat: 'chat_completions', authType: 'none', credentialStatus: 'not-required', useProxy: false,
  configured: true, models: [input.model] }
const success: ModelStreamChunk[] = [{ kind: 'assistant_reasoning_delta', text: 'private reasoning' },
  { kind: 'assistant_text_delta', text: 'private output' }, { kind: 'usage', usage: { ...emptyUsageSnapshot(), totalTokens: 42 } },
  { kind: 'completed', stopReason: 'stop' }]

function fixture(stream: ModelClient['stream'] = async function* (request) {
  await request.beforeProviderDispatch?.()
  yield* success
}) {
  const snapshot = { revision: 7, metadataRevision: 5, providers: [{ ...profile }] }
  const registry = { snapshot: vi.fn(async () => snapshot), assertActiveConfiguration: vi.fn(async (_revision: number) => {}) }
  const recorder = { attribution: { threadId: 'ledger', turnId: 'step' }, observe: vi.fn(), finish: vi.fn(async () => {}) }
  const begin = vi.fn(async () => recorder)
  const modelCapabilities = vi.fn<() => ModelCapabilityMetadata | undefined>(() => undefined)
  const client = { stream: vi.fn(stream) }
  const runtime = { runtimeToken: 'local', insecure: true, modelConnections: registry, modelClient: client,
    modelGateway: { usage: { begin }, modelCapabilities } } as unknown as ServerRuntime
  const router = new Router()
  registerModelUtilityRoutes(router, runtime)
  async function call(body: unknown = input, options: { auth?: string; signal?: AbortSignal; url?: string } = {}) {
    const url = options.url ?? path
    const request = new Request(`http://localhost${url}`, { method: 'POST', signal: options.signal,
      headers: { authorization: options.auth ?? 'Bearer local', 'content-type': 'application/json' },
      body: typeof body === 'string' ? body : JSON.stringify(body) })
    const response = await router.match('POST', url)!.handler(request, { params: {} }) as JsonResponse
    return { status: response.status, data: JSON.parse(response.body) }
  }
  return { call, client, runtime, registry, snapshot, recorder, begin, modelCapabilities }
}

describe('private kundive step', () => {
  it('requires the runtime bearer even in insecure mode and does not extend the public utility', async () => {
    const f = fixture()
    for (const auth of ['', 'Bearer gateway', 'Bearer local extra', 'Basic local']) {
      expect(await f.call(input, { auth })).toMatchObject({ status: 401, data: { ok: false } })
    }
    expect((await f.call(input, { url: '/v1/model-requests' })).status).toBe(400)
    expect((await f.call({ ...input, accountId: undefined }, { url: '/v1/model-requests' })).status).toBe(400)
    expect(f.registry.snapshot).not.toHaveBeenCalled()
    expect(f.client.stream).not.toHaveBeenCalled()
  })

  it('allows exactly two ordered plain messages and a single canonical, bounded JPEG', async () => {
    const f = fixture()
    const [system, user] = input.messages
    for (const extra of [{ tools: [] }, { timeoutMs: 29999 }, { timeoutMs: undefined }, { purpose: 'provider-test' },
      { revision: undefined }, { revision: -1 }, { metadataRevision: -1 },
      { accountId: '' }, { accountId: null }, { accountId: undefined }, { model: ' ' }, { providerId: ' default' }, { messages: [user, system] },
      { messages: [system, user, user] }, { messages: [system, { ...user, extra: true }] },
      { messages: [system, { ...user, content: [{ type: 'image_url', image_url: 'https://example.test' }] }] },
      { image: [image] }, { image: { ...image, url: 'https://example.test' } }, { image: { ...image, mimeType: 'image/png' } },
      ...['data:image/jpeg;base64,' + image.data, 'https://example.test', image.data + '\n', image.data + '=',
        'YWJj', '/9j/2Q==', image.data.slice(0, -4)].map((data) => ({ image: { ...image, data } }))]) {
      expect(await f.call({ ...input, ...extra })).toMatchObject({ status: 400, data: { ok: false } })
    }
    const malformed = await f.call('{"key":private window}')
    expect(malformed.status).toBe(400)
    expect(JSON.stringify(malformed)).not.toContain('private')
    expect((await f.call({ ...input, messages: [system, { ...user, content: '中'.repeat(700_000) }] })).status).toBe(413)
    expect(f.client.stream).not.toHaveBeenCalled()
  })

  it('checks decoded length even when encoded lengths match, and caps frame dimensions', async () => {
    const f = fixture()
    f.modelCapabilities.mockReturnValue(vision)
    const bytes = Buffer.from(image.data, 'base64')
    const padded = (size: number) => ({ ...image, data: Buffer.concat([
      bytes.subarray(0, -2), Buffer.alloc(size - bytes.length), bytes.subarray(-2)
    ]).toString('base64') })
    const limit = 1024 * 1024
    expect((await f.call({ ...input, image: padded(limit + 1) })).status).toBe(400)
    expect((await f.call({ ...input, image: padded(limit) })).data.ok).toBe(true)
    bytes.writeUInt16BE(65535, bytes.indexOf(Buffer.from([0xff, 0xc0])) + 5)
    expect((await f.call({ ...input, image: { ...image, data: bytes.toString('base64') } })).status).toBe(400)
    expect(f.client.stream).toHaveBeenCalledTimes(1)
    expect(f.modelCapabilities).toHaveBeenCalledWith(input.model, input.providerId)
  })

  it('pins the exact account, supports unknown text models and records only usage metadata', async () => {
    const f = fixture()
    expect((await f.call()).data).toEqual({ ok: true, text: 'private output' })
    const request = f.client.stream.mock.calls[0][0]
    expect(request).toMatchObject({ providerId: 'default', accountId: 'account:one', model: 'planner', tools: [],
      privateModelUtility: true, maxRetryAttempts: 0, systemPrompt: 'private system', history: [{ text: 'private window' }] })
    expect(request.attachments).toBeUndefined()
    expect(request.gatewayRouting).toBeUndefined()
    expect(f.registry.assertActiveConfiguration).toHaveBeenCalledTimes(2)
    expect(f.begin).toHaveBeenCalledWith(expect.objectContaining({ source: 'utility', client: expect.objectContaining({ name: input.purpose }) }))
    expect(f.recorder.observe).toHaveBeenCalledWith(success[2])
    expect(JSON.stringify([f.begin.mock.calls, f.recorder.observe.mock.calls])).not.toContain('private')
    expect(f.recorder.finish).toHaveBeenCalledWith('completed')
  })

  it('never inherits vision or model access from another connection, stale evidence or an unknown default', async () => {
    const f = fixture()
    f.snapshot.providers.push({ ...profile, id: 'other', accountId: 'account:two', models: ['other-model', 'planner'],
      modelCapabilities: { planner: vision } })
    expect((await f.call({ ...input, image })).status).toBe(409)
    expect((await f.call({ ...input, accountId: 'account:two' })).status).toBe(409)
    expect((await f.call({ ...input, model: 'other-model' })).status).toBe(409)
    f.modelCapabilities.mockReturnValue(vision)
    for (const cap of [{ ...vision, inputModalities: ['text'] as const },
      { ...vision, evidence: { inputModalities: { source: 'adapter', status: 'unknown' } } },
      { ...vision, evidence: { inputModalities: { source: 'provider', status: 'verified', stale: true } } }]) {
      f.snapshot.providers[0].modelCapabilities = { planner: cap as ModelCapabilityMetadata }
      expect((await f.call({ ...input, image })).status).toBe(409)
    }
    expect(f.client.stream).not.toHaveBeenCalled()
    expect((await f.call()).data.ok).toBe(true)
  })

  it('fails closed for inactive, ambiguous, non-chat and unbound accounts or models', async () => {
    const f = fixture()
    for (const patch of [{ enabled: false }, { configured: false }, { credentialStatus: 'missing' },
      { credentialStatus: 'unreadable' }, { kind: 'agent-sdk' }, { kind: 'gemini-cli-api' }, { kind: 'cursor-sdk' },
      { kind: 'antigravity-cli' }, { models: [] }, { modelCapabilities: { planner: { ...vision, outputModalities: ['image'] } } }]) {
      f.snapshot.providers[0] = { ...profile, ...patch } as ModelConnectionProfile
      expect((await f.call()).status).toBe(409)
    }
    for (const model of ['auto', '*', 'text-embedding-3-large', 'whisper-1', 'gpt-image-1', 'voice-tts', 'video-gen']) {
      f.snapshot.providers[0] = { ...profile, models: [model] }
      expect((await f.call({ ...input, model })).status).toBe(409)
    }
    f.snapshot.providers = [profile, { ...profile, id: 'Default' }]
    expect((await f.call()).status).toBe(409)
    f.snapshot.providers = [{ ...profile, id: 'route-gateway:local' }]
    expect((await f.call({ ...input, providerId: 'route-gateway:local' })).status).toBe(409)
    expect(f.begin).not.toHaveBeenCalled()
    expect(f.client.stream).not.toHaveBeenCalled()
  })

  it.each(['revision', 'metadataRevision'] as const)('refuses the same model with a changed %s before admission or dispatch', async field => {
    const f = fixture()
    const updated = { ...f.snapshot, [field]: f.snapshot[field] + 1 }
    f.registry.snapshot.mockResolvedValueOnce(updated)
    expect((await f.call()).status).toBe(409)
    expect(f.client.stream).not.toHaveBeenCalled()
    expect(f.begin).not.toHaveBeenCalled()
    f.registry.snapshot.mockResolvedValueOnce(f.snapshot).mockResolvedValueOnce(updated)
    expect((await f.call()).data.ok).toBe(false)
    expect(f.recorder.finish).toHaveBeenCalledWith('failed')
    expect(f.recorder.observe).not.toHaveBeenCalled()
  })

  it('rechecks the pinned identity, revision and capabilities after queuing before sending', async () => {
    for (const changed of [{ accountId: 'replacement' }, { models: [] }, { modelCapabilities: {} }, { enabled: false }]) {
      const wire = vi.fn()
      const f = fixture(async function* (request) {
        await request.beforeProviderDispatch?.()
        wire()
        yield* success
      })
      const selected = { ...profile, modelCapabilities: { planner: vision } }
      f.registry.snapshot.mockResolvedValueOnce({ ...f.snapshot, providers: [selected] })
        .mockResolvedValueOnce({ ...f.snapshot, providers: [{ ...selected, ...changed }] })
      expect((await f.call({ ...input, image })).data.ok).toBe(false)
      expect(wire).not.toHaveBeenCalled()
      expect(f.recorder.finish).toHaveBeenCalledWith('failed')
    }
    const f = fixture()
    f.registry.assertActiveConfiguration.mockRejectedValueOnce(new Error('private configuration'))
    expect((await f.call()).data.ok).toBe(false)
    expect(f.client.stream).not.toHaveBeenCalled()
  })

  it('rejects tools, incomplete streams, empty / oversized output and echoed errors without partial output', async () => {
    const text = success[1]
    const cases: ModelStreamChunk[][] = [[text], [success[3]], [text, { kind: 'completed', stopReason: 'length' }],
      [text, { kind: 'tool_call_delta', callId: '1' }], [text, { kind: 'tool_call_complete', callId: '1', toolName: 'x', arguments: {} }],
      [text, { kind: 'error', message: 'private echo' }], [{ kind: 'assistant_text_delta', text: 'x'.repeat(65537) }, success[3]]]
    for (const chunks of cases) {
      const f = fixture(async function* () { yield* chunks })
      expect((await f.call()).data).toEqual({ ok: false, message: expect.not.stringContaining('private') })
      expect(f.recorder.finish).toHaveBeenCalledWith('failed')
    }
  })

  it('propagates disconnection and the fixed deadline even to a stalled stream', async () => {
    for (const timeout of [false, true]) {
      const cancel = new AbortController(), deadline = new AbortController()
      const timer = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(deadline.signal)
      try {
        const close = vi.fn(async () => ({ done: true as const, value: undefined }))
        const f = fixture((request: ModelRequest) => ({ [Symbol.asyncIterator]: () => ({
          next: () => new Promise<IteratorResult<ModelStreamChunk>>(() => {
            expect(request.abortSignal.aborted).toBe(false)
            queueMicrotask(() => (timeout ? deadline : cancel).abort())
          }), return: close
        }) }))
        expect((await f.call(input, { signal: cancel.signal })).data.ok).toBe(false)
        expect(timer).toHaveBeenCalledWith(30000)
        expect(f.client.stream.mock.calls[0][0].abortSignal.aborted).toBe(true)
        expect(close).toHaveBeenCalledOnce()
        expect(f.recorder.finish).toHaveBeenCalledWith('cancelled')
      } finally { timer.mockRestore() }
    }
  })

  it('sends exactly one direct HTTP request, without tools, debug capture, failover, auth replay or HTTP probes', async () => {
    const debugSink = new LlmDebugRecorder({ shouldCapture: () => true })
    const primary = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({
      choices: [{ finish_reason: 'stop', message: { content: 'result' } }], usage: { prompt_tokens: 3, completion_tokens: 2 }
    }))
    const backup = vi.fn<typeof fetch>()
    const resolveCredentials = vi.fn(async () => ({ apiKey: 'test', refreshable: true }))
    const pinned = new CompatModelClient({ providerId: 'default', baseUrl: 'https://api.deepseek.com', apiKey: '',
      resolveCredentials, model: 'ambient', modelCapabilities: () => vision, debugSink, fetchImpl: primary })
    const ambient = new CompatModelClient({ providerId: 'backup', baseUrl: 'https://backup.invalid', apiKey: 'test',
      model: 'planner', fetchImpl: backup })
    const direct = new MultiProviderModelClient({ default: ambient, providers: new Map([['default', pinned], ['backup', ambient]]) })
    const routed = new RoutePoolModelClient(direct, [], () => vision)
    routed.replaceFailoverGroups([{ providerId: 'default', strategy: 'order',
      members: [{ providerId: 'default', enabled: true, models: ['planner'] }],
      fallbackTargets: [{ providerId: 'backup', modelId: 'planner' }] }])
    const f = fixture(routed.stream.bind(routed))
    f.snapshot.providers[0].modelCapabilities = { planner: vision }
    expect((await f.call({ ...input, image })).data).toEqual({ ok: true, text: 'result' })
    const body = JSON.parse(String(primary.mock.calls[0][1]?.body))
    expect(body.model).toBe(input.model)
    expect(body.tools).toBeUndefined()
    expect(body.messages.at(-1).content).toContainEqual({ type: 'image_url', image_url: { url: `data:image/jpeg;base64,${image.data}` } })
    for (const status of [400, 401, 429, 503]) {
      primary.mockResolvedValueOnce(new Response('stream must be set to true: private echo', { status }))
      expect((await f.call()).data).toEqual({ ok: false, message: expect.not.stringContaining('private') })
    }
    expect(primary).toHaveBeenCalledTimes(5)
    expect(resolveCredentials).toHaveBeenCalledTimes(5)
    expect(backup).not.toHaveBeenCalled()
    expect(debugSink.snapshot()).toEqual([])
    expect(JSON.stringify(f.recorder.observe.mock.calls)).not.toContain(image.data)
  })

  it('permits the declared relay name but blocks dispatch to a different wire model', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({
      choices: [{ finish_reason: 'stop', message: { content: 'result' } }]
    }))
    const relay = new CompatModelClient({ providerId: 'default', baseUrl: 'https://relay.invalid', apiKey: 'test',
      model: 'ambient', modelCapabilities: () => ({ ...vision, wireModelId: 'vendor/*' }), fetchImpl })
    const f = fixture(relay.stream.bind(relay))
    expect((await f.call()).data.ok).toBe(false)
    expect(fetchImpl).not.toHaveBeenCalled()
    f.snapshot.providers[0].modelCapabilities = { planner: { ...vision, wireModelId: 'vendor/*' } }
    expect((await f.call()).data.ok).toBe(true)
    expect(JSON.parse(String(fetchImpl.mock.calls[0][1]?.body)).model).toBe('vendor/planner')
    expect(fetchImpl).toHaveBeenCalledOnce()
  })

  it('cancels while waiting for the ledger without dispatching or returning stale output', async () => {
    for (const phase of ['begin', 'finish']) {
      const f = fixture()
      const cancel = new AbortController()
      const hang = () => new Promise<never>(() => queueMicrotask(() => cancel.abort()))
      if (phase === 'begin') f.begin.mockImplementationOnce(hang)
      else f.recorder.finish.mockImplementationOnce(hang)
      expect((await f.call(input, { signal: cancel.signal })).data.ok).toBe(false)
      expect(f.client.stream).toHaveBeenCalledTimes(phase === 'begin' ? 0 : 1)
      expect(f.recorder.finish).toHaveBeenCalledTimes(phase === 'begin' ? 0 : 1)
    }
  })

  it('uses the bound subscription without replaying a denied request', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response('private echo', { status: 401 }))
    const subscription = new GeminiCodeAssistModelClient({ model: 'ambient', fetchImpl, auth: {
      kind: 'gemini-oauth', projectId: 'project', accessToken: 'test', refreshToken: 'test', expiresAt: Date.now() + 3600000
    } })
    const f = fixture(subscription.stream.bind(subscription))
    f.snapshot.providers[0].kind = 'gemini-code-assist'
    expect((await f.call()).data.ok).toBe(false)
    expect(fetchImpl).toHaveBeenCalledOnce()
    expect(JSON.parse(String(fetchImpl.mock.calls[0][1]?.body))).toMatchObject({ model: 'planner', project: 'project' })
  })
})
