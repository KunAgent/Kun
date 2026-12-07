import { createHash } from 'node:crypto'
import type { ProviderQuotaMetric } from '../contracts/provider-quota.js'
import { cursorMoneyMetric, firstUsageRecord, percentageMetric } from './provider-subscription-quota-metrics.js'
import {
  clampPercentage, epochToIso, isoDateValue, type JsonRecord,
  numberValue, optionalRecord, requireRecord, stringValue
} from './provider-subscription-quota-support.js'

export const CURSOR_USAGE_SUMMARY_URL = 'https://cursor.com/api/usage-summary'
export const CURSOR_EXCHANGE_API_KEY_URL = 'https://api2.cursor.sh/auth/exchange_user_api_key'
export const CURSOR_CURRENT_PERIOD_USAGE_URL = 'https://api2.cursor.sh/aiserver.v1.DashboardService/GetCurrentPeriodUsage'
export const CURSOR_PLAN_INFO_URL = 'https://api2.cursor.sh/aiserver.v1.DashboardService/GetPlanInfo'
export const CURSOR_SAND_USAGE_STATUS_URL = 'https://api2.cursor.sh/aiserver.v1.DashboardService/GetSandUsageStatus'
export const CURSOR_DASHBOARD_URL = 'https://cursor.com/dashboard?tab=usage'

/**
 * Cursor's renewing subscription allowance identifiers. `included-plan`,
 * `on-demand`, and `team-on-demand` report USD cycle caps alongside `usedPercent`,
 * unlike open-ended API credit balances.
 */
export const CURSOR_SUBSCRIPTION_METER_IDS = new Set([
  'included-plan', 'auto-composer', 'api-models', 'on-demand', 'team-on-demand'
])

const FIVE_HOURS_SECONDS = 5 * 3_600
const ONE_DAY_SECONDS = 86_400
const ONE_WEEK_SECONDS = 7 * ONE_DAY_SECONDS
const WINDOW_MATCH_TOLERANCE_SECONDS = 60
const EXCHANGE_CACHE_MAX_TTL_MS = 5 * 60_000
const EXCHANGE_CACHE_SAFETY_BUFFER_MS = 60_000
const EXCHANGE_CACHE_MIN_TTL_MS = 5_000
const EXCHANGE_CACHE_MAX_ENTRIES = 64

export type CursorQuotaSessionLike = { cookieHeader: string }
export type CursorQuotaRequestInput = { method?: string; headers: Record<string, string>; body?: string }
export type CursorQuotaJsonRequester = (url: string, input: CursorQuotaRequestInput) => Promise<unknown>
export type CursorQuotaResult = { metrics: ProviderQuotaMetric[]; summary?: string; source?: string }
export type CursorJwtIdentity = { userId: string; expiresAtMs?: number; expired: boolean }

export class CursorQuotaAuthorizationError extends Error {
  constructor(message = 'Cursor did not authorize quota access for this credential.') {
    super(message)
    this.name = 'CursorQuotaAuthorizationError'
  }
}

export class CursorQuotaMissingCredentialError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'CursorQuotaMissingCredentialError'
  }
}

const exchangedTokenCache = new Map<string, { accessToken: string; expiresAtMs: number }>()

export function clearCursorAccessTokenCache(): void {
  exchangedTokenCache.clear()
}

function hashSecret(secret: string): string {
  return createHash('sha256').update(secret).digest('hex')
}

