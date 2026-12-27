import { useCallback, useEffect, useId, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronDown, CircleAlert, Clock, Loader2 } from 'lucide-react'
import type { WorkbenchLinkEntry } from '@shared/rooms-api'
import { subscribeRoomEvents } from './useRoomEvents'
import { workbenchClient } from './workbench-client'
import { openWorkbenchLinkTarget, workbenchOpenTarget } from './workbench-navigation'
import { groupHandoffs, HANDOFF_STATUSES, handoffGroup } from './workbench-handoffs'
import './rooms-handoff-tray.css'

/**
 * Everything the user handed to this Agent that has not come back yet, on the
 * composer's top edge. It stays one line until the user opens it: a pending
 * decision changes the summary, never the height of the conversation.
 */
export function RoomHandoffTray({ roomId, onJumpMessage }: {
  roomId: string
  onJumpMessage: (messageId: string) => void
}): ReactElement | null {
  const { t } = useTranslation('common')
  const listId = useId()
  const [links, setLinks] = useState<WorkbenchLinkEntry[]>([])
  const [open, setOpen] = useState(false)
  const [error, setError] = useState('')
  const refresh = useCallback(async (signal?: AbortSignal) => {
    try {
      const page = await workbenchClient.list(roomId, HANDOFF_STATUSES, signal)
      if (!signal?.aborted) setLinks(page.links.filter((link) => link.kind !== 'watch'))
    } catch { /* keep the last known list; the next event retries */ }
  }, [roomId])
  useEffect(() => {
    setLinks([]); setOpen(false); setError('')
    const controller = new AbortController()
    void refresh(controller.signal)
    const off = subscribeRoomEvents((event) => {
      if (event.roomId === roomId && event.kind === 'workbench.link.updated') void refresh(controller.signal)
    })
    return () => { controller.abort(); off() }
  }, [refresh, roomId])

  const { items, counts, confirmOnly } = groupHandoffs(links)
  if (!items.length) return null
  const summary = [
    counts.needs ? t(confirmOnly ? 'roomsHandoffsConfirm' : 'roomsHandoffsNeeds', { count: counts.needs }) : '',
    counts.running ? t('roomsHandoffsRunning', { count: counts.running }) : '',
    counts.planned ? t('roomsHandoffsPlanned', { count: counts.planned }) : ''
  ]
  const view = (link: WorkbenchLinkEntry): void => {
    setError('')
    // A decision is made on its card; running work is followed where it runs.
    const decide = link.status === 'awaiting_confirmation' || link.status === 'plan_ready' || link.status === 'missed'
    if (!decide && workbenchOpenTarget(link)) {
      void openWorkbenchLinkTarget(link).catch((cause) => setError(cause instanceof Error ? cause.message : String(cause)))
    } else if (link.messageId) onJumpMessage(link.messageId)
  }
  return <section className="rooms-handoff-tray" aria-label={t('roomsHandoffsTitle')} data-open={open}>
    <div className="rooms-handoff-surface">
      <button type="button" className="rooms-handoff-summary" aria-expanded={open} aria-controls={listId}
        onClick={() => setOpen((value) => !value)}>
        <strong>{t('roomsHandoffsTitle')}</strong>
        <span className="rooms-handoff-counts" role="status">
          {summary.map((text, index) => text ? <span key={index} data-tone={index === 0 ? 'needs' : undefined}>
            {index === 0 ? <CircleAlert size={13} aria-hidden="true" />
              : index === 1 ? <Loader2 size={13} className="animate-spin" aria-hidden="true" /> : null}{text}</span> : null)}
        </span>
        <ChevronDown size={14} aria-hidden="true" />
      </button>
      <ul id={listId} hidden={!open}>
        {items.map((link) => {
          const group = handoffGroup(link)
          const due = link.waitUntil ?? link.scheduledFor
          return <li key={link.id} data-group={group}>
            <span className="rooms-handoff-icon" aria-hidden="true">{group === 'needs' ? <CircleAlert size={14} />
              : link.status === 'running' || link.status === 'queued' ? <Loader2 size={14} className="animate-spin" /> : <Clock size={14} />}</span>
            <span className="rooms-handoff-title" title={link.request.title}>{link.request.title}</span>
            <span className="rooms-handoff-status">
              {t(link.waitReason === 'disconnect' && link.status === 'waiting' ? 'roomsWorkbenchReconnectPending' : `roomsWorkbenchStatus_${link.status}`)}
              {due && ['waiting', 'scheduled', 'active'].includes(link.status)
                ? ` · ${new Date(due).toLocaleString([], { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}` : ''}
            </span>
            <button type="button" aria-label={`${t('roomsHandoffsView')}: ${link.request.title}`} onClick={() => view(link)}>{t('roomsHandoffsView')}</button>
          </li>
        })}
      </ul>
      {error ? <p role="alert">{error}</p> : null}
    </div>
  </section>
}
