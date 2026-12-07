import { Bot, ChevronRight, History } from 'lucide-react'
import type { ReactNode } from 'react'
import type { DailyNotesCopy } from './copy'

export type RolloverBanner = { text: string; action: string; onRollover: () => void }

type Props = {
  heading: ReactNode
  copy: DailyNotesCopy
  done: number
  total: number
  disabled: boolean
  rollover?: RolloverBanner | null
  onPlan?: (draftOnly: boolean) => void
}

export function OverviewProgress({ copy, done, total, disabled, onPlan }: Pick<Props, 'copy' | 'done' | 'total' | 'disabled' | 'onPlan'>) {
  if (!total && !onPlan) return null
  return (
    <div className="note-hero-actions">
      <span className="note-inline-progress">
        <span className="note-track" aria-hidden>
          <i style={{ transform: `scaleX(${total ? done / total : 0})` }} />
        </span>
        <span>{copy.progress.replace('{{done}}', String(done)).replace('{{total}}', String(total))}</span>
      </span>
      {onPlan && (
        <button type="button" className="note-plan-kun" disabled={disabled} onClick={event => onPlan(event.altKey)}>
          <Bot size={14} aria-hidden />{copy.planWithKun}
        </button>
      )}
    </div>
  )
}

export function OverviewRollover({ rollover, disabled, compact = false }: Pick<Props, 'rollover' | 'disabled'> & { compact?: boolean }) {
  if (!rollover) return null
  return (
    <div className="note-rollover-banner">
      {compact && <History size={16} aria-hidden />}
      <span>{rollover.text}</span>
      <button type="button" disabled={disabled} onClick={rollover.onRollover}>
        {rollover.action}{compact && <ChevronRight size={14} aria-hidden />}
      </button>
    </div>
  )
}

export function OverviewHeader({ heading, copy, done, total, disabled, rollover, onPlan }: Props) {
  return (
    <header className="note-hero">
      <div className="note-hero-bar">{heading}</div>
      <OverviewProgress {...{ copy, done, total, disabled, onPlan }} />
      <OverviewRollover {...{ rollover, disabled }} />
    </header>
  )
}
