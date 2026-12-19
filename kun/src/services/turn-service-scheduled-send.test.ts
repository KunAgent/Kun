import { afterEach, describe, expect, it, vi } from 'vitest'
import { InMemoryEventBus } from '../adapters/in-memory-event-bus.js'
import { InMemoryThreadStore } from '../adapters/in-memory-thread-store.js'
import { InMemorySessionStore } from '../adapters/in-memory-session-store.js'
import { createThreadRecord, toThreadSummary } from '../domain/thread.js'
import { SCHEDULE_MISSED_GRACE_MS } from '../domain/scheduled-turn.js'
import { ContextCompactor } from '../loop/context-compactor.js'
import { InflightTracker } from '../loop/inflight-tracker.js'
import { SteeringQueue } from '../loop/steering-queue.js'
import { SequentialIdGenerator } from '../ports/id-generator.js'
import { RuntimeEventRecorder } from './runtime-event-recorder.js'
import { TurnService, TurnConflictError } from './turn-service.js'
import { QueuedTurnDispatcher } from '../server/queued-turn-dispatcher.js'

function createHarness(
  initialNowMs = Date.parse('2030-01-01T12:00:00.000Z'),
  options: { attachDispatcher?: boolean } = {}
) {
  let nowMs = initialNowMs
  const threadStore = new InMemoryThreadStore()
  const sessionStore = new InMemorySessionStore()
  const eventBus = new InMemoryEventBus()
  const nowIso = () => new Date(nowMs).toISOString()

  const turns = new TurnService({
    threadStore,
    sessionStore,
    events: new RuntimeEventRecorder({
      eventBus,
      sessionStore,
      allocateSeq: (threadId) => eventBus.allocateSeq(threadId),
      nowIso
    }),
    inflight: new InflightTracker(),
    steering: new SteeringQueue(),
    compactor: new ContextCompactor(),
    ids: new SequentialIdGenerator(),
    nowIso,
    defaultModel: 'deepseek-chat'
  })

  const startedRuns: Array<{ threadId: string; turnId: string }> = []
  const runTurn = vi.fn((threadId: string, turnId: string) => {
    startedRuns.push({ threadId, turnId })
  })
  const dispatcher = new QueuedTurnDispatcher({
    turns,
    threadStore,
    runTurn,
    now: () => nowMs
  })
  if (options.attachDispatcher !== false) {
    turns.setTurnQueuedHook((threadId) => dispatcher.requestDrain(threadId))
    turns.setTurnSettledHook((threadId, status) => dispatcher.onTurnSettled(threadId, status))
  }

  let threadSeq = 0
  return {
    threadStore,
    sessionStore,
    eventBus,
    turns,
    dispatcher,
    runTurn,
    startedRuns,
    getNowMs: () => nowMs,
    setNowMs: (next: number) => { nowMs = next },
    async createThread(workspace = '/tmp/ws') {
      const id = `thr_sched_${++threadSeq}`
      const record = createThreadRecord({
        id,
        title: 'Test thread',
        workspace,
        model: 'deepseek-chat'
      })
      await threadStore.upsert(record)
      return record
    }
  }
}

