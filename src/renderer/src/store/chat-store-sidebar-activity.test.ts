import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentProvider, NormalizedThread } from '../agent/types'
import type { ScheduleRuntimeStatus } from '@shared/app-settings'
import type { ChatState } from './chat-store-types'
import { stopTurnCompletionPoll } from './chat-store-schedulers'
import { SIDEBAR_ACTIVITY_CHECKPOINTS_KEY } from './sidebar-activity-checkpoints'
import {
  createSidebarActivityActions,
  scheduledThreadActivities
} from './chat-store-sidebar-activity'
import {
  createAutoPlanBuildIntent,
  patchAutoPlanBuildIntent,
  saveAutoPlanBuildIntent
} from '../plan/auto-plan-build-intents'

let provider: Pick<
  AgentProvider,
  'listThreadsPage' | 'listThreads' | 'getThreadSummary' | 'getThreadState' | 'getThreadStates'
>

vi.mock('../agent/registry', () => ({ getProvider: () => provider }))
vi.mock('./chat-store-runtime', async (importOriginal) => ({
  ...await importOriginal<typeof import('./chat-store-runtime')>(),
  syncTurnCompletionPoll: vi.fn()
}))

function thread(patch: Partial<NormalizedThread> = {}): NormalizedThread {
  return {
    id: 'thread-1', title: 'Task', workspace: '/project', model: 'model', mode: 'agent',
    status: 'idle', latestSeq: 1, updatedAt: '2026-08-20T00:00:00.000Z', ...patch
  }
}

function status(
  boundThreadTasks: ScheduleRuntimeStatus['boundThreadTasks'] = []
): ScheduleRuntimeStatus {
  return {
    internalServerRunning: true,
    internalUrl: '',
    runningTaskIds: [],
    queuedTaskIds: [],
    boundThreadTasks,
    powerSaveBlockerActive: false
  }
}

function storageFixture(): Storage {
  const values = new Map<string, string>()
  return {
    get length() { return values.size },
    clear: () => values.clear(),
    getItem: (key) => values.get(key) ?? null,
    key: (index) => [...values.keys()][index] ?? null,
    removeItem: (key) => values.delete(key),
    setItem: (key, value) => values.set(key, value)
  }
}

function harness(initialThread: NormalizedThread | NormalizedThread[] = thread()) {
  let state = {
    runtimeConnection: 'ready',
    threads: Array.isArray(initialThread) ? initialThread : [initialThread],
    activeThreadId: null,
    activeThreadRelation: null,
    route: 'settings',
    sideConversations: {},
    sidePanel: { open: false, activeSideId: null },
    watchTurnCompletion: {},
    unreadThreadIds: {},
    awaitingUserInputThreadIds: {},
    scheduledThreadActivities: {},
    refreshThreads: vi.fn(async () => undefined),
    clearActiveThreadSelection: vi.fn()
  } as unknown as ChatState
  const set = (partial: Partial<ChatState> | ((value: ChatState) => Partial<ChatState>)): void => {
    state = { ...state, ...(typeof partial === 'function' ? partial(state) : partial) }
  }
  const get = (): ChatState => state
  return { get, action: createSidebarActivityActions(set, get).syncSidebarActivity }
}

