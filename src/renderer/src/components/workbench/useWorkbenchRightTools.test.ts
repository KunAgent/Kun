// @vitest-environment jsdom
import { createElement, useRef } from 'react'
import { useTopicBriefStore } from '../../topic-brief/topic-brief-store'
import { requestOpenProjectBoardPanel, requestOpenTaskWorkspaceReview } from '../../topic-brief/topic-brief-types'
import { useWorkbenchLayout } from '../workbench-layout'
import { act } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mountTracker } from '../workers/worker-test-fixtures'
import { openWorkerSession } from '../workers/worker-view-store'
import { useActivityStore } from '../../store/activity-store'
import { ColabTopbarCapsule } from '../../colab/ColabShortcuts'
import { useColabStore } from '../../colab/colab-store'
import { useChatStore } from '../../store/chat-store'
import { useAppSurfaceStore } from '../../app-surfaces/app-surface-store'
import { CloudComputeSettingsSection } from '../settings-section-cloud-compute'
import { workerSessionTabId } from '../../extensions/contribution-ids'
import { collapseCodeRightTabs, openCodeRightTab, emptyCodeRightTabsState } from './code-right-tabs-state'
import { BUILTIN_RIGHT_PANEL_IDS } from '../../extensions/contribution-ids'
import { resolveCodeRightToolClick, useWorkbenchRightTools } from './useWorkbenchRightTools'

const { render, unmountAll } = mountTracker()
afterEach(unmountAll)

function toolsProps() {
  return {
    prevThreadId: { current: 'manager' },
    activeThreadId: 'manager', activeGuiPlan: null, rightPanelMode: null,
    sidePanel: { open: false }, currentSideConversations: [],
    designWorkspaceRoot: '', workspaceRoot: '', fileTreeWorkspaceRoot: '', filePreviewTarget: null,
    codeRightTabs: { expanded: true, tabs: [BUILTIN_RIGHT_PANEL_IDS.workers, workerSessionTabId('history')] },
    openSideConversationDraft: vi.fn(), selectSideConversation: vi.fn(), setSidePanelOpen: vi.fn(),
    openFileTreeSidePanel: vi.fn(), openDesignFileTreeSidePanel: vi.fn(),
    openRightPanelTab: vi.fn(), closeRightPanelTab: vi.fn(), toggleTerminal: vi.fn(),
    collapseRightPanel: vi.fn(), expandRightPanel: vi.fn()
  }
}

function Harness(props: ReturnType<typeof toolsProps>) {
  useWorkbenchRightTools(props)
  return null
}

