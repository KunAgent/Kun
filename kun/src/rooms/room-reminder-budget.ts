import { ROOM_REMINDER_LIMITS, type RoomReminder, type RoomReminderOptions } from '../contracts/room-reminders.js'
import { nextReminderOccurrence, quietHoursEnd } from './room-reminder-schedule.js'
import { RoomStoreConflictError, type RoomStore, type RoomStoreListOptions,
  type RoomStoredDocument } from './room-store.js'

const windowMs = 86400_000
const localCheck = (rule: RoomReminderOptions & { gitReview?: unknown; reviewConsent?: string }) =>
  rule.preflight === 'workbench' || (rule.preflight === 'git' && !rule.gitReview && !rule.reviewConsent)
type Budget = { fires: Array<{ id: string; at: string }> }
/** Paginate so a busy room or old reminder history cannot hide active work. */
export async function reminderRows(store: RoomStore, options: RoomStoreListOptions = {}) {
  const result: RoomStoredDocument<RoomReminder>[] = []
  let afterSeq: number | undefined
  for (;;) {
    const page = await store.list<RoomReminder>('room_reminder', { ...options, order: 'asc', limit: 1000, afterSeq })
    result.push(...page)
    if (page.length < 1000) return result
    afterSeq = page.at(-1)!.seq
  }
}
/** Every schedule mutation and fire checks/advances this per-agent CAS guard. */
export async function reminderBudget(store: RoomStore, participantAgentId: string, now: string) {
  const row = await store.get<Budget>('room_reminder_budget', participantAgentId)
  const cutoff = Date.parse(now) - windowMs
  const all = await reminderRows(store, { participantAgentId })
  const fires = new Map((row?.value.fires ?? []).filter((fire) => Date.parse(fire.at) > cutoff).map((fire) => [fire.id, fire]))
  // Seed legacy history, and tolerate older runtimes having written one-offs.
  for (const entry of all) if (!localCheck(entry.value) && entry.value.firedAt && Date.parse(entry.value.firedAt) > cutoff) {
    const id = entry.value.firedRequestId ?? 'reminder-fire:' + entry.id
    fires.set(id, { id, at: entry.value.firedAt })
  }
  const value: Budget = { fires: [...fires.values()].sort((a, b) => Date.parse(a.at) - Date.parse(b.at)) }
  const active = all.filter((entry) => ['scheduled', 'paused'].includes(entry.value.status))
  return {
    active, value,
    check: { kind: 'room_reminder_budget' as const, id: participantAgentId, expectedRevision: row?.revision ?? null },
    put: { kind: 'room_reminder_budget' as const, id: participantAgentId, value },
    nextAvailable: value.fires.length >= ROOM_REMINDER_LIMITS.maxFiresPer24h
      ? new Date(Date.parse(value.fires[value.fires.length - ROOM_REMINDER_LIMITS.maxFiresPer24h].at) + windowMs).toISOString()
      : undefined
  }
}
type ReminderBudget = Awaited<ReturnType<typeof reminderBudget>>

/** Wake limits are enforced at execution, not when saving a schedule. */
export function assertReminderCapacity(budget: ReminderBudget, candidate: RoomReminder) {
  const others = budget.active.filter((row) => row.id !== candidate.reminderId)
  if (others.length >= ROOM_REMINDER_LIMITS.maxScheduledPerAgent) throw new RoomStoreConflictError('scheduled reminder limit reached')
  if (candidate.repository && others.some(row => row.roomId === candidate.roomId && row.value.repository?.id === candidate.repository?.id)) {
    throw new RoomStoreConflictError('此仓库已有巡检，请管理现有规则。')
  }
  if (candidate.dedupKey && others.some((row) => row.value.dedupKey === candidate.dedupKey)) {
    throw new RoomStoreConflictError('an active reminder already uses this dedupKey')
  }
}

type Schedule = RoomReminderOptions & Pick<RoomReminder, 'reminderId' | 'fireAt' | 'occurrence'>

/** Project intended wakes in (now, now + 24h], before any budget deferrals. */
function plannedWakes(schedule: Schedule, now: string, times: number[]) {
  if (localCheck(schedule)) return
  const start = Date.parse(now), end = start + windowMs
  const expires = schedule.expiresAt ? Date.parse(schedule.expiresAt) : Infinity
  let remaining = (schedule.maxOccurrences ?? Infinity) - (schedule.occurrence ?? 0)
  let fireAt = Date.parse(schedule.fireAt) > start ? schedule.fireAt : nextReminderOccurrence(schedule, now)
  while (fireAt && remaining > 0 && Date.parse(fireAt) <= end && Date.parse(fireAt) < expires) {
    // Execution replaces fireAt on deferral; intervals then run from the new anchor.
    fireAt = quietHoursEnd(schedule, fireAt) ?? fireAt
    const at = Date.parse(fireAt)
    if (at > end || at >= expires) break
    times.push(at)
    remaining--
    fireAt = nextReminderOccurrence({ ...schedule, fireAt }, fireAt)
  }
}

export function previewReminderBudget(budget: ReminderBudget, candidate: Schedule, now: string) {
  const limit = ROOM_REMINDER_LIMITS.maxFiresPer24h
  const future: number[] = []
  for (const { id, value } of budget.active) {
    if (id !== candidate.reminderId && value.status === 'scheduled') plannedWakes(value, now, future)
  }
  plannedWakes(candidate, now, future)
  const history = budget.value.fires.map(({ at }) => Date.parse(at)).filter((at) => at <= Date.parse(now))
  const times = history.concat(future.sort((a, b) => a - b))
  // At each wake, its limit-th predecessor must already have aged out.
  const over = times.some((at, i) => i >= limit && at - times[i - limit] < windowMs)
  return { planned: future.length, limit, used: history.length, over }
}
