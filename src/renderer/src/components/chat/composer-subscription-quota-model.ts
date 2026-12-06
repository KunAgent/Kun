import type { ProviderQuotaEntry, ProviderQuotaMetric } from '@shared/provider-quota'
import {
  groupQuotaMetrics,
  quotaCountText,
  quotaPlanLabel,
  quotaUsedPercent
} from '../usage/quota-view-model'

export type ComposerQuotaWindow = { metric: ProviderQuotaMetric; remainingPercent: number }

const CURSOR_USD_WINDOW_IDS = new Set(['included-plan', 'on-demand', 'team-on-demand'])

const CURSOR_WINDOW_ORDER = [
  'included-plan',
  'auto-composer',
  'api-models',
  'on-demand',
  'team-on-demand'
] as const

const CURSOR_LABEL_KEYS: Record<string, string> = {
  'included-plan': 'subscriptionQuota.cursorIncludedPlan',
  'auto-composer': 'subscriptionQuota.cursorAutoComposer',
  'api-models': 'subscriptionQuota.cursorApiModels',
  'on-demand': 'subscriptionQuota.cursorOnDemand',
  'team-on-demand': 'subscriptionQuota.cursorTeamOnDemand'
}

const CURSOR_PLAN_LABELS: Record<string, string> = {
  pro: 'Pro',
  pro_plus: 'Pro+',
  'pro-plus': 'Pro+',
  'pro+': 'Pro+',
  ultra: 'Ultra',
  free: 'Free',
  free_trial: 'Free Trial',
  team: 'Team',
  teams: 'Teams',
  business: 'Business',
  enterprise: 'Enterprise'
}

const AMOUNT_PERCENT_TOLERANCE = 2

export function composerQuotaWindowSeconds(metric: ProviderQuotaMetric): number | undefined {
  if (metric.windowSeconds !== undefined) return Number.isFinite(metric.windowSeconds) && metric.windowSeconds > 0 ? metric.windowSeconds : undefined
  const label = `${metric.id} ${metric.label}`.toLowerCase()
  if (/\bfive[-_\s]?hour\b/.test(label)) return 18_000
  if (/\bseven[-_\s]?day\b|\bweekly(?:_all)?\b/.test(label)) return 604_800
  const match = /(\d+(?:\.\d+)?)\s*-?\s*(hours?|hrs?|h|days?|d|weeks?|w|minutes?|mins?|m)\b/.exec(label)
  return match ? Number(match[1]) * (match[2].startsWith('h') ? 3_600 : match[2].startsWith('d') ? 86_400 : match[2].startsWith('w') ? 604_800 : 60) : undefined
}

/** Display exact periods, never round a provider's 30-minute or 7.5-hour window. */
export function composerQuotaWindowLabel(metric: ProviderQuotaMetric, t: (key: string, values?: Record<string, unknown>) => string): string {
  const seconds = composerQuotaWindowSeconds(metric)
  const span = !seconds ? undefined
    : seconds === 604_800 ? t('subscriptionQuota.weekly')
      : seconds % 86_400 === 0 ? t('subscriptionQuota.windowDays', { count: seconds / 86_400 })
        : seconds >= 3_600 && Number.isInteger(seconds / 36) ? t('subscriptionQuota.windowHours', { count: seconds / 3_600 })
          : seconds % 60 === 0 ? t('subscriptionQuota.windowMinutes', { count: seconds / 60 }) : undefined
  const cursorLabelKey = CURSOR_LABEL_KEYS[metric.id]
  if (cursorLabelKey) {
    const scope = t(cursorLabelKey)
    return span ? `${scope} · ${span}` : scope
  }
  if (!seconds) return metric.label
  const knownScopes: Record<string, string> = { 'seven-day-sonnet': 'Sonnet', 'seven-day-opus': 'Opus', 'seven-day-oauth-apps': 'OAuth apps' }
  const scope = knownScopes[metric.id] ?? metric.label
    .replace(/\b(?:\d+(?:\.\d+)?\s*-?\s*(?:hours?|hrs?|h|days?|d|weeks?|w|minutes?|mins?|m)|five[-\s]?hour|seven[-\s]?day|weekly(?:_all)?|week|daily)\b/gi, '')
    .replace(/\b(?:usage|quota|window|limit|primary|secondary|rate)\b/gi, '')
    .replace(/^[\s·:–—-]+|[\s·:–—-]+$/g, '').trim()
  return span ? [scope, span].filter(Boolean).join(' · ') : metric.label
}

