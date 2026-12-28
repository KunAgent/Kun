import { useEffect, useRef, useState } from 'react'
import {
  type DailyUsageBucket,
  type DailyUsageRange,
  defaultDailyUsageRange
} from './use-daily-usage'
import { clearRecentUsageResponses, requestUsage } from './usage-request-cache'
import { parseUsageResponse, usageRequestError } from './usage-response'
import {
  invalidateUsageSummaryCache,
  peekUsageSummaryCache,
  readUsageSummaryCache,
  writeUsageSummaryCache,
  type UsageSummaryCacheResult
} from './usage-summary-cache'

export type ModelUsageBucket = Omit<DailyUsageBucket, 'date'> & {
  model: string
  /** External Agents whose turns reported this model's usage. */
  harnessIds?: string[]
}

export type AgentUsageBucket = Omit<DailyUsageBucket, 'date'> & {
  harnessId: string
}

export type ModelUsageScope = 'all' | 'primary' | 'side'

export type ModelUsageSummary = {
  groupBy: 'model'
  scope: ModelUsageScope
  from: string
  to: string
  timezone: string
  buckets: ModelUsageBucket[]
  agents?: AgentUsageBucket[]
  projects?: Array<Omit<DailyUsageBucket, 'date'> & { workspace: string | null }>
  days: DailyUsageBucket[]
  totals: Omit<DailyUsageBucket, 'date'> & {
    days: number
    activeDays: number
  }
}

export type ModelUsageState = {
  usage: ModelUsageSummary | null
  loading: boolean
  loaded: boolean
  error: string | null
  updatedAt?: string
  stale?: boolean
}

type RawUsageCounters = {
  input_tokens?: unknown
  output_tokens?: unknown
  reasoning_tokens?: unknown
  cached_tokens?: unknown
  cache_miss_tokens?: unknown
  total_tokens?: unknown
  cost_usd?: unknown
  cost_cny?: unknown
  reported_cost_usd?: unknown
  reported_cost_cny?: unknown
  value_estimate_usd?: unknown
  value_estimate_cny?: unknown
  value_estimate_coverage?: unknown
  value_estimate_unpriced_requests?: unknown
  token_economy_savings_tokens?: unknown
  turns?: unknown
  thread_count?: unknown
  cache_hit_rate?: unknown
}

type RawModelUsageBucket = RawUsageCounters & {
  model?: unknown
  harness_ids?: unknown
}

type RawAgentUsageBucket = RawUsageCounters & {
  harness_id?: unknown
}

type RawModelUsageDayBucket = RawUsageCounters & {
  date?: unknown
}

type RawModelUsageResponse = {
  group_by?: unknown
  scope?: unknown
  from?: unknown
  to?: unknown
  timezone?: unknown
  buckets?: unknown
  agents?: unknown
  projects?: unknown
  days?: unknown
  totals?: unknown
}

