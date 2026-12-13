import { ROOM_GOAL_MAX_NO_PROGRESS_TOOLS, ROOM_GOAL_MAX_TIME_SECONDS, ROOM_GOAL_MAX_TOKENS } from './goal-execution-budget.js'
import { describe, expect, it, vi } from 'vitest'
import { InMemoryThreadStore } from '../adapters/in-memory-thread-store.js'
import { createThreadRecord } from '../domain/thread.js'
import { createTurnRecord } from '../domain/turn.js'
import { makeToolResultItem } from '../domain/item.js'
import type { RuntimeEventRecorder } from '../services/runtime-event-recorder.js'
import type { TurnService } from '../services/turn-service.js'
import { GoalTurnCoordinator } from './goal-turn-coordinator.js'
import { bindRoomContinuationDispatcher } from '../rooms/room-continuation-dispatch.js'

const threadId = 'thread_goal_turn_coordinator'
const turnId = 'turn_goal_turn_coordinator'

function activeThread() {
  const createdAt = '2026-07-11T00:00:00.000Z'
  return {
    ...createThreadRecord({
      id: threadId,
      title: 'goal',
      workspace: '/workspace',
      model: 'model',
      createdAt,
      goal: {
        threadId,
        objective: 'finish the work',
        status: 'active' as const,
        tokenBudget: 10,
        tokensUsed: 0,
        timeUsedSeconds: 0,
        createdAt,
        updatedAt: createdAt
      }
    }),
    turns: [createTurnRecord({
      id: turnId,
      threadId,
      prompt: 'work',
      clientSurface: 'tui',
      status: 'completed',
      createdAt
    })]
  }
}

function harness() {
  const threadStore = new InMemoryThreadStore()
  const eventDrafts: Array<{ kind?: string; goal?: { status?: string; tokensUsed?: number; timeUsedSeconds?: number } }> = []
  const events = {
    record: vi.fn(async (draft: typeof eventDrafts[number]) => {
      eventDrafts.push(draft)
      return draft
    })
  } as unknown as Pick<RuntimeEventRecorder, 'record'>
  let nowMs = 1_000
  let nowSequence = 0
  const timers: Array<{ fn: () => void; cancelled: boolean }> = []
  const startTurn = vi.fn(async () => ({
    threadId,
    turnId: 'turn_resumed',
    userMessageItemId: 'item_resumed'
  }))
  const runTurn = vi.fn(async () => 'completed' as const)
  const finishTurn = vi.fn(async () => ({ kind: 'settled', status: 'failed' as const }))
  const coordinator = new GoalTurnCoordinator({
    threadStore,
    turns: { startTurn, finishTurn } as unknown as Pick<TurnService, 'startTurn' | 'finishTurn'>,
    events,
    nowIso: () => `2026-07-11T00:00:0${nowSequence++}.000Z`,
    nowMs: () => nowMs,
    runTurn,
    goalResume: {
      setTimer: (fn) => {
        const timer = { fn, cancelled: false }
        timers.push(timer)
        return { cancel: () => { timer.cancelled = true } }
      }
    }
  })
  return {
    coordinator,
    threadStore,
    eventDrafts,
    timers,
    startTurn,
    runTurn,
    finishTurn,
    setNowMs: (value: number) => { nowMs = value }
  }
}