describe('sidebar activity observer', () => {
  beforeEach(() => {
    vi.stubGlobal('window', {
      localStorage: storageFixture(),
      kunGui: { getScheduleStatus: vi.fn(async () => status()), logError: vi.fn(async () => undefined) }
    })
  })

  afterEach(() => {
    stopTurnCompletionPoll()
    vi.unstubAllGlobals()
  })

  it.each([false, true])('clears a settled watch even when the checkpoint is unchanged (baseline: %s)', async (baseline) => {
    const listed = thread({ latestTurnId: 'turn-1', latestTurnStatus: 'completed' })
    provider = {
      listThreads: vi.fn(async () => [listed]),
      listThreadsPage: vi.fn(async () => ({ threads: [listed], hasMore: false })),
      getThreadState: vi.fn(async () => ({
        status: 'idle', updatedAt: listed.updatedAt, latestSeq: 1,
        latestTurnId: 'turn-1', latestTurnStatus: 'completed'
      }))
    }
    const h = harness(listed)
    if (baseline) await h.action()
    h.get().watchTurnCompletion['thread-1'] = true

    await h.action()

    expect(h.get().watchTurnCompletion).toEqual({})
    expect(h.get().unreadThreadIds).toEqual({})
    expect(h.get().threads[0]?.status).toBe('idle')
  })

  it('retains a watch while the runtime still confirms a running turn', async () => {
    const listed = thread({ status: 'running', latestTurnId: 'turn-1', latestTurnStatus: 'running' })
    provider = {
      listThreads: vi.fn(async () => [listed]),
      listThreadsPage: vi.fn(async () => ({ threads: [listed], hasMore: false })),
      getThreadState: vi.fn(async () => ({
        status: 'running', updatedAt: listed.updatedAt, latestSeq: 1,
        latestTurnId: 'turn-1', latestTurnStatus: 'running'
      }))
    }
    const h = harness(listed)
    h.get().watchTurnCompletion['thread-1'] = true
    await h.action()
    expect(h.get().watchTurnCompletion).toEqual({ 'thread-1': true })
  })

  it('ignores an older state response (including its input flag) for a running background turn', async () => {
    const listed = thread({ status: 'running', latestSeq: 120, turnCount: 2 })
    const current = { ...listed, latestTurnId: 'turn-B', latestTurnStatus: 'running' }
    provider = {
      listThreads: vi.fn(async () => [listed]),
      getThreadState: vi.fn(async () => ({
        status: 'idle', updatedAt: listed.updatedAt, latestSeq: 100,
        latestTurnId: 'turn-A', latestTurnStatus: 'completed', pendingUserInputIds: ['old-question']
      }))
    }
    const h = harness(current)
    h.get().watchTurnCompletion[current.id] = true
    await h.action()
    expect(h.get().threads[0]).toMatchObject(current)
    expect(h.get().watchTurnCompletion[current.id]).toBe(true)
    expect(h.get().awaitingUserInputThreadIds).toEqual({})
    expect(h.get().unreadThreadIds).toEqual({})
  })

  it('baselines old history, then notices a fast background completion by latestSeq', async () => {
    let listed = thread()
    provider = {
      listThreads: vi.fn(async () => [listed]),
      listThreadsPage: vi.fn(async () => ({ threads: [listed], hasMore: false })),
      getThreadState: vi.fn(async () => ({
        status: 'idle', updatedAt: listed.updatedAt, latestSeq: listed.latestSeq ?? 0,
        latestTurnId: 'turn-2', latestTurnStatus: 'completed'
      }))
    }
    const h = harness()

    await h.action()
    expect(h.get().unreadThreadIds).toEqual({})

    listed = thread({ latestSeq: 3, updatedAt: '2026-08-20T00:01:00.000Z' })
    await h.action()

    expect(h.get().threads[0]).toMatchObject({ latestSeq: 3, latestTurnId: 'turn-2', status: 'idle' })
    expect(h.get().unreadThreadIds).toEqual({ 'thread-1': 'completed' })
  })

  it('does not mark the intermediate auto-plan completion as unread', async () => {
    const intent = createAutoPlanBuildIntent({
      planId: '/repo:.kunsdd/plan/auto.md',
      relativePath: '.kunsdd/plan/auto.md',
      workspaceRoot: '/project',
      threadId: 'thread-1',
      selection: { buildMode: 'direct', useWorktree: false }
    })
    saveAutoPlanBuildIntent(intent)
    patchAutoPlanBuildIntent(intent.id, { planTurnId: 'turn-2', status: 'planning' })

    let listed = thread()
    provider = {
      listThreads: vi.fn(async () => [listed]),
      listThreadsPage: vi.fn(async () => ({ threads: [listed], hasMore: false })),
      getThreadState: vi.fn(async () => ({
        status: 'idle', updatedAt: listed.updatedAt, latestSeq: listed.latestSeq ?? 0,
        latestTurnId: 'turn-2', latestTurnStatus: 'completed'
      }))
    }
    const h = harness()

    await h.action()
    listed = thread({ latestSeq: 3, updatedAt: '2026-08-20T00:01:00.000Z' })
    await h.action()

    expect(h.get().unreadThreadIds).toEqual({})
  })

  it('migrates a v1 baseline without a false unread and retains latestSeq detection', async () => {
    const legacyKey = 'kun.sidebarActivityCheckpoints.v1'
    window.localStorage.setItem(legacyKey, JSON.stringify({
      initialized: true,
      threads: { 'thread-1': { latestSeq: 1, fallback: '2026-08-20T00:00:00.000Z|idle' } },
      scheduleRuns: {}
    }))
    let listed = thread()
    provider = {
      listThreads: vi.fn(async () => [listed]),
      listThreadsPage: vi.fn(async () => ({ threads: [listed], hasMore: false })),
      getThreadState: vi.fn(async () => ({
        status: 'idle', updatedAt: listed.updatedAt, latestSeq: listed.latestSeq ?? 0,
        latestTurnId: 'turn-2', latestTurnStatus: 'completed'
      }))
    }
    const h = harness()

    await h.action()
    expect(h.get().unreadThreadIds).toEqual({})
    expect(window.localStorage.getItem(SIDEBAR_ACTIVITY_CHECKPOINTS_KEY)).not.toBeNull()

    listed = thread({ latestSeq: 2, updatedAt: '2026-08-20T00:01:00.000Z' })
    await h.action()

    expect(h.get().unreadThreadIds).toEqual({ 'thread-1': 'completed' })
  })

  it('does not advance an activity checkpoint when the state read fails transiently', async () => {
    let listed = thread()
    const getThreadState = vi.fn()
      .mockRejectedValueOnce(new Error('temporary'))
      .mockResolvedValue({
        status: 'idle', updatedAt: '2026-08-20T00:01:00.000Z', latestSeq: 2,
        latestTurnId: 'turn-2', latestTurnStatus: 'completed'
      })
    provider = {
      listThreads: vi.fn(async () => [listed]),
      listThreadsPage: vi.fn(async () => ({ threads: [listed], hasMore: false })),
      getThreadState
    }
    const h = harness()
    await h.action()
    listed = thread({ latestSeq: 2, updatedAt: '2026-08-20T00:01:00.000Z' })

    await h.action()
    expect(h.get().unreadThreadIds).toEqual({})
    await h.action()

    expect(getThreadState).toHaveBeenCalledTimes(2)
    expect(h.get().unreadThreadIds).toEqual({ 'thread-1': 'completed' })
  })

  it('shows and clears awaiting-input state from an unselected thread batch read', async () => {
    const getThreadStates = vi.fn()
      .mockResolvedValueOnce([{
        id: 'thread-1', ok: true,
        state: {
          status: 'idle', updatedAt: '', latestSeq: 2,
          pendingUserInputIds: ['input-1']
        }
      }])
      .mockResolvedValueOnce([{
        id: 'thread-1', ok: true,
        state: {
          status: 'idle', updatedAt: '', latestSeq: 2,
          pendingUserInputIds: []
        }
      }])
    const listed = thread({ status: 'running', latestSeq: 2 })
    provider = {
      listThreads: vi.fn(async () => [listed]),
      listThreadsPage: vi.fn(async () => ({ threads: [listed], hasMore: false })),
      getThreadState: vi.fn(),
      getThreadStates
    }
    const h = harness(thread({ status: 'running', latestSeq: 2 }))

    await h.action()
    expect(h.get().awaitingUserInputThreadIds).toEqual({ 'thread-1': true })

    await h.action()
    expect(h.get().awaitingUserInputThreadIds).toEqual({})
    expect(getThreadStates).toHaveBeenCalledTimes(2)
    expect(provider.getThreadState).not.toHaveBeenCalled()
  })

  it('preserves awaiting-input state when a later batch item is transiently unavailable', async () => {
    const listed = thread({ status: 'running' })
    const getThreadStates = vi.fn()
      .mockResolvedValueOnce([{
        id: listed.id, ok: true,
        state: {
          status: 'idle', updatedAt: listed.updatedAt, latestSeq: 1,
          pendingUserInputIds: ['input-1']
        }
      }])
      .mockResolvedValueOnce([{
        id: listed.id, ok: false,
        error: { code: 'unavailable', message: 'owner restarting' }
      }])
    provider = {
      listThreads: vi.fn(async () => [listed]),
      listThreadsPage: vi.fn(async () => ({ threads: [listed], hasMore: false })),
      getThreadState: vi.fn(),
      getThreadStates
    }
    const h = harness(thread({ status: 'running' }))

    await h.action()
    await h.action()

    expect(h.get().awaitingUserInputThreadIds).toEqual({ 'thread-1': true })
  })

  it('uses one batch for 20 changed conversations and preserves unchanged store identities', async () => {
    let listed = Array.from({ length: 20 }, (_, index) => thread({
      id: `thread-${index}`,
      latestSeq: 1
    }))
    const getThreadStates = vi.fn(async (ids: string[]) => ids.map((id) => ({
      id,
      ok: true as const,
      state: {
        status: 'idle', updatedAt: '2026-08-20T00:01:00.000Z', latestSeq: 2,
        pendingUserInputIds: []
      }
    })))
    provider = {
      listThreads: vi.fn(async () => listed),
      listThreadsPage: vi.fn(async () => ({ threads: listed, hasMore: false })),
      getThreadState: vi.fn(),
      getThreadStates
    }
    const h = harness(listed)
    await h.action()
    listed = listed.map((item) => ({
      ...item,
      latestSeq: 2,
      updatedAt: '2026-08-20T00:01:00.000Z'
    }))

    await h.action()
    const threadsRef = h.get().threads
    const watchRef = h.get().watchTurnCompletion
    const awaitingRef = h.get().awaitingUserInputThreadIds
    const scheduledRef = h.get().scheduledThreadActivities
    await h.action()

    expect(getThreadStates).toHaveBeenCalledTimes(1)
    expect(getThreadStates).toHaveBeenCalledWith(listed.map((item) => item.id))
    expect(provider.getThreadState).not.toHaveBeenCalled()
    expect(h.get().threads).toBe(threadsRef)
    expect(h.get().watchTurnCompletion).toBe(watchRef)
    expect(h.get().awaitingUserInputThreadIds).toBe(awaitingRef)
    expect(h.get().scheduledThreadActivities).toBe(scheduledRef)
  })

  it('limits legacy single-state fallback to four concurrent reads for 20 conversations', async () => {
    let listed = Array.from({ length: 20 }, (_, index) => thread({
      id: `legacy-${index}`,
      latestSeq: 1
    }))
    let active = 0
    let maxActive = 0
    const getThreadState = vi.fn(async () => {
      active += 1
      maxActive = Math.max(maxActive, active)
      await new Promise((resolve) => setTimeout(resolve, 0))
      active -= 1
      return { status: 'idle', updatedAt: '', latestSeq: 2, pendingUserInputIds: [] }
    })
    provider = {
      listThreads: vi.fn(async () => listed),
      listThreadsPage: vi.fn(async () => ({ threads: listed, hasMore: false })),
      getThreadState
    }
    const h = harness(listed)
    await h.action()
    listed = listed.map((item) => ({ ...item, latestSeq: 2 }))

    await h.action()

    expect(getThreadState).toHaveBeenCalledTimes(20)
    expect(maxActive).toBe(4)
  })

  it('projects a bound schedule from pending to running and reports a pre-turn failure', async () => {
    const pending = {
      taskId: 'task-1', threadId: 'thread-1', enabled: true, status: 'idle' as const,
      nextRunAt: '2099-08-20T01:00:00.000Z', lastRunAt: '', updatedAt: '2026-08-20T00:00:00.000Z'
    }
    let scheduleStatus = status([pending])
    ;(window.kunGui.getScheduleStatus as ReturnType<typeof vi.fn>).mockImplementation(async () => scheduleStatus)
    provider = {
      listThreads: vi.fn(async () => [thread()]),
      listThreadsPage: vi.fn(async () => ({ threads: [thread()], hasMore: false })),
      getThreadState: vi.fn(async () => ({ status: 'idle', updatedAt: '', latestSeq: 1 }))
    }
    const h = harness()

    await h.action()
    expect(h.get().scheduledThreadActivities['thread-1']).toMatchObject({ state: 'scheduled', taskCount: 1 })

    scheduleStatus = status([{ ...pending, status: 'running' }])
    await h.action()
    expect(h.get().scheduledThreadActivities['thread-1']?.state).toBe('running')

    scheduleStatus = status([{
      ...pending, enabled: false, status: 'error', nextRunAt: '',
      lastRunAt: '2026-08-20T00:02:00.000Z', updatedAt: '2026-08-20T00:02:00.000Z'
    }])
    await h.action()
    expect(h.get().scheduledThreadActivities).toEqual({})
    expect(h.get().unreadThreadIds).toEqual({ 'thread-1': 'failed' })
  })

  it('hydrates one unknown pushed thread without refreshing the full list', async () => {
    const pushed = thread({ id: 'thread-new', latestSeq: 4 })
    provider = {
      listThreads: vi.fn(), listThreadsPage: vi.fn(),
      getThreadSummary: vi.fn(async () => pushed),
      getThreadState: vi.fn(async () => ({
        status: 'running', updatedAt: pushed.updatedAt, latestSeq: 4,
        latestTurnId: 'turn-new', pendingUserInputIds: []
      }))
    }
    const h = harness([])

    await h.action({ threadIds: ['thread-new'], includeSchedule: false })

    expect(provider.listThreadsPage).not.toHaveBeenCalled()
    expect(provider.getThreadSummary).toHaveBeenCalledWith('thread-new')
    expect(h.get().threads).toEqual([expect.objectContaining({
      id: 'thread-new', status: 'running', latestTurnId: 'turn-new'
    })])
    expect(h.get().refreshThreads).not.toHaveBeenCalled()
  })

  it('removes a pushed deleted thread without a list request', async () => {
    provider = { listThreads: vi.fn(), listThreadsPage: vi.fn(), getThreadState: vi.fn() }
    const h = harness(thread())

    await h.action({ deletedThreadIds: ['thread-1'], includeSchedule: false })

    expect(h.get().threads).toEqual([])
    expect(provider.listThreadsPage).not.toHaveBeenCalled()
    expect(h.get().refreshThreads).not.toHaveBeenCalled()
  })

  it('aggregates multiple schedules without letting queued work look running', () => {
    const activities = scheduledThreadActivities([
      {
        taskId: 'one', threadId: 'thread-1', enabled: true, status: 'queued',
        nextRunAt: '2099-08-20T02:00:00.000Z', lastRunAt: '', updatedAt: ''
      },
      {
        taskId: 'two', threadId: 'thread-1', enabled: true, status: 'idle',
        nextRunAt: '2099-08-20T01:00:00.000Z', lastRunAt: '', updatedAt: ''
      }
    ], Date.parse('2099-08-20T00:00:00.000Z'))

    expect(activities['thread-1']).toEqual({
      state: 'scheduled', taskCount: 2, nextRunAt: '2099-08-20T01:00:00.000Z', queued: true
    })
  })
})
