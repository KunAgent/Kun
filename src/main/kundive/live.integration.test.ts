import { randomUUID } from 'node:crypto'
import { afterEach, expect, it, vi } from 'vitest'
import { data, fake, host, launch, network, owner, post, provider, settings, task } from './integration.test-support'
import { catalogFromSnapshot } from './runtime'

const baseUrl = 'https://api.openai.com/v1'
const official = { ...provider, baseUrl, endpoints: { responses: baseUrl, chat_completions: baseUrl },
  authType: 'api-key', credentialStatus: 'ready', models: [] }
const account = { providerId: 'one', accountId: 'acct', name: 'Test' }
const selection = { providerId: account.providerId, accountId: account.accountId, model: 'gpt-live-1.2' }
const sdp = ['v=0', 'm=audio 9 UDP/TLS/RTP/SAVPF 111', 'a=rtpmap:111 opus/48000/2',
  'm=video 9 UDP/TLS/RTP/SAVPF 100', 'a=rtpmap:100 H264/90000', 'm=application 9 UDP/DTLS/SCTP webrtc-datachannel', ''].join('\r\n')
const answer = `${sdp}a=recvonly\r\n`

afterEach(() => vi.useRealTimers())

it('selects only direct, ready API accounts, even without any chat or speech models', () => {
  const rejected = [
    { authType: 'oauth' }, { kind: 'gemini-code-assist' }, { credentialStatus: 'missing' }, { enabled: false },
    { baseUrl: `${baseUrl}.invalid` }, { endpoints: { responses: 'https://relay.invalid' } },
    { customHeaderNames: ['X-Relay'] }, { generatedHeaderNames: ['X-Relay'] }, { useProxy: true }
  ]
  expect(catalogFromSnapshot({ ...data, providers: [official, ...rejected.map((patch, i) =>
    ({ ...official, ...patch, id: `excluded-${i}` }))] })).toMatchObject({ liveAccounts: [account], models: [] })
})

it('does not offer the Live media model to the chat planner when listed by a provider', () => {
  const profile = { ...official, models: [selection.model, 'writer'] }
  expect(catalogFromSnapshot({ ...data, providers: [profile] })).toMatchObject({ liveAccounts: [account], models: [{ model: 'writer' }] })
})

const google = 'https://generativelanguage.googleapis.com/v1beta'
const googleBase = `${google}/openai`
async function setup(gemini = false) {
  const key = host.liveKey = vi.fn(async () => 'fixture-key')
  const billable = vi.fn(async (_request: RequestInit) => Response.json({ transport: { sdp: answer } }))
  vi.stubGlobal('fetch', (url: string, init: RequestInit) => url === `${baseUrl}/live/sessions`
    ? billable(init) : network(url, init))
  Object.assign(data.providers[0], official, gemini ? { baseUrl: googleBase, endpoints: { chat_completions: googleBase } } : {})
  const capture = vi.fn(async () => ({ image: 'fixture-jpeg', token: 'native-token', controls: [] }))
  const access = { screen: true, accessibility: false, input: false }
  fake.native.request.mockImplementation(async (op: string) => {
    if (op === 'request' || op === 'permissions') return access
    if (op === 'windows') return [{ id: 805, app: 'Fixture', title: 'Doc' }]
    if (op === 'frame') return capture()
    if (op === 'clear') return null
    throw new Error('unexpected native write')
  })
  const { panel } = await launch()
  const config = await panel.invoke('config')
  expect(config).toMatchObject({ liveAccounts: [account], models: [] })
  expect(JSON.stringify(config)).not.toMatch(/secret|fixture-key/)
  await panel.invoke('permissions', 'live-screen')
  expect(fake.native.request).toHaveBeenCalledWith('request', { kind: 'screen' })
  expect(await panel.invoke('live-windows')).toEqual([{ id: 1, app: 'Fixture', title: 'Doc' }])
  const id = randomUUID()
  const request = { id, selection: gemini ? { ...selection, model: 'gemini-live-1' } : selection, windowId: 1, revision: 7, microphone: true, image: true }
  const start = () => panel.invoke('live-start', request)
  const exchange = () => panel.invoke('live-exchange', { id, sdp })
  const frame = () => panel.invoke('live-frame', id)
  const state = () => panel.webContents.send.mock.calls.filter(([key]) => key === 'kundive:state').at(-1)?.[1]
  const permit = (types = ['audio']) => new Promise(resolve => {
    fake.isolated.setPermissionRequestHandler.mock.calls[0][0](panel.webContents, 'media', resolve,
      { isMainFrame: true, requestingUrl: panel.webContents.getURL(), mediaTypes: types })
  })
  return { panel, request, start, exchange, frame, permit, state, key, billable, capture, access }
}

