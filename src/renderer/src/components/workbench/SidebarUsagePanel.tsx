import { Loader2, X } from 'lucide-react'
import { useCallback, useEffect, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { harnessDisplayName, harnessDisplayNames } from '../../lib/harness-display-name'
import { useHarnessStore } from '../../store/harness-store'
import { AgentIcon } from '../agent-icon'
import { useScopedUsage } from '../../hooks/use-scoped-usage'
import {
  formatCompactNumber,
  formatPercent,
  primaryCacheHitRate,
  summarizeThreadMoney,
  useThreadUsageState,
  type MoneySummaryItem
} from '../../hooks/use-thread-usage'
import type { ModelUsageScope, ModelUsageState } from '../../hooks/use-model-usage'
import { useUsageAutoRefresh } from '../../hooks/use-usage-auto-refresh'
import { useActiveThreadMayHaveUsage } from '../../store/chat-store'
import { formatUsageDay, UsageTrendChart, type UsageTrendMetric } from '../usage/UsageTrendChart'
import { PROVIDER_QUOTA_LIST_KEY, providerQuotaListCache } from '../../hooks/provider-quota-list-cache'
import { useQuotaCacheEntry } from '../../hooks/use-quota-cache-entry'
import { quotaResetText } from '../usage/QuotaMeter'
import { formatQuotaAmount, quotaUsedPercent } from '../usage/quota-view-model'

export type UsagePeriod = 'today' | '7d' | '30d' | '90d'
type RankingView = 'model' | 'agent' | 'project'

const PERIODS: UsagePeriod[] = ['today', '7d', '30d', '90d']
const PERIOD_DAYS: Record<UsagePeriod, number> = { today: 1, '7d': 7, '30d': 30, '90d': 90 }
const MODEL_SCOPES: ModelUsageScope[] = ['all', 'primary', 'side']
const RANKING_VIEWS: readonly RankingView[] = ['model', 'agent', 'project']
const MODELS_COLLAPSED = 10
const PERIOD_KEY = 'kun.usage.period'
const METRIC_KEY = 'kun.usage.trendMetric'
const RANKING_VIEW_KEY = 'kun.usage.rankingView'

export type SidebarUsagePanelStatus = {
  loading: boolean
  refreshedAt?: string
}

type Props = {
  activeThreadId: string | null
  enabled?: boolean
  refreshKey: unknown
  onStatusChange?: (status: SidebarUsagePanelStatus) => void
}

function readStored<T extends string>(key: string, allowed: readonly T[], fallback: T): T {
  try {
    const value = window.localStorage.getItem(key)
    return allowed.includes(value as T) ? value as T : fallback
  } catch {
    return fallback
  }
}

function store(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value)
  } catch {
    // The choice lasts for this session only.
  }
}