export function extractCursorJwtIdentity(token: string, nowMs: number = Date.now()): CursorJwtIdentity | undefined {
  const parts = token.trim().split('.')
  if (parts.length !== 3 || !parts[1]) return undefined
  let claims: JsonRecord | undefined
  try {
    claims = optionalRecord(JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')))
  } catch {
    return undefined
  }
  const userId = stringValue(claims?.sub).split('|').filter(Boolean).at(-1) ?? ''
  if (!/^[\w.-]+$/u.test(userId)) return undefined
  const exp = numberValue(claims?.exp)
  const expiresAtMs = exp !== undefined && exp > 0 ? exp * 1_000 : undefined
  const expired = expiresAtMs !== undefined && expiresAtMs <= nowMs + EXCHANGE_CACHE_SAFETY_BUFFER_MS
  return { userId, ...(expiresAtMs === undefined ? {} : { expiresAtMs }), expired }
}

export function buildCursorSessionCookie(accessToken: string, nowMs: number = Date.now()): string | undefined {
  const identity = extractCursorJwtIdentity(accessToken, nowMs)
  if (!identity || identity.expired) return undefined
  return `WorkosCursorSessionToken=${identity.userId}%3A%3A${accessToken.trim()}`
}

export function parseCursorSessionCookie(cookieHeader: string): { userId: string; accessToken: string } | undefined {
  const match = /(?:^|;\s*)WorkosCursorSessionToken=([^;]+)/u.exec(cookieHeader)
  if (!match?.[1]) return undefined
  let decoded: string
  try {
    decoded = decodeURIComponent(match[1].trim())
  } catch {
    decoded = match[1].trim()
  }
  const separator = decoded.indexOf('::')
  if (separator <= 0) return undefined
  const userId = decoded.slice(0, separator).trim()
  const accessToken = decoded.slice(separator + 2).trim()
  return /^[\w.-]+$/u.test(userId) && accessToken ? { userId, accessToken } : undefined
}

function assertConnectAuthorized(payload: unknown): JsonRecord | undefined {
  const root = optionalRecord(payload)
  if (!root) return undefined
  const code = stringValue(root.code).toLowerCase()
  if (code === 'unauthenticated' || code === 'permission_denied') throw new CursorQuotaAuthorizationError()
  return root
}

function parseCursorTimestamp(value: unknown): string | undefined {
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (!trimmed) return undefined
    if (/^\d+$/u.test(trimmed)) {
      const numeric = Number(trimmed)
      return Number.isSafeInteger(numeric) && numeric > 0 ? epochToIso(numeric) : undefined
    }
    return isoDateValue(trimmed)
  }
  if (typeof value === 'number') return value > 0 ? epochToIso(value) : undefined
  const seconds = numberValue(optionalRecord(value)?.seconds)
  return seconds !== undefined && seconds > 0 ? epochToIso(seconds) : undefined
}

type ParsedCursorPlanInfo = {
  planName?: string
  windowSeconds?: number
  includedUsageResetsAt?: string
  billingCycleEnd?: string
}

function parseCursorPlanInfo(payload: unknown): ParsedCursorPlanInfo {
  const root = optionalRecord(payload)
  const info = optionalRecord(root?.planInfo ?? root?.plan_info)
  if (!info) return {}
  const planName = stringValue(info.planName ?? info.plan_name) || undefined
  const rawPeriod = info.includedUsagePeriod ?? info.included_usage_period
  const isWeekly = rawPeriod === 2 ||
    (typeof rawPeriod === 'string' && /^(?:INCLUDED_USAGE_PERIOD_)?WEEKLY$/iu.test(rawPeriod.trim()))
  const includedUsageResetsAt = parseCursorTimestamp(info.includedUsageResetsAt ?? info.included_usage_resets_at)
  const billingCycleEnd = parseCursorTimestamp(info.billingCycleEnd ?? info.billing_cycle_end)
  return {
    ...(planName ? { planName } : {}),
    ...(isWeekly ? { windowSeconds: ONE_WEEK_SECONDS } : {}),
    ...(includedUsageResetsAt ? { includedUsageResetsAt } : {}),
    ...(billingCycleEnd ? { billingCycleEnd } : {})
  }
}

function ratioPercent(usedValue: unknown, limitValue: unknown): number | undefined {
  const used = numberValue(usedValue)
  const limit = numberValue(limitValue)
  return used !== undefined && limit !== undefined && limit > 0
    ? clampPercentage((used / limit) * 100)
    : undefined
}

