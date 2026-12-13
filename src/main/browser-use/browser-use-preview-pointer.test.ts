import { EventEmitter } from 'node:events'
import type { MouseInputEvent, WebContents } from 'electron'
import { describe, expect, it, vi } from 'vitest'
import type { BrowserUsePreviewPointer } from '../../shared/browser-use'
import type { BrowserSessionEntry, BrowserTab } from './browser-use-manager-support'
import {
  cancelBrowserUsePreviewEscape,
  captureBrowserUsePreviewPage,
  forwardBrowserUsePreviewMouse,
  reconcileBrowserUsePreviewPointer,
  updateBrowserUsePreviewMount
} from './browser-use-preview-pointer'

function fixture() {
  let zoom = 2
  const point = { globalX: -100, globalY: 160 }
  const activeStyles = new Set<string>()
  const guest = {
    getZoomFactor: () => 0.25,
    isDestroyed: () => false,
    insertCSS: vi.fn(async (css: string) => { activeStyles.add(css); return css }),
    removeInsertedCSS: vi.fn(async (key: string) => { activeStyles.delete(key) }),
    capturePage: vi.fn(async () => [...activeStyles])
  }
  const tab = { id: 'tab-1', view: { webContents: guest } } as unknown as BrowserTab
  const host = Object.assign(new EventEmitter(), {
    getZoomFactor: () => zoom,
    isDestroyed: () => false,
    send: vi.fn<(channel: string, payload: BrowserUsePreviewPointer) => void>()
  })
  const window = Object.assign(new EventEmitter(), {
    webContents: host,
    contentView: { children: [tab.view] },
    getContentBounds: () => ({ x: -200, y: 100, width: 1000, height: 800 }),
    isDestroyed: () => false
  })
  const entry = {
    id: 'session-1', threadId: 'thread-1', activeTurnId: 'turn-1',
    activeTabId: tab.id, tabs: new Map([[tab.id, tab]]), controlOwner: 'agent',
    mount: {
      window, visible: true, fitWidth: 1280, expectedTurnId: 'turn-1',
      bounds: { x: 20, y: 10, width: 400, height: 300 }
    }
  } as unknown as BrowserSessionEntry
  updateBrowserUsePreviewMount(entry)
  const mouse = (type: MouseInputEvent['type'], overrides: Partial<MouseInputEvent> = {}) => ({
    type, button: 'left' as const, x: 0, y: 0, ...point, ...overrides
  })
  return {
    entry, tab, host, window, guest, activeStyles,
    contents: guest as unknown as WebContents,
    setZoom: (value: number) => { zoom = value },
    mouse,
    forward: (type: MouseInputEvent['type'], overrides?: Partial<MouseInputEvent>) =>
      forwardBrowserUsePreviewMouse(entry, tab, mouse(type, overrides)),
    payloads: () => host.send.mock.calls.map(([, payload]) => payload),
    types: () => host.send.mock.calls.map(([, payload]) => payload.type)
  }
}

const leftHeld = { modifiers: ['leftbuttondown'] } as const
const dragMove = { globalX: -88, modifiers: [...leftHeld.modifiers] as MouseInputEvent['modifiers'] }