/**
 * Remaining/limit amount line (e.g. "$12.50 / $20") when a renewing cycle cap
 * matches the displayed percentage. Suppressed if a provider's bonus pool makes
 * the nominal cap disagree with `usedPercent`.
 */
export function composerQuotaCountText(metric: ProviderQuotaMetric, locale?: string): string | undefined {
  if (metric.unit === 'percent' || metric.limit === undefined || !(metric.limit > 0)) return undefined
  const used = metric.used ?? (metric.remaining !== undefined ? metric.limit - metric.remaining : undefined)
  if (used === undefined || !Number.isFinite(used)) return undefined
  const count = quotaCountText(metric, 'left', locale)
  if (!count) return undefined
  if (metric.usedPercent !== undefined && Number.isFinite(metric.usedPercent)) {
    const derivedUsedPercent = Math.min(100, Math.max(0, (used / metric.limit) * 100))
    if (Math.abs(derivedUsedPercent - metric.usedPercent) > AMOUNT_PERCENT_TOLERANCE) return undefined
  }
  return count
}

export function formatComposerPlanSummary(
  providerName: string | undefined,
  summary: string | undefined,
  presetId?: string
): string | undefined {
  const trimmedSummary = summary?.trim()
  if (!trimmedSummary) return undefined
  const trimmedProvider = providerName?.trim()
  let text = trimmedSummary
  if (trimmedProvider) {
    const lowerSummary = trimmedSummary.toLowerCase()
    const lowerProvider = trimmedProvider.toLowerCase()
    if (lowerSummary === lowerProvider) return undefined
    const prefix = `${lowerProvider} · `
    if (lowerSummary.startsWith(prefix)) {
      text = trimmedSummary.slice(prefix.length).trim()
      if (!text) return undefined
    }
  }
  if (presetId === 'cursor-subscription') {
    const known = CURSOR_PLAN_LABELS[text.toLowerCase()]
    if (known) return known
    return quotaPlanLabel(text, providerName) ?? text
  }
  return text
}

/** Unknown percentages stay absent; an exhausted allowance (0% left) is still useful data. */
export function composerQuotaWindows(entry: ProviderQuotaEntry | null | undefined): ComposerQuotaWindow[] {
  if (entry?.status !== 'available') return []
  const isCursor = entry.presetId === 'cursor-subscription'
  const windows = entry.metrics.flatMap((metric): ComposerQuotaWindow[] => {
    const allowCursorUsd = isCursor && metric.unit === 'USD' && CURSOR_USD_WINDOW_IDS.has(metric.id)
    if (metric.unit !== 'percent' && !allowCursorUsd) return []
    // Claude may return the same global weekly window in both API formats.
    if (entry.presetId === 'claude-subscription' && metric.label === 'weekly_all' &&
      entry.metrics.some(other => other.id === 'seven-day' && other.usedPercent === metric.usedPercent && other.resetsAt === metric.resetsAt)) return []
    if (!Number.isFinite(metric.usedPercent) && !(
      Number.isFinite(metric.limit) && metric.limit! > 0 && (Number.isFinite(metric.used) || Number.isFinite(metric.remaining))
    )) return []
    const used = quotaUsedPercent(metric)
    return used !== undefined && Number.isFinite(used) ? [{ metric, remainingPercent: Math.max(0, Math.min(100, 100 - used)) }] : []
  })
  if (groupQuotaMetrics(windows.map((window) => window.metric))) {
    return windows
  }
  if (isCursor) {
    const rank = (id: string): number => {
      const index = CURSOR_WINDOW_ORDER.indexOf(id as (typeof CURSOR_WINDOW_ORDER)[number])
      return index === -1 ? CURSOR_WINDOW_ORDER.length : index
    }
    return windows.sort((left, right) => rank(left.metric.id) - rank(right.metric.id))
  }
  return windows.sort((left, right) => {
    const span = (metric: ProviderQuotaMetric): number => composerQuotaWindowSeconds(metric) ?? Number.POSITIVE_INFINITY
    return span(left.metric) - span(right.metric)
  })
}
