import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Check, ChevronDown, CircleAlert, CircleHelp, Loader2 } from 'lucide-react'
import type { WorkbenchLinkEntry } from '@shared/rooms-api'
import { turnDuration } from './RoomTurnParts'

/** One line for work that needs nothing from the user: what it is, how it went, where to open it. */
export function WorkbenchReceiptHeader({ link, project, now, open, onToggle, children }: {
  link: WorkbenchLinkEntry
  project: string
  now: number
  open: boolean
  onToggle: () => void
  children?: ReactNode
}) {
  const { t } = useTranslation('common')
  const done = link.status === 'completed'
  const review = link.review && link.review.turnId === link.turnId && (done || link.review.status === 'checking') ? link.review : undefined
  const caution = done && review && review.status !== 'passed'
  const files = link.result?.changedFiles.length ?? 0
  const startedAt = done ? undefined : link.activity?.startedAt
  const facts = [
    (review ? t(`roomsWorkbenchReview_${review.status}`) : t(`roomsWorkbenchStatus_${link.status}`)) + (startedAt
      ? ` ${turnDuration(Math.max(0, now - Date.parse(startedAt)), t)}` : ''),
    review?.total ? t('roomsWorkbenchReviewed', { matched: review.matched, total: review.total }) : '',
    done && files ? t('roomsWorkbenchFiles', { count: files }) : '',
    done ? '' : link.activity?.action ?? '',
    link.kind === 'watch' ? '' : link.request.relativePath ?? project
  ].filter(Boolean)
  return <header className="rooms-workbench-receipt">
    <span className="rooms-workbench-receipt-mark" data-caution={caution || undefined} aria-hidden="true">
      {caution ? review.status === 'unverified' ? <CircleHelp size={16} /> : <CircleAlert size={16} /> : done ? <Check size={13} strokeWidth={2.6} /> : <Loader2 size={16} className="animate-spin" />}
    </span>
    <span className="rooms-workbench-receipt-copy">
      <h4 title={link.request.title}>{link.request.title}</h4>
      <span className="rooms-workbench-receipt-facts" role="status">
        {facts.map((fact, index) => <span key={index}>{fact}</span>)}
      </span>
    </span>
    <span className="rooms-workbench-receipt-actions">
      {children}
      <button type="button" className="rooms-workbench-receipt-toggle" aria-expanded={open}
        aria-label={t(open ? 'roomsWorkbenchHideDetails' : 'roomsWorkbenchShowDetails')}
        title={t(open ? 'roomsWorkbenchHideDetails' : 'roomsWorkbenchShowDetails')} onClick={onToggle}>
        <ChevronDown size={15} aria-hidden="true" /></button>
    </span>
  </header>
}