describe('native Browser Use preview pointer', () => {
  it('sends scoped hover and drag events in host CSS pixels despite preview relocation', () => {
    const f = fixture()
    f.forward('mouseMove')
    f.forward('mouseEnter')
    f.forward('mouseDown')
    f.entry.mount = { ...f.entry.mount!, bounds: { x: 90, y: 40, width: 260, height: 200 } }
    updateBrowserUsePreviewMount(f.entry)
    f.forward('mouseMove', { ...dragMove, x: 900, y: 800 })
    f.forward('mouseUp', { globalX: -88 })
    f.forward('mouseLeave')
    expect(f.types()).toEqual(['enter', 'down', 'move', 'up', 'leave'])
    expect(f.host.send).toHaveBeenCalledWith('browser-use:preview-pointer', {
      type: 'down', x: 50, y: 30, threadId: 'thread-1', sessionId: 'session-1', tabId: 'tab-1', turnId: 'turn-1'
    })
    expect(f.payloads()[2]).toMatchObject({ x: 56, y: 30 })
  })

  it('does not round fractional host CSS coordinates', () => {
    const f = fixture()
    f.setZoom(1.25)
    f.forward('mouseDown', { globalX: -101, globalY: 123 })
    expect(f.payloads()[1]).toMatchObject({ x: 79.2, y: 18.4 })
  })

  it('continues the held gesture when Chromium routes move and release to the host', () => {
    const f = fixture()
    const event = { preventDefault: vi.fn() }
    f.forward('mouseDown')
    // Match Electron 45's native event payload: no modifiers on either view.
    f.forward('mouseLeave')
    f.host.emit('before-mouse-event', event, f.mouse('mouseMove', { globalX: -88 }))
    f.host.emit('before-mouse-event', event, f.mouse('mouseUp'))
    expect(event.preventDefault).toHaveBeenCalledTimes(2)
    expect(f.types()).toEqual(['enter', 'down', 'leave', 'move', 'up'])
    expect(f.host.listenerCount('before-mouse-event')).toBe(0)
  })

  it.each(['guest Escape', 'host Escape', 'blur', 'lost button'] as const)(
    'cancels with %s and ignores the late release', (cause) => {
      const f = fixture()
      f.forward('mouseDown')
      if (cause === 'guest Escape') cancelBrowserUsePreviewEscape(f.entry, f.tab)
      if (cause === 'host Escape') {
        const event = { preventDefault: vi.fn() }
        f.host.emit('before-input-event', event, { type: 'keyDown', key: 'Escape' })
        expect(event.preventDefault).toHaveBeenCalledOnce()
      }
      if (cause === 'blur') f.window.emit('blur')
      if (cause === 'lost button') f.forward('mouseMove', { modifiers: [] })
      f.forward('mouseUp')
      expect(f.types().filter((type) => type !== 'leave')).toEqual(['enter', 'down', 'cancel'])
    }
  )

  it.each(['manual', 'panel', 'hidden', 'tab', 'turn', 'other thread', 'agent dispatch'] as const)(
    'does not start a gesture for %s', (scope) => {
      const f = fixture()
      if (scope === 'manual') f.entry.controlOwner = 'manual'
      if (scope === 'panel') delete f.entry.mount!.fitWidth
      if (scope === 'hidden') f.entry.mount!.visible = false
      if (scope === 'tab') f.entry.activeTabId = 'other-tab'
      if (scope === 'turn') f.entry.activeTurnId = 'turn-2'
      if (scope === 'other thread') {
        updateBrowserUsePreviewMount({ ...f.entry, threadId: 'thread-2', id: 'session-2' })
      }
      if (scope === 'agent dispatch') f.entry.agentInputDispatchActive = true
      f.forward('mouseDown')
      expect(f.host.send).not.toHaveBeenCalled()
      expect(f.guest.insertCSS).not.toHaveBeenCalled()
    }
  )

  it('retires a gesture with its original scope when the active tab changes', () => {
    const f = fixture()
    f.forward('mouseDown')
    f.entry.activeTabId = 'tab-2'
    reconcileBrowserUsePreviewPointer(f.entry)
    f.forward('mouseMove', dragMove)
    expect(f.types()).toEqual(['enter', 'down', 'cancel', 'leave'])
    expect(f.payloads().at(-2)).toMatchObject({ tabId: 'tab-1' })
  })

  it('ignores right clicks and events without screen coordinates', () => {
    const f = fixture()
    f.forward('mouseDown', { button: 'right' })
    f.forward('mouseDown', { globalX: undefined })
    expect(f.host.send).not.toHaveBeenCalled()
  })

  it('removes a stylesheet whose insertion finishes after manual takeover', async () => {
    const f = fixture()
    let finishInsert!: () => void
    f.guest.insertCSS.mockImplementationOnce(async (css) => {
      await new Promise<void>((resolve) => { finishInsert = resolve })
      f.activeStyles.add(css)
      return css
    })
    f.forward('mouseDown')
    await vi.waitFor(() => expect(f.guest.insertCSS).toHaveBeenCalledOnce())
    f.entry.controlOwner = 'manual'
    reconcileBrowserUsePreviewPointer(f.entry)
    finishInsert()
    await vi.waitFor(() => expect(f.guest.removeInsertedCSS).toHaveBeenCalledOnce())
    expect(f.activeStyles.size).toBe(0)
  })

  it('fades only after the drag threshold, excludes the effect from capture, and removes styles on handoff', async () => {
    const f = fixture()
    f.forward('mouseEnter')
    await vi.waitFor(() => expect([...f.activeStyles].join()).toContain('cursor: grab !important'))
    f.forward('mouseDown')
    f.forward('mouseMove', { ...dragMove, globalX: -89 })
    await vi.waitFor(() => expect([...f.activeStyles].join()).toContain('cursor: grabbing'))
    expect([...f.activeStyles].join()).not.toContain('opacity')
    f.forward('mouseMove', dragMove)
    await vi.waitFor(() => expect([...f.activeStyles].join()).toContain('opacity: 0.93'))
    const captured = await captureBrowserUsePreviewPage(f.entry, f.contents, f.guest.capturePage)
    expect(captured.join()).not.toContain('opacity')
    f.entry.controlOwner = 'manual'
    reconcileBrowserUsePreviewPointer(f.entry)
    await vi.waitFor(() => expect(f.activeStyles.size).toBe(0))
    expect(f.types().slice(-2)).toEqual(['cancel', 'leave'])
  })
})
