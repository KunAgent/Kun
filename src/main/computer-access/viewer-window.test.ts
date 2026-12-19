import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { ipcMain } from 'electron'
import { afterEach, expect, it, vi } from 'vitest'
import { admitControlOperation, pauseControlAdmission, resumeControlAdmission } from '../control-host/admission'
const viewerEntry = resolve('verified release', 'viewer', 'index.html')
const capabilities = vi.hoisted(() => ({ mini: true }))
const h = vi.hoisted(() => ({ resource: vi.fn(), windows: [] as any[], handlers: new Map<string, (...args: any[]) => any>() }))
vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events')
  class Window extends EventEmitter {
    webContents = Object.assign(new EventEmitter(), {send: vi.fn(), mainFrame: {url: pathToFileURL(viewerEntry).href}})
    destroyed = false
    full = false
    setFullScreen = vi.fn()
    constructor() { super(); h.windows.push(this) }
    destroy() { this.destroyed = true; this.emit('closed') }
    isDestroyed() { return this.destroyed }
    focused = true
    isFocused() { return this.focused }
    isVisible() { return true }
    isMinimized() { return false }
    isFullScreen() { return this.full }
    minimum = [640, 460]
    bounds = { x: -1500, y: 70, width: 1180, height: 780 }
    top = false
    maximized = false
    getBounds() { return { ...this.bounds } }
    getNormalBounds() { return this.getBounds() }
    getMinimumSize() { return this.minimum }
    isMaximized() { return this.maximized }
    isAlwaysOnTop() { return this.top }
    isMaximizable() { return true }
    isFullScreenable() { return true }
    maximize() { this.maximized = true }
    unmaximize() { this.maximized = false }
    setAlwaysOnTop(top: boolean) { this.top = top }
    setBounds(bounds: typeof this.bounds) { this.bounds = bounds }
    setMinimumSize(w: number, h: number) { this.minimum = [w, h] }
    setAspectRatio = vi.fn()
    setFullScreenable = vi.fn()
    setMaximizable = vi.fn()
    show() {}
  }
  return { app: {getAppPath: () => '/app'}, BrowserWindow: Window,
    screen: Object.assign(new EventEmitter(), {
      getDisplayMatching: () => ({ workArea: { x: -1600, y: 30, width: 1600, height: 900 } })
    }),
    ipcMain: Object.assign(new EventEmitter(), {handle: (name: string, run: (...args: any[]) => any) => h.handlers.set(name, run),
      removeHandler: (name: string) => h.handlers.delete(name)}), powerMonitor: new EventEmitter() }
})
vi.mock('node:child_process', async importOriginal => {
  const { EventEmitter } = await import('node:events')
  // The Linux session watcher belongs to the OS, not to the mocked viewer lifecycle.
  return { ...await importOriginal<typeof import('node:child_process')>(), spawn: () => new EventEmitter() }
})
vi.mock('../control-host/runtime-host', () => ({ controlRuntimeHost: () => ({viewerResource: h.resource}) }))
vi.mock('../control-host/viewer-resources', () => ({ loadControlViewer: vi.fn(async () => {}), secureControlViewer: vi.fn() }))
vi.mock('./viewer-title-bar', () => ({ viewerTitleBar: async () => ({ frame: 'mac', options: {}, ...capabilities }) }))
vi.mock('../main-paths', () => ({ resolveNamedPreloadPath: () => '/app/preload.cjs' }))
vi.mock('../protected-window-contents', () => ({ markProtectedWindowContents: vi.fn() }))
import { ComputerViewerWindow } from './viewer-window'

