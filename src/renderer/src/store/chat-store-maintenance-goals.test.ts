import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChatBlock } from '../agent/types'
import { clearDesignChatHistoryMutationsForTests } from '../design/design-chat-transcript'

const registryMock = vi.hoisted(() => ({
  getProvider: vi.fn()
}))

vi.mock('../agent/registry', () => ({
  getProvider: registryMock.getProvider
}))

import {
  createMaintenanceHarness,
  maintenanceDeferred as deferred,
  maintenanceTestGoal as goal,
  maintenanceTestThread as thread
} from './chat-store-maintenance-test-support'

const buildHarness = (options?: Parameters<typeof createMaintenanceHarness>[1]) =>
  createMaintenanceHarness(registryMock.getProvider, options)

afterEach(() => {
  clearDesignChatHistoryMutationsForTests()
  vi.unstubAllGlobals()
})
describe('chat-store-maintenance-actions goal actions', () => {
  beforeEach(() => {
    registryMock.getProvider.mockReset()
  })

  it('sets a goal on the active thread, syncs snapshots, and starts the goal turn', async () => {
    const { actions, provider, refreshThreads, sendMessage, state } = buildHarness()

    const result = await actions.setActiveThreadGoal('  ship goal mode  ')

    expect(result).toBe(true)
    expect(provider.setThreadGoal).toHaveBeenCalledWith('thr_existing', {
      objective: 'ship goal mode',
      status: 'active'
    })
    expect(state.activeThreadGoal).toMatchObject({
      threadId: 'thr_existing',
      objective: 'ship goal mode',
      status: 'active'
    })
    expect(state.threads[0]?.goal).toMatchObject({
      threadId: 'thr_existing',
      objective: 'ship goal mode',
      status: 'active'
    })
    expect(refreshThreads).toHaveBeenCalledTimes(1)
    expect(sendMessage).toHaveBeenCalledWith(
      'ship goal mode',
      'agent',
      expect.objectContaining({
        displayText: expect.stringContaining('ship goal mode')
      })
    )
  })

  it('creates a thread before setting the first goal when no thread is active', async () => {
    const { actions, createThread, provider, sendMessage, state } = buildHarness({
      activeThreadId: null
    })

    const result = await actions.setActiveThreadGoal('ship goal mode')

    expect(result).toBe(true)
    expect(createThread).toHaveBeenCalledTimes(1)
    expect(provider.setThreadGoal).toHaveBeenCalledWith('thr_created', {
      objective: 'ship goal mode',
      status: 'active'
    })
    expect(createThread.mock.invocationCallOrder[0]).toBeLessThan(
      provider.setThreadGoal.mock.invocationCallOrder[0]
    )
    expect(state.activeThreadId).toBe('thr_created')
    expect(state.activeThreadGoal?.threadId).toBe('thr_created')
    expect(state.threads[0]?.goal?.objective).toBe('ship goal mode')
    expect(sendMessage).toHaveBeenCalledWith(
      'ship goal mode',
      'agent',
      expect.objectContaining({
        displayText: expect.stringContaining('ship goal mode')
      })
    )
  })

  it('does not call goal APIs when a new thread cannot be created', async () => {
    const { actions, createThread, provider, sendMessage, state } = buildHarness({
      activeThreadId: null,
      createThreadSucceeds: false
    })

    const result = await actions.setActiveThreadGoal('ship goal mode')

    expect(result).toBe(false)
    expect(createThread).toHaveBeenCalledTimes(1)
    expect(provider.setThreadGoal).not.toHaveBeenCalled()
    expect(sendMessage).not.toHaveBeenCalled()
    expect(state.activeThreadGoal).toBeNull()
  })

  it('updates active goal status and keeps the thread snapshot in sync', async () => {
    const initialGoal = goal('thr_existing', 'finish testing', 'active')
    const { actions, provider, refreshThreads, state } = buildHarness({ initialGoal })

    const result = await actions.setActiveThreadGoalStatus('paused')

    expect(result).toBe(true)
    expect(provider.setThreadGoal).toHaveBeenCalledWith('thr_existing', { status: 'paused' })
    expect(state.activeThreadGoal).toMatchObject({
      threadId: 'thr_existing',
      objective: 'finish testing',
      status: 'paused'
    })
    expect(state.threads[0]?.goal).toMatchObject({
      threadId: 'thr_existing',
      objective: 'finish testing',
      status: 'paused'
    })
    expect(refreshThreads).toHaveBeenCalledTimes(1)
  })

  it('clears the active goal and removes it from the thread snapshot', async () => {
    const initialGoal = goal('thr_existing', 'finish testing', 'active')
    const { actions, provider, refreshThreads, state } = buildHarness({ initialGoal })

    const result = await actions.clearActiveThreadGoal()

    expect(result).toBe(true)
    expect(provider.clearThreadGoal).toHaveBeenCalledWith('thr_existing')
    expect(state.activeThreadGoal).toBeNull()
    expect(state.threads[0]?.goal).toBeNull()
    expect(refreshThreads).toHaveBeenCalledTimes(1)
  })

  it('restores a pending approval with retry feedback when the protected app prompt is cancelled', async () => {
    const { actions, provider, state } = buildHarness()
    provider.submitApprovalDecision.mockResolvedValueOnce('cancelled')
    state.blocks = [{
      kind: 'approval',
      id: 'approval-cancelled',
      approvalId: 'appr_cancelled',
      summary: 'Approve command',
      status: 'pending'
    }]

    await actions.resolveApproval('approval-cancelled', 'allow')

    expect(provider.submitApprovalDecision).toHaveBeenCalledWith(
      'appr_cancelled',
      'allow',
      true
    )
    expect(state.blocks[0]).toMatchObject({
      status: 'pending',
      errorMessage: 'Confirmation cancelled. This action is still waiting for your decision.'
    })
  })

  it('does not overwrite an SSE-expired approval when submission resolves later', async () => {
    const submission = deferred<'submitted' | 'cancelled'>()
    const { actions, provider, state } = buildHarness()
    provider.submitApprovalDecision.mockReturnValueOnce(submission.promise)
    state.blocks = [{
      kind: 'approval',
      id: 'approval-expired',
      approvalId: 'appr_expired',
      summary: 'Approve command',
      status: 'pending'
    }]

    const resolving = actions.resolveApproval('approval-expired', 'allow')
    await vi.waitFor(() => expect(state.blocks[0]).toMatchObject({ status: 'submitting' }))

    state.blocks = state.blocks.map((block) =>
      block.id === 'approval-expired' && block.kind === 'approval'
        ? {
            ...block,
            status: 'expired',
            errorMessage: 'turn aborted while awaiting approval'
          }
        : block
    )
    submission.resolve('submitted')
    await resolving

    expect(state.blocks[0]).toMatchObject({
      status: 'expired',
      errorMessage: 'turn aborted while awaiting approval'
    })
  })

  it('settles local runtime work only after the backend interrupt resolves', async () => {
    const { actions, provider, recoverActiveTurn, refreshThreads, state } = buildHarness()
    const blocks: ChatBlock[] = [
      { kind: 'user', id: 'user-1', text: 'run command' },
      {
        kind: 'tool',
        id: 'tool-1',
        summary: 'Running command',
        status: 'running',
        toolKind: 'command_execution'
      },
      {
        kind: 'approval',
        id: 'approval-1',
        approvalId: 'approval-1',
        summary: 'Approve command',
        status: 'pending'
      },
      {
        kind: 'user_input',
        id: 'input-1',
        requestId: 'input-1',
        questions: [],
        status: 'pending'
      }
    ]
    Object.assign(state, {
      blocks,
      busy: true,
      currentTurnId: 'turn-1',
      currentTurnOrchestration: 'graph',
      currentTurnUserId: 'user-1',
      liveAssistant: 'partial answer',
      liveReasoning: '',
      queuedMessages: [{ id: 'q-followup', text: 'send later', deliveryState: 'pending' }],
      watchTurnCompletion: { thr_existing: true },
      unreadThreadIds: { thr_existing: true },
      threads: [{ ...thread('thr_existing'), status: 'running', latestTurnStatus: 'running' as const }],
      turnStartedAtByUserId: { 'user-1': Date.now() - 1000 },
      turnDurationByUserId: {},
      turnReasoningFirstAtByUserId: {},
      turnReasoningLastAtByUserId: {}
    })
    let busyWhenBackendCalled: boolean | null = null
    provider.interruptTurn.mockImplementation(async () => {
      busyWhenBackendCalled = state.busy
    })

    await actions.interrupt()

    expect(provider.interruptTurn).toHaveBeenCalledWith('thr_existing', 'turn-1', { discard: false })
    expect(busyWhenBackendCalled).toBe(true)
    expect(state.lastSettledTurnId).toBe('thr_existing:turn-1')
    expect(state.busy).toBe(false)
    expect(state.currentTurnId).toBeNull()
    expect(state.currentTurnOrchestration).toBeNull()
    expect(state.currentTurnUserId).toBeNull()
    expect(state.liveAssistant).toBe('')
    expect(state.blocks.map((block) => ('status' in block ? block.status : block.kind))).toEqual([
      'user',
      'error',
      'error',
      'cancelled',
      'assistant'
    ])
    expect(refreshThreads).toHaveBeenCalledTimes(1)
    expect(state.queuedMessages).toEqual([
      expect.objectContaining({ id: 'q-followup', deliveryState: 'paused' })
    ])
    expect(state.watchTurnCompletion).toEqual({})
    expect(state.unreadThreadIds).toEqual({})
    expect(state.threads[0]).toMatchObject({ status: 'idle', latestTurnStatus: 'aborted' })
    expect(recoverActiveTurn).toHaveBeenCalledTimes(1)
  })

  it('keeps the turn active when the backend interrupt fails', async () => {
    ;(globalThis as { window?: unknown }).window = {
      kunGui: {
        logError: vi.fn(async () => undefined)
      }
    }
    try {
      const { actions, provider, recoverActiveTurn, state } = buildHarness()
      Object.assign(state, {
        blocks: [{ kind: 'user', id: 'user-1', text: 'run command' }],
        busy: true,
        currentTurnId: 'turn-1',
        currentTurnUserId: 'user-1',
        liveAssistant: '',
        liveReasoning: '',
        queuedMessages: [],
        turnStartedAtByUserId: {},
        turnDurationByUserId: {},
        turnReasoningFirstAtByUserId: {},
        turnReasoningLastAtByUserId: {}
      })
      provider.interruptTurn.mockRejectedValueOnce(new Error('runtime timeout'))

      await actions.interrupt()

      expect(state.busy).toBe(true)
      expect(state.currentTurnId).toBe('turn-1')
      expect(state.turnStop?.phase).toBe('unconfirmed')
      expect(state.error).toBe('runtime timeout')
      expect(recoverActiveTurn).not.toHaveBeenCalled()
    } finally {
      delete (globalThis as { window?: unknown }).window
    }
  })
})