describe('Scheduled Send (durable scheduled queued turns)', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('queues a future scheduled turn on an idle thread without marking the thread running', async () => {
    const h = createHarness()
    try {
      const thread = await h.createThread()
      const scheduledFor = new Date(h.getNowMs() + 30 * 60_000).toISOString()

      const res = await h.turns.startTurn({
        threadId: thread.id,
        request: {
          prompt: 'Run off-peak batch job',
          scheduledFor,
          scheduleTimeZone: 'Asia/Shanghai',
          clientRequestId: 'sched-1'
        }
      })

      expect(res.status).toBe('queued')
      expect(res.scheduledFor).toBe(scheduledFor)
      const persisted = await h.threadStore.get(thread.id)
      expect(persisted?.status).toBe('idle')
      expect(persisted?.turns).toHaveLength(1)
      expect(persisted?.turns[0]?.status).toBe('queued')
      expect(persisted?.turns[0]?.scheduledFor).toBe(scheduledFor)

      const summary = toThreadSummary(persisted!)
      expect(summary.scheduledTurnCount).toBe(1)
      expect(summary.nextScheduledTurnAt).toBe(scheduledFor)
      expect(summary.missedScheduledTurnCount).toBeUndefined()
      expect(await h.turns.startNextQueuedTurn(thread.id)).toBeNull()
    } finally {
      await h.dispatcher.dispose()
    }
  })

  it('does not head-of-line block ordinary immediate chat when a future scheduled turn exists', async () => {
    const h = createHarness()
    try {
      const thread = await h.createThread()
      const scheduledFor = new Date(h.getNowMs() + 4 * 60 * 60_000).toISOString()

      const scheduled = await h.turns.startTurn({
        threadId: thread.id,
        request: { prompt: 'Off-peak work', scheduledFor, clientRequestId: 'sched-future' }
      })
      expect(scheduled.status).toBe('queued')

      const immediate = await h.turns.startTurn({
        threadId: thread.id,
        request: { prompt: 'Quick question right now', clientRequestId: 'now-1' }
      })
      expect(immediate.status).toBeUndefined()
      expect(immediate.turnId).not.toBe(scheduled.turnId)

      const persisted = await h.threadStore.get(thread.id)
      expect(persisted?.status).toBe('running')
      expect(persisted?.turns.map((t) => [t.id, t.status])).toEqual([
        [immediate.turnId, 'running'],
        [scheduled.turnId, 'queued']
      ])
    } finally {
      await h.dispatcher.dispose()
    }
  })

  it('executes multiple stacked scheduled turns in chronological scheduledFor order', async () => {
    const h = createHarness(undefined, { attachDispatcher: false })
    try {
      const thread = await h.createThread()
      const t2 = new Date(h.getNowMs() + 2 * 60 * 60_000).toISOString()
      const t1 = new Date(h.getNowMs() + 1 * 60 * 60_000).toISOString()

      const later = await h.turns.startTurn({
        threadId: thread.id,
        request: { prompt: 'Second at +2h', scheduledFor: t2, clientRequestId: 's2' }
      })
      const earlier = await h.turns.startTurn({
        threadId: thread.id,
        request: { prompt: 'First at +1h', scheduledFor: t1, clientRequestId: 's1' }
      })

      expect(toThreadSummary((await h.threadStore.get(thread.id))!).nextScheduledTurnAt).toBe(t1)

      h.setNowMs(Date.parse(t1))
      expect(await h.turns.startNextQueuedTurn(thread.id)).toEqual({ turnId: earlier.turnId })
      await h.turns.finishTurn({ threadId: thread.id, turnId: earlier.turnId, status: 'completed' })
      expect(await h.turns.startNextQueuedTurn(thread.id)).toBeNull()

      h.setNowMs(Date.parse(t2))
      expect(await h.turns.startNextQueuedTurn(thread.id)).toEqual({ turnId: later.turnId })
    } finally {
      await h.dispatcher.dispose()
    }
  })

  it('parks missed scheduled turns past the grace window under pause policy and allows sendNow or reschedule', async () => {
    const h = createHarness()
    try {
      const thread = await h.createThread()
      const target = new Date(h.getNowMs() + 10 * 60_000).toISOString()
      const created = await h.turns.startTurn({
        threadId: thread.id,
        request: {
          prompt: 'Off-peak task',
          scheduledFor: target,
          scheduleMissedPolicy: 'pause',
          clientRequestId: 'missed-1'
        }
      })

      h.setNowMs(Date.parse(target) + SCHEDULE_MISSED_GRACE_MS + 60_000)
      expect(await h.turns.startNextQueuedTurn(thread.id)).toBeNull()

      const afterMissed = await h.threadStore.get(thread.id)
      expect(afterMissed?.status).toBe('idle')
      expect(afterMissed?.turns[0]?.scheduleMissedAt).toBeTruthy()
      expect(toThreadSummary(afterMissed!).missedScheduledTurnCount).toBe(1)

      const rescheduledAt = new Date(h.getNowMs() + 20 * 60_000).toISOString()
      const rescheduled = await h.turns.updateQueuedTurnSchedule({
        threadId: thread.id,
        turnId: created.turnId,
        scheduledFor: rescheduledAt
      })
      expect(rescheduled.scheduledFor).toBe(rescheduledAt)
      expect((await h.threadStore.get(thread.id))?.turns[0]?.scheduleMissedAt).toBeUndefined()

      await h.turns.updateQueuedTurnSchedule({
        threadId: thread.id,
        turnId: created.turnId,
        sendNow: true
      })
      await vi.waitFor(() => {
        expect(h.startedRuns).toContainEqual({ threadId: thread.id, turnId: created.turnId })
      })
    } finally {
      await h.dispatcher.dispose()
    }
  })

  it('auto-sends within the grace window or when scheduleMissedPolicy is send_immediately', async () => {
    const h = createHarness(undefined, { attachDispatcher: false })
    try {
      const thread = await h.createThread()
      const target = new Date(h.getNowMs() + 5 * 60_000).toISOString()
      const withinGrace = await h.turns.startTurn({
        threadId: thread.id,
        request: { prompt: 'Within grace', scheduledFor: target, clientRequestId: 'grace-1' }
      })

      h.setNowMs(Date.parse(target) + SCHEDULE_MISSED_GRACE_MS - 1_000)
      expect(await h.turns.startNextQueuedTurn(thread.id)).toEqual({ turnId: withinGrace.turnId })
      await h.turns.finishTurn({ threadId: thread.id, turnId: withinGrace.turnId, status: 'completed' })

      const target2 = new Date(h.getNowMs() + 5 * 60_000).toISOString()
      const catchUp = await h.turns.startTurn({
        threadId: thread.id,
        request: {
          prompt: 'Always send even if late',
          scheduledFor: target2,
          scheduleMissedPolicy: 'send_immediately',
          clientRequestId: 'catchup-1'
        }
      })
      h.setNowMs(Date.parse(target2) + SCHEDULE_MISSED_GRACE_MS + 60 * 60_000)
      expect(await h.turns.startNextQueuedTurn(thread.id)).toEqual({ turnId: catchUp.turnId })
    } finally {
      await h.dispatcher.dispose()
    }
  })

  it('lets a due scheduled turn run even when a prior user_stop paused immediate queued turns', async () => {
    const h = createHarness()
    try {
      const thread = await h.createThread()
      const running = await h.turns.startTurn({
        threadId: thread.id,
        request: { prompt: 'Active turn', clientRequestId: 'active-1' }
      })
      const immediateQueued = await h.turns.startTurn({
        threadId: thread.id,
        request: { prompt: 'Immediate follow-up', enqueueIfBusy: true, clientRequestId: 'imm-1' }
      })
      const target = new Date(h.getNowMs() + 10 * 60_000).toISOString()
      const scheduled = await h.turns.startTurn({
        threadId: thread.id,
        request: { prompt: 'Off-peak scheduled', scheduledFor: target, clientRequestId: 'sched-stop' }
      })

      await h.turns.interruptTurn({ threadId: thread.id, turnId: running.turnId, preserveQueue: true })
      expect(await h.turns.startNextQueuedTurn(thread.id)).toBeNull()

      h.setNowMs(Date.parse(target))
      expect(await h.turns.startNextQueuedTurn(thread.id)).toEqual({ turnId: scheduled.turnId })
      const persisted = await h.threadStore.get(thread.id)
      expect(persisted?.turns.find((t) => t.id === immediateQueued.turnId)?.status).toBe('queued')
    } finally {
      await h.dispatcher.dispose()
    }
  })

  it('rejects past scheduledFor beyond skew and rejects manually reordering scheduled turns', async () => {
    const h = createHarness()
    try {
      const thread = await h.createThread()
      const wayPast = new Date(h.getNowMs() - 5 * 60_000).toISOString()
      await expect(h.turns.startTurn({
        threadId: thread.id,
        request: { prompt: 'Too late', scheduledFor: wayPast }
      })).rejects.toThrow(TurnConflictError)

      const s1 = await h.turns.startTurn({
        threadId: thread.id,
        request: { prompt: 'S1', scheduledFor: new Date(h.getNowMs() + 10 * 60_000).toISOString() }
      })
      const s2 = await h.turns.startTurn({
        threadId: thread.id,
        request: { prompt: 'S2', scheduledFor: new Date(h.getNowMs() + 20 * 60_000).toISOString() }
      })
      await expect(h.turns.moveQueuedTurn({
        threadId: thread.id,
        turnId: s2.turnId,
        beforeTurnId: s1.turnId
      })).rejects.toThrow(TurnConflictError)
    } finally {
      await h.dispatcher.dispose()
    }
  })

  it('arms a single dispatcher timer, fires on time, and reconciles after wake', async () => {
    vi.useFakeTimers()
    const baseMs = Date.parse('2026-12-15T12:00:00.000Z')
    vi.setSystemTime(baseMs)
    const h = createHarness(baseMs)
    try {
      const thread = await h.createThread()
      const targetMs = baseMs + 5_000
      const created = await h.turns.startTurn({
        threadId: thread.id,
        request: { prompt: 'Timer-driven send', scheduledFor: new Date(targetMs).toISOString() }
      })

      await vi.waitFor(() => {
        expect(h.dispatcher.getScheduledSummary()).toEqual({
          pendingThreadCount: 1,
          nextDueAtMs: targetMs
        })
      })
      expect(h.runTurn).not.toHaveBeenCalled()

      h.setNowMs(targetMs)
      await vi.advanceTimersByTimeAsync(5_000)
      await vi.waitFor(() => {
        expect(h.runTurn).toHaveBeenCalledWith(thread.id, created.turnId)
      })
      expect(h.dispatcher.getScheduledSummary()).toEqual({
        pendingThreadCount: 0,
        nextDueAtMs: null
      })

      await h.turns.finishTurn({ threadId: thread.id, turnId: created.turnId, status: 'completed' })
      const wakeTargetMs = targetMs + 60_000
      const wakeTurn = await h.turns.startTurn({
        threadId: thread.id,
        request: { prompt: 'Wake send', scheduledFor: new Date(wakeTargetMs).toISOString() }
      })
      await vi.waitFor(() => {
        expect(h.dispatcher.getScheduledSummary().pendingThreadCount).toBe(1)
      })
      h.setNowMs(wakeTargetMs + 2_000)
      await h.dispatcher.reconcileScheduledAfterWake()
      await vi.waitFor(() => {
        expect(h.runTurn).toHaveBeenCalledWith(thread.id, wakeTurn.turnId)
      })
    } finally {
      await h.dispatcher.dispose()
    }
  })

  it('sendNow clears an unrelated historical user_stop barrier when no immediate turns are paused', async () => {
    const baseMs = Date.parse('2026-12-15T14:00:00.000Z')
    const h = createHarness(baseMs)
    try {
      const thread = await h.createThread()
      const initial = await h.turns.startTurn({
        threadId: thread.id,
        request: { prompt: 'Interrupted turn' }
      })
      await h.turns.finishTurn({
        threadId: thread.id,
        turnId: initial.turnId,
        status: 'aborted'
      })

      const scheduled = await h.turns.startTurn({
        threadId: thread.id,
        request: {
          prompt: 'Send now after stop',
          scheduledFor: new Date(baseMs + 30 * 60_000).toISOString()
        }
      })

      await h.turns.updateQueuedTurnSchedule({
        threadId: thread.id,
        turnId: scheduled.turnId,
        sendNow: true
      })

      await vi.waitFor(() => {
        expect(h.runTurn).toHaveBeenCalledWith(thread.id, scheduled.turnId)
      })
    } finally {
      await h.dispatcher.dispose()
    }
  })
})
