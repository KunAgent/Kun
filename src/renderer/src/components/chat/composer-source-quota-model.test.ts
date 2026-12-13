import { describe, expect, it } from 'vitest'
import type { ProviderQuotaEntry, ProviderQuotaMetric } from '@shared/provider-quota'
import { formatSourceQuota } from './composer-source-quota-model'
import type { SourceQuotaState, SourceQuotaTarget } from './composer-source-types'

const target: SourceQuotaTarget = { kind: 'provider', providerId: 'p', accountId: 'a' }
const blank: SourceQuotaState = { entry: null, loading: false, refreshing: false, stale: false, failed: false }
const entry = (metrics: ProviderQuotaMetric[], options?: Partial<ProviderQuotaEntry>): ProviderQuotaEntry => ({
  providerId: 'p', providerName: 'Provider', accountId: 'a', status: 'available', metrics, ...options
})
const meter = (id: string, label: string, usedPercent: number): ProviderQuotaMetric => ({ id, label, usedPercent, unit: 'percent' })
const show = (quota: ProviderQuotaEntry, model = 'gpt-5', language = 'en') => formatSourceQuota({ ...blank, entry: quota }, target, model, language)

describe('formatSourceQuota', () => {
  it('does not present an allowance for unresolved, local or pooled routes even with a held entry', () => {
    const state = { ...blank, entry: entry([meter('weekly', 'Weekly limit', 0)]) }
    for (const kind of ['local', 'pool', 'unknown'] as const) {
      expect(formatSourceQuota(state, { kind }, '', 'zh-CN')).toMatchObject({ tone: 'muted', metrics: [] })
    }
    expect(formatSourceQuota(state, { ...target, accountId: 'b' }, '', 'en').metrics).toEqual([])
  })

  it('distinguishes loading, a first failure, unsupported quota, credentials and unknown amounts', () => {
    expect(formatSourceQuota({ ...blank, loading: true }, target, '', 'en').text).toBe('Checking quota…')
    expect(formatSourceQuota({ ...blank, failed: true }, target, '', 'en').text).toBe('Could not load quota')
    expect(show(entry([], { status: 'unsupported' })).text).toBe('Quota not supported')
    expect(show(entry([], { status: 'missing_credentials' })).text).toBe('Credentials required')
    expect(show(entry([], { status: 'error', updatedAt: '2026-12-12T00:00:00Z' })).text).toBe('Could not load quota')
    expect(show(entry([])).text).toBe('Quota not reported')
  })

  it('keeps the last reported metrics and ISO times on refresh failure, not a fresh tone', () => {
    const quota = entry([{ ...meter('weekly', 'Weekly limit', 90), resetsAt: '2026-12-12T18:00:00+08:00' }], {
      status: 'error', updatedAt: '2026-12-12T08:00:00+08:00'
    })
    expect(show(quota, '', 'zh-CN')).toEqual({
      text: '剩余 10%', tone: 'muted', note: '上次已知额度', updatedAt: '2026-12-12T00:00:00.000Z',
      metrics: [{ label: '7天', value: '10%', percent: 10, resetsAt: '2026-12-12T10:00:00.000Z' }]
    })
    expect(formatSourceQuota({ ...blank, stale: true, entry: { ...quota, status: 'available' } }, target, '', 'en').note).toBe('Last known quota')
    expect(show({ ...quota, stale: true, updatedAt: undefined }).note).toBe('Last known quota')
  })

  it('uses the tightest remaining proportion in the selected model pool without combining the pools', () => {
    const q = entry([
      meter('gemini-5h', 'Gemini Models · 5h limit', 100),
      meter('other-5h', 'Claude and GPT models · 5h limit', 75),
      meter('other-weekly', 'Claude and GPT models · Weekly limit', 25)
    ])
    expect(show(q)).toMatchObject({ text: '25% left', tone: 'low', metrics: [{ percent: 25 }, { percent: 75 }] })
    expect(show(q, 'vendor/gemini-3-pro')).toMatchObject({ text: '0% left', tone: 'danger', metrics: [{ percent: 0 }] })
    expect(show(q, 'unknown-model')).toMatchObject({ text: 'Quota not reported', metrics: [] })
  })

  it('does not mix differently named Gemini and MiniMax model buckets', () => {
    const q = entry([
      meter('model-gemini-2.5-flash', 'Gemini 2.5 Flash', 95),
      meter('bucket-1', 'gemini-2.5-pro', 55),
      meter('interval-1', 'MiniMax-M2.5 interval quota', 89),
      meter('interval-2', 'MiniMax-M2.7 interval quota', 35)
    ])
    expect(show(q, 'gemini-2.5-pro').metrics.map(({ percent }) => percent)).toEqual([45])
    expect(show(q, 'MiniMax-M2.7').metrics.map(({ percent }) => percent)).toEqual([65])
  })

  it('prefers a reported total and never sums balances or treats local usage as quota', () => {
    const quota = entry([
      { id: 'paid-balance', label: 'Paid balance', unit: 'USD', remaining: 10 },
      { id: 'gift-balance', label: 'Gift balance', unit: 'CNY', remaining: 30 },
      { id: 'total-balance', label: 'Total balance', unit: 'USD', remaining: 0 },
      { id: 'key-budget', label: 'Key budget', unit: 'USD', remaining: 1, usedPercent: 99 }
    ])
    expect(show(quota)).toMatchObject({ text: '$0.00 left', tone: 'normal' })
    expect(show(entry(quota.metrics.slice(0, 2))).text).toBe('Paid balance: $10.00 left')
    expect(show({ ...quota, presetId: 'opencode-go' })).toMatchObject({ metrics: [], note: 'Local usage is not a provider balance.' })
    expect(show(entry([{ id: 'used', label: 'Used', unit: 'USD', used: 10 }, meter('bad', 'Bad', NaN)])).metrics).toEqual([])
  })
})
