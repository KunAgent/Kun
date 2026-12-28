import type { ReactElement } from 'react'
import { ActivityGlyph } from '../icons/ActivityGlyph'

export type SidebarActivity = 'awaiting-input' | 'running' | 'failed' | 'unread' | 'idle'

type Props = {
  activity: SidebarActivity
  runningLabel: string
  failedLabel: string
  unreadLabel: string
  awaitingInputLabel: string
  className?: string
}

/** Background rows only know the thread state. Never observe their transcript. */
export function SidebarActivityIndicator({
  activity, runningLabel, failedLabel, unreadLabel, awaitingInputLabel, className = ''
}: Props): ReactElement | null {
  if (activity === 'running') {
    return <ActivityGlyph action="working" size={16} label={runningLabel} className={className} />
  }
  if (activity === 'awaiting-input' || activity === 'failed') {
    const waiting = activity === 'awaiting-input'
    const label = waiting ? awaitingInputLabel : failedLabel
    return (
      <span className={`inline-flex ${className}`} title={label}>
        <ActivityGlyph action={waiting ? 'waiting' : 'error'} size={16} label={label} />
      </span>
    )
  }
  if (activity === 'unread') {
    return (
      <span
        className={`block h-2 w-2 shrink-0 rounded-full bg-accent shadow-[0_0_0_1px_rgba(79,124,255,0.2)] ${className}`}
        title={unreadLabel}
        role="img"
        aria-label={unreadLabel}
      />
    )
  }
  return null
}
