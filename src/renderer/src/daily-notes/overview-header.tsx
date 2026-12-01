import { Bot } from 'lucide-react'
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

export function OverviewHeader({ heading, copy, done, total, disabled, rollover, onPlan }: Props) {
  return (
    <header className="note-hero">
      <div className="note-hero-bar">{heading}</div>
      {(total > 0 || onPlan) && (
        <div className="note-hero-actions">
          <span className="note-inline-progress">
            <span className="note-track" aria-hidden>
              <i style={{ width: `${total ? (done / total) * 100 : 0}%` }} />
            </span>
            <span>{copy.progress.replace('{{done}}', String(done)).replace('{{total}}', String(total))}</span>
          </span>
          {onPlan && (
            <button type="button" className="note-plan-kun" disabled={disabled} onClick={event => onPlan(event.altKey)}>
              <Bot size={14} aria-hidden />{copy.planWithKun}
            </button>
          )}
        </div>
      )}
      {rollover && (
        <div className="note-rollover-banner">
          <span>{rollover.text}</span>
          <button type="button" disabled={disabled} onClick={rollover.onRollover}>{rollover.action}</button>
        </div>
      )}
    </header>
  )
}