describe('conversation board navigation', () => {
  it('preserves a visible board across the actual layout restore, but not a collapsed board or another tool', async () => {
    const props = toolsProps()
    let layout!: ReturnType<typeof useWorkbenchLayout>
    function LayoutHarness({ thread, workspace }: { thread: string; workspace: string }) {
      layout = useWorkbenchLayout({ activeThreadId: thread, workspaceRoot: workspace, route: 'chat', threadLoadingId: null,
        latestAutoOpenDevPreviewSignal: null, designAssistantOpen: false, designImplementOpen: false, writeAssistantOpen: false })
      useWorkbenchRightTools({ ...props, ...layout, prevThreadId: useRef<string | null>(thread), activeThreadId: thread })
      return null
    }
    const view = (thread: string, workspace = '/ws') => createElement(LayoutHarness, { thread, workspace })
    const renderer = await render(view('board-a'))
    await act(async () => layout.openRightPanelTab(BUILTIN_RIGHT_PANEL_IDS.board))
    await act(async () => renderer.update(view('board-b')))
    expect(layout.rightPanelMode).toBe(BUILTIN_RIGHT_PANEL_IDS.board)
    await act(async () => renderer.update(view('board-c', '/elsewhere')))
    expect(layout.rightPanelMode).toBe(BUILTIN_RIGHT_PANEL_IDS.board)
    await act(async () => layout.collapseRightPanel())
    await act(async () => renderer.update(view('board-d', '/elsewhere')))
    expect(layout.rightPanelMode).toBeNull()
    await act(async () => layout.openRightPanelTab(BUILTIN_RIGHT_PANEL_IDS.workers))
    await act(async () => renderer.update(view('board-e', '/elsewhere')))
    expect(layout.rightPanelMode).toBeNull()
  })

  it('toggles only the visible board and scopes seq and dispatch links to the selected thread', async () => {
    const props = toolsProps()
    useChatStore.setState({ activeThreadId: 'manager' })
    function BoardHarness() { useWorkbenchRightTools({ ...props, rightPanelMode: BUILTIN_RIGHT_PANEL_IDS.board }); return null }
    await render(createElement(BoardHarness))
    requestOpenProjectBoardPanel({ threadId: 'manager', toggle: true })
    expect(props.collapseRightPanel).toHaveBeenCalledOnce()
    requestOpenProjectBoardPanel({ filterThreadId: 'other', highlightSeq: 2 })
    expect(props.openRightPanelTab).not.toHaveBeenCalled()
    requestOpenProjectBoardPanel({ filterThreadId: 'manager', highlightSeq: 2 })
    expect(useTopicBriefStore.getState().boardTarget).toEqual({ threadId: 'manager', seq: 2 })
    requestOpenProjectBoardPanel({ highlightCardId: 'dispatch:id' })
    expect(useTopicBriefStore.getState().boardTarget).toEqual({ threadId: 'manager', cardId: 'dispatch:id' })
    expect(props.openRightPanelTab).toHaveBeenCalledTimes(2)
    useChatStore.setState({ activeThreadId: 'other' })
    requestOpenProjectBoardPanel({ threadId: 'manager', highlightSeq: 3 })
    expect(props.openRightPanelTab).toHaveBeenCalledTimes(2)
    useTopicBriefStore.getState().setBoardTarget(null)
  })

  it('opens the changes panel when a waiting item asks to review a task workspace', async () => {
    const props = toolsProps()
    useChatStore.setState({ activeThreadId: 'manager' })
    await render(createElement(Harness, props))
    requestOpenTaskWorkspaceReview({ threadId: 'manager', workspaceId: 'tws_1' })
    expect(props.openRightPanelTab).toHaveBeenCalledWith(BUILTIN_RIGHT_PANEL_IDS.changes)
    requestOpenTaskWorkspaceReview({ threadId: 'other', workspaceId: 'tws_1' })
    expect(props.openRightPanelTab).toHaveBeenCalledTimes(1)
  })
})

describe('Colab navigation', () => {
  it('switches the workbench route to Colab mode when requested', async () => {
    useChatStore.setState({ route: 'chat' })
    const props = toolsProps()
    await render(createElement(Harness, props))
    const header = await render(createElement(ColabTopbarCapsule, { workspaceRoot: '' }))
    await act(async () => header.root.findByType('button').props.onClick())
    expect(useChatStore.getState().route).toBe('colab')
  })

  it('keeps the settings request until Code mounts and consumes it only once', async () => {
    useChatStore.setState({ route: 'settings' })
    const flushPendingSave = vi.fn(async () => true)
    const openCode = vi.fn(async () => { useChatStore.setState({ route: 'chat' }) })
    const settings = await render(createElement(CloudComputeSettingsSection, {
      ctx: { t: (key: string) => key, flushPendingSave, openCode }
    }))
    const manage = settings.root.find((node) =>
      node.type === 'span' && node.children.includes('colabManageInPanelBtn')).parent!
    await act(async () => manage.props.onClick())
    expect(flushPendingSave).toHaveBeenCalledOnce()
    expect(openCode).toHaveBeenCalledOnce()
    expect(useColabStore.getState().connectionsExpanded).toBe(true)

    const props = toolsProps()
    await render(createElement(Harness, props))
    expect(useChatStore.getState().route).toBe('colab')
    expect(useColabStore.getState().panelOpenRequested).toBe(false)
    useChatStore.setState({ route: 'chat' })
    const nextProps = toolsProps()
    await render(createElement(Harness, nextProps))
    expect(useChatStore.getState().route).toBe('chat')
  })
})