it('keeps only a fully started opt-in call alive off focus and clears its marks on emergency stop', async () => {
  vi.useFakeTimers()
  const { panel, request, start, exchange, frame, state } = await setup()
  Object.assign(request, { keepListening: true })
  await start()
  expect(state().keepListening).toBeUndefined()
  await exchange()
  await frame()
  expect(state()).toMatchObject({ live: true, keepListening: true })
  await panel.invoke('annotate', { shape: 'circle' })
  expect(fake.overlay.show).toHaveBeenCalledWith({ shape: 'circle' })
  fake.overlay.clear.mockClear()
  panel.isFocused = () => false
  panel.emit('blur')
  await expect(panel.invoke('annotate', { shape: 'arrow' })).rejects.toThrow()
  await vi.advanceTimersByTimeAsync(1000)
  expect(await frame()).toBe('fixture-jpeg')
  fake.shortcut.register.mock.calls[0][1]()
  expect(state().phase).toBe('stopped')
  expect(fake.overlay.clear).toHaveBeenCalled()
  expect(fake.shortcut.unregister).toHaveBeenCalledOnce()
  await expect(frame()).rejects.toThrow()
})

it('still stops on blur during early setup even if background was requested', async () => {
  const { panel, request, start, exchange, state, billable } = await setup()
  Object.assign(request, { keepListening: true })
  await start()
  panel.emit('blur')
  expect(state().phase).toBe('stopped')
  await expect(exchange()).rejects.toThrow()
  expect(fake.shortcut.unregister).toHaveBeenCalledOnce()
  expect(billable).not.toHaveBeenCalled()
})

it('keeps grants exclusive, never sends the preflight, and submits only SDP once from Main', async () => {
  const { panel, request, start, exchange, frame, permit, state, key, billable, capture } = await setup()
  expect(await permit()).toBe(false)
  for (const change of [{ image: false }, { microphone: false }, { windowId: 805 }, { windowId: 0 },
    { desktop: true }, { selection: { ...selection, model: 'writer' } }, { controls: true }]) {
    await expect(panel.invoke('live-start', { ...request, ...change })).rejects.toThrow()
  }
  expect(capture).not.toHaveBeenCalled()
  await start()
  expect(state()).toMatchObject({ phase: 'listening', live: true })
  expect(capture).toHaveBeenCalledOnce()
  expect(key).not.toHaveBeenCalled()
  expect(await permit(['video', 'audio'])).toBe(false)
  expect(await permit()).toBe(true)
  await expect(panel.invoke('start', task)).rejects.toThrow()
  await expect(panel.invoke('dictate', { action: 'begin', id: 3 })).rejects.toThrow()
  await expect(panel.invoke('live-exchange', { ...request, sdp, url: 'https://wrong.invalid' })).rejects.toThrow()
  await expect(panel.invoke('live-exchange', { id: request.id, sdp: 'v=0' })).rejects.toThrow()
  expect(await exchange()).toBe(answer)
  expect(key).toHaveBeenCalledWith(settings, 'one', 'acct')
  expect(billable).toHaveBeenCalledOnce()
  const [init] = billable.mock.calls[0]
  expect(init).toMatchObject({ method: 'POST', redirect: 'error', headers: { Authorization: 'Bearer fixture-key' } })
  expect(JSON.parse(String(init.body))).toEqual({ session: { model: selection.model, instructions: expect.any(String) },
    transport: { type: 'webrtc', sdp } })
  expect(await permit()).toBe(false)
  await panel.invoke('live-end', { id: randomUUID() })
  await expect(panel.invoke('live-frame', randomUUID())).rejects.toThrow()
  expect(await frame()).toBe('fixture-jpeg')
  expect(capture).toHaveBeenCalledTimes(2)
  expect(fake.native.request.mock.calls.filter(([op]) => op === 'frame')).toEqual(
    Array(2).fill(['frame', { windowId: 805 }]))
  expect(fake.native.request.mock.calls.filter(([op]) => op === 'clear' || op === 'observe')).toHaveLength(0)
  expect(fake.spawn).not.toHaveBeenCalled()
  expect(JSON.stringify([panel.webContents.send.mock.calls, owner.webContents.send.mock.calls]))
    .not.toMatch(/fixture-key|fixture-jpeg|native-token|rtpmap/)
  expect(post).not.toHaveBeenCalled()
  expect(fake.asr).not.toHaveBeenCalled()
  await expect(exchange()).rejects.toThrow()
  expect(billable).toHaveBeenCalledOnce()
  expect(state().phase).toBe('error')
})

