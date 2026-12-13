import { createElement, type ReactElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserUsePreviewPointer, BrowserUseViewState } from '@shared/browser-use'
import i18n from '../i18n'
import { AgentBrowserFloatingPreview } from './AgentBrowserFloatingPreview'
import { AgentBrowserPanel } from './AgentBrowserPanel'
import { useAgentBrowserPreviewStore } from './agent-browser-preview-state'

function state(overrides: Partial<BrowserUseViewState> = {}): BrowserUseViewState {
  return {
    contractVersion: 1,
    capabilityStatus: 'available',
    sessionId: 'session-1234567890',
    threadId: 'thread-1',
    lifecycle: 'ready',
    controlOwner: 'agent',
    visible: false,
    mounted: false,
    mode: 'public',
    tabs: [{
      id: 'tab-1',
      title: 'Example',
      origin: 'https://example.com',
      sanitizedUrl: 'https://example.com',
      active: true,
      zoomPercent: 100,
      loading: false,
      canGoBack: false,
      canGoForward: false
    }],
    activeTabId: 'tab-1',
    updatedAt: '2026-07-26T00:00:00.000Z',
    ...overrides
  }
}

function setup(initial = state()) {
  const handlers = new Set<(next: BrowserUseViewState) => void>()
  const retired: Array<(next: BrowserUseViewState) => void> = []
  const pointerHandlers = new Set<(event: BrowserUsePreviewPointer) => void>()
  const retiredPointers: Array<(event: BrowserUsePreviewPointer) => void> = []
  const listeners = new Map<string, Set<(event: Event) => void>>()
  const snapshots = new Map([[initial.threadId, initial]])
  const api = {
    getBrowserUseState: vi.fn(async (threadId: string) => snapshots.get(threadId) ?? state({ threadId })),
    onBrowserUseState: vi.fn((handler: (next: BrowserUseViewState) => void) => {
      handlers.add(handler)
      retired.push(handler)
      return () => handlers.delete(handler)
    }),
    onBrowserUsePreviewPointer: vi.fn((handler: (event: BrowserUsePreviewPointer) => void) => {
      pointerHandlers.add(handler)
      retiredPointers.push(handler)
      return () => pointerHandlers.delete(handler)
    }),
    mountBrowserUse: vi.fn(async () => state()),
    decideBrowserUseAction: vi.fn(), decideBrowserUseOrigin: vi.fn(), navigateBrowserUse: vi.fn(),
    setBrowserUseZoom: vi.fn(async () => state()),
    setBrowserUseControl: vi.fn(async () => state({ controlOwner: 'manual' })),
    stopBrowserUse: vi.fn(), clearBrowserUse: vi.fn()
  }
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('window', {
    kunGui: api,
    addEventListener: (name: string, callback: (event: Event) => void) => {
      if (!listeners.has(name)) listeners.set(name, new Set())
      listeners.get(name)!.add(callback)
    },
    removeEventListener: (name: string, callback: (event: Event) => void) => listeners.get(name)?.delete(callback)
  })
  return {
    api, retired, retiredPointers,
    windowEvent: (type: string, event: object = {}) => listeners.get(type)?.forEach((callback) => callback(event as Event)),
    pointer: (type: BrowserUsePreviewPointer['type'], x: number, y: number, scope?: Partial<BrowserUsePreviewPointer>) => {
      pointerHandlers.forEach((handler) => handler(makePointer(type, x, y, scope)))
    },
    publish: (next: BrowserUseViewState) => {
      snapshots.set(next.threadId, next)
      handlers.forEach((handler) => handler(next))
    }
  }
}

const renderers: ReactTestRenderer[] = []
async function renderPreview(activeThreadId: string | null = 'thread-1') {
  let renderer!: ReactTestRenderer
  await act(async () => { renderer = create(createElement(AgentBrowserFloatingPreview, { activeThreadId }), { createNodeMock }) })
  renderers.push(renderer)
  return renderer
}

