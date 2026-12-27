import { ChevronDown, ChevronRight, ChevronUp, ExternalLink } from 'lucide-react'
import { useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import type { ProviderQuotaEntry, ProviderQuotaMetric } from '@shared/provider-quota'
import { quotaResetReminders } from '@shared/provider-quota-reminders'
import { ProviderIcon } from '../provider-icon'
import {
  quotaCompoundResetText,
  quotaCountLabelOrReset,
  quotaGroupTitle,
  quotaGroupedWindowLabel,
  quotaResetText,
  quotaValueText,
  quotaWindowLabel
} from './QuotaMeter'
import { quotaEntryKey, quotaPercentFigure } from './QuotaNumber'
import { LocalCostLine, QuotaBalanceGrid, QuotaDetailRow } from './QuotaSections'
import {
  formatPercent,
  groupQuotaMetrics,
  isMeterMetric,
  quotaAccountLabel,
  quotaFillPercent,
  quotaPace,
  quotaPlanLabel,
  quotaSeverity,
  quotaUsedPercent,
  sortMetricGroupsByUrgency,
  tightestQuotaMetric,
  type QuotaAlertItem,
  type QuotaDisplayMode
} from './quota-view-model'

const MAX_VISIBLE_ALERTS = 4

function alertWindowTitle(alert: QuotaAlertItem, t: TFunction): string {
  if (alert.groupTitle && alert.windowTitle) {
    return `${quotaGroupTitle(alert.groupTitle, t)} · ${quotaGroupedWindowLabel(alert.windowTitle, t)}`
  }
  return quotaWindowLabel(alert.metric, t)
}

function conciseReset(metric: ProviderQuotaMetric, now: number, t: TFunction, locale?: string): string | undefined {
  if (!metric.resetsAt) return undefined
  return quotaCompoundResetText(metric.resetsAt, now, t) ?? quotaResetText(metric, now, t, locale)
}

/** Top summary answering "what is running low?" alongside instant account balances. */
export function QuotaOverviewCard({
  alerts,
  balances,
  mode,
  now,
  locale,
  onSelectProvider,
  onOpenDashboard
}: {
  alerts: QuotaAlertItem[]
  balances: ProviderQuotaEntry[]
  mode: QuotaDisplayMode
  now: number
  locale?: string
  onSelectProvider: (providerId: string) => void
  onOpenDashboard?: (url: string) => void
}): ReactElement | null {
  const { t } = useTranslation('common')
  const [showAllAlerts, setShowAllAlerts] = useState(false)

  if (alerts.length === 0 && balances.length === 0) return null

  if (alerts.length === 0) {
    return (
      <section className="kq-section" aria-label={t('usagePanelBalances')} data-quota-overview>
        <QuotaBalanceGrid entries={balances} locale={locale} onOpenDashboard={onOpenDashboard} />
      </section>
    )
  }

  const hasDanger = alerts.some((alert) => alert.severity === 'danger')
  const visible = showAllAlerts ? alerts : alerts.slice(0, MAX_VISIBLE_ALERTS)
  const hiddenCount = alerts.length - visible.length
  const badgeText = t(mode === 'left' ? 'usagePanelLowQuotaCountLeft' : 'usagePanelLowQuotaCountUsed', {
    count: alerts.length
  })

  return (
    <section
      className="kq-card kq-overview"
      aria-label={t('usagePanelLowQuotaTitle')}
      data-quota-overview
      data-severity={hasDanger ? 'danger' : 'warn'}
    >
      <div className="kq-overview-head">
        <h3>{t('usagePanelLowQuotaTitle')}</h3>
        <span className="kq-status-pill" data-severity={hasDanger ? 'danger' : 'warn'}>
          {badgeText}
        </span>
      </div>
      <div className="kq-alert-list">
        {visible.map((alert) => {
          const fill = quotaFillPercent(alert.usedPercent, mode)
          const value = quotaValueText(alert.metric, mode, t, locale)
          const reset = conciseReset(alert.metric, now, t, locale)
          const label = alertWindowTitle(alert, t)
          return (
            <button
              key={`${quotaEntryKey(alert.entry)}:${alert.metric.id}`}
              type="button"
              className="kq-alert-row"
              data-severity={alert.severity}
              data-quota-alert={`${alert.entry.providerId}:${alert.metric.id}`}
              onClick={() => onSelectProvider(alert.entry.providerId)}
              aria-label={`${alert.entry.providerName} · ${label} · ${value.share}`}
            >
              <span className="kq-card-icon is-compact">
                <ProviderIcon presetId={alert.entry.presetId} providerId={alert.entry.providerId} size={14} />
              </span>
              <span className="kq-alert-copy">
                <strong title={`${alert.entry.providerName} · ${label}`}>
                  {alert.entry.providerName} · {label}
                </strong>
                {reset ? <small>{reset}</small> : null}
              </span>
              <span className="kq-alert-value">{quotaPercentFigure(alert.metric, mode, fill)}</span>
            </button>
          )
        })}
      </div>
      {hiddenCount > 0 || showAllAlerts ? (
        <button
          type="button"
          className="kq-text-button kq-overview-more"
          aria-expanded={showAllAlerts}
          onClick={() => setShowAllAlerts((value) => !value)}
        >
          {showAllAlerts ? t('usagePanelCollapseGroup') : t('usagePanelShowAllAlerts', { count: hiddenCount })}
        </button>
      ) : null}
      {balances.length > 0 ? (
        <div className="kq-overview-balances">
          <QuotaBalanceGrid entries={balances} locale={locale} onOpenDashboard={onOpenDashboard} embedded />
        </div>
      ) : null}
    </section>
  )
}

function compactRowSubtitle(
  entry: ProviderQuotaEntry,
  meters: ProviderQuotaMetric[],
  mode: QuotaDisplayMode,
  now: number,
  t: TFunction,
  locale?: string
): string | undefined {
  const tightest = tightestQuotaMetric(entry)
  if (!tightest) return entry.summary
  const allFull = meters.length > 1 && meters.every((metric) => (quotaUsedPercent(metric) ?? 0) === 0)
  if (allFull) return t('usagePanelCompactAllFull')
  const windowName = tightest.groupTitle && tightest.windowTitle
    ? `${quotaGroupTitle(tightest.groupTitle, t)} · ${quotaGroupedWindowLabel(tightest.windowTitle, t)}`
    : quotaWindowLabel(tightest.metric, t)
  const detail = quotaCountLabelOrReset(tightest.metric, mode, now, t, locale)
  if (meters.length === 1) {
    return detail && tightest.metric.unit !== 'percent'
      ? detail
      : detail ? `${windowName} · ${detail}` : windowName
  }
  return t(mode === 'left' ? 'usagePanelCompactLowest' : 'usagePanelCompactHighest', {
    label: detail ? `${windowName} · ${detail}` : windowName
  })
}

function CompactSubRow({
  metric,
  label,
  reset,
  mode,
  now,
  locale,
  onToggleMode
}: {
  metric: ProviderQuotaMetric
  label: string
  reset?: string
  mode: QuotaDisplayMode
  now: number
  locale?: string
  onToggleMode: () => void
}): ReactElement {
  const { t } = useTranslation('common')
  const used = quotaUsedPercent(metric) ?? 0
  const fill = quotaFillPercent(used, mode)
  const severity = quotaSeverity(used)
  const pace = quotaPace(metric, now)
  const paceAt = pace ? quotaFillPercent(pace.expectedUsedPercent, mode) : undefined
  const value = quotaValueText(metric, mode, t, locale)
  const valueText = value.count ? `${value.count} · ${value.share}` : value.share
  return (
    <div className="kq-compact-sub" data-quota-metric={metric.id} data-severity={severity}>
      <span className="kq-compact-sub-copy">
        <span title={label}>{label}</span>
        {reset ? <small>{reset}</small> : null}
      </span>
      <span
        className="kq-track"
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(fill)}
        aria-valuetext={valueText}
      >
        <span className="kq-fill" style={{ width: `${fill}%` }} />
        {paceAt !== undefined ? (
          <span
            className="kq-pace"
            style={{ left: `${paceAt}%` }}
            title={t('usagePanelPaceTitle', { percent: formatPercent(pace!.expectedUsedPercent) })}
            data-quota-pace
          />
        ) : null}
      </span>
      <button
        type="button"
        className="kq-meter-value kq-compact-sub-value"
        onClick={onToggleMode}
        title={valueText}
      >
        {quotaPercentFigure(metric, mode, fill)}
      </button>
    </div>
  )
}

