import type { Dispatch, PointerEvent as ReactPointerEvent, SetStateAction } from 'react'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { WorkspaceFileTarget } from '@shared/workspace-file'
import type { AppRoute } from '../store/chat-store-types'
import type { DevPreviewAutoOpenSignal } from '../lib/dev-preview-detection'
import { useLeftSidebarResize } from './use-left-sidebar-resize'
import { useGraphStore } from '../graph/graph-store'
import { removeBrowserStorageItem } from '../lib/browser-storage'
import {
  readThreadRightPanelExpansionRegistry,
  rememberThreadRightPanelExpansion,
  saveThreadRightPanelExpansionRegistry
} from '../lib/thread-right-panel-expansion'
import { WORKSPACE_FILE_PREVIEW_EVENT, type WorkspaceFilePreviewDetail } from '../lib/workspace-file-preview'
import { TERMINAL_OPEN_AT_EVENT, hasPendingTerminalRequest } from './terminal/terminal-open'
import { useWhatsNewStore } from './whats-new/whats-new-store'
import { DEV_PREVIEW_OPEN_URL_EVENT } from '../lib/dev-preview-request'
import { isRemoteWeb } from '../lib/remote-mobile'
import { resolveWorkbenchLayout } from './workbench/responsive-layout'
import { useWorkbenchViewport } from './workbench/use-workbench-viewport'
import {
  CODE_CANVAS_OPEN_REQUEST_EVENT,
  CODE_CANVAS_FOCUS_REQUEST_EVENT,
  canvasOpenRequestDetail
} from '../lib/code-canvas-panel-event'
import {
  BUILTIN_RIGHT_PANEL_IDS,
  type RightPanelMode
} from '../extensions/contribution-ids'
import {
  activateCodeRightTab,
  closeCodeRightTab,
  collapseCodeRightTabs,
  emptyCodeRightTabsState,
  expandCodeRightTabs,
  openCodeRightTab,
  type CodeRightTabsState
} from './workbench/code-right-tabs-state'
import {
  advancePreviewAutoOpenTracker,
  createPreviewAutoOpenTracker,
  restoreThreadRightPanelState,
  transitionCodeRightTabsForThread
} from './workbench/thread-right-panel-state'

export {
  CODE_PANEL_PREFERRED,
  CODE_RIGHT_TABS_KEY,
  CODE_RIGHT_WIDTHS_KEY,
  GRAPH_PANEL_PREFERRED,
  PLAN_BOARD_PREFERRED,
  PANEL_RESIZE_HANDLE_WIDTH,
  RAIL_WIDTH,
  WORKBENCH_RESIZE_CLASS,
  captureResizePointer,
  codeRightTabsWorkspaceScope,
  fitWorkbenchWidths,
  initialCodeRightTabsForLaunch,
  normalizeStoredCodeRightWidthsRegistry,
  transientRightPanelModeForWorkspaceChange,
  workbenchWidthConstraintsForRightPanel,
  type StoredCodeRightWidthsRegistry,
  type WorkbenchWidthConstraints
} from './workbench-layout-storage'
import {
  WRITE_RIGHT_PANEL_DEFAULT_WIDTH,
  WRITE_RIGHT_PANEL_WIDTH_KEY
} from '../write/write-right-panel-state'
import {
  CODE_PANEL_PREFERRED,
  GRAPH_PANEL_PREFERRED,
  LEFT_PANEL_COLLAPSED_KEY,
  LEFT_PANEL_DEFAULT,
  LEFT_PANEL_WIDTH_KEY,
  RIGHT_PANEL_DEFAULT,
  RIGHT_PANEL_WIDTH_KEY,
  TERMINAL_HEIGHT_DEFAULT,
  TERMINAL_HEIGHT_KEY,
  TERMINAL_HEIGHT_MAX,
  TERMINAL_HEIGHT_MIN,
  TERMINAL_OPEN_KEY,
  WORKBENCH_RESIZE_CLASS,
  captureResizePointer,
  codeRightTabsWorkspaceScope,
  initialCodeRightTabsForLaunch,
  persistBoolean,
  persistCodeRightTabsRegistry,
  persistCodeRightWidthsRegistry,
  persistRightPanelMode,
  persistWidth,
  readStoredBoolean,
  readStoredCodeRightTabsRegistry,
  readStoredCodeRightWidthsRegistry,
  readStoredRightPanelMode,
  readStoredWidth,
  transientRightPanelModeForWorkspaceChange
} from './workbench-layout-storage'

