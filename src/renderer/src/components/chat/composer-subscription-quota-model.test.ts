import { describe, expect, it } from 'vitest'
import type { ProviderQuotaEntry } from '@shared/provider-quota'
import {
  composerQuotaCountText,
  composerQuotaWindowLabel,
  composerQuotaWindows,
  formatComposerPlanSummary
} from './composer-subscription-quota-model'
import {
  composerSubscriptionSelection,
  singleReadyProviderAccountId
} from './composer-subscription-selection'
import type { AdeHarnessRow } from '@shared/ade-harnesses'
import { withHarnessReadiness } from '@shared/test-support/harness-readiness'

const entry = (metrics: ProviderQuotaEntry['metrics'], status: ProviderQuotaEntry['status'] = 'available'): ProviderQuotaEntry => ({ providerId: 'test', providerName: 'Test', status, metrics })

describe('composer subscription evidence', () => {
  it('keeps 0% remaining, orders real windows, and omits unknown/nonfinite usage', () => {
    const result = composerQuotaWindows(entry([
      { id: 'weekly', label: 'Weekly', unit: 'percent', usedPercent: 50, windowSeconds: 604_800 },
      { id: 'primary', label: 'Primary', unit: 'percent', usedPercent: 100, windowSeconds: 18_000 },
      { id: 'unknown', label: 'Unknown', unit: 'percent' },
      { id: 'bad', label: 'Bad', unit: 'percent', usedPercent: Number.NaN },
      { id: 'balance', label: 'API balance', unit: 'USD', usedPercent: 40, limit: 10, remaining: 6 },
      { id: 'invalid-limit', label: 'Invalid', unit: 'percent', limit: Infinity, used: 4 }
    ]))
    expect(result.map(({ metric, remainingPercent }) => [metric.id, remainingPercent])).toEqual([['primary', 0], ['weekly', 50]])
    for (const status of ['unsupported', 'missing_credentials', 'error'] as const) {
      expect(composerQuotaWindows(entry([{ id: 'old', label: 'Old', unit: 'percent', usedPercent: 1 }], status))).toEqual([])
    }
  })

  it('displays exact sub-hour and fractional-hour periods without guessing primary', () => {
    const t = (key: string, values?: Record<string, unknown>): string => `${key}${values ? `:${values.count}` : ''}`
    const metric = { id: 'primary', label: 'Primary', unit: 'percent' }
    expect(composerQuotaWindowLabel(metric, t)).toBe('Primary')
    expect(composerQuotaWindowLabel({ ...metric, windowSeconds: 1_800 }, t)).toBe('subscriptionQuota.windowMinutes:30')
    expect(composerQuotaWindowLabel({ ...metric, windowSeconds: 27_000 }, t)).toBe('subscriptionQuota.windowHours:7.5')
    expect(composerQuotaWindowLabel({ ...metric, windowSeconds: 18_000 }, t)).toBe('subscriptionQuota.windowHours:5')
    expect(composerQuotaWindowLabel({ ...metric, windowSeconds: 604_800 }, t)).toBe('subscriptionQuota.weekly')
  })

  it('matches native send routing instead of guessing an account from the model name', () => {
    const input = { enabled: true, harnessId: 'codex', credentialMode: 'native-login', model: 'gpt', modelGroups: [
      { providerId: 'http-account', label: 'API key', accountId: 'api-account', modelIds: ['gpt'] }
    ] }
    expect(composerSubscriptionSelection(input)).toEqual({ harnessId: 'codex', credentialMode: 'native-login', providerId: 'default' })
    expect(composerSubscriptionSelection({ ...input, harnessId: 'antigravity' })).toEqual({ harnessId: 'antigravity', credentialMode: 'native-login', providerId: 'default' })
    expect(composerSubscriptionSelection({ ...input, harnessId: 'devin' })).toEqual({ harnessId: 'devin', credentialMode: 'native-login', providerId: 'default' })
    expect(composerSubscriptionSelection({ ...input, harnessId: 'grok' })).toEqual({ harnessId: 'grok', credentialMode: 'native-login', providerId: 'default' })
    expect(composerSubscriptionSelection({ ...input, harnessId: 'antigravity', credentialMode: 'provider', providerId: 'gemini-subscription' })).toEqual({ harnessId: 'antigravity', credentialMode: 'provider', providerId: 'gemini-subscription' })
    expect(composerSubscriptionSelection({ ...input, harnessId: 'cursor', credentialMode: 'provider', providerId: 'cursor-work' })).toEqual({ harnessId: 'cursor', credentialMode: 'provider', providerId: 'cursor-work' })
    expect(composerSubscriptionSelection({ ...input, harnessId: 'cursor', credentialMode: 'provider', providerId: '' })).toBeUndefined()
    expect(composerSubscriptionSelection({ ...input, providerId: 'personal-native' })?.providerId).toBe('personal-native')
    expect(composerSubscriptionSelection({ ...input, credentialMode: 'provider', providerId: 'http-account' })?.accountId).toBe('api-account')
    expect(composerSubscriptionSelection({ ...input, enabled: false })).toBeUndefined()
    expect(composerSubscriptionSelection({ ...input, credentialMode: 'kun-gateway' })).toBeUndefined()
    expect(composerSubscriptionSelection({ ...input, harnessId: 'kun' })).toBeUndefined()
  })
})