export function SidebarUsagePanel({
  activeThreadId,
  enabled = true,
  refreshKey,
  onStatusChange
}: Props): ReactElement {
  const { t, i18n } = useTranslation('common')
  const locale = i18n.language
  const [period, setPeriodState] = useState<UsagePeriod>(() => readStored(PERIOD_KEY, PERIODS, '7d'))
  const [metric, setMetricState] = useState<UsageTrendMetric>(() => readStored(METRIC_KEY, ['tokens', 'cost'] as const, 'tokens'))
  const [rankingView, setRankingViewState] = useState<RankingView>(() => readStored(RANKING_VIEW_KEY, RANKING_VIEWS, 'model'))
  const [selectedDay, setSelectedDay] = useState<string | null>(null)
  const [modelScope, setModelScope] = useState<ModelUsageScope>('all')
  const [modelsExpanded, setModelsExpanded] = useState(false)
  const [autoRefreshKey, setAutoRefreshKey] = useState(0)
  const effectiveRefreshKey = `${String(refreshKey)}:${autoRefreshKey}`
  const activeThreadMayHaveUsage = useActiveThreadMayHaveUsage()
  const threadState = useThreadUsageState(activeThreadId,
    enabled && Boolean(activeThreadId) && activeThreadMayHaveUsage, effectiveRefreshKey)
  const stats = useScopedUsage(enabled, effectiveRefreshKey, PERIOD_DAYS[period], modelScope, selectedDay)
  const { today, activeDay, tokens, trend, ranking, refreshedAt } = stats
  const loading = stats.loading || (Boolean(activeThreadId) && threadState.loading)
  const autoRefresh = useCallback(() => setAutoRefreshKey((current) => current + 1), [])
  // A failed refresh can restore an expired snapshot. Don't retry its old deadline in a loop.
  useUsageAutoRefresh(enabled, refreshKey, autoRefreshKey, stats.error ? undefined : refreshedAt, autoRefresh)

  useEffect(() => {
    onStatusChange?.({ loading, ...(refreshedAt ? { refreshedAt } : {}) })
  }, [loading, onStatusChange, refreshedAt])

  const chartBuckets = trend.usage?.days ?? []
  const totals = ranking.usage?.totals
  const formatter = new Intl.NumberFormat(locale)
  const sideShare = tokens.all && tokens.side != null && tokens.side <= tokens.all
    ? 100 * tokens.side / tokens.all : null
  const recordedCost = chartBuckets.some((bucket) => bucket.reportedCostUsd !== undefined || bucket.reportedCostCny !== undefined)

  const setPeriod = (next: UsagePeriod): void => {
    setPeriodState(next)
    setSelectedDay(null)
    setModelsExpanded(false)
    store(PERIOD_KEY, next)
  }
  const setMetric = (next: UsageTrendMetric): void => {
    setMetricState(next)
    store(METRIC_KEY, next)
  }
  const setRankingView = (next: RankingView): void => {
    setRankingViewState(next)
    setModelsExpanded(false)
    store(RANKING_VIEW_KEY, next)
  }
  const selectDay = (day: string | null): void => {
    setSelectedDay(period === 'today' && day === today ? null : day)
    setModelsExpanded(false)
  }

  const money = totals ? moneyFigures(totals, locale, t, true) : null
  const dateLabel = activeDay && activeDay !== today
    ? formatUsageDay(activeDay, locale)
    : t(`usagePanelPeriodLabel.${activeDay ? 'today' : period}`)

  const scopeLabel = `${dateLabel} · ${t(`usageModelScope.${modelScope}`)}`
  return (
    <div
      data-sidebar-usage-panel
      className="usage-panel-scroller"
      onWheel={(event) => event.stopPropagation()}
    >
      <div className="usage-stats" data-scope={modelScope}>
        <div className="usage-stats-bar">
          <div className="kq-seg" role="radiogroup" aria-label={t('usagePanelPeriodGroup')}>
            {PERIODS.map((key) => (
              <button
                key={key}
                type="button"
                role="radio"
                aria-checked={period === key}
                data-active={period === key ? 'true' : 'false'}
                data-usage-period={key}
                onClick={() => setPeriod(key)}
              >
                {t(`usagePanelPeriod.${key}`)}
              </button>
            ))}
          </div>
        </div>

        <div className="usage-sources" role="group" aria-label={t('usageModelScopeLabel')}>
          {MODEL_SCOPES.map((scope) => {
            const value = tokens[scope]
            return (
              <button key={scope} type="button" data-usage-scope={scope} aria-pressed={modelScope === scope}
                title={value == null ? undefined : `${formatter.format(value)} Tokens`}
                onClick={() => { setModelScope(scope); setModelsExpanded(false) }}>
                <span>{scope === 'all' ? t('usagePanelAllTokens') : t(`usageModelScope.${scope}`)}</span>
                <b>{value == null ? '—' : formatTokens(value)}</b>
              </button>
            )
          })}
        </div>

        <section className="usage-kpis" aria-label={scopeLabel} data-usage-kpis>
          <div className="usage-kpis-head">
            <strong>{scopeLabel}</strong>
            {selectedDay ? (
              <button type="button" className="usage-day-chip" onClick={() => selectDay(null)}
                aria-label={t('usagePanelClearDay')} title={t('usagePanelClearDay')}>
                <X aria-hidden="true" strokeWidth={2} />
              </button>
            ) : null}
            {sideShare != null && <small>{modelScope === 'all'
              ? `${t('usageModelScope.primary')} ${shareText(100 - sideShare)} · ${t('usageModelScope.side')} ${shareText(sideShare)}`
              : t('usagePanelShareOfTotal', { percent: shareText(modelScope === 'side' ? sideShare : 100 - sideShare) })}</small>}
          </div>
          {sideShare != null && (
            <div className="usage-distribution" aria-hidden="true">
              <i style={{ width: `${100 - sideShare}%` }} /><i style={{ width: `${sideShare}%` }} />
            </div>
          )}
          {totals && money ? (
            <>
              <div className="usage-split">
                <span>{t('usagePanelKpiTokensDetail', { input: formatTokens(totals.inputTokens), output: formatTokens(totals.outputTokens) })}</span>
                <span>{t('usagePanelKpiTurnsDetail', { turns: formatter.format(totals.turns) })}</span>
              </div>
              <dl className="usage-kpi-grid">
                <Kpi label={t('usagePanelKpiCache')} value={formatPercent(totals.cacheHitRate)}
                  detail={totals.cachedTokens > 0 ? t('usagePanelKpiCacheDetail', { cached: formatTokens(totals.cachedTokens) }) : undefined} />
                <Kpi label={t('usagePanelKpiSessions')} value={formatter.format(totals.threadCount)}
                  detail={modelScope === 'all' ? t('usagePanelIncludesSide') : t(`usageModelScope.${modelScope}`)} />
                <Kpi label={money.label} value={money.value} detail={money.detail} detailTitle={money.detailTitle} />
              </dl>
            </>
          ) : ranking.loading ? <Loader2 className="animate-spin" aria-label={t('usageHeatmapLoading')} /> : null}
          {stats.error && (
            <p role="alert" className="usage-panel-note is-warning" title={stats.error.error ?? undefined}>
              {t(stats.error.usage ? 'usageQuotaCachedRefreshFailed' : 'usageQuotaInitialLoadFailed')}
            </p>
          )}
        </section>

        <section className="usage-card" aria-label={t('usagePanelTrend')} data-usage-trend>
          <div className="usage-card-head">
            <h3>{t('usagePanelTrend')}</h3>
            <span className="usage-card-sub">{t(`usagePanelPeriodLabel.${period === 'today' ? '7d' : period}`)}</span>
            <span className="kq-grow" />
            <div className="kq-seg is-small" role="radiogroup" aria-label={t('usagePanelTrend')}>
              {(['tokens', 'cost'] as const).map((key) => (
                <button key={key} type="button" role="radio" aria-checked={metric === key}
                  data-active={metric === key ? 'true' : 'false'} data-usage-metric={key}
                  onClick={() => setMetric(key)}>
                  {t(key === 'tokens' ? 'usagePanelKpiTokens' : 'usagePanelShortCost')}
                </button>
              ))}
            </div>
          </div>
          {trend.usage ? <UsageTrendChart
            buckets={chartBuckets}
            metric={metric}
            costSource={recordedCost ? 'recorded' : 'estimate'}
            selectedDay={activeDay}
            onSelectDay={selectDay}
            locale={locale}
          /> : trend.loading ? <Loader2 className="animate-spin" aria-label={t('usageHeatmapLoading')} /> : null}
          {trend.usage && metric === 'cost' && !recordedCost ? (
            <p className="usage-panel-note">{t('usagePanelChartEstimateNote')}</p>
          ) : null}
        </section>

        <ModelRanking
          scopeLabel={scopeLabel}
          locale={locale}
          view={rankingView}
          onViewChange={setRankingView}
          expanded={modelsExpanded}
          onToggleExpanded={() => setModelsExpanded((value) => !value)}
          state={ranking}
        />
        <CurrentSessionStrip activeThreadId={activeThreadId} loading={threadState.loading}
          usage={threadState.usage} locale={locale} />

        <p className="usage-panel-note">{t('usageQuotaLocalNote')}</p>
      </div>
    </div>
  )
}