function withWindow(metric: ProviderQuotaMetric, windowSeconds?: number): ProviderQuotaMetric {
  return windowSeconds ? { ...metric, windowSeconds } : metric
}

function usdLimitMetric(input: {
  id: string
  label: string
  usedCents?: number
  limitCents?: number
  remainingCents?: number
  explicitPercent?: number
  resetsAt?: string
  windowSeconds?: number
}): ProviderQuotaMetric | undefined {
  const limitCents = input.limitCents
  if (limitCents === undefined || !(limitCents > 0)) return undefined
  const limit = limitCents / 100
  const usedCents = input.usedCents !== undefined
    ? Math.max(0, input.usedCents)
    : input.remainingCents !== undefined ? Math.max(0, limitCents - input.remainingCents) : undefined
  const remainingCents = input.remainingCents !== undefined
    ? Math.max(0, input.remainingCents)
    : usedCents !== undefined ? Math.max(0, limitCents - usedCents) : undefined
  const used = usedCents === undefined ? undefined : usedCents / 100
  const remaining = remainingCents === undefined ? undefined : remainingCents / 100
  const usedPercent = input.explicitPercent !== undefined
    ? clampPercentage(input.explicitPercent)
    : used !== undefined ? clampPercentage((used / limit) * 100) : undefined
  if (usedPercent === undefined) return undefined
  return {
    id: input.id, label: input.label, unit: 'USD', limit, usedPercent,
    ...(used === undefined ? {} : { used }),
    ...(remaining === undefined ? {} : { remaining }),
    ...(input.windowSeconds ? { windowSeconds: input.windowSeconds } : {}),
    ...(input.resetsAt ? { resetsAt: input.resetsAt } : {})
  }
}

function inferKnownWindowSeconds(startIso?: string, endIso?: string): number | undefined {
  if (!startIso || !endIso) return undefined
  const diffSeconds = Math.round((Date.parse(endIso) - Date.parse(startIso)) / 1_000)
  if (!Number.isFinite(diffSeconds) || diffSeconds <= 0) return undefined
  return [FIVE_HOURS_SECONDS, ONE_DAY_SECONDS, ONE_WEEK_SECONDS]
    .find((candidate) => Math.abs(diffSeconds - candidate) <= WINDOW_MATCH_TOLERANCE_SECONDS)
}

export function parseCursorSubscriptionQuota(
  payload: unknown,
  planInfoPayload?: unknown
): { metrics: ProviderQuotaMetric[]; summary?: string } {
  const root = requireRecord(payload, 'Cursor returned an invalid usage response.')
  const planMeta = parseCursorPlanInfo(planInfoPayload)
  const individual = optionalRecord(root.individualUsage)
  const team = optionalRecord(root.teamUsage)
  const plan = optionalRecord(individual?.plan)
  const cycleReset = parseCursorTimestamp(root.billingCycleEnd) ?? planMeta.billingCycleEnd
  const planReset = planMeta.includedUsageResetsAt ?? cycleReset
  const windowSeconds = planMeta.windowSeconds
  const metrics: ProviderQuotaMetric[] = []
  const primary = firstUsageRecord(plan, optionalRecord(individual?.overall), optionalRecord(team?.pooled))
  const primaryMetric = cursorMoneyMetric('included-plan', 'Included plan usage', primary, planReset)
  const explicitPercent = numberValue(plan?.totalPercentUsed)
  if (primaryMetric) {
    metrics.push(withWindow({
      ...primaryMetric,
      ...(explicitPercent === undefined ? {} : { usedPercent: clampPercentage(explicitPercent) })
    }, windowSeconds))
  } else if (explicitPercent !== undefined && plan?.enabled !== false) {
    metrics.push(withWindow(percentageMetric('included-plan', 'Included plan usage', explicitPercent, planReset), windowSeconds))
  }
  const autoPercent = numberValue(plan?.autoPercentUsed)
  if (autoPercent !== undefined) {
    metrics.push(withWindow(percentageMetric('auto-composer', 'Auto + Composer usage', autoPercent, planReset), windowSeconds))
  }
  const apiPercent = numberValue(plan?.apiPercentUsed)
  if (apiPercent !== undefined) {
    metrics.push(withWindow(percentageMetric('api-models', 'Named model usage', apiPercent, planReset), windowSeconds))
  }
  const onDemand = cursorMoneyMetric('on-demand', 'On-demand usage', optionalRecord(individual?.onDemand), cycleReset)
  const teamOnDemand = cursorMoneyMetric('team-on-demand', 'Team on-demand usage', optionalRecord(team?.onDemand), cycleReset)
  if (onDemand) metrics.push(onDemand)
  if (teamOnDemand) metrics.push(teamOnDemand)
  if (!metrics.length) throw new Error('Cursor did not return a recognized plan allowance.')
  const summary = stringValue(root.membershipType) || planMeta.planName
  return { metrics, ...(summary ? { summary } : {}) }
}

