export type DailyNoteSnapshot = { markdown: string; revision: string }

export type DailyNoteSaveResult =
  | { status: 'saved'; revision: string; markdown?: string }
  | { status: 'conflict'; current: DailyNoteSnapshot }

/** Special page key for undated / inbox task pool stored in `inbox.md`. */
export const UNDATED_NOTE_DAY = 'inbox' as const
export type UndatedNoteDay = typeof UNDATED_NOTE_DAY

export function localNoteDay(date = new Date()): string {
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${date.getFullYear()}-${month}-${day}`
}

export function isNoteDay(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const date = new Date(value + 'T12:00:00Z')
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
}

export function isUndatedNoteDay(value: unknown): value is UndatedNoteDay {
  return value === UNDATED_NOTE_DAY
}

export function isNotePageKey(value: unknown): value is string {
  return isNoteDay(value) || isUndatedNoteDay(value)
}

export function compareNotePageKeys(a: string, b: string, order: 'asc' | 'desc' = 'asc'): number {
  if (a === b) return 0
  if (isUndatedNoteDay(a)) return -1
  if (isUndatedNoteDay(b)) return 1
  return order === 'desc' ? b.localeCompare(a) : a.localeCompare(b)
}

export function isDailyNoteRevision(value: unknown): value is string {
  return typeof value === 'string' && /^daily-v1:[a-f0-9]{64}$/.test(value)
}

export function dailyNoteUrl(day: string): string {
  return `kun://daily-note/${day}`
}

export function dayFromDailyNoteUrl(href?: string): string | null {
  const day = href?.match(/^kun:\/\/daily-note\/(\d{4}-\d{2}-\d{2})$/)?.[1]
  return isNoteDay(day) ? day : null
}