function createNodeMock(node: ReactElement<unknown>) {
  return {
    focus: vi.fn(),
    getBoundingClientRect: () => {
      const bar = (node.props as { 'data-browser-preview-bar'?: boolean })['data-browser-preview-bar'] === true
      const width = bar ? 200 : 1000
      const height = bar ? 50 : 800
      return { x: 0, y: 0, left: 0, top: 0, right: width, bottom: height, width, height }
    }
  }
}

function makePointer(type: BrowserUsePreviewPointer['type'], x: number, y: number, scope?: Partial<BrowserUsePreviewPointer>): BrowserUsePreviewPointer {
  return { threadId: 'thread-1', sessionId: 'session-1234567890', turnId: 'turn-1', tabId: 'tab-1', type, x, y, ...scope }
}

function domPointer() {
  let captured = false
  const target = {
    setPointerCapture: vi.fn(() => { captured = true }),
    hasPointerCapture: () => captured,
    releasePointerCapture: vi.fn(() => { captured = false })
  }
  return (clientX: number, clientY: number, button = 0) => ({
    button, clientX, clientY, pointerId: 1, currentTarget: target, target, preventDefault: vi.fn(), stopPropagation: vi.fn()
  })
}

const frame = (renderer: ReactTestRenderer) => renderer.root.findByProps({ 'data-browser-preview-frame': true })
const tools = (renderer: ReactTestRenderer) => renderer.root.findByProps({ 'data-browser-preview-tools': true })
const bar = (renderer: ReactTestRenderer) => renderer.root.findByProps({ 'data-browser-preview-bar': true })
const action = (renderer: ReactTestRenderer, label: string) => renderer.root.findByProps({ 'aria-label': label })

function showTools(renderer: ReactTestRenderer) {
  expect(renderer.root.findByProps({ 'data-browser-preview-tools': true })).toBeTruthy()
}

async function collapse(renderer: ReactTestRenderer) {
  await showTools(renderer)
  return act(async () => renderer.root.findByProps({
    'aria-label': 'Collapse browser'
  }).props.onClick())
}