describe('GoalTurnCoordinator', () => {
  it('accounts elapsed time after the durable terminal outcome', async () => {
    const h = harness()
    await h.threadStore.upsert(activeThread())
    const timer = await h.coordinator.begin(threadId)
    h.setNowMs(4_500)

    await h.coordinator.afterTerminal({
      threadId,
      turnId,
      finalStatus: 'aborted',
      timer
    })

    expect((await h.threadStore.get(threadId))?.goal?.timeUsedSeconds).toBe(3)
    expect(h.eventDrafts).toEqual([
      expect.objectContaining({ kind: 'goal_updated', goal: expect.objectContaining({ timeUsedSeconds: 3 }) })
    ])
    expect(h.timers.filter((entry) => !entry.cancelled)).toHaveLength(0)
  })

  it('exposes only the uncharged active slice after a suspension', async () => {
    const h = harness()
    await h.threadStore.upsert(activeThread())
    const first = await h.coordinator.begin(threadId)
    h.setNowMs(5_000)
    await h.coordinator.afterSuspended(threadId, first)
    const goal = (await h.threadStore.get(threadId))!.goal!
    expect(goal.timeUsedSeconds).toBe(4)
    expect(h.coordinator.activeElapsedSeconds(threadId, goal)).toBeUndefined()
    await h.coordinator.begin(threadId)
    h.setNowMs(6_000)
    expect(h.coordinator.activeElapsedSeconds(threadId, goal)).toBe(1)
  })

  it('parks interactive waits without exhausting the active-time budget, including overlapping gates', async () => {
    const h = harness(), initial = activeThread()
    await h.threadStore.upsert({ ...initial, roomContext: { roomId: 'room', memberId: 'member', kind: 'conversation',
      blockedToolNames: [], blockedProviderIds: [], blockedSkillIds: [] } })
    const timer = await h.coordinator.begin(threadId)
    h.setNowMs(2_000)
    const approvalAnswered = h.coordinator.pauseForUser(threadId)
    const inputAnswered = h.coordinator.pauseForUser(threadId)
    h.setNowMs(7_202_000)
    approvalAnswered()
    expect(h.coordinator.activeElapsedSeconds(threadId, initial.goal!)).toBe(1)
    h.setNowMs(7_203_000)
    inputAnswered()
    inputAnswered() // settling a gate twice must not unpark another interval
    h.setNowMs(7_204_000)
    await h.coordinator.afterTerminal({ threadId, turnId, finalStatus: 'aborted', timer })
    expect((await h.threadStore.get(threadId))?.goal).toMatchObject({ timeUsedSeconds: 2, status: 'active' })
  })

  it('does not charge elapsed time to a goal replaced during the turn', async () => {
    const h = harness()
    const thread = activeThread()
    await h.threadStore.upsert(thread)
    const timer = await h.coordinator.begin(threadId)
    await h.threadStore.upsert({
      ...thread,
      goal: thread.goal ? { ...thread.goal, objective: 'replacement goal' } : undefined
    })
    h.setNowMs(8_000)

    await h.coordinator.afterTerminal({
      threadId,
      turnId,
      finalStatus: 'aborted',
      timer
    })

    expect((await h.threadStore.get(threadId))?.goal).toMatchObject({
      objective: 'replacement goal',
      timeUsedSeconds: 0
    })
    expect(h.eventDrafts).toEqual([])
  })

  it('accounts a graceful suspension slice without scheduling terminal resume', async () => {
    const h = harness()
    await h.threadStore.upsert(activeThread())
    const timer = await h.coordinator.begin(threadId)
    h.setNowMs(5_900)

    await h.coordinator.afterSuspended(threadId, timer)

    expect((await h.threadStore.get(threadId))?.goal?.timeUsedSeconds).toBe(4)
    expect(h.eventDrafts).toEqual([
      expect.objectContaining({
        kind: 'goal_updated',
        goal: expect.objectContaining({ timeUsedSeconds: 4 })
      })
    ])
    expect(h.timers.filter((entry) => !entry.cancelled)).toHaveLength(0)
  })

  it('records token usage and moves an exhausted active goal to usageLimited', async () => {
    const h = harness()
    await h.threadStore.upsert(activeThread())

    await h.coordinator.recordUsage(threadId, 6.9)
    await h.coordinator.recordUsage(threadId, 4)

    expect((await h.threadStore.get(threadId))?.goal).toMatchObject({
      tokensUsed: 10,
      status: 'usageLimited'
    })
    expect(h.eventDrafts.map((event) => event.goal?.status)).toEqual(['active', 'usageLimited'])
  })

  it('auto-resumes active goals in private room conversations', async () => {
    const h = harness()
    await h.threadStore.upsert({ ...activeThread(), relation: 'side', roomContext: {
      roomId: 'room-one', memberId: 'member-one', participantAgentId: 'agent-one',
      kind: 'conversation', blockedToolNames: [], blockedProviderIds: [], blockedSkillIds: []
    } })
    h.coordinator.noteToolExecuted(turnId, 'write', {
      item: makeToolResultItem({ id: 'room-progress', threadId, turnId, callId: 'room-call', toolName: 'write', output: {} }),
      approved: true
    })
    await h.coordinator.afterTerminal({ threadId, turnId, finalStatus: 'completed', timer: null })
    expect(h.timers.filter((entry) => !entry.cancelled)).toHaveLength(1)
    const dispatch = vi.fn(async () => 'queued' as const)
    const unbind = bindRoomContinuationDispatcher(h.threadStore, dispatch)
    h.timers.find((entry) => !entry.cancelled)?.fn()
    await vi.waitFor(() => expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
      threadId, sourceTurnId: turnId, kind: 'goal'
    })))
    expect(h.startTurn).not.toHaveBeenCalled()
    expect(h.runTurn).not.toHaveBeenCalled()
    unbind()
  })

  it('does not execute or settle stale work after a goal is replaced', async () => {
    const h = harness()
    const thread = activeThread()
    await h.threadStore.upsert(thread)
    const timer = await h.coordinator.begin(threadId)
    expect(timer).not.toBeNull()
    await h.threadStore.upsert({ ...thread, goal: { ...thread.goal!, objective: 'New objective' } })
    await h.coordinator.recordUsage(threadId, 10)
    expect((await h.threadStore.get(threadId))?.goal?.tokensUsed).toBe(0)
    expect(await h.coordinator.checkProgressBudget(threadId, turnId, timer!.revision)).toBe(false)
    h.coordinator.suppressResume(turnId, 'stalled')
    await h.coordinator.afterTerminal({ threadId, turnId, finalStatus: 'completed', timer })
    expect((await h.threadStore.get(threadId))?.goal?.status).toBe('active')
    expect(h.timers).toHaveLength(0)
  })

  it('honors a user stop recorded during resume backoff', async () => {
    const h = harness()
    const thread = activeThread()
    await h.threadStore.upsert(thread)
    await h.coordinator.afterTerminal({ threadId, turnId, finalStatus: 'completed', timer: null })
    expect(h.timers).toHaveLength(1)
    await h.threadStore.upsert({ ...thread, queueControl: {
      reason: 'user_stop', sourceTurnId: turnId, pausedAt: '2026-07-11T00:00:01.000Z'
    } })
    h.timers[0]!.fn()
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(h.startTurn).not.toHaveBeenCalled()
  })

  it('consumes progress and deliberate-stop state before cleanup', async () => {
    const progressing = harness()
    await progressing.threadStore.upsert(activeThread())
    progressing.coordinator.noteToolExecuted(turnId, 'write', {
      item: makeToolResultItem({
        id: 'item_success', threadId, turnId, callId: 'call_success', toolName: 'write', output: {}
      }),
      approved: true
    })
    await progressing.coordinator.afterTerminal({
      threadId,
      turnId,
      finalStatus: 'completed',
      timer: null
    })
    expect(progressing.timers.filter((entry) => !entry.cancelled)).toHaveLength(1)
    progressing.timers.find((entry) => !entry.cancelled)?.fn()
    await vi.waitFor(() => {
      expect(progressing.startTurn).toHaveBeenCalledWith(expect.objectContaining({
        threadId,
        request: expect.objectContaining({ clientSurface: 'tui' })
      }), { expectedGoalRevision: expect.stringMatching(/^goal-v1:/) })
    })

    const suppressed = harness()
    await suppressed.threadStore.upsert(activeThread())
    suppressed.coordinator.suppressResume(turnId)
    await suppressed.coordinator.afterTerminal({
      threadId,
      turnId,
      finalStatus: 'completed',
      timer: null
    })
    expect(suppressed.timers.filter((entry) => !entry.cancelled)).toHaveLength(0)
  })

  it('does not count failed tool results or goal bookkeeping as progress', () => {
    const h = harness()
    h.coordinator.noteToolExecuted(turnId, 'write', {
      item: makeToolResultItem({
        id: 'item_failed', threadId, turnId, callId: 'call_failed', toolName: 'write',
        output: { error: 'failed' }, isError: true
      }),
      approved: false
    })
    h.coordinator.noteToolExecuted(turnId, 'get_goal', {
      item: makeToolResultItem({
        id: 'item_goal', threadId, turnId, callId: 'call_goal', toolName: 'get_goal', output: {}
      }),
      approved: true
    })
    expect(h.coordinator.hasMadeProgress(turnId)).toBe(false)
  })

  it('resumes a restarted goal only while the same failed turn remains latest', async () => {
    const h = harness()
    const failed = activeThread()
    failed.turns = [{ ...failed.turns[0]!, status: 'failed' }]
    await h.threadStore.upsert(failed)

    await expect(h.coordinator.resumeInterruptedGoals([{ threadId, turnId }])).resolves.toBe(1)
    expect(h.startTurn).toHaveBeenCalledOnce()
    expect(h.startTurn).toHaveBeenCalledWith(
      expect.objectContaining({ threadId }),
      { expectedLatestFailedTurnId: turnId, expectedGoalRevision: expect.stringMatching(/^goal-v1:/) }
    )

    const raced = harness()
    await raced.threadStore.upsert(failed)
    const originalGet = raced.threadStore.get.bind(raced.threadStore)
    let reads = 0
    vi.spyOn(raced.threadStore, 'get').mockImplementation(async (id) => {
      const current = await originalGet(id)
      reads += 1
      if (reads === 1 || !current) return current
      return {
        ...current,
        turns: [...current.turns, createTurnRecord({
          id: 'turn_newer',
          threadId,
          prompt: 'new work',
          status: 'completed'
        })]
      }
    })

    await expect(raced.coordinator.resumeInterruptedGoals([{ threadId, turnId }])).resolves.toBe(0)
    expect(raced.startTurn).not.toHaveBeenCalled()
  })
  it('blocks a private goal after successful tools produce no outcome evidence', async () => {
    const h = harness()
    await h.threadStore.upsert({ ...activeThread(), roomContext: {
      roomId: 'room', memberId: 'member', kind: 'conversation',
      blockedToolNames: [], blockedProviderIds: [], blockedSkillIds: []
    } })
    for (let i = 0; i < ROOM_GOAL_MAX_NO_PROGRESS_TOOLS; i++) {
      h.coordinator.noteToolExecuted(turnId, i % 2 ? 'read' : 'exec_command', {
        item: makeToolResultItem({ id: `result-${i}`, threadId, turnId, callId: `call-${i}`,
          toolName: i % 2 ? 'read' : 'exec_command', output: { success: true, exitCode: 0 } }), approved: true
      })
    }
    expect(h.coordinator.hasMadeProgress(turnId)).toBe(false)
    expect(await h.coordinator.checkProgressBudget(threadId, turnId)).toBe(false)
    expect((await h.threadStore.get(threadId))?.goal?.status).toBe('blocked')
    await h.coordinator.afterTerminal({ threadId, turnId, finalStatus: 'completed', timer: null })
    expect(h.timers.filter((entry) => !entry.cancelled)).toHaveLength(0)
  })

  it('enforces private goal token and active-time ceilings even with no configured token limit', async () => {
    const roomContext = { roomId: 'room', memberId: 'member', kind: 'conversation' as const,
      blockedToolNames: [], blockedProviderIds: [], blockedSkillIds: [] }
    const h = harness(), initial = activeThread()
    await h.threadStore.upsert({ ...initial, roomContext, goal: { ...initial.goal!, tokenBudget: null } })
    await h.coordinator.recordUsage(threadId, ROOM_GOAL_MAX_TOKENS)
    expect((await h.threadStore.get(threadId))?.goal?.status).toBe('usageLimited')

    const timed = harness()
    await timed.threadStore.upsert({ ...initial, roomContext, goal: { ...initial.goal!, tokenBudget: null } })
    const timer = await timed.coordinator.begin(threadId)
    timed.setNowMs(1_000 + ROOM_GOAL_MAX_TIME_SECONDS * 1_000)
    await timed.coordinator.afterTerminal({ threadId, turnId, finalStatus: 'completed', timer })
    expect((await timed.threadStore.get(threadId))?.goal?.status).toBe('budgetLimited')
    expect(timed.timers.filter((entry) => !entry.cancelled)).toHaveLength(0)
  })

})

