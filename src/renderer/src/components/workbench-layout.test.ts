import { createElement } from 'react'
import TestRenderer, { act } from 'react-test-renderer'
import { describe, expect, it, vi } from 'vitest'
import {
  CODE_PANEL_PREFERRED,
  captureResizePointer,
  fitWorkbenchWidths,
  GRAPH_PANEL_PREFERRED,
  initialCodeRightTabsForLaunch,
  normalizeStoredCodeRightWidthsRegistry,
  PANEL_RESIZE_HANDLE_WIDTH,
  RAIL_WIDTH,
  transientRightPanelModeForWorkspaceChange,
  useWorkbenchLayout,
  WORKBENCH_RESIZE_CLASS,
  workbenchWidthConstraintsForRightPanel
} from './workbench-layout'
import { BUILTIN_RIGHT_PANEL_IDS } from '../extensions/contribution-ids'

describe('fitWorkbenchWidths', () => {
  it('lets ordinary Code tabs use the available workspace width', () => {
    const next = fitWorkbenchWidths(
      1800,
      304,
      1400,
      { leftPanelVisible: true, rightPanelVisible: true },
      workbenchWidthConstraintsForRightPanel('chat', BUILTIN_RIGHT_PANEL_IDS.browser)
    )

    expect(next.left).toBe(304)
    expect(next.right).toBe(870)
  })

  it('uses the same wide workspace constraints for the code canvas', () => {
    const next = fitWorkbenchWidths(
      1800,
      304,
      1400,
      { leftPanelVisible: true, rightPanelVisible: true },
      workbenchWidthConstraintsForRightPanel('chat', BUILTIN_RIGHT_PANEL_IDS.canvas)
    )

    expect(next.left).toBe(304)
    expect(next.right).toBeGreaterThan(760)
    expect(next.right).toBe(870)
  })

  it.each([1280, 1440, 2048])(
    'keeps at least 560px for chat at a %dpx workbench width',
    (containerWidth) => {
      const next = fitWorkbenchWidths(
        containerWidth,
        304,
        560,
        { leftPanelVisible: true, rightPanelVisible: true },
        workbenchWidthConstraintsForRightPanel('chat', BUILTIN_RIGHT_PANEL_IDS.files)
      )
      const handleWidth = PANEL_RESIZE_HANDLE_WIDTH * 2
      expect(containerWidth - handleWidth - RAIL_WIDTH - next.left - next.right).toBeGreaterThanOrEqual(560)
      expect(next.right).toBeGreaterThanOrEqual(280)
    }
  )
})

describe('code right workspace widths', () => {
  it('opens Graph with a wider preferred workspace than ordinary code tabs', () => {
    expect(GRAPH_PANEL_PREFERRED).toBeGreaterThan(CODE_PANEL_PREFERRED)
  })

  it('normalizes isolated workspace widths and ignores invalid entries', () => {
    expect(normalizeStoredCodeRightWidthsRegistry({
      version: 1,
      workspaces: { alpha: 640.4, beta: 'wide', gamma: 120 }
    })).toEqual({
      version: 1,
      workspaces: { alpha: 640, gamma: 280 }
    })
    expect(normalizeStoredCodeRightWidthsRegistry({ version: 2 })).toEqual({
      version: 1,
      workspaces: {}
    })
  })
})

describe('code right workspace startup', () => {
  it('keeps restored tabs but starts with the sidebar collapsed', () => {
    const restored = initialCodeRightTabsForLaunch({
      version: 1,
      tabs: [BUILTIN_RIGHT_PANEL_IDS.browser],
      activeId: BUILTIN_RIGHT_PANEL_IDS.browser,
      expanded: true
    }, null)

    expect(restored).toEqual({
      version: 1,
      tabs: [BUILTIN_RIGHT_PANEL_IDS.browser],
      activeId: BUILTIN_RIGHT_PANEL_IDS.browser,
      expanded: false
    })
  })

  it('does not expand a migrated legacy panel on launch', () => {
    expect(initialCodeRightTabsForLaunch(undefined, BUILTIN_RIGHT_PANEL_IDS.files)).toEqual({
      version: 1,
      tabs: [BUILTIN_RIGHT_PANEL_IDS.files],
      activeId: BUILTIN_RIGHT_PANEL_IDS.files,
      expanded: false
    })
  })
})

