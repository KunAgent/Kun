import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppSettingsV1 } from '../../shared/app-settings'
import { mergeKunLabSettings } from '../../shared/app-settings-kun-merge'
import type { DictationCommand, DictationEvent, KundiveState } from '../../shared/kundive'
import type { NativeEvent } from './protocol'
import { registerKundive, type KundiveHost } from './host'
import { catalogFromSnapshot, readCatalog } from './runtime'

const fake = vi.hoisted(() => ({
  native: { request: vi.fn(), stop: vi.fn() }, asr: vi.fn(), access: vi.fn(),
  nativeEvent: vi.fn<(event: NativeEvent) => void>(), spawn: vi.fn(), mic: vi.fn(), ask: vi.fn(),
  power: { on: vi.fn(), getSystemIdleState: () => 'active' },
  main: { handle: vi.fn() }, app: { on: vi.fn(), isPackaged: true, getAppPath: () => '/fake' },
  isolated: { on: vi.fn(), setPermissionCheckHandler: vi.fn(), setPermissionRequestHandler: vi.fn(),
    webRequest: { onBeforeRequest: vi.fn() } }
}))
vi.mock('./native', () => ({ createKundiveNative: (event: (event: NativeEvent) => void) => {
  fake.nativeEvent.mockImplementation(event)
  return fake.native
} }))
vi.mock('./helper', () => ({ spawnKundiveHelper: fake.spawn, supportsKundiveHelper: () => true }))
vi.mock('../services/computer-use-permissions', () => ({ getComputerUsePermissions: fake.access }))
vi.mock('../services/speech-to-text-service', () => ({ requestSpeechTranscription: fake.asr }))
vi.mock('../services/local-whisper-service', () => ({}))
vi.mock('../services/gemini-cli-speech-to-text-service', () => ({}))
vi.mock('../proxy-fetch', () => ({}))
vi.mock('../main-paths', () => ({ resolveNamedPreloadPath: (_: string, id: string) => `${id}.cjs` }))
const openPane = vi.hoisted(() => vi.fn())
vi.mock('electron', () => ({
  shell: { openExternal: openPane },
  screen: { on: vi.fn(), removeListener: vi.fn(), getDisplayMatching: (rect?: { x: number }) =>
    ({ workArea: rect?.x === 1200 ? { x: 1200, y: 40, width: 360, height: 300 }
      : { x: rect?.x ?? -1200, y: 26, width: 1200, height: rect?.x === 0 ? 900 : 710 } }) },
  app: fake.app, ipcMain: fake.main, powerMonitor: fake.power, get BrowserWindow() { return Window },
  session: { fromPartition: () => fake.isolated },
  systemPreferences: { getMediaAccessStatus: fake.mic, askForMediaAccess: fake.ask }
}))

type Handler = (event: unknown, ...args: unknown[]) => Promise<unknown>
class Window extends EventEmitter {
  static all: Window[] = []
  handlers = new Map<string, Handler>()
  webContents = Object.assign(new EventEmitter(), {
    ipc: { handle: (key: string, handler: Handler) => this.handlers.set(key, handler) },
    mainFrame: { url: '', detached: false }, getURL: (): string => this.webContents.mainFrame.url,
    isDestroyed: () => false, setWindowOpenHandler: vi.fn(), send: vi.fn()
  })
  constructor(readonly options: object = {}) { super(); Window.all.push(this) }
  event() { return { sender: this.webContents, senderFrame: this.webContents.mainFrame } }
  invoke(key: string, ...args: unknown[]) { return this.handlers.get(`kundive:${key}`)!(this.event(), ...args) }
  async loadURL(url: string) {
    this.webContents.mainFrame.url = url
    await this.invoke('layout', 'compact')
  }
  destroy = vi.fn()
  isDestroyed = () => this.destroy.mock.calls.length > 0
  setContentProtection = vi.fn()
  isFocused = () => true
  isMinimized = () => false
  focus = vi.fn()
  show = vi.fn()
  setVisibleOnAllWorkspaces = vi.fn()
  getBounds = vi.fn()
  setBounds = vi.fn()
}
const entry = 'file:///fake/out/renderer/index.html'
const selection = { providerId: 'one', accountId: 'acct', model: 'writer' }
const lease = { baseUrl: 'http://127.0.0.1:5010', runtimeToken: 'fake-lease' }
const provider = { id: 'one', accountId: 'acct', name: 'Test', configured: true, credentialStatus: 'not-required',
  kind: 'http', endpointFormat: 'chat_completions', authType: 'none', useProxy: false, models: ['writer', 'foo-tts'] }
const snapshot = () => ({ schemaVersion: 1, proxyRoutingVersion: 1, revision: 7, metadataRevision: 5, providers: [{ ...provider }] })
const task = { windowId: 1, selection, revision: 7, instruction: 'find title', mode: 'guide', image: false, controls: true }
const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
let data: ReturnType<typeof snapshot>
let settings: AppSettingsV1
let owner: Window
let host: KundiveHost
const post = vi.fn()
const network = vi.fn(async (url: string, init: RequestInit) => {
  if (url.endsWith('/v1/model-connections')) return Response.json(data)
  if (url.endsWith('/v1/internal/kundive-step')) return post(init)
  throw new Error('unexpected endpoint')
})
function register() {
  const revoke = registerKundive(host)!
  const open: Handler = fake.main.handle.mock.calls[0][1]
  return { revoke, open }
}
async function launch() {
  const setup = register()
  await setup.open(owner.event())
  return { ...setup, panel: Window.all[1] }
}
function power(event: string) { fake.power.on.mock.calls.find(([name]) => name === event)![1]() }

beforeEach(() => {
  vi.clearAllMocks()
  fake.spawn.mockReset()
  fake.mic.mockReturnValue('granted')
  fake.ask.mockReset()
  Object.defineProperty(process, 'platform', { value: 'darwin' })
  Window.all = []
  owner = new Window()
  owner.webContents.mainFrame.url = entry
  data = snapshot()
  settings = { locale: 'zh', agents: { kun: {
    lab: { kundive: { enabled: true, ...selection } }, sandboxMode: 'danger-full-access', approvalPolicy: 'auto',
    speechToText: { enabled: true, protocol: 'openai-transcriptions', providerId: 'custom', model: 'speech',
      apiKey: 'fake-secret', baseUrl: 'https://asr.invalid/v1?token=fake-secret', timeoutMs: 2000, language: 'zh' }
  } } } as AppSettingsV1
  host = { workbench: () => owner as unknown as Electron.BrowserWindow, entry: () => entry,
    load: async () => settings, acquire: async () => lease, project: async s => s,
    save: vi.fn(async (value, guard) => {
      guard(settings)
      settings.agents.kun.lab = mergeKunLabSettings(settings.agents.kun.lab, { kundive: value })
      return settings
    }) }
  fake.access.mockResolvedValue({ accessibility: 'granted', screenRecording: 'granted' })
  fake.native.request.mockImplementation(async (op: string) => {
    if (op === 'permissions') return { accessibility: true, screen: true, input: true }
    if (op === 'windows') return [{ id: 805, app: 'Fixture', title: 'Doc' }]
    if (op === 'observe') return { token: 'fake-handle', controls: [{ ref: 1, label: 'Title', role: 'AXTextField', enabled: true, actions: [] }] }
    throw new Error('unexpected native command')
  })
  vi.stubGlobal('fetch', network)
  post.mockResolvedValue(Response.json({ ok: true, text: '{"kind":"done","message":"Found"}' }))
})
afterEach(() => { Object.defineProperty(process, 'platform', platform); vi.unstubAllGlobals() })

