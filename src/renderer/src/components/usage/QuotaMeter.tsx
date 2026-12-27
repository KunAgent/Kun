import type { ReactElement } from 'react'
import type { TFunction } from 'i18next'
import { useTranslation } from 'react-i18next'
import type { ProviderQuotaMetric } from '@shared/provider-quota'
import { quotaPercentFigure } from './QuotaNumber'
import {
  formatPercent,
  quotaCountText,
  quotaFillPercent,
  quotaPace,
  quotaResetParts,
  quotaSeverity,
  quotaUsedPercent,
  quotaWindowName,
  splitCompoundResetDuration,
  type QuotaDisplayMode
} from './quota-view-model'

type MeterProps = {
  metric: ProviderQuotaMetric
  mode: QuotaDisplayMode
  now: number
  locale?: string
  onToggleMode: () => void
  labelOverride?: string
  resetOverride?: string
  idleHint?: boolean
}

export function quotaGroupTitle(title: string, t: TFunction): string {
  const lower = title.trim().toLowerCase()
  if (lower === 'gemini models') return t('usagePanelGroupGemini')
  if (lower === 'claude and gpt models') return t('usagePanelGroupClaudeGpt')
  return title
}

export function quotaGroupedWindowLabel(windowTitle: string, t: TFunction): string {
  const lower = windowTitle.trim().toLowerCase()
  if (/^(?:weekly|seven[-\s]?day)\s+limit$/.test(lower)) return t('usagePanelWindowWeekly')
  if (/^(?:5\s*h|five[-\s]?hour)\s+limit$/.test(lower)) return t('usagePanelWindowFiveHours')
  const match = /^(\d+)\s*([hd])\s+limit$/.exec(lower)
  if (match) {
    return t(match[2] === 'h' ? 'usagePanelWindowHours' : 'usagePanelWindowDays', {
      count: Number(match[1])
    })
  }
  return windowTitle
}

export function quotaCompoundResetText(resetsAt: string, now: number, t: TFunction): string | undefined {
  const duration = quotaResetDuration(resetsAt, now, t)
  return duration ? t('usagePanelResetsRelative', { duration }) : undefined
}

export function quotaResetDuration(resetsAt: string, now: number, t: TFunction): string | undefined {
  const at = Date.parse(resetsAt)
  if (!Number.isFinite(at)) return undefined
  const parts = splitCompoundResetDuration(at - now)
  if (!parts) return undefined
  const { days, hours, minutes } = parts
  return days > 0
    ? hours > 0
      ? t('usagePanelDurationDaysHours', { days, hours })
      : t('usagePanelDurationDays', { days })
    : hours > 0
      ? minutes > 0
        ? t('usagePanelDurationHoursMinutes', { hours, minutes })
        : t('usagePanelDurationHours', { hours })
      : t('usagePanelDurationMinutes', { minutes })
}

export function quotaWindowLabel(metric: ProviderQuotaMetric, t: TFunction, short = false): string {
  // StepThesis publishes an opaque period key; localize only the generic total label.
  if (metric.id === 'stepthesis-usage') {
    return metric.label.trim().toLowerCase() === 'usage · total'
      ? t('usagePanelTotalAllowance')
      : metric.label
  }
  const name = quotaWindowName(metric)
  if (!name.span) {
    const raw = name.raw ?? metric.label
    return /^general\s+interval\s+quota$/i.test(raw) ? t('usagePanelIntervalQuota') : raw
  }
  const span = t(
    name.span.unit === 'hours'
      ? short ? 'usagePanelWindowHoursShort' : 'usagePanelWindowHours'
      : short ? 'usagePanelWindowDaysShort' : 'usagePanelWindowDays',
    { count: name.span.count }
  )
  return name.scope && name.scope.toLowerCase() !== 'general' ? `${name.scope} · ${span}` : span
}

