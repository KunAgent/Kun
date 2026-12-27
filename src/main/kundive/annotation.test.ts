import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { isProtectedWindowContents } from '../protected-window-contents'
import { createAnnotationOverlay, type Annotation } from './annotation'

const fake = vi.hoisted(() => ({
  nearest: vi.fn(), load: vi.fn<(url: string) => Promise<void>>(),
  isolated: { setPermissionCheckHandler: vi.fn(), setPermissionRequestHandler: vi.fn(),
    webRequest: { onBeforeRequest: vi.fn() } }
}))
vi.mock('electron', () => ({
  get BrowserWindow() { return OverlayWindow },
  screen: { getCursorScreenPoint: () => ({ x: -900, y: 16 }), getDisplayNearestPoint: fake.nearest },
  session: { fromPartition: () => fake.isolated }
}))

class OverlayWindow extends EventEmitter {
  static all: OverlayWindow[] = []
  constructor(readonly options: object) { super(); OverlayWindow.all.push(this) }
  webContents = Object.assign(new EventEmitter(), { setWindowOpenHandler: vi.fn() })
  loadURL = fake.load
  showInactive = vi.fn()
  setIgnoreMouseEvents = vi.fn()
  setAlwaysOnTop = vi.fn()
  setVisibleOnAllWorkspaces = vi.fn()
  destroy = vi.fn(() => { this.emit('closed') })
  isDestroyed = () => this.destroy.mock.calls.length > 0
}

const bounds = { x: -1920, y: -120, width: 1920, height: 1080 }
beforeEach(() => {
  vi.resetAllMocks()
  OverlayWindow.all = []
  fake.nearest.mockReturnValue({ bounds, workArea: { ...bounds, height: 990 } })
  fake.load.mockResolvedValue(undefined)
})
afterEach(() => { vi.useRealTimers() })

