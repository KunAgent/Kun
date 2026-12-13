import { useEffect, useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { InfoSection } from './ConversationInfoParts'
import { AgentMemoryImpact } from './AgentMemoryImpact'
import { RoomHttpError, roomPath, roomRequestId, roomsRequest } from './rooms-client'

interface MemoryEntry {
  id: string
  content: string
  fingerprint: string
  sources: Array<{ locator: string; excerpt?: string } | null>
}
interface Page { entries: MemoryEntry[]; nextCursor?: string }

type Action = { entry: MemoryEntry; kind: 'edit' | 'delete'; draft: string }

export function AgentLongTermMemory({ roomId, agentId }: { roomId: string; agentId: string }) {
  const { t } = useTranslation('common')
  const [open, setOpen] = useState(false)
  const id = useId()
  return <InfoSection title={t('conversationMemoryTitle')} action={<button type="button" className="conversation-info-link"
    aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
    {t(open ? 'conversationMemoryClose' : 'conversationMemoryManage')}
  </button>}>
    <div id={id} hidden={!open}>
      {open && <MemoryList roomId={roomId} agentId={agentId} />}
    </div>
  </InfoSection>
}

function MemoryList({ roomId, agentId }: { roomId: string; agentId: string }) {
  const path = `${roomPath(roomId)}/agents/${encodeURIComponent(agentId)}/memories`
  const { t } = useTranslation('common')
  const [page, setPage] = useState<Page>({ entries: [] })
  const [request, setRequest] = useState<{ cursor?: string }>({})
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(false)
  const [action, setAction] = useState<Action | null>(null)
  const [pending, setPending] = useState(false)
  const [feedback, setFeedback] = useState<{ key: string; error?: boolean } | null>(null)
  const [conflict, setConflict] = useState(false)
  const editor = useRef<HTMLTextAreaElement>(null)
  const cancelButton = useRef<HTMLButtonElement>(null)
  const actionTrigger = useRef<HTMLElement | null>(null)
  const list = useRef<HTMLDivElement>(null)
  const actionKind = action?.kind
  const actionId = action?.entry.id

  useEffect(() => {
    const controller = new AbortController()
    const cursor = request.cursor
    const query = new URLSearchParams({ limit: '20', ...(cursor ? { cursor } : {}) })
    void roomsRequest<Page>(`${path}?${query}`, 'GET', undefined, controller.signal).then((next) => {
      if (controller.signal.aborted) return
      setPage((before) => ({ ...next, entries: cursor ? [...new Map(
        [...before.entries, ...next.entries].map((entry) => [entry.id, entry])
      ).values()] : next.entries }))
      setLoading(false)
    }).catch(() => {
      if (controller.signal.aborted) return
      setLoadError(true)
      setLoading(false)
    })
    return () => controller.abort()
  }, [path, request])

  useEffect(() => {
    if (actionKind === 'edit') editor.current?.focus()
    if (actionKind === 'delete') cancelButton.current?.focus()
  }, [actionKind, actionId])

  function load(cursor?: string) {
    setLoading(true)
    setLoadError(false)
    setRequest({ cursor })
  }
  function cancel() {
    setAction(null)
    setFeedback(null)
    actionTrigger.current?.focus()
  }
  function finish(key: string) {
    setAction(null)
    setPage({ entries: [] })
    setFeedback({ key })
    list.current?.focus()
    load()
  }
  async function save(current: Action) {
    const content = current.draft.trim()
    if (pending || current.kind !== 'edit' || !content || content.length > 4000) return
    setPending(true)
    setFeedback(null)
    try {
      await roomsRequest(`${path}/${encodeURIComponent(current.entry.id)}`, 'PATCH', {
        clientRequestId: roomRequestId(), expectedFingerprint: current.entry.fingerprint, content
      })
      finish('conversationMemorySaved')
    } catch (error) {
      const status = error instanceof RoomHttpError ? error.status : 0
      setConflict(status === 409 || status === 404)
      setFeedback({ key: status === 409 || status === 404 ? 'conversationMemoryConflict' : 'conversationMemoryWriteError', error: true })
    } finally {
      setPending(false)
    }
  }

  return <div ref={list} tabIndex={-1} className="conversation-memory-list" aria-label={t('conversationMemoryTitle')}>
    {feedback && <p role={feedback.error ? 'alert' : 'status'}>{t(feedback.key)}</p>}
    {page.entries.map((entry) => <details key={entry.id} className="conversation-memory-entry"
      onToggle={(event) => { if (!event.currentTarget.open && actionId === entry.id && !pending) cancel() }}>
      <summary><span>{entry.content}</span></summary>
      <div className="conversation-memory-detail">
        <p className="conversation-memory-text">{entry.content}</p>
        <h4>{t('conversationMemorySource')}</h4>
        {entry.sources.length === 0 ? <p>{t('conversationMemoryNoSource')}</p> : <ul>
          {entry.sources.map((source, index) => <li key={index}>{source ? <>
            <small>{source.locator}</small>{source.excerpt && <p className="conversation-memory-text">{source.excerpt}</p>}
          </> : t('conversationMemoryNoSource')}</li>)}
        </ul>}
        <div className="conversation-memory-actions">
          {(['edit', 'delete'] as const).map((kind) => <button key={kind} type="button" className="conversation-info-link"
            disabled={Boolean(action) || loading} onClick={(event) => {
              actionTrigger.current = event.currentTarget.closest('details')?.querySelector('summary') ?? null
              setFeedback(null)
              setConflict(false)
              setAction({ entry, kind, draft: entry.content })
            }}>{t(kind === 'edit' ? 'conversationMemoryEdit' : 'conversationMemoryDelete')}</button>)}
        </div>
        {action?.entry.id === entry.id && <form className="conversation-memory-form"
          onSubmit={(event) => { event.preventDefault(); void save(action) }}
          onKeyDown={(event) => { if (event.key === 'Escape' && !pending) { event.stopPropagation(); cancel() } }}>
          {action.kind === 'delete' ? <AgentMemoryImpact agentId={agentId} conversationId={roomId} memoryId={entry.id}
            action="forget" onCancel={cancel} cancelRef={cancelButton} onBusy={setPending}
            onUpdated={(cleanup) => finish(cleanup ? 'memoryImpactCleanupPending' : 'conversationMemoryDeleted')} /> : <>
          <label>{t('conversationMemoryContent')}
            <textarea ref={editor} rows={4} required maxLength={4000} value={action.draft} readOnly={pending}
              onChange={(event) => setAction({ ...action, draft: event.target.value })} />
          </label>
          <div className="conversation-memory-actions">
            <button ref={cancelButton} type="button" className="conversation-info-link" disabled={pending} onClick={cancel}>{t('conversationMemoryCancel')}</button>
            {conflict ? <button type="button" className="conversation-info-link" onClick={() => {
              cancel(); setPage({ entries: [] }); list.current?.focus(); load()
            }}>{t('conversationMemoryRefresh')}</button> : <button type="submit" className="conversation-info-link"
              disabled={pending || !action.draft.trim() || action.draft.trim() === entry.content}>
              {t(pending ? 'conversationMemoryWorking' : 'conversationMemorySave')}
            </button>}
          </div>
          </>}
        </form>}
      </div>
    </details>)}
    {loading && <p role="status">{t('conversationMemoryLoading')}</p>}
    {loadError && <div><p role="alert">{t('conversationMemoryLoadError')}</p>
      <button type="button" className="conversation-info-link" onClick={() => load(request.cursor)}>{t('conversationMemoryRetry')}</button>
    </div>}
    {!loading && !loadError && !page.entries.length && <p>{t('conversationMemoryEmpty')}</p>}
    {!loading && !loadError && page.nextCursor && <button type="button" className="conversation-info-link"
      disabled={Boolean(action)} onClick={() => load(page.nextCursor)}>{t('conversationMemoryMore')}</button>}
  </div>
}