describe('kundive model boundary', () => {
  it('filters missing credentials, non-chat, ambiguous and agent connections without merging names', () => {
    const cap = { id: 'writer', inputModalities: ['text', 'image'], outputModalities: ['text'], supportsToolCalling: false, messageParts: ['text', 'image_url'] }
    const result = catalogFromSnapshot({ ...data, providers: [provider,
      { ...provider, id: 'two', modelCapabilities: { writer: cap } },
      { ...provider, id: 'other', modelCapabilities: { writer: { ...cap, outputModalities: ['image'] } } },
      { ...provider, id: 'disabled', enabled: false }, { ...provider, id: 'sdk', kind: 'agent-sdk' },
      { ...provider, id: 'bad', credentialStatus: 'missing' }, { ...provider, id: 'dup' }, { ...provider, id: 'DUP' }
    ] })
    expect(result.models.map(m => [m.providerId, m.vision])).toEqual([['one', false], ['two', true]])
  })
  it('requires a bare loopback endpoint and a strict runtime credential', async () => {
    await expect(readCatalog({ baseUrl: lease.baseUrl } as typeof lease, new AbortController().signal)).rejects.toThrow()
    for (const bad of [{ runtimeToken: '' }, { runtimeToken: 'two tokens' }, { baseUrl: 'http://127.0.0.1:42@other.invalid' }, { baseUrl: 'http://remote:1234' }]) {
      await expect(readCatalog({ ...lease, ...bad }, new AbortController().signal)).rejects.toThrow()
    }
    expect(network).not.toHaveBeenCalled()
  })
  it('validates selection and saves only account-bound references', async () => {
    const { panel } = await launch()
    await panel.invoke('config')
    await expect(panel.invoke('select', { ...selection, enabled: true })).rejects.toThrow()
    await expect(panel.invoke('select', { ...selection, accountId: '' })).rejects.toThrow()
    expect(host.save).not.toHaveBeenCalled()
    settings.agents.kun.lab.kundive = { enabled: true, providerId: '', accountId: '', model: '' }
    expect(await panel.invoke('select', selection)).toMatchObject({ selection })
    expect(host.save).toHaveBeenCalledWith(selection, expect.any(Function))
    expect(owner.webContents.send).toHaveBeenCalledWith('kundive:selection', selection)
    expect(settings.agents.kun.lab.kundive).toEqual({ ...selection, enabled: true })
  })
  it('rejects a queued panel selection if the lab was disabled before persistence', async () => {
    const { panel } = await launch()
    await panel.invoke('config')
    host.save = async (_selection, guard) => {
      const current = structuredClone(settings)
      current.agents.kun.lab.kundive.enabled = false
      guard(current)
      return current
    }
    await expect(panel.invoke('select', selection)).rejects.toThrow('kundive: unavailable')
    expect(owner.webContents.send).not.toHaveBeenCalledWith('kundive:selection', expect.anything())
  })
  it('binds an opaque window choice; only sends the requested summary to one authenticated local step', async () => {
    const { panel } = await launch()
    await panel.invoke('config')
    expect(await panel.invoke('windows')).toEqual([{ id: 1, title: 'Doc', app: 'Fixture' }])
    await expect(panel.invoke('start', { ...task, pid: 805 })).rejects.toThrow()
    await panel.invoke('start', task)
    expect(fake.native.request).toHaveBeenCalledWith('observe', { mode: 'guide', windowId: 805, image: false, controls: true })
    expect(post).toHaveBeenCalledOnce()
    expect(network).toHaveBeenCalledWith(lease.baseUrl + '/v1/internal/kundive-step', expect.objectContaining({
      method: 'POST', redirect: 'error', headers: expect.objectContaining({ Authorization: 'Bearer fake-lease' })
    }))
    const payload = JSON.parse(post.mock.calls[0][0].body)
    expect(payload).toMatchObject({ ...selection, purpose: 'kundive-step', revision: 7, metadataRevision: 5 })
    expect(payload).not.toHaveProperty('image')
    expect(JSON.stringify(payload)).not.toMatch(/fake-handle|fake-lease|fake-secret/)
    expect(owner.webContents.send).toHaveBeenLastCalledWith('kundive:phase', { phase: 'done', visible: true })
    expect(JSON.stringify(owner.webContents.send.mock.calls)).not.toContain('Found')
    await panel.invoke('start', task)
    expect(post).toHaveBeenCalledOnce()
  })
  it('shares only the last displayed answer with a newly selected window on opt-in, never with operate', async () => {
    const { panel } = await launch()
    await panel.invoke('config')
    await panel.invoke('windows')
    await expect(panel.invoke('start', { ...task, includePrevious: true })).rejects.toThrow()
    await panel.invoke('start', task)
    expect(fake.native.stop).toHaveBeenCalled()
    const next = { ...task, instruction: 'Compare with this window', windowId: 2, includePrevious: true }
    const previousNative = fake.native.request.getMockImplementation()!
    fake.native.request.mockImplementation(async (op: string) => {
      if (op === 'windows') return [{ id: 912, app: 'Other', title: 'Notes' }]
      if (op === 'observe') return { token: 'new-handle', controls: [{ ref: 4, label: 'Topic', role: 'AXStaticText', enabled: true, actions: [] }] }
      return previousNative(op)
    })
    expect(await panel.invoke('windows')).toEqual([{ id: 2, app: 'Other', title: 'Notes' }])
    await expect(panel.invoke('start', { ...next, mode: 'operate' })).rejects.toThrow()
    await expect(panel.invoke('start', { ...next, previousReply: 'forged' })).rejects.toThrow()
    await expect(panel.invoke('start', { ...next, selection: { ...selection, accountId: 'different' } })).rejects.toThrow()
    expect(post).toHaveBeenCalledOnce()
    post.mockResolvedValueOnce(Response.json({ ok: true, text: '{"kind":"done","message":"Different"}' }))
    await panel.invoke('start', next)
    expect(fake.native.request).toHaveBeenCalledWith('observe', expect.objectContaining({ windowId: 912, mode: 'guide' }))
    const read = (n: number) => JSON.parse(JSON.parse(post.mock.calls[n][0].body).messages[1].content)
    expect(read(0)).not.toHaveProperty('previousReply')
    expect(read(1)).toEqual({ instruction: next.instruction, mode: 'guide', previousReply: 'Found', verified: [],
      controls: [{ ref: 4, label: 'Topic', role: 'AXStaticText', enabled: true, actions: [] }] })
    await panel.invoke('windows')
    post.mockResolvedValueOnce(Response.json({ ok: true, text: '{"kind":"done","message":"New"}' }))
    await panel.invoke('start', { ...task, windowId: 3 })
    expect(read(2)).not.toHaveProperty('previousReply')
  })
  it('forgets a previous reply if catalog authority changed between turns', async () => {
    const { panel } = await launch()
    await panel.invoke('config'); await panel.invoke('windows'); await panel.invoke('start', task)
    data.metadataRevision++
    expect(await panel.invoke('config')).toMatchObject({ state: { phase: 'stopped' } })
    await panel.invoke('windows')
    await expect(panel.invoke('start', { ...task, windowId: 2, includePrevious: true })).rejects.toThrow()
    expect(post).toHaveBeenCalledOnce()
  })
  it.each(['permission', 'revision', 'metadata', 'account', 'lease', 'image', 'operate', 'window'])('refuses stale or unapproved target before observation: %s', async condition => {
    const { panel } = await launch()
    await panel.invoke('config')
    await panel.invoke('windows')
    const input = { ...task }
    if (condition === 'permission') fake.access.mockResolvedValue({ accessibility: 'denied' })
    if (condition === 'revision') data.revision++
    if (condition === 'metadata') data.metadataRevision++
    if (condition === 'account') data.providers[0].accountId = 'someone-else'
    if (condition === 'lease') host.acquire = async () => ({ ...lease, runtimeToken: 'replacement' })
    if (condition === 'image') input.image = true
    if (condition === 'operate') input.mode = 'operate'
    if (condition === 'window') input.windowId = 805
    await panel.invoke('start', input)
    expect(fake.native.request.mock.calls.map(([op]) => op)).not.toContain('observe')
    expect(post).not.toHaveBeenCalled()
    expect(fake.native.stop).toHaveBeenCalled()
  })
  it('cancels a pending POST on sleep and ignores a late reply without fallback', async () => {
    const { panel } = await launch()
    await panel.invoke('config'); await panel.invoke('windows')
    let resolve!: (response: Response) => void
    post.mockImplementationOnce(() => new Promise<Response>(done => { resolve = done }))
    const pending = panel.invoke('start', task)
    await vi.waitFor(() => expect(post).toHaveBeenCalledOnce())
    power('suspend')
    expect(post.mock.calls[0][0].signal.aborted).toBe(true)
    resolve(Response.json({ ok: true, text: '{"kind":"done","message":"late"}' }))
    await pending
    expect(post).toHaveBeenCalledOnce()
    expect(JSON.stringify(panel.webContents.send.mock.calls)).not.toContain('late')
  })
})