function Kpi({ label, value, detail, detailTitle }: {
  label: string
  value: string
  detail?: string
  detailTitle?: string
}): ReactElement {
  return (
    <div className="usage-kpi">
      <dt>{label}</dt>
      <dd title={value}>{value}</dd>
      {detail ? <p title={detailTitle ?? detail}>{detail}</p> : null}
    </div>
  )
}

function CurrentSessionStrip({ activeThreadId, loading, usage, locale }: {
  activeThreadId: string | null
  loading: boolean
  usage: ReturnType<typeof useThreadUsageState>['usage']
  locale: string
}): ReactElement | null {
  const { t } = useTranslation('common')
  if (!activeThreadId) return null
  const cache = usage ? primaryCacheHitRate(usage) : null
  const money = usage ? moneyFigures(usage, locale, t) : undefined
  const parts = usage ? [
    money?.value,
    money?.detail,
    ...(cache != null ? [t('usagePanelSessionCache', { rate: formatPercent(cache) })] : []),
    t('usagePanelKpiTurnsDetail', { turns: new Intl.NumberFormat(locale).format(usage.turns) })
  ] : []
  return (
    <details className="usage-session" data-usage-session>
      <summary>
        <span className="usage-session-label">{t('usageQuotaCurrentSession')}</span>
        {loading && !usage ? <Loader2 className="animate-spin" aria-label={t('usageHeatmapLoading')} />
          : <b>{usage ? `${formatTokens(usage.totalTokens)} Tokens` : t('sessionUsageUnavailable')}</b>}
        <small>{t('usagePanelViewAccount')}</small>
      </summary>
      {usage && <span className="usage-session-figures">{parts.filter(Boolean).join(' · ')}</span>}
      <SessionQuotaLine account={usage?.quotaAccount} locale={locale} />
    </details>
  )
}

