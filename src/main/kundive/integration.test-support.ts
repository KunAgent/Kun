// Shared, isolated Electron and helper doubles. Import before the system under test.
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, vi } from 'vitest'
import type { AppSettingsV1 } from '../../shared/app-settings'
import { mergeKunLabSettings } from '../../shared/app-settings-kun-merge'
import type { NativeEvent } from './protocol'
import { registerKundive, type KundiveHost } from './host'

const fake = vi.hoisted(() => ({
  shortcut: { register: vi.fn(), unregister: vi.fn(), isRegistered: vi.fn() },
  overlay: { clear: vi.fn(), show: vi.fn(async () => {}) },
  native: { request: vi.fn(), stop: vi.fn(), canOperate: vi.fn() }, asr: vi.fn(), access: vi.fn(),
  nativeEvent: vi.fn<(event: NativeEvent) => void>(), spawn: vi.fn(), mic: vi.fn(), ask: vi.fn(),
  power: { on: vi.fn(), getSystemIdleState: () => 'active' },
  main: { handle: vi.fn() }, app: { on: vi.fn(), isPackaged: true, getAppPath: () => '/fake' },
  isolated: { on: vi.fn(), setPermissionCheckHandler: vi.fn(), setPermissionRequestHandler: vi.fn(),
    webRequest: { onBeforeRequest: vi.fn() } }
}))
vi.mock('./annotation', () => ({ createAnnotationOverlay: () => fake.overlay }))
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
  shell: { openExternal: openPane }, globalShortcut: fake.shortcut,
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
  let registered = false
  fake.shortcut.isRegistered.mockReset().mockImplementation(() => registered)
  fake.shortcut.register.mockReset().mockImplementation(() => { registered = true; return true })
  fake.shortcut.unregister.mockReset().mockImplementation(() => { registered = false })
  fake.native.canOperate.mockReset().mockResolvedValue(true)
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
  post.mockReset().mockImplementation(() => Response.json({ ok: true, text: '{"kind":"done","message":"Found"}' }))
})
afterEach(() => { Object.defineProperty(process, 'platform', platform); vi.unstubAllGlobals() })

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

export {
  Window, Recognizer, fake, openPane, entry, selection, lease, provider, task, data, settings,
  owner, host, post, network, register, launch, power
}
