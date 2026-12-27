import { EventEmitter } from 'node:events'
import { existsSync } from 'node:fs'
import type { BrowserWindow, BrowserWindowConstructorOptions } from 'electron'
import { afterEach, expect, it, vi } from 'vitest'
import { openOrcaPanel } from './panel'

const electron = vi.hoisted(() => ({ fromPartition: vi.fn(), window: vi.fn() }))
vi.mock('electron', () => ({ session: electron, BrowserWindow: electron.window }))

afterEach(() => {
  vi.resetAllMocks()
})

// Capture the actual session hooks and scoped invoke handler, not exported test helpers.
function fixture() {
  const parent = Object.assign(new EventEmitter(), { isDestroyed: () => false })
  const mainFrame = { url: '', send: vi.fn() }
  const ipc = { handle: vi.fn(), removeHandler: vi.fn() }
  const wc = Object.assign(new EventEmitter(), {
    id: 42,
    mainFrame,
    ipc,
    getURL: () => mainFrame.url,
    isDestroyed: () => false,
    setWebRTCIPHandlingPolicy: vi.fn(),
    setWindowOpenHandler: vi.fn()
  })
  const event = { sender: wc, senderFrame: mainFrame }
  const invoke = async (text: string, sender: unknown = event) =>
    JSON.parse(await ipc.handle.mock.calls[0][1](sender, text))
  let destroyed = false
  const child = Object.assign(new EventEmitter(), {
    webContents: wc,
    isDestroyed: () => destroyed,
    setMenu: vi.fn(),
    show: vi.fn(),
    destroy: vi.fn(() => {
      destroyed = true
      child.emit('closed')
    }),
    loadURL: vi.fn(async (url: string) => {
      mainFrame.url = url
      await invoke('ready')
    })
  })
  const protocol = { handle: vi.fn(), unhandle: vi.fn() }
  const before = vi.fn()
  const ses = Object.assign(new EventEmitter(), {
    protocol,
    webRequest: { onBeforeRequest: before },
    setProxy: vi.fn().mockResolvedValue(undefined),
    setSpellCheckerEnabled: vi.fn(),
    setPermissionCheckHandler: vi.fn(),
    setPermissionRequestHandler: vi.fn(),
    setDevicePermissionHandler: vi.fn(),
    setDisplayMediaRequestHandler: vi.fn(),
    closeAllConnections: vi.fn().mockResolvedValue(undefined),
    clearCache: vi.fn().mockResolvedValue(undefined),
    clearStorageData: vi.fn().mockResolvedValue(undefined)
  })
  electron.fromPartition.mockReturnValue(ses)
  electron.window.mockImplementation(function () {
    return child
  })
  const prefs = () => (electron.window.mock.calls[0][0] as BrowserWindowConstructorOptions).webPreferences!
  const opts = {
    parent: parent as unknown as BrowserWindow,
    title: 'fixture',
    id: 'test',
    entry: 'index.html',
    files: new Map([
      ['index.html', Buffer.from('hello')],
      ['ui/app.js', Buffer.from('original')]
    ]),
    request: vi.fn().mockResolvedValue({ output: 7 }),
    onClose: vi.fn()
  }
  return { opts, child, parent, wc, invoke, prefs, before, protocol, ses }
}

it.each(['/x', 'C:/x', 'a\\b', 'a//b', '..', './x', 'x/../y', '%2e%2e/y', 'a%2fb', 'x\0', 'a?x', 'a#x'])(
  'rejects unsafe package key %j before opening a session',
  async (path) => {
    const { opts } = fixture()
    opts.files.set(path, Buffer.from(''))
    await expect(openOrcaPanel(opts)).rejects.toThrow('path')
    expect(electron.fromPartition).not.toHaveBeenCalled()
  }
)

it('requires an existing HTML entry', async () => {
  const { opts } = fixture()
  for (const entry of ['missing.html', 'ui/app.js']) {
    await expect(openOrcaPanel({ ...opts, entry })).rejects.toThrow('entry')
  }
})