describe('kundive voice', () => {
  const audio = { mimeType: 'audio/wav', durationMs: 1, audioBase64: Buffer.from(
    '524946462600000057415645666d74201000000001000100803e0000007d00000200100064617461020000000000', 'hex').toString('base64') }
  it('permits only main-frame audio after a valid configuration and never accepts settings from the panel', async () => {
    const { panel } = await launch()
    const request = fake.isolated.setPermissionRequestHandler.mock.calls[0][0]
    const details = { isMainFrame: true, requestingUrl: panel.webContents.getURL(), mediaTypes: ['audio'] }
    const allowed = (override = {}) => new Promise(resolve => request(panel.webContents, 'media', resolve, { ...details, ...override }))
    expect(await allowed()).toBe(false)
    await panel.invoke('config')
    expect(await allowed({ isMainFrame: false })).toBe(false)
    expect(await allowed({ mediaTypes: ['video', 'audio'] })).toBe(false)
    expect(await allowed({ requestingUrl: entry })).toBe(false)
    expect(await allowed()).toBe(true)
    await expect(panel.invoke('transcribe', { ...audio, speechToText: { baseUrl: 'https://wrong.invalid/' } })).rejects.toThrow()
    await expect(panel.invoke('transcribe', { ...audio, audioBase64: 'x'.repeat(64) })).rejects.toThrow()
    expect(fake.asr).not.toHaveBeenCalled()
    fake.asr.mockResolvedValue({ ok: false, message: 'fake-secret' })
    expect(await panel.invoke('transcribe', audio)).toEqual({ ok: false, message: 'unavailable' })
    expect(fake.asr).toHaveBeenCalledWith(settings, audio, expect.any(Object))
    settings.agents.kun.speechToText.baseUrl = 'https://wrong.invalid/'
    await expect(panel.invoke('transcribe', audio)).rejects.toThrow()
    expect(fake.asr).toHaveBeenCalledOnce()
  })
  it('cancels the in-flight speech job and rejects late transcripts', async () => {
    const { panel } = await launch()
    await panel.invoke('config')
    let finish!: () => void
    fake.asr.mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve({ ok: true, text: 'late' }) }))
    const pending = panel.invoke('transcribe', audio)
    await vi.waitFor(() => expect(fake.asr).toHaveBeenCalledOnce())
    await panel.invoke('stop')
    finish()
    await expect(pending).rejects.toThrow('kundive: unavailable')
  })
})

class Recognizer extends EventEmitter {
  stdin = new PassThrough()
  stdout = new PassThrough()
  kill = vi.fn()
  input = ''
  constructor() {
    super()
    this.stdin.on('data', chunk => { this.input += chunk.toString() })
  }
  send(event: object) { this.stdout.emit('data', Buffer.from(JSON.stringify(event) + '\n')) }
}

