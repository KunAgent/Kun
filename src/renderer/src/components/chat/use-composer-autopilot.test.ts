import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AdeHarnessRow } from '@shared/ade-harnesses'
import type { NormalizedThread } from '../../agent/types'
import { useProjectBoardStore } from '../../project-board/project-board-store'
import { useChatStore } from '../../store/chat-store'
import { useTopicBriefStore } from '../../topic-brief/topic-brief-store'
import type { TopicBriefDocument } from '../../topic-brief/topic-brief-types'
import {
  isAutopilotChiefSupported,
  useComposerAutopilot,
  type UseComposerAutopilotResult
} from './use-composer-autopilot'

const mocks = vi.hoisted(() => ({
  updateThreadCollaboration: vi.fn()
}))

vi.mock('../../agent/registry', () => ({
  getProvider: () => ({ updateThreadCollaboration: mocks.updateThreadCollaboration })
}))

function makeBrief(threadId: string, autopilot: boolean): TopicBriefDocument {
  return {
    version: 1,
    threadId,
    revision: 1,
    autopilot,
    goal: '',
    progress: '',
    next: '',
    waitingOnYou: [],
    recentCompleted: [],
    compactionCount: 0,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z'
  }
}

function makeHarnessRow(id: string, transport: string, displayName = id): AdeHarnessRow {
  return {
    definition: { id, transport, displayName }
  } as unknown as AdeHarnessRow
}

let rendered: ReactTestRenderer | undefined
let currentResult: UseComposerAutopilotResult
const originalTopicBriefActions = {
  loadBrief: useTopicBriefStore.getState().loadBrief,
  toggleAutopilot: useTopicBriefStore.getState().toggleAutopilot
}
const originalLoadBoard = useProjectBoardStore.getState().loadBoard

beforeEach(() => {
  mocks.updateThreadCollaboration.mockReset()
  useChatStore.setState({
    workspaceRoot: '/repo',
    composerCollaborationEnabled: false,
    composerProjectCollaborationExplicitWorkspaceRoot: '',
    threads: [],
    adeThreads: []
  } as never)
  useTopicBriefStore.setState({
    briefByThreadId: {},
    loadingByThreadId: {},
    busyByThreadId: {},
    errorByThreadId: {},
    draftAutopilot: false,
    loadBrief: originalTopicBriefActions.loadBrief,
    toggleAutopilot: originalTopicBriefActions.toggleAutopilot
  })
  useProjectBoardStore.setState({
    snapshotByWorkspace: {},
    loadBoard: originalLoadBoard
  })
})

afterEach(async () => {
  await act(async () => rendered?.unmount())
  rendered = undefined
  vi.useRealTimers()
  vi.unstubAllGlobals()
  useTopicBriefStore.setState({
    loadBrief: originalTopicBriefActions.loadBrief,
    toggleAutopilot: originalTopicBriefActions.toggleAutopilot
  })
  useProjectBoardStore.setState({ loadBoard: originalLoadBoard })
})