function SessionQuotaLine({ account, locale }: {
  account?: { providerId: string; accountId: string }
  locale: string
}): ReactElement {
  const { t } = useTranslation('common')
  // Subscribe to data already obtained by the Quota tab; this view never probes.
  const cached = useQuotaCacheEntry(providerQuotaListCache, account ? PROVIDER_QUOTA_LIST_KEY : '')
  const entry = !account || cached?.stale ? undefined : cached?.value.entries.find((item) =>
    item.status === 'available' && item.providerId === account.providerId && item.accountId === account.accountId)
  const now = Date.now()
  const display = entry?.metrics.flatMap((metric) => {
    const used = quotaUsedPercent(metric)
    const value = used !== undefined ? formatQuotaAmount(100 - used, 'percent', locale)
      : metric.remaining !== undefined ? formatQuotaAmount(metric.remaining, metric.unit, locale) : undefined
    if (value === undefined) return []
    return [[`${metric.label}: ${value}`, quotaResetText(metric, now, t, locale)].filter(Boolean).join(' · ')]
  }) ?? []
  const updatedAt = entry?.updatedAt && new Date(entry.updatedAt)
  const values = display.length ? [...display, entry?.source, updatedAt && !Number.isNaN(updatedAt.getTime())
    ? updatedAt.toLocaleString(locale) : undefined].filter(Boolean).join(' · ') : t('usagePanelNotReported')
  return <span className="usage-session-figures" data-usage-session-quota title={values}>
    {t('usagePanelCachedQuota', { value: values })}
  </span>
}

