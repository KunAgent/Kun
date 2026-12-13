import type { ProviderQuotaEntry, ProviderQuotaMetric } from '@shared/provider-quota'
import {
  formatPercent,
  formatQuotaAmount,
  parseGroupedMetricLabel,
  quotaFillPercent,
  quotaUsedPercent,
  quotaWindowName,
  tightestQuotaMetric
} from '../usage/quota-view-model'
import type { SourceQuotaState, SourceQuotaTarget } from './composer-source-types'

type QuotaMetricDisplay = { label: string; value: string; percent?: number; resetsAt?: string }
type SourceQuotaDisplay = {
  text: string
  tone: 'normal' | 'good' | 'low' | 'danger' | 'muted'
  note?: string
  updatedAt?: string
  metrics: QuotaMetricDisplay[]
}

const COPY = {
  en: {
    unknown: 'Quota not reported', local: 'Local source', pool: 'Shared routing pool',
    unsupported: 'Quota not supported', missing_credentials: 'Credentials required',
    loading: 'Checking quota…', error: 'Could not load quota', stale: 'Last known quota',
    localNote: 'Local usage is not a provider balance.', poolNote: 'The selected route determines the quota.',
    left: (value: string) => `${value} left`
  },
  zh: {
    unknown: '未提供额度', local: '本机来源', pool: '共享路由池',
    unsupported: '不支持查询额度', missing_credentials: '需要凭据',
    loading: '正在查询额度…', error: '无法读取额度', stale: '上次已知额度',
    localNote: '本机用量不是服务商余额。', poolNote: '额度取决于实际选中的路由。',
    left: (value: string) => `剩余 ${value}`
  }
}

function iso(value: string | undefined): string | undefined {
  const timestamp = value ? Date.parse(value) : NaN
  return Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : undefined
}

function finite(value: number | undefined): value is number {
  return value !== undefined && Number.isFinite(value)
}

function tokens(model: string): string[] {
  return (model.toLowerCase().split('/').at(-1) ?? '').split(/[^a-z\d]+/).filter(Boolean)
}

function matchesScope(model: string[], scope: string): boolean {
  const key = tokens(scope)
  // Match complete model tokens in order, not arbitrary substrings (e.g. Spark vs Sparkle).
  return key.length > 0 && model.some((_, index) => key.every((token, offset) => model[index + offset] === token))
}

function forModel(entry: ProviderQuotaEntry, selectedModel: string): ProviderQuotaMetric[] {
  const model = tokens(selectedModel)
  return entry.metrics.filter((metric) => {
    const group = parseGroupedMetricLabel(metric.label)
    if (group) {
      const scope = group.groupTitle.toLowerCase()
      if (scope === 'gemini models') return model.includes('gemini')
      if (scope === 'claude and gpt models') return model.includes('claude') || model.includes('gpt')
      return matchesScope(model, group.groupTitle.replace(/\s+models?$/i, ''))
    }
    if (/\bmodels?\s* · /i.test(metric.label)) return false
    if (metric.id === 'seven-day-oauth-apps') return false
    if (metric.id === 'seven-day-sonnet' || metric.id === 'seven-day-opus') {
      return model.includes(metric.id === 'seven-day-sonnet' ? 'sonnet' : 'opus')
    }
    if (metric.id.startsWith('model-')) return matchesScope(model, metric.id.slice(6)) || matchesScope(model, metric.label)
    if (/^bucket-\d+$/.test(metric.id)) return matchesScope(model, metric.label)
    if (/^additional-\d+-/.test(metric.id)) {
      const separator = metric.label.lastIndexOf(' - ')
      return separator > 0 && matchesScope(model, metric.label.slice(0, separator))
    }
    if (entry.presetId === 'claude-subscription' && /^limit-\d+$/.test(metric.id)) return matchesScope(model, metric.label)
    const miniMax = /^(.*?)\s+(?:interval|weekly) quota$/i.exec(metric.label)
    if (miniMax && /^(?:interval|weekly)-\d+$/.test(metric.id)) return matchesScope(model, miniMax[1])
    return true
  })
}

function metricLabel(metric: ProviderQuotaMetric, zh: boolean): string {
  const group = parseGroupedMetricLabel(metric.label)
  if (!zh) return group ? group.windowTitle : metric.label
  const { span, scope } = quotaWindowName(metric)
  if (group) return span ? `${span.count}${span.unit === 'hours' ? '小时' : '天'}` : group.windowTitle
  if (span) return `${scope ? `${scope} · ` : ''}${span.count}${span.unit === 'hours' ? '小时' : '天'}`
  if (['total-balance', 'balance', 'available-balance'].includes(metric.id)) return '账户余额'
  return metric.label
}