describe('goal restart with queued inputs', () => {
  it('selects the executed goal source and preserves its surface ahead of B/C', async () => {
    const h = harness()
    const thread = activeThread()
    thread.turns[0]!.status = 'failed'
    thread.turns.push(...['B', 'C'].map((id) => createTurnRecord({ id, threadId, prompt: id, status: 'queued', clientSurface: 'gui' })))
    await h.threadStore.upsert({ ...thread, status: 'running', queueControl: {
      reason: 'restart_recovery', sourceTurnId: turnId, pausedAt: '2026-07-11T00:00:00.000Z'
    } })
    expect(await h.coordinator.resumeInterruptedGoals([{ threadId, turnId }])).toBe(1)
    expect(h.startTurn).toHaveBeenCalledWith(expect.objectContaining({ request: expect.objectContaining({ clientSurface: 'tui' }) }),
      { expectedLatestFailedTurnId: turnId, expectedGoalRevision: expect.stringMatching(/^goal-v1:/) })
    h.coordinator.shutdown()
  })

  it('defers goal auto-resume when the execution lease is transiently busy', async () => {
    const { ThreadExecutionBusyError } = await import('../ports/thread-execution-lease.js')
    const h = harness()
    const thread = activeThread()
    thread.turns[0]!.status = 'failed'
    await h.threadStore.upsert({ ...thread, status: 'idle' })
    h.startTurn.mockRejectedValueOnce(new ThreadExecutionBusyError({
      threadId,
      turnId,
      ownerFlavor: 'production',
      ownerInstanceId: 'old-owner',
      fencingToken: 1,
      acquiredAt: '2026-07-11T00:00:00.000Z',
      expiresAt: '2026-07-11T00:00:30.000Z'
    }))

    await h.coordinator.afterTerminal({ threadId, turnId, finalStatus: 'failed', timer: null })
    expect(h.timers.filter((entry) => !entry.cancelled)).toHaveLength(1)
    h.timers[0]!.fn()
    for (let i = 0; i < 10; i += 1) await Promise.resolve()
    expect(h.startTurn).toHaveBeenCalledTimes(1)
    // Deferred retry scheduled after ThreadExecutionBusyError rather than dropped.
    expect(h.timers.length).toBeGreaterThanOrEqual(2)
    expect(h.timers.at(-1)?.cancelled).toBe(false)
    h.coordinator.shutdown()
  })

  it('does not infinitely defer room goal resume on permanent dispatch errors, while still deferring on capacity', async () => {
    const { TurnCapacityError } = await import('../services/turn-service.js')
    const roomContext = {
      roomId: 'room-err',
      memberId: 'member-err',
      kind: 'conversation' as const,
      blockedToolNames: [],
      blockedProviderIds: [],
      blockedSkillIds: []
    }

    const perm = harness()
    await perm.threadStore.upsert({ ...activeThread(), roomContext })
    const unbindPerm = bindRoomContinuationDispatcher(perm.threadStore, async () => {
      throw new Error('room permanently deleted')
    })
    try {
      await perm.coordinator.afterTerminal({ threadId, turnId, finalStatus: 'completed', timer: null })
      expect(perm.timers).toHaveLength(1)
      perm.timers[0]!.cancelled = true
      perm.timers[0]!.fn()
      for (let i = 0; i < 10; i += 1) await Promise.resolve()
      expect(perm.timers).toHaveLength(1)
    } finally {
      perm.coordinator.shutdown()
      unbindPerm()
    }

    const cap = harness()
    await cap.threadStore.upsert({ ...activeThread(), roomContext })
    const unbindCap = bindRoomContinuationDispatcher(cap.threadStore, async () => {
      throw new TurnCapacityError(4)
    })
    try {
      await cap.coordinator.afterTerminal({ threadId, turnId, finalStatus: 'completed', timer: null })
      expect(cap.timers).toHaveLength(1)
      cap.timers[0]!.cancelled = true
      cap.timers[0]!.fn()
      for (let i = 0; i < 10; i += 1) await Promise.resolve()
      expect(cap.timers).toHaveLength(2)
      expect(cap.timers[1]!.cancelled).toBe(false)
    } finally {
      cap.coordinator.shutdown()
      unbindCap()
    }
  })
})
