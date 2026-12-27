import { useCallback, useState, type ReactElement } from 'react'
import { CalendarDays, ChevronDown, Flame, LoaderCircle, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { useModelUsageState, type ModelUsageSummary } from '../../hooks/use-model-usage'
import { formatCompactNumber, summarizeThreadMoney } from '../../hooks/use-thread-usage'
import { useUsageAutoRefresh } from '../../hooks/use-usage-auto-refresh'
import { useChatStore } from '../../store/chat-store'
import { KubaiAlertTriangle, KubaiBarChart, KubaiRefresh } from '../icons/kubai-main-icons'
import {
  USAGE_RANGE_DAYS,
  USAGE_RANGE_KEYS,
  usageHasBucketActivity,
  usageStreaks,
  type UsageRangeKey,
  type UsageTabKey
} from './initial-session-usage-support'
import { UsageHistoryCalendar, UsageHistoryModels } from './UsageHistoryCharts'
import styles from './UsageHistoryPanel.module.css'

function formatDays(count: number, locale: string): string {
  return count.toLocaleString(locale, { style: 'unit', unit: 'day' })
}

function Metrics({ totals }: { totals?: ModelUsageSummary['totals'] }): ReactElement {
  const { t, i18n } = useTranslation('common')
  const locale = i18n.language
  const money = totals && summarizeThreadMoney({
    ...totals, locale, costUsd: totals.reportedCostUsd ?? null, costCny: totals.reportedCostCny ?? null
  })[0]
  const estimated = money?.kind === 'estimate'
  const cacheTotal = totals ? totals.cachedTokens + totals.cacheMissTokens : 0
  const rate = totals && cacheTotal > 0
    ? (totals.cachedTokens / cacheTotal).toLocaleString(locale, { style: 'percent', maximumFractionDigits: 1 })
    : '—'
  const metrics = [
    {
      label: t('usageHeatmapTotalTokens'),
      value: totals && formatCompactNumber(totals.totalTokens),
      title: totals?.totalTokens.toLocaleString(locale)
    },
    {
      label: estimated ? t('usagePanelEstimatedLabel') : t('usageHeatmapCost'),
      value: money ? `${estimated ? '≈' : ''}${money.value}` : '—',
      title: estimated
        ? `${t('sessionUsageEstimateTitle')}${money.coverage === 'partial' ? ` · ${t('turnUsageEstimatePartial')}` : ''}`
        : money ? t('usagePanelReportedCost', { value: money.value }) : t('usagePanelNotReported')
    },
    { label: t('usageHistoryRate'), value: rate, title: t('usageHistoryRateHint') },
    { label: t('usageHeatmapActiveDays'), value: totals && formatDays(totals.activeDays, locale) }
  ]
  return (
    <dl className={styles.metrics} aria-hidden={!totals}>
      {metrics.map(({ label, value, title }) => (
        <div key={label} title={totals ? title : undefined}>
          <dt>{label}</dt>
          <dd>{totals ? value : <span className={styles.skeleton} />}</dd>
        </div>
      ))}
    </dl>
  )
}

function Overview({ usage }: { usage: ModelUsageSummary }): ReactElement {
  const { t, i18n } = useTranslation('common')
  const [expanded, setExpanded] = useState(false)
  const { days, totals } = usage
  const streaks = usageStreaks(days)
  const hasCache = totals.cachedTokens + totals.cacheMissTokens > 0
  const details = [
    [t('usageHeatmapSessions'), totals.threadCount],
    [t('usageHeatmapTurns'), totals.turns],
    [t('usageHeatmapInputTokens'), totals.inputTokens],
    [t('usageHeatmapOutputTokens'), totals.outputTokens],
    [t('usageHistoryHit'), hasCache ? totals.cachedTokens : null],
    [t('usageHistoryMiss'), hasCache ? totals.cacheMissTokens : null],
    [t('usageHeatmapContextSavings'), totals.tokenEconomySavingsTokens]
  ] as const
  return (
    <>
      <Metrics totals={totals} />
      <UsageHistoryCalendar days={days} />
      <div className={styles.footer}>
        <span><Flame size={15} aria-hidden />{t('usageHistoryStreak')} <strong>{formatDays(streaks.current, i18n.language)}</strong></span>
        <span>{t('usageHeatmapLongestStreak')} <strong>{formatDays(streaks.longest, i18n.language)}</strong></span>
        <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          {t('usageHistoryMore')} <ChevronDown size={14} aria-hidden />
        </button>
      </div>
      {expanded && (
        <dl className={styles.details}>
          {details.map(([label, value]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd title={value?.toLocaleString(i18n.language)}>{value == null ? '—' : formatCompactNumber(value)}</dd>
            </div>
          ))}
        </dl>
      )}
    </>
  )
}

export function UsageHistoryPanel({ onClose }: { onClose: () => void }): ReactElement {
  const { t, i18n } = useTranslation('common')
  const [tab, setTab] = useState<UsageTabKey>('overview')
  const [range, setRange] = useState<UsageRangeKey>('all')
  const [refreshKey, setRefreshKey] = useState(0)
  const refresh = useCallback(() => setRefreshKey((key) => key + 1), [])
  const revision = useChatStore((state) => state.usageRefreshKey)
  // Model summaries include the full daily series and distinct session counts.
  // Changing tabs is a local presentation change, not another history scan.
  const { usage, loading, error, updatedAt } = useModelUsageState(
    true, refreshKey, USAGE_RANGE_DAYS[range], 'all', null, { revision, keepCached: true }
  )
  useUsageAutoRefresh(!loading, refreshKey, refreshKey, error ? undefined : updatedAt, refresh)
  const hasActivity = usage && (usage.totals.activeDays > 0 || usageHasBucketActivity(usage.totals) ||
    usage.days.some(usageHasBucketActivity) || usage.buckets.some(usageHasBucketActivity))
  const failed = !usage && !!error
  const period = t(`usagePanelPeriodLabel.${range}`)
  const updated = updatedAt ? t('usagePanelLastUpdatedAt', {
    time: new Date(updatedAt).toLocaleString(i18n.language)
  }) : ''

  return (
    <>
      <header className={styles.header}>
        <h2>{t('usageHistoryTitle')}</h2>
        <div className={styles.tabs} role="group" aria-label={t('usageHistoryTitle')}>
          <button type="button" aria-pressed={tab === 'overview'} onClick={() => setTab('overview')}>
            {t('usageHeatmapTabOverview')}
          </button>
          <button type="button" aria-pressed={tab === 'models'} onClick={() => setTab('models')}>
            {t('usageHeatmapTabModels')}
          </button>
        </div>
        <div className={styles.tools}>
          <label className={styles.range}>
            <CalendarDays size={15} aria-hidden />
            <span aria-hidden>{period}</span>
            <ChevronDown size={13} aria-hidden />
            <select
              aria-label={t('usagePanelPeriodGroup')}
              value={range}
              onChange={(event) => setRange(event.target.value as UsageRangeKey)}
            >
              {USAGE_RANGE_KEYS.map((key) => <option key={key} value={key}>{t(`usagePanelPeriodLabel.${key}`)}</option>)}
            </select>
          </label>
          <i aria-hidden />
          {loading ? (
            <span className={styles.loading} role="status" aria-label={t('usageHistoryReading')}>
              <LoaderCircle size={15} aria-hidden /> <span>{t('usageHistoryReading')}</span>
            </span>
          ) : !failed && (
            <button
              type="button" onClick={refresh} aria-label={t('usageHeatmapRefresh')}
              title={[t('usageHeatmapRefresh'), updated].filter(Boolean).join(' · ')}
            >
              <KubaiRefresh size={17} aria-hidden />
            </button>
          )}
          <button type="button" aria-label={t('close')} title={t('close')} onClick={onClose}>
            <X size={17} aria-hidden />
          </button>
        </div>
      </header>
      <div className={styles.body} aria-busy={loading} key={`${range}:${tab}`}>
        {usage && error && (
          <div role="status" className={styles.stale}>
            <KubaiAlertTriangle size={15} aria-hidden /> {t('usagePanelStaleData')} · {updated}
          </div>
        )}
        {!usage && loading ? <Metrics /> : hasActivity && usage ? (
          tab === 'overview' ? <Overview usage={usage} /> : <UsageHistoryModels usage={usage} />
        ) : (
          <div role={failed ? 'alert' : 'status'} className={styles.state}>
            <span className={styles.mark} aria-hidden>
              {failed ? <KubaiAlertTriangle size={23} /> : <KubaiBarChart size={23} />}
            </span>
            <div>
              <strong>{failed ? t('usageHeatmapErrorTitle') : t('usageHistoryEmpty', { period })}</strong>
              <p>{failed ? t('usageHistoryErrorHint') : t('usageHistoryEmptyHint')}</p>
            </div>
            {failed && <button type="button" onClick={refresh}><KubaiRefresh size={15} aria-hidden />{t('usagePanelRetry')}</button>}
          </div>
        )}
      </div>
    </>
  )
}