let viewer: ComputerViewerWindow | undefined
function fixture(open = async () => ({hostId: 'host', name: 'Mac'}), allowed = () => true) {
  resumeControlAdmission()
  h.resource.mockImplementation(async () => ({entry: viewerEntry, release: admitControlOperation()}))
  const service = { returnPermission: vi.fn(() => allowed), open: vi.fn(open), close: vi.fn(async () => {}), status: () => ({}), release: vi.fn(), configuration: vi.fn() }
  viewer = new ComputerViewerWindow(service as any)
  return service
}
afterEach(async () => { await viewer?.dispose(); viewer = undefined; resumeControlAdmission(); h.windows.length = 0; vi.clearAllMocks() })
it('pins the package for the complete viewer lifetime including gaps between desktop sessions', async () => {
  const service = fixture()
  await viewer!.open('host')
  expect(service.status()).toEqual({}) // No active remote session while changing display.
  expect(pauseControlAdmission()).toBe(false)
  await viewer!.close()
  expect(pauseControlAdmission()).toBe(true)
})
it('keeps update admission closed until a cancelled asynchronous open has drained', async () => {
  let finish!: (value: {hostId: string; name: string}) => void
  const service = fixture(() => new Promise(resolve => { finish = resolve }))
  const opening = viewer!.open('host')
  const rejected = expect(opening).rejects.toThrow('DESKTOP_CANCELLED')
  await vi.waitFor(() => expect(service.open).toHaveBeenCalled())
  await viewer!.close()
  expect(pauseControlAdmission()).toBe(false)
  finish({hostId: 'host', name: 'Mac'})
  await rejected
  expect(h.windows).toHaveLength(0)
  expect(pauseControlAdmission()).toBe(true)
})
it('releases the package after an unexpected native window destruction even without a live session', async () => {
  fixture()
  await viewer!.open('host')
  h.windows[0].destroy()
  await vi.waitFor(() => expect(pauseControlAdmission()).toBe(true))
})
it('rejects fullscreen IPC after the main frame leaves the verified viewer URL', async () => {
  fixture(); await viewer!.open('host')
  const window = h.windows[0], contents = window.webContents
  contents.mainFrame.url = new URL('other.html', contents.mainFrame.url).href
  expect(() => h.handlers.get('computer-viewer:fullscreen')!({ sender: contents, senderFrame: contents.mainFrame }, true))
    .toThrow('UNTRUSTED_DESKTOP_VIEWER')
  expect(window.setFullScreen).not.toHaveBeenCalled()
})
it('isolates password operations from generic viewer IPC and requires the verified focused frame and original grant', async () => {
  let allowed = true
  const service = fixture(undefined, () => allowed)
  const macRecovery = vi.fn(async () => ({ status: async () => 'permission' }))
  Object.assign(service, { macRecovery })
  await viewer!.open('host')
  const window = h.windows[0], contents = window.webContents
  const event = { sender: contents, senderFrame: contents.mainFrame }
  const unlock = h.handlers.get('computer-viewer:unlock')!
  const invoke = h.handlers.get('computer-viewer:invoke')!
  for (const operation of ['status', 'prepare', 'submit'])
    await expect(invoke(event, 'desktop.unlock.' + operation, {})).rejects.toThrow('DESKTOP_UNSUPPORTED')
  expect(() => unlock({ ...event, senderFrame: { url: contents.mainFrame.url } })).toThrow('UNTRUSTED_DESKTOP_VIEWER')
  window.focused = false
  await expect(unlock(event)).resolves.toBe('unavailable')
  expect(macRecovery).not.toHaveBeenCalled()
  window.focused = true
  await expect(unlock(event)).resolves.toBe('permission')
  allowed = false
  await expect(unlock(event)).resolves.toBe('unavailable')
  expect(macRecovery).toHaveBeenCalledTimes(1)
})
it('never returns raw recovery errors to the viewer', async () => {
  const service = fixture()
  Object.assign(service, { macRecovery: async () => { throw Error('untrusted response body') } })
  await viewer!.open('host')
  const contents = h.windows[0].webContents
  await expect(h.handlers.get('computer-viewer:lock-status')!({ sender: contents, senderFrame: contents.mainFrame }))
    .resolves.toBe('unavailable')
})
it('waits for native fullscreen, coalesces clicks and follows an exit performed through system controls', async () => {
  fixture(); await viewer!.open('host')
  const window = h.windows[0], contents = window.webContents
  const toggle = (active?: boolean) => h.handlers.get('computer-viewer:fullscreen')!({sender:contents,senderFrame:contents.mainFrame}, active)
  const enter = toggle(true)
  expect(toggle(true)).toBe(enter)
  expect(window.setFullScreen).toHaveBeenCalledExactlyOnceWith(true)
  window.full = true; window.emit('enter-full-screen')
  await expect(enter).resolves.toBe(true)
  window.full = false; window.emit('leave-full-screen')
  expect(contents.send).toHaveBeenLastCalledWith('computer-viewer:event', {type:'fullscreen',active:false})
  const again = toggle()
  expect(window.setFullScreen).toHaveBeenLastCalledWith(true)
  window.destroy()
  await expect(again).rejects.toThrow('DESKTOP_CANCELLED')
})
it('reports a native fullscreen transition that never completed and allows another request', async () => {
  vi.useFakeTimers()
  try {
    fixture(); await viewer!.open('host')
    const window = h.windows[0], contents = window.webContents
    const event = { sender: contents, senderFrame: contents.mainFrame }
    const toggle = () => h.handlers.get('computer-viewer:fullscreen')!(event, true)
    const rejected = expect(toggle()).rejects.toThrow('DESKTOP_FULLSCREEN_FAILED')
    for (let elapsed = 0; elapsed < 4500; elapsed += 500) {
      ipcMain.emit('computer-viewer:heartbeat', event)
      await vi.advanceTimersByTimeAsync(500)
    }
    await rejected
    const retry = toggle()
    window.full = true; window.emit('enter-full-screen')
    await expect(retry).resolves.toBe(true)
  } finally { vi.useRealTimers() }
})
it.each(['window_close', 'authority_close'])('fences a pending display restart after %s before releasing the package', async reason => {
  const service = fixture()
  await viewer!.open('host')
  let finish!: (value: {hostId: string; name: string}) => void
  service.open.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  const contents = h.windows[0].webContents
  const restart = h.handlers.get('computer-viewer:restart')!({ sender: contents, senderFrame: contents.mainFrame })
  const rejected = expect(restart).rejects.toThrow('DESKTOP_CANCELLED')
  await vi.waitFor(() => expect(service.open).toHaveBeenCalledTimes(2))
  if (reason === 'window_close') await viewer!.close()
  else viewer!.event({type: 'close', reason: 'account_changed'})
  expect(pauseControlAdmission()).toBe(false)
  finish({hostId: 'host', name: 'Mac'})
  await rejected
  expect(service.close).toHaveBeenCalledWith('viewer_cancelled')
  expect(pauseControlAdmission()).toBe(true)
})
it('an old close reply cannot release the package pinned by a newer viewer', async () => {
  const service = fixture()
  await viewer!.open('host')
  let finish!: () => void
  service.close.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve }))
  const oldClose = viewer!.close()
  viewer!.event({type: 'close', reason: 'confirmed_ended'})
  await viewer!.open('host')
  finish(); await oldClose
  expect(pauseControlAdmission()).toBe(false)
  await viewer!.close()
  expect(pauseControlAdmission()).toBe(true)
})

