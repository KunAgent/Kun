import { ArrowUpRight, Info } from 'lucide-react'
import { useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import type { ProviderQuotaEntry, ProviderQuotaMetric } from '@shared/provider-quota'
import { quotaResetReminders } from '@shared/provider-quota-reminders'
import { ProviderIcon } from '../provider-icon'
import { QuotaBoard, type QuotaBoardProps } from './QuotaBoard'
import { quotaBalanceFigure, quotaEntryKey, quotaPercentFigure } from './QuotaNumber'
import { quotaResetDuration, quotaResetText, quotaValueText, quotaWindowLabel } from './QuotaMeter'
import {
  LocalCostLine, QuotaDetailRow, QuotaProblemList, QuotaSectionHead, QuotaUnsupportedNote
} from './QuotaSections'
import {
  classifyQuotaEntries, isMeterMetric, parseGroupedMetricLabel,
  primaryBalance, quotaAccountLabel, quotaFillPercent, quotaPlanLabel, quotaSeverity,
  quotaUsedPercent, type QuotaDisplayMode
} from './quota-view-model'
import { useQuotaDisplayMode } from './use-quota-display'

type QuotaSummaryListProps = Omit<QuotaBoardProps, 'variant'> & { now: number }
type Display = { now: number; mode: QuotaDisplayMode; toggle: () => void }

function SummaryMeter({ metric, now, mode, toggle }: Display & { metric: ProviderQuotaMetric }): ReactElement {
  const { t, i18n } = useTranslation('common')
  const locale = i18n.resolvedLanguage
  const used = quotaUsedPercent(metric)!
  const fill = quotaFillPercent(used, mode)
  const group = parseGroupedMetricLabel(metric.label)
  // Keep both the pool and the window visible in the narrow first column.
  const pool = group?.groupTitle.replace(/ models$/i, '').replace(/^Claude and GPT$/i, 'Claude/GPT')
  const label = group
    ? `${pool} · ${quotaWindowLabel({ ...metric, label: group.windowTitle }, t, true)}`
    : quotaWindowLabel(metric, t)
  const value = quotaValueText(metric, mode, t, locale)
  const duration = metric.resetsAt ? quotaResetDuration(metric.resetsAt, now, t) : undefined
  const reset = quotaResetText(metric, now, t, locale)
  const hint = t(mode === 'left' ? 'usagePanelShowUsedHint' : 'usagePanelShowLeftHint')
  const description = [value.share, value.count, reset].filter(Boolean).join(' · ')
  const count = value.count && metric.unit === 'requests' ? value.count.replace(/ requests$/, '') : value.count
  return (
    <div className="kq-meter" data-quota-metric={metric.id} data-severity={quotaSeverity(used)}>
      <span title={metric.label}>{label}</span>
      <span className="kq-summary-reset" title={reset ?? value.count ?? t('usagePanelNoReset')}>
        {duration ?? count ?? '—'}
      </span>
      <div
        className="kq-track" role="progressbar" aria-label={label}
        aria-valuemin={0} aria-valuemax={100} aria-valuenow={fill} aria-valuetext={description}
      >
        <span className="kq-fill" style={{ width: `${fill}%` }} />
      </div>
      <button
        type="button" className="kq-meter-value" onClick={toggle}
        aria-label={`${label} · ${value.share}. ${hint}`} title={`${description}\n${hint}`}
      >
        {quotaPercentFigure(metric, mode, fill)}
      </button>
    </div>
  )
}

function SummaryProvider({ entry, display, onOpenDashboard }: {
  entry: ProviderQuotaEntry
  display: Display
  onOpenDashboard: QuotaBoardProps['onOpenDashboard']
}): ReactElement {
  const { t, i18n } = useTranslation('common')
  const [showCost, setShowCost] = useState(false)
  const locale = i18n.resolvedLanguage
  const plan = quotaPlanLabel(entry.summary, entry.providerName)
  const account = quotaAccountLabel(entry.summary)
  const meters = entry.metrics.filter(isMeterMetric)
  const balance = meters.length ? undefined : primaryBalance(entry)
  const details = entry.metrics.filter((metric) => metric !== balance && !isMeterMetric(metric))
  const dashboard = entry.dashboardUrl
  const identity = (
    <>
      <ProviderIcon presetId={entry.presetId} providerId={entry.providerId} size={18} />
      <strong title={entry.providerName}>{entry.providerName}</strong>
      {plan && !balance ? <small title={entry.summary}>{plan}</small> : null}
      {account ? <small title={account}>{account}</small> : null}
    </>
  )
  return (
    <article className="kq-summary-provider" data-quota-provider={entry.providerId} aria-label={entry.providerName}>
      <div className="kq-summary-name" data-balance={Boolean(balance)}>
        {dashboard && onOpenDashboard ? (
          <button
            type="button" className="kq-summary-identity" onClick={() => onOpenDashboard(dashboard)}
            aria-label={t('providerQuotaOpenDashboard', { provider: entry.providerName })}
            title={t('providerQuotaOpenDashboard', { provider: entry.providerName })}
          >
            {identity}<ArrowUpRight size={14} aria-hidden="true" />
          </button>
        ) : <div className="kq-summary-identity" title={entry.source}>{identity}</div>}
        {entry.localCost ? (
          <button
            type="button" className="kq-summary-cost" aria-expanded={showCost}
            aria-label={t('providerQuotaLocalCostTitle')} title={t('providerQuotaLocalCostTitle')}
            onClick={() => setShowCost(!showCost)}
          >
            <Info size={14} aria-hidden="true" />
          </button>
        ) : null}
        {balance?.remaining !== undefined ? (
          <span className="kq-summary-balance" data-quota-metric={balance.id} title={balance.label}>
            <small>{t('usagePanelBalances')}</small>
            <strong>{quotaBalanceFigure(balance, locale)}</strong>
          </span>
        ) : null}
      </div>
      {entry.localCost ? (
        <div hidden={!showCost}><LocalCostLine summary={entry.localCost} locale={locale} /></div>
      ) : null}
      {meters.length || details.length ? (
        <div className="kq-summary-rows">
          {meters.map((metric) => <SummaryMeter key={metric.id} metric={metric} {...display} />)}
          {details.map((metric) => (
            <QuotaDetailRow key={metric.id} metric={metric} now={display.now} locale={locale} />
          ))}
        </div>
      ) : null}
      {quotaResetReminders(meters, display.now).map((reminder) => (
        <p className="kq-reminder" key={reminder.metricId} data-quota-reset-reminder={reminder.metricId}>
          {t('providerQuotaResetReminder', {
            label: reminder.label, percent: reminder.unusedPercent, hours: reminder.hoursLeft
          })}
        </p>
      ))}
    </article>
  )
}

export function QuotaSummaryList({ now, ...props }: QuotaSummaryListProps): ReactElement {
  const { t, i18n } = useTranslation('common')
  const [mode, setMode] = useQuotaDisplayMode('left')
  const { allowances, balances, problems, unsupported } = classifyQuotaEntries(props.result.entries)
  if (!allowances.length && !balances.length && !problems.length) {
    return <QuotaBoard {...props} variant="bars" />
  }
  const display = { now, mode, toggle: () => setMode(mode === 'left' ? 'used' : 'left') }
  return (
    <div className="kq-board kq-summary-list" data-mode={mode}>
      {allowances.some((entry) => entry.metrics.some(isMeterMetric)) ? (
        <header className="kq-summary-columns">
          <span>{t('trayQuotaProviderWindow')}</span>
          <span>{t('trayQuotaResetCount')}</span>
          <span>{t(mode === 'left' ? 'trayQuotaRemaining' : 'usagePanelModeUsed')}</span>
        </header>
      ) : null}
      {[...allowances, ...balances].map((entry) => (
        <SummaryProvider
          key={quotaEntryKey(entry)} entry={entry} display={display} onOpenDashboard={props.onOpenDashboard}
        />
      ))}
      {problems.length ? (
        <section className="kq-section" aria-label={t('usagePanelNeedsAttention')}>
          <QuotaSectionHead label={t('usagePanelNeedsAttention')} count={problems.length} />
          <QuotaProblemList
            entries={problems} mode={mode} now={now} locale={i18n.resolvedLanguage}
            retrying={props.retrying} onRetry={props.onRetry} onOpenDashboard={props.onOpenDashboard}
            onFix={props.onFix} fixLabel={props.fixLabel}
          />
        </section>
      ) : null}
      {unsupported.length ? <QuotaUnsupportedNote entries={unsupported} locale={i18n.resolvedLanguage} /> : null}
    </div>
  )
}