describe('macOS system dictation', () => {
  const dictate = (panel: Window, action: DictationCommand['action'], id = 1) =>
    panel.invoke('dictate', { action, id } satisfies DictationCommand)
  const events = (panel: Window): DictationEvent[] => panel.webContents.send.mock.calls
    .filter(([name]) => name === 'kundive:dictation').map(([, event]) => event)
  async function listen(panel: Window) {
    const child = new Recognizer()
    fake.spawn.mockReturnValueOnce(child)
    await dictate(panel, 'begin')
    expect(fake.spawn).toHaveBeenCalledExactlyOnceWith(['--dictate', 'zh'])
    expect(child.input).toBe('')
    child.send({ type: 'authorized' })
    expect(child.input).toBe('start\n')
    child.send({ type: 'ready' })
    expect(events(panel)).toEqual([{ id: 1, type: 'ready' }])
    return child
  }

  it('dictates without a selected model or transcription service and keeps interim text in the isolated panel', async () => {
    settings.agents.kun.speechToText.enabled = false
    settings.agents.kun.lab.kundive = { enabled: true, providerId: '', accountId: '', model: '' }
    data.providers = []
    const { panel } = await launch()
    expect(await panel.invoke('config')).toMatchObject({ speech: { system: true }, models: [] })
    expect(fake.spawn).not.toHaveBeenCalled()
    expect(fake.mic).not.toHaveBeenCalled()
    const child = await listen(panel)
    child.send({ type: 'partial', text: '周' })
    expect(events(panel).at(-1)).toEqual({ id: 1, type: 'partial', text: '周' })
    await dictate(panel, 'finish')
    expect(child.input).toBe('start\nfinish\n')
    child.send({ type: 'final', text: '周报' })
    expect(events(panel).at(-1)).toEqual({ id: 1, type: 'final', text: '周报', finished: true })
    expect(JSON.stringify(owner.webContents.send.mock.calls)).not.toContain('周')
    expect(fake.asr).not.toHaveBeenCalled()
    expect(fake.native.request).not.toHaveBeenCalled()
    expect(post).not.toHaveBeenCalled()
  })

  it('keeps dictation and a validated language override usable while the model directory is offline', async () => {
    const { panel } = await launch()
    await panel.invoke('config')
    await panel.invoke('windows')
    host.acquire = async () => { throw new Error('offline') }
    expect(await panel.invoke('config')).toMatchObject({
      catalogUnavailable: true, models: [], canOperate: false, speech: { system: true, ready: false }
    })
    await expect(panel.invoke('dictate', { action: 'begin', id: 1, language: '--invalid' })).rejects.toThrow()
    expect(fake.spawn).not.toHaveBeenCalled()
    const child = new Recognizer()
    fake.spawn.mockReturnValueOnce(child)
    await panel.invoke('dictate', { action: 'begin', id: 2, language: 'ja' })
    expect(fake.spawn).toHaveBeenCalledExactlyOnceWith(['--dictate', 'ja'])
    await dictate(panel, 'cancel', 2)
    await panel.invoke('start', task)
    expect(fake.native.request.mock.calls.map(([op]) => op)).not.toContain('observe')
    expect(post).not.toHaveBeenCalled()
  })

  it('plans only the finished instruction and executes once after explicit approval in an accepted build', async () => {
    vi.stubGlobal('__KUNDIVE_M3_ACCEPTED__', true)
    const { panel } = await launch()
    expect(await panel.invoke('config')).toMatchObject({ canOperate: true })
    await panel.invoke('windows')
    const child = await listen(panel)
    child.send({ type: 'partial', text: '改成日报' })
    await expect(panel.invoke('start', task)).rejects.toThrow()
    await dictate(panel, 'finish')
    child.send({ type: 'final', text: '把标题改为周报' })
    child.send({ type: 'final', text: '迟到结果' })
    const finals = events(panel).filter(event => event.type === 'final')
    expect(finals).toEqual([{ id: 1, type: 'final', text: '把标题改为周报', finished: true }])
    expect(post).not.toHaveBeenCalled()

    const prior = fake.native.request.getMockImplementation()!
    fake.native.request.mockImplementation(async (op: string) => {
      if (op === 'observe') return { token: 'handle', controls: [
        { ref: 1, label: '标题', role: 'AXTextField', enabled: true, actions: ['setText'] }
      ] }
      if (op === 'execute') return { verified: true }
      if (['mark', 'arm', 'disarm'].includes(op)) return null
      return prior(op)
    })
    post.mockResolvedValueOnce(Response.json({ ok: true, text: JSON.stringify({
      kind: 'setText', ref: 1, text: '周报', message: '修改标题'
    }) }))
    await panel.invoke('start', { ...task, mode: 'operate', instruction: finals[0].text })
    const state = (): KundiveState => panel.webContents.send.mock.calls.filter(([name]) => name === 'kundive:state').at(-1)![1]
    const approval = state()
    expect(approval).toMatchObject({ phase: 'approval', action: { kind: 'setText', text: '周报', label: '标题' } })
    expect(post).toHaveBeenCalledOnce()
    const ops = () => fake.native.request.mock.calls.map(([op]) => op).filter(op => op !== 'permissions')
    expect(ops()).toEqual(['windows', 'observe', 'mark'])
    await expect(dictate(panel, 'begin', 2)).rejects.toThrow()
    expect(fake.spawn).toHaveBeenCalledOnce()
    await panel.invoke('approve', approval.approvalId)
    await expect(panel.invoke('approve', approval.approvalId)).rejects.toThrow()
    expect(state().phase).toBe('done')
    expect(ops()).toEqual(['windows', 'observe', 'mark', 'arm', 'execute', 'disarm', 'observe'])
    expect(fake.native.request).toHaveBeenCalledWith('execute', { token: 'handle', ref: 1, action: 'setText', text: '周报' })
    expect(post).toHaveBeenCalledTimes(2)
    for (const [{ body }] of post.mock.calls) {
      expect(JSON.parse(JSON.parse(body).messages[1].content)).toMatchObject({ mode: 'operate', instruction: '把标题改为周报' })
      expect(body).not.toMatch(/audio|fake-secret|日报|迟到结果/)
    }
    expect(fake.asr).not.toHaveBeenCalled()
  })

  it.each(['cancel', 'blur', 'hide', 'close', 'lock-screen'])('retires the recognizer on %s and discards late text', async reason => {
    const { panel } = await launch()
    await panel.invoke('config')
    const child = await listen(panel)
    if (reason === 'cancel') await dictate(panel, 'cancel')
    else if (reason === 'blur' || reason === 'hide') panel.emit(reason)
    else if (reason === 'close') await panel.invoke('close')
    else power(reason)
    child.send({ type: 'partial', text: 'late' })
    child.send({ type: 'final', text: 'late' })
    expect(child.kill).toHaveBeenCalledOnce()
    expect(events(panel).some(event => 'text' in event)).toBe(false)
    expect(post).not.toHaveBeenCalled()
  })

  it('opens a missing macOS pane once in foreground, never requesting native access automatically', async () => {
    const { panel } = await launch()
    await panel.invoke('config')
    await panel.invoke('permissions', 'setup')
    fake.access.mockResolvedValue({ accessibility: 'denied', screenRecording: 'granted' })
    panel.isFocused = () => false
    await panel.invoke('permissions', 'setup')
    expect(openPane).not.toHaveBeenCalled()
    panel.isFocused = () => true
    await panel.invoke('permissions', 'setup')
    await panel.invoke('permissions', 'setup')
    expect(openPane).toHaveBeenCalledExactlyOnceWith('x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility')
    expect(fake.native.request.mock.calls.every(([op]) => op === 'permissions')).toBe(true)
  })
  it('refuses cross-frame, malformed and unfocused starts before asking for microphone access', async () => {
    const { panel } = await launch()
    await expect(dictate(panel, 'begin')).rejects.toThrow()
    await panel.invoke('config')
    const command: DictationCommand = { action: 'begin', id: 1 }
    const handler = panel.handlers.get('kundive:dictate')!
    await expect(handler(owner.event(), command)).rejects.toThrow()
    await expect(handler({ ...panel.event(), senderFrame: { ...panel.event().senderFrame } }, command)).rejects.toThrow()
    await expect(panel.invoke('dictate', { ...command, locale: 'en' })).rejects.toThrow()
    await expect(panel.invoke('dictate', { ...command, id: -1 })).rejects.toThrow()
    panel.isFocused = () => false
    await expect(dictate(panel, 'begin')).rejects.toThrow()
    expect(fake.ask).not.toHaveBeenCalled()
    expect(fake.mic).not.toHaveBeenCalled()
    expect(fake.spawn).not.toHaveBeenCalled()
  })

  it('waits for the panel to regain focus after a system prompt and ignores stale control messages', async () => {
    const { panel } = await launch()
    await panel.invoke('config')
    const child = new Recognizer()
    fake.spawn.mockReturnValueOnce(child)
    await dictate(panel, 'begin', 2)
    panel.isFocused = () => false
    panel.emit('blur')
    child.send({ type: 'authorized' })
    expect(child.input).toBe('')
    panel.isFocused = () => true
    panel.emit('focus')
    child.send({ type: 'ready' })
    await dictate(panel, 'cancel', 1)
    await expect(dictate(panel, 'finish', 1)).rejects.toThrow()
    expect(child.input).toBe('start\n')
    child.send({ type: 'final', text: '草稿' })
    expect(events(panel)).toEqual([{ id: 2, type: 'ready' }, { id: 2, type: 'final', text: '草稿', finished: false }])
    expect(post).not.toHaveBeenCalled()
  })

  it('never starts the helper if a pending microphone grant arrives after cancellation', async () => {
    const { panel } = await launch()
    await panel.invoke('config')
    fake.mic.mockReturnValue('not-determined')
    let grant!: (ok: boolean) => void
    fake.ask.mockReturnValueOnce(new Promise<boolean>(resolve => { grant = resolve }))
    await dictate(panel, 'begin')
    expect(fake.ask).toHaveBeenCalledOnce()
    await dictate(panel, 'cancel')
    grant(true)
    await Promise.resolve()
    expect(fake.spawn).not.toHaveBeenCalled()
    expect(events(panel)).toEqual([{ id: 1, type: 'error', code: 'cancelled' }])
  })

  it('does not record or fall back to configured ASR after microphone or speech authorization is denied', async () => {
    const { panel } = await launch()
    await panel.invoke('config')
    fake.mic.mockReturnValue('not-determined')
    fake.ask.mockResolvedValue(false)
    await dictate(panel, 'begin')
    expect(fake.ask).toHaveBeenCalledExactlyOnceWith('microphone')
    expect(events(panel)).toEqual([{ id: 1, type: 'error', code: 'microphone' }])
    expect(fake.spawn).not.toHaveBeenCalled()
    fake.mic.mockReturnValue('granted')
    const child = new Recognizer()
    fake.spawn.mockReturnValueOnce(child)
    await dictate(panel, 'begin', 2)
    child.send({ type: 'error', code: 'permission' })
    expect(events(panel).at(-1)).toEqual({ id: 2, type: 'error', code: 'permission' })
    expect(child.input).not.toContain('start')
    expect(fake.asr).not.toHaveBeenCalled()
    expect(post).not.toHaveBeenCalled()
  })
})