describe('transient right panel workspace changes', () => {
  it('keeps Requirement AI open while its first thread changes the workspace scope', () => {
    expect(
      transientRightPanelModeForWorkspaceChange(BUILTIN_RIGHT_PANEL_IDS.sddAi)
    ).toBe(BUILTIN_RIGHT_PANEL_IDS.sddAi)
  })

  it('clears other transient panel modes on a workspace scope change', () => {
    expect(
      transientRightPanelModeForWorkspaceChange(BUILTIN_RIGHT_PANEL_IDS.browser)
    ).toBeNull()
    expect(transientRightPanelModeForWorkspaceChange(null)).toBeNull()
  })
})

describe('captureResizePointer', () => {
  it('keeps a divider drag in the Host while the pointer crosses an embedded Webview', () => {
    let capturedPointer: number | null = null
    const target = {
      setPointerCapture(pointerId: number) {
        capturedPointer = pointerId
      },
      hasPointerCapture(pointerId: number) {
        return capturedPointer === pointerId
      },
      releasePointerCapture(pointerId: number) {
        if (capturedPointer === pointerId) capturedPointer = null
      }
    }

    const release = captureResizePointer(target, 17)
    expect(capturedPointer).toBe(17)

    release()
    expect(capturedPointer).toBeNull()
    expect(WORKBENCH_RESIZE_CLASS).toBe('ds-workbench-resizing')
  })
})

describe('conversation whiteboard tabs', () => {
  it.each(['/ws', '/other-ws'])('restores only the destination whiteboard when switching via %s', (otherWorkspace) => {
    vi.stubGlobal('window', newLayoutWindow())
    const harness = renderWorkbenchLayoutHarness()
    const canvas = BUILTIN_RIGHT_PANEL_IDS.canvas
    try {
      harness.rerender()
      act(() => harness.lastRenderResult()?.openRightPanelTab(canvas))
      expect(harness.lastRenderResult()?.rightPanelMode).toBe(canvas)

      harness.rerender('thread-2', otherWorkspace)
      expect(harness.lastRenderResult()?.codeRightTabs.tabs).not.toContain(canvas)
      expect(harness.lastRenderResult()?.rightPanelVisible).toBe(false)

      harness.rerender('thread-1', '/ws')
      expect(harness.lastRenderResult()?.codeRightTabs.tabs).toContain(canvas)
      expect(harness.lastRenderResult()?.rightPanelMode).toBe(canvas)
    } finally {
      harness.unmount()
      vi.unstubAllGlobals()
    }
  })

  it('keeps a background tab and a collapsed sidebar, but does not restore a closed tab', () => {
    vi.stubGlobal('window', newLayoutWindow())
    const harness = renderWorkbenchLayoutHarness()
    const { canvas, files } = BUILTIN_RIGHT_PANEL_IDS
    try {
      harness.rerender()
      act(() => {
        harness.lastRenderResult()?.openRightPanelTab(canvas)
        harness.lastRenderResult()?.openRightPanelTab(files)
        harness.lastRenderResult()?.collapseRightPanel()
      })
      harness.rerender('thread-2')
      harness.rerender('thread-1')
      expect(harness.lastRenderResult()?.codeRightTabs).toMatchObject({
        tabs: expect.arrayContaining([files, canvas]), activeId: files, expanded: false
      })
      expect(harness.lastRenderResult()?.rightPanelVisible).toBe(false)

      act(() => harness.lastRenderResult()?.closeRightPanelTab(canvas))
      harness.rerender('thread-2')
      harness.rerender('thread-1')
      expect(harness.lastRenderResult()?.codeRightTabs.tabs).toEqual([files])
    } finally {
      harness.unmount()
      vi.unstubAllGlobals()
    }
  })

  it('restores a remembered whiteboard after remount and deferred selection', () => {
    vi.stubGlobal('window', newLayoutWindow())
    const canvas = BUILTIN_RIGHT_PANEL_IDS.canvas
    let harness = renderWorkbenchLayoutHarness()
    try {
      harness.rerender()
      act(() => harness.lastRenderResult()?.openRightPanelTab(canvas))
      harness.unmount()

      harness = renderWorkbenchLayoutHarness(null)
      harness.rerender()
      expect(harness.lastRenderResult()?.codeRightTabs.tabs).not.toContain(canvas)
      harness.rerender('thread-1')
      expect(harness.lastRenderResult()?.rightPanelMode).toBe(canvas)
    } finally {
      harness.unmount()
      vi.unstubAllGlobals()
    }
  })
})