it('serves only the frozen package on its own origin, with one document load', async () => {
  const { opts, prefs, before, protocol, wc, ses } = fixture()
  const panel = await openOrcaPanel(opts)
  try {
    expect(prefs()).toMatchObject({
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      webviewTag: false,
      devTools: false,
      nodeIntegrationInSubFrames: false
    })
    expect(ses.setPermissionCheckHandler.mock.calls[0][0]()).toBe(false)
    expect(wc.setWindowOpenHandler.mock.calls[0][0]()).toEqual({ action: 'deny' })
    const url = wc.getURL(),
      base = url.slice(0, -opts.entry.length)
    const serve = (url: string, method = 'GET'): Response => protocol.handle.mock.calls[0][1]({ url, method })
    const blocked = (url: string, resourceType = 'script', webContentsId = wc.id) => {
      const reply = vi.fn()
      before.mock.calls[0][0]({ method: 'GET', resourceType, url, webContentsId }, reply)
      return reply.mock.calls[0][0].cancel
    }
    expect(blocked(url, 'mainFrame')).toBe(false)
    expect(blocked(url, 'mainFrame')).toBe(true)
    expect(blocked(url, 'subFrame')).toBe(true)
    expect(blocked(url, 'script', 43)).toBe(true)
    expect(serve(url).headers.get('content-security-policy')).toContain("frame-src 'none'")
    opts.files.get('ui/app.js')!.fill(0)
    const asset = base + 'ui/app.js?v=2'
    expect(blocked(asset)).toBe(false)
    expect(await serve(asset).text()).toBe('original')
    expect(serve(asset, 'POST').status).toBe(404)
    for (const invalid of [
      'https://example.invalid/',
      'kun-app://other/index.html',
      'file:///index.html',
      ...['../', '%2e%2E/', '%252e%252e/', 'ui%2f', 'ui%5c', '%ZZ', '/', 'missing/'].map((p) => base + p + 'index.html')
    ]) {
      expect(blocked(invalid)).toBe(true)
      expect(serve(invalid).status).toBe(404)
    }
  } finally {
    panel.close()
  }
})

it('checks sender, frame, method and parameters independently of the facade', async () => {
  const { opts, invoke, wc } = fixture()
  const panel = await openOrcaPanel(opts)
  try {
    const text = JSON.stringify({ method: 'plugin.request', params: { name: 'echo', input: 3 } })
    expect(await invoke(text, { sender: wc, senderFrame: { ...wc.mainFrame } })).toHaveProperty('error')
    expect(await invoke(text, { sender: {}, senderFrame: wc.mainFrame })).toHaveProperty('error')
    for (const bad of [
      '{',
      'null',
      'x'.repeat(65537),
      '{"method":"constructor"}',
      '{"method":"plugin.request","params":{"name":"echo","panel":"other"}}',
      '{"method":"storage.set","params":{"key":"__proto__","value":1}}'
    ]) {
      expect(await invoke(bad)).toHaveProperty('error')
    }
    expect(opts.request).not.toHaveBeenCalled()
    expect(await invoke(text)).toEqual({ value: { output: 7 } })
    expect(opts.request).toHaveBeenCalledWith('plugin.request', [{ name: 'echo', input: 3 }])
    opts.request.mockRejectedValueOnce(Error('private host path'))
    expect(await invoke(text)).toEqual({ error: 'action_failed' })
    opts.request.mockImplementationOnce(() => new Promise(() => {}))
    const pending = invoke(text)
    await Promise.resolve()
    wc.emit('render-process-gone')
    expect(await pending).toEqual({ error: 'cancelled' })
    panel.post({ event: 'late' })
    expect(wc.mainFrame.send).not.toHaveBeenCalled()
  } finally {
    panel.close()
  }
  expect(opts.onClose).toHaveBeenCalledTimes(1)
})

it('revokes hooks and removes the temporary preload when loading fails', async () => {
  const { opts, child, parent, prefs, wc, protocol, ses, before } = fixture()
  child.loadURL.mockRejectedValueOnce(Error('failed to load'))
  await expect(openOrcaPanel(opts)).rejects.toThrow('failed to load')
  expect(opts.onClose).toHaveBeenCalledTimes(1)
  expect(child.isDestroyed()).toBe(true)
  expect(parent.listenerCount('closed')).toBe(0)
  expect(wc.ipc.removeHandler).toHaveBeenCalledWith(wc.ipc.handle.mock.calls[0][0])
  expect(protocol.unhandle).toHaveBeenCalledWith('kun-app')
  expect(before).toHaveBeenLastCalledWith(null)
  expect(ses.clearStorageData).toHaveBeenCalled()
  await vi.waitFor(() => expect(existsSync(prefs().preload!)).toBe(false))
})

it('enforces the broker method subset on the main side even if the panel invokes IPC directly', async () => {
  const { opts, invoke } = fixture()
  const panel = await openOrcaPanel({ ...opts, supportedMethods: ['storage.keys'] })
  try {
    expect(await invoke(JSON.stringify({ method: 'workspace.readContext' }))).toEqual({ error: 'unknown_method' })
    expect(opts.request).not.toHaveBeenCalled()
    await invoke(JSON.stringify({ method: 'storage.keys' }))
    expect(opts.request).toHaveBeenCalledWith('storage.keys', [])
  } finally {
    panel.close()
  }
})