function ModelRanking({ scopeLabel, locale, view, onViewChange, expanded, onToggleExpanded, state }: {
  scopeLabel: string
  locale: string
  view: RankingView
  onViewChange: (view: RankingView) => void
  expanded: boolean
  onToggleExpanded: () => void
  state: ModelUsageState
}): ReactElement {
  const { t } = useTranslation('common')
  const harnessRows = useHarnessStore((storeState) => storeState.rows)
  // Zero-token buckets stay in the response; only models used in the range rank.
  const models = (state.usage?.buckets ?? [])
    .filter((bucket) => bucket.totalTokens > 0)
    .sort((left, right) => right.totalTokens - left.totalTokens)
  const agents = (state.usage?.agents ?? [])
    .filter((bucket) => bucket.totalTokens > 0 || bucket.turns > 0)
    .sort((left, right) => right.totalTokens - left.totalTokens || right.turns - left.turns)
  const total = Math.max(1, models.reduce((sum, bucket) => sum + bucket.totalTokens, 0))
  const agentTotal = Math.max(1, agents.reduce((sum, bucket) => sum + bucket.totalTokens, 0))
  const shownModels = expanded ? models : models.slice(0, MODELS_COLLAPSED)
  const shownAgents = expanded ? agents : agents.slice(0, MODELS_COLLAPSED)
  const projects = state.usage?.projects ?? []
  const activeCount = view === 'project' ? projects.length : view === 'agent' ? agents.length : models.length
  const number = new Intl.NumberFormat(locale)
  return (
    <section className="usage-card" aria-label={t('usagePanelDetails')} data-usage-models>
      <div className="usage-card-head">
        <h3>{t('usagePanelDetails')}</h3>
        {view === 'model' && state.usage && <span className="usage-card-sub">{t('usagePanelModelCount', { count: activeCount })}</span>}
        <span className="kq-grow" />
        <div className="kq-seg is-small" role="radiogroup" aria-label={t('usagePanelBreakdownLabel')}>
          {RANKING_VIEWS.map((key) => (
            <button
              key={key}
              type="button"
              role="radio"
              aria-checked={view === key}
              data-active={view === key ? 'true' : 'false'}
              data-usage-breakdown={key}
              onClick={() => onViewChange(key)}
            >
              {t(key === 'project' ? 'usagePanelByProject' : key === 'model' ? 'usagePanelByModel' : 'usagePanelByAgent')}
            </button>
          ))}
        </div>
      </div>
      <div className="usage-ranking-labels">
        <span>{scopeLabel}</span><span>{t('usagePanelKpiTokens')}</span>
        <span>{t(view === 'project' ? 'usagePanelKpiSessions' : 'usagePanelShare')}</span>
      </div>
      {state.error && !state.usage ? null : state.loading && !state.usage ? (
        <div className="usage-panel-state is-compact">
          <Loader2 className="animate-spin" aria-hidden="true" strokeWidth={1.8} />
          <p>{t('usageHeatmapLoading')}</p>
        </div>
      ) : view === 'project' ? (
        projects.length > 0 ? (
          <ol className="usage-models" data-usage-project-list>
            {(expanded ? projects : projects.slice(0, MODELS_COLLAPSED)).map((bucket) => {
              const name = bucket.workspace?.split(/[\\/\\\\]/).filter(Boolean).at(-1) ?? t('usagePanelNotReported')
              return <li key={bucket.workspace ?? ''} className="usage-model">
                <div className="usage-model-row">
                  <span className="usage-model-name" title={bucket.workspace ?? name}>{name}</span>
                  <span className="usage-model-figure" title={number.format(bucket.totalTokens)}>{formatTokens(bucket.totalTokens)}</span>
                  <span className="usage-model-share">{number.format(bucket.threadCount)}</span>
                </div>
              </li>
            })}
          </ol>
        ) : <p className="usage-chart-empty">{t('usagePanelModelsEmpty')}</p>
      ) : view === 'agent' ? (
        agents.length > 0 ? (
          <ol className="usage-models" data-usage-agent-list>
            {shownAgents.map((bucket) => {
              const share = (bucket.totalTokens / agentTotal) * 100
              const displayName = harnessDisplayName(bucket.harnessId, harnessRows)
              const turnsText = t('usagePanelKpiTurnsDetail', {
                turns: new Intl.NumberFormat(locale).format(bucket.turns)
              })
              return (
                <li key={bucket.harnessId} className="usage-model" data-usage-agent={bucket.harnessId}>
                  <div className="usage-model-row">
                    <span className="usage-model-name usage-agent-name" title={`${displayName} · ${turnsText}`}>
                      <AgentIcon harnessId={bucket.harnessId} size={14} className="usage-agent-icon" />
                      <span className="usage-agent-label">{displayName}</span>
                      <small>{turnsText}</small>
                    </span>
                    <span className="usage-model-figure" title={number.format(bucket.totalTokens)}>{formatTokens(bucket.totalTokens)}</span>
                    <span className="usage-model-share">{shareText(share)}</span>
                  </div>
                  <div className="usage-model-track"><span style={{ width: `${Math.min(100, share)}%` }} /></div>
                </li>
              )
            })}
          </ol>
        ) : (
          <p className="usage-chart-empty" data-usage-agent-empty>{t('usagePanelAgentsEmpty')}</p>
        )
      ) : models.length > 0 ? (
        <ol className="usage-models">
          {shownModels.map((bucket) => {
            const share = (bucket.totalTokens / total) * 100
            return (
              <li key={bucket.model} className="usage-model" data-usage-model={bucket.model}>
                <div className="usage-model-row">
                  <span className="usage-model-name" title={bucket.model}>
                    {bucket.model}
                    {bucket.harnessIds?.length ? (
                      <small data-model-usage-agent>{harnessDisplayNames(bucket.harnessIds, harnessRows)}</small>
                    ) : null}
                  </span>
                  <span className="usage-model-figure" title={number.format(bucket.totalTokens)}>{formatTokens(bucket.totalTokens)}</span>
                  <span className="usage-model-share">{shareText(share)}</span>
                </div>
                <div className="usage-model-track"><span style={{ width: `${Math.min(100, share)}%` }} /></div>
              </li>
            )
          })}
        </ol>
      ) : (
        <p className="usage-chart-empty">{t('usagePanelModelsEmpty')}</p>
      )}
      {activeCount > MODELS_COLLAPSED ? (
        <button type="button" className="kq-text-button usage-models-more" aria-expanded={expanded} onClick={onToggleExpanded}>
          {expanded ? t('usagePanelShowFewerModels') : t('usagePanelShowAllModels', { count: activeCount })}
        </button>
      ) : null}
    </section>
  )
}