function newLayoutWindow() {
  const storage = new Map<string, string>()
  return {
    addEventListener: vi.fn(), removeEventListener: vi.fn(), innerWidth: 1600, innerHeight: 900,
    localStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => { storage.set(key, value) }
    }
  }
}

describe('temporary workbench folding', () => {
  it('restores both preferred widths and the active tool after a narrow round trip', () => {
    const viewport = newLayoutWindow()
    viewport.localStorage.setItem('kun.layout.leftSidebarWidth', '364')
    vi.stubGlobal('window', viewport)
    const harness = renderWorkbenchLayoutHarness()
    try {
      harness.rerender()
      const resize = (width: number) => act(() => {
        viewport.innerWidth = width
        viewport.addEventListener.mock.calls.find(([name]) => name === 'resize')![1]()
      })
      act(() => harness.lastRenderResult()?.openRightPanelTab(BUILTIN_RIGHT_PANEL_IDS.changes))
      const originalWidth = harness.rightSidebarWidth()
      resize(1250)
      expect(harness.lastRenderResult()?.leftSidebarWidth).toBeLessThan(364)
      expect(harness.rightSidebarWidth()).toBeLessThan(originalWidth)
      resize(800)
      expect(harness.lastRenderResult()?.codeRightTabs).toMatchObject({ expanded: false, activeId: BUILTIN_RIGHT_PANEL_IDS.changes })
      expect(harness.lastRenderResult()?.responsiveLayout.showRail).toBe(true)
      resize(390)
      act(() => harness.lastRenderResult()?.toggleLeftSidebar())
      expect(harness.lastRenderResult()?.leftSidebarCollapsed).toBe(false)
      act(() => harness.lastRenderResult()?.toggleLeftSidebar())
      expect(viewport.localStorage.getItem('kun.layout.leftSidebarCollapsed')).toBe('0')
      expect(viewport.localStorage.getItem('kun.layout.leftSidebarWidth')).toBe('364')
      resize(1600)
      expect(harness.lastRenderResult()).toMatchObject({
        leftSidebarWidth: 364, rightSidebarWidth: originalWidth, leftSidebarCollapsed: false,
        rightPanelVisible: true, rightPanelMode: BUILTIN_RIGHT_PANEL_IDS.changes
      })
      act(() => harness.lastRenderResult()?.toggleLeftSidebar())
      resize(800)
      expect(harness.lastRenderResult()?.responsiveLayout.showRail).toBe(false)
      resize(1600)
      expect(harness.lastRenderResult()?.leftSidebarCollapsed).toBe(true)
    } finally {
      harness.unmount()
      vi.unstubAllGlobals()
    }
  })
})