export function useWorkbenchLayout({
  activeThreadId,
  designAssistantOpen,
  designImplementOpen,
  latestAutoOpenDevPreviewSignal,
  route,
  threadLoadingId,
  workspaceRoot,
  writeAssistantOpen
}: {
  activeThreadId: string | null
  designAssistantOpen: boolean
  designImplementOpen: boolean
  latestAutoOpenDevPreviewSignal: DevPreviewAutoOpenSignal | null
  route: AppRoute
  threadLoadingId: string | null
  workspaceRoot: string
  writeAssistantOpen: boolean
}) {
  const initialScopeRef = useRef(codeRightTabsWorkspaceScope(workspaceRoot))
  const tabsRegistryRef = useRef(readStoredCodeRightTabsRegistry())
  const widthsRegistryRef = useRef(readStoredCodeRightWidthsRegistry())
  const threadExpansionRegistryRef = useRef(readThreadRightPanelExpansionRegistry())
  const legacyModeRef = useRef(readStoredRightPanelMode())
  const [codeRightTabs, setCodeRightTabs] = useState<CodeRightTabsState>(() => {
    const stored = tabsRegistryRef.current.workspaces[initialScopeRef.current]
    return restoreThreadRightPanelState(
      initialCodeRightTabsForLaunch(stored, legacyModeRef.current),
      activeThreadId,
      threadExpansionRegistryRef.current
    )
  })
  const codeRightTabsRef = useRef(codeRightTabs)
  codeRightTabsRef.current = codeRightTabs
  const codeRightTabsOwnerThreadIdRef = useRef(activeThreadId)
  const [transientRightPanelMode, setTransientRightPanelMode] = useState<RightPanelMode>(null)
  // Transient presentation state: the focused whiteboard expands the SAME
  // canvas panel over the stage instead of widening the right rail. Never
  // persisted; a restart returns to the ordinary workbench layout.
  const [canvasFocusMode, setCanvasFocusMode] = useState(false)
  const [filePreviewTarget, setFilePreviewTarget] = useState<WorkspaceFileTarget | null>(null)
  const [preferredLeftWidth, setLeftSidebarWidth] = useState(() =>
    readStoredWidth(LEFT_PANEL_WIDTH_KEY, LEFT_PANEL_DEFAULT)
  )
  const [leftPreferenceCollapsed, setLeftSidebarCollapsed] = useState(() =>
    readStoredBoolean(LEFT_PANEL_COLLAPSED_KEY, false)
  )
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [compactToolOpen, setCompactToolOpen] = useState(false)
  const [codeRightWidth, setCodeRightWidth] = useState(() => {
    const scoped = widthsRegistryRef.current.workspaces[initialScopeRef.current]
    if (scoped) return scoped
    const legacy = readStoredWidth(RIGHT_PANEL_WIDTH_KEY, RIGHT_PANEL_DEFAULT)
    return codeRightTabs.expanded ? Math.max(legacy, CODE_PANEL_PREFERRED) : legacy
  })
  // Work keeps its own right-panel width so resizing Code never moves it.
  const [writeRightWidth, setWriteRightWidth] = useState(() =>
    readStoredWidth(WRITE_RIGHT_PANEL_WIDTH_KEY, WRITE_RIGHT_PANEL_DEFAULT_WIDTH)
  )
  // An agent inspector doesn't need the graph canvas width. Keep its resize
  // transient so inspecting a node never overwrites the user's Code pane width.
  const [swarmWidth, setSwarmWidth] = useState(380)
  const [terminalOpen, setTerminalOpen] = useState(false)
  const [preferredTerminalHeight, setTerminalHeight] = useState(() =>
    readStoredWidth(TERMINAL_HEIGHT_KEY, TERMINAL_HEIGHT_DEFAULT)
  )
  const shellRef = useRef<HTMLDivElement | null>(null)
  const previewAutoOpenTrackerRef = useRef(createPreviewAutoOpenTracker({
    threadId: activeThreadId,
    threadLoadingId,
    signal: latestAutoOpenDevPreviewSignal
  }))
  const viewport = useWorkbenchViewport(shellRef)
  const code = route === 'chat' || route === 'ade'
  const requestedMode = code ? transientRightPanelMode ?? (codeRightTabs.expanded ? codeRightTabs.activeId : null) : null
  const inspectingSwarm = useGraphStore(state => requestedMode === BUILTIN_RIGHT_PANEL_IDS.graph &&
    state.threadId === activeThreadId && Boolean(state.swarmDetail))
  const preferredRightWidth = inspectingSwarm ? swarmWidth : route === 'write' || route === 'papers' ? writeRightWidth : codeRightWidth
  const setRightSidebarWidth = inspectingSwarm ? setSwarmWidth : route === 'write' || route === 'papers' ? setWriteRightWidth : setCodeRightWidth
  const rightOpen = route === 'write' ? writeAssistantOpen
    : route === 'design' ? designAssistantOpen || designImplementOpen
    : code && (codeRightTabs.expanded || requestedMode !== null)
  const request = {
    width: viewport.width, zoom: viewport.zoom, route, left: preferredLeftWidth, right: preferredRightWidth,
    leftCollapsed: leftPreferenceCollapsed, rightOpen: rightOpen && !canvasFocusMode,
    railCollapsed: viewport.railCollapsed, remoteMobile: viewport.remoteMobile
  }
  const layout = resolveWorkbenchLayout(request)
  const { left: leftSidebarWidth, right: rightSidebarWidth } = layout
  const leftSidebarCollapsed = layout.navigation === 'sidebar' ? leftPreferenceCollapsed : !drawerOpen
  // A resize or thread restore must not open a sheet over the user's draft.
  // Keep the stored tabs (including desktop expansion) intact behind the chat.
  const compact = layout.tool !== 'side'
  const showTool = !compact || compactToolOpen || transientRightPanelMode !== null
  const rightPanelMode = showTool ? requestedMode : null
  const rightPanelVisible = showTool && rightOpen
  const visibleTabs = useMemo(() => showTool ? codeRightTabs : collapseCodeRightTabs(codeRightTabs), [codeRightTabs, showTool])
  const terminalMaxHeight = Math.max(TERMINAL_HEIGHT_MIN, Math.min(TERMINAL_HEIGHT_MAX, viewport.height - 320))
  const terminalHeight = Math.max(TERMINAL_HEIGHT_MIN, Math.min(preferredTerminalHeight, terminalMaxHeight))
  useLayoutEffect(() => { setDrawerOpen(false) }, [layout.navigation, route, activeThreadId])
  useLayoutEffect(() => { setCompactToolOpen(false) }, [compact, route, activeThreadId, workspaceRoot])
  useEffect(() => {
    if (requestedMode !== BUILTIN_RIGHT_PANEL_IDS.graph || inspectingSwarm) return
    setCodeRightWidth((width) => Math.max(width, GRAPH_PANEL_PREFERRED))
  }, [requestedMode, inspectingSwarm])
  const ensureInitialCodePanelWidth = useCallback((): void => {
    if (codeRightTabsRef.current.tabs.length === 0) {
      setCodeRightWidth((width) => Math.max(width, CODE_PANEL_PREFERRED))
    }
  }, [])

  useEffect(() => {
    persistWidth(LEFT_PANEL_WIDTH_KEY, preferredLeftWidth)
  }, [preferredLeftWidth])

  useEffect(() => {
    persistBoolean(LEFT_PANEL_COLLAPSED_KEY, leftPreferenceCollapsed)
  }, [leftPreferenceCollapsed])

  useEffect(() => {
    persistWidth(RIGHT_PANEL_WIDTH_KEY, codeRightWidth)
    const scope = initialScopeRef.current
    widthsRegistryRef.current = {
      version: 1,
      workspaces: {
        ...widthsRegistryRef.current.workspaces,
        [scope]: codeRightWidth
      }
    }
    persistCodeRightWidthsRegistry(widthsRegistryRef.current)
  }, [codeRightWidth])

  useEffect(() => {
    persistWidth(WRITE_RIGHT_PANEL_WIDTH_KEY, writeRightWidth)
  }, [writeRightWidth])

  useEffect(() => {
    const scope = initialScopeRef.current
    const canvas = BUILTIN_RIGHT_PANEL_IDS.canvas
    const workspaceTabs = closeCodeRightTab(codeRightTabs, canvas)
    tabsRegistryRef.current = {
      version: 1,
      workspaces: {
        ...tabsRegistryRef.current.workspaces,
        [scope]: workspaceTabs
      }
    }
    persistCodeRightTabsRegistry(tabsRegistryRef.current)
    persistRightPanelMode(workspaceTabs.expanded ? workspaceTabs.activeId : null)
    const ownerThreadId = codeRightTabsOwnerThreadIdRef.current
    if (ownerThreadId) {
      const whiteboardTab = codeRightTabs.activeId === canvas ? 'active'
        : codeRightTabs.tabs.includes(canvas) ? 'open' : null
      threadExpansionRegistryRef.current = rememberThreadRightPanelExpansion(
        ownerThreadId,
        codeRightTabs.expanded,
        threadExpansionRegistryRef.current,
        whiteboardTab
      )
      saveThreadRightPanelExpansionRegistry(threadExpansionRegistryRef.current)
    }
  }, [codeRightTabs])

  useEffect(() => {
    const nextScope = codeRightTabsWorkspaceScope(workspaceRoot)
    const scopeChanged = nextScope !== initialScopeRef.current
    const threadChanged = activeThreadId !== codeRightTabsOwnerThreadIdRef.current
    if (!scopeChanged && !threadChanged) return

    // Transition once when workspace and conversation change together. The
    // preceding persistence effect still belongs to the outgoing layout.
    initialScopeRef.current = nextScope
    codeRightTabsOwnerThreadIdRef.current = activeThreadId
    setCanvasFocusMode(false)
    const registry = threadExpansionRegistryRef.current
    if (!scopeChanged) {
      setCodeRightTabs((current) => transitionCodeRightTabsForThread(current, activeThreadId, registry))
      return
    }

    setTransientRightPanelMode(transientRightPanelModeForWorkspaceChange)
    const workspaceTabs = tabsRegistryRef.current.workspaces[nextScope] ?? emptyCodeRightTabsState()
    const restore = threadChanged ? transitionCodeRightTabsForThread : restoreThreadRightPanelState
    const nextTabs = restore(workspaceTabs, activeThreadId, registry)
    setCodeRightTabs(nextTabs)
    const nextWidth = widthsRegistryRef.current.workspaces[nextScope]
    if (nextWidth) setCodeRightWidth(nextWidth)
    else if (nextTabs.expanded) {
      setCodeRightWidth((width) => Math.max(width, CODE_PANEL_PREFERRED))
    }
  }, [activeThreadId, workspaceRoot])

  useEffect(() => {
    removeBrowserStorageItem(TERMINAL_OPEN_KEY)
  }, [])

  useEffect(() => {
    persistWidth(TERMINAL_HEIGHT_KEY, preferredTerminalHeight)
  }, [preferredTerminalHeight])

  useEffect(() => {
    if (route === 'rooms' || route === 'agent-chat') return
    const onPreview = (event: Event): void => {
      const detail = (event as CustomEvent<WorkspaceFilePreviewDetail>).detail
      if (!detail?.path) return
      setFilePreviewTarget({
        ...detail,
        workspaceRoot: detail.workspaceRoot ?? workspaceRoot
      })
      ensureInitialCodePanelWidth()
      setCompactToolOpen(true)
      setCodeRightTabs((current) => openCodeRightTab(current, BUILTIN_RIGHT_PANEL_IDS.file))
    }

    window.addEventListener(WORKSPACE_FILE_PREVIEW_EVENT, onPreview)
    return () => window.removeEventListener(WORKSPACE_FILE_PREVIEW_EVENT, onPreview)
  }, [ensureInitialCodePanelWidth, workspaceRoot, route])

  useEffect(() => {
    const onCanvasOpenRequest = (event: Event): void => {
      const detail = canvasOpenRequestDetail(event)
      if (detail?.target === 'write' || (detail?.threadId && detail.threadId !== activeThreadId)) return
      ensureInitialCodePanelWidth()
      setCompactToolOpen(true)
      setCodeRightTabs((current) => openCodeRightTab(current, BUILTIN_RIGHT_PANEL_IDS.canvas))
    }

    window.addEventListener(CODE_CANVAS_OPEN_REQUEST_EVENT, onCanvasOpenRequest)
    return () => window.removeEventListener(CODE_CANVAS_OPEN_REQUEST_EVENT, onCanvasOpenRequest)
  }, [activeThreadId, ensureInitialCodePanelWidth])

  useEffect(() => {
    const onCanvasFocusRequest = (): void => {
      // Presentation-only: activate the canvas tab and switch the stage into
      // the focused whiteboard presentation. The bound document, board, and
      // canvas state stay untouched, and the persisted right-rail width is
      // preserved for the moment focus exits.
      ensureInitialCodePanelWidth()
      setCompactToolOpen(true)
      setCodeRightTabs((current) => openCodeRightTab(current, BUILTIN_RIGHT_PANEL_IDS.canvas))
      setCanvasFocusMode(true)
    }
    window.addEventListener(CODE_CANVAS_FOCUS_REQUEST_EVENT, onCanvasFocusRequest)
    return () => window.removeEventListener(CODE_CANVAS_FOCUS_REQUEST_EVENT, onCanvasFocusRequest)
  }, [ensureInitialCodePanelWidth])

  useEffect(() => {
    const transition = advancePreviewAutoOpenTracker(previewAutoOpenTrackerRef.current, {
      threadId: activeThreadId,
      threadLoadingId,
      signal: latestAutoOpenDevPreviewSignal
    })
    previewAutoOpenTrackerRef.current = transition.tracker
    if (!transition.shouldOpen || route !== 'chat') return
    ensureInitialCodePanelWidth()
    setCodeRightTabs((current) => openCodeRightTab(current, BUILTIN_RIGHT_PANEL_IDS.browser))
  }, [
    activeThreadId,
    ensureInitialCodePanelWidth,
    latestAutoOpenDevPreviewSignal,
    route,
    threadLoadingId
  ])

  const openRightPanelTab = useCallback((id: Exclude<RightPanelMode, null>): void => {
    setTransientRightPanelMode(null)
    setCompactToolOpen(true)
    if (id !== BUILTIN_RIGHT_PANEL_IDS.graph || !useGraphStore.getState().swarmDetail) ensureInitialCodePanelWidth()
    setCodeRightTabs((current) => openCodeRightTab(current, id))
  }, [ensureInitialCodePanelWidth])

  const activateRightPanelTab = useCallback((id: Exclude<RightPanelMode, null>): void => {
    setTransientRightPanelMode(null)
    setCodeRightTabs((current) => activateCodeRightTab(current, id))
  }, [])

  const closeRightPanelTab = useCallback((id: Exclude<RightPanelMode, null>): void => {
    setCodeRightTabs((current) => closeCodeRightTab(current, id))
  }, [])

  const collapseRightPanel = useCallback((): void => {
    setCompactToolOpen(false)
    if (transientRightPanelMode) {
      setTransientRightPanelMode(null)
      return
    }
    setCodeRightTabs((current) => collapseCodeRightTabs(current))
  }, [transientRightPanelMode])

  const expandRightPanel = useCallback((): void => {
    ensureInitialCodePanelWidth()
    setCompactToolOpen(true)
    setCodeRightTabs((current) => compact && !current.tabs.length
      ? openCodeRightTab(current, BUILTIN_RIGHT_PANEL_IDS.changes) : expandCodeRightTabs(current))
  }, [compact, ensureInitialCodePanelWidth])

  const setRightPanelMode: Dispatch<SetStateAction<RightPanelMode>> = useCallback((value) => {
    const nextMode = typeof value === 'function' ? value(rightPanelMode) : value
    if (nextMode === BUILTIN_RIGHT_PANEL_IDS.sddAi) {
      setTransientRightPanelMode(nextMode)
      return
    }
    if (nextMode === null) return collapseRightPanel()
    openRightPanelTab(nextMode)
  }, [rightPanelMode, openRightPanelTab, collapseRightPanel])

  const toggleRightPanelMode = (nextMode: Exclude<RightPanelMode, null>): void => {
    openRightPanelTab(nextMode)
  }

  const toggleLeftSidebar = useCallback((): void => {
    if (layout.navigation === 'sidebar') setLeftSidebarCollapsed((current) => !current)
    else setDrawerOpen((current) => !current)
  }, [layout.navigation])

  const openDevPreview = (): void => {
    openRightPanelTab(BUILTIN_RIGHT_PANEL_IDS.browser)
  }

  const exitCanvasFocusMode = useCallback((): void => {
    setCanvasFocusMode(false)
  }, [])

  // Focused presentation only makes sense while the canvas tab exists on the
  // chat route. Closing the tab or switching routes exits focus so the stage
  // can never pin a stale whiteboard over the UI.
  const canvasTabStillOpen = codeRightTabs.tabs.includes(BUILTIN_RIGHT_PANEL_IDS.canvas)
  useEffect(() => {
    if (!canvasFocusMode) return
    if (route !== 'chat' || !canvasTabStillOpen) setCanvasFocusMode(false)
  }, [canvasFocusMode, canvasTabStillOpen, route])

  const resizeLeft = useLeftSidebarResize(leftSidebarWidth, (requestedWidth) => {
    const left = leftSidebarWidth + (requestedWidth - leftSidebarWidth) / viewport.zoom
    setLeftSidebarWidth(resolveWorkbenchLayout({ ...request, left }).left)
  })
  const beginLeftResize = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (!leftSidebarCollapsed) resizeLeft(event)
  }

  const beginRightResize = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0 || !rightPanelVisible || layout.tool !== 'side') return
    event.preventDefault()
    const startX = event.clientX
    const startRight = rightSidebarWidth
    const releasePointer = captureResizePointer(event.currentTarget, event.pointerId)
    const prevCursor = document.body.style.cursor
    const prevUserSelect = document.body.style.userSelect
    document.body.classList.add(WORKBENCH_RESIZE_CLASS)
    document.body.style.cursor = 'col-resize'
    document.body.style.userSelect = 'none'

    const onMove = (moveEvent: PointerEvent): void => {
      const delta = (moveEvent.clientX - startX) / viewport.zoom
      setRightSidebarWidth(resolveWorkbenchLayout({ ...request, right: startRight - delta }).right)
    }

    const onEnd = (): void => {
      releasePointer()
      document.body.classList.remove(WORKBENCH_RESIZE_CLASS)
      document.body.style.cursor = prevCursor
      document.body.style.userSelect = prevUserSelect
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onEnd)
      window.removeEventListener('pointercancel', onEnd)
    }

    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onEnd)
    window.addEventListener('pointercancel', onEnd)
  }

  const beginTerminalResize = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0 || !terminalOpen) return
    event.preventDefault()
    const startY = event.clientY
    const startHeight = terminalHeight
    const releasePointer = captureResizePointer(event.currentTarget, event.pointerId)
    const prevCursor = document.body.style.cursor
    const prevUserSelect = document.body.style.userSelect
    document.body.classList.add(WORKBENCH_RESIZE_CLASS)
    document.body.style.cursor = 'row-resize'
    document.body.style.userSelect = 'none'

    const onMove = (moveEvent: PointerEvent): void => {
      const delta = (startY - moveEvent.clientY) / viewport.zoom
      setTerminalHeight(Math.min(
        Math.max(startHeight + delta, TERMINAL_HEIGHT_MIN),
        terminalMaxHeight
      ))
    }

    const onEnd = (): void => {
      releasePointer()
      document.body.classList.remove(WORKBENCH_RESIZE_CLASS)
      document.body.style.cursor = prevCursor
      document.body.style.userSelect = prevUserSelect
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onEnd)
      window.removeEventListener('pointercancel', onEnd)
    }

    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onEnd)
    window.addEventListener('pointercancel', onEnd)
  }

  const toggleTerminal = (): void => {
    setTerminalOpen((current) => !current)
  }

  // A release-note shortcut can arrive while Settings still replaces this shell.
  // Wait for the actual conversation layout before consuming it, including on remount.
  const releaseTarget = useWhatsNewStore(state => state.workbenchTarget)
  useEffect(() => {
    if (!releaseTarget || releaseTarget !== useWhatsNewStore.getState().workbenchTarget) return
    if (route !== 'chat' && route !== 'ade') {
      useWhatsNewStore.setState({ workbenchTarget: null })
      return
    }
    if (canvasFocusMode) {
      exitCanvasFocusMode()
      return
    }
    if (threadLoadingId) return
    useWhatsNewStore.setState({ workbenchTarget: null })
    if (releaseTarget === 'remote-center') {
      if (!isRemoteWeb()) openRightPanelTab(BUILTIN_RIGHT_PANEL_IDS.remote)
    } else {
      shellRef.current?.querySelector<HTMLTextAreaElement>('[data-primary-floating-composer] .ds-composer-textarea')?.focus()
    }
  }, [releaseTarget, route, canvasFocusMode, exitCanvasFocusMode, threadLoadingId, openRightPanelTab])

  // "Open this worktree in a terminal" requests come from other surfaces
  // (e.g. the review result dialog); they only open the panel — the mounted
  // TerminalPanel drains the pending cwd itself (terminal-open.ts).
  // a setup prefill can be dispatched while a covering route
  // (Settings) still hides the workbench; the pending request is checked on
  // mount so the panel still opens once the workbench remounts.
  useEffect(() => {
    if (hasPendingTerminalRequest()) setTerminalOpen(true)
    const onOpenAt = (): void => setTerminalOpen(true)
    window.addEventListener(TERMINAL_OPEN_AT_EVENT, onOpenAt)
    return () => window.removeEventListener(TERMINAL_OPEN_AT_EVENT, onOpenAt)
  }, [])
  // The terminal asks for a URL in the preview panel; the URL itself flows
  // through useDevPreviewRequestStore into the panel's preferred URL.
  useEffect(() => {
    const onOpenUrl = (): void => openRightPanelTab(BUILTIN_RIGHT_PANEL_IDS.browser)
    window.addEventListener(DEV_PREVIEW_OPEN_URL_EVENT, onOpenUrl)
    return () => window.removeEventListener(DEV_PREVIEW_OPEN_URL_EVENT, onOpenUrl)
  }, [openRightPanelTab])

  return {
    beginLeftResize,
    beginRightResize,
    beginTerminalResize,
    canvasFocusMode,
    responsiveLayout: { ...layout, notesOverlay: viewport.notesOverlay },
    codeRightTabs: visibleTabs,
    activateRightPanelTab,
    closeRightPanelTab,
    collapseRightPanel,
    expandRightPanel,
    exitCanvasFocusMode,
    filePreviewTarget,
    leftSidebarCollapsed,
    leftSidebarWidth,
    openDevPreview,
    openRightPanelTab,
    rightPanelMode,
    rightPanelVisible,
    rightSidebarWidth,
    setFilePreviewTarget,
    setRightPanelMode,
    setRightSidebarWidth,
    shellRef,
    terminalHeight,
    terminalOpen,
    toggleLeftSidebar,
    toggleRightPanelMode,
    toggleTerminal
  }
}