function usedPercent(metric: ProviderQuotaMetric): number | undefined {
  // The shared view-model clamps invalid ratios; don't turn malformed input into 100% left.
  if (!finite(metric.usedPercent) && (!finite(metric.limit) || metric.limit <= 0 ||
    (metric.used !== undefined ? !finite(metric.used) : !finite(metric.remaining)))) return undefined
  return quotaUsedPercent(metric)
}

function remainingAmount(metric: ProviderQuotaMetric): number | undefined {
  if (finite(metric.remaining)) return metric.remaining
  if (finite(metric.limit) && finite(metric.used)) return metric.limit - metric.used
  return undefined
}

const TOTAL_BALANCES = ['total-balance', 'balance', 'available-balance', 'credits', 'key-balance']

export function formatSourceQuota(
  state: SourceQuotaState,
  target: SourceQuotaTarget,
  model: string,
  language: string
): SourceQuotaDisplay {
  const zh = /^zh(?:[-_]|$)/i.test(language)
  const locale = zh ? 'zh-CN' : 'en'
  const copy = zh ? COPY.zh : COPY.en
  const muted = (text: string, note?: string): SourceQuotaDisplay => ({ text, tone: 'muted', metrics: [], ...(note ? { note } : {}) })
  if (target.kind === 'unknown') return muted(copy.unknown)
  if (target.kind === 'local') return muted(copy.local, copy.localNote)
  if (target.kind === 'pool') return muted(copy.pool, copy.poolNote)

  const { entry } = state
  if (!entry) return muted(state.loading ? copy.loading : state.failed ? copy.error : copy.unknown)
  if (target.kind === 'provider' && (entry.providerId !== target.providerId || entry.accountId !== target.accountId)) return muted(copy.unknown)
  if (target.kind === 'subscription' && target.request.accountId && entry.metrics.length &&
    entry.accountId !== target.request.accountId) return muted(copy.unknown)
  if (entry.status === 'unsupported') return muted(copy.unsupported, entry.localCost ? copy.localNote : undefined)
  if (entry.status === 'missing_credentials') return muted(copy.missing_credentials)
  if (entry.presetId === 'opencode-go' || entry.source?.toLowerCase().includes('local usage estimate')) {
    return muted(copy.local, copy.localNote)
  }

  const updatedAt = iso(entry.updatedAt)
  const stale = state.stale || entry.stale === true || (entry.status === 'error' && entry.metrics.length > 0 && Boolean(updatedAt))
  if (entry.status === 'error' && !stale) return muted(copy.error)

  const selected = forModel(entry, model).flatMap((reported) => {
    const metric = reported.unit === 'percent' && reported.limit === undefined &&
      reported.used === undefined && finite(reported.remaining) ? { ...reported, limit: 100 } : reported
    const used = usedPercent(metric)
    const amount = remainingAmount(metric)
    const percent = used === undefined ? undefined : quotaFillPercent(used, 'left')
    const value = metric.unit !== 'percent' && finite(amount) ? formatQuotaAmount(amount, metric.unit, locale)
      : percent !== undefined ? formatPercent(percent) : undefined
    if (value === undefined) return []
    const resetsAt = iso(metric.resetsAt)
    const display: QuotaMetricDisplay = {
      label: metricLabel(metric, zh),
      value,
      ...(percent === undefined ? {} : { percent }),
      ...(resetsAt === undefined ? {} : { resetsAt })
    }
    return [{ metric, used, amount, display }]
  })
  if (!selected.length) return stale ? { ...muted(copy.stale), ...(updatedAt ? { updatedAt } : {}) } : muted(copy.unknown)

  // Report a real account total in preference to components or a key budget;
  // when displaying renewing limits, the tightest matching window governs.
  const total = TOTAL_BALANCES.map((id) => selected.find(({ metric, amount }) =>
    metric.id === id && metric.unit !== 'percent' && finite(amount) && !metric.windowSeconds && !metric.resetsAt
  )).find(Boolean)
  const tightest = tightestQuotaMetric({ ...entry, metrics: selected.filter(({ used }) => used !== undefined).map(({ metric }) => metric) })
  const head = total ?? selected.find(({ metric }) => metric === tightest?.metric) ?? selected[0]
  const value = !total && tightest && head.display.percent !== undefined ? formatPercent(head.display.percent) : head.display.value
  // When only components were reported, identify the component rather than imply an overall balance.
  const text = !total && !tightest && (selected.length > 1 || /balance|credits/i.test(head.metric.id))
    ? `${head.display.label}: ${copy.left(value)}` : copy.left(value)
  const tone = stale ? 'muted' : total || !tightest ? 'normal'
    : tightest.severity === 'danger' ? 'danger' : tightest.severity === 'warn' ? 'low' : 'good'
  return {
    text, tone, ...(stale ? { note: copy.stale } : {}), ...(updatedAt ? { updatedAt } : {}),
    metrics: selected.map(({ display }) => display)
  }
}
