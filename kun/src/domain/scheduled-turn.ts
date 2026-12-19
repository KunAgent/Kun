import type { ThreadRecord } from '../contracts/threads.js'
import type { ScheduleMissedPolicy, Turn } from '../contracts/turns.js'

/**
 * Grace window after `scheduledFor` during which a delayed wake/restart still
 * auto-sends a scheduled turn. Beyond this window, turns with `pause` policy
 * transition to missed so off-peak tasks never fire unexpectedly at peak hours.
 */
export const SCHEDULE_MISSED_GRACE_MS = 15 * 60_000

/** Maximum horizon a scheduled send may be booked ahead of `now`. */
export const MAX_SCHEDULE_AHEAD_MS = 30 * 24 * 60 * 60_000

/** Allowed small clock-skew tolerance when validating a future `scheduledFor`. */
export const SCHEDULE_PAST_SKEW_MS = 60_000

export function parseScheduledForMs(scheduledFor: string | undefined): number | null {
  if (!scheduledFor?.trim()) return null
  const parsed = Date.parse(scheduledFor)
  return Number.isFinite(parsed) ? parsed : null
}

export function effectiveScheduleMissedPolicy(turn: Pick<Turn, 'scheduleMissedPolicy'>): ScheduleMissedPolicy {
  return turn.scheduleMissedPolicy ?? 'pause'
}

export function isScheduledQueuedTurn(turn: Pick<Turn, 'status' | 'scheduledFor'>): boolean {
  return turn.status === 'queued' && parseScheduledForMs(turn.scheduledFor) !== null
}

export function isImmediatelyExecutableQueuedTurn(
  turn: Pick<Turn, 'status' | 'scheduledFor' | 'scheduleMissedAt' | 'scheduleMissedPolicy'>,
  nowMs: number = Date.now()
): boolean {
  if (turn.status !== 'queued') return false
  const dueAt = parseScheduledForMs(turn.scheduledFor)
  if (dueAt === null) return true
  return !isMissedScheduledTurn(turn, nowMs) && dueAt <= nowMs
}

export function isFutureScheduledTurn(
  turn: Pick<Turn, 'status' | 'scheduledFor' | 'scheduleMissedAt'>,
  nowMs: number = Date.now()
): boolean {
  if (turn.status !== 'queued' || turn.scheduleMissedAt) return false
  const dueAt = parseScheduledForMs(turn.scheduledFor)
  return dueAt !== null && dueAt > nowMs
}

export function isMissedScheduledTurn(
  turn: Pick<Turn, 'status' | 'scheduledFor' | 'scheduleMissedAt' | 'scheduleMissedPolicy'>,
  nowMs: number = Date.now()
): boolean {
  if (turn.status !== 'queued') return false
  if (turn.scheduleMissedAt) return true
  const dueAt = parseScheduledForMs(turn.scheduledFor)
  if (dueAt === null) return false
  if (effectiveScheduleMissedPolicy(turn) !== 'pause') return false
  return nowMs - dueAt > SCHEDULE_MISSED_GRACE_MS
}

export function isEligibleScheduledTurn(
  turn: Pick<Turn, 'status' | 'scheduledFor' | 'scheduleMissedAt' | 'scheduleMissedPolicy'>,
  nowMs: number = Date.now()
): boolean {
  if (turn.status !== 'queued') return false
  const dueAt = parseScheduledForMs(turn.scheduledFor)
  if (dueAt === null) return false
  if (isMissedScheduledTurn(turn, nowMs)) return false
  return dueAt <= nowMs
}

/**
 * Find scheduled turns whose grace window expired and that have not yet been
 * persisted with `scheduleMissedAt`.
 */
export function findNewlyMissedScheduledTurns(
  turns: readonly Turn[],
  nowMs: number = Date.now()
): Turn[] {
  return turns.filter((turn) =>
    turn.status === 'queued' &&
    !turn.admissionPending &&
    !turn.scheduleMissedAt &&
    isMissedScheduledTurn(turn, nowMs)
  )
}

