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

  it('separates Codex primary and secondary from Spark, matching whole model tokens', () => {
    const q = entry([
      meter('primary', '5h usage', 100), meter('secondary', '7d usage', 60),
      meter('additional-0-primary', 'Spark - 5h usage', 10), meter('additional-0-secondary', 'Spark - 7d usage', 20)
    ], { presetId: 'codex' })
    expect(show(q, 'vendor/GPT-5.3-Codex-Spark')).toMatchObject({ text: '80% left', metrics: [{ percent: 90 }, { percent: 80 }] })
    expect(show(q, 'gpt-5.3-codex-sparkle').metrics.map((m) => m.percent)).toEqual([0, 40])
    expect(show({ ...q, metrics: q.metrics.slice(0, 2) }, 'codex-spark').metrics).toEqual([])
  })

  it('keeps shared Claude windows alongside the selected family only', () => {
    const q = entry([
      meter('five-hour', '5h usage', 50), meter('seven-day-sonnet', 'Sonnet', 10),
      meter('seven-day-opus', 'Opus', 90), meter('seven-day-oauth-apps', 'OAuth apps', 100)
    ], { presetId: 'claude-subscription' })
    expect(show(q, 'claude-sonnet-4').text).toBe('50% left')
    expect(show(q, 'claude-opus-4').text).toBe('10% left')
  })

  it('explains unverifiable Go ownership even for unsupported or previously cached readings', () => {
    expect(show(entry([], { presetId: 'opencode-go', status: 'unsupported' }), '', 'zh-CN')).toMatchObject({
      text: '无法验证额度归属', note: expect.stringContaining('是否属于此账号'), tone: 'muted', metrics: []
    })
    const old = entry([meter('weekly', 'Weekly', 99)], { source: 'OpenCode Go subscription usage' })
    expect(show(old)).toMatchObject({ text: 'Quota ownership unverified', note: expect.stringContaining('cannot verify'), metrics: [] })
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

  it('combines shared MiniMax windows with limits specific to the selected chat model', () => {
    const q = entry([
      meter('interval-0', 'general interval quota', 15),
      meter('weekly-0', 'General weekly quota', 40),
      meter('interval-1', 'MiniMax-M4 interval quota', 60),
      meter('weekly-2', 'MiniMax-M2.5 weekly quota', 99),
      meter('interval-3', 'video interval quota', 100)
    ], { presetId: 'minimax' })
    expect(show(q, 'MiniMax-M4')).toMatchObject({
      text: '40% left', metrics: [{ percent: 85 }, { percent: 60 }, { percent: 40 }]
    })
    expect(show(q, 'DeepSeek-Flash', 'zh-CN')).toMatchObject({
      text: '剩余 60%', metrics: [{ label: '区间额度', percent: 85 }, { label: '7天', percent: 60 }]
    })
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
    expect(show({ ...quota, source: 'Local usage estimate' })).toMatchObject({ metrics: [], note: 'Local usage is not a provider balance.' })
    expect(show(entry([{ id: 'used', label: 'Used', unit: 'USD', used: 10 }, meter('bad', 'Bad', NaN)])).metrics).toEqual([])
  })
})
