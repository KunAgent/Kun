import { isOpenCodeGoQuota, miniMaxWindowScope, openCodeGoQuotaNote, quotaMetricsForModel } from '../../../../../kun/src/contracts/provider-quota-model'
import type { ProviderQuotaEntry, ProviderQuotaMetric } from '@shared/provider-quota'
import {
  formatPercent,
  formatQuotaAmount,
  parseGroupedMetricLabel,
  quotaFillPercent,
  quotaUsedPercent,
  quotaWindowName,
  tightestQuotaMetric,
  type QuotaDisplayMode
} from '../usage/quota-view-model'
import type { SourceQuotaState, SourceQuotaTarget } from './composer-source-types'

type QuotaMetricDisplay = { label: string; value: string; percent?: number; resetsAt?: string }
type SourceQuotaDisplay = {
  percent?: number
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

function metricLabel(metric: ProviderQuotaMetric, zh: boolean): string {
  const group = parseGroupedMetricLabel(metric.label)
  if (!zh) return group ? group.windowTitle : metric.label
  const { span, scope } = quotaWindowName(metric)
  const shared = miniMaxWindowScope(metric) === 'general'
  if (span) {
    const prefix = !group && !shared && scope ? `${scope} · ` : ''
    return `${prefix}${span.count}${span.unit === 'hours' ? '小时' : '天'}`
  }
  if (group) return group.windowTitle
  if (shared) return '区间额度'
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
  language: string,
  mode?: QuotaDisplayMode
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
  if (isOpenCodeGoQuota(entry)) return muted(zh ? '无法验证额度归属' : 'Quota ownership unverified', openCodeGoQuotaNote(zh))
  if (entry.status === 'unsupported') return muted(copy.unsupported, entry.localCost ? copy.localNote : undefined)
  if (entry.status === 'missing_credentials') return muted(copy.missing_credentials)
  if (entry.source?.toLowerCase().includes('local usage estimate')) {
    return muted(copy.local, copy.localNote)
  }

  const updatedAt = iso(entry.updatedAt)
  const stale = state.stale || entry.stale === true || (entry.status === 'error' && entry.metrics.length > 0 && Boolean(updatedAt))
  if (entry.status === 'error' && !stale) return muted(copy.error)

  const selected = quotaMetricsForModel(entry, model).flatMap((reported) => {
    const metric = reported.unit === 'percent' && reported.limit === undefined &&
      reported.used === undefined && finite(reported.remaining) ? { ...reported, limit: 100 } : reported
    // A bad reading must not become a real 0% or 100% badge after clamping.
    if (mode && ((metric.usedPercent !== undefined && (!finite(metric.usedPercent) || metric.usedPercent < 0 || metric.usedPercent > 100)) ||
      (reported.unit === 'percent' && reported.remaining !== undefined && (reported.remaining < 0 || reported.remaining > 100)))) return []
    const used = usedPercent(metric)
    const amount = remainingAmount(metric)
    const percent = used === undefined ? undefined : quotaFillPercent(used, mode ?? 'left')
    const value = mode && percent !== undefined ? formatPercent(percent)
      : metric.unit !== 'percent' && finite(amount) ? formatQuotaAmount(amount, metric.unit, locale)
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
  const governing = selected.find(({ metric }) => metric === tightest?.metric)
  const head = (mode && governing) || total || governing || selected[0]
  const value = !total && tightest && head.display.percent !== undefined ? formatPercent(head.display.percent) : head.display.value
  // When only components were reported, identify the component rather than imply an overall balance.
  const text = mode === 'used' && governing ? (zh ? `已用 ${value}` : `${value} used`)
    : !total && !tightest && (selected.length > 1 || /balance|credits/i.test(head.metric.id))
    ? `${head.display.label}: ${copy.left(value)}` : copy.left(value)
  const tone = stale ? 'muted' : total || !tightest ? 'normal'
    : tightest.severity === 'danger' ? 'danger' : tightest.severity === 'warn' ? 'low' : 'good'
  return {
    ...(mode && governing ? { percent: governing.display.percent } : {}),
    text, tone, ...(stale ? { note: copy.stale } : {}), ...(updatedAt ? { updatedAt } : {}),
    metrics: selected.map(({ display }) => display)
  }
}
