import { isQueueExecutionBlocked } from '../domain/queue-execution-state.js'
import {
  earliestFutureScheduledForMs,
  findNewlyMissedScheduledTurns,
  isEligibleScheduledTurn,
  isImmediatelyExecutableQueuedTurn
} from '../domain/scheduled-turn.js'
import type { TurnService } from '../services/turn-service.js'
import type { ThreadStore } from '../ports/thread-store.js'
import { readThreadMetadata, scanThreadMetadata, scannedThreadMetadata, type ThreadMetadataScan } from '../services/thread-metadata-scan.js'
import { runWithoutTurnMutationFence } from '../manager/turn-mutation-context.js'
import { runWithoutManagerDataMutexContext } from '../manager/data-mutex-context.js'

/** Node.js `setTimeout` clamps delays above 2^31-1 ms to 1 ms; step safely. */
const MAX_TIMEOUT_DELAY_MS = 0x7fff_ffff

export type ScheduledDispatcherSummary = {
  pendingThreadCount: number
  nextDueAtMs: number | null
}

/**
 * Runtime-level fair scheduler for durable queued turns (immediate + scheduled).
 *
 * Threads with eligible queued turns enter a FIFO ready queue; a single
 * scheduling pass walks that queue and promotes the next eligible queued turn
 * per thread via `startNextQueuedTurn`. Future scheduled turns are tracked in
 * `nextScheduledByThread` behind one shared timer so they neither spin nor
 * block immediate follow-ups.
 */
export class QueuedTurnDispatcher {
  private readonly readyIds: string[] = []
  private readonly readySet = new Set<string>()
  private readonly scheduleReadySet = new Set<string>()
  private pendingWakes = 0
  private passInFlight = false
  private readonly retryTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly retries = new Map<string, number>()
  private readonly paused = new Set<string>()
  private readonly nextScheduledByThread = new Map<string, number>()
  private scheduleTimer: ReturnType<typeof setTimeout> | null = null
  private scheduleTimerTargetMs: number | null = null
  private disposed = false
  private passPromise: Promise<void> | undefined
  private readonly now: () => number

  constructor(
    private readonly input: {
      turns: Pick<TurnService, 'startNextQueuedTurn'>
      threadStore: ThreadStore
      runTurn: (threadId: string, turnId: string) => Promise<unknown> | void
      now?: () => number
      onScheduledStateChanged?: (summary: ScheduledDispatcherSummary) => void
    }
  ) {
    this.now = input.now ?? (() => Date.now())
  }

  getScheduledSummary(): ScheduledDispatcherSummary {
    let nextDueAtMs: number | null = null
    for (const dueAt of this.nextScheduledByThread.values()) {
      if (nextDueAtMs === null || dueAt < nextDueAtMs) nextDueAtMs = dueAt
    }
    return {
      pendingThreadCount: this.nextScheduledByThread.size,
      nextDueAtMs
    }
  }

  /** Wake only: durable queue control in TurnService still governs admission. */
  requestDrain(threadId: string): void {
    this.paused.delete(threadId)
    this.cancelRetry(threadId)
    this.markReady(threadId)
    this.wake()
  }

  /**
   * Re-read a thread's future scheduled turns after a mutation such as cancel
   * without disturbing an explicit `user_stop` queue pause.
   */
  async syncThreadSchedule(threadId: string): Promise<void> {
    if (this.disposed) return
    const metadata = await this.readMetadataSafe(threadId)
    if (!metadata) {
      this.setThreadScheduledDue(threadId, null)
      return
    }
    const nowMs = this.now()
    const nextDue = earliestFutureScheduledForMs(metadata.turns, nowMs)
    this.setThreadScheduledDue(threadId, nextDue)
    if (
      metadata.turns.some((turn) => isEligibleScheduledTurn(turn, nowMs)) ||
      findNewlyMissedScheduledTurns(metadata.turns, nowMs).length > 0
    ) {
      this.markScheduleReady(threadId)
      this.wake()
    }
  }

