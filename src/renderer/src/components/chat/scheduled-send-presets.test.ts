import { describe, expect, it } from 'vitest'
import {
  SCHEDULED_SEND_MAX_AHEAD_MS,
  buildScheduledSendPresets,
  computeScheduledCountdown,
  dateFromLocalDateTimeInput,
  formatScheduledSendBadgeTime,
  isoFromLocalDateTimeInput,
  nextOffPeakDate,
  toLocalDateTimeInputValue,
  validateScheduledSendDate
} from './scheduled-send-presets'

describe('scheduled-send-presets', () => {
  it('round-trips local datetime input values safely', () => {
    const sample = new Date(2026, 11, 16, 0, 35, 0, 0)
    const formatted = toLocalDateTimeInputValue(sample)
    expect(formatted).toBe('2026-12-16T00:35')
    const parsed = dateFromLocalDateTimeInput(formatted)
    expect(parsed?.getTime()).toBe(sample.getTime())
    expect(isoFromLocalDateTimeInput(formatted)).toBe(sample.toISOString())
    expect(dateFromLocalDateTimeInput('2026-02-31T10:00')).toBeNull()
    expect(dateFromLocalDateTimeInput('invalid')).toBeNull()
  })

  it('picks today 00:35 when before 00:33 and tomorrow 00:35 otherwise', () => {
    const early = new Date(2026, 11, 16, 0, 10, 0, 0)
    const earlyOffPeak = nextOffPeakDate(early)
    expect(earlyOffPeak.getFullYear()).toBe(2026)
    expect(earlyOffPeak.getMonth()).toBe(11)
    expect(earlyOffPeak.getDate()).toBe(16)
    expect(earlyOffPeak.getHours()).toBe(0)
    expect(earlyOffPeak.getMinutes()).toBe(35)

    const evening = new Date(2026, 11, 16, 22, 15, 0, 0)
    const nextDayOffPeak = nextOffPeakDate(evening)
    expect(nextDayOffPeak.getDate()).toBe(17)
    expect(nextDayOffPeak.getHours()).toBe(0)
    expect(nextDayOffPeak.getMinutes()).toBe(35)
  })

  it('builds the four presets in expected order', () => {
    const now = new Date(2026, 11, 16, 21, 10, 15, 0)
    const presets = buildScheduledSendPresets(now)
    expect(presets.map((preset) => preset.id)).toEqual(['30m', '1h', 'offpeak', 'tomorrow9'])
    expect(presets[0]!.date.getTime()).toBeGreaterThanOrEqual(now.getTime() + 30 * 60_000)
    expect(presets[1]!.date.getTime()).toBeGreaterThanOrEqual(now.getTime() + 60 * 60_000)
    expect(presets[2]!.date.getHours()).toBe(0)
    expect(presets[2]!.date.getMinutes()).toBe(35)
    expect(presets[3]!.date.getDate()).toBe(17)
    expect(presets[3]!.date.getHours()).toBe(9)
    expect(presets[3]!.date.getMinutes()).toBe(0)
  })

  it('validates schedule timestamps against past and 30-day upper bound', () => {
    const now = new Date('2026-12-16T10:00:00.000Z')
    expect(validateScheduledSendDate(null, now)).toBe('invalid')
    expect(validateScheduledSendDate(new Date('2026-12-16T10:00:10.000Z'), now)).toBe('past')
    expect(validateScheduledSendDate(new Date('2026-12-16T10:05:00.000Z'), now)).toBeNull()
    expect(
      validateScheduledSendDate(new Date(now.getTime() + SCHEDULED_SEND_MAX_AHEAD_MS + 60_000), now)
    ).toBe('too_far')
  })

  it('computes structured countdown parts and compact badge times', () => {
    const now = new Date(2026, 11, 16, 10, 0, 0, 0)
    expect(computeScheduledCountdown(new Date(now.getTime() + 45_000), now)).toEqual({ kind: 'soon' })
    expect(computeScheduledCountdown(new Date(now.getTime() + 25 * 60_000), now)).toEqual({
      kind: 'minutes',
      minutes: 25
    })
    expect(computeScheduledCountdown(new Date(now.getTime() + 135 * 60_000), now)).toEqual({
      kind: 'hours',
      hours: 2,
      minutes: 15
    })
    expect(computeScheduledCountdown(new Date(now.getTime() + 50 * 60 * 60_000), now)).toEqual({
      kind: 'days',
      days: 2,
      hours: 2
    })

    const sameDayIso = new Date(2026, 11, 16, 23, 45, 0, 0).toISOString()
    expect(formatScheduledSendBadgeTime(sameDayIso, 'en-US', now)).toContain('23:45')
    const nextDayIso = new Date(2026, 11, 17, 0, 35, 0, 0).toISOString()
    expect(formatScheduledSendBadgeTime(nextDayIso, 'en-US', now)).toContain('00:35')
  })
})