export function parseCursorCurrentPeriodUsage(
  payload: unknown,
  planInfoPayload?: unknown
): { metrics: ProviderQuotaMetric[]; summary?: string } {
  const root = assertConnectAuthorized(payload)
  if (!root) throw new Error('Cursor returned an invalid period usage response.')
  const planMeta = parseCursorPlanInfo(planInfoPayload)
  const cycleReset = parseCursorTimestamp(root.billingCycleEnd ?? root.billing_cycle_end) ?? planMeta.billingCycleEnd
  const planReset = planMeta.includedUsageResetsAt ?? cycleReset
  const windowSeconds = planMeta.windowSeconds
  const planUsage = optionalRecord(root.planUsage ?? root.plan_usage)
  const spendLimit = optionalRecord(root.spendLimitUsage ?? root.spend_limit_usage)
  const metrics: ProviderQuotaMetric[] = []

  if (planUsage) {
    const explicitTotal = numberValue(planUsage.totalPercentUsed ?? planUsage.total_percent_used)
    const primary = usdLimitMetric({
      id: 'included-plan',
      label: 'Included plan usage',
      usedCents: numberValue(planUsage.includedSpend ?? planUsage.included_spend) ??
        numberValue(planUsage.totalSpend ?? planUsage.total_spend),
      limitCents: numberValue(planUsage.limit),
      remainingCents: numberValue(planUsage.remaining),
      explicitPercent: explicitTotal,
      resetsAt: planReset,
      windowSeconds
    })
    if (primary) {
      metrics.push(primary)
    } else if (explicitTotal !== undefined) {
      metrics.push(withWindow(percentageMetric('included-plan', 'Included plan usage', explicitTotal, planReset), windowSeconds))
    }
    const autoPercent = numberValue(planUsage.autoPercentUsed ?? planUsage.auto_percent_used) ??
      ratioPercent(planUsage.autoSpend ?? planUsage.auto_spend, planUsage.autoLimit ?? planUsage.auto_limit)
    if (autoPercent !== undefined) {
      metrics.push(withWindow(percentageMetric('auto-composer', 'Auto + Composer usage', autoPercent, planReset), windowSeconds))
    }
    const apiPercent = numberValue(planUsage.apiPercentUsed ?? planUsage.api_percent_used) ??
      ratioPercent(planUsage.apiSpend ?? planUsage.api_spend, planUsage.apiLimit ?? planUsage.api_limit)
    if (apiPercent !== undefined) {
      metrics.push(withWindow(percentageMetric('api-models', 'Named model usage', apiPercent, planReset), windowSeconds))
    }
  }

  if (spendLimit) {
    if (!metrics.some((metric) => metric.id === 'included-plan')) {
      const overall = usdLimitMetric({
        id: 'included-plan', label: 'Included plan usage',
        usedCents: numberValue(spendLimit.overallUsed ?? spendLimit.overall_used),
        limitCents: numberValue(spendLimit.overallLimit ?? spendLimit.overall_limit),
        remainingCents: numberValue(spendLimit.overallRemaining ?? spendLimit.overall_remaining),
        resetsAt: planReset, windowSeconds
      })
      if (overall) metrics.push(overall)
    }
    const individualOnDemand = usdLimitMetric({
      id: 'on-demand', label: 'On-demand usage',
      usedCents: numberValue(spendLimit.individualUsed ?? spendLimit.individual_used),
      limitCents: numberValue(spendLimit.individualLimit ?? spendLimit.individual_limit),
      remainingCents: numberValue(spendLimit.individualRemaining ?? spendLimit.individual_remaining),
      resetsAt: cycleReset
    })
    if (individualOnDemand) metrics.push(individualOnDemand)
    const teamOnDemand = usdLimitMetric({
      id: 'team-on-demand', label: 'Team on-demand usage',
      usedCents: numberValue(spendLimit.pooledUsed ?? spendLimit.pooled_used),
      limitCents: numberValue(spendLimit.pooledLimit ?? spendLimit.pooled_limit),
      remainingCents: numberValue(spendLimit.pooledRemaining ?? spendLimit.pooled_remaining),
      resetsAt: cycleReset
    })
    if (teamOnDemand) metrics.push(teamOnDemand)
  }

  return { metrics, ...(planMeta.planName ? { summary: planMeta.planName } : {}) }
}

