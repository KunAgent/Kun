import { app, BrowserWindow, ipcMain, powerMonitor, type IpcMainInvokeEvent, type IpcMainEvent } from 'electron'
import { spawn, type ChildProcess } from 'node:child_process'
import { desktopHelperPath } from '../remote-desktop/native-input'
import { pathToFileURL } from 'node:url'
import { randomUUID } from 'node:crypto'
import type { ComputerOpenOptions, ComputerViewerEvent } from '../../shared/computer-access'
import { COMPUTER_VIEWER_CHANNELS as channels } from '../../shared/computer-viewer-channels'
import { resolveNamedPreloadPath } from '../main-paths'
import { markProtectedWindowContents } from '../protected-window-contents'
import { requestMacRecovery } from './unlock-dialog'
import type { ComputerAccessService } from './service'
import { controlRuntimeHost } from '../control-host/runtime-host'
import { loadControlViewer, secureControlViewer } from '../control-host/viewer-resources'
import { bindDesktopFiles } from '../remote-desktop/desktop-files-host'
import { viewerTitleBar } from './viewer-title-bar'
import { MiniWindow } from './mini-window'

/** No workbench bridge, account credentials, permission grants or arbitrary navigation. */
export class ComputerViewerWindow {
  private window?: BrowserWindow
  private url = ''
  private hostId = ''
  private titleBar?: 'mac' | 'overlay'
  private returnPermission?: () => boolean
  private heartbeatAt = 0
  private timer?: ReturnType<typeof setInterval>
  private disposed = false
  private opening = false
  private unlocking = false
  private generation = 0
  private gameSession = false
  private controlling = false
  private revokeMicrophone?: () => void
  private privacyWatch?: ChildProcess
  private releasePackage?: () => void
  private mode?: MiniWindow
  private startMini = false
  private controlRevision = 0
  private acquiring?: BrowserWindow
  constructor(private readonly service: ComputerAccessService) {
    ipcMain.handle(channels.configuration, event => {
      this.require(event)
      return { ...service.configuration(), titleBar: this.titleBar, fullscreen: this.window!.isFullScreen(),
        ...(this.startMini && this.mode?.supported ? { startMini: true } : {}) }
    })
    ipcMain.handle(channels.mini, (event, active: unknown) => {
      this.require(event)
      if (typeof active !== 'boolean') throw Error('INVALID_REQUEST')
      const window = this.window!, frame = event.senderFrame
      const current = () => this.window === window && !window.isDestroyed() && window.isVisible() && !window.isMinimized() &&
        frame === window.webContents.mainFrame && frame.url === this.url && (!active || window.isFocused())
      if (!current()) throw Error('DESKTOP_WINDOW_INACTIVE')
      return this.mode!.set(active, current)
    })
    ipcMain.handle(channels.invoke, async (event, method, params) => {
      this.require(event)
      if (typeof method === 'string' && method.startsWith('desktop.unlock.')) throw Error('DESKTOP_UNSUPPORTED')
      if (typeof method !== 'string' || Buffer.byteLength(JSON.stringify(params ?? null)) > 100000) throw Error('INVALID_REQUEST')
      if (method === 'desktop.control.acquire') return this.acquire(params)
      if (['desktop.control.release', 'desktop.session.stop', 'desktop.session.cancel', 'desktop.session.reconnect'].includes(method))
        this.invalidateControl()
      const window = this.window
      const result = await service.invoke(method as any, params)
      if (window === this.window) {
        if (method === 'desktop.session.start') this.gameSession = params.quality === 'game60'
        if ('session' in result) this.mode?.display(result.session.display.pixelWidth, result.session.display.pixelHeight)
      }
      return result
    })
    ipcMain.handle(channels.ice, event => { this.require(event); return service.ice() })
    ipcMain.handle(channels.restart, (event, returning) => { this.require(event); return this.restart(returning === true) })
    ipcMain.handle(channels.lockStatus, event => { this.require(event); return this.recoverMac(false) })
    ipcMain.handle(channels.unlock, event => { this.require(event); return this.recoverMac(true) })
    ipcMain.handle(channels.systemLogin, (event, address) => {
      this.require(event)
      const window = this.window!, generation = this.generation
      if (!window.isFocused()) throw Error('DESKTOP_WINDOW_INACTIVE')
      const allowed = this.returnPermission
      return service.systemLogin(this.hostId, address, () => this.window === window && this.generation === generation &&
        !window.isDestroyed() && window.isFocused() && allowed?.() === true)
    })
    ipcMain.handle(channels.close, event => { this.require(event); return this.close('user_ended') })
    ipcMain.handle(channels.fullscreen, (event, active?: boolean) => {
      this.require(event)
      if (active !== undefined && typeof active !== 'boolean') throw Error('INVALID_REQUEST')
      return this.mode!.fullscreen(active)
    })
    ipcMain.on(channels.heartbeat, this.heartbeat)
    powerMonitor.on('lock-screen', this.inactive)
    powerMonitor.on('suspend', this.inactive)
    powerMonitor.on('user-did-resign-active', this.inactive)
  }
  private invalidateControl() {
    this.revokeMicrophone?.()
    ++this.controlRevision
    this.controlling = false
  }
  private async acquire(params: { sessionId: string; epoch: number }) {
    const window = this.window!, revision = this.controlRevision, frame = window.webContents.mainFrame
    const current = () => this.window === window && revision === this.controlRevision && !this.mode?.viewOnly &&
      !window.isDestroyed() && window.isFocused() && window.isVisible() && !window.isMinimized() &&
      frame === window.webContents.mainFrame && frame.url === this.url && this.returnPermission?.() === true
    if (!current()) throw Error('DESKTOP_WINDOW_INACTIVE')
    if (this.acquiring === window) throw Error('DESKTOP_BUSY')
    this.acquiring = window
    try {
      const result = await this.service.invoke('desktop.control.acquire', params, undefined, current)
      if (!current()) {
        // A release can have reached the host before the acquire. Compensate only for
        // this session, never for a replacement viewer or a newly selected display.
        if (this.window === window) {
          this.invalidateControl()
          await this.service.invoke('desktop.control.release', { sessionId: params.sessionId, epoch: params.epoch }).catch(() => {})
        }
        throw Error('DESKTOP_WINDOW_INACTIVE')
      }
      this.controlling = result.mode === 'control'
      return result
    } finally {
      if (this.acquiring === window) this.acquiring = undefined
    }
  }
  private require(event: IpcMainInvokeEvent | IpcMainEvent) {
    if (this.disposed || !this.window || this.window.isDestroyed() || event.sender !== this.window.webContents ||
        event.senderFrame !== this.window.webContents.mainFrame || event.senderFrame.url !== this.url) throw Error('UNTRUSTED_DESKTOP_VIEWER')
  }
  private heartbeat = (event: IpcMainEvent) => {
    try {
      this.require(event)
      if (!this.window!.isVisible() || this.window!.isMinimized()) { void this.close('window_hidden'); return }
      this.heartbeatAt = performance.now()
      this.event({ type: 'lease', validForMs: 1500 })
    } catch { /* Untrusted heartbeats never extend the current viewer's lifetime. */ }
  }
  private inactive = () => { void this.close('controller_inactive') }
  private async recoverMac(submit: boolean) {
    if (this.unlocking) return 'busy'
    const parent = this.window!, generation = this.generation, allowed = this.returnPermission
    const current = () => this.window === parent && generation === this.generation && !this.disposed &&
      !parent.isDestroyed() && parent.isVisible() && !parent.isMinimized() && allowed?.() === true &&
      (!submit || parent.isFocused())
    if (!current()) return 'unavailable'
    if (submit) this.unlocking = true
    try { return await requestMacRecovery(parent, submit, current, () => this.service.macRecovery(this.hostId, current)) }
    finally { if (submit) this.unlocking = false }
  }
  private async restart(returning: boolean) {
    if (this.opening || this.unlocking || this.disposed) throw Error('DESKTOP_BUSY')
    const window = this.window, generation = this.generation
    this.opening = true
    try {
      const allowed = this.returnPermission
      const current = () => this.window === window && generation === this.generation && !!window && !window.isDestroyed() &&
        (!returning || window.isFocused()) && window.isVisible() && !window.isMinimized() && allowed?.() === true
      // The original grant stays pinned for the lifetime of this window, including manual retries.
      if (!current()) throw Error('DESKTOP_AUTHORITY_CHANGED')
      const configuration = await this.service.open(this.hostId, current)
      if (this.disposed || generation !== this.generation || this.window !== window || window?.isDestroyed())
        throw Error('DESKTOP_CANCELLED')
      return configuration
    } catch (error) {
      if (generation !== this.generation || this.window !== window) await this.close('viewer_cancelled')
      throw error
    } finally {
      this.opening = false
      if (!this.window) { this.releasePackage?.(); this.releasePackage = undefined }
    }
  }
  event(value: ComputerViewerEvent) {
    const window = this.window
    if (window && !window.isDestroyed()) window.webContents.send(channels.event, value)
    if (value.type === 'close') {
      this.controlling = this.gameSession = false
      const watch = this.privacyWatch; this.privacyWatch = undefined; watch?.stdin?.end()
      ++this.generation
      clearInterval(this.timer); this.timer = undefined; this.window = undefined; this.mode = undefined
      if (window && !window.isDestroyed()) window.destroy()
      if (!this.opening) { this.releasePackage?.(); this.releasePackage = undefined }
    }
  }
  async open(hostId: string, options?: ComputerOpenOptions) {
    if (options !== undefined && (!options || typeof options !== 'object' || Array.isArray(options) ||
        Object.getPrototypeOf(options) !== Object.prototype || Object.keys(options).some(key => key !== 'startMini') ||
        options.startMini !== undefined && typeof options.startMini !== 'boolean')) throw Error('INVALID_REQUEST')
    if (this.disposed || this.opening) throw Error('DESKTOP_BUSY')
    if (this.window && !this.window.isDestroyed()) {
      if (this.service.status().active) throw Error('DESKTOP_BUSY')
      const ended = this.window; this.window = undefined; this.mode = undefined
      this.invalidateControl()
      this.gameSession = false
      clearInterval(this.timer); this.timer = undefined; ended.destroy()
      this.releasePackage?.(); this.releasePackage = undefined
    }
    this.opening = true
    const generation = ++this.generation
    try {
      const resource = await controlRuntimeHost().viewerResource()
      if (this.disposed || generation !== this.generation) { resource.release(); throw Error('DESKTOP_CANCELLED') }
      this.releasePackage = resource.release
      const title = await viewerTitleBar(resource.entry)
      if (this.disposed || generation !== this.generation) throw Error('DESKTOP_CANCELLED')
      const configuration = await this.service.open(hostId)
      if (this.disposed || generation !== this.generation) throw Error('DESKTOP_CANCELLED')
      this.hostId = hostId
      this.titleBar = title.frame
      this.returnPermission = this.service.returnPermission(hostId)
      const appPath = app.getAppPath()
      const window = new BrowserWindow({ ...title.options, title: `${configuration.name} — Kun`, width: 1180, height: 780, minWidth: 640, minHeight: 460, show: false,
        webPreferences: { preload: resolveNamedPreloadPath(appPath, 'remote-desktop-viewer'), partition: 'kun-viewer-' + randomUUID(),
          sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, autoplayPolicy: 'no-user-gesture-required' } })
      this.window = window
      this.startMini = options?.startMini === true
      const release = () => {
        if (this.window !== window) return
        this.invalidateControl(); this.service.release()
      }
      this.mode = new MiniWindow(window, title.mini === true, release, active => {
        if (this.window === window && !window.isDestroyed()) window.webContents.send(channels.event, { type: 'fullscreen', active })
      })
      if (process.platform === 'linux') {
        const watch = spawn(desktopHelperPath(), ['--watch-session'], { stdio: ['pipe', 'ignore', 'ignore'] })
        this.privacyWatch = watch
        const inactive = () => { if (this.privacyWatch === watch) this.inactive() }
        watch.once('error', inactive); watch.once('exit', inactive)
      }
      markProtectedWindowContents(window.webContents)
      this.url = pathToFileURL(resource.entry).href
      const live = () => !this.disposed && this.window === window && !window.isDestroyed() &&
        window.isVisible() && !window.isMinimized() && performance.now() - this.heartbeatAt < 1500 &&
        this.returnPermission?.() === true
      const controlling = () => live() && !this.mode?.viewOnly && this.controlling
      this.revokeMicrophone = secureControlViewer(window, resource.entry, () => this.gameSession && controlling(), controlling)
      if (window.webContents.ipc) bindDesktopFiles(window, 'viewer', this.url, live)
      window.webContents.once('render-process-gone', () => { void this.close('viewer_crashed') })
      window.on('blur', release)
      window.on('minimize', () => { void this.close('window_minimized') })
      window.on('hide', () => { void this.close('window_hidden') })
      window.on('close', event => { event.preventDefault(); void this.close('window_closed') })
      window.once('closed', () => { if (this.window === window) { this.window = undefined; void this.close('window_closed') } })
      window.show()
      await loadControlViewer(window, this.url)
      if (this.window !== window || window.isDestroyed()) throw Error('DESKTOP_CANCELLED')
      window.show(); this.heartbeatAt = performance.now()
      this.timer = setInterval(() => { if (performance.now() - this.heartbeatAt > 2500) void this.close('viewer_unresponsive') }, 500)
      this.timer.unref()
    } catch (error) { await this.close('viewer_load_failed'); throw error }
    finally {
      this.opening = false
      if (!this.window) { this.releasePackage?.(); this.releasePackage = undefined }
    }
    return this.service.status()
  }
  async close(reason = 'user_ended') {
    this.gameSession = this.controlling = false
    const watch = this.privacyWatch; this.privacyWatch = undefined; watch?.stdin?.end()
    ++this.generation
    // A delayed stop reply must not release a newer window's package reservation.
    const releasePackage = this.releasePackage
    clearInterval(this.timer); this.timer = undefined
    const stopping = this.service.close(reason)
    const window = this.window; this.window = undefined; this.mode = undefined
    if (window && !window.isDestroyed()) window.destroy()
    await stopping
    if (!this.opening && this.releasePackage === releasePackage) { releasePackage?.(); this.releasePackage = undefined }
  }
  async dispose() {
    await this.close('application_quit'); this.disposed = true
    ipcMain.removeListener(channels.heartbeat, this.heartbeat)
    powerMonitor.removeListener('lock-screen', this.inactive)
    powerMonitor.removeListener('suspend', this.inactive)
    powerMonitor.removeListener('user-did-resign-active', this.inactive)
    for (const channel of [channels.configuration, channels.invoke, channels.ice, channels.close, channels.fullscreen, channels.restart,
      channels.mini, channels.systemLogin, channels.lockStatus, channels.unlock]) ipcMain.removeHandler(channel)
  }
}
