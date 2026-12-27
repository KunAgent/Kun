import { app, BrowserWindow, screen, session, type IpcMainInvokeEvent } from 'electron'
import { z } from 'zod'
import { createAnnotationOverlay } from './annotation'
import { validCaption } from '../../shared/kundive-annotation'
import { randomUUID } from 'node:crypto'
import type { KundiveLayout, KundivePhase } from '../../shared/kundive'
import { resolveNamedPreloadPath } from '../main-paths'
import { markProtectedWindowContents } from '../protected-window-contents'
import { createController } from './controller'
import { currentFrame, type KundiveHost } from './host'

const placement = {
  position: z.enum(['center', 'left', 'right', 'top', 'bottom']).optional(),
  color: z.enum(['red', 'blue', 'green', 'yellow']).optional()
}
const markSchema = z.discriminatedUnion('shape', [
  z.strictObject({ ...placement, shape: z.enum(['circle', 'rectangle', 'arrow', 'clear']) }),
  z.strictObject({ ...placement, shape: z.literal('text'), text: z.string().refine(validCaption) })
])

const layoutSizes: Record<KundiveLayout, { width: number; height: number }> = {
  compact: { width: 320, height: 88 },
  voice: { width: 380, height: 252 },
  drive: { width: 440, height: 438 },
  expanded: { width: 460, height: 740 },
  draft: { width: 424, height: 226 },
  review: { width: 424, height: 410 },
  progress: { width: 424, height: 130 },
  result: { width: 424, height: 100 }
}

function isLayout(value: unknown): value is KundiveLayout {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(layoutSizes, value)
}