describe('focused whiteboard presentation', () => {
  it('ignores canvas requests from a different conversation but preserves manual opens', () => {
    const listeners = new Map<string, Set<(event: Event) => void>>()
    const windowStub = {
      addEventListener: (type: string, listener: (event: Event) => void) => {
        const set = listeners.get(type) ?? new Set()
        set.add(listener)
        listeners.set(type, set)
      },
      removeEventListener: (type: string, listener: (event: Event) => void) => { listeners.get(type)?.delete(listener) },
      dispatchEvent: (event: Event) => {
        for (const listener of listeners.get(event.type) ?? []) listener(event)
        return true
      },
      innerWidth: 1600, innerHeight: 900
    }
    vi.stubGlobal('window', windowStub)
    const harness = renderWorkbenchLayoutHarness()
    try {
      harness.rerender()
      act(() => { windowStub.dispatchEvent(new CustomEvent('kun:code-canvas-open-request', { detail: { target: 'code', threadId: 'thread-other' } })) })
      expect(harness.lastRenderResult()?.rightPanelMode).toBeNull()
      act(() => { windowStub.dispatchEvent(new CustomEvent('kun:code-canvas-open-request', { detail: { target: 'code', threadId: 'thread-1' } })) })
      expect(harness.lastRenderResult()?.rightPanelMode).toBe(BUILTIN_RIGHT_PANEL_IDS.canvas)
      act(() => { harness.lastRenderResult()?.collapseRightPanel() })
      act(() => { windowStub.dispatchEvent(new CustomEvent('kun:code-canvas-open-request', { detail: { target: 'code' } })) })
      expect(harness.lastRenderResult()?.rightPanelMode).toBe(BUILTIN_RIGHT_PANEL_IDS.canvas)
    } finally {
      harness.unmount()
      vi.unstubAllGlobals()
    }
  })

  it('activates the canvas tab without widening the persisted right rail', async () => {
    const listeners = new Map<string, Set<(event: Event) => void>>()
    const windowStub = {
      addEventListener: (type: string, listener: (event: Event) => void) => {
        const set = listeners.get(type) ?? new Set()
        set.add(listener)
        listeners.set(type, set)
      },
      removeEventListener: (type: string, listener: (event: Event) => void) => {
        listeners.get(type)?.delete(listener)
      },
      dispatchEvent: (event: Event) => {
        for (const listener of listeners.get(event.type) ?? []) listener(event)
        return true
      },
      innerWidth: 1600,
      innerHeight: 900
    }
    vi.stubGlobal('window', windowStub)
    const harness = renderWorkbenchLayoutHarness()
    try {
      harness.rerender()
      act(() => {
        windowStub.dispatchEvent(new Event('kun:code-canvas-focus-request'))
      })
      harness.rerender()
      const focused = harness.lastRenderResult()?.canvasFocusMode
      expect(focused).toBe(true)
      // The focus presentation must NOT overwrite the persisted rail width.
      expect(harness.rightSidebarWidth()).toBeLessThan(1200)
    } finally {
      harness.unmount()
    }
    vi.unstubAllGlobals()
  })
})

it('keeps expanded Code tabs out of the phone/IM route without losing them', () => {
  vi.stubGlobal('window', newLayoutWindow())
  const harness = renderWorkbenchLayoutHarness()
  try {
    harness.rerender()
    act(() => harness.lastRenderResult()?.openRightPanelTab(BUILTIN_RIGHT_PANEL_IDS.remote))
    harness.rerender('thread-1', '/ws', 'claw')
    expect(harness.lastRenderResult()?.rightPanelMode).toBeNull()
    expect(harness.lastRenderResult()?.rightPanelVisible).toBe(false)
    harness.rerender()
    expect(harness.lastRenderResult()?.rightPanelMode).toBe(BUILTIN_RIGHT_PANEL_IDS.remote)
  } finally {
    harness.unmount()
    vi.unstubAllGlobals()
  }
})

type WorkbenchLayoutHarness = ReturnType<typeof useWorkbenchLayout>

function renderWorkbenchLayoutHarness(initialThreadId: string | null = 'thread-1'): {
  lastRenderResult: () => WorkbenchLayoutHarness | null
  rightSidebarWidth: () => number
  unmount: () => void
  rerender: (threadId?: string | null, workspaceRoot?: string, route?: 'chat' | 'claw') => void
} {
  let result: WorkbenchLayoutHarness | null = null
  type ProbeProps = { activeThreadId: string | null; workspaceRoot: string; route?: 'chat' | 'claw' }
  const Probe = ({ activeThreadId, workspaceRoot, route = 'chat' }: ProbeProps): null => {
    result = useWorkbenchLayout({
      activeThreadId,
      designAssistantOpen: false,
      designImplementOpen: false,
      latestAutoOpenDevPreviewSignal: null,
      route,
      threadLoadingId: null,
      workspaceRoot,
      writeAssistantOpen: false
    })
    return null
  }
  const renderer = TestRenderer.create(createElement(Probe, { activeThreadId: initialThreadId, workspaceRoot: '/ws' }))
  return {
    lastRenderResult: () => result,
    rightSidebarWidth: () => result?.rightSidebarWidth ?? -1,
    unmount: () => act(() => {
      renderer.unmount()
    }),
    rerender: (activeThreadId = initialThreadId, workspaceRoot = '/ws', route = 'chat') => act(() => {
      renderer.update(createElement(Probe, { activeThreadId, workspaceRoot, route }))
    })
  }
}