function usageNumber(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

function usageOptionalNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function usageRate(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : null
}

function usageEstimateCoverage(value: unknown): 'complete' | 'partial' | 'unavailable' {
  return value === 'complete' || value === 'partial' ? value : 'unavailable'
}

function normalizeCounters(raw: RawUsageCounters): Omit<DailyUsageBucket, 'date'> {
  const inputTokens = usageNumber(raw.input_tokens)
  const outputTokens = usageNumber(raw.output_tokens)
  const totalTokens = usageNumber(raw.total_tokens) || inputTokens + outputTokens
  return {
    inputTokens,
    outputTokens,
    reasoningTokens: usageNumber(raw.reasoning_tokens),
    cachedTokens: usageNumber(raw.cached_tokens),
    cacheMissTokens: usageNumber(raw.cache_miss_tokens),
    totalTokens,
    costUsd: usageNumber(raw.cost_usd),
    costCny: usageOptionalNumber(raw.cost_cny),
    ...(typeof raw.reported_cost_usd === 'number' ? { reportedCostUsd: raw.reported_cost_usd } : {}),
    ...(typeof raw.reported_cost_cny === 'number' ? { reportedCostCny: raw.reported_cost_cny } : {}),
    valueEstimateUsd: usageNumber(raw.value_estimate_usd),
    valueEstimateCny: usageOptionalNumber(raw.value_estimate_cny),
    valueEstimateCoverage: usageEstimateCoverage(raw.value_estimate_coverage),
    valueEstimateUnpricedRequests: usageNumber(raw.value_estimate_unpriced_requests),
    tokenEconomySavingsTokens: usageNumber(raw.token_economy_savings_tokens),
    turns: usageNumber(raw.turns),
    threadCount: usageNumber(raw.thread_count),
    cacheHitRate: usageRate(raw.cache_hit_rate)
  }
}

function normalizeModelBucket(raw: RawModelUsageBucket): ModelUsageBucket {
  const model = typeof raw.model === 'string' && raw.model.trim() ? raw.model.trim() : 'unknown'
  const harnessIds = Array.isArray(raw.harness_ids)
    ? raw.harness_ids.filter((id): id is string => typeof id === 'string' && Boolean(id.trim()))
    : []
  return {
    model,
    ...normalizeCounters(raw),
    ...(harnessIds.length ? { harnessIds } : {})
  }
}

function normalizeAgentBucket(raw: RawAgentUsageBucket): AgentUsageBucket {
  const harnessId = typeof raw.harness_id === 'string' && raw.harness_id.trim() ? raw.harness_id.trim() : 'unknown'
  return {
    harnessId,
    ...normalizeCounters(raw)
  }
}

function normalizeDayBucket(raw: RawModelUsageDayBucket): DailyUsageBucket {
  return {
    date: typeof raw.date === 'string' ? raw.date : '',
    ...normalizeCounters(raw)
  }
}

function normalizeTotals(raw: RawUsageCounters & { days?: unknown; active_days?: unknown }): ModelUsageSummary['totals'] {
  return {
    ...normalizeCounters(raw),
    days: usageNumber(raw.days),
    activeDays: usageNumber(raw.active_days)
  }
}

export function buildModelUsagePath(range: DailyUsageRange, scope: ModelUsageScope = 'primary'): string {
  const params = new URLSearchParams()
  params.set('group_by', 'model')
  params.set('scope', scope)
  params.set('from', range.from)
  params.set('to', range.to)
  params.set('timezone', range.timezone)
  return `/v1/usage?${params.toString()}`
}

function normalizeScope(raw: unknown): ModelUsageScope {
  return raw === 'all' || raw === 'primary' || raw === 'side' ? raw : 'all'
}

export function normalizeModelUsageResponse(raw: RawModelUsageResponse): ModelUsageSummary {
  const buckets = Array.isArray(raw.buckets)
    ? raw.buckets.map((item) => normalizeModelBucket((item ?? {}) as RawModelUsageBucket))
    : []
  const agents = Array.isArray(raw.agents)
    ? raw.agents.map((item) => normalizeAgentBucket((item ?? {}) as RawAgentUsageBucket))
    : []
  const days = Array.isArray(raw.days)
    ? raw.days
        .map((item) => normalizeDayBucket((item ?? {}) as RawModelUsageDayBucket))
        .filter((bucket) => bucket.date)
    : []
  return {
    groupBy: 'model',
    scope: normalizeScope(raw.scope),
    from: typeof raw.from === 'string' ? raw.from : days[0]?.date ?? '',
    to: typeof raw.to === 'string' ? raw.to : days[days.length - 1]?.date ?? '',
    timezone: typeof raw.timezone === 'string' && raw.timezone.trim() ? raw.timezone : '',
    buckets,
    agents,
    projects: Array.isArray(raw.projects) ? raw.projects.map((item) => {
      const project = (item ?? {}) as RawUsageCounters & { workspace?: unknown }
      return { ...normalizeCounters(project), workspace: typeof project.workspace === 'string' ? project.workspace : null }
    }) : undefined,
    days,
    totals: normalizeTotals((raw.totals ?? {}) as RawUsageCounters & { days?: unknown; active_days?: unknown })
  }
}

export async function loadModelUsage(
  range: DailyUsageRange,
  scope: ModelUsageScope,
  generation?: string | number
): Promise<ModelUsageSummary | null> {
  if (typeof window.kunGui?.runtimeRequest !== 'function') return null
  const response = await requestUsage(buildModelUsagePath(range, scope), 'model usage', generation)
  if (!response.ok || !response.body.trim()) {
    throw usageRequestError('model usage', response.status, response.body)
  }
  const parsed = parseUsageResponse<RawModelUsageResponse>(response.body, 'model usage')
  if (parsed.group_by !== 'model') {
    throw new Error('model usage response did not use model grouping')
  }
  return normalizeModelUsageResponse(parsed)
}

function fromCache(cached: UsageSummaryCacheResult<ModelUsageSummary>, refreshing: boolean): ModelUsageState {
  return {
    usage: cached.value,
    loading: cached.stale || refreshing,
    loaded: true,
    error: null,
    updatedAt: cached.updatedAt,
    stale: cached.stale
  }
}

export function useModelUsageState(
  enabled: boolean,
  refreshKey: unknown,
  days: number,
  scope: ModelUsageScope,
  day?: string | null,
  options?: { revision: number; keepCached: boolean }
): ModelUsageState {
  const revision = options?.revision
  const keepCached = options?.keepCached ?? false
  const selected = day?.trim() ?? ''
  const date = /^\d{4}-\d{2}-\d{2}$/.test(selected) ? new Date(`${selected}T00:00:00Z`) : null
  const pinned = date && Number.isFinite(date.getTime()) && date.toISOString().startsWith(selected)
  const range = defaultDailyUsageRange(new Date(), pinned ? 1 : days, 1)
  const from = pinned ? selected : range.from
  const to = pinned ? selected : range.to
  const timezone = range.timezone
  const path = buildModelUsagePath({ from, to, timezone }, scope)
  const [snapshot, setSnapshot] = useState<{
    path: string
    refreshKey: unknown
    revision?: number
    state: ModelUsageState
  } | null>(null)
  const previousRefreshKey = useRef(refreshKey)

  useEffect(() => {
    if (!enabled) return
    let cancelled = false
    const setState = (state: ModelUsageState): void => {
      if (!cancelled) setSnapshot({ path, refreshKey, revision, state })
    }
    const explicitRefresh = !Object.is(previousRefreshKey.current, refreshKey)
    previousRefreshKey.current = refreshKey
    if (explicitRefresh && keepCached) {
      // Bypass both cache layers for this range only. A remount can still
      // join the same pending request, even if another period is refreshed.
      invalidateUsageSummaryCache(path)
      clearRecentUsageResponses(path)
    }
    const cached = readUsageSummaryCache<ModelUsageSummary>(path, Date.now(), revision)
    if (cached && (!explicitRefresh || keepCached)) {
      setState(fromCache(cached, explicitRefresh))
      if (!cached.stale && !explicitRefresh) return
    } else {
      // The previous period/scope must not appear under the new selection.
      setState({ usage: null, loading: true, loaded: false, error: null, stale: false })
    }
    const generation = revision === undefined ? String(refreshKey) : `summary:${revision}`
    void loadModelUsage({ from, to, timezone }, scope, generation)
      .then((usage) => {
        // A dismissed popover can still warm its own path. The original turn
        // revision travels with the result; it cannot satisfy a newer turn.
        if (cancelled && !keepCached) return
        if (!usage) {
          if (keepCached) throw new Error('Usage is unavailable')
          setState({ usage: null, loading: false, loaded: true, error: null, stale: false })
          return
        }
        const stored = writeUsageSummaryCache(path, usage, Date.now(), revision)
        setState({
          usage,
          loading: false,
          loaded: true,
          error: null,
          updatedAt: stored.updatedAt,
          stale: false
        })
      })
      .catch((error) => {
        if (!cancelled) {
          const message = error instanceof Error ? error.message : String(error)
          setState({
            usage: cached?.value ?? null,
            loading: false,
            loaded: Boolean(cached),
            error: message,
            ...(cached ? { updatedAt: cached.updatedAt } : {}),
            stale: Boolean(cached)
          })
        }
      })
    return () => {
      cancelled = true
    }
  }, [enabled, from, keepCached, path, refreshKey, revision, scope, timezone, to])

  // Only the exact period/scope may be painted before the effect runs.
  if (snapshot?.path !== path || snapshot.revision !== revision || !Object.is(snapshot.refreshKey, refreshKey)) {
    if (enabled && keepCached) {
      const cached = peekUsageSummaryCache<ModelUsageSummary>(path, Date.now(), revision)
      if (cached) return fromCache(cached, Boolean(snapshot && !Object.is(snapshot.refreshKey, refreshKey)))
    }
    return { usage: null, loading: enabled, loaded: false, error: null, stale: false }
  }
  return enabled ? snapshot.state : { ...snapshot.state, loading: false, error: null }
}