export function createPanel(host: KundiveHost, owner: BrowserWindow, entry: string, url: string, disposed: () => void) {
  const isolated = session.fromPartition(`kundive-${randomUUID()}`, { cache: false })
  function bounds(layout: KundiveLayout) {
    const area = screen.getDisplayMatching(owner.getBounds()).workArea
    const size = layoutSizes[layout]
    const width = Math.min(area.width, size.width)
    const height = Math.min(area.height, size.height)
    return { x: area.x + Math.round((area.width - width) / 2), y: area.y, width, height }
  }
  const window = new BrowserWindow({
    title: 'kundive', ...bounds('compact'), frame: false, transparent: true, hasShadow: false,
    backgroundColor: '#00000000', acceptFirstMouse: true, resizable: false,
    show: false, alwaysOnTop: true, fullscreenable: false,
    webPreferences: {
      session: isolated, preload: resolveNamedPreloadPath(app.getAppPath(), 'kundive'),
      additionalArguments: [`--kundive-panel=${encodeURIComponent(url)}`],
      sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true,
      webviewTag: false, devTools: false, spellcheck: false, navigateOnDragDrop: false
    }
  })
  const contents = window.webContents
  const launcher = owner.webContents
  const overlay = createAnnotationOverlay()
  let closed = false
  let loaded = false
  let opening: Promise<void> | undefined
  let firstLayout: (() => void) | undefined
  let cancelOpening: (() => void) | undefined
  let phase: KundivePhase = 'idle'
  let activeLayout: KundiveLayout = 'compact'
  function reposition() {
    if (!closed && !owner.isDestroyed() && !window.isDestroyed()) window.setBounds(bounds(activeLayout), false)
  }
  function ownerCurrent() {
    return !owner.isDestroyed() && !launcher.isDestroyed() && host.workbench() === owner &&
      currentFrame(owner, { sender: launcher, senderFrame: launcher.mainFrame }, entry, false)
  }
  function current() {
    return !closed && !contents.isDestroyed() && ownerCurrent() &&
      currentFrame(window, { sender: contents, senderFrame: contents.mainFrame }, url, true)
  }
  const controller = createController(host, current, state => {
    const previous = phase
    phase = closed ? 'idle' : state.phase
    if ((!state.drive || phase !== previous) && ownerCurrent()) launcher.send('kundive:phase', { phase, visible: !closed && loaded })
    if (current()) contents.send('kundive:state', state)
  }, () => { if (current()) contents.send('kundive:config-change') }, selection => {
    if (ownerCurrent()) launcher.send('kundive:selection', selection)
  }, () => window.isFocused(), event => {
    if (current()) contents.send('kundive:dictation', event)
  }, overlay)

  function close() {
    if (closed) return
    closed = true
    cancelOpening?.()
    overlay.clear()
    try { controller.stop() } finally {
      owner.removeListener('moved', reposition)
      screen.removeListener('display-metrics-changed', reposition)
      screen.removeListener('display-removed', reposition)
      owner.removeListener('closed', close)
      launcher.removeListener('render-process-gone', close)
      launcher.removeListener('did-start-navigation', ownerNavigation)
      isolated.setPermissionRequestHandler(null)
      isolated.setPermissionCheckHandler(null)
      isolated.webRequest.onBeforeRequest(null)
      disposed()
      if (!window.isDestroyed()) window.destroy()
    }
  }
  function ownerNavigation(event: Electron.WebContentsDidStartNavigationEventParams) {
    if (event.isMainFrame && !event.isSameDocument) close()
  }
  function bind(name: string, count: number, action: (arg: unknown) => unknown) {
    // WebContents-scoped: there is no panel command on global ipcMain or the remote dispatcher.
    contents.ipc.handle(`kundive:${name}`, async (event: IpcMainInvokeEvent, ...args: unknown[]) => {
      try {
        if (!current() || !currentFrame(window, event, url, true) || args.length !== count) throw new Error()
        return await action(args[0])
      } catch { throw new Error('kundive: unavailable') }
    })
  }
  try {
    markProtectedWindowContents(contents)
    window.setContentProtection(true)
    // An always-on-top window alone can be left on another macOS Space.
    if (process.platform === 'darwin') {
      window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true })
    }
    window.on('close', close)
    window.once('closed', close)
    window.on('focus', controller.focus)
    window.on('blur', controller.blur)
    window.on('hide', controller.cancelAudio)
    window.on('minimize', controller.cancelAudio)
    contents.on('unresponsive', close)
    owner.on('moved', reposition)
    screen.on('display-metrics-changed', reposition)
    screen.on('display-removed', reposition)
    owner.once('closed', close)
    launcher.once('render-process-gone', close)
    launcher.on('did-start-navigation', ownerNavigation)
    contents.once('render-process-gone', close)
    contents.once('preload-error', close)
    contents.once('destroyed', close)
    contents.setWindowOpenHandler(() => ({ action: 'deny' }))
    contents.on('will-attach-webview', event => event.preventDefault())
    contents.on('will-navigate', event => event.preventDefault())
    contents.on('will-frame-navigate', event => event.preventDefault())
    contents.on('will-redirect', event => event.preventDefault())
    contents.on('did-start-navigation', event => { if (loaded || !event.isMainFrame || event.url !== url) close() })
    contents.on('did-navigate-in-page', close)
    isolated.on('will-download', event => event.preventDefault())
    const root = new URL('./', url).href
    isolated.webRequest.onBeforeRequest((details, callback) => {
      const allowed = details.method === 'GET' && (details.resourceType === 'mainFrame'
        ? details.url === url : ['script', 'stylesheet', 'font', 'image'].includes(details.resourceType) && details.url.startsWith(root))
      callback({ cancel: !allowed })
    })
    isolated.setPermissionCheckHandler((sender, permission, _origin, details) =>
      sender === contents && permission === 'media' && details.isMainFrame && details.requestingUrl === url &&
      details.mediaType === 'audio' && controller.allowAudio())
    isolated.setPermissionRequestHandler((sender, permission, callback, details) => {
      if (sender !== contents || permission !== 'media' || !details.isMainFrame || details.requestingUrl !== url ||
          !('mediaTypes' in details) || details.mediaTypes?.length !== 1 || details.mediaTypes[0] !== 'audio' ||
          !controller.allowAudio() || !window.isFocused()) return callback(false)
      void controller.authorizeAudio().then(ok => callback(ok && current() && window.isFocused()), () => callback(false))
    })
    bind('layout', 1, layout => {
      if (!isLayout(layout)) throw new Error()
      activeLayout = layout
      reposition()
      firstLayout?.()
    })
    bind('config', 0, controller.config)
    bind('select', 1, controller.select)
    bind('permissions', 1, controller.permissions)
    bind('windows', 0, () => controller.windows())
    bind('live-windows', 0, () => controller.windows(true))
    bind('live-start', 1, controller.startLive)
    bind('live-exchange', 1, controller.liveExchange)
    bind('live-frame', 1, controller.liveFrame)
    bind('live-end', 1, controller.liveEnd)
    bind('live-mention', 1, controller.liveMention)
    bind('annotate', 1, input => {
      const mark = markSchema.parse(input)
      if (mark.shape !== 'clear' && !['idle', 'done', 'error', 'stopped'].includes(phase) &&
          !(phase === 'listening' && controller.canMarkLive())) throw new Error()
      return overlay.show(mark)
    })
    bind('start', 1, controller.start)
    bind('drive-start', 1, controller.startDrive)
    bind('drive-pause', 0, controller.pauseDrive)
    bind('approve', 1, controller.approve)
    bind('resume', 0, controller.resume)
    bind('stop', 0, () => controller.stop())
    bind('dictate', 1, controller.dictate)
    bind('transcribe', 1, controller.transcribe)
    bind('close', 0, close)
    bind('open-settings', 1, section => {
      if (section !== 'providers' && section !== 'speechToText') throw new Error()
      controller.stop()
      launcher.send('kundive:settings', section)
      owner.show()
      owner.focus()
    })
  } catch (error) { close(); throw error }

  function reveal() {
    if (!current()) { close(); throw new Error() }
    if (window.isMinimized()) window.restore()
    reposition()
    window.show()
    window.focus()
    launcher.send('kundive:phase', { phase, visible: true })
  }

  async function open() {
    // loadURL can succeed even if React never mounted in the transparent window.
    // Wait for its first authenticated layout, not for model or voice configuration.
    const mounted = new Promise<void>(resolve => { firstLayout = resolve })
    const cancelled = new Promise<never>((_, reject) => { cancelOpening = () => reject(new Error()) })
    const timer = setTimeout(close, 10_000)
    try {
      await Promise.race([Promise.all([window.loadURL(url), mounted]), cancelled])
      loaded = true
      reveal()
    } catch (error) { close(); throw error }
    finally {
      clearTimeout(timer)
      firstLayout = cancelOpening = undefined
    }
  }
  return {
    close,
    async show() {
      if (loaded) return reveal()
      return opening ??= open()
    }
  }
}
