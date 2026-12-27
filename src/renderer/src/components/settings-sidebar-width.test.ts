import { createElement } from 'react'
import { act, create } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SettingsSidebarFrame } from './SettingsSidebarFrame'
import { LEFT_PANEL_WIDTH_KEY, WORKBENCH_RESIZE_CLASS } from './workbench-layout-storage'

afterEach(() => vi.unstubAllGlobals())

function mount(stored: string | null) {
  const surface = { clientWidth: 1400 }
  const data = new Map<string, string>()
  if (stored) data.set(LEFT_PANEL_WIDTH_KEY, stored)
  const win = Object.assign(new EventTarget(), {
    localStorage: { getItem: (key: string) => data.get(key) ?? null, setItem: data.set.bind(data) }
  })
  const body = { style: { cursor: '', userSelect: '' }, classList: { add: vi.fn(), remove: vi.fn() } }
  vi.stubGlobal('window', win)
  vi.stubGlobal('document', { body })
  let measure!: () => void
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: () => void) { measure = callback }
    observe() {}
    disconnect() {}
  })
  let tree!: ReturnType<typeof create>
  act(() => {
    tree = create(createElement(SettingsSidebarFrame, { children: createElement('aside') }), {
      createNodeMock: () => ({ parentElement: surface })
    })
  })
  return {
    width: () => tree.root.findByProps({ 'data-workbench-left-sidebar': true }).props.style.width,
    resize: (width: number) => act(() => { surface.clientWidth = width; measure() }),
    unmount: () => act(() => tree.unmount()),
    start: () => tree.root.findByProps({ role: 'separator' }).props.onPointerDown({
      pointerId: 1, button: 0, clientX: 300, preventDefault: vi.fn(),
      currentTarget: Object.assign(new EventTarget(), {
        setPointerCapture: vi.fn(), hasPointerCapture: () => true, releasePointerCapture: vi.fn()
      })
    }),
    move: (clientX: number) => act(() => {
      win.dispatchEvent(Object.assign(new Event('pointermove'), { pointerId: 1, clientX }))
    }),
    body, data
  }
}

describe('settings shared workbench rail', () => {
  it.each([[null, 304], ['364', 364], ['245', 245], ['9999', 480]] as const)(
    'respects stored width %s and restores it after a temporary fit', (stored, expected) => {
      const panel = mount(stored)
      expect(panel.width()).toBe(expected)
      panel.resize(800)
      expect(panel.width()).toBeLessThan(expected)
      panel.resize(1400)
      expect(panel.width()).toBe(expected)
      expect(panel.data.get(LEFT_PANEL_WIDTH_KEY) ?? null).toBe(stored)
      panel.unmount()
    }
  )

  it('writes drag changes back to the workbench and cleans up on route change', () => {
    const panel = mount('360')
    panel.start()
    panel.move(700)
    expect(panel.width()).toBe(480)
    panel.move(260)
    expect(panel.width()).toBe(320)
    panel.unmount()
    panel.move(400)
    expect(panel.data.get(LEFT_PANEL_WIDTH_KEY)).toBe('320')
    expect(panel.body.style.cursor).toBe('')
    expect(panel.body.classList.remove).toHaveBeenCalledWith(WORKBENCH_RESIZE_CLASS)
  })
})
