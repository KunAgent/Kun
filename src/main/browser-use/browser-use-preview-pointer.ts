import type { BrowserWindow, MouseInputEvent, WebContents } from 'electron'
import type { BrowserUsePreviewPointer } from '../../shared/browser-use'
import type { BrowserSessionEntry, BrowserTab } from './browser-use-manager-support'

const CHANNEL = 'browser-use:preview-pointer'
const DRAG_THRESHOLD = 6
const currentMount = new WeakMap<BrowserWindow, { entry: BrowserSessionEntry; turnId?: string }>()
const styles = new WeakMap<WebContents, Promise<void>>()
const pointers = new WeakMap<BrowserSessionEntry, PreviewPointer>()

type Point = Pick<BrowserUsePreviewPointer, 'x' | 'y'>
type PointerScope = Omit<BrowserUsePreviewPointer, keyof Point | 'type'>

export function updateBrowserUsePreviewMount(entry: BrowserSessionEntry): void {
  const mount = entry.mount
  if (!mount) return
  const previous = currentMount.get(mount.window)
  if (mount.visible && !entry.stopping) {
    if (previous && previous.entry !== entry) resetBrowserUsePreviewPointer(previous.entry)
    currentMount.set(mount.window, { entry, turnId: entry.activeTurnId })
  } else if (previous?.entry === entry) {
    currentMount.delete(mount.window)
  }
  reconcileBrowserUsePreviewPointer(entry)
}

function eligible(entry: BrowserSessionEntry, tab: BrowserTab): boolean {
  const mount = entry.mount
  if (!mount?.visible || mount.fitWidth === undefined) return false
  const current = currentMount.get(mount.window)
  return current?.entry === entry && current.turnId === entry.activeTurnId &&
    !entry.stopping && entry.controlOwner === 'agent' &&
    (mount.expectedTurnId === undefined || mount.expectedTurnId === entry.activeTurnId) &&
    entry.activeTabId === tab.id && entry.tabs.get(tab.id) === tab &&
    !mount.window.isDestroyed() && !mount.window.webContents.isDestroyed() &&
    !tab.view.webContents.isDestroyed() && mount.window.contentView.children.includes(tab.view)
}

export function resetBrowserUsePreviewPointer(entry: BrowserSessionEntry, tab?: BrowserTab): void {
  const pointer = pointers.get(entry)
  if (pointer && (!tab || pointer.tab === tab)) pointer.close()
}

export function reconcileBrowserUsePreviewPointer(entry: BrowserSessionEntry): void {
  const pointer = pointers.get(entry)
  if (pointer && !pointer.isCurrent()) pointer.close()
}

export async function captureBrowserUsePreviewPage<T>(
  entry: BrowserSessionEntry, contents: WebContents, capture: () => Promise<T>
): Promise<T> {
  const pointer = pointers.get(entry)
  if (pointer?.tab.view.webContents === contents) return pointer.withoutDragOpacity(capture)
  const pending = styles.get(contents)
  if (pending) await pending
  return capture()
}

// Call only after the existing native input guard prevented the guest event.
export function forwardBrowserUsePreviewMouse(
  entry: BrowserSessionEntry, tab: BrowserTab, input?: MouseInputEvent
): void {
  if (!input || entry.agentInputDispatchActive || !eligible(entry, tab)) return
  if (!['mouseEnter', 'mouseLeave', 'mouseMove', 'mouseDown'].includes(input.type) &&
    input.type !== 'mouseUp') return
  let pointer = pointers.get(entry)
  if (pointer && !pointer.isCurrent()) {
    pointer.close()
    pointer = undefined
  }
  if (!pointer && (input.type === 'mouseLeave' || input.type === 'mouseUp' ||
    (input.type === 'mouseDown' && input.button !== 'left'))) return
  const window = entry.mount!.window
  const point = hostPoint(window, input)
  if (!point) {
    if (input.type === 'mouseLeave' || input.type === 'mouseUp') pointer?.close()
    return
  }
  if (!pointer) {
    pointer = new PreviewPointer(entry, tab, window, point)
    pointers.set(entry, pointer)
  }
  pointer.mouse(input, point, true)
}

export function cancelBrowserUsePreviewEscape(entry: BrowserSessionEntry, tab: BrowserTab): void {
  const pointer = pointers.get(entry)
  if (pointer?.tab === tab) pointer.escape()
}

function hostPoint(window: BrowserWindow, { globalX, globalY }: MouseInputEvent): Point | undefined {
  if (globalX === undefined || globalY === undefined) return
  const { x, y } = window.getContentBounds()
  const zoom = window.webContents.getZoomFactor()
  if (!Number.isFinite(zoom) || zoom <= 0) return
  const point = { x: (globalX - x) / zoom, y: (globalY - y) / zoom }
  return Number.isFinite(point.x) && Number.isFinite(point.y) ? point : undefined
}

class PreviewPointer {
  private readonly scope: PointerScope
  private hovered = false
  private start?: Point
  private dragging = false
  private css = ''
  private cssKey?: string
  private opacityPaused = 0

  constructor(
    private readonly entry: BrowserSessionEntry,
    readonly tab: BrowserTab,
    private readonly window: BrowserWindow,
    private point: Point
  ) {
    const { threadId, id: sessionId, activeTurnId: turnId } = entry
    this.scope = { threadId, sessionId, turnId, tabId: tab.id }
    window.on?.('blur', this.onBlur)
    window.webContents.on?.('before-input-event', this.onHostKey)
    window.webContents.on?.('before-mouse-event', this.onHostMouse)
  }