it.each(['denied', 'bad-answer', 'oversized'])('fails closed on %s without retrying or disclosing response data', async reason => {
  const { start, exchange, billable, frame, state } = await setup()
  await start()
  billable.mockImplementationOnce(async () => {
    if (reason === 'denied') return new Response('private-provider-error', { status: 403 })
    if (reason === 'bad-answer') return Response.json({ transport: { sdp: 'private-provider-error' } })
    return Response.json({ transport: { sdp: answer }, padding: ' '.repeat(262_144) })
  })
  await expect(exchange()).rejects.toThrow('kundive: unavailable')
  expect(state()).toMatchObject({ phase: 'error', code: 'live-failed' })
  expect(JSON.stringify(state())).not.toContain('private-provider-error')
  await expect(frame()).rejects.toThrow()
  await expect(exchange()).rejects.toThrow()
  expect(billable).toHaveBeenCalledOnce()
})

it.each(['stale', 'unsafe'])('fails before mic or billing when the first native observation is %s', async code => {
  const { start, state, capture, permit, key, billable } = await setup()
  capture.mockRejectedValueOnce(new Error(code))
  await expect(start()).rejects.toThrow()
  expect(await permit()).toBe(false)
  expect(key).not.toHaveBeenCalled()
  expect(billable).not.toHaveBeenCalled()
  expect(state()).toMatchObject({ phase: 'error', code })
})

it('revalidates the exact account even if the revision did not change during key retrieval', async () => {
  const { start, key, exchange, billable, state } = await setup()
  await start()
  key.mockImplementationOnce(async () => { data.providers[0].accountId = 'replaced'; return 'old-key' })
  await expect(exchange()).rejects.toThrow()
  expect(state()).toMatchObject({ phase: 'error', code: 'changed' })
  expect(billable).not.toHaveBeenCalled()
})

it('aborts negotiation on blur and refuses the late answer and the old window handle', async () => {
  const { panel, start, exchange, billable, state, frame } = await setup()
  await start()
  let respond!: (result: Response) => void
  billable.mockImplementationOnce(async () => new Promise<Response>(resolve => { respond = resolve }))
  const pending = exchange()
  await vi.waitFor(() => expect(billable).toHaveBeenCalledOnce())
  panel.emit('blur')
  expect(billable.mock.calls[0][0].signal?.aborted).toBe(true)
  respond(Response.json({ transport: { sdp: answer } }))
  await expect(pending).rejects.toThrow()
  await expect(frame()).rejects.toThrow()
  await expect(start()).rejects.toThrow()
  expect(state().phase).toBe('stopped')
})

it.each(['stop', 'hide', 'revoked', 'changed', 'unsafe', 'replaced'])('drops a captured frame after %s', async reason => {
  const { panel, start, exchange, frame, state, capture, access } = await setup()
  await start()
  await exchange()
  capture.mockImplementationOnce(async () => {
    if (reason === 'stop') await panel.invoke('stop')
    if (reason === 'hide') panel.emit('hide')
    if (reason === 'revoked') access.screen = false
    if (reason === 'changed') data.revision++
    if (reason === 'unsafe') throw new Error('unsafe')
    if (reason === 'replaced') throw new Error('stale')
    return { image: 'never-return', token: 'stale', controls: [] }
  })
  await expect(frame()).rejects.toThrow('kundive: unavailable')
  await expect(frame()).rejects.toThrow()
  expect(['error', 'stopped']).toContain(state().phase)
  expect(fake.native.stop).toHaveBeenCalled()
  expect(capture).toHaveBeenCalledTimes(2)
})

