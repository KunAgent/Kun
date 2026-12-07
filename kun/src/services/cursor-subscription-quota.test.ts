import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  clearCursorAccessTokenCache,
  CURSOR_CURRENT_PERIOD_USAGE_URL,
  CURSOR_EXCHANGE_API_KEY_URL,
  CURSOR_PLAN_INFO_URL,
  CURSOR_SAND_USAGE_STATUS_URL,
  CURSOR_USAGE_SUMMARY_URL,
  CursorQuotaMissingCredentialError,
  parseCursorCurrentPeriodUsage,
  parseCursorSandUsageStatus,
  parseCursorSubscriptionQuota,
  probeCursorSubscriptionQuota,
  type CursorQuotaJsonRequester
} from './cursor-subscription-quota.js'

function fakeJwt(sub: string, expSeconds: number): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url')
  const payload = Buffer.from(JSON.stringify({ sub, exp: expSeconds })).toString('base64url')
  return `${header}.${payload}.sig`
}

class FakeAuthError extends Error {
  readonly status = 403
}

const NOW_MS = Date.parse('2026-12-06T12:00:00.000Z')
const FUTURE_EXP = Math.floor(NOW_MS / 1_000) + 3_600

describe('cursor subscription quota', () => {
  afterEach(() => {
    clearCursorAccessTokenCache()
  })

  it('parses GetCurrentPeriodUsage with weekly GetPlanInfo metadata and spend limits', () => {
    const parsed = parseCursorCurrentPeriodUsage(
      {
        billingCycleStart: String(Date.parse('2026-12-01T00:00:00.000Z')),
        billingCycleEnd: String(Date.parse('2027-01-01T00:00:00.000Z')),
        enabled: true,
        planUsage: {
          totalSpend: 900,
          includedSpend: 750,
          remaining: 1_250,
          limit: 2_000,
          autoPercentUsed: 18.5,
          apiPercentUsed: 42,
          totalPercentUsed: 37.5
        },
        spendLimitUsage: {
          individualUsed: 250,
          individualLimit: 1_000,
          individualRemaining: 750,
          pooledUsed: 500,
          pooledLimit: 5_000,
          pooledRemaining: 4_500
        }
      },
      {
        planInfo: {
          planName: 'Pro+',
          includedUsagePeriod: 'INCLUDED_USAGE_PERIOD_WEEKLY',
          includedUsageResetsAt: String(Date.parse('2026-12-13T00:00:00.000Z'))
        }
      }
    )

    expect(parsed.summary).toBe('Pro+')
    expect(parsed.metrics).toEqual([
      {
        id: 'included-plan',
        label: 'Included plan usage',
        unit: 'USD',
        used: 7.5,
        limit: 20,
        remaining: 12.5,
        usedPercent: 37.5,
        windowSeconds: 604_800,
        resetsAt: '2026-12-13T00:00:00.000Z'
      },
      {
        id: 'auto-composer',
        label: 'Auto + Composer usage',
        unit: 'percent',
        usedPercent: 18.5,
        windowSeconds: 604_800,
        resetsAt: '2026-12-13T00:00:00.000Z'
      },
      {
        id: 'api-models',
        label: 'Named model usage',
        unit: 'percent',
        usedPercent: 42,
        windowSeconds: 604_800,
        resetsAt: '2026-12-13T00:00:00.000Z'
      },
      {
        id: 'on-demand',
        label: 'On-demand usage',
        unit: 'USD',
        used: 2.5,
        limit: 10,
        remaining: 7.5,
        usedPercent: 25,
        resetsAt: '2027-01-01T00:00:00.000Z'
      },
      {
        id: 'team-on-demand',
        label: 'Team on-demand usage',
        unit: 'USD',
        used: 5,
        limit: 50,
        remaining: 45,
        usedPercent: 10,
        resetsAt: '2027-01-01T00:00:00.000Z'
      }
    ])
  })

  it('parses percentage-only planUsage and usage-summary responses when nominal limit is absent', () => {
    expect(parseCursorCurrentPeriodUsage({
      billing_cycle_end: '2027-01-01T00:00:00.000Z',
      plan_usage: { total_percent_used: 14, auto_spend: 200, auto_limit: 1_000 }
    })).toEqual({
      metrics: [
        {
          id: 'included-plan',
          label: 'Included plan usage',
          unit: 'percent',
          usedPercent: 14,
          resetsAt: '2027-01-01T00:00:00.000Z'
        },
        {
          id: 'auto-composer',
          label: 'Auto + Composer usage',
          unit: 'percent',
          usedPercent: 20,
          resetsAt: '2027-01-01T00:00:00.000Z'
        }
      ]
    })

    expect(parseCursorSubscriptionQuota({
      membershipType: 'ultra',
      billingCycleEnd: '2027-01-01T00:00:00.000Z',
      individualUsage: { plan: { enabled: true, totalPercentUsed: 8.5 } }
    })).toEqual({
      summary: 'ultra',
      metrics: [
        {
          id: 'included-plan',
          label: 'Included plan usage',
          unit: 'percent',
          usedPercent: 8.5,
          resetsAt: '2027-01-01T00:00:00.000Z'
        }
      ]
    })
  })

  it('parses GetSandUsageStatus and infers exact known rolling windows', () => {
    expect(parseCursorSandUsageStatus({
      currentPeriodStart: '2026-12-01T00:00:00.000Z',
      nextResetTimestampUtc: '2026-12-08T00:00:00.000Z',
      usagePercent: 31.5,
      cursorPlanName: 'Ultra'
    })).toEqual({
      summary: 'Ultra',
      metrics: [
        {
          id: 'included-plan',
          label: 'Included plan usage',
          unit: 'percent',
          usedPercent: 31.5,
          windowSeconds: 604_800,
          resetsAt: '2026-12-08T00:00:00.000Z'
        }
      ]
    })
  })

  it('exchanges a Cursor API key, caches the access token, and refreshes once on auth failure', async () => {
    const token1 = fakeJwt('auth0|user_alpha', FUTURE_EXP)
    const token2 = fakeJwt('auth0|user_alpha', FUTURE_EXP + 600)
    let exchangeCount = 0
    let rejectToken1 = false
    const requestJson = vi.fn<CursorQuotaJsonRequester>(async (url, input) => {
      if (url === CURSOR_EXCHANGE_API_KEY_URL) {
        expect(input.headers.Authorization).toBe('Bearer key_alpha_secret')
        exchangeCount += 1
        return { accessToken: exchangeCount === 1 ? token1 : token2 }
      }
      if (url === CURSOR_PLAN_INFO_URL) {
        return { planInfo: { planName: 'Pro' } }
      }
      if (url === CURSOR_CURRENT_PERIOD_USAGE_URL) {
        if (rejectToken1 && input.headers.Authorization === `Bearer ${token1}`) {
          throw new FakeAuthError('expired')
        }
        return {
          billingCycleEnd: String(Date.parse('2027-01-01T00:00:00.000Z')),
          planUsage: { includedSpend: 400, limit: 2_000, remaining: 1_600, totalPercentUsed: 20 }
        }
      }
      if (url === CURSOR_USAGE_SUMMARY_URL) {
        throw new FakeAuthError('expired')
      }
      throw new Error(`Unexpected URL: ${url}`)
    })
    const resolveCursorSession = vi.fn(async () => undefined)
    const deps = {
      requestJson,
      resolveCursorSession,
      isAuthError: (error: unknown) => error instanceof FakeAuthError,
      now: () => NOW_MS
    }

    const first = await probeCursorSubscriptionQuota({ apiKey: 'key_alpha_secret' }, deps)
    const second = await probeCursorSubscriptionQuota({ apiKey: 'key_alpha_secret' }, deps)
    expect(first.summary).toBe('Pro')
    expect(second.metrics[0]?.usedPercent).toBe(20)
    expect(exchangeCount).toBe(1)

    rejectToken1 = true
    const third = await probeCursorSubscriptionQuota({ apiKey: 'key_alpha_secret' }, deps)
    expect(third.metrics[0]?.usedPercent).toBe(20)
    expect(exchangeCount).toBe(2)
    expect(resolveCursorSession).not.toHaveBeenCalled()
    expect(JSON.stringify(third)).not.toMatch(/key_alpha_secret|sig/)
  })

  it('never falls back to local Cursor.app session when API key exchange is rejected', async () => {
    const resolveCursorSession = vi.fn(async () => ({
      cookieHeader: `WorkosCursorSessionToken=user_other%3A%3A${fakeJwt('user_other', FUTURE_EXP)}`
    }))
    await expect(probeCursorSubscriptionQuota(
      { apiKey: 'key_bad_secret' },
      {
        requestJson: async () => { throw new FakeAuthError('unauthorized') },
        resolveCursorSession,
        isAuthError: (error) => error instanceof FakeAuthError,
        now: () => NOW_MS
      }
    )).rejects.toBeInstanceOf(CursorQuotaMissingCredentialError)
    expect(resolveCursorSession).not.toHaveBeenCalled()
  })

  it('falls back to GetSandUsageStatus when GetCurrentPeriodUsage reports no metrics', async () => {
    const token = fakeJwt('user_sand', FUTURE_EXP)
    const result = await probeCursorSubscriptionQuota(
      { apiKey: 'key_sand' },
      {
        requestJson: async (url) => {
          if (url === CURSOR_EXCHANGE_API_KEY_URL) return { accessToken: token }
          if (url === CURSOR_CURRENT_PERIOD_USAGE_URL) return { enabled: false }
          if (url === CURSOR_PLAN_INFO_URL) return { planInfo: { planName: 'Pro' } }
          if (url === CURSOR_SAND_USAGE_STATUS_URL) {
            return { usagePercent: 45, nextResetTimestampUtc: '2026-12-13T00:00:00.000Z' }
          }
          throw new Error(`Unexpected URL: ${url}`)
        },
        resolveCursorSession: async () => undefined,
        isAuthError: () => false,
        now: () => NOW_MS
      }
    )
    expect(result).toMatchObject({
      summary: 'Pro',
      metrics: [{ id: 'included-plan', unit: 'percent', usedPercent: 45 }]
    })
  })

  it('reuses a local Cursor.app session on API key scope denial only when userId matches exactly', async () => {
    const apiToken = fakeJwt('google-oauth2|user_same', FUTURE_EXP)
    const sameAppToken = fakeJwt('google-oauth2|user_same', FUTURE_EXP + 300)
    const otherAppToken = fakeJwt('google-oauth2|user_different', FUTURE_EXP + 300)

    const runWithLocal = (localUserId: string, localToken: string) =>
      probeCursorSubscriptionQuota(
        { apiKey: 'key_scoped' },
        {
          requestJson: async (url, input) => {
            if (url === CURSOR_EXCHANGE_API_KEY_URL) return { accessToken: apiToken }
            if (url === CURSOR_USAGE_SUMMARY_URL) {
              if (input.headers.Cookie?.includes(sameAppToken)) {
                return {
                  membershipType: 'pro',
                  billingCycleEnd: '2027-01-01T00:00:00.000Z',
                  individualUsage: { plan: { used: 500, limit: 2_000, totalPercentUsed: 25 } }
                }
              }
              throw new FakeAuthError('forbidden')
            }
            if (url === CURSOR_CURRENT_PERIOD_USAGE_URL) throw new FakeAuthError('forbidden')
            if (url === CURSOR_PLAN_INFO_URL) throw new FakeAuthError('forbidden')
            throw new Error(`Unexpected URL: ${url}`)
          },
          resolveCursorSession: async () => ({
            cookieHeader: `WorkosCursorSessionToken=${localUserId}%3A%3A${localToken}`
          }),
          isAuthError: (error) => error instanceof FakeAuthError,
          now: () => NOW_MS
        }
      )

    await expect(runWithLocal('user_different', otherAppToken)).rejects.toBeInstanceOf(
      CursorQuotaMissingCredentialError
    )
    const matched = await runWithLocal('user_same', sameAppToken)
    expect(matched).toMatchObject({
      summary: 'pro',
      metrics: [{ id: 'included-plan', usedPercent: 25 }]
    })
  })

  it('falls back to DashboardService RPC when local Cursor.app usage-summary returns 403', async () => {
    const appToken = fakeJwt('auth0|user_cf', FUTURE_EXP)
    const result = await probeCursorSubscriptionQuota(
      { apiKey: '' },
      {
        requestJson: async (url, input) => {
          if (url === CURSOR_USAGE_SUMMARY_URL) throw new FakeAuthError('cloudflare')
          if (url === CURSOR_PLAN_INFO_URL) return { planInfo: { planName: 'Pro' } }
          if (url === CURSOR_CURRENT_PERIOD_USAGE_URL) {
            expect(input.headers.Authorization).toBe(`Bearer ${appToken}`)
            return {
              billingCycleEnd: '2027-01-01T00:00:00.000Z',
              planUsage: { autoPercentUsed: 12, apiPercentUsed: 34, totalPercentUsed: 22 }
            }
          }
          throw new Error(`Unexpected URL: ${url}`)
        },
        resolveCursorSession: async () => ({
          cookieHeader: `WorkosCursorSessionToken=user_cf%3A%3A${appToken}`
        }),
        isAuthError: (error) => error instanceof FakeAuthError,
        now: () => NOW_MS
      }
    )
    expect(result.metrics.map((metric) => [metric.id, metric.usedPercent])).toEqual([
      ['included-plan', 22],
      ['auto-composer', 12],
      ['api-models', 34]
    ])
  })

  it('refuses ambient Cursor.app session when a protected credential binding is missing', async () => {
    const resolveCursorSession = vi.fn(async () => ({
      cookieHeader: `WorkosCursorSessionToken=user_local%3A%3A${fakeJwt('user_local', FUTURE_EXP)}`
    }))
    await expect(probeCursorSubscriptionQuota(
      { apiKey: '', credentialSourceId: 'model-connection:cursor-1' },
      {
        requestJson: async () => { throw new Error('should not fetch') },
        resolveCursorSession,
        isAuthError: () => false,
        now: () => NOW_MS
      }
    )).rejects.toBeInstanceOf(CursorQuotaMissingCredentialError)
    expect(resolveCursorSession).not.toHaveBeenCalled()
  })
})