describe('AgentBrowserFloatingPreview', () => {
  beforeEach(async () => {
    useAgentBrowserPreviewStore.setState({ byThreadId: {} })
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
    await i18n.changeLanguage('en')
  })

  afterEach(async () => {
    await act(async () => { for (const renderer of renderers.splice(0)) renderer.unmount() })
    vi.unstubAllGlobals()
  })

  it('automatically floats an agent browser, can be collapsed, and does not clear the session', async () => {
    const clearBrowserUse = vi.fn()
    const setBrowserUseControl = vi.fn(async () => state({ controlOwner: 'manual' }))
    vi.stubGlobal('window', {
      kunGui: {
        getBrowserUseState: vi.fn(async () => state()),
        onBrowserUseState: vi.fn(() => vi.fn()),
        mountBrowserUse: vi.fn(async () => state()),
        decideBrowserUseAction: vi.fn(),
        decideBrowserUseOrigin: vi.fn(),
        navigateBrowserUse: vi.fn(),
        setBrowserUseControl,
        stopBrowserUse: vi.fn(),
        clearBrowserUse
      },
      addEventListener: vi.fn(),
      removeEventListener: vi.fn()
    })

    let renderer!: ReactTestRenderer
    await act(async () => {
      renderer = create(createElement(AgentBrowserFloatingPreview, {
        activeThreadId: 'thread-1'
      }), { createNodeMock })
    })
    renderers.push(renderer)

    const preview = renderer.root.findByProps({ 'aria-label': 'Agent Browser' })
    expect(preview).toBeTruthy()
    expect(preview.props.style).toMatchObject({ width: 320, height: 200 })
    expect(renderer.root.findByProps({ 'data-browser-preview-tools': true }).props['data-browser-preview-tools-visible']).toBe(false)
    await act(async () => preview.props.onPointerEnter())
    expect(renderer.root.findByProps({ 'data-browser-preview-tools': true }).props['data-browser-preview-tools-visible']).toBe(true)
    expect(renderer.root.findByProps({
      'data-browser-use-variant': 'pip'
    })).toBeTruthy()
    await showTools(renderer)
    const takeControl = renderer.root.findByProps({ 'aria-label': 'Take control' })
    await act(async () => takeControl.props.onClick())
    expect(setBrowserUseControl).toHaveBeenCalledWith({
      threadId: 'thread-1',
      controlOwner: 'manual'
    })
    const close = renderer.root.findByProps({
      'aria-label': 'Collapse browser'
    })
    await act(async () => close.props.onClick())
    expect(renderer.root.findByProps({ 'aria-label': 'Show Agent Browser' })).toBeTruthy()
    expect(clearBrowserUse).not.toHaveBeenCalled()
  })

  it('uses scoped native hover and moves the page only after six pixels, without snapping', async () => {
    const fixture = setup(state({ turnId: 'turn-1' }))
    const renderer = await renderPreview()
    const position = () => frame(renderer).props.style
    expect(position()).toMatchObject({ left: 668, top: 588 })
    const mismatches = [{ threadId: 'other' }, { sessionId: 'other' }, { turnId: undefined }, { turnId: 'other' }, { tabId: 'other' }]
    for (const scope of mismatches) {
      await act(async () => {
        fixture.pointer('enter', 700, 620, scope)
        fixture.pointer('down', 700, 620, scope)
        fixture.pointer('move', 600, 520, scope)
        fixture.pointer('up', 600, 520, scope)
      })
      expect(position()).toMatchObject({ left: 668, top: 588 })
      expect(tools(renderer).props['data-browser-preview-tools-visible']).toBe(false)
    }
    await act(async () => fixture.pointer('enter', 700, 620))
    expect(tools(renderer).props['data-browser-preview-tools-visible']).toBe(true)
    await act(async () => {
      fixture.pointer('down', 700, 620)
      fixture.pointer('move', 695, 620)
      fixture.pointer('up', 695, 620)
    })
    expect(position()).toMatchObject({ left: 668, top: 588 })
    expect(useAgentBrowserPreviewStore.getState().byThreadId['thread-1'].geometry).toBeUndefined()
    await act(async () => {
      fixture.pointer('down', 700, 620)
      fixture.pointer('move', 694, 620)
    })
    expect(position()).toMatchObject({ left: 662, top: 588 })
    expect(frame(renderer).props['data-browser-preview-page-dragging']).toBe(true)
    expect(tools(renderer).props['data-browser-preview-tools-visible']).toBe(false)
    await act(async () => fixture.pointer('move', -300, -300))
    expect(position()).toMatchObject({ left: 12, top: 12 })
    await act(async () => fixture.pointer('up', 487, 442))
    expect(position()).toMatchObject({ left: 455, top: 410 })
    expect(frame(renderer).props['data-browser-preview-page-dragging']).toBe(false)
    expect(useAgentBrowserPreviewStore.getState().byThreadId['thread-1'].geometry?.position).toEqual({ x: 455, y: 410 })
    vi.useFakeTimers()
    try {
      await act(async () => {
        fixture.pointer('leave', 487, 442)
        vi.advanceTimersByTime(250)
      })
      expect(tools(renderer).props['data-browser-preview-tools-visible']).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  it.each(['cancel', 'blur', 'Escape', 'tab switch'] as const)('rolls a native draft back on %s', async (reason) => {
    const initial = state({ turnId: 'turn-1' })
    const fixture = setup(initial)
    const renderer = await renderPreview()
    const oldHandler = fixture.retiredPointers.at(-1)!
    await act(async () => {
      fixture.pointer('down', 700, 620)
      fixture.pointer('move', 600, 520)
    })
    expect(frame(renderer).props.style).toMatchObject({ left: 568, top: 488 })
    await act(async () => {
      if (reason === 'cancel') fixture.pointer('cancel', 600, 520)
      if (reason === 'blur') fixture.windowEvent('blur')
      if (reason === 'Escape') fixture.windowEvent('keydown', { key: 'Escape', preventDefault: vi.fn(), stopPropagation: vi.fn() })
      if (reason === 'tab switch') fixture.publish({ ...initial, activeTabId: 'tab-2', tabs: [{ ...initial.tabs[0], id: 'tab-2' }] })
    })
    await act(async () => {
      oldHandler(makePointer('up', 500, 400, { tabId: reason === 'tab switch' ? 'tab-2' : 'tab-1' }))
      if (reason === 'tab switch') {
        oldHandler(makePointer('down', 700, 620, { tabId: 'tab-2' }))
        fixture.pointer('move', 600, 520, { tabId: 'tab-2' })
        fixture.pointer('up', 600, 520, { tabId: 'tab-2' })
      }
    })
    expect(frame(renderer).props.style).toMatchObject({ left: 668, top: 588 })
    expect(useAgentBrowserPreviewStore.getState().byThreadId['thread-1'].geometry).toBeUndefined()
  })

  it('keeps the grip visible without native hover in manual control and ignores page drags', async () => {
    const fixture = setup(state({ turnId: 'turn-1' }))
    const renderer = await renderPreview()
    await act(async () => fixture.publish(state({ turnId: 'turn-1', controlOwner: 'manual', lifecycle: 'manual-control' })))
    expect(tools(renderer).props['data-browser-preview-tools-visible']).toBe(true)
    await act(async () => {
      fixture.pointer('down', 700, 620)
      fixture.pointer('move', 500, 420)
      fixture.pointer('up', 500, 420)
    })
    expect(frame(renderer).props.style).toMatchObject({ left: 668, top: 588 })
    expect(tools(renderer).props['data-browser-preview-tools-visible']).toBe(true)
    expect(action(renderer, 'Return to agent').props.disabled).toBe(false)
    const grip = action(renderer, 'Move browser preview')
    const pointer = domPointer()
    await act(async () => {
      grip.props.onPointerDown(pointer(700, 580))
      grip.props.onPointerMove(pointer(600, 510))
      grip.props.onPointerUp(pointer(600, 510))
    })
    expect(frame(renderer).props.style).toMatchObject({ left: 568, top: 518 })
    await act(async () => grip.props.onKeyDown({ key: 'ArrowLeft', preventDefault: vi.fn() }))
    expect(frame(renderer).props.style).toMatchObject({ left: 552, top: 518 })
  })

  it('disables native dragging during expansion, approval and a local overlay', async () => {
    const fixture = setup(state({ turnId: 'turn-1' }))
    const renderer = await renderPreview()
    const gesture = () => act(async () => {
      fixture.pointer('down', 700, 620)
      fixture.pointer('move', 500, 420)
      fixture.pointer('up', 500, 420)
    })
    await act(async () => action(renderer, 'Expand browser').props.onClick())
    const before = frame(renderer).props.style
    await gesture()
    expect(frame(renderer).props.style).toEqual(before)
    const grip = action(renderer, 'Move browser preview')
    const pointer = domPointer()
    await act(async () => {
      grip.props.onPointerDown(pointer(500, 100))
      grip.props.onPointerMove(pointer(520, 120))
      grip.props.onPointerUp(pointer(520, 120))
    })
    expect(frame(renderer).props.style).toMatchObject({ left: before.left + 20, top: before.top + 20 })
    await act(async () => action(renderer, 'Restore browser size').props.onClick())
    expect(frame(renderer).props.style).toMatchObject({ left: 668, top: 588 })
    await act(async () => action(renderer, 'More browser actions').props.onClick())
    await act(async () => action(renderer, 'Clear session').props.onClick())
    expect(renderer.root.findByProps({ role: 'alertdialog' })).toBeTruthy()
    await gesture()
    expect(useAgentBrowserPreviewStore.getState().byThreadId['thread-1'].geometry).toBeUndefined()
    await act(async () => fixture.publish(state({ turnId: 'turn-1', lifecycle: 'mount-required' })))
    await gesture()
    expect(useAgentBrowserPreviewStore.getState().byThreadId['thread-1'].geometry).toBeUndefined()
  })

  it('collapses in place, drags the bar without a click, keeps Stop and restores at the new anchor', async () => {
    const fixture = setup(state({ turnId: 'turn-1' }))
    fixture.api.stopBrowserUse.mockResolvedValue(state({ turnId: 'turn-1', lifecycle: 'stopped' }))
    const renderer = await renderPreview()
    await collapse(renderer)
    expect(bar(renderer).props.style).toEqual({ left: 668, top: 588 })
    const show = action(renderer, 'Show Agent Browser')
    const pointer = domPointer()
    await act(async () => {
      show.props.onPointerDown(pointer(700, 610))
      show.props.onPointerMove(pointer(500, 400))
    })
    expect(bar(renderer).props.style).toEqual({ left: 468, top: 378 })
    await act(async () => {
      show.props.onPointerCancel(pointer(500, 400))
      show.props.onClick({ detail: 1 })
    })
    expect(bar(renderer).props.style).toEqual({ left: 668, top: 588 })
    await act(async () => {
      show.props.onPointerDown(pointer(700, 610))
      show.props.onPointerMove(pointer(500, 400))
      show.props.onPointerUp(pointer(500, 400))
      show.props.onClick({ detail: 1 })
    })
    expect(bar(renderer).props.style).toEqual({ left: 468, top: 378 })
    const stop = bar(renderer).findByProps({ 'aria-label': 'Stop' })
    expect(stop.props.onPointerDown).toBeUndefined()
    await act(async () => stop.props.onClick())
    expect(fixture.api.stopBrowserUse).toHaveBeenCalledWith('thread-1', 'turn-1')
    await act(async () => {
      show.props.onPointerDown(pointer(500, 400))
      show.props.onPointerUp(pointer(504, 400))
      show.props.onClick({ detail: 1 })
    })
    expect(frame(renderer).props.style).toMatchObject({ left: 468, top: 378 })
    expect(renderer.root.findAllByProps({ 'data-browser-preview-bar': true })).toHaveLength(0)
  })

  it('keeps the small bar within the canvas and re-clamps the restored preview to its own size', async () => {
    setup()
    const renderer = await renderPreview()
    await collapse(renderer)
    const pointer = domPointer()
    const show = action(renderer, 'Show Agent Browser')
    await act(async () => {
      show.props.onPointerDown(pointer(700, 610))
      show.props.onPointerMove(pointer(1200, 1100))
      show.props.onPointerUp(pointer(1200, 1100))
    })
    expect(bar(renderer).props.style).toEqual({ left: 788, top: 738 })
    await act(async () => show.props.onClick({ detail: 0 }))
    expect(frame(renderer).props.style).toMatchObject({ left: 668, top: 588 })
    await collapse(renderer)
    expect(bar(renderer).props.style).toEqual({ left: 668, top: 588 })
  })

  it('opens automatically when Main requests a visible approval surface', async () => {
    let publish: ((next: BrowserUseViewState) => void) | undefined
    vi.stubGlobal('window', {
      kunGui: {
        getBrowserUseState: vi.fn(async () => state()),
        onBrowserUseState: vi.fn((handler: (next: BrowserUseViewState) => void) => {
          publish = handler
          return vi.fn()
        }),
        mountBrowserUse: vi.fn(async () => state()),
        decideBrowserUseAction: vi.fn(),
        decideBrowserUseOrigin: vi.fn(),
        navigateBrowserUse: vi.fn(),
        setBrowserUseControl: vi.fn(),
        stopBrowserUse: vi.fn(),
        clearBrowserUse: vi.fn()
      },
      addEventListener: vi.fn(),
      removeEventListener: vi.fn()
    })

    let renderer!: ReactTestRenderer
    await act(async () => {
      renderer = create(createElement(AgentBrowserFloatingPreview, {
        activeThreadId: 'thread-1'
      }), { createNodeMock })
    })
    renderers.push(renderer)
    act(() => publish?.(state({ lifecycle: 'mount-required' })))

    expect(renderer.root.findByProps({ 'aria-label': 'Agent Browser' })).toBeTruthy()
    expect(renderer.root.findAllByProps({ 'aria-label': 'Show Agent Browser' })).toHaveLength(0)
    await showTools(renderer)
    await act(async () => renderer.root.findByProps({ 'aria-label': 'More browser actions' }).props.onClick())
    expect(renderer.root.findByProps({ 'aria-label': 'Stop' })).toBeTruthy()
    expect(renderer.root.findByProps({ 'aria-label': 'Clear session' })).toBeTruthy()
  })

  it('reveals the first page and each new agent turn once, while respecting a collapsed preview', async () => {
    const fixture = setup(state({ turnId: 'turn-1', tabs: [], activeTabId: undefined }))
    const renderer = await renderPreview()
    expect(renderer.root.findByProps({ 'aria-label': 'Show Agent Browser' })).toBeTruthy()
    await act(async () => fixture.publish(state({ turnId: 'turn-1', lifecycle: 'loading' })))
    expect(renderer.root.findByProps({ 'aria-label': 'Agent Browser' })).toBeTruthy()
    await collapse(renderer)
    await act(async () => fixture.publish(state({ turnId: 'turn-1', visible: false })))
    expect(renderer.root.findByProps({ 'aria-label': 'Show Agent Browser' })).toBeTruthy()
    await act(async () => fixture.publish(state({ turnId: 'turn-2' })))
    expect(renderer.root.findByProps({ 'aria-label': 'Agent Browser' })).toBeTruthy()
    await collapse(renderer)
    await act(async () => fixture.publish(state({ turnId: 'turn-2', lifecycle: 'mount-required' })))
    expect(renderer.root.findByProps({ 'aria-label': 'Agent Browser' })).toBeTruthy()
  })

  it.each([
    { controlOwner: 'manual', lifecycle: 'manual-control' },
    { controlOwner: 'agent', lifecycle: 'stopped' },
    { controlOwner: 'agent', lifecycle: 'error' }
  ] as const)('keeps an existing $lifecycle browser collapsed on entry', async (overrides) => {
    setup(state(overrides))
    const renderer = await renderPreview()
    expect(renderer.root.findByProps({ 'aria-label': 'Show Agent Browser' })).toBeTruthy()
    expect(renderer.root.findByType(AgentBrowserPanel).props.displayVisible).toBe(false)
  })

  it('keeps collapse choices through conversation switches and remounts, ignoring retired callbacks', async () => {
    const fixture = setup()
    const renderer = await renderPreview()
    await collapse(renderer)
    const oldCallbacks = [...fixture.retired]
    await act(async () => renderer.update(createElement(AgentBrowserFloatingPreview, { activeThreadId: 'thread-2' })))
    await act(async () => { for (const callback of oldCallbacks) callback(state()) })
    expect(renderer.root.findByType(AgentBrowserPanel).props.threadId).toBe('thread-2')
    await act(async () => fixture.publish(state()))
    expect(renderer.root.findByType(AgentBrowserPanel).props.threadId).toBe('thread-2')
    await act(async () => renderer.update(createElement(AgentBrowserFloatingPreview, { activeThreadId: null })))
    expect(renderer.toJSON()).toBeNull()
    await act(async () => renderer.update(createElement(AgentBrowserFloatingPreview, { activeThreadId: 'thread-1' })))
    expect(renderer.root.findByProps({ 'aria-label': 'Show Agent Browser' })).toBeTruthy()
    await act(async () => renderer.unmount())
    const reopened = await renderPreview()
    expect(reopened.root.findByProps({ 'aria-label': 'Show Agent Browser' })).toBeTruthy()
  })

  it('ignores a late control reply after switching conversations', async () => {
    const fixture = setup()
    let resolve!: (next: BrowserUseViewState) => void
    fixture.api.setBrowserUseControl.mockReturnValueOnce(new Promise((accept) => { resolve = accept }))
    const renderer = await renderPreview()
    await showTools(renderer)
    const takeControl = renderer.root.findByProps({ 'aria-label': 'Take control' }).props.onClick
    await act(async () => takeControl())
    await act(async () => renderer.update(createElement(AgentBrowserFloatingPreview, { activeThreadId: 'thread-2' })))
    await act(async () => resolve(state({ controlOwner: 'manual' })))
    expect(renderer.root.findByType(AgentBrowserPanel).props.threadId).toBe('thread-2')
    fixture.api.setBrowserUseControl.mockClear()
    await act(async () => takeControl())
    expect(fixture.api.setBrowserUseControl).not.toHaveBeenCalled()
  })

  it('hides a collapsed manual page without disposing its supervision lease', async () => {
    const fixture = setup()
    const renderer = await renderPreview()
    await act(async () => fixture.publish(state({ controlOwner: 'manual', lifecycle: 'manual-control' })))
    fixture.api.mountBrowserUse.mockClear()
    await collapse(renderer)
    expect(renderer.root.findByType(AgentBrowserPanel).props.displayVisible).toBe(false)
    expect(JSON.stringify(renderer.toJSON())).toContain("You're in control")
    expect(fixture.api.setBrowserUseControl).not.toHaveBeenCalled()
    expect(fixture.api.mountBrowserUse).toHaveBeenLastCalledWith(expect.objectContaining({ visible: false, supervisionActive: true }))
    expect(fixture.api.mountBrowserUse.mock.calls).not.toContainEqual([expect.objectContaining({ supervisionActive: false })])
  })

  it('keeps pending approval visible and prevents collapse', async () => {
    const fixture = setup()
    const renderer = await renderPreview()
    await act(async () => fixture.publish(state({
      capabilityStatus: 'interaction-required', lifecycle: 'waiting-origin-consent',
      pendingOriginConsent: {
        id: 'consent-1234567890', sessionId: 'session-1234567890', threadId: 'thread-1',
        origin: 'https://example.com', sanitizedUrl: 'https://example.com', mode: 'public',
        createdAt: '2026-07-26T00:00:00.000Z'
      }
    })))
    expect(renderer.root.findByProps({ 'aria-label': 'Collapse browser' }).props.disabled).toBe(true)
    await collapse(renderer)
    expect(renderer.root.findAllByProps({ 'aria-label': 'Show Agent Browser' })).toHaveLength(0)
    expect(JSON.stringify(renderer.toJSON())).toContain('Browser needs your approval')
    expect(fixture.api.mountBrowserUse).toHaveBeenLastCalledWith(expect.objectContaining({ visible: false, supervisionActive: true }))
  })

  it('confirms clearing, lets cancel preserve data, and scopes page zoom to the current turn', async () => {
    const fixture = setup(state({ turnId: 'turn-1' }))
    fixture.api.setBrowserUseZoom.mockResolvedValue(state({ turnId: 'turn-1' }))
    const renderer = await renderPreview()
    await act(async () => renderer.root.findByProps({ 'aria-label': 'More browser actions' }).props.onClick())
    await act(async () => renderer.root.findByProps({ 'aria-label': 'Page zoom' }).props.onChange({ target: { value: '125' } }))
    expect(fixture.api.setBrowserUseZoom).toHaveBeenCalledWith({ threadId: 'thread-1', expectedTurnId: 'turn-1', zoomPercent: 125 })
    await act(async () => renderer.root.findByProps({ 'aria-label': 'Clear session' }).props.onClick())
    expect(renderer.root.findByProps({ role: 'alertdialog' })).toBeTruthy()
    expect(renderer.root.findByType(AgentBrowserPanel).props.displayVisible).toBe(false)
    expect(fixture.api.clearBrowserUse).not.toHaveBeenCalled()
    await act(async () => renderer.root.findAllByType('button').find((node) => node.children.includes('Keep session'))!.props.onClick())
    expect(fixture.api.clearBrowserUse).not.toHaveBeenCalled()
    expect(renderer.root.findByType(AgentBrowserPanel).props.displayVisible).toBe(true)
  })

  it('keeps a live browser event when the initial snapshot arrives late', async () => {
    const fixture = setup()
    let resolve!: (next: BrowserUseViewState) => void
    fixture.api.getBrowserUseState.mockReturnValueOnce(new Promise((accept) => { resolve = accept }))
    const renderer = await renderPreview()
    await act(async () => fixture.publish(state()))
    await act(async () => resolve(state({ sessionId: undefined, lifecycle: 'closed', tabs: [] })))
    expect(renderer.root.findByProps({ 'aria-label': 'Agent Browser' })).toBeTruthy()
    await act(async () => fixture.publish(state({ sessionId: undefined, lifecycle: 'closed', tabs: [] })))
    expect(renderer.toJSON()).toBeNull()
    await act(async () => fixture.publish(state({ sessionId: 'new-session-12345678' })))
    expect(renderer.root.findByProps({ 'aria-label': 'Agent Browser' })).toBeTruthy()
  })
})