export function parseCursorSandUsageStatus(
  payload: unknown,
  planInfoPayload?: unknown
): { metrics: ProviderQuotaMetric[]; summary?: string } {
  const root = assertConnectAuthorized(payload)
  if (!root) return { metrics: [] }
  const planMeta = parseCursorPlanInfo(planInfoPayload)
  const limitZero = root.includedLimitZero === true || root.included_limit_zero === true
  const usagePercent = numberValue(root.usagePercent ?? root.usage_percent)
  const start = parseCursorTimestamp(root.currentPeriodStart ?? root.current_period_start)
  const reset = parseCursorTimestamp(root.nextResetTimestampUtc ?? root.next_reset_timestamp_utc) ??
    planMeta.includedUsageResetsAt ?? planMeta.billingCycleEnd
  const windowSeconds = planMeta.windowSeconds ?? inferKnownWindowSeconds(start, reset)
  const metrics = !limitZero && usagePercent !== undefined
    ? [withWindow(percentageMetric('included-plan', 'Included plan usage', usagePercent, reset), windowSeconds)]
    : []
  const summary = planMeta.planName ||
    stringValue(root.cursorPlanName ?? root.cursor_plan_name) ||
    stringValue(root.grokPlanLabel ?? root.grok_plan_label) ||
    undefined
  return { metrics, ...(summary ? { summary } : {}) }
}

function connectHeaders(accessToken: string): Record<string, string> {
  return {
    Accept: 'application/json',
    'Content-Type': 'application/json',
    'Connect-Protocol-Version': '1',
    Authorization: `Bearer ${accessToken}`
  }
}