/**
 * Select the next queued turn eligible to run right now without head-of-line
 * blocking:
 * - Immediate (unscheduled) queued turns obey `isQueueExecutionBlocked(thread)`
 *   and keep FIFO / manual-reorder precedence.
 * - Due scheduled turns run in chronological `scheduledFor` order (FIFO tie-break).
 *   A historical `user_stop` pauses unscheduled follow-ups, but does not silently
 *   block independent future scheduled sends unless `restart_recovery` is active.
 */
export function pickNextEligibleQueuedTurn(
  thread: Pick<ThreadRecord, 'turns' | 'queueControl' | 'queueResumeSourceTurnId'>,
  nowMs: number = Date.now(),
  queueBlocked = false
): Turn | undefined {
  if (!queueBlocked) {
    const immediate = thread.turns.find(
      (turn) => turn.status === 'queued' && parseScheduledForMs(turn.scheduledFor) === null
    )
    if (immediate) return immediate
  }
  if (thread.queueControl?.reason === 'restart_recovery') return undefined

  let best: Turn | undefined
  let bestDueAt = Infinity
  for (const turn of thread.turns) {
    if (!isEligibleScheduledTurn(turn, nowMs)) continue
    const dueAt = parseScheduledForMs(turn.scheduledFor)!
    if (dueAt < bestDueAt) {
      bestDueAt = dueAt
      best = turn
    }
  }
  return best
}

export function earliestFutureScheduledForMs(
  turns: readonly Pick<Turn, 'status' | 'scheduledFor' | 'scheduleMissedAt' | 'admissionPending'>[],
  nowMs: number = Date.now()
): number | null {
  let earliest: number | null = null
  for (const turn of turns) {
    if (turn.admissionPending || !isFutureScheduledTurn(turn, nowMs)) continue
    const dueAt = parseScheduledForMs(turn.scheduledFor)!
    if (earliest === null || dueAt < earliest) earliest = dueAt
  }
  return earliest
}

export function summarizeScheduledTurns(
  turns: readonly Pick<Turn, 'status' | 'scheduledFor' | 'scheduleMissedAt' | 'scheduleMissedPolicy' | 'admissionPending'>[] | undefined
): {
  scheduledTurnCount?: number
  nextScheduledTurnAt?: string
  missedScheduledTurnCount?: number
} {
  if (!Array.isArray(turns) || turns.length === 0) return {}
  let scheduledCount = 0
  let missedCount = 0
  let earliestMs = Infinity
  let earliestIso: string | undefined
  for (const turn of turns) {
    if (turn.status !== 'queued' || turn.admissionPending) continue
    const dueAt = parseScheduledForMs(turn.scheduledFor)
    if (dueAt === null) continue
    scheduledCount += 1
    if (turn.scheduleMissedAt) {
      missedCount += 1
      continue
    }
    if (dueAt < earliestMs) {
      earliestMs = dueAt
      earliestIso = turn.scheduledFor
    }
  }
  return {
    ...(scheduledCount > 0 ? { scheduledTurnCount: scheduledCount } : {}),
    ...(earliestIso ? { nextScheduledTurnAt: earliestIso } : {}),
    ...(missedCount > 0 ? { missedScheduledTurnCount: missedCount } : {})
  }
}

export function validateScheduledForInput(
  scheduledFor: string,
  nowMs: number = Date.now()
): { ok: true; dueAtMs: number; iso: string } | { ok: false; message: string } {
  const dueAtMs = parseScheduledForMs(scheduledFor)
  if (dueAtMs === null) {
    return { ok: false, message: 'scheduledFor must be a valid ISO 8601 timestamp with timezone offset' }
  }
  if (dueAtMs < nowMs - SCHEDULE_PAST_SKEW_MS) {
    return { ok: false, message: 'scheduledFor must be in the future' }
  }
  if (dueAtMs > nowMs + MAX_SCHEDULE_AHEAD_MS) {
    return { ok: false, message: 'scheduledFor cannot be more than 30 days in the future' }
  }
  return { ok: true, dueAtMs, iso: new Date(dueAtMs).toISOString() }
}
