import type { ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronDown, ChevronRight } from 'lucide-react'
import type { TurnWorkSummary } from './message-timeline-process-summary'
import { formatDuration } from './message-timeline-tools'
import './work-meta-row.css'

/** Turn-level work metadata disclosure. Details stay collapsed until the user opens them. */
export function WorkMetaRow({
  summary,
  processing,
  durationMs,
  expanded,
  onToggle,
  collapsible = true
}: {
  summary?: TurnWorkSummary
  processing: boolean
  durationMs?: number
  expanded: boolean
  onToggle: () => void
  collapsible?: boolean
}): ReactElement {
  const { t } = useTranslation('common')

  // The row describes this turn's process log, not the whole task: a finished
  // reply can still leave background work running.
  const mainLabel = processing
    ? `${t('processing')}${typeof durationMs === 'number' ? ` · ${formatDuration(durationMs)}` : ''}`
    : typeof durationMs === 'number'
      ? t('turnRecordDuration', { duration: formatDuration(durationMs) })
      : t('turnRecord')

  const outcomes = summary?.outcomes.join(' · ')
  const activity = summary?.activity || (!outcomes ? mainLabel : '')
  const duration = !processing && (summary?.activity || outcomes) && typeof durationMs === 'number'
    ? formatDuration(durationMs) : ''
  const Chevron = expanded ? ChevronDown : ChevronRight
  const rowClass = 'flex min-h-[30px] w-full max-w-full items-center gap-2 text-left ds-type-secondary text-ds-muted'
  const content = (
    <>
      {collapsible ? <Chevron className="h-3.5 w-3.5 shrink-0 text-ds-faint" strokeWidth={1.8} aria-hidden="true" /> : null}
      {outcomes ? (
        <span data-work-outcomes className="min-w-0 py-1 font-medium text-ds-ink tabular-nums [overflow-wrap:anywhere]">
          {outcomes}
        </span>
      ) : null}
      {activity ? <span data-work-activity className="min-w-0 flex-1 truncate tabular-nums" title={activity}>{activity}</span> : null}
      {duration ? (
        <span data-work-duration className="ml-auto shrink-0 whitespace-nowrap ds-type-caption tabular-nums text-ds-faint" title={mainLabel}>{duration}</span>
      ) : null}
    </>
  )

  if (!collapsible) return <div data-work-meta-row="true" className={rowClass}>{content}</div>

  return (
    <button
      type="button"
      data-work-meta-row="true"
      onClick={onToggle}
      aria-expanded={expanded}
      className={`group ${rowClass} rounded-md transition-colors hover:text-ds-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-tint/30`}
    >
      {content}
    </button>
  )
}
