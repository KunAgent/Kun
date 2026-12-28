import { memo, useMemo, useState, type KeyboardEvent, type ReactElement, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { DailyUsageBucket } from '../../hooks/use-daily-usage'
import type { ModelUsageSummary } from '../../hooks/use-model-usage'
import { formatCompactNumber } from '../../hooks/use-thread-usage'
import { harnessDisplayNames } from '../../lib/harness-display-name'
import {
  buildUsageCalendarWeeks,
  dailySummary,
  modelUsageBreakdownSummary,
  modelUsageChartBreakdown,
  usageHeatmapIntensityLevel
} from './initial-session-usage-support'
import styles from './UsageHistoryPanel.module.css'

type Days = { days: DailyUsageBucket[] }
const weekdayLabels = ['usageHeatmapWeekdayMon', 'usageHeatmapWeekdayWed', 'usageHeatmapWeekdayFri'] as const

/** One tab stop per chart. Hover, touch and keyboard all expose the same daily detail. */
function DayPlot({ days, calendar = false, children }: Days & { calendar?: boolean; children: ReactNode }): ReactElement {
  const { t, i18n } = useTranslation('common')
  const [active, setActive] = useState<{ index: number; right: boolean } | null>(null)
  const day = active && days[active.index]
  const weekly = calendar && days.length > 30
  function show(target: EventTarget, plot: HTMLDivElement): void {
    if (!(target instanceof Element)) return
    const button = target.closest<HTMLButtonElement>('button[data-day]')
    if (!button) return
    const bounds = plot.getBoundingClientRect()
    const cell = button.getBoundingClientRect()
    setActive({ index: Number(button.dataset.day), right: cell.left + cell.width / 2 < bounds.left + bounds.width / 2 })
  }
  function navigate(event: KeyboardEvent<HTMLDivElement>): void {
    if (!(event.target instanceof HTMLButtonElement)) return
    const index = Number(event.target.dataset.day)
    const step = weekly ? 7 : 1
    const keys: Record<string, number> = {
      ArrowLeft: index - step, ArrowRight: index + step, ArrowUp: index - 1, ArrowDown: index + 1,
      Home: 0, End: days.length - 1
    }
    if (!Object.hasOwn(keys, event.key)) return
    event.preventDefault()
    const next = Math.max(0, Math.min(days.length - 1, keys[event.key]))
    event.currentTarget.querySelector<HTMLButtonElement>(`button[data-day="${next}"]`)?.focus()
  }
  return (
    <div
      role="group" className={styles.plot} aria-label={t(calendar ? 'usageHeatmapGridLabel' : 'usagePanelTrend')}
      onMouseOver={(event) => show(event.target, event.currentTarget)}
      onClick={(event) => show(event.target, event.currentTarget)}
      onFocus={(event) => show(event.target, event.currentTarget)}
      onKeyDown={navigate} onBlur={() => setActive(null)} onMouseLeave={() => setActive(null)}
    >
      <div className={styles.scroll}>{children}</div>
      {day && (
        <div role="tooltip" aria-live="polite" className={styles.tooltip} style={active.right ? { right: 0 } : { left: 0 }}>
          {calendar ? dailySummary(day, t, i18n.language) : modelUsageBreakdownSummary(day.date, day, t, i18n.language)}
        </div>
      )}
    </div>
  )
}

function dateTick(date: string): string {
  return date.slice(5).replace('-', '/')
}

function showTick(index: number, count: number): boolean {
  if (count <= 7) return true
  const interval = Math.ceil(count / 6)
  return index === count - 1 || (index % interval === 0 && count - index > interval / 2)
}

export const UsageHistoryCalendar = memo(function UsageHistoryCalendar({ days }: Days): ReactElement {
  const { t, i18n } = useTranslation('common')
  const weekly = days.length > 30
  const weeks = weekly ? buildUsageCalendarWeeks(days) : []
  const useTurns = !days.some((day) => day.totalTokens > 0)
  const metrics = days.map((day) => useTurns ? day.turns : day.totalTokens).filter((value) => value > 0)
  const month = new Intl.DateTimeFormat(i18n.language, { month: 'short', timeZone: 'UTC' })
  const offset = weekly ? weeks[0].cells.findIndex(Boolean) : 0
  const columns = weekly ? weeks.length : days.length
  if (!columns) return <p className={styles.empty}>{t('usagePanelChartEmpty')}</p>
  return (
    <>
      <div className={styles.caption}>
        {t('usageHistoryDaily')}
        <span className={styles.legend}>
          {t('usageHeatmapLess')}
          {[0, 1, 2, 3, 4].map((level) => <i key={level} data-level={level} />)}
          {t('usageHeatmapMore')}
        </span>
      </div>
      <DayPlot days={days} calendar>
        <div className={weekly ? styles.calendar : styles.strip} style={{
          gridTemplateColumns: `${weekly ? '23px ' : ''}repeat(${columns}, minmax(0, 1fr))`,
          minWidth: weekly ? Math.max(300, 23 + columns * 11) : 300
        }}>
          {weekly && weekdayLabels.map((label, index) => (
            <span key={label} style={{ gridRow: 3 + 2 * index, gridColumn: 1 }} aria-hidden>{t(label)}</span>
          ))}
          {weeks.map((week, index) => {
            const start = week.cells.find((cell) => cell?.date.endsWith('-01'))
            if (!start || (columns > 30 && index > columns - 3)) return null
            return <span key={week.key} aria-hidden style={{ gridColumn: index + 2, gridRow: 1 }}>{month.format(new Date(start.date))}</span>
          })}
          {days.map((day, index) => (
            <button
              type="button" key={day.date} data-day={index} tabIndex={index === days.length - 1 ? 0 : -1}
              aria-label={`${day.date} · ${t('usageHeatmapModelTooltipTotalTokens', { value: formatCompactNumber(day.totalTokens) })}`}
              data-level={usageHeatmapIntensityLevel(day, metrics, useTurns)}
              style={weekly ? { gridColumn: 2 + Math.floor((offset + index) / 7), gridRow: 2 + (offset + index) % 7 } : undefined}
            >
              {!weekly && showTick(index, days.length) && <span>{dateTick(day.date)}</span>}
            </button>
          ))}
        </div>
      </DayPlot>
    </>
  )
})

const segments = ['cachedInput', 'uncachedInput', 'output'] as const

function ModelTrend({ days }: Days): ReactElement {
  const { t } = useTranslation('common')
  const bars = useMemo(() => days.map(modelUsageChartBreakdown), [days])
  const peak = Math.max(1, ...bars.map((bar) => bar.total))
  if (!days.length) return <p className={styles.empty}>{t('usagePanelChartEmpty')}</p>
  return (
    <DayPlot days={days}>
      <div className={styles.trend}>
        <div className={styles.axis} aria-hidden>
          <span>{formatCompactNumber(peak)}</span>
          <span>{formatCompactNumber(Math.round(peak / 2))}</span>
          <span>0</span>
        </div>
        <div className={styles.bars}>
          {bars.map((bar, index) => {
            const day = days[index]
            return (
              <button
                key={day.date} type="button" data-day={index} tabIndex={index === days.length - 1 ? 0 : -1}
                aria-label={`${day.date} · ${t('usageHeatmapModelTooltipTotalTokens', { value: formatCompactNumber(day.totalTokens) })}`}
              >
                {segments.map((segment) => bar[segment] > 0 && (
                  <i key={segment} data-segment={segment} style={{ height: `${100 * bar[segment] / peak}%` }} />
                ))}
                {showTick(index, days.length) && <span>{dateTick(day.date)}</span>}
              </button>
            )
          })}
        </div>
      </div>
    </DayPlot>
  )
}

const VISIBLE_MODELS = 5

export function UsageHistoryModels({ usage }: { usage: ModelUsageSummary }): ReactElement {
  const { t, i18n } = useTranslation('common')
  const [expanded, setExpanded] = useState(false)
  const models = usage.buckets.filter((bucket) => bucket.totalTokens > 0)
  const total = usage.totals.totalTokens
  return (
    <>
      <div className={styles.total}>
        <strong title={total.toLocaleString(i18n.language)}>{formatCompactNumber(total)}</strong> {t('usageHeatmapTokens')}
        <div className={styles.key}>
          <span><i data-segment="cachedInput" />{t('usageHistoryCachedInput')}</span>
          <span><i data-segment="uncachedInput" />{t('usageHistoryUncachedInput')}</span>
          <span><i data-segment="output" />{t('usageHeatmapModelTooltipOutput')}</span>
        </div>
      </div>
      <ModelTrend days={usage.days} />
      <ul className={styles.models} aria-label={t('usagePanelByModel')}>
        {(expanded ? models : models.slice(0, VISIBLE_MODELS)).map((bucket) => {
          const share = total > 0 ? Math.min(1, bucket.totalTokens / total) : 0
          const name = bucket.harnessIds?.length ? `${bucket.model} · ${harnessDisplayNames(bucket.harnessIds)}` : bucket.model
          return (
            <li key={bucket.model} title={modelUsageBreakdownSummary(name, bucket, t, i18n.language)}>
              <span>{name}</span>
              <span className={styles.rail} aria-hidden><i style={{ width: `${share * 100}%` }} /></span>
              <b>{formatCompactNumber(bucket.totalTokens)}</b>
              <small>{share.toLocaleString(i18n.language, { style: 'percent', maximumFractionDigits: 1 })}</small>
            </li>
          )
        })}
      </ul>
      {!models.length && <p className={styles.empty}>{t('usagePanelModelsEmpty')}</p>}
      {models.length > VISIBLE_MODELS && (
        <button type="button" className={styles.moreModels} aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          {expanded ? t('usagePanelShowFewerModels') : t('usagePanelShowAllModels', { count: models.length })}
        </button>
      )}
    </>
  )
}