async function resolveExchangedAccessToken(
  apiKey: string,
  requestJson: CursorQuotaJsonRequester,
  options: { bypassCache?: boolean; nowMs: number }
): Promise<{ accessToken: string; fromCache: boolean }> {
  const directJwt = extractCursorJwtIdentity(apiKey, options.nowMs)
  if (directJwt) {
    if (directJwt.expired) throw new CursorQuotaAuthorizationError('The Cursor access token expired.')
    return { accessToken: apiKey, fromCache: false }
  }
  const cacheKey = hashSecret(apiKey)
  if (!options.bypassCache) {
    const cached = exchangedTokenCache.get(cacheKey)
    if (cached && cached.expiresAtMs > options.nowMs) return { accessToken: cached.accessToken, fromCache: true }
  } else {
    exchangedTokenCache.delete(cacheKey)
  }
  const payload = assertConnectAuthorized(await requestJson(CURSOR_EXCHANGE_API_KEY_URL, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
    body: '{}'
  }))
  const accessToken = stringValue(payload?.accessToken ?? payload?.access_token)
  if (!accessToken) throw new Error('Cursor did not return an access token for this API key.')
  const identity = extractCursorJwtIdentity(accessToken, options.nowMs)
  const remainingMs = identity?.expiresAtMs !== undefined
    ? identity.expiresAtMs - options.nowMs - EXCHANGE_CACHE_SAFETY_BUFFER_MS
    : EXCHANGE_CACHE_MAX_TTL_MS
  const ttlMs = Math.min(remainingMs, EXCHANGE_CACHE_MAX_TTL_MS)
  if (ttlMs >= EXCHANGE_CACHE_MIN_TTL_MS) {
    while (exchangedTokenCache.size >= EXCHANGE_CACHE_MAX_ENTRIES) {
      const oldest = exchangedTokenCache.keys().next().value
      if (oldest === undefined) break
      exchangedTokenCache.delete(oldest)
    }
    exchangedTokenCache.set(cacheKey, { accessToken, expiresAtMs: options.nowMs + ttlMs })
  }
  return { accessToken, fromCache: false }
}

async function probeUsageWithAccessToken(
  accessToken: string,
  requestJson: CursorQuotaJsonRequester,
  isAuthError: (error: unknown) => boolean,
  nowMs: number,
  options: { skipWebFallback?: boolean } = {}
): Promise<CursorQuotaResult> {
  const headers = connectHeaders(accessToken)
  const planInfoPromise = requestJson(CURSOR_PLAN_INFO_URL, { method: 'POST', headers, body: '{}' }).catch(() => undefined)
  let primaryError: unknown
  let planInfoPayload: unknown
  try {
    const [usagePayload, resolvedPlanInfo] = await Promise.all([
      requestJson(CURSOR_CURRENT_PERIOD_USAGE_URL, { method: 'POST', headers, body: '{}' }),
      planInfoPromise
    ])
    planInfoPayload = resolvedPlanInfo
    const parsed = parseCursorCurrentPeriodUsage(usagePayload, planInfoPayload)
    if (parsed.metrics.length > 0) return { ...parsed, source: 'Cursor usage API' }
    // Unified/Sand plans can omit planUsage in GetCurrentPeriodUsage and report
    // their rolling allowance through GetSandUsageStatus instead.
    try {
      const sandParsed = parseCursorSandUsageStatus(
        await requestJson(CURSOR_SAND_USAGE_STATUS_URL, { method: 'POST', headers, body: '{}' }),
        planInfoPayload
      )
      if (sandParsed.metrics.length > 0) return { ...sandParsed, source: 'Cursor usage API' }
    } catch (sandError) {
      if (isAuthError(sandError)) primaryError = sandError
    }
  } catch (error) {
    primaryError = error
    planInfoPayload = await planInfoPromise
  }

  if (!options.skipWebFallback) {
    const cookieHeader = buildCursorSessionCookie(accessToken, nowMs)
    if (cookieHeader) {
      try {
        const summaryPayload = await requestJson(CURSOR_USAGE_SUMMARY_URL, {
          headers: { Accept: 'application/json', Cookie: cookieHeader }
        })
        return { ...parseCursorSubscriptionQuota(summaryPayload, planInfoPayload), source: 'Cursor usage summary API' }
      } catch (summaryError) {
        if (!primaryError) primaryError = summaryError
      }
    }
  }
  if (primaryError) throw primaryError
  throw new Error('Cursor did not return a recognized plan allowance.')
}