it('only permits a return from system sign-in in the original focused viewer', async () => {
  const service = fixture()
  await viewer!.open('host')
  const window = h.windows[0], contents = window.webContents
  const resume = () => h.handlers.get('computer-viewer:restart')!({ sender: contents, senderFrame: contents.mainFrame }, true)
  window.focused = false
  await expect(resume()).rejects.toThrow('DESKTOP_AUTHORITY_CHANGED')
  expect(service.open).toHaveBeenCalledTimes(1)
  window.focused = true
  await resume()
  expect(service.open).toHaveBeenLastCalledWith('host', expect.any(Function))
})


it('pins manual retries to the original grant without opening a new pairing', async () => {
  let authorized = true
  const service = fixture(undefined, () => authorized)
  await viewer!.open('host')
  const contents = h.windows[0].webContents
  const retry = () => h.handlers.get('computer-viewer:restart')!({ sender: contents, senderFrame: contents.mainFrame })
  await retry()
  expect(service.open).toHaveBeenLastCalledWith('host', expect.any(Function))
  expect(service.returnPermission).toHaveBeenCalledTimes(1)
  authorized = false
  await expect(retry()).rejects.toThrow('DESKTOP_AUTHORITY_CHANGED')
  expect(service.open).toHaveBeenCalledTimes(2)
})

function ipc(window: any, channel: string, ...args: unknown[]) {
  const sender = window.webContents
  return h.handlers.get('computer-viewer:' + channel)!({ sender, senderFrame: sender.mainFrame }, ...args)
}

