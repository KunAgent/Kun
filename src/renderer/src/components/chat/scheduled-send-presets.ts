export const SCHEDULED_SEND_MIN_LEAD_MS = 60_000
export const SCHEDULED_SEND_MIN_SUBMIT_MS = 30_000
export const SCHEDULED_SEND_MAX_AHEAD_MS = 30 * 24 * 60 * 60_000

export type ScheduledSendPresetId = '30m' | '1h' | 'offpeak' | 'tomorrow9'

export type ScheduledSendPreset = {
  id: ScheduledSendPresetId
  date: Date
  iso: string
}

export type ScheduledSendValidationError = 'invalid' | 'past' | 'too_far'

export type ScheduledCountdownParts =
  | { kind: 'soon' }
  | { kind: 'minutes'; minutes: number }
  | { kind: 'hours'; hours: number; minutes: number }
  | { kind: 'days'; days: number; hours: number }

export function localTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
  } catch {
    return 'UTC'
  }
}

function pad2(value: number): string {
  return String(value).padStart(2, '0')
}

export function toLocalDateTimeInputValue(date: Date): string {
  if (!Number.isFinite(date.getTime())) return ''
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}T${pad2(date.getHours())}:${pad2(date.getMinutes())}`
}

export function dateFromLocalDateTimeInput(value: string): Date | null {
  const trimmed = value.trim()
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(trimmed)
  if (!match) return null
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const hour = Number(match[4])
  const minute = Number(match[5])
  const second = match[6] ? Number(match[6]) : 0
  const date = new Date(year, month - 1, day, hour, minute, second, 0)
  if (
    !Number.isFinite(date.getTime()) ||
    date.getFullYear() !== year ||
    date.getMonth() !== month - 1 ||
    date.getDate() !== day ||
    date.getHours() !== hour ||
    date.getMinutes() !== minute
  ) {
    return null
  }
  return date
}

export function isoFromLocalDateTimeInput(value: string): string | null {
  const date = dateFromLocalDateTimeInput(value)
  return date ? date.toISOString() : null
}

function roundUpToNextMinute(ms: number): Date {
  return new Date(Math.ceil(ms / 60_000) * 60_000)
}

/**
 * Next local 00:35 (DeepSeek off-peak starts at 00:30 UTC+8; giving a 5-minute
 * margin ensures requests land squarely inside the off-peak billing window).
 */
export function nextOffPeakDate(now = new Date()): Date {
  const candidate = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate(),
    0,
    35,
    0,
    0
  )
  if (candidate.getTime() <= now.getTime() + 2 * 60_000) {
    candidate.setDate(candidate.getDate() + 1)
  }
  return candidate
}

export function tomorrowMorningDate(now = new Date()): Date {
  return new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate() + 1,
    9,
    0,
    0,
    0
  )
}

export function buildScheduledSendPresets(now = new Date()): ScheduledSendPreset[] {
  const nowMs = now.getTime()
  const in30m = roundUpToNextMinute(nowMs + 30 * 60_000)
  const in1h = roundUpToNextMinute(nowMs + 60 * 60_000)
  const offpeak = nextOffPeakDate(now)
  const tomorrow9 = tomorrowMorningDate(now)
  return [
    { id: '30m', date: in30m, iso: in30m.toISOString() },
    { id: '1h', date: in1h, iso: in1h.toISOString() },
    { id: 'offpeak', date: offpeak, iso: offpeak.toISOString() },
    { id: 'tomorrow9', date: tomorrow9, iso: tomorrow9.toISOString() }
  ]
}

export function validateScheduledSendDate(
  date: Date | null,
  now = new Date()
): ScheduledSendValidationError | null {
  if (!date || !Number.isFinite(date.getTime())) return 'invalid'
  const delta = date.getTime() - now.getTime()
  if (delta < SCHEDULED_SEND_MIN_SUBMIT_MS) return 'past'
  if (delta > SCHEDULED_SEND_MAX_AHEAD_MS) return 'too_far'
  return null
}

export function formatScheduledSendBadgeTime(
  iso: string,
  locale: string,
  now = new Date()
): string {
  const date = new Date(iso)
  if (!Number.isFinite(date.getTime())) return ''
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate()
  try {
    if (sameDay) {
      return new Intl.DateTimeFormat(locale, {
        hour: '2-digit',
        minute: '2-digit',
        hour12: false
      }).format(date)
    }
    return new Intl.DateTimeFormat(locale, {
      month: 'numeric',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false
    }).format(date)
  } catch {
    return `${pad2(date.getMonth() + 1)}/${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`
  }
}

export function formatScheduledSendFullTime(iso: string, locale: string): string {
  const date = new Date(iso)
  if (!Number.isFinite(date.getTime())) return iso
  try {
    return new Intl.DateTimeFormat(locale, {
      dateStyle: 'medium',
      timeStyle: 'short'
    }).format(date)
  } catch {
    return date.toLocaleString()
  }
}

export function computeScheduledCountdown(
  target: Date,
  now = new Date()
): ScheduledCountdownParts {
  const diffMs = Math.max(0, target.getTime() - now.getTime())
  const totalMinutes = Math.round(diffMs / 60_000)
  if (totalMinutes <= 1) return { kind: 'soon' }
  if (totalMinutes < 60) return { kind: 'minutes', minutes: totalMinutes }
  const totalHours = Math.floor(totalMinutes / 60)
  const minutes = totalMinutes % 60
  if (totalHours < 24) return { kind: 'hours', hours: totalHours, minutes }
  const days = Math.floor(totalHours / 24)
  const hours = totalHours % 24
  return { kind: 'days', days, hours }
}