type MoneyInput = {
  reportedCostUsd?: number
  reportedCostCny?: number
  valueEstimateUsd: number | null
  valueEstimateCny: number | null
  valueEstimateCoverage?: 'complete' | 'partial' | 'unavailable'
}

/** Recorded cost first; the reference estimate beside it, or alone when nothing was billed. */
function moneyFigures(
  input: MoneyInput,
  locale: string,
  t: ReturnType<typeof useTranslation>['t'],
  compact = false
): { label: string; value: string; detail?: string; detailTitle?: string } {
  const items = summarizeThreadMoney({
    ...input, locale, costUsd: input.reportedCostUsd ?? null, costCny: input.reportedCostCny ?? null
  })
  const actual = items.find((item) => item.kind === 'actual')
  const estimate = items.find((item) => item.kind === 'estimate')
  const estimateText = (item: MoneySummaryItem): string => `${t('usagePanelApiEstimate', { value: item.value })}${
    item.coverage === 'partial' ? ` · ${t('turnUsageEstimatePartial')}` : ''
  }`
  const label = t('usagePanelReportedLabel')
  if (actual) return { label, value: compact ? actual.value : t('usagePanelReportedCost', { value: actual.value }),
    ...(estimate ? { detail: estimateText(estimate), detailTitle: t('sessionUsageEstimateTitle') } : {}) }
  if (estimate) return {
    label: t('usagePanelEstimatedLabel'), value: compact ? `≈${estimate.value}` : estimateText(estimate),
    detail: compact && estimate.coverage === 'partial' ? t('turnUsageEstimatePartial') : undefined,
    detailTitle: t('sessionUsageEstimateTitle')
  }
  return { label, value: t('usagePanelNotReported'), detail: compact ? t('usagePanelNoEstimate') : undefined }
}

function formatTokens(value: number): string {
  return value >= 1_000_000_000 ? `${(value / 1_000_000_000).toFixed(2)}B` : formatCompactNumber(value)
}

function shareText(percent: number): string {
  return percent > 0 && percent < 0.1 ? '<0.1%' : `${percent.toFixed(1)}%`
}