describe('kundive isolation and lifecycle', () => {
  it('registers nothing on other platforms', () => {
    Object.defineProperty(process, 'platform', { value: 'linux' })
    expect(registerKundive(host)).toBeUndefined()
    expect(fake.main.handle).not.toHaveBeenCalled()
  })
  it('rejects other senders, detached frames, wrong documents and disabled launches', async () => {
    const { open } = register()
    await expect(open({ ...owner.event(), senderFrame: { url: entry } })).rejects.toThrow()
    await expect(open({ ...owner.event(), sender: {} })).rejects.toThrow()
    owner.webContents.mainFrame.detached = true
    await expect(open(owner.event())).rejects.toThrow()
    owner.webContents.mainFrame.detached = false
    owner.webContents.mainFrame.url = 'https://example.invalid/'
    await expect(open(owner.event())).rejects.toThrow()
    owner.webContents.mainFrame.url = entry
    settings.agents.kun.lab.kundive.enabled = false
    await expect(open(owner.event())).rejects.toThrow()
    expect(Window.all).toHaveLength(1)
  })
  it.each<[string, number, number, number]>([
    ['compact', 440, 320, 88],
    ['voice', 410, 380, 252],
    ['drive', 380, 440, 438],
    ['expanded', 370, 460, 740],
    ['draft', 388, 424, 226],
    ['review', 388, 424, 410],
    ['progress', 388, 424, 130],
    ['result', 388, 424, 100]
  ])('centers %s at the top and follows the owner across displays', async (layout, x, width, height) => {
    const { panel } = await launch()
    await panel.invoke('layout', layout)
    expect(panel.setBounds).toHaveBeenLastCalledWith({ x: x - 1200, y: 26, width, height: Math.min(height, 710) }, false)
    owner.getBounds.mockReturnValue({ x: 0 })
    owner.emit('moved')
    expect(panel.setBounds).toHaveBeenLastCalledWith({ x, y: 26, width, height }, false)
    await panel.invoke('close')
    expect(owner.listenerCount('moved')).toBe(0)
  })

  it('rejects invalid layouts without changing the active layout and clips it to the work area', async () => {
    const { panel } = await launch()
    panel.setBounds.mockClear()
    await panel.invoke('layout', 'review')
    for (const value of ['unknown', '__proto__', 'constructor', ['draft'], { width: 999 }, null]) {
      await expect(panel.invoke('layout', value)).rejects.toThrow('kundive: unavailable')
    }
    await expect(panel.invoke('layout')).rejects.toThrow()
    await expect(panel.invoke('layout', 'result', 999)).rejects.toThrow()
    expect(panel.setBounds).toHaveBeenCalledTimes(1)
    owner.getBounds.mockReturnValue({ x: 1200 })
    owner.emit('moved')
    expect(panel.setBounds).toHaveBeenLastCalledWith({ x: 1200, y: 40, width: 360, height: 300 }, false)
    owner.getBounds.mockReturnValue({ x: 0 })
    owner.emit('moved')
    expect(panel.setBounds).toHaveBeenLastCalledWith({ x: 388, y: 26, width: 424, height: 410 }, false)
  })

  it('waits for one authenticated first layout on concurrent opens and repositions on the next click', async () => {
    const { open } = register()
    const load = vi.spyOn(Window.prototype, 'loadURL').mockImplementationOnce(async function (this: Window, url) {
      this.webContents.mainFrame.url = url
    })
    try {
      const pending = Promise.all([open(owner.event()), open(owner.event())])
      await vi.waitFor(() => expect(load).toHaveBeenCalledOnce())
      const panel = Window.all[1]
      expect(panel.show).not.toHaveBeenCalled()
      await expect(panel.handlers.get('kundive:layout')!(owner.event(), 'compact')).rejects.toThrow()
      expect(panel.show).not.toHaveBeenCalled()
      await panel.invoke('layout', 'compact')
      await pending
      expect(panel.show).toHaveBeenCalledOnce()
      owner.getBounds.mockReturnValue({ x: 0 })
      await open(owner.event())
      expect(panel.setBounds).toHaveBeenLastCalledWith({ x: 440, y: 26, width: 320, height: 88 }, false)
      expect(load).toHaveBeenCalledOnce()
      await panel.invoke('close')
      expect(owner.webContents.send).toHaveBeenLastCalledWith('kundive:phase', { phase: 'idle', visible: false })
    } finally { load.mockRestore() }
  })
  it('rejects and releases a transparent shell that never mounts, then allows retry', async () => {
    const { open } = register()
    const load = vi.spyOn(Window.prototype, 'loadURL').mockResolvedValueOnce(undefined)
    vi.useFakeTimers()
    try {
      const failed = expect(open(owner.event())).rejects.toThrow('kundive: unavailable')
      await vi.waitFor(() => expect(load).toHaveBeenCalledOnce())
      await vi.advanceTimersByTimeAsync(10_000)
      await failed
      expect(Window.all[1].destroy).toHaveBeenCalledOnce()
      expect(Window.all[1].show).not.toHaveBeenCalled()
      await open(owner.event())
      expect(Window.all[2].show).toHaveBeenCalledOnce()
    } finally { vi.useRealTimers(); load.mockRestore() }
  })
  it('opens once, scopes commands to the panel and never infers or observes on launch/config', async () => {
    const { panel, open } = await launch()
    await open(owner.event())
    expect(Window.all).toHaveLength(2)
    expect(panel.options).toMatchObject({ resizable: false,
      webPreferences: { preload: 'kundive.cjs', sandbox: true, contextIsolation: true, nodeIntegration: false } })
    expect(panel.webContents.getURL()).toBe('file:///fake/out/renderer/kundive.html')
    expect(panel.setVisibleOnAllWorkspaces).toHaveBeenCalledWith(true, { visibleOnFullScreen: true, skipTransformProcessType: true })
    expect(panel.show).toHaveBeenCalledTimes(2)
    expect(panel.focus).toHaveBeenCalledTimes(2)
    expect(owner.webContents.send).toHaveBeenLastCalledWith('kundive:phase', { phase: 'idle', visible: true })
    expect(panel.options).toMatchObject({ x: -760, y: 26, width: 320, height: 88, transparent: true, frame: false })
    expect(fake.main.handle).toHaveBeenCalledTimes(1)
    await expect(panel.handlers.get('kundive:config')!(owner.event())).rejects.toThrow()
    await expect(panel.invoke('config', {})).rejects.toThrow()
    expect(network).not.toHaveBeenCalled()
    const config = await panel.invoke('config')
    expect(network).toHaveBeenCalledWith(lease.baseUrl + '/v1/model-connections', expect.objectContaining({
      method: 'GET', redirect: 'error', headers: expect.objectContaining({ Authorization: 'Bearer fake-lease' })
    }))
    expect(config).toMatchObject({ revision: data.revision, canOperate: false, selection, speech: { ready: true }, models: [expect.objectContaining(selection)] })
    expect(JSON.stringify(config)).not.toMatch(/fake-secret|fake-lease/)
    expect(fake.native.request).not.toHaveBeenCalled()
    expect(post).not.toHaveBeenCalled()
    await expect(panel.invoke('permissions', 'input')).rejects.toThrow()
    await expect(panel.invoke('open-settings', 'other')).rejects.toThrow()
    await panel.invoke('open-settings', 'providers')
    expect(owner.webContents.send).toHaveBeenCalledWith('kundive:settings', 'providers')
    panel.webContents.mainFrame.url += '?bad=1'
    await expect(panel.invoke('config')).rejects.toThrow()
  })
  it('does not resurrect a pending launch across lock/unlock', async () => {
    const { open } = register()
    const pending = open(owner.event())
    power('lock-screen'); power('unlock-screen')
    await expect(pending).rejects.toThrow()
    expect(Window.all).toHaveLength(1)
  })
  it.each(['lock-screen', 'suspend', 'user-did-resign-active', 'shutdown', 'before-quit', 'disabled', 'settings', 'crash'])('revokes synchronously: %s', async reason => {
    const { panel, revoke } = await launch()
    if (reason === 'disabled' || reason === 'settings') {
      const next = structuredClone(settings)
      if (reason === 'disabled') next.agents.kun.lab.kundive.enabled = false
      else next.agents.kun.speechToText.baseUrl = 'https://other.invalid'
      revoke(settings, next)
    } else if (reason === 'crash') panel.webContents.emit('render-process-gone')
    else if (reason === 'before-quit') fake.app.on.mock.calls.find(([name]) => name === reason)![1]()
    else power(reason)
    expect(fake.native.stop).toHaveBeenCalledOnce()
    expect(panel.destroy).toHaveBeenCalledOnce()
    await expect(panel.invoke('windows')).rejects.toThrow()
  })
})