describe('useComposerAutopilot', () => {
  it('checks Chief transport support and allows turning OFF an already-enabled unsupported harness', async () => {
    const rows = [
      makeHarnessRow('antigravity', 'acp', 'Antigravity'),
      makeHarnessRow('codex-cli', 'codex-app-server', 'Codex')
    ]
    expect(isAutopilotChiefSupported('kun', rows)).toBe(true)
    expect(isAutopilotChiefSupported('antigravity', rows)).toBe(true)
    expect(isAutopilotChiefSupported('codex-cli', rows)).toBe(false)

    function Consumer({ enabled }: { enabled: boolean }) {
      useTopicBriefStore.setState({ draftAutopilot: enabled })
      currentResult = useComposerAutopilot({
        activeThreadId: null,
        activeThread: null,
        adeComposer: { harnessId: 'codex-cli', harnessLabel: 'Codex', rows },
        busy: false,
        canCompose: true,
        effectiveWorkspaceRoot: '/repo',
        route: 'chat',
        runtimeReady: true,
        side: false,
        taskSurface: 'code'
      })
      return null
    }

    await act(async () => {
      rendered = create(createElement(Consumer, { enabled: false }))
    })
    expect(currentResult.autopilotChiefSupported).toBe(false)
    expect(currentResult.autopilotDisabled).toBe(true)

    await act(async () => {
      rendered!.update(createElement(Consumer, { enabled: true }))
    })
    expect(currentResult.autopilotEnabled).toBe(true)
    expect(currentResult.autopilotDisabled).toBe(false)
  })

  it('enables draft Autopilot, turns collaboration on, resets conflicting modes, and hides on design/side', async () => {
    const onAutopilotEnabled = vi.fn()

    function Consumer({ side, taskSurface }: { side: boolean; taskSurface: 'code' | 'design' }) {
      currentResult = useComposerAutopilot({
        activeThreadId: null,
        activeThread: null,
        adeComposer: { harnessId: 'kun', rows: [] },
        busy: false,
        canCompose: true,
        effectiveWorkspaceRoot: '/repo',
        route: 'chat',
        runtimeReady: true,
        side,
        taskSurface,
        onAutopilotEnabled
      })
      return null
    }

    await act(async () => {
      rendered = create(createElement(Consumer, { side: false, taskSurface: 'code' }))
    })
    expect(currentResult.showAutopilotMenuOption).toBe(true)

    await act(async () => {
      await currentResult.toggleAutopilot()
    })
    expect(useTopicBriefStore.getState().draftAutopilot).toBe(true)
    expect(useChatStore.getState().composerCollaborationEnabled).toBe(true)
    expect(onAutopilotEnabled).toHaveBeenCalledOnce()

    await act(async () => {
      rendered!.update(createElement(Consumer, { side: false, taskSurface: 'design' }))
    })
    expect(currentResult.showAutopilotMenuOption).toBe(false)

    await act(async () => {
      rendered!.update(createElement(Consumer, { side: true, taskSurface: 'code' }))
    })
    expect(currentResult.showAutopilotMenuOption).toBe(false)
  })

  it('persists collaboration on existing thread and runs background brief/board refresh outside the + menu', async () => {
    vi.useFakeTimers()
    const loadBrief = vi.fn(async () => makeBrief('thr_1', true))
    const loadBoard = vi.fn(async () => null)
    const thread = { id: 'thr_1', workspaceMode: 'code', collaboration: { enabled: false } } as NormalizedThread
    const storeToggleAutopilot = vi.fn(async () => {
      useTopicBriefStore.setState({ briefByThreadId: { thr_1: makeBrief('thr_1', true) } })
      return true
    })
    mocks.updateThreadCollaboration.mockResolvedValue({ ...thread, collaboration: { enabled: true } })
    useChatStore.setState({ threads: [thread], adeThreads: [] } as never)
    useTopicBriefStore.setState({
      draftAutopilot: true,
      loadBrief,
      toggleAutopilot: storeToggleAutopilot
    })
    useProjectBoardStore.setState({ loadBoard: loadBoard as never })

    function Consumer({ busy }: { busy: boolean }) {
      currentResult = useComposerAutopilot({
        activeThreadId: 'thr_1',
        activeThread: thread,
        adeComposer: { harnessId: 'kun', rows: [] },
        busy,
        canCompose: true,
        effectiveWorkspaceRoot: '/repo',
        route: 'chat',
        runtimeReady: true,
        side: false,
        taskSurface: 'code'
      })
      return null
    }

    await act(async () => {
      rendered = create(createElement(Consumer, { busy: true }))
    })
    // Unsubmitted draft toggle is cleared upon entering an existing thread and initial brief loads.
    expect(useTopicBriefStore.getState().draftAutopilot).toBe(false)
    expect(loadBrief).toHaveBeenCalledWith('thr_1')

    loadBrief.mockClear()
    loadBoard.mockClear()

    // Finishing a busy turn refreshes brief and board.
    await act(async () => {
      rendered!.update(createElement(Consumer, { busy: false }))
    })
    expect(loadBrief).toHaveBeenCalledWith('thr_1')
    expect(loadBoard).toHaveBeenCalledWith('/repo', { force: true })

    // Toggling ON persists thread collaboration and enables 8s background polling.
    await act(async () => {
      await currentResult.toggleAutopilot()
    })
    expect(mocks.updateThreadCollaboration).toHaveBeenCalledWith('thr_1', true)
    expect(useChatStore.getState().threads[0]?.collaboration?.enabled).toBe(true)

    loadBrief.mockClear()
    loadBoard.mockClear()
    await act(async () => {
      vi.advanceTimersByTime(8_000)
    })
    expect(loadBrief).toHaveBeenCalledWith('thr_1')
    expect(loadBoard).toHaveBeenCalledWith('/repo', { force: true })
  })
})