describe('chat-store-maintenance-actions workspace rollback', () => {
  beforeEach(() => {
    registryMock.getProvider.mockReset()
  })

  it('restores the workspace checkpoint without rewinding or resending the conversation', async () => {
    const previousWindow = globalThis.window
    const restoreGitCheckpoint = vi.fn(async () => ({
      ok: true,
      checkpointId: 'gcp_1',
      repositoryRoot: '/workspace/deepseek-gui',
      head: 'abc123',
      currentBranch: 'develop',
      rescueCheckpointId: 'gcp_rescue'
    }))
    ;(globalThis as { window?: unknown }).window = {
      confirm: vi.fn(() => true),
      kunGui: {
        restoreGitCheckpoint
      }
    }
    try {
      const { actions, provider, sendMessage, state } = buildHarness()
      state.blocks = [
        { kind: 'user', id: 'user_1', turnId: 'turn_1', text: 'question', meta: { workspaceCheckpointId: 'gcp_1' } },
        { kind: 'assistant', id: 'assistant_1', turnId: 'turn_1', text: 'answer' }
      ]

      await actions.rollbackWorkspaceToCheckpoint(' gcp_1 ')

      expect(restoreGitCheckpoint).toHaveBeenCalledWith({
        checkpointId: 'gcp_1',
        expectedThreadId: 'thr_existing',
        expectedWorkspaceRoot: '/workspace/deepseek-gui'
      })
      expect(provider.rewindThread).not.toHaveBeenCalled()
      expect(sendMessage).not.toHaveBeenCalled()
      expect(state.blocks).toHaveLength(2)
      expect(state.error).toBeNull()
    } finally {
      ;(globalThis as { window?: unknown }).window = previousWindow
    }
  })

  it('validates restore against the thread workspace when the global picker points elsewhere', async () => {
    const previousWindow = globalThis.window
    const restoreGitCheckpoint = vi.fn(async () => ({
      ok: true,
      checkpointId: 'gcp_1',
      repositoryRoot: '/workspace/deepseek-gui',
      head: 'abc123',
      currentBranch: 'develop',
      rescueCheckpointId: 'gcp_rescue'
    }))
    ;(globalThis as { window?: unknown }).window = {
      confirm: vi.fn(() => true),
      kunGui: {
        restoreGitCheckpoint
      }
    }
    try {
      const { actions, state } = buildHarness()
      state.workspaceRoot = '/workspace/kun-ui-extend'
      state.blocks = [
        { kind: 'user', id: 'user_1', turnId: 'turn_1', text: 'question', meta: { workspaceCheckpointId: 'gcp_1' } },
        { kind: 'assistant', id: 'assistant_1', turnId: 'turn_1', text: 'answer' }
      ]

      await actions.rollbackWorkspaceToCheckpoint('gcp_1')

      expect(restoreGitCheckpoint).toHaveBeenCalledWith({
        checkpointId: 'gcp_1',
        expectedThreadId: 'thr_existing',
        expectedWorkspaceRoot: '/workspace/deepseek-gui'
      })
      expect(state.error).toBeNull()
    } finally {
      ;(globalThis as { window?: unknown }).window = previousWindow
    }
  })

  it('uses a checkpoint-specific error when rollback has no checkpoint id', async () => {
    const previousWindow = globalThis.window
    const restoreGitCheckpoint = vi.fn(async () => ({
      ok: true,
      checkpointId: 'gcp_1',
      repositoryRoot: '/workspace/deepseek-gui',
      head: 'abc123',
      currentBranch: 'develop',
      rescueCheckpointId: null
    }))
    ;(globalThis as { window?: unknown }).window = {
      confirm: vi.fn(() => true),
      kunGui: {
        restoreGitCheckpoint
      }
    }
    try {
      const { actions, state } = buildHarness()

      await actions.rollbackWorkspaceToCheckpoint('   ')

      expect(restoreGitCheckpoint).not.toHaveBeenCalled()
      expect(state.error).toBe('This turn has no file-change checkpoint to roll back.')
    } finally {
      ;(globalThis as { window?: unknown }).window = previousWindow
    }
  })

  it('short-circuits without restoring when busy flips after the confirm dialog resolves', async () => {
    const previousWindow = globalThis.window
    const restoreGitCheckpoint = vi.fn(async () => ({
      ok: true,
      checkpointId: 'gcp_1',
      repositoryRoot: '/workspace/deepseek-gui',
      head: 'abc123',
      currentBranch: 'develop',
      rescueCheckpointId: 'gcp_rescue'
    }))
    const { actions, state } = buildHarness()
    let confirmCalls = 0
    ;(globalThis as { window?: unknown }).window = {
      confirm: vi.fn(() => {
        confirmCalls += 1
        // Simulate the user typing+sending a new turn while the confirm
        // dialog is still open: by the time confirm() resolves, the store
        // is busy again. The action must NOT proceed to git reset --hard.
        state.busy = true
        return true
      }),
      kunGui: {
        restoreGitCheckpoint
      }
    }
    try {
      state.blocks = [
        { kind: 'user', id: 'user_1', turnId: 'turn_1', text: 'question', meta: { workspaceCheckpointId: 'gcp_1' } },
        { kind: 'assistant', id: 'assistant_1', turnId: 'turn_1', text: 'answer' }
      ]
      state.busy = false

      await actions.rollbackWorkspaceToCheckpoint('gcp_1')

      expect(confirmCalls).toBe(1)
      expect(restoreGitCheckpoint).not.toHaveBeenCalled()
      expect(state.error).toBe('Cannot roll back the workspace while the agent is running.')
    } finally {
      ;(globalThis as { window?: unknown }).window = previousWindow
    }
  })

  it('surfaces the rescue checkpoint id after a successful restore', async () => {
    const previousWindow = globalThis.window
    const previousConsoleInfo = console.info
    const restoreGitCheckpoint = vi.fn(async () => ({
      ok: true,
      checkpointId: 'gcp_1',
      repositoryRoot: '/workspace/deepseek-gui',
      head: 'abc123',
      currentBranch: 'develop',
      rescueCheckpointId: 'gcp_rescue_xyz'
    }))
    ;(globalThis as { window?: unknown }).window = {
      confirm: vi.fn(() => true),
      kunGui: {
        restoreGitCheckpoint
      }
    }
    const consoleInfo = vi.fn()
    console.info = consoleInfo
    try {
      const { actions, state } = buildHarness()
      state.blocks = [
        { kind: 'user', id: 'user_1', turnId: 'turn_1', text: 'question', meta: { workspaceCheckpointId: 'gcp_1' } },
        { kind: 'assistant', id: 'assistant_1', turnId: 'turn_1', text: 'answer' }
      ]

      await actions.rollbackWorkspaceToCheckpoint('gcp_1')

      expect(restoreGitCheckpoint).toHaveBeenCalledWith({
        checkpointId: 'gcp_1',
        expectedThreadId: 'thr_existing',
        expectedWorkspaceRoot: '/workspace/deepseek-gui'
      })
      expect(consoleInfo).toHaveBeenCalledTimes(1)
      const logArgs = consoleInfo.mock.calls[0]
      expect(logArgs[0]).toBe('[rollback] rescue checkpoint:')
      expect(logArgs[1]).toBe('gcp_rescue_xyz')
      expect(logArgs[2]).toBe('workspace:')
      expect(logArgs[4]).toBe('thread:')
      expect(logArgs[5]).toBe('thr_existing')
      expect(state.error).toBeNull()
    } finally {
      console.info = previousConsoleInfo
      ;(globalThis as { window?: unknown }).window = previousWindow
    }
  })
})

