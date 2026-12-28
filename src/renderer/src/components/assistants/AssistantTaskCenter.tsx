import { confirmDialog } from '../../lib/confirm-dialog'
import { useDialogFocus } from '../use-dialog-focus'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { AssistantTaskDetails, AssistantTaskPage, AssistantTaskQuery, AssistantTaskStatus, AssistantView } from '@shared/assistant-mailbox'
import { useAssistantMailboxStore } from './assistant-mailbox-store'
import { assistantStatusKey, taskHeadline } from './assistant-format'

const statuses: AssistantTaskStatus[] = ['queued', 'sent', 'received', 'working', 'blocked', 'done', 'failed', 'cancel_requested', 'cancelled']
const field = 'min-w-0 max-w-full rounded-lg border border-ds-border-muted bg-ds-card px-2 py-1.5 text-[12px] text-ds-ink'
const button = 'rounded-lg border border-ds-border-muted bg-ds-card px-2.5 py-1.5 text-[12px] text-ds-ink hover:bg-ds-hover disabled:opacity-50'
export function AssistantTaskCenter({ assistants, initialAssistantId, onClose }: { assistants: AssistantView[]; initialAssistantId: string; onClose(): void }) {
  const { t } = useTranslation('common')
  const [assistantId, setAssistant] = useState(initialAssistantId), [status, setStatus] = useState(''), [query, setQuery] = useState('')
  const [from, setFrom] = useState(''), [to, setTo] = useState(''), [archived, setArchived] = useState(false)
  const [page, setPage] = useState<AssistantTaskPage>({ tasks: [], hasMore: false }), [selected, setSelected] = useState<AssistantTaskDetails | null>(null)
  const focus = useDialogFocus<HTMLElement>(onClose)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [listError, setListError] = useState('')
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [revision, setRevision] = useState(0)
  const requests = useRef({ list: 0 }).current
  const [detailAttempt, setDetailAttempt] = useState(0)
  const [detailError, setDetailError] = useState('')
  const detailPanel = useRef<HTMLDivElement>(null)
  const api = window.kunGui?.assistantMailbox
  const lastSyncAt = useAssistantMailboxStore(state => state.status?.lastSyncAt)
  const busy = loading || saving
  const load = useCallback(async (cursor?: string) => {
    const request = ++requests.list
    setLoading(true)
    setListError('')
    try {
      if (!api?.listTasks) throw new Error('TASK_CENTER_UNAVAILABLE')
      const filters: AssistantTaskQuery = {
        ...(assistantId ? { assistantId } : {}),
        ...(status ? { status: status as AssistantTaskStatus } : {}),
        ...(query.trim() ? { query: query.trim() } : {}),
        ...(from ? { from: new Date(`${from}T00:00:00`).toISOString() } : {}),
        ...(to ? { to: new Date(`${to}T23:59:59.999`).toISOString() } : {}),
        archived, limit: 30
      }
      const result = await api.listTasks({ ...filters, ...(cursor ? { cursor } : {}) })
      if (request === requests.list) setPage(previous => cursor ? { ...result, tasks: [...previous.tasks, ...result.tasks] } : result)
    } catch (cause) {
      if (request === requests.list) setListError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      if (request === requests.list) setLoading(false)
    }
  }, [api, assistantId, status, query, from, to, archived, requests])

  useEffect(() => {
    setSelectedId(null)
    setSelected(null)
    setError('')
    setPage({ tasks: [], hasMore: false })
  }, [load])
  useEffect(() => {
    void load()
    return () => { requests.list++ }
  }, [load, revision, lastSyncAt, requests])

  // Detail reads belong to the selected task, independently of paging the list.
  useEffect(() => {
    if (!selectedId) return
    setDetailError('')
    let cancelled = false
    async function read(id: string) {
      try {
        if (!api?.taskDetails) throw new Error('TASK_CENTER_UNAVAILABLE')
        const result = await api.taskDetails(id)
        if (!cancelled) setSelected(result)
      } catch (cause) {
        if (!cancelled) setDetailError(cause instanceof Error ? cause.message : String(cause))
      }
    }
    void read(selectedId)
    return () => { cancelled = true }
  }, [api, selectedId, lastSyncAt, detailAttempt])
  useLayoutEffect(() => {
    if (selectedId) detailPanel.current?.focus()
  }, [selectedId])
  const perform = async (action: () => Promise<unknown>) => {
    setSaving(true); setError('')
    try { await action(); setSelectedId(null); setSelected(null); setRevision(value => value + 1) }
    catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)) }
    finally { setSaving(false) }
  }
  return <div className="fixed inset-0 z-[90] flex items-center justify-center bg-black/35 p-4" role="presentation" onMouseDown={event => { if (event.target === event.currentTarget) onClose() }}>
    <section {...focus} role="dialog" aria-modal="true" aria-label={t('assistantTaskCenter')} className="flex max-h-[min(100%,85vh)] w-full max-w-[850px] flex-col overflow-hidden rounded-2xl border border-ds-border bg-ds-main shadow-2xl">
      <header className="flex items-center justify-between border-b border-ds-border px-5 py-3"><h2 className="font-semibold text-ds-ink">{t('assistantTaskCenter')}</h2><button type="button" className="rooms-icon-button" aria-label={t('assistantMailboxClose')} onClick={onClose}><X size={16} /></button></header>
      <div className="flex max-h-[35%] shrink-0 flex-wrap gap-2 overflow-auto border-b border-ds-border p-3">
        <select aria-label={t('assistantTaskFilterAssistant')} className={field} value={assistantId} onChange={e => setAssistant(e.target.value)}><option value="">{t('assistantTaskAllAssistants')}</option>{assistants.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}</select>
        <select aria-label={t('assistantTaskFilterStatus')} className={field} value={status} onChange={e => setStatus(e.target.value)}><option value="">{t('assistantTaskAllStatuses')}</option>{statuses.map(s => <option key={s} value={s}>{t(assistantStatusKey(s))}</option>)}</select>
        <input aria-label={t('assistantTaskSearch')} placeholder={t('assistantTaskSearch')} className={field} value={query} onChange={e => setQuery(e.target.value)} />
        <input aria-label={t('assistantTaskFrom')} className={field} type="date" value={from} onChange={e => setFrom(e.target.value)} />
        <input aria-label={t('assistantTaskTo')} className={field} type="date" value={to} onChange={e => setTo(e.target.value)} />
        <label className="flex items-center gap-1.5 text-[12px] text-ds-muted"><input type="checkbox" checked={archived} onChange={e => setArchived(e.target.checked)} />{t('assistantTaskArchived')}</label>
      </div>
      {listError ? <div role="alert" className="flex flex-wrap items-center gap-2 px-4 py-2 text-[13px] text-ds-danger">
        <span className="min-w-0 break-words">{listError}</span>
        <button type="button" className={button} onClick={() => void load()}>{t('workbenchRetryLoad')}</button>
      </div> : null}
      {error ? <p role="alert" className="px-4 py-2 text-[12px] text-ds-danger">{error.includes('CONTINUATION_FEATURE_DISABLED') ? t('assistantTaskContinuationFeatureDisabled') : error.includes('CONTINUATION_SOURCE_UNAVAILABLE') ? t('assistantTaskContinuationSourceUnavailable') : error}</p> : null}
      <div className="grid min-h-0 flex-1 grid-cols-1 overflow-auto md:grid-cols-2">
        <div className="min-w-0 space-y-1 border-ds-border p-3 md:border-r">
          {!page.tasks.length && loading ? <p role="status" className="p-3 text-[13px] text-ds-muted">{t('loading')}</p> : null}
          {!page.tasks.length && !busy && !listError ? <p className="p-3 text-[12px] text-ds-muted">{t('assistantTaskEmpty')}</p> : null}
          {page.tasks.map(task => <button type="button" key={task.id} aria-pressed={selectedId === task.id}
            onClick={() => {
              setError('')
              if (selectedId === task.id) setDetailAttempt(value => value + 1)
              else { setSelected(null); setSelectedId(task.id) }
            }}
            className="block w-full rounded-xl p-3 text-left hover:bg-ds-hover aria-pressed:bg-ds-hover">
            <span className="block truncate text-[13px] font-medium text-ds-ink">{taskHeadline(task.title, task.body)}</span>
            <span className="text-[11px] text-ds-muted">#{task.id.slice(0, 8)}…{task.id.slice(-4)} · {task.assistantName} · {t(assistantStatusKey(task.status))} · {new Date(task.updatedAt).toLocaleString()}</span>
          </button>)}
          {page.hasMore ? <button type="button" className={button} disabled={busy} onClick={() => void load(page.nextCursor)}>{t('assistantTaskLoadMore')}</button> : null}
        </div>
        <div ref={detailPanel} tabIndex={-1} className="min-w-0 space-y-3 p-4 text-[12px] text-ds-ink focus-visible:outline-accent">
          {selectedId && detailError ? <div role="alert" className="space-y-2 break-words text-ds-danger">
            <p>{detailError}</p>
            <button type="button" className={button} onClick={() => setDetailAttempt(value => value + 1)}>
              {t('workbenchRetryLoad')}
            </button>
          </div> : null}
          {selected ? <>
            <h3 className="text-[14px] font-semibold">{taskHeadline(selected.task.title, selected.task.body)}</h3>
            <p className="break-all text-ds-muted">ID: {selected.task.id}</p>
            <p className="whitespace-pre-wrap break-words">{selected.task.body}</p>
            <p className="text-ds-muted">{t(assistantStatusKey(selected.task.status))} · {t('assistantTaskCreated', { time: new Date(selected.task.createdAt).toLocaleString() })}</p>
            <p className="text-ds-muted">{selected.task.delivery?.consumedAt ? t('assistantDeliveryConsumed') : selected.task.delivery?.receivedAt ? t('assistantDeliveryDownloaded') : selected.task.delivery?.storedAt ? t('assistantNoteDelivery_stored') : t('assistantNoteDelivery_queued')}</p>
            {selected.task.cancellationError ? <p className="text-ds-danger">{t('assistantCancellationNeedsAttention')}</p> : null}
            {selected.task.updates.map((update, i) => <p key={`${update.at}-${i}`} className="whitespace-pre-wrap break-words rounded-lg bg-ds-subtle p-2">{t(assistantStatusKey(update.status))} · {update.body}</p>)}
            {selected.notes.map(note => <p key={note.id} className="whitespace-pre-wrap break-words rounded-lg bg-ds-subtle p-2">{note.from === 'you' ? t('roomsSidebarYou') : selected.task.assistantName} · {note.body}</p>)}
            {selected.task.source ? <label className="flex items-start gap-2 rounded-lg border border-ds-border-muted p-2 text-ds-muted">
              <input type="checkbox" disabled={busy || !api?.setContinuation || ['completed', 'failed', 'revoked'].includes(selected.task.continuation?.state ?? '')} checked={selected.task.continuation?.enabled === true}
                onChange={event => void perform(() => api!.setContinuation!(selected.task.id, event.target.checked))} />
              <span>{t('assistantTaskAutoContinue')}<br />{t('assistantTaskAutoContinueHelp')}</span>
            </label> : null}
            {selected.task.continuation?.state === 'queued' ? <p className="text-ds-muted">{t('assistantTaskContinuationQueued')}</p> : null}
            {selected.task.continuation?.state === 'completed' ? <p className="text-ds-muted">{t('assistantTaskContinuationCompleted')}</p> : null}
            {selected.task.continuation?.state === 'failed' ? <p className="text-ds-muted">{t('assistantTaskContinuationFailed')}</p> : null}
            {selected.task.continuation?.state === 'revoked' ? <p className="text-ds-muted">{t('assistantTaskContinuationRevoked')}</p> : null}
            <div className="flex flex-wrap gap-2">
              <button type="button" className={button} disabled={busy || !api?.archiveTask} onClick={() => void perform(() => api!.archiveTask!(selected.task.id, !selected.task.archived))}>{t(selected.task.archived ? 'assistantTaskUnarchive' : 'assistantTaskArchive')}</button>
              {selected.retryable.map(item => <button key={item.messageId} type="button" className={button} disabled={busy || !api?.retryDelivery} onClick={() => void perform(() => api!.retryDelivery!(item.messageId))}>{t('assistantTaskRetryDelivery', { kind: t(`assistantTaskRetryKind_${item.kind}`) })}</button>)}
              {['done', 'failed', 'cancelled'].includes(selected.task.status) ? <button type="button" className={button} disabled={busy || !api?.rerunTask} onClick={async () => { if (await confirmDialog(t('assistantTaskRerunConfirm'), selected.task.title, t('assistantTaskRerun'))) void perform(() => api!.rerunTask!(selected.task.id)) }}>{t('assistantTaskRerun')}</button> : null}
            </div>
          </> : selectedId && detailError ? null : <p role="status" className="text-ds-muted">{t(selectedId ? 'loading' : 'assistantTaskSelect')}</p>}
        </div>
      </div>
    </section>
  </div>
}