/** Single-row accordion view sorted by urgency with a collapsible healthy band. */
export function QuotaCompactList({
  entries,
  mode,
  now,
  locale,
  expandedOverrides,
  onToggleRow,
  healthyCollapsed,
  onToggleHealthy,
  highlightedProvider,
  onToggleMode,
  onOpenDashboard
}: {
  entries: ProviderQuotaEntry[]
  mode: QuotaDisplayMode
  now: number
  locale?: string
  expandedOverrides: ReadonlyMap<string, boolean>
  onToggleRow: (providerId: string, currentlyOpen: boolean) => void
  healthyCollapsed: boolean
  onToggleHealthy: () => void
  highlightedProvider: string | null
  onToggleMode: () => void
  onOpenDashboard?: (url: string) => void
}): ReactElement {
  const { t } = useTranslation('common')
  const urgent: ProviderQuotaEntry[] = []
  const healthy: ProviderQuotaEntry[] = []
  for (const entry of entries) {
    const tightest = tightestQuotaMetric(entry)
    if (tightest && tightest.severity !== 'ok') urgent.push(entry)
    else healthy.push(entry)
  }
  const showHealthyDivider = urgent.length > 0 && healthy.length > 0

  const renderEntry = (entry: ProviderQuotaEntry): ReactElement => {
    const meters = entry.metrics.filter(isMeterMetric)
    const details = entry.metrics.filter((metric) => !isMeterMetric(metric))
    const rawGroups = groupQuotaMetrics(meters)
    const groups = rawGroups ? sortMetricGroupsByUrgency(rawGroups) : undefined
    const tightest = tightestQuotaMetric(entry)
    const severity = tightest?.severity ?? 'ok'
    const fill = tightest ? quotaFillPercent(tightest.usedPercent, mode) : 0
    const pace = tightest ? quotaPace(tightest.metric, now) : undefined
    const paceAt = pace ? quotaFillPercent(pace.expectedUsedPercent, mode) : undefined
    const defaultOpen = Boolean(tightest && tightest.severity !== 'ok' && meters.length > 1)
    const open = expandedOverrides.get(entry.providerId) ?? defaultOpen
    const plan = quotaPlanLabel(entry.summary, entry.providerName)
    const account = quotaAccountLabel(entry.summary)
    const subtitle = compactRowSubtitle(entry, meters, mode, now, t, locale)
    const reminders = quotaResetReminders(meters, now)
    const summaryValue = tightest ? quotaValueText(tightest.metric, mode, t, locale).share : ''

    return (
      <div
        key={quotaEntryKey(entry)}
        className="kq-compact-entry"
        data-quota-provider={entry.providerId}
        data-open={open ? 'true' : 'false'}
        data-highlighted={highlightedProvider === entry.providerId ? 'true' : undefined}
      >
        <button
          type="button"
          className="kq-compact-row"
          data-severity={severity}
          aria-expanded={open}
          onClick={() => onToggleRow(entry.providerId, open)}
        >
          <span className="kq-card-icon is-compact">
            <ProviderIcon presetId={entry.presetId} providerId={entry.providerId} size={15} />
          </span>
          <span className="kq-compact-copy">
            <span className="kq-compact-title">
              <strong title={entry.providerName}>{entry.providerName}</strong>
              {plan ? <span className="kq-plan">{plan}</span> : null}
            </span>
            {subtitle ? <small title={subtitle}>{subtitle}</small> : null}
          </span>
          {tightest ? (
            <>
              <span
                key={tightest.metric.id}
                className="kq-track"
                role={open ? undefined : 'progressbar'}
                aria-hidden={open ? 'true' : undefined}
                aria-label={open ? undefined : entry.providerName}
                aria-valuemin={open ? undefined : 0}
                aria-valuemax={open ? undefined : 100}
                aria-valuenow={open ? undefined : Math.round(fill)}
                aria-valuetext={open ? undefined : summaryValue}
              >
                <span className="kq-fill" style={{ width: `${fill}%` }} />
                {paceAt !== undefined ? (
                  <span className="kq-pace" style={{ left: `${paceAt}%` }} data-quota-pace />
                ) : null}
              </span>
              <span className="kq-compact-value">{quotaPercentFigure(tightest.metric, mode, fill)}</span>
            </>
          ) : (
            <span className="kq-compact-spacer" />
          )}
          <span className="kq-compact-chevron" aria-hidden="true">
            {open ? <ChevronDown strokeWidth={1.8} /> : <ChevronRight strokeWidth={1.8} />}
          </span>
        </button>

        {open ? (
          <div className="kq-compact-detail">
            {groups ? groups.flatMap((group) => {
              const groupName = quotaGroupTitle(group.title, t)
              const hasReset = group.items.some((item) => Boolean(item.metric.resetsAt))
              return group.items.map(({ metric, windowTitle }) => (
                <CompactSubRow
                  key={metric.id}
                  metric={metric}
                  label={`${groupName} · ${quotaGroupedWindowLabel(windowTitle, t)}`}
                  reset={conciseReset(metric, now, t, locale) ?? (hasReset && (quotaUsedPercent(metric) ?? 0) === 0 ? t('usagePanelNotStarted') : undefined)}
                  mode={mode}
                  now={now}
                  locale={locale}
                  onToggleMode={onToggleMode}
                />
              ))
            }) : meters.map((metric) => (
              <CompactSubRow
                key={metric.id}
                metric={metric}
                label={quotaWindowLabel(metric, t)}
                reset={quotaCountLabelOrReset(metric, mode, now, t, locale)}
                mode={mode}
                now={now}
                locale={locale}
                onToggleMode={onToggleMode}
              />
            ))}
            {details.map((metric) => (
              <QuotaDetailRow key={metric.id} metric={metric} now={now} locale={locale} />
            ))}
            {reminders.map((reminder) => (
              <p key={reminder.metricId} className="kq-reminder" data-quota-reset-reminder={reminder.metricId}>
                {t('providerQuotaResetReminder', {
                  label: quotaWindowLabel(meters.find((metric) => metric.id === reminder.metricId)!, t),
                  percent: reminder.unusedPercent,
                  hours: reminder.hoursLeft
                })}
              </p>
            ))}
            {account || entry.localCost || (entry.dashboardUrl && onOpenDashboard) ? (
              <div className="kq-compact-foot">
                <div className="kq-compact-meta">
                  {account ? <small title={account}>{account}</small> : null}
                  {entry.localCost ? <LocalCostLine summary={entry.localCost} locale={locale} /> : null}
                </div>
                {entry.dashboardUrl && onOpenDashboard ? (
                  <button
                    type="button"
                    className="kq-icon-button"
                    onClick={() => onOpenDashboard(entry.dashboardUrl!)}
                    aria-label={t('providerQuotaOpenDashboard', { provider: entry.providerName })}
                    title={t('providerQuotaOpenDashboard', { provider: entry.providerName })}
                  >
                    <ExternalLink aria-hidden="true" strokeWidth={1.8} />
                  </button>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    )
  }

  return (
    <div className="kq-compact-list" data-quota-compact-list>
      {urgent.map(renderEntry)}
      {showHealthyDivider ? (
        <button
          type="button"
          className="kq-compact-divider"
          aria-expanded={!healthyCollapsed}
          data-quota-healthy-toggle
          onClick={onToggleHealthy}
        >
          <span>{t('usagePanelHealthyGroup')} · {healthy.length}</span>
          <span className="kq-compact-divider-action">
            {t(healthyCollapsed ? 'usagePanelExpandGroup' : 'usagePanelCollapseGroup')}
            {healthyCollapsed ? <ChevronDown aria-hidden="true" strokeWidth={1.8} /> : <ChevronUp aria-hidden="true" strokeWidth={1.8} />}
          </span>
        </button>
      ) : null}
      {!showHealthyDivider || !healthyCollapsed ? healthy.map(renderEntry) : null}
    </div>
  )
}