it('labels a one-week or daily window without a stray scope prefix', () => {
  expect(composerQuotaWindowLabel({ id: 'primary', label: '1 week', unit: 'percent', usedPercent: 37, windowSeconds: 604800 },
    key => key === 'subscriptionQuota.weekly' ? 'Weekly' : key)).toBe('Weekly')
  expect(composerQuotaWindowLabel({ id: 'daily', label: 'Daily quota', unit: 'percent', usedPercent: 38, windowSeconds: 86400 },
    (key, values) => `${key}:${values?.count}`)).toBe('subscriptionQuota.windowDays:1')
})

it('shows the Claude global weekly limit only once when the provider returns both formats', () => {
  const windows = composerQuotaWindows({ providerId: 'claude', providerName: 'Claude', presetId: 'claude-subscription', status: 'available', metrics: [
    { id: 'seven-day', label: '7-day usage', unit: 'percent', usedPercent: 66, windowSeconds: 604800 },
    { id: 'limit-1', label: 'weekly_all', unit: 'percent', usedPercent: 66 }
  ] })
  expect(windows).toHaveLength(1)
  expect(windows[0].remainingPercent).toBe(34)
})

it('orders and formats Cursor subscription USD and percent windows without leaking mismatched bonus amounts', () => {
  const cursorEntry: ProviderQuotaEntry = {
    providerId: 'cursor-1',
    providerName: 'Cursor',
    presetId: 'cursor-subscription',
    status: 'available',
    summary: 'pro_plus',
    metrics: [
      { id: 'on-demand', label: 'On-demand usage', unit: 'USD', used: 2.5, limit: 10, remaining: 7.5, usedPercent: 25 },
      { id: 'api-models', label: 'Named model usage', unit: 'percent', usedPercent: 40, windowSeconds: 604_800 },
      { id: 'included-plan', label: 'Included plan usage', unit: 'USD', used: 7.5, limit: 20, remaining: 12.5, usedPercent: 37.5, windowSeconds: 604_800 },
      { id: 'auto-composer', label: 'Auto + Composer usage', unit: 'percent', usedPercent: 10 },
      { id: 'balance', label: 'API balance', unit: 'USD', used: 4, limit: 10, remaining: 6, usedPercent: 40 }
    ]
  }
  const windows = composerQuotaWindows(cursorEntry)
  expect(windows.map(({ metric, remainingPercent }) => [metric.id, remainingPercent])).toEqual([
    ['included-plan', 62.5],
    ['auto-composer', 90],
    ['api-models', 60],
    ['on-demand', 75]
  ])
  const t = (key: string): string => key
  expect(composerQuotaWindowLabel(windows[0].metric, t)).toBe('subscriptionQuota.cursorIncludedPlan · subscriptionQuota.weekly')
  expect(composerQuotaWindowLabel(windows[1].metric, t)).toBe('subscriptionQuota.cursorAutoComposer')
  expect(composerQuotaWindowLabel(windows[3].metric, t)).toBe('subscriptionQuota.cursorOnDemand')
  expect(composerQuotaCountText(windows[0].metric, 'en-US')).toBe('$12.50 / $20.00')
  expect(composerQuotaCountText({
    id: 'included-plan',
    label: 'Included plan usage',
    unit: 'USD',
    used: 15.16,
    limit: 20,
    remaining: 4.84,
    usedPercent: 3.06
  }, 'en-US')).toBeUndefined()
  expect(formatComposerPlanSummary('Cursor', 'pro_plus', 'cursor-subscription')).toBe('Pro+')
  expect(formatComposerPlanSummary('Cursor', 'pro', 'cursor-subscription')).toBe('Pro')
})

it('resolves a unique ready provider account id only when unambiguous', () => {
  const makeRow = (providerIds: string[]): AdeHarnessRow => withHarnessReadiness({
    definition: { id: 'cursor', displayName: 'Cursor', transport: 'cursor-sdk', credentialModes: ['provider'], permissionModes: [], modelSource: 'provider', staticModels: [], builtin: true },
    status: { harnessId: 'cursor', installed: 'yes', login: 'signed-in', checkedAt: '' }
  }, providerIds.map((providerId) => ({ harnessId: 'cursor', credentialMode: 'provider' as const, providerId })))
  expect(singleReadyProviderAccountId(makeRow(['cursor-a']))).toBe('cursor-a')
  expect(singleReadyProviderAccountId(makeRow(['cursor-a', 'cursor-b']))).toBeUndefined()
  expect(singleReadyProviderAccountId(makeRow([]))).toBeUndefined()
})
