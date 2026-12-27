import { AlertCircle, ArrowUpRight, ExternalLink, KeyRound, LayoutGrid, List, RefreshCw } from 'lucide-react'
import type { ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import type {
  ProviderLocalCostSummary,
  ProviderQuotaEntry,
  ProviderQuotaMetric
} from '@shared/provider-quota'
import { openCodeGoQuotaNote } from '../../../../../kun/src/contracts/provider-quota-model'
import { quotaResetReminders } from '@shared/provider-quota-reminders'
import { ProviderIcon } from '../provider-icon'
import { formatProviderLocalCostAmount } from '../provider-local-cost-summary'
import { quotaBalanceFigure, quotaEntryKey, quotaPercentFigure } from './QuotaNumber'
import {
  QuotaBarMeter,
  QuotaRingMeter,
  quotaCompoundResetText,
  quotaGroupTitle,
  quotaGroupedWindowLabel,
  quotaResetText,
  quotaWindowLabel
} from './QuotaMeter'
import {
  formatQuotaAmount,
  groupQuotaMetrics,
  isMeterMetric,
  primaryBalance,
  quotaAccountLabel,
  quotaFillPercent,
  quotaPlanLabel,
  quotaSeverity,
  quotaUsedPercent,
  sortMetricGroupsByUrgency,
  tightestUsedPercent,
  type QuotaDisplayMode
} from './quota-view-model'
import type { QuotaLayoutMode } from './use-quota-display'

export type QuotaCardVariant = 'bars' | 'rings'

const COLLAPSED_METERS: Record<QuotaCardVariant, number> = { bars: 4, rings: 3 }

type CardContext = {
  mode: QuotaDisplayMode
  onToggleMode: () => void
  onChangeMode?: (mode: QuotaDisplayMode) => void
  now: number
  locale?: string
}

export function QuotaModeToggle({
  mode,
  onChange
}: {
  mode: QuotaDisplayMode
  onChange: (mode: QuotaDisplayMode) => void
}): ReactElement {
  const { t } = useTranslation('common')
  return (
    <div className="kq-seg" role="radiogroup" aria-label={t('usagePanelModeLabel')}>
      {(['used', 'left'] as const).map((option) => (
        <button
          key={option}
          type="button"
          role="radio"
          aria-checked={mode === option}
          data-active={mode === option ? 'true' : 'false'}
          data-quota-mode={option}
          onClick={() => onChange(option)}
          title={t(option === 'left' ? 'usagePanelShowLeftHint' : 'usagePanelShowUsedHint')}
        >
          {t(option === 'left' ? 'usagePanelModeLeft' : 'usagePanelModeUsed')}
        </button>
      ))}
    </div>
  )
}

export function QuotaLayoutToggle({
  layout,
  onChange
}: {
  layout: QuotaLayoutMode
  onChange: (layout: QuotaLayoutMode) => void
}): ReactElement {
  const { t } = useTranslation('common')
  return (
    <div className="kq-seg is-icon" role="radiogroup" aria-label={t('usagePanelLayoutLabel')}>
      {(['cards', 'compact'] as const).map((option) => {
        const label = t(option === 'cards' ? 'usagePanelLayoutCards' : 'usagePanelLayoutCompact')
        return (
          <button
            key={option}
            type="button"
            role="radio"
            aria-checked={layout === option}
            aria-label={label}
            title={label}
            data-active={layout === option ? 'true' : 'false'}
            data-quota-layout={option}
            onClick={() => onChange(option)}
          >
            {option === 'cards'
              ? <LayoutGrid aria-hidden="true" strokeWidth={1.8} />
              : <List aria-hidden="true" strokeWidth={1.8} />}
          </button>
        )
      })}
    </div>
  )
}

function CardHead({
  entry,
  onOpenDashboard,
  trailing
}: {
  entry: ProviderQuotaEntry
  onOpenDashboard?: (url: string) => void
  trailing?: ReactElement | null
}): ReactElement {
  const { t } = useTranslation('common')
  const plan = quotaPlanLabel(entry.summary, entry.providerName)
  const account = quotaAccountLabel(entry.summary)
  return (
    <div className="kq-card-head" title={entry.source}>
      <span className="kq-card-icon">
        <ProviderIcon presetId={entry.presetId} providerId={entry.providerId} size={16} />
      </span>
      <span className="kq-card-title">
        <strong title={entry.providerName}>{entry.providerName}</strong>
        {account ? <small title={account}>{account}</small> : null}
      </span>
      {plan ? <span className="kq-plan" title={entry.summary}>{plan}</span> : null}
      {trailing}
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
  )
}

/** A metric that is not a meter, on a line of its own: a balance, a count of resets. */
export function QuotaDetailRow({ metric, now, locale }: { metric: ProviderQuotaMetric; now: number; locale?: string }): ReactElement | null {
  const { t } = useTranslation('common')
  const amount = metric.remaining ?? metric.used ?? metric.limit
  if (amount === undefined) return null
  const reset = quotaResetText(metric, now, t, locale)
  return (
    <div className="kq-detail-row" data-quota-metric={metric.id}>
      <span>{quotaWindowLabel(metric, t)}</span>
      <strong>
        {metric.remaining !== undefined ? quotaBalanceFigure(metric, locale) : formatQuotaAmount(amount, metric.unit, locale)}
      </strong>
      {reset ? <small>{reset}</small> : null}
    </div>
  )
}

export function LocalCostLine({
  summary,
  locale,
  divided = false
}: {
  summary: ProviderLocalCostSummary
  locale?: string
  divided?: boolean
}): ReactElement {
  const { t } = useTranslation('common')
  const amount = (value: number | null): string => value === null
    ? t('providerQuotaLocalCostUnavailable')
    : formatProviderLocalCostAmount(value, locale)
  return (
    <p
      className={divided ? 'kq-local-cost is-divided' : 'kq-local-cost'}
      title={t('providerQuotaLocalCostDisclaimer')}
      data-provider-local-cost
    >
      {t('usagePanelLocalCost', {
        today: amount(summary.today.amount),
        month: amount(summary.last30Days.amount)
      })}
    </p>
  )
}

export function QuotaAllowanceCard({
  entry,
  variant,
  expanded,
  highlighted = false,
  onToggleExpanded,
  onOpenDashboard,
  ...context
}: CardContext & {
  entry: ProviderQuotaEntry
  variant: QuotaCardVariant
  expanded: boolean
  highlighted?: boolean
  onToggleExpanded: () => void
  onOpenDashboard?: (url: string) => void
}): ReactElement {
  const { t } = useTranslation('common')
  const meters = entry.metrics.filter(isMeterMetric)
  const details = entry.metrics.filter((metric) => !isMeterMetric(metric))
  const rawGroups = groupQuotaMetrics(meters)
  const groups = rawGroups ? sortMetricGroupsByUrgency(rawGroups) : undefined
  const limit = COLLAPSED_METERS[variant]
  const shown = groups || expanded ? meters : meters.slice(0, limit)
  const hidden = groups ? 0 : meters.length - shown.length
  const reminders = quotaResetReminders(meters, context.now)
  const severity = meters.length > 0 ? quotaSeverity(tightestUsedPercent(entry)) : 'ok'
  const Meter = variant === 'rings' ? QuotaRingMeter : QuotaBarMeter
  const moreButton = !groups && meters.length > limit ? (
    <button
      type="button"
      className="kq-text-button"
      aria-expanded={expanded}
      onClick={onToggleExpanded}
      data-quota-more={entry.providerId}
    >
      {expanded ? t('usagePanelShowFewerWindows') : t('usagePanelShowAllWindows', { count: meters.length })}
    </button>
  ) : null

  return (
    <article
      key={quotaEntryKey(entry)}
      className="kq-card"
      data-variant={variant}
      data-quota-provider={entry.providerId}
      data-severity={severity === 'ok' ? undefined : severity}
      data-highlighted={highlighted ? 'true' : undefined}
    >
      <CardHead entry={entry} onOpenDashboard={onOpenDashboard} />
      {entry.presetId === 'stepthesis' && !meters.length ? null : groups ? (
        <div className="kq-quota-groups">
          {groups.map((group) => {
            const hasAnyReset = group.items.some((item) => Boolean(item.metric.resetsAt))
            return (
              <section key={group.title} className="kq-quota-group" data-quota-group={group.title}>
                <h4 className="kq-quota-group-title">{quotaGroupTitle(group.title, t)}</h4>
                <div className="kq-meters" data-count={group.items.length}>
                  {group.items.map((item) => {
                    const used = quotaUsedPercent(item.metric) ?? 0
                    return (
                      <QuotaBarMeter
                        key={item.metric.id}
                        metric={item.metric}
                        labelOverride={quotaGroupedWindowLabel(item.windowTitle, t)}
                        resetOverride={item.metric.resetsAt
                          ? quotaCompoundResetText(item.metric.resetsAt, context.now, t)
                          : undefined}
                        idleHint={hasAnyReset && used === 0}
                        mode={context.mode}
                        now={context.now}
                        locale={context.locale}
                        onToggleMode={context.onToggleMode}
                      />
                    )
                  })}
                </div>
              </section>
            )
          })}
        </div>
      ) : variant === 'rings' ? (
        <div className="kq-rings-row">
          <p className="kq-rings-reset">
            {shown.map((metric) => quotaResetText(metric, context.now, t, context.locale)).filter(Boolean)[0] ??
              t('usagePanelNoReset')}
          </p>
          <div className="kq-rings">
            {shown.map((metric) => <Meter key={metric.id} metric={metric} {...context} />)}
          </div>
        </div>
      ) : (
        <div className="kq-meters" data-count={shown.length}>
          {shown.map((metric) => <Meter key={metric.id} metric={metric} {...context} />)}
        </div>
      )}
      {hidden > 0 || expanded ? <div className="kq-card-more">{moreButton}</div> : null}
      {details.map((metric) => (
        <QuotaDetailRow key={metric.id} metric={metric} now={context.now} locale={context.locale} />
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
      {entry.localCost ? <LocalCostLine summary={entry.localCost} locale={context.locale} divided /> : null}
    </article>
  )
}

export function QuotaBalanceGrid({
  entries,
  locale,
  onOpenDashboard,
  embedded = false
}: {
  entries: ProviderQuotaEntry[]
  locale?: string
  onOpenDashboard?: (url: string) => void
  embedded?: boolean
}): ReactElement {
  const { t } = useTranslation('common')
  return (
    <div className="kq-balances" data-embedded={embedded ? 'true' : undefined}>
      {entries.map((entry) => {
        const balance = primaryBalance(entry)
        const others = entry.metrics.filter((metric) => metric !== balance && metric.remaining !== undefined)
        const clickable = Boolean(entry.dashboardUrl && onOpenDashboard)
        const body = (
          <>
            <span className="kq-balance-name">
              <ProviderIcon presetId={entry.presetId} providerId={entry.providerId} size={14} />
              <span title={entry.providerName}>{entry.providerName}</span>
              {clickable ? <ArrowUpRight className="kq-balance-arrow" aria-hidden="true" strokeWidth={1.8} /> : null}
            </span>
            <strong className="kq-balance-amount">
              {balance ? quotaBalanceFigure(balance, locale) : '—'}
            </strong>
            {others.map((metric) => (
              <span key={metric.id} className="kq-balance-extra">
                {quotaWindowLabel(metric, t)} {quotaBalanceFigure(metric, locale)}
              </span>
            ))}
            {entry.localCost ? <LocalCostLine summary={entry.localCost} locale={locale} /> : null}
          </>
        )
        return clickable ? (
          <button
            key={quotaEntryKey(entry)}
            type="button"
            className="kq-balance"
            data-quota-provider={entry.providerId}
            onClick={() => onOpenDashboard!(entry.dashboardUrl!)}
            title={t('providerQuotaOpenDashboard', { provider: entry.providerName })}
          >
            {body}
          </button>
        ) : (
          <div key={quotaEntryKey(entry)} className="kq-balance" data-quota-provider={entry.providerId}>
            {body}
          </div>
        )
      })}
    </div>
  )
}

function formatLastUpdated(updatedAt: string | undefined, now: number, locale?: string): string | undefined {
  if (!updatedAt) return undefined
  const parsed = Date.parse(updatedAt)
  if (!Number.isFinite(parsed)) return undefined
  const date = new Date(parsed)
  const today = new Date(now)
  const sameDay = date.toDateString() === today.toDateString()
  return new Intl.DateTimeFormat(
    locale,
    sameDay
      ? { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }
      : { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }
  ).format(date)
}

export function QuotaProblemList({
  entries,
  mode = 'left',
  now = Date.now(),
  locale,
  retrying,
  onRetry,
  onOpenDashboard,
  onFix,
  fixLabel
}: {
  entries: ProviderQuotaEntry[]
  mode?: QuotaDisplayMode
  now?: number
  locale?: string
  retrying: boolean
  onRetry: () => void
  onOpenDashboard?: (url: string) => void
  onFix?: () => void
  fixLabel?: string
}): ReactElement {
  const { t } = useTranslation('common')
  return (
    <div className="kq-problems">
      {entries.map((entry) => {
        const credentials = entry.status === 'missing_credentials'
        const guideUrl = entry.status === 'unsupported' ? entry.dashboardUrl : undefined
        const account = quotaAccountLabel(entry.summary)
        const updatedText = entry.status === 'error' ? formatLastUpdated(entry.updatedAt, now, locale) : undefined
        const subtitle = updatedText ? t('usagePanelLastUpdatedAt', { time: updatedText }) : account
        const staleMeters = entry.status === 'error' ? entry.metrics.filter(isMeterMetric).slice(0, 2) : []
        const message = entry.presetId === 'opencode-go' ? openCodeGoQuotaNote(/^zh/i.test(locale ?? ''))
          : guideUrl && entry.presetId === 'gemini-subscription' && !entry.source
          ? t('usagePanelAntigravityQuotaHint')
          : entry.message || (credentials ? t('providerQuotaMissingCredentialsHint')
            : entry.status === 'available' ? t('providerQuotaNoMetrics') : t('providerQuotaLoadFailed'))
        const tone = credentials ? 'warn' : guideUrl || entry.status === 'available' ? 'neutral' : 'danger'
        return (
          <div key={quotaEntryKey(entry)} className="kq-problem" data-quota-provider={entry.providerId} data-status={entry.status}>
            <div className="kq-problem-head">
              <span className="kq-card-icon">
                <ProviderIcon presetId={entry.presetId} providerId={entry.providerId} size={15} />
              </span>
              <span className="kq-problem-identity">
                <strong title={entry.providerName}>{entry.providerName}</strong>
                {subtitle ? <small title={subtitle}>{subtitle}</small> : null}
              </span>
              {guideUrl ? null : (
                <span className="kq-problem-status" data-tone={tone}>
                  {credentials ? <KeyRound aria-hidden="true" /> : <AlertCircle aria-hidden="true" />}
                  {t(credentials ? 'providerQuotaMissingCredentials'
                    : entry.status === 'available' ? 'usagePanelNoData' : 'providerQuotaError')}
                </span>
              )}
            </div>
            {staleMeters.length > 0 ? (
              <div className="kq-problem-stale" aria-hidden="true">
                {staleMeters.map((metric) => {
                  const used = quotaUsedPercent(metric) ?? 0
                  const fill = quotaFillPercent(used, mode)
                  return (
                    <div key={metric.id} className="kq-problem-stale-row" data-severity={quotaSeverity(used)}>
                      <div>
                        <span>{quotaWindowLabel(metric, t)}</span>
                        <span>{quotaPercentFigure(metric, mode, fill)}</span>
                      </div>
                      <span className="kq-track">
                        <span className="kq-fill" style={{ width: `${fill}%` }} />
                      </span>
                    </div>
                  )
                })}
              </div>
            ) : null}
            <div className="kq-problem-banner" data-tone={tone}>
              <p title={message}>{message}</p>
              {guideUrl && onOpenDashboard ? (
                <button type="button" className="kq-chip-button" onClick={() => onOpenDashboard(guideUrl)}>
                  {t('usagePanelOpenQuotaGuide')}
                </button>
              ) : null}
              {credentials && onFix ? (
                <button type="button" className="kq-chip-button is-primary" onClick={onFix}>{fixLabel}</button>
              ) : null}
              {!guideUrl && !credentials ? (
                <button
                  type="button"
                  className="kq-chip-button"
                  onClick={onRetry}
                  disabled={retrying}
                  aria-label={t('usagePanelRetryProvider', { provider: entry.providerName })}
                >
                  <RefreshCw aria-hidden="true" className={retrying ? 'kq-spin' : undefined} />
                  {t('usagePanelRetry')}
                </button>
              ) : null}
            </div>
            {entry.localCost ? <LocalCostLine summary={entry.localCost} locale={locale} /> : null}
          </div>
        )
      })}
    </div>
  )
}

export function QuotaUnsupportedNote({ entries, locale }: { entries: ProviderQuotaEntry[]; locale?: string }): ReactElement {
  const { t } = useTranslation('common')
  const names = entries.map((entry) => entry.providerName).join(/^(?:zh|ja)\b/i.test(locale ?? '') ? '、' : ', ')
  return (
    <p className="kq-footnote" data-quota-unsupported title={t('providerQuotaUnsupportedHint')}>
      {t('usagePanelUnsupportedNote', { count: entries.length, names })}
    </p>
  )
}

export function QuotaSectionHead({
  label,
  count,
  children
}: {
  label: string
  count?: number
  children?: ReactElement | null
}): ReactElement {
  return (
    <div className="kq-section-head">
      <h3>{label}</h3>
      {count !== undefined ? <span className="kq-count">{count}</span> : null}
      <span className="kq-grow" />
      {children}
    </div>
  )
}