  /**
   * Called after host sleep/resume so any timers that drifted across suspend
   * fire immediately (or transition to missed according to grace policy).
   */
  async reconcileScheduledAfterWake(): Promise<number> {
    if (this.disposed) return 0
    const nowMs = this.now()
    let woken = 0
    for (const [threadId, dueAt] of [...this.nextScheduledByThread.entries()]) {
      if (dueAt <= nowMs) {
        this.nextScheduledByThread.delete(threadId)
        this.markScheduleReady(threadId)
        woken += 1
      }
    }
    this.armScheduleTimer()
    this.notifyScheduledStateChanged()
    if (woken > 0) this.wake()
    const scanned = await this.drainAllQueued()
    return Math.max(woken, scanned)
  }

  /**
   * Terminal settlement trigger. Any status releases a global admission
   * slot, so the scheduler always wakes. `aborted` additionally evicts the
   * thread from the immediate ready queue: an explicit user interrupt pauses
   * that thread's immediate queue, while future scheduled turns remain armed.
   */
  onTurnSettled(threadId: string, status: 'completed' | 'failed' | 'aborted'): void {
    if (status === 'aborted') {
      this.paused.add(threadId)
      this.cancelRetry(threadId)
      this.evictReady(threadId)
    } else if (!this.paused.has(threadId)) {
      this.markReady(threadId)
    }
    this.wake()
  }

  /**
   * Restart sweep: schedule every thread that still owns an immediate queued
   * turn or a pending scheduled turn.
   */
  async drainAllQueued(input: { scan?: ThreadMetadataScan; recheck?: Iterable<string> } = {}): Promise<number> {
    const store = this.input.threadStore
    const scan = input.scan ?? await scanThreadMetadata(store)
    const recheck = new Set(input.recheck ?? [])
    const nowMs = this.now()
    let queuedThreads = 0
    let scheduledUpdated = false
    for (const summary of scan.summaries) {
      const scanned = await scannedThreadMetadata(store, scan, summary.id)
      if (!recheck.has(summary.id) && !scanned?.turns.some((turn) => turn.status === 'queued')) continue
      const metadata = input.scan ? await readThreadMetadata(store, summary.id) : scanned
      if (!metadata || !metadata.turns.some((turn) => turn.status === 'queued')) continue

      const nextFutureDue = earliestFutureScheduledForMs(metadata.turns, nowMs)
      if (nextFutureDue !== null) {
        this.nextScheduledByThread.set(summary.id, nextFutureDue)
        scheduledUpdated = true
      }

      const hasImmediate = !isQueueExecutionBlocked(metadata) &&
        metadata.turns.some((turn) => isImmediatelyExecutableQueuedTurn(turn, nowMs))
      const hasDueOrMissedScheduled =
        metadata.turns.some((turn) => isEligibleScheduledTurn(turn, nowMs)) ||
        findNewlyMissedScheduledTurns(metadata.turns, nowMs).length > 0

      if (hasImmediate) {
        queuedThreads += 1
        this.markReady(summary.id)
      } else if (hasDueOrMissedScheduled) {
        queuedThreads += 1
        this.markScheduleReady(summary.id)
      }
    }
    if (scheduledUpdated) {
      this.armScheduleTimer()
      this.notifyScheduledStateChanged()
    }
    if (queuedThreads > 0) this.wake()
    return queuedThreads
  }

  private markReady(threadId: string): void {
    if (this.disposed || this.paused.has(threadId)) return
    if (this.readySet.has(threadId)) return
    this.readySet.add(threadId)
    this.readyIds.push(threadId)
  }

  private markScheduleReady(threadId: string): void {
    if (this.disposed) return
    this.scheduleReadySet.add(threadId)
    if (this.readySet.has(threadId)) return
    this.readySet.add(threadId)
    this.readyIds.push(threadId)
  }

  private evictReady(threadId: string): void {
    this.scheduleReadySet.delete(threadId)
    if (!this.readySet.delete(threadId)) return
    const index = this.readyIds.indexOf(threadId)
    if (index >= 0) this.readyIds.splice(index, 1)
  }