/** "Used 42%" or "Left 58%", with the vendor's own count alongside it. */
export function quotaValueText(
  metric: ProviderQuotaMetric,
  mode: QuotaDisplayMode,
  t: TFunction,
  locale?: string
): { count?: string; share: string } {
  const used = quotaUsedPercent(metric) ?? 0
  const share = t(mode === 'left' ? 'usagePanelLeftPercent' : 'usagePanelUsedPercent', {
    percent: formatPercent(quotaFillPercent(used, mode))
  })
  const count = quotaCountText(metric, mode, locale)
  return count ? { count, share } : { share }
}

export function quotaFormattedCount(
  metric: ProviderQuotaMetric,
  mode: QuotaDisplayMode,
  t: TFunction,
  locale?: string
): string | undefined {
  const count = quotaCountText(metric, mode, locale)
  if (!count) return undefined
  return t(mode === 'left' ? 'usagePanelLeftCount' : 'usagePanelUsedCount', { value: count })
}

export function quotaCountLabelOrReset(
  metric: ProviderQuotaMetric,
  mode: QuotaDisplayMode,
  now: number,
  t: TFunction,
  locale?: string
): string | undefined {
  const count = quotaFormattedCount(metric, mode, t, locale)
  const reset = metric.resetsAt
    ? (quotaCompoundResetText(metric.resetsAt, now, t) ?? quotaResetText(metric, now, t, locale))
    : undefined
  if (count && reset) return `${count} · ${reset}`
  return count ?? reset
}

export function quotaResetText(
  metric: ProviderQuotaMetric,
  now: number,
  t: TFunction,
  locale?: string
): string | undefined {
  if (!metric.resetsAt) return undefined
  const parts = quotaResetParts(metric.resetsAt, now, locale)
  if (!parts) return undefined
  const expiry = metric.id === 'reset-credits'
  if (!parts.relative) return t(expiry ? 'usagePanelExpiresAt' : 'usagePanelResetsAt', { clock: parts.clock })
  return t(expiry ? 'usagePanelExpiresIn' : 'usagePanelResetsIn', {
    clock: parts.clock,
    relative: parts.relative
  })
}

/** "Opus · 7-day": the span kept whole when the name wraps. */
function labelParts(label: string): ReactElement {
  const cut = label.lastIndexOf(' · ')
  if (cut < 0) return <>{label}</>
  return <>{label.slice(0, cut + 3)}<span className="kq-nowrap">{label.slice(cut + 3)}</span></>
}

function modeToggleTitle(mode: QuotaDisplayMode, t: TFunction): string {
  return t(mode === 'left' ? 'usagePanelShowUsedHint' : 'usagePanelShowLeftHint')
}

export function QuotaPaceLegend({ mode }: { mode: QuotaDisplayMode }): ReactElement {
  const { t } = useTranslation('common')
  return (
    <p className="kq-pace-legend" data-quota-pace-legend>
      <span className="kq-pace-swatch-label">
        <span className="kq-pace-swatch" aria-hidden="true" />
        {t('usagePanelPaceLegendLabel')}
      </span>
      <span className="kq-pace-legend-sep" aria-hidden="true">·</span>
      <span>{t(mode === 'left' ? 'usagePanelPaceLegendLeft' : 'usagePanelPaceLegendUsed')}</span>
    </p>
  )
}