describe('continuous voice Drive', () => {
  const destination = { windowId: 1, selection, revision: 7, mode: 'operate', image: false, controls: true }
  const command = (text: string) => Response.json({ ok: true, text: JSON.stringify({
    kind: 'setText', ref: 1, text, message: '修改标题'
  }) })
  const read = (n: number) => JSON.parse(JSON.parse(post.mock.calls[n][0].body).messages[1].content)
  const writes = () => fake.native.request.mock.calls.filter(([op]) => op === 'execute')
  async function openDrive(mode = 'operate') {
    if (mode === 'operate') vi.stubGlobal('__KUNDIVE_M3_ACCEPTED__', true)
    const { panel } = await launch()
    await panel.invoke('config')
    await panel.invoke('windows')
    const original = fake.native.request.getMockImplementation()!
    fake.native.request.mockImplementation(async (op: string) => {
      if (op === 'observe') return { token: 'current-target', controls: [
        { ref: 1, label: '标题', role: 'AXTextField', enabled: true, actions: ['setText'] }
      ] }
      if (op === 'execute') return { verified: true }
      if (['mark', 'clear', 'arm', 'disarm'].includes(op)) return null
      return original(op)
    })
    const child = new Recognizer()
    fake.spawn.mockReturnValueOnce(child)
    const state = (): KundiveState => panel.webContents.send.mock.calls.filter(([name]) => name === 'kundive:state').at(-1)![1]
    await panel.invoke('drive-start', { ...destination, mode })
    expect(state()).toMatchObject({ phase: 'listening', drive: { ready: false } })
    expect(fake.spawn).toHaveBeenCalledExactlyOnceWith(['--drive', 'zh'])
    child.send({ type: 'authorized' })
    expect(child.input).toBe('start\n')
    child.send({ type: 'ready' })
    expect(state()).toMatchObject({ phase: 'listening', drive: { ready: true } })
    const speak = (segment: number) => child.send({ type: 'speaking', segment })
    const partial = (segment: number, text: string) => child.send({ type: 'partial', segment, text })
    const finish = (segment: number, text: string) => child.send({ type: 'segment', segment, text })
    const say = (id: number, text: string) => { speak(id); finish(id, text) }
    return { panel, child, state, speak, partial, finish, say }
  }

  it('plans a stable clause before final, suspends on speech, and only applies the corrected, approved text once', async () => {
    const { panel, state, speak, partial, finish, say, child } = await openDrive()
    post.mockResolvedValueOnce(command('周报')).mockResolvedValueOnce(command('月报'))
    speak(1)
    partial(1, '把标题改成周报')
    expect(post).not.toHaveBeenCalled()
    partial(1, '把标题改成周报，')
    await vi.waitFor(() => expect(state().phase).toBe('approval'))
    const old = state().approvalId
    expect(state().drive).toMatchObject({ tentative: true, speaking: true, revision: 1 })
    await expect(panel.invoke('approve', old)).rejects.toThrow()
    expect(writes()).toHaveLength(0)
    finish(1, '把标题改成周报')
    expect(state().drive).toMatchObject({ tentative: false, speaking: false, revision: 1 })
    expect(post).toHaveBeenCalledOnce()
    speak(2)
    expect(state().phase).toBe('paused')
    expect(state().approvalId).toBeUndefined()
    await expect(panel.invoke('approve', old)).rejects.toThrow()
    await expect(panel.invoke('resume')).rejects.toThrow()
    partial(2, '不对')
    finish(2, '不对，改成月报')
    await vi.waitFor(() => expect(state().phase).toBe('approval'))
    expect(state().approvalId).not.toBe(old)
    expect(read(1)).toMatchObject({ instruction: '把标题改成月报', instructionVersion: 2 })
    expect(JSON.stringify(read(1))).not.toContain('周报')
    expect(writes()).toHaveLength(0)
    await panel.invoke('approve', state().approvalId)
    expect(writes()).toEqual([['execute', { token: 'current-target', ref: 1, action: 'setText', text: '月报' }]])
    expect(state()).toMatchObject({ phase: 'listening', message: 'Found', drive: { ready: true, revision: 2 } })
    expect(child.kill).not.toHaveBeenCalled()
    expect(read(2).verified).toHaveLength(1)
    expect(fake.native.request.mock.calls.filter(([op]) => op === 'observe').every(([, arg]) => arg.windowId === 805)).toBe(true)
    say(3, '停止！')
    expect(state().phase).toBe('stopped')
    expect(child.kill).toHaveBeenCalledOnce()
    expect(post).toHaveBeenCalledTimes(3)
    expect(fake.asr).not.toHaveBeenCalled()
    expect(JSON.stringify(owner.webContents.send.mock.calls)).not.toMatch(/周报|月报|不对/)
    expect(JSON.stringify(post.mock.calls)).not.toMatch(/audioBase64|fake-secret|current-target/)
  })

  it('aborts on speech onset, drops a late model answer, and rechecks on local resume with no voice approval', async () => {
    const { panel, state, speak, finish, say } = await openDrive()
    let late!: (response: Response) => void
    post.mockImplementationOnce(() => new Promise<Response>(done => { late = done })).mockResolvedValueOnce(command('周报'))
    say(1, '把标题改成周报')
    await vi.waitFor(() => expect(post).toHaveBeenCalledOnce())
    speak(2)
    expect(post.mock.calls[0][0].signal.aborted).toBe(true)
    expect(state().phase).toBe('paused')
    finish(2, '等一下')
    late(command('周报'))
    await new Promise(resolve => setImmediate(resolve))
    expect(state().phase).toBe('paused')
    expect(state().approvalId).toBeUndefined()
    say(3, '继续')
    await vi.waitFor(() => expect(state().phase).toBe('approval'))
    expect(read(1).instruction).toBe('把标题改成周报')
    expect(post).toHaveBeenCalledTimes(2)
    expect(writes()).toHaveLength(0)
    fake.nativeEvent('takeover')
    expect(state()).toMatchObject({ phase: 'paused', code: 'takeover' })
    say(4, '继续')
    say(5, '改成月报')
    expect(state().phase).toBe('paused')
    expect(post).toHaveBeenCalledTimes(2)
    expect(writes()).toHaveLength(0)
    await panel.invoke('resume')
    await vi.waitFor(() => expect(state().phase).toBe('listening'))
    expect(read(2).instruction).toBe('把标题改成周报')
    await panel.invoke('stop')
  })

  it('captures overlapping utterances without dispatching superseded text or duplicate final events', async () => {
    const { state, speak, finish, say } = await openDrive('guide')
    speak(1)
    speak(2)
    finish(1, '把标题改成周报')
    expect(post).not.toHaveBeenCalled()
    expect(state().drive?.speaking).toBe(true)
    finish(2, '换成月报')
    finish(2, '重复的迟到结果')
    await vi.waitFor(() => expect(state().message).toBe('Found'))
    expect(read(0).instruction).toBe('把标题换成月报')
    expect(post).toHaveBeenCalledOnce()
    say(3, '暂停')
    expect(state().phase).toBe('paused')
    say(4, '继续')
    expect(state().phase).toBe('listening')
    expect(post).toHaveBeenCalledOnce()
    speak(5)
    speak(6)
    finish(5, '停')
    finish(6, '继续')
    expect(state().phase).toBe('stopped')
    expect(post).toHaveBeenCalledOnce()
  })

  it('cancels a speculative plan when corrected in the same breath and never revives an unconfirmed approval', async () => {
    const { panel, state, speak, partial, finish, say } = await openDrive()
    post.mockResolvedValueOnce(command('周报')).mockResolvedValueOnce(command('月报'))
    speak(1)
    partial(1, '把标题改成周报')
    partial(1, '把标题改成周报，然后')
    await vi.waitFor(() => expect(state().phase).toBe('approval'))
    const old = state().approvalId
    partial(1, '把标题改成周报，不对，换成月报')
    expect(state().phase).toBe('paused')
    finish(1, '把标题改成周报，不对，换成月报')
    await vi.waitFor(() => expect(state().phase).toBe('approval'))
    expect(read(1).instruction).toBe('把标题换成月报')
    expect(state().action?.text).toBe('月报')
    await expect(panel.invoke('approve', old)).rejects.toThrow()
    expect(writes()).toHaveLength(0)
    say(2, '先别操作')
    expect(state().phase).toBe('paused')
    say(3, '停')
    expect(state().phase).toBe('stopped')
    expect(post).toHaveBeenCalledTimes(2)
  })

  it('discards microphone hypotheses and late approval receipts while the user pauses mid-speech', async () => {
    const { panel, state, speak, partial, finish, say } = await openDrive()
    post.mockResolvedValueOnce(command('周报'))
    speak(1)
    partial(1, '把标题改成周报')
    partial(1, '把标题改成周报。')
    await vi.waitFor(() => expect(state().phase).toBe('approval'))
    await panel.invoke('drive-pause')
    finish(1, '把标题改成周报。')
    expect(state().drive).toMatchObject({ tentative: false, instruction: '' })
    expect(state().phase).toBe('paused')
    say(2, '继续')
    expect(state().phase).toBe('listening')
    expect(post).toHaveBeenCalledOnce()
    expect(writes()).toHaveLength(0)
    await panel.invoke('stop')
  })

  it('never sends audio or a second request when the final transcript only adds a full stop', async () => {
    const { panel, state, speak, partial, finish } = await openDrive('guide')
    speak(1)
    partial(1, '帮我找到标题')
    partial(1, '帮我找到标题。')
    await vi.waitFor(() => expect(state().message).toBe('Found'))
    finish(1, '帮我找到标题。')
    expect(state().drive).toMatchObject({ instruction: '帮我找到标题。', speaking: false, tentative: false })
    expect(post).toHaveBeenCalledOnce()
    expect(fake.asr).not.toHaveBeenCalled()
    await panel.invoke('stop')
  })

  it('holds incomplete literals across a natural pause and keeps stop phrases local', async () => {
    const { state, say } = await openDrive('guide')
    say(1, '把标题改成。')
    expect(state().drive?.partial).toBe('把标题改成。')
    expect(post).not.toHaveBeenCalled()
    say(2, '月报')
    await vi.waitFor(() => expect(state().message).toBe('Found'))
    expect(read(0).instruction).toBe('把标题改成月报')
    say(3, '改成周报，等一下。')
    expect(state().phase).toBe('paused')
    say(4, '停止')
    expect(state().phase).toBe('stopped')
    expect(post).toHaveBeenCalledOnce()
  })

  it('pauses and resumes an empty conversation, keeps existing panel commands isolated and blocks stale windows', async () => {
    const { panel, state, say } = await openDrive('rehearse')
    await panel.invoke('drive-pause')
    expect(state().phase).toBe('paused')
    say(1, '把标题改成周报')
    expect(post).not.toHaveBeenCalled()
    await panel.invoke('resume')
    expect(state().phase).toBe('listening')
    for (const [op, args] of [['dictate', [{ id: 1, action: 'begin' }]], ['start', [task]], ['drive-start', [destination]],
      ['windows', []], ['config', []], ['select', [selection]]] as const) {
      await expect(panel.invoke(op, ...args)).rejects.toThrow()
    }
    data.metadataRevision++
    say(2, '标题在哪里')
    await vi.waitFor(() => expect(state().phase).toBe('error'))
    expect(post).not.toHaveBeenCalled()
    expect(fake.native.request.mock.calls.map(([op]) => op)).not.toContain('observe')
  })

  it('rejects arbitrary text, unapproved scopes, other frames and ordinary-build operation before recording', async () => {
    const { panel } = await launch()
    await panel.invoke('config')
    await panel.invoke('windows')
    const input = { ...destination, mode: 'guide' }
    await expect(panel.handlers.get('kundive:drive-start')!(owner.event(), input)).rejects.toThrow()
    for (const patch of [{ controls: false }, { windowId: 805 }, { instruction: 'do anything' }, { includePrevious: true },
      { language: 'unknown' }, { revision: -1 }]) {
      await expect(panel.invoke('drive-start', { ...input, ...patch })).rejects.toThrow()
    }
    await panel.invoke('drive-start', destination)
    expect(panel.webContents.send).toHaveBeenCalledWith('kundive:state', expect.objectContaining({ phase: 'error', code: 'scope' }))
    expect(fake.spawn).not.toHaveBeenCalled()
    expect(fake.mic).not.toHaveBeenCalled()
  })

  it.each(['stop', 'hide', 'blur', 'lock-screen', 'permission', 'timeout', 'malformed', 'closed'])(
    'revokes both speech and a pending model round on %s', async cause => {
      const { panel, child, state, say } = await openDrive('guide')
      let done!: (response: Response) => void
      post.mockImplementationOnce(() => new Promise<Response>(resolve => { done = resolve }))
      say(1, '找标题')
      await vi.waitFor(() => expect(post).toHaveBeenCalledOnce())
      if (cause === 'stop') await panel.invoke('stop')
      else if (cause === 'hide' || cause === 'blur') panel.emit(cause)
      else if (cause === 'lock-screen') power(cause)
      else if (cause === 'malformed') child.send({ type: 'partial', text: 'bad' })
      else if (cause === 'closed') child.emit('close')
      else child.send({ type: 'error', code: cause })
      expect(post.mock.calls[0][0].signal.aborted).toBe(true)
      expect(child.kill).toHaveBeenCalledOnce()
      if (cause === 'permission') expect(state().code).toBe('permission')
      if (cause === 'timeout') expect(state().code).toBe('speech-timeout')
      done(Response.json({ ok: true, text: '{"kind":"done","message":"too late"}' }))
      say(2, '迟到结果')
      await new Promise(resolve => setImmediate(resolve))
      expect(post).toHaveBeenCalledOnce()
      expect(JSON.stringify(panel.webContents.send.mock.calls)).not.toContain('too late')
    })
})

