import { screen, type BrowserWindow, type Rectangle } from 'electron'
import { bindViewerFullscreen } from './fullscreen'

// The integrated viewer reserves 40 DIP for the draggable title bar and native buttons.
const toolbar = 40
const clamp = (n: number, low: number, high: number) => Math.min(high, Math.max(low, n))

function fit(bounds: Rectangle, area: Rectangle, snap: boolean): Rectangle {
  const width = Math.min(bounds.width, area.width), height = Math.min(bounds.height, area.height)
  function position(value: number, low: number, high: number) {
    if (snap && value - low <= 18) return low
    if (snap && high - value <= 18) return high
    return clamp(value, low, high)
  }
  return { width, height, x: position(bounds.x, area.x, area.x + area.width - width),
    y: position(bounds.y, area.y, area.y + area.height - height) }
}

type Snapshot = {
  bounds: Rectangle; maximized: boolean; top: boolean; minimum: number[]
  maximizable: boolean; fullscreenable: boolean; full: boolean
}

/** One instance per verified viewer. Never replace the WebContents or its partition. */
export class MiniWindow {
  private saved?: Snapshot
  private last?: Rectangle
  private ratio = 16 / 9
  private timer?: ReturnType<typeof setTimeout>
  private changing?: Promise<boolean>
  private fullscreenPending?: Promise<boolean>
  private readonly toggle: ReturnType<typeof bindViewerFullscreen>

  constructor(private readonly window: BrowserWindow, readonly supported: boolean,
      private readonly release: () => void, changed: (active: boolean) => void) {
    this.toggle = bindViewerFullscreen(window, changed)
    if (!supported) return
    window.on('move', this.schedule)
    window.on('resize', this.schedule)
    window.on('maximize', () => { if (this.saved) window.unmaximize() })
    window.once('closed', () => {
      clearTimeout(this.timer)
      this.saved = undefined
      screen.removeListener('display-removed', this.schedule)
      screen.removeListener('display-metrics-changed', this.schedule)
    })
    screen.on('display-removed', this.schedule)
    screen.on('display-metrics-changed', this.schedule)
  }

  get active() { return !!this.saved }
  get viewOnly() { return this.active || !!this.changing || !!this.fullscreenPending }

  fullscreen(active?: boolean) {
    if (this.active || this.changing) return Promise.resolve(this.window.isFullScreen())
    if (this.fullscreenPending) return this.fullscreenPending
    this.release()
    this.fullscreenPending = this.toggle(active).finally(() => { this.fullscreenPending = undefined })
    return this.fullscreenPending
  }

  set(active: boolean, current: () => boolean): Promise<boolean> {
    if (!this.supported) return Promise.resolve(false)
    if (this.changing) return this.changing
    if (this.active === active) return Promise.resolve(this.active)
    this.release()
    this.changing = this.transition(active, current).finally(() => { this.changing = undefined })
    return this.changing
  }

  private async transition(active: boolean, current: () => boolean) {
    const w = this.window
    if (this.fullscreenPending) await this.fullscreenPending
    if (!current()) throw Error('DESKTOP_CANCELLED')
    if (!active) {
      const full = this.saved!.full
      this.restore()
      if (full && current()) await this.toggle(true).catch(() => false)
      return false
    }
    const full = w.isFullScreen()
    if (full) await this.toggle(false)
    if (!current() || w.isFullScreen()) return false
    this.saved = { bounds: w.getNormalBounds(), maximized: w.isMaximized(), minimum: w.getMinimumSize(),
      top: w.isAlwaysOnTop(), maximizable: w.isMaximizable(), fullscreenable: w.isFullScreenable(), full }
    try {
      if (this.saved.maximized) w.unmaximize()
      w.setMaximizable(false)
      w.setFullScreenable(false)
      w.setMinimumSize(320, 160)
      w.setAspectRatio(this.ratio, { width: 0, height: toolbar })
      const area = screen.getDisplayMatching(this.saved.bounds).workArea
      const size = this.size(448, area)
      w.setBounds(fit({ ...size, x: area.x + area.width - size.width, y: area.y + area.height - size.height }, area, true))
      w.setAlwaysOnTop(true, 'floating')
      if (w.isAlwaysOnTop()) return true
    } catch { /* Unsupported native operation: return to the regular viewer. */ }
    this.restore()
    if (full && current()) await this.toggle(true).catch(() => false)
    return false
  }

  private restore() {
    const w = this.window, saved = this.saved!
    clearTimeout(this.timer)
    this.saved = undefined
    this.last = undefined
    w.setAlwaysOnTop(saved.top)
    w.setAspectRatio(0)
    w.setMinimumSize(saved.minimum[0], saved.minimum[1])
    w.setMaximizable(saved.maximizable)
    w.setFullScreenable(saved.fullscreenable)
    w.setBounds(fit(saved.bounds, screen.getDisplayMatching(saved.bounds).workArea, false))
    if (saved.maximized) w.maximize()
  }

  display(width: number, height: number) {
    if (!(width > 0 && height > 0 && Number.isFinite(width / height))) return
    this.ratio = clamp(width / height, 0.5, 8 / 3)
    if (this.active) {
      this.window.setAspectRatio(this.ratio, { width: 0, height: toolbar })
      this.schedule()
    }
  }

  private size(requested: number, area: Rectangle) {
    const limit = Math.min(area.width, Math.floor((area.height - toolbar) * this.ratio))
    const width = Math.max(320, Math.min(requested, limit))
    return { width, height: Math.round(width / this.ratio) + toolbar }
  }

  // Debounce until drag/resize settles; Linux may ignore Electron's native aspect constraint.
  private schedule = () => {
    if (!this.active) return
    clearTimeout(this.timer)
    this.timer = setTimeout(() => {
      if (!this.active || this.window.isDestroyed()) return
      const b = this.window.getBounds(), area = screen.getDisplayMatching(b).workArea
      const heightOnly = this.last?.width === b.width && this.last.height !== b.height
      const size = this.size(heightOnly ? Math.round((b.height - toolbar) * this.ratio) : b.width, area)
      const next = fit({ ...b, ...size }, area, true)
      this.last = next
      if (next.x !== b.x || next.y !== b.y || next.width !== b.width || next.height !== b.height)
        this.window.setBounds(next)
    }, 150)
  }
}
