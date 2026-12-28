import { describe, expect, it } from 'vitest'
import type { ProviderQuotaEntry, ProviderQuotaMetric } from '@shared/provider-quota'
import {
  classifyQuotaEntries,
  collectLowQuotaAlerts,
  formatCompoundResetIn,
  formatQuotaAmount,
  groupQuotaMetrics,
  quotaAccountLabel,
  quotaCountText,
  quotaFillPercent,
  quotaPace,
  quotaPlanLabel,
  quotaResetParts,
  quotaSeverity,
  quotaUsedPercent,
  quotaWindowName,
  sortMetricGroupsByUrgency,
  tightestQuotaMetric
} from './quota-view-model'

const HOUR = 3_600_000
const NOW = Date.parse('2027-01-15T08:00:00.000Z')

function metric(patch: Partial<ProviderQuotaMetric>): ProviderQuotaMetric {
  return { id: 'm', label: 'Usage', unit: 'percent', ...patch }
}

function entry(providerId: string, patch: Partial<ProviderQuotaEntry>): ProviderQuotaEntry {
  return { providerId, providerName: providerId, status: 'available', metrics: [], ...patch }
}

describe('quota view model', () => {
  it('shows unlimited and zero-limit StepThesis quotas as available without fabricating a percentage', () => {
    const unlimited = entry('stepthesis', { presetId: 'stepthesis', summary: 'Unlimited',
      metrics: [metric({ unit: 'EUR', used: 5 })] })
    const zero = entry('stepthesis-2', { presetId: 'stepthesis',
      metrics: [metric({ unit: 'EUR', used: 0, limit: 0, remaining: 0 })] })
    const sections = classifyQuotaEntries([unlimited, zero])
    expect(sections.allowances).toEqual([unlimited, zero])
    expect(sections.problems).toEqual([])
    expect(quotaPlanLabel(unlimited.summary)).toBe('Unlimited')
    for (const item of sections.allowances) expect(quotaUsedPercent(item.metrics[0]!)).toBeUndefined()
  })

  it('shows guidance rather than cached Go meters, account details or low quota alerts', () => {
    const cached = entry('work', { presetId: 'opencode-go', summary: 'another workspace', metrics: [metric({ usedPercent: 100 })] })
    const sections = classifyQuotaEntries([cached])
    expect(sections.allowances).toEqual([])
    expect(sections.problems).toMatchObject([{ status: 'unsupported', metrics: [], message: expect.stringContaining('cannot verify') }])
    expect(sections.problems[0]).not.toHaveProperty('summary')
    expect(collectLowQuotaAlerts([cached])).toEqual([])
    expect(tightestQuotaMetric(cached)).toBeUndefined()
  })

  it('splits providers into allowances, balances, problems and unsupported', () => {
    const sections = classifyQuotaEntries([
      entry('loose', { metrics: [metric({ id: 'a', usedPercent: 10 })] }),
      entry('tight', { metrics: [metric({ id: 'a', usedPercent: 90 })] }),
      entry('wallet', { metrics: [metric({ id: 'balance', unit: 'USD', remaining: 3 })] }),
      entry('empty', { metrics: [] }),
      entry('broken', { status: 'error' }),
      entry('unknown', { status: 'unsupported' })
    ])
    expect(sections.allowances.map((item) => item.providerId)).toEqual(['tight', 'loose'])
    expect(sections.balances.map((item) => item.providerId)).toEqual(['wallet'])
    expect(sections.problems.map((item) => item.providerId)).toEqual(['empty', 'broken'])
    expect(sections.unsupported.map((item) => item.providerId)).toEqual(['unknown'])
  })

  it('reads the used share from whichever figures a provider gives', () => {
    expect(quotaUsedPercent(metric({ usedPercent: 140 }))).toBe(100)
    expect(quotaUsedPercent(metric({ unit: 'requests', used: 25, limit: 100 }))).toBe(25)
    expect(quotaUsedPercent(metric({ unit: 'requests', remaining: 60, limit: 80 }))).toBe(25)
    expect(quotaUsedPercent(metric({ unit: 'USD', remaining: 5 }))).toBeUndefined()
    expect(quotaFillPercent(30, 'left')).toBe(70)
  })

  it('names windows by span and the models they count', () => {
    expect(quotaWindowName(metric({ id: 'five-hour', label: '5-hour usage', windowSeconds: 18_000 })))
      .toEqual({ span: { unit: 'hours', count: 5 } })
    expect(quotaWindowName(metric({ id: 'seven-day-opus', label: '7-day Opus usage', windowSeconds: 604_800 })))
      .toEqual({ scope: 'Opus', span: { unit: 'days', count: 7 } })
    expect(quotaWindowName(metric({ id: 'additional-0-primary', label: 'Spark - 5h usage', windowSeconds: 18_000 })))
      .toEqual({ scope: 'Spark', span: { unit: 'hours', count: 5 } })
    expect(quotaWindowName(metric({ id: 'interval-0', label: 'MiniMax-M3 interval quota', windowSeconds: 18_000 })))
      .toEqual({ scope: 'MiniMax-M3', span: { unit: 'hours', count: 5 } })
    expect(quotaWindowName(metric({ id: 'included-plan', label: 'Included plan usage' })))
      .toEqual({ raw: 'Included plan' })
  })

  it('places the even-pace line between a window start and its reset', () => {
    const window = metric({ usedPercent: 70, windowSeconds: 10 * 3_600, resetsAt: new Date(NOW + 5 * HOUR).toISOString() })
    expect(quotaPace(window, NOW)).toEqual({ expectedUsedPercent: 50, ahead: true })
    expect(quotaPace({ ...window, usedPercent: 55 }, NOW)?.ahead).toBe(false)
    expect(quotaPace({ ...window, windowSeconds: undefined }, NOW)).toBeUndefined()
    expect(quotaPace({ ...window, resetsAt: new Date(NOW - HOUR).toISOString() }, NOW)).toBeUndefined()
  })

  it('says when a window resets, on the clock and from now', () => {
    const soon = quotaResetParts(new Date(NOW + 2 * HOUR).toISOString(), NOW, 'en')
    expect(soon?.relative).toBe('in 2 hr.')
    const far = quotaResetParts(new Date(NOW + 20 * 24 * HOUR).toISOString(), NOW, 'en')
    expect(far?.relative).toBe('in 20 days')
    expect(quotaResetParts(new Date(NOW - HOUR).toISOString(), NOW, 'en')?.relative).toBeUndefined()
  })

  it('formats amounts as money or counts, with the unit once', () => {
    expect(formatQuotaAmount(86.4, 'CNY', 'zh-CN')).toBe('¥86.40')
    expect(formatQuotaAmount(23.75, 'usd', 'en')).toBe('$23.75')
    expect(formatQuotaAmount(250_000, 'tokens', 'en')).toBe('250K tokens')
    expect(quotaCountText(metric({ unit: 'requests', used: 340, limit: 1_500 }), 'used', 'en'))
      .toBe('340 / 1,500 requests')
    expect(quotaCountText(metric({ unit: 'USD', used: 11.5, limit: 20 }), 'left', 'en'))
      .toBe('$8.50 / $20.00')
    expect(quotaCountText(metric({ usedPercent: 10 }), 'used', 'en')).toBeUndefined()
  })

  it('reads plan names and extracts account addresses even when combined', () => {
    expect(quotaPlanLabel('max')).toBe('Max')
    expect(quotaPlanLabel('team_plus')).toBe('Team Plus')
    expect(quotaPlanLabel('Pro+')).toBe('Pro+')
    expect(quotaPlanLabel('me@example.com')).toBeUndefined()
    expect(quotaAccountLabel('me@example.com')).toBe('me@example.com')
    expect(quotaPlanLabel('Google AI Pro · user@gmail.com')).toBe('Google AI Pro')
    expect(quotaAccountLabel('Google AI Pro · user@gmail.com')).toBe('user@gmail.com')
    expect(quotaPlanLabel('standard-tier · user@gmail.com')).toBe('Standard Tier')
    expect(quotaPlanLabel('Antigravity · user@gmail.com', 'Antigravity')).toBeUndefined()
    expect(quotaPlanLabel('Google AI Pro · user@gmail.com', 'Antigravity')).toBe('Google AI Pro')
    expect(quotaAccountLabel('standard-tier · user@gmail.com')).toBe('user@gmail.com')
  })

  it('groups Antigravity 5h and Weekly model limits and formats compound reset countdowns', () => {
    const grouped = groupQuotaMetrics([
      metric({ id: 'gemini-weekly', label: 'Gemini Models · Weekly limit', usedPercent: 10, windowSeconds: 604_800 }),
      metric({ id: 'gemini-5h', label: 'Gemini Models · 5h limit', usedPercent: 2, windowSeconds: 18_000 }),
      metric({ id: '3p-weekly', label: 'Claude and GPT models · Weekly limit', usedPercent: 0, windowSeconds: 604_800 }),
      metric({ id: '3p-5h', label: 'Claude and GPT models · 5h limit', usedPercent: 0, windowSeconds: 18_000 })
    ])
    expect(grouped).toEqual([
      {
        title: 'Gemini Models',
        items: [
          { metric: expect.objectContaining({ id: 'gemini-weekly' }), windowTitle: 'Weekly limit' },
          { metric: expect.objectContaining({ id: 'gemini-5h' }), windowTitle: '5h limit' }
        ]
      },
      {
        title: 'Claude and GPT models',
        items: [
          { metric: expect.objectContaining({ id: '3p-weekly' }), windowTitle: 'Weekly limit' },
          { metric: expect.objectContaining({ id: '3p-5h' }), windowTitle: '5h limit' }
        ]
      }
    ])

    expect(groupQuotaMetrics([
      metric({ id: 'five-hour', label: '5-hour usage', usedPercent: 40 })
    ])).toBeUndefined()

    expect(formatCompoundResetIn(new Date(NOW + (6 * 24 + 6) * HOUR).toISOString(), NOW)).toBe('Resets in 6d 6h')
    expect(formatCompoundResetIn(new Date(NOW + 4 * HOUR + 25 * 60_000).toISOString(), NOW)).toBe('Resets in 4h 25m')
    expect(formatCompoundResetIn(new Date(NOW - HOUR).toISOString(), NOW)).toBeUndefined()
  })

  it('strips numeric week spans cleanly without leaving a stray digit scope', () => {
    expect(quotaWindowName(metric({ id: 'primary', label: '1-week usage', windowSeconds: 604_800 })))
      .toEqual({ span: { unit: 'days', count: 7 } })
    expect(quotaWindowName(metric({ id: 'spark', label: 'Spark - 1-week usage', windowSeconds: 604_800 })))
      .toEqual({ scope: 'Spark', span: { unit: 'days', count: 7 } })
  })

  it('flags metrics below 30% remaining as warn and below 15% as danger and collects sorted alerts', () => {
    expect(quotaSeverity(70)).toBe('ok')
    expect(quotaSeverity(71)).toBe('warn')
    expect(quotaSeverity(85)).toBe('warn')
    expect(quotaSeverity(86)).toBe('danger')

    const entries = [
      entry('antigravity', {
        metrics: [
          metric({ id: 'gemini-weekly', label: 'Gemini Models · Weekly limit', usedPercent: 77, resetsAt: new Date(NOW + 80 * HOUR).toISOString() }),
          metric({ id: 'claude-weekly', label: 'Claude and GPT models · Weekly limit', usedPercent: 80, resetsAt: new Date(NOW + 25 * HOUR).toISOString() }),
          metric({ id: 'claude-5h', label: 'Claude and GPT models · 5h limit', usedPercent: 0 })
        ]
      }),
      entry('chatgpt', {
        metrics: [metric({ id: 'weekly', label: '1-week usage', usedPercent: 90, resetsAt: new Date(NOW + 20 * HOUR).toISOString() })]
      }),
      entry('devin', {
        metrics: [metric({ id: 'weekly', label: '7-day usage', usedPercent: 11 })]
      })
    ]
    const alerts = collectLowQuotaAlerts(entries)
    expect(alerts.map((item) => `${item.entry.providerId}:${item.metric.id}:${item.severity}`)).toEqual([
      'chatgpt:weekly:danger',
      'antigravity:claude-weekly:warn',
      'antigravity:gemini-weekly:warn'
    ])
    expect(tightestQuotaMetric(entries[0]!)?.metric.id).toBe('claude-weekly')
    const sorted = sortMetricGroupsByUrgency(groupQuotaMetrics(entries[0]!.metrics)!)
    expect(sorted.map((group) => group.title)).toEqual(['Claude and GPT models', 'Gemini Models'])
  })
})