describe('Windows system voice boundary', () => {
  beforeEach(() => {
    Object.defineProperty(process, 'platform', { value: 'win32' })
    owner.webContents.mainFrame.url = 'file:///C:/Kun/resources/app.asar/out/renderer/index.html'
    host.entry = () => owner.webContents.getURL()
  })

  function inventory(languages: string[]) {
    fake.spawn.mockImplementationOnce((args: string[]) => {
      expect(args).toEqual(['--speech-status', 'zh'])
      const process = new Recognizer()
      setImmediate(() => {
        process.send({ supported: languages.includes('zh-CN'), locale: 'zh-CN', languages })
        process.emit('close', 0)
      })
      return process
    })
  }

  it('keeps typed use and provider setup available when no matching desktop recognizer is installed', async () => {
    inventory(['fr-FR'])
    const { panel } = await launch()
    expect(panel.setVisibleOnAllWorkspaces).not.toHaveBeenCalled()
    expect(await panel.invoke('config')).toMatchObject({
      platform: 'win32', speech: { system: false, ready: true, languages: [] }
    })
    await expect(panel.invoke('dictate', { id: 1, action: 'begin' })).rejects.toThrow()
    expect(fake.mic).not.toHaveBeenCalled()
    expect(fake.ask).not.toHaveBeenCalled()
    expect(fake.asr).not.toHaveBeenCalled()
    await panel.invoke('windows')
    await panel.invoke('start', task)
    expect(post).toHaveBeenCalledOnce()
  })

  it('restricts requests to installed languages and uses Windows microphone privacy without a macOS prompt', async () => {
    inventory(['en-US', 'en-GB', 'de-DE'])
    const { panel } = await launch()
    expect(await panel.invoke('config')).toMatchObject({
      platform: 'win32', speech: { system: true, languages: ['en'] }
    })
    await expect(panel.invoke('dictate', { id: 1, action: 'begin' })).rejects.toThrow()
    await expect(panel.invoke('dictate', { id: 1, action: 'begin', language: 'ja' })).rejects.toThrow()
    expect(fake.mic).not.toHaveBeenCalled()
    fake.mic.mockReturnValue('not-determined')
    await panel.invoke('dictate', { id: 1, action: 'begin', language: 'en' })
    expect(fake.ask).not.toHaveBeenCalled()
    expect(panel.webContents.send).toHaveBeenCalledWith('kundive:dictation', { id: 1, type: 'error', code: 'microphone' })
    expect(fake.spawn).toHaveBeenCalledOnce()
    fake.mic.mockReturnValue('granted')
    const child = new Recognizer()
    fake.spawn.mockReturnValueOnce(child)
    await panel.invoke('dictate', { id: 2, action: 'begin', language: 'en' })
    expect(fake.spawn).toHaveBeenLastCalledWith(['--dictate', 'en'])
    child.send({ type: 'authorized' })
    expect(child.input).toBe('start\n')
    child.send({ type: 'ready' })
    child.send({ type: 'partial', text: 'find' })
    await panel.invoke('dictate', { id: 2, action: 'finish' })
    child.send({ type: 'final', text: 'find title' })
    expect(panel.webContents.send).toHaveBeenCalledWith('kundive:dictation', { id: 2, type: 'final', text: 'find title', finished: true })
    expect(fake.asr).not.toHaveBeenCalled()
    expect(post).not.toHaveBeenCalled()
  })

  it('keeps Windows control opt-in independent of the Mac build flag', async () => {
    vi.stubGlobal('__KUNDIVE_M3_ACCEPTED__', true)
    inventory(['zh-CN'])
    const { panel } = await launch()
    expect(await panel.invoke('config')).toMatchObject({ platform: 'win32', canOperate: false })
    await panel.invoke('windows')
    await panel.invoke('start', { ...task, mode: 'operate' })
    expect(fake.native.request.mock.calls.map(([op]) => op)).not.toContain('observe')
    expect(post).not.toHaveBeenCalled()
  })

  it('reuses the Drive interruption and manual-approval path with UIA on an accepted Windows build', async () => {
    vi.stubGlobal('__KUNDIVE_WINDOWS_ACCEPTED__', true)
    inventory(['zh-CN', 'en-GB'])
    const { panel } = await launch()
    const state = (): KundiveState => panel.webContents.send.mock.calls.filter(([name]) => name === 'kundive:state').at(-1)![1]
    expect(await panel.invoke('config')).toMatchObject({ canOperate: true, speech: { system: true, languages: ['en', 'zh'] } })
    const original = fake.native.request.getMockImplementation()!
    fake.native.request.mockImplementation(async (op: string) => {
      if (op === 'observe') return { token: 'bound', controls: [
        { ref: 1, label: '标题', role: 'ControlType.Edit', enabled: true, actions: ['setText'] }
      ] }
      if (op === 'execute') return { verified: true }
      if (['mark', 'clear', 'arm', 'disarm'].includes(op)) return null
      return original(op)
    })
    await panel.invoke('windows')
    const child = new Recognizer()
    fake.spawn.mockReturnValueOnce(child)
    await panel.invoke('drive-start', {
      windowId: 1, selection, revision: 7, mode: 'operate', controls: true, image: false, language: 'zh'
    })
    expect(fake.spawn).toHaveBeenLastCalledWith(['--drive', 'zh'])
    child.send({ type: 'authorized' })
    child.send({ type: 'ready' })
    const proposal = (text: string) => Response.json({ ok: true, text: JSON.stringify({
      kind: 'setText', text, ref: 1, message: '编辑标题'
    }) })
    post.mockResolvedValueOnce(proposal('周报')).mockResolvedValueOnce(proposal('月报'))
    child.send({ type: 'speaking', segment: 1 })
    child.send({ type: 'partial', segment: 1, text: '把标题改成周报' })
    child.send({ type: 'partial', segment: 1, text: '把标题改成周报。' })
    await vi.waitFor(() => expect(state().phase).toBe('approval'))
    const old = state().approvalId
    await expect(panel.invoke('approve', old)).rejects.toThrow()
    child.send({ type: 'segment', segment: 1, text: '把标题改成周报。' })
    child.send({ type: 'speaking', segment: 2 })
    expect(state().phase).toBe('paused')
    child.send({ type: 'segment', segment: 2, text: '改成月报' })
    await vi.waitFor(() => expect(state().action?.text).toBe('月报'))
    await expect(panel.invoke('approve', old)).rejects.toThrow()
    await panel.invoke('approve', state().approvalId)
    expect(fake.native.request.mock.calls.filter(([op]) => op === 'execute')).toEqual([
      ['execute', { token: 'bound', ref: 1, action: 'setText', text: '月报' }]
    ])
    expect(state().phase).toBe('listening')
    child.send({ type: 'speaking', segment: 3 })
    child.send({ type: 'segment', segment: 3, text: '停止' })
    expect(state().phase).toBe('stopped')
    expect(child.kill).toHaveBeenCalledOnce()
    expect(fake.ask).not.toHaveBeenCalled()
    expect(fake.asr).not.toHaveBeenCalled()
    expect(post).toHaveBeenCalledTimes(3)
  })
})