  private wake(): void {
    this.pendingWakes += 1
    this.ensurePass()
  }

  private ensurePass(): void {
    if (this.disposed || this.passInFlight || this.readyIds.length === 0) return
    this.passInFlight = true
    this.passPromise = runWithoutManagerDataMutexContext(() => runWithoutTurnMutationFence(() => this.runPass()))
      .catch((error) => {
        console.warn(
          '[kun] queued-turn dispatcher pass failed: ' +
          `${error instanceof Error ? error.message : String(error)}`
        )
      })
      .finally(() => {
        this.passInFlight = false
        if (this.pendingWakes > 0) this.ensurePass()
      })
  }

  private async runPass(): Promise<void> {
    for (;;) {
      this.pendingWakes = 0
      const batch = this.readyIds.splice(0, this.readyIds.length)
      for (const id of batch) this.readySet.delete(id)
      if (batch.length === 0) return
      const requeued = new Set<string>()
      for (const threadId of batch) {
        const scheduledWake = this.scheduleReadySet.delete(threadId)
        if (this.disposed || (this.paused.has(threadId) && !scheduledWake)) continue
        try {
          const started = await this.input.turns.startNextQueuedTurn(threadId)
          if (started) {
            this.cancelRetry(threadId)
            await this.refreshThreadScheduleFromStore(threadId)
            void Promise.resolve(this.input.runTurn(threadId, started.turnId)).catch((error) => {
              console.warn(
                `[kun] queued-turn execution failed for ${threadId}: ` +
                `${error instanceof Error ? error.message : String(error)}`
              )
            })
            continue
          }
          const inspection = await this.inspectThreadQueue(threadId)
          this.setThreadScheduledDue(threadId, inspection.nextFutureDueMs)
          if (inspection.hasImmediateExecutable) {
            if (scheduledWake && this.paused.has(threadId)) {
              this.markScheduleReady(threadId)
            } else {
              this.markReady(threadId)
            }
            requeued.add(threadId)
            this.scheduleRetry(threadId, scheduledWake)
          } else {
            this.cancelRetry(threadId)
          }
        } catch (error) {
          console.warn(
            `[kun] queued-turn promotion failed for ${threadId}: ` +
            `${error instanceof Error ? error.message : String(error)}`
          )
          if (scheduledWake) this.markScheduleReady(threadId)
          else this.markReady(threadId)
          requeued.add(threadId)
          this.scheduleRetry(threadId, scheduledWake)
        }
      }
      if (this.readyIds.every((id) => requeued.has(id))) return
    }
  }

  async dispose(): Promise<void> {
    this.disposed = true
    if (this.scheduleTimer) {
      clearTimeout(this.scheduleTimer)
      this.scheduleTimer = null
      this.scheduleTimerTargetMs = null
    }
    this.nextScheduledByThread.clear()
    for (const timer of this.retryTimers.values()) clearTimeout(timer)
    this.retryTimers.clear()
    this.retries.clear()
    this.readyIds.length = 0
    this.readySet.clear()
    this.scheduleReadySet.clear()
    await this.passPromise
  }

  private setThreadScheduledDue(threadId: string, dueAtMs: number | null): void {
    const prev = this.nextScheduledByThread.get(threadId) ?? null
    if (dueAtMs === null) {
      if (prev === null) return
      this.nextScheduledByThread.delete(threadId)
    } else {
      if (prev === dueAtMs) return
      this.nextScheduledByThread.set(threadId, dueAtMs)
    }
    this.armScheduleTimer()
    this.notifyScheduledStateChanged()
  }