it('enforces one outstanding capture and closes an abandoned connection', async () => {
  const { start, exchange, frame, state, capture } = await setup()
  vi.useFakeTimers()
  await start()
  await exchange()
  await frame()
  await vi.advanceTimersByTimeAsync(1000)
  expect(await frame()).toBe('fixture-jpeg')
  expect(capture).toHaveBeenCalledTimes(3)
  await vi.advanceTimersByTimeAsync(18_001)
  expect(state()).toMatchObject({ phase: 'error', code: 'live-timeout' })
  await expect(frame()).rejects.toThrow()
})

it('refuses overlapping frame pulls instead of queueing or sending late pixels', async () => {
  const { start, exchange, frame, state, capture } = await setup()
  await start()
  await exchange()
  const results = await Promise.allSettled([frame(), frame()])
  expect(results.map(r => r.status)).toEqual(['rejected', 'rejected'])
  expect(capture).toHaveBeenCalledOnce()
  expect(state().phase).toBe('error')
})

it('retires the target on stop while the preflight image is in flight', async () => {
  const { start, capture, panel, permit, key, billable, state } = await setup()
  capture.mockImplementationOnce(async () => {
    await panel.invoke('stop')
    return { image: 'discard', token: 'expired', controls: [] }
  })
  await expect(start()).rejects.toThrow()
  await expect(start()).rejects.toThrow()
  expect(state().phase).toBe('stopped')
  expect(capture).toHaveBeenCalledOnce()
  expect(await permit()).toBe(false)
  expect(key).not.toHaveBeenCalled()
  expect(billable).not.toHaveBeenCalled()
})

it('expires an unanswered mic prompt and never bills it', async () => {
  const { start, exchange, permit, state, billable } = await setup()
  vi.useFakeTimers()
  await start()
  await vi.advanceTimersByTimeAsync(40_000)
  expect(state()).toMatchObject({ phase: 'error', code: 'live-timeout' })
  expect(await permit()).toBe(false)
  await expect(exchange()).rejects.toThrow()
  expect(billable).not.toHaveBeenCalled()
})

it('cuts off a healthy call at five minutes, even when frames keep coming', async () => {
  const { start, exchange, frame, state, billable } = await setup()
  vi.useFakeTimers()
  await start()
  await exchange()
  for (let i = 0; i < 20; i++) {
    await frame()
    await vi.advanceTimersByTimeAsync(15_000)
  }
  expect(state()).toMatchObject({ phase: 'error', code: 'live-timeout' })
  await expect(frame()).rejects.toThrow()
  expect(billable).toHaveBeenCalledOnce()
})


it('creates a non-stored Google interaction and negotiates only with the selected provider', async () => {
  const { start, exchange, frame, key } = await setup(true)
  const postGoogle = vi.fn(async (url: string, _init: RequestInit) => Response.json(
    url.endsWith('/interactions') ? { id: 'call_1' } : { answer_sdp: answer }))
  vi.stubGlobal('fetch', (url: string, init: RequestInit) => url.startsWith(google) ? postGoogle(url, init) : network(url, init))
  await start()
  expect(await exchange()).toBe(answer)
  expect(await frame()).toBe('fixture-jpeg')
  expect(key).toHaveBeenCalledOnce()
  expect(postGoogle.mock.calls.map(([url, init]) => {
    expect(init).toMatchObject({ method: 'POST', redirect: 'error', headers: { 'x-goog-api-key': 'fixture-key' } })
    return [url, JSON.parse(String(init.body))]
  })).toEqual([
    [`${google}/interactions`, { model: 'gemini-live-1', system_instruction: expect.any(String), store: false }],
    [`${google}/interactions/call_1:webrtc`, { offer_sdp: sdp }]
  ])
})

it('rejects a Google model on an OpenAI account before capture or key access', async () => {
  const { request, start, capture, key } = await setup()
  request.selection = { ...selection, model: 'gemini-live-1' }
  await expect(start()).rejects.toThrow()
  expect(capture).not.toHaveBeenCalled()
  expect(key).not.toHaveBeenCalled()
})

it('never uses an untrusted Google interaction path for the SDP request', async () => {
  const { start, exchange } = await setup(true)
  const invalid = vi.fn(async () => Response.json({ id: '../other?query' }))
  vi.stubGlobal('fetch', (url: string, init: RequestInit) => url.startsWith(google) ? invalid() : network(url, init))
  await start()
  await expect(exchange()).rejects.toThrow()
  expect(invalid).toHaveBeenCalledOnce()
})