it('passes a launch preference, snaps on the matching monitor and restores without reconnecting', async () => {
  const service = fixture()
  await viewer!.open('host', { startMini: true })
  const w = h.windows[0], original = w.getBounds()
  expect(ipc(w, 'configuration')).toMatchObject({ startMini: true })
  expect(w.top).toBe(false) // A viewer must explicitly accept the preference.
  w.maximized = true
  await expect(ipc(w, 'mini', true)).resolves.toBe(true)
  expect(w.top).toBe(true)
  expect(w.maximized).toBe(false)
  expect(w.getBounds()).toEqual({ x: -448, y: 638, width: 448, height: 292 })
  expect(w.setAspectRatio).toHaveBeenCalledWith(16 / 9, { width: 0, height: 40 })
  w.bounds = { x: -1590, y: 32, width: 512, height: 300 }
  w.emit('move'); w.emit('resize')
  await vi.waitFor(() => expect(w.getBounds()).toEqual({ x: -1600, y: 30, width: 512, height: 328 }))
  await expect(ipc(w, 'mini', false)).resolves.toBe(false)
  expect(w.getBounds()).toEqual(original)
  expect(w.top).toBe(false)
  expect(w.maximized).toBe(true)
  expect(w.minimum).toEqual([640, 460])
  expect(w.setAspectRatio).toHaveBeenLastCalledWith(0)
  expect(h.windows).toHaveLength(1)
  expect(service.open).toHaveBeenCalledTimes(1)
  expect(service.close).not.toHaveBeenCalled()
})

it('keeps an older integrated viewer in its regular frame', async () => {
  capabilities.mini = false
  try { fixture(); await viewer!.open('host', { startMini: true }) }
  finally { capabilities.mini = true }
  const w = h.windows[0]
  expect(ipc(w, 'configuration')).not.toHaveProperty('startMini')
  await expect(ipc(w, 'mini', true)).resolves.toBe(false)
  expect(w.top).toBe(false)
})

it('rejects malformed preferences and mini IPC outside the trusted, focused main frame', async () => {
  const service = fixture()
  for (const bad of [null, true, [], { startMini: 1 }, { alwaysOnTop: true }])
    await expect(viewer!.open('host', bad as any)).rejects.toThrow('INVALID_REQUEST')
  expect(service.open).not.toHaveBeenCalled()
  await viewer!.open('host')
  const w = h.windows[0], sender = w.webContents
  expect(() => ipc(w, 'mini', 'true')).toThrow('INVALID_REQUEST')
  expect(() => h.handlers.get('computer-viewer:mini')!({ sender, senderFrame: { ...sender.mainFrame } }, true))
    .toThrow('UNTRUSTED_DESKTOP_VIEWER')
  w.focused = false
  expect(() => ipc(w, 'mini', true)).toThrow('DESKTOP_WINDOW_INACTIVE')
  expect(w.top).toBe(false)
})

it('leaves native fullscreen before compacting and honours native confirmation on restore', async () => {
  fixture(); await viewer!.open('host')
  const w = h.windows[0]
  w.full = true; w.emit('enter-full-screen')
  const enter = ipc(w, 'mini', true)
  expect(w.setFullScreen).toHaveBeenLastCalledWith(false)
  expect(w.top).toBe(false)
  w.full = false; w.emit('leave-full-screen')
  await expect(enter).resolves.toBe(true)
  await expect(ipc(w, 'fullscreen', true)).resolves.toBe(false)
  const restore = ipc(w, 'mini', false)
  expect(w.setFullScreen).toHaveBeenLastCalledWith(true)
  w.full = true; w.emit('enter-full-screen')
  await expect(restore).resolves.toBe(false)
  expect(w.top).toBe(false)
})

it.each(['mini', 'blur'])('fences a pending acquire even after returning from %s', async reason => {
  const service = fixture()
  let finish!: (result: unknown) => void
  const invoke = vi.fn().mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    .mockResolvedValue({ mode: 'view', controlEpoch: 3 })
  Object.assign(service, { invoke })
  await viewer!.open('host')
  const w = h.windows[0], params = { sessionId: 'session', epoch: 1 }
  const acquire = () => ipc(w, 'invoke', 'desktop.control.acquire', params)
  const pending = acquire()
  if (reason === 'mini') {
    await ipc(w, 'mini', true)
    await expect(acquire()).rejects.toThrow('DESKTOP_WINDOW_INACTIVE')
    await ipc(w, 'mini', false)
  } else { w.focused = false; w.emit('blur'); w.focused = true }
  expect(service.release).toHaveBeenCalled()
  expect(invoke.mock.calls[0][3]()).toBe(false)
  await expect(acquire()).rejects.toThrow('DESKTOP_BUSY')
  finish({ mode: 'control', controlEpoch: 2 })
  await expect(pending).rejects.toThrow('DESKTOP_WINDOW_INACTIVE')
  expect(invoke).toHaveBeenLastCalledWith('desktop.control.release', params)
})