/** One window as a labelled bar: its name, its figure, its pace mark, and its reset. */
export function QuotaBarMeter({
  metric,
  mode,
  now,
  locale,
  onToggleMode,
  labelOverride,
  resetOverride,
  idleHint = false
}: MeterProps): ReactElement {
  const { t } = useTranslation('common')
  const used = quotaUsedPercent(metric) ?? 0
  const fill = quotaFillPercent(used, mode)
  const pace = quotaPace(metric, now)
  const paceAt = pace ? quotaFillPercent(pace.expectedUsedPercent, mode) : undefined
  const paceTitle = pace ? t('usagePanelPaceTitle', { percent: formatPercent(pace.expectedUsedPercent) }) : undefined
  const label = labelOverride ?? quotaWindowLabel(metric, t)
  const value = quotaValueText(metric, mode, t, locale)
  const countLabel = value.count ? quotaFormattedCount(metric, mode, t, locale) : undefined
  const resetParts = !resetOverride && metric.resetsAt ? quotaResetParts(metric.resetsAt, now, locale) : undefined
  const expiry = metric.id === 'reset-credits'
  const resetLead = resetOverride ?? (resetParts
    ? t(expiry ? 'usagePanelExpiresAt' : 'usagePanelResetsAt', { clock: resetParts.clock })
    : undefined)
  const resetRelative = resetParts?.relative
  const valueText = value.count ? `${value.count} · ${value.share}` : value.share
  const hasFoot = Boolean(resetLead || resetRelative || pace?.ahead || (!resetLead && countLabel) || idleHint)

  return (
    <div
      className="kq-meter"
      data-quota-metric={metric.id}
      data-severity={quotaSeverity(used)}
      title={metric.label === label ? undefined : metric.label}
    >
      <div className="kq-meter-head">
        <span className="kq-meter-name">{labelParts(label)}</span>
        <button
          type="button"
          className="kq-meter-value"
          onClick={onToggleMode}
          title={`${valueText}\n${modeToggleTitle(mode, t)}`}
        >
          {quotaPercentFigure(metric, mode, fill, value.share)}
        </button>
      </div>
      <div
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
            title={paceTitle}
            data-quota-pace
          />
        ) : null}
      </div>
      {countLabel && resetLead ? <p className="kq-meter-count">{countLabel}</p> : null}
      {hasFoot ? (
        <p className="kq-reset">
          {resetLead ? <span>{resetLead}</span> : countLabel ? <span className="kq-meter-count-inline">{countLabel}</span> : (
            <span className="kq-reset-idle">{t('usagePanelNotStarted')}</span>
          )}
          {resetRelative || pace?.ahead ? (
            <span className="kq-reset-tail">
              {resetRelative ? <span>{resetRelative}</span> : null}
              {pace?.ahead ? (
                <span className="kq-pace-note" title={paceTitle}>
                  {t('usagePanelPaceAhead')}
                </span>
              ) : null}
            </span>
          ) : null}
        </p>
      ) : null}
    </div>
  )
}

const RING_RADIUS = 21
const RING_LENGTH = 2 * Math.PI * RING_RADIUS

/** One window as a ring with its share inside: compact radial meter variant. */
export function QuotaRingMeter({ metric, mode, now, locale, onToggleMode }: MeterProps): ReactElement {
  const { t } = useTranslation('common')
  const used = quotaUsedPercent(metric) ?? 0
  const fill = quotaFillPercent(used, mode)
  const label = quotaWindowLabel(metric, t)
  const short = quotaWindowLabel(metric, t, true)
  const value = quotaValueText(metric, mode, t, locale)
  const reset = quotaResetText(metric, now, t, locale)
  const title = [`${label} · ${value.count ? `${value.count} · ` : ''}${value.share}`, reset, modeToggleTitle(mode, t)]
    .filter(Boolean)
    .join('\n')
  return (
    <button
      type="button"
      className="kq-ring"
      data-quota-metric={metric.id}
      data-severity={quotaSeverity(used)}
      onClick={onToggleMode}
      title={title}
      aria-label={title}
    >
      <svg viewBox="0 0 50 50" aria-hidden="true">
        <circle className="kq-ring-track" cx="25" cy="25" r={RING_RADIUS} />
        <circle
          className="kq-ring-fill"
          cx="25"
          cy="25"
          r={RING_RADIUS}
          strokeDasharray={`${(fill / 100) * RING_LENGTH} ${RING_LENGTH}`}
        />
      </svg>
      <span className="kq-ring-value">{quotaPercentFigure(metric, mode, fill)}</span>
      {short.includes(' · ') ? (
        <span className="kq-ring-name is-stacked">
          <span>{short.slice(0, short.lastIndexOf(' · '))}</span>
          <span>{short.slice(short.lastIndexOf(' · ') + 3)}</span>
        </span>
      ) : (
        <span className="kq-ring-name">{short}</span>
      )}
    </button>
  )
}