describe('Kundive annotation overlay', () => {
  it('covers the pointer display including system bars without taking focus or clicks', async () => {
    await createAnnotationOverlay().show({ shape: 'circle' })
    const [window] = OverlayWindow.all
    expect(fake.nearest).toHaveBeenCalledWith({ x: -900, y: 16 })
    expect(window.options).toMatchObject({ ...bounds, show: false, frame: false, transparent: true,
      focusable: false, skipTaskbar: true, alwaysOnTop: true })
    expect(window.setAlwaysOnTop).toHaveBeenCalledWith(true, 'screen-saver')
    if (process.platform === 'darwin') expect(window.setVisibleOnAllWorkspaces).toHaveBeenCalledWith(true,
      { visibleOnFullScreen: true, skipTransformProcessType: true })
    expect(window.setIgnoreMouseEvents).toHaveBeenCalledWith(true)
    expect(window.showInactive).toHaveBeenCalledOnce()
  })

  it('denies network, permissions, navigation and popup requests without a preload', async () => {
    await createAnnotationOverlay().show({ shape: 'arrow' })
    const [window] = OverlayWindow.all
    expect(window.options).toMatchObject({ webPreferences: { session: fake.isolated, sandbox: true,
      contextIsolation: true, nodeIntegration: false, javascript: false, webSecurity: true } })
    expect(window.options).not.toHaveProperty('webPreferences.preload')
    expect(isProtectedWindowContents(window.webContents)).toBe(true)
    const preventDefault = vi.fn()
    window.webContents.emit('will-navigate', { preventDefault })
    expect(preventDefault).toHaveBeenCalledOnce()
    expect(window.webContents.setWindowOpenHandler.mock.calls[0][0]()).toEqual({ action: 'deny' })
    const reply = vi.fn()
    fake.isolated.webRequest.onBeforeRequest.mock.calls[0][0]({ url: 'https://example.org' }, reply)
    expect(reply).toHaveBeenCalledWith({ cancel: true })
    expect(fake.isolated.setPermissionCheckHandler.mock.calls[0][0]()).toBe(false)
    fake.isolated.setPermissionRequestHandler.mock.calls[0][0](null, 'media', reply)
    expect(reply).toHaveBeenCalledWith(false)
  })

  it.each([
    [{ shape: 'circle' }, '<circle', '50', '50', '#ff354f'],
    [{ shape: 'rectangle', position: 'right', color: 'blue' }, '<rect', '78', '50', '#2196ff'],
    [{ shape: 'arrow', position: 'top', color: 'yellow' }, '<path', '50', '22', '#ffdf24'],
    [{ shape: 'circle', position: 'bottom', color: 'green' }, '<circle', '50', '78', '#21ea85']
  ] as const)('renders %j with an animated highlight on a translucent mask', async (input, tag, x, y, color) => {
    await createAnnotationOverlay().show(input)
    const html = decodeURIComponent(fake.load.mock.calls[0][0])
    for (const token of ['data:text/html', "default-src 'none'", tag, `left:${x}%`, `top:${y}%`,
      `stroke:${color}`, 'background:rgba(', 'animation:pulse', '@keyframes pulse']) expect(html).toContain(token)
  })

  it('reveals whole graphemes without interpreting markup or injecting real keys', async () => {
    await createAnnotationOverlay().show({ shape: 'text', text: '👩‍💻é<&>' })
    const html = decodeURIComponent(fake.load.mock.calls[0][0])
    expect(html.match(/<span /g)).toHaveLength(5)
    expect(html).toContain('👩‍💻</span>')
    expect(html).toContain('&lt;</span>')
    expect(html).toContain('&amp;</span>')
    expect(html).toContain('prefers-reduced-motion:reduce')
    expect(OverlayWindow.all[0].setIgnoreMouseEvents).toHaveBeenCalledWith(true)
    await expect(createAnnotationOverlay().show({ shape: 'text', text: 'a'.repeat(161) })).rejects.toThrow()
  })

  it('rejects malformed input before creating a window', async () => {
    const overlay = createAnnotationOverlay()
    for (const input of [null, {}, { shape: 'constructor' }, { shape: 'arrow', color: '</style>' }]) {
      await expect(overlay.show(input as Annotation)).rejects.toThrow()
    }
    expect(OverlayWindow.all).toHaveLength(0)
  })

  it('recalculates display bounds on replacement and clears idempotently', async () => {
    const overlay = createAnnotationOverlay()
    await overlay.show({ shape: 'circle' })
    fake.nearest.mockReturnValue({ bounds: { ...bounds, x: 0 } })
    await overlay.show({ shape: 'arrow', position: 'left' })
    const [first, second] = OverlayWindow.all
    expect(first.destroy).toHaveBeenCalledOnce()
    expect(second.options).toMatchObject({ x: 0 })
    await overlay.show({ shape: 'clear' })
    expect(second.destroy).toHaveBeenCalledOnce()
    overlay.clear()
    expect(second.destroy).toHaveBeenCalledOnce()
    expect(OverlayWindow.all).toHaveLength(2)
  })

  it('does not revive stale navigations or close their replacement', async () => {
    const overlay = createAnnotationOverlay()
    let finish!: () => void
    fake.load.mockReturnValueOnce(new Promise<void>(resolve => { finish = resolve }))
    const pending = overlay.show({ shape: 'rectangle' })
    await overlay.show({ shape: 'circle' })
    finish()
    await pending
    const [first, second] = OverlayWindow.all
    expect(first.showInactive).not.toHaveBeenCalled()
    first.webContents.emit('render-process-gone')
    expect(second.destroy).not.toHaveBeenCalled()
    second.webContents.emit('render-process-gone')
    expect(second.destroy).toHaveBeenCalledOnce()
  })

  it('settles a stalled load immediately on clear', async () => {
    vi.useFakeTimers()
    fake.load.mockReturnValue(new Promise(() => {}))
    const overlay = createAnnotationOverlay()
    const pending = overlay.show({ shape: 'arrow' })
    overlay.clear()
    await pending
    expect(OverlayWindow.all[0].showInactive).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('destroys the hidden window and propagates load errors', async () => {
    fake.load.mockRejectedValue(new Error('navigation failed'))
    await expect(createAnnotationOverlay().show({ shape: 'arrow' })).rejects.toThrow('navigation failed')
    expect(OverlayWindow.all[0].destroy).toHaveBeenCalledOnce()
  })

  it('bounds loading time and destroys an unresponsive window', async () => {
    vi.useFakeTimers()
    fake.load.mockReturnValue(new Promise(() => {}))
    const failed = expect(createAnnotationOverlay().show({ shape: 'arrow' })).rejects.toThrow('timed out')
    await vi.advanceTimersByTimeAsync(5000)
    await failed
    expect(OverlayWindow.all[0].destroy).toHaveBeenCalledOnce()
  })
})