  private armScheduleTimer(): void {
    if (this.disposed) return
    let earliest: number | null = null
    for (const dueAt of this.nextScheduledByThread.values()) {
      if (earliest === null || dueAt < earliest) earliest = dueAt
    }
    if (earliest === null) {
      if (this.scheduleTimer) {
        clearTimeout(this.scheduleTimer)
        this.scheduleTimer = null
        this.scheduleTimerTargetMs = null
      }
      return
    }
    if (this.scheduleTimer && this.scheduleTimerTargetMs === earliest) return
    if (this.scheduleTimer) {
      clearTimeout(this.scheduleTimer)
      this.scheduleTimer = null
      this.scheduleTimerTargetMs = null
    }
    const delay = Math.min(Math.max(0, earliest - this.now()), MAX_TIMEOUT_DELAY_MS)
    this.scheduleTimerTargetMs = earliest
    this.scheduleTimer = setTimeout(() => {
      this.scheduleTimer = null
      this.scheduleTimerTargetMs = null
      this.onScheduleTimerFired()
    }, delay)
    this.scheduleTimer.unref?.()
  }

  private onScheduleTimerFired(): void {
    if (this.disposed) return
    const nowMs = this.now()
    let woken = 0
    for (const [threadId, dueAt] of [...this.nextScheduledByThread.entries()]) {
      if (dueAt <= nowMs) {
        this.nextScheduledByThread.delete(threadId)
        this.markScheduleReady(threadId)
        woken += 1
      }
    }
    this.armScheduleTimer()
    this.notifyScheduledStateChanged()
    if (woken > 0) this.wake()
  }

  private notifyScheduledStateChanged(): void {
    if (!this.input.onScheduledStateChanged) return
    try {
      this.input.onScheduledStateChanged(this.getScheduledSummary())
    } catch {
      // Observer errors must never break queue dispatch.
    }
  }

  private cancelRetry(threadId: string): void {
    const timer = this.retryTimers.get(threadId)
    if (timer) clearTimeout(timer)
    this.retryTimers.delete(threadId)
    this.retries.delete(threadId)
  }

  private scheduleRetry(threadId: string, scheduledWake = false): void {
    if (this.disposed || (this.paused.has(threadId) && !scheduledWake) || this.retryTimers.has(threadId)) return
    const attempt = this.retries.get(threadId) ?? 0
    this.retries.set(threadId, Math.min(5, attempt + 1))
    const timer = setTimeout(() => {
      this.retryTimers.delete(threadId)
      if (scheduledWake) this.markScheduleReady(threadId)
      else this.markReady(threadId)
      this.wake()
    }, Math.min(5000, 250 * 2 ** attempt))
    timer.unref?.()
    this.retryTimers.set(threadId, timer)
  }

  private async readMetadataSafe(threadId: string) {
    try {
      return await (
        this.input.threadStore.getMetadata?.(threadId) ?? this.input.threadStore.get(threadId)
      )
    } catch {
      return undefined
    }
  }

  private async refreshThreadScheduleFromStore(threadId: string): Promise<void> {
    const metadata = await this.readMetadataSafe(threadId)
    if (!metadata) return
    this.setThreadScheduledDue(threadId, earliestFutureScheduledForMs(metadata.turns, this.now()))
  }

  private async inspectThreadQueue(threadId: string): Promise<{
    hasImmediateExecutable: boolean
    nextFutureDueMs: number | null
  }> {
    try {
      const metadata = await (
        this.input.threadStore.getMetadata?.(threadId) ?? this.input.threadStore.get(threadId)
      )
      if (!metadata) return { hasImmediateExecutable: false, nextFutureDueMs: null }
      const nowMs = this.now()
      const nextFutureDueMs = earliestFutureScheduledForMs(metadata.turns, nowMs)
      const hasImmediate =
        (!isQueueExecutionBlocked(metadata) &&
          metadata.turns.some((turn) => isImmediatelyExecutableQueuedTurn(turn, nowMs))) ||
        (metadata.queueControl?.reason !== 'restart_recovery' &&
          metadata.turns.some((turn) => isEligibleScheduledTurn(turn, nowMs)))
      return { hasImmediateExecutable: hasImmediate, nextFutureDueMs }
    } catch {
      return { hasImmediateExecutable: true, nextFutureDueMs: null }
    }
  }
}
