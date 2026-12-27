import { Check, PencilLine, PenLine } from 'lucide-react'
import { KubaiLineIcon } from './kubai-line-icon'
import './activity-glyph.css'

const kubai = {
  thinking: 'message-circle',
  search: 'search',
  read: 'file-text',
  list: 'folder-open',
  run: 'terminal',
  delegate: 'git-fork',
  error: 'triangle-alert'
} as const

export type ActivityKind = keyof typeof kubai | 'working' | 'edit' | 'model' | 'waiting' | 'done'

/** A label is only needed when the glyph is the sole indication of state. */
export function ActivityGlyph({ action, size = 20, label, className = '' }: {
  action: ActivityKind
  size?: number
  label?: string
  className?: string
}) {
  const props = {
    className: `ds-activity-glyph ${className}`,
    'data-activity-icon': action,
    'aria-hidden': label ? undefined : true,
    'aria-label': label,
    role: label ? 'img' : undefined,
    strokeWidth: size < 20 ? 2.1 : 1.9
  }
  // Keep the most frequent marks free of motion hooks, masks and per-row effects.
  if (action === 'working' || action === 'model' || action === 'waiting') {
    return (
      <svg {...props} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
        strokeLinecap="round" strokeLinejoin="round">
        {action === 'working' ? (
          <path d="M2 12H6.5L9.25 4L14.75 20L17.5 12H22" strokeWidth={size < 20 ? 2.25 : 2} />
        ) : action === 'model' ? (
          <>
            <circle cx="12" cy="12" r="10" fill="currentColor" fillOpacity=".1" />
            <path d="M12 6.25V12L16.3 14.5" />
          </>
        ) : (
          <>
            <path fill="currentColor" fillOpacity=".12" d="M8 3h8q6 0 6 6v4.2q0 6-6 6h-4.6L7 22q-1 .6-1-.6v-2.35Q2 18.35 2 13.2V9q0-6 6-6Z" />
            <path d="M9.4 8.4C9.72 7.2 10.77 6.6 12 6.6c1.55 0 2.65.95 2.65 2.2 0 1.72-2.65 1.82-2.65 3" />
            <circle cx="12" cy="15.5" r="1.25" fill="currentColor" stroke="none" />
          </>
        )}
      </svg>
    )
  }
  if (action === 'edit') {
    // Drop the pencil band at 16px; the nib and baseline still read at 1x.
    const Pen = size < 20 ? PenLine : PencilLine
    return <Pen {...props} size={size} fill="currentColor" fillOpacity={0.16} />
  }
  if (action === 'done') return <Check {...props} size={size} strokeWidth={2.4} />
  return <KubaiLineIcon {...props} name={kubai[action]} size={size} trigger="none" />
}