describe('collaboration navigation', () => {
  it('focuses the requested worker without duplicating a tab on repeated clicks', async () => {
    const props = toolsProps()
    let state = emptyCodeRightTabsState()
    props.openRightPanelTab.mockImplementation((id) => { state = openCodeRightTab(state, id) })
    await render(createElement(Harness, props))
    await act(async () => { openWorkerSession('history'); openWorkerSession('history') })
    expect(state.tabs).toEqual([workerSessionTabId('history')])
    expect(state.activeId).toBe(workerSessionTabId('history'))
    expect(state.expanded).toBe(true)
  })

  it('closes only worker tabs on manager change, not the collaboration list', async () => {
    const props = toolsProps()
    const renderer = await render(createElement(Harness, props))
    await act(async () => renderer.update(createElement(Harness, { ...props, activeThreadId: 'other' })))
    expect(props.closeRightPanelTab.mock.calls).toEqual([[workerSessionTabId('history')]])
  })
  it('keeps collaboration and historical worker tabs open without live activity', async () => {
    useActivityStore.setState({ rows: {} })
    const props = toolsProps()
    await render(createElement(Harness, props))
    expect(props.closeRightPanelTab).not.toHaveBeenCalled()
    await act(async () => openWorkerSession('history'))
    expect(props.openRightPanelTab).toHaveBeenCalledWith(workerSessionTabId('history'))
    expect(props.closeRightPanelTab).not.toHaveBeenCalled()
  })
})

it('reopens the App tab from the same card after collapsing or visiting another tab', async () => {
  const props = toolsProps()
  let state = emptyCodeRightTabsState()
  props.openRightPanelTab.mockImplementation((id) => { state = openCodeRightTab(state, id) })
  await render(createElement(Harness, props))
  const { openPanel, closePanel } = useAppSurfaceStore.getState()
  const panel = { kind: 'mcp-app', key: 'canvas-card', threadId: 'manager', title: 'Canvas', serverId: 'kun_canvas', resourceUri: 'ui://kun-canvas/index.html' } as const
  try {
    await act(async () => openPanel(panel))
    state = collapseCodeRightTabs(state)
    await act(async () => openPanel(panel))
    expect(state).toMatchObject({ expanded: true, activeId: BUILTIN_RIGHT_PANEL_IDS.appSurface })
    state = openCodeRightTab(state, BUILTIN_RIGHT_PANEL_IDS.files)
    await act(async () => openPanel(panel))
    expect(state).toMatchObject({ activeId: BUILTIN_RIGHT_PANEL_IDS.appSurface, tabs: [BUILTIN_RIGHT_PANEL_IDS.appSurface, BUILTIN_RIGHT_PANEL_IDS.files] })
  } finally {
    await act(async () => closePanel())
  }
})

describe('resolveCodeRightToolClick', () => {
  it('collapses the panel when the clicked tool is already visible', () => {
    expect(resolveCodeRightToolClick(
      BUILTIN_RIGHT_PANEL_IDS.providerQuotas,
      BUILTIN_RIGHT_PANEL_IDS.providerQuotas
    )).toBe('collapse')
    expect(resolveCodeRightToolClick(
      BUILTIN_RIGHT_PANEL_IDS.changes,
      BUILTIN_RIGHT_PANEL_IDS.changes
    )).toBe('collapse')
  })

  it('opens the tool when another tool or no tool is visible', () => {
    expect(resolveCodeRightToolClick(
      BUILTIN_RIGHT_PANEL_IDS.providerQuotas,
      BUILTIN_RIGHT_PANEL_IDS.changes
    )).toBe('open')
    expect(resolveCodeRightToolClick(
      BUILTIN_RIGHT_PANEL_IDS.providerQuotas,
      null
    )).toBe('open')
  })

  it('keeps the terminal on its own toggle path', () => {
    expect(resolveCodeRightToolClick(BUILTIN_RIGHT_PANEL_IDS.terminal, null)).toBe('toggle-terminal')
    expect(resolveCodeRightToolClick(
      BUILTIN_RIGHT_PANEL_IDS.terminal,
      BUILTIN_RIGHT_PANEL_IDS.providerQuotas
    )).toBe('toggle-terminal')
  })

  it('collapses an active extension right-rail view', () => {
    const extensionId = 'extension:example/right-panel' as const
    expect(resolveCodeRightToolClick(extensionId, extensionId)).toBe('collapse')
  })
})