async function probeUsageWithSessionCookie(
  cookieHeader: string,
  requestJson: CursorQuotaJsonRequester,
  isAuthError: (error: unknown) => boolean,
  nowMs: number
): Promise<CursorQuotaResult> {
  try {
    return parseCursorSubscriptionQuota(await requestJson(CURSOR_USAGE_SUMMARY_URL, {
      headers: { Accept: 'application/json', Cookie: cookieHeader }
    }))
  } catch (error) {
    const parsed = parseCursorSessionCookie(cookieHeader)
    const identity = parsed ? extractCursorJwtIdentity(parsed.accessToken, nowMs) : undefined
    if (parsed && identity && !identity.expired) {
      try {
        return await probeUsageWithAccessToken(parsed.accessToken, requestJson, isAuthError, nowMs, {
          skipWebFallback: true
        })
      } catch (rpcError) {
        if (isAuthError(error) || isAuthError(rpcError)) throw new CursorQuotaAuthorizationError()
        throw error
      }
    }
    if (isAuthError(error)) throw new CursorQuotaAuthorizationError()
    throw error
  }
}

export async function probeCursorSubscriptionQuota(
  provider: { apiKey: string; credentialSourceId?: string },
  deps: {
    requestJson: CursorQuotaJsonRequester
    resolveCursorSession: () => Promise<CursorQuotaSessionLike | undefined>
    isAuthError: (error: unknown) => boolean
    now?: () => number
  }
): Promise<CursorQuotaResult> {
  const nowMs = (deps.now ?? Date.now)()
  const isAuth = (error: unknown): boolean => error instanceof CursorQuotaAuthorizationError || deps.isAuthError(error)
  const apiKey = provider.apiKey.trim()

  if (apiKey) {
    let resolved: { accessToken: string; fromCache: boolean }
    try {
      resolved = await resolveExchangedAccessToken(apiKey, deps.requestJson, { nowMs })
    } catch (error) {
      if (isAuth(error)) {
        throw new CursorQuotaMissingCredentialError(
          'The Cursor API key expired or was rejected. Update the Cursor account credential in Settings.'
        )
      }
      throw error
    }
    try {
      return await probeUsageWithAccessToken(resolved.accessToken, deps.requestJson, isAuth, nowMs)
    } catch (error) {
      if (!isAuth(error)) throw error
      let latestAccessToken = resolved.accessToken
      if (resolved.fromCache) {
        try {
          const refreshed = await resolveExchangedAccessToken(apiKey, deps.requestJson, { bypassCache: true, nowMs })
          latestAccessToken = refreshed.accessToken
          return await probeUsageWithAccessToken(latestAccessToken, deps.requestJson, isAuth, nowMs)
        } catch (retryError) {
          if (!isAuth(retryError)) throw retryError
        }
      }
      // If the API key lacks DashboardService scope, reuse a local Cursor.app session
      // strictly when both JWT subjects belong to the exact same Cursor user.
      const expectedUserId = extractCursorJwtIdentity(latestAccessToken, nowMs)?.userId
      if (expectedUserId) {
        const localSession = await deps.resolveCursorSession().catch(() => undefined)
        const localParsed = localSession ? parseCursorSessionCookie(localSession.cookieHeader) : undefined
        if (localSession && localParsed?.userId === expectedUserId) {
          try {
            return await probeUsageWithSessionCookie(localSession.cookieHeader, deps.requestJson, isAuth, nowMs)
          } catch (localError) {
            if (!isAuth(localError)) throw localError
          }
        }
      }
      throw new CursorQuotaMissingCredentialError(
        'This Cursor API key cannot read subscription quota directly. Sign in to the same account in Cursor.app or refresh the key.'
      )
    }
  }

  if (provider.credentialSourceId) {
    throw new CursorQuotaMissingCredentialError(
      'The Cursor connection has no usable credential. Update the Cursor account in Settings.'
    )
  }

  const session = await deps.resolveCursorSession()
  if (!session) {
    throw new CursorQuotaMissingCredentialError(
      'Sign in to Cursor.app on this computer or connect a Cursor API key before refreshing quota.'
    )
  }
  try {
    return await probeUsageWithSessionCookie(session.cookieHeader, deps.requestJson, isAuth, nowMs)
  } catch (error) {
    if (isAuth(error)) {
      throw new CursorQuotaMissingCredentialError(
        'The Cursor.app login expired. Sign in to Cursor.app again before refreshing quota.'
      )
    }
    throw error
  }
}