  isCurrent(): boolean {
    return eligible(this.entry, this.tab) && this.scope.turnId === this.entry.activeTurnId &&
      this.entry.mount?.window === this.window
  }

  private send(type: BrowserUsePreviewPointer['type']): void {
    if (!this.window.isDestroyed() && !this.window.webContents.isDestroyed()) {
      this.window.webContents.send(CHANNEL, { ...this.scope, type, ...this.point })
    }
  }

  private hover(hovered: boolean): void {
    if (this.hovered === hovered) return
    this.hovered = hovered
    this.send(hovered ? 'enter' : 'leave')
  }

  mouse(input: MouseInputEvent, point: Point, guest: boolean): void {
    this.point = point
    if (input.type === 'mouseLeave' || !guest) this.hover(false)
    else if (input.type !== 'mouseUp') this.hover(true)

    if (input.type === 'mouseDown' && guest && input.button === 'left') {
      this.cancel()
      this.start = point
      this.send('down')
    } else if (this.start && (input.type === 'mouseMove' || input.type === 'mouseLeave')) {
      // Electron 45 serializes WebMouseEvent without modifiers. Absence is
      // not a release; only cancel when the button state is explicitly known.
      if (input.modifiers && !input.modifiers.includes('leftbuttondown')) this.cancel()
      else if (input.type === 'mouseMove') {
        this.dragging ||= Math.hypot(point.x - this.start.x, point.y - this.start.y) >= DRAG_THRESHOLD
        this.send('move')
      }
    } else if (this.start && input.type === 'mouseUp' && input.button === 'left') {
      this.start = undefined
      this.dragging = false
      this.send('up')
    }
    if (!this.hovered && !this.start) this.close()
    else this.updateStyle()
  }

  private cancel(): boolean {
    if (!this.start) return false
    this.start = undefined
    this.dragging = false
    this.send('cancel')
    this.updateStyle()
    return true
  }

  escape(): boolean {
    if (!this.isCurrent() || !this.cancel()) return false
    if (!this.hovered) this.close()
    return true
  }

  close(): void {
    if (pointers.get(this.entry) === this) pointers.delete(this.entry)
    this.cancel()
    this.hover(false)
    this.updateStyle()
    if (!this.window.isDestroyed()) {
      this.window.removeListener?.('blur', this.onBlur)
      const host = this.window.webContents
      if (!host.isDestroyed()) {
        host.removeListener?.('before-input-event', this.onHostKey)
        host.removeListener?.('before-mouse-event', this.onHostMouse)
      }
    }
  }

  async withoutDragOpacity<T>(operation: () => Promise<T>): Promise<T> {
    // Keep the workbench-only effect out of the agent's screenshots.
    this.opacityPaused++
    try {
      await this.updateStyle()
      return await operation()
    } finally {
      this.opacityPaused--
      this.updateStyle()
    }
  }

  private updateStyle(): Promise<void> {
    const cursor = this.start ? 'grabbing' : this.hovered ? 'grab' : undefined
    const css = cursor ? `:root, :root * { cursor: ${cursor} !important; }` +
      (this.dragging && !this.opacityPaused ? ':root { opacity: 0.93 !important; }' : '') : ''
    const contents = this.tab.view.webContents
    const pending = styles.get(contents) ?? Promise.resolve()
    if (this.css === css) return pending
    this.css = css
    // Serialize across gestures so a late insert cannot leave drag styles in manual mode.
    const next = pending.then(async () => {
      if (contents.isDestroyed()) return
      if (this.cssKey) {
        const key = this.cssKey
        this.cssKey = undefined
        await contents.removeInsertedCSS?.(key).catch(() => undefined)
      }
      if (css && this.css === css && this.isCurrent()) {
        this.cssKey = await contents.insertCSS?.(css, { cssOrigin: 'user' })
      }
    }).catch(() => {
      // Navigation/teardown can retire the document while a style change is in flight.
    })
    styles.set(contents, next)
    return next
  }

  private readonly onBlur = () => this.close()

  private readonly onHostKey = (event: { preventDefault(): void }, input: Electron.Input) => {
    if (input.type === 'keyDown' && input.key === 'Escape' && this.escape()) event.preventDefault()
  }

  // Chromium can route subsequent native input to the workbench if the guest moves
  // out from under the pointer. Continue only a gesture that started in the guest.
  private readonly onHostMouse = (event: { preventDefault(): void }, input: MouseInputEvent) => {
    if (!this.isCurrent() || this.entry.agentInputDispatchActive) return
    if (!this.start) {
      // Some platforms report a host move instead of a guest mouseLeave.
      if (input.type === 'mouseMove') this.close()
      return
    }
    if (input.type === 'mouseDown' || input.type === 'mouseLeave') {
      this.close()
      return
    }
    if (input.type !== 'mouseMove' && (input.type !== 'mouseUp' || input.button !== 'left')) return
    const point = hostPoint(this.window, input)
    if (!point) {
      this.close()
      return
    }
    if (input.type === 'mouseUp' || !input.modifiers || input.modifiers.includes('leftbuttondown')) event.preventDefault()
    this.mouse(input, point, false)
  }
}
