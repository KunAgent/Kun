import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactElement } from 'react'
import { ChevronDown, ChevronRight, Columns3, Plus, Search } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { normalizeWorkspaceRoot } from '../../lib/workspace-path'
import { conversationBoardRows, conversationSections, type ConversationSection } from '../../project-board/conversation-board-model'
import { sameConversation, useConversationBoard, type ConversationBoardScope } from '../../project-board/conversation-board-store'
import { projectBoardApi } from '../../project-board/project-board-api'
import type { ProjectBoardCard } from '../../project-board/project-board-types'
import { useChatStore } from '../../store/chat-store'
import { useTopicBriefStore } from '../../topic-brief/topic-brief-store'
import { ConversationBoardRowView } from './ConversationBoardRowView'
import { ProjectBoardCardDialog, type ProjectBoardCardDraft } from './ProjectBoardCardDialog'

const emptyCards: ProjectBoardCard[] = []
const sectionLabels: Record<ConversationSection, string> = {
  attention: 'conversationBoardAttention', running: 'conversationBoardRunning',
  pending: 'conversationBoardPending', completed: 'projectBoardCompleted'
}
const field = 'h-8 w-full min-w-0 rounded-lg border border-ds-border bg-ds-card px-2.5 text-xs text-ds-ink placeholder:text-ds-faint focus:border-accent focus:outline-none'
const textButton = 'shrink-0 rounded px-1.5 py-1 text-xs font-medium text-accent hover:bg-ds-hover disabled:opacity-50'

export function ConversationBoardPanel({ active = true, className }: { active?: boolean; className?: string }): ReactElement {
  const threadId = useChatStore(s => s.activeThreadId)
  const thread = useChatStore(s => s.threads.find(item => item.id === s.activeThreadId))
  const workspaceRoot = useChatStore(s => s.workspaceRoot)
  const workspace = normalizeWorkspaceRoot(thread?.workspace || workspaceRoot)
  const scope = useMemo(() => threadId && workspace ? { threadId, workspace } : null, [threadId, workspace])
  if (!active) return <div className={className} data-conversation-board-inactive />
  // Remount the form, search and disclosure state before the first paint of the next conversation.
  return <CurrentBoard key={JSON.stringify([threadId, workspace])} scope={scope} threadId={threadId}
    title={thread?.title} todoRevision={thread?.todos?.updatedAt} className={className} />
}

function CurrentBoard({ scope, threadId, title, todoRevision, className }: {
  scope: ConversationBoardScope | null; threadId: string | null; title?: string; todoRevision?: string; className?: string
}): ReactElement {
  const { t } = useTranslation('common')
  const ready = useChatStore(s => s.runtimeConnection === 'ready')
  const busy = useChatStore(s => s.busy)
  const board = useConversationBoard()
  const { load, change } = board
  const scoped = !!scope && sameConversation(board.scope, scope)
  const snapshot = scoped ? board.snapshot : null
  const error = scoped ? board.error : null
  const saving = scoped && board.saving
  const canWrite = !!snapshot && !snapshot.warning && !snapshot.truncated && !saving && ready
  const cards = snapshot?.cards ?? emptyCards
  const target = useTopicBriefStore(s => s.boardTarget)
  const [finding, setFinding] = useState(false)
  const [query, setQuery] = useState('')
  const [adding, setAdding] = useState(false)
  const [newTitle, setNewTitle] = useState('')
  const [editing, setEditing] = useState<ProjectBoardCard | null>(null)
  const [expanded, setExpanded] = useState<Record<string, boolean>>({ attention: true, running: true })
  const [highlight, setHighlight] = useState<{ id: string } | null>(null)
  const [targetMissing, setTargetMissing] = useState(false)
  const panel = useRef<HTMLDivElement>(null)
  const searchInput = useRef<HTMLInputElement>(null)
  const addInput = useRef<HTMLInputElement>(null)
  const allRows = useMemo(() => conversationBoardRows(cards, threadId ?? '', ''), [cards, threadId])
  const searching = Boolean(query.trim())
  const rows = useMemo(() => searching ? conversationBoardRows(cards, threadId ?? '', query) : allRows,
    [allRows, cards, query, searching, threadId])

  useEffect(() => {
    if (scope && ready) void load(scope, true)
  }, [scope, ready, busy, todoRevision, load])
  useEffect(() => {
    if (!scope || !ready) return
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible' && useChatStore.getState().activeThreadId === scope.threadId) void load(scope, true)
    }, 6_000)
    return () => window.clearInterval(timer)
  }, [scope, ready, load])
  useEffect(() => { if (finding) searchInput.current?.focus() }, [finding])
  useEffect(() => { if (adding) addInput.current?.focus() }, [adding])
  useEffect(() => {
    if (!target || target.threadId !== threadId || !snapshot) return
    for (const section of conversationSections) {
      for (const row of allRows[section]) {
        const match = row.cards.find(card => target.cardId ? card.id === target.cardId : card.source.seq === target.seq)
        if (!match) continue
        setQuery(''); setTargetMissing(false)
        setExpanded(previous => ({ ...previous, [section]: true, [row.id]: true }))
        setHighlight({ id: match.id })
        useTopicBriefStore.getState().setBoardTarget(null)
        return
      }
    }
    if (!useConversationBoard.getState().loading && !snapshot.truncated && !snapshot.warning && !error) {
      setHighlight(null); setTargetMissing(true)
      useTopicBriefStore.getState().setBoardTarget(null)
    }
  }, [allRows, target, threadId, snapshot, error, board.loading])
  useEffect(() => {
    if (!highlight) return
    const node = Array.from(panel.current?.querySelectorAll<HTMLElement>('[data-split-board-card-id]') ?? [])
      .find(el => el.dataset.splitBoardCardId === highlight.id)
    node?.focus({ preventScroll: true }); node?.scrollIntoView?.({ block: 'nearest' })
  }, [highlight])

  function toggle(key: string): void { setExpanded(previous => ({ ...previous, [key]: !previous[key] })) }
  const stillCurrent = () => scope && canWrite && useChatStore.getState().activeThreadId === scope.threadId
  async function addTask(event: FormEvent): Promise<void> {
    event.preventDefault()
    if (!scope || !stillCurrent() || !newTitle.trim()) return
    const saved = await change(scope, input => projectBoardApi.createCard({ ...input, title: newTitle.trim(), status: 'pending' }))
    if (saved) {
      setAdding(false); setNewTitle(''); setQuery(''); setTargetMissing(false)
      setExpanded(prev => ({ ...prev, pending: true }))
    }
  }
  async function saveEdit(draft: ProjectBoardCardDraft): Promise<void> {
    if (!scope || !stillCurrent() || !editing || editing.source.threadId !== scope.threadId) return
    const saved = await change(scope, input => editing.kind === 'thread_todo'
      ? projectBoardApi.patchTodoOverlay(editing, { ...input, description: draft.description, category: draft.category, priority: draft.priority })
      : projectBoardApi.patchCard(editing.id, { ...input, ...draft, category: draft.category ?? 'other' }))
    if (saved) { setEditing(null); setExpanded(prev => ({ ...prev, [draft.status === 'in_progress' ? 'running' : draft.status]: true })) }
  }
  function archive(card: ProjectBoardCard): void {
    if (!scope || !stillCurrent() || card.source.threadId !== scope.threadId) return
    void change(scope, input => card.kind === 'manual' ? projectBoardApi.patchCard(card.id, { ...input, archived: true })
      : card.kind === 'thread_todo' ? projectBoardApi.patchTodoOverlay(card, { ...input, archived: true })
      : projectBoardApi.patchDispatchOverlay(card, { ...input, archived: true }))
  }

  const empty = !conversationSections.some(section => rows[section].length)
  return <div ref={panel} data-conversation-board-panel className={`ds-no-drag flex h-full min-h-0 min-w-0 flex-col bg-ds-main/30 ${className ?? ''}`}>
    <header className="shrink-0 space-y-2.5 border-b border-ds-border-muted px-3.5 py-3">
      <div className="flex items-center justify-between gap-2">
        <h2 className="flex min-w-0 items-center gap-2 text-sm font-semibold text-ds-ink"><Columns3 size={16} aria-hidden />{t('rightPanelBoard')}</h2>
        <button type="button" disabled={!canWrite} aria-expanded={adding} onClick={() => { setAdding(!adding); setNewTitle('') }}
          className="inline-flex h-7 shrink-0 items-center gap-1 rounded-lg border border-ds-border bg-ds-card px-2.5 text-xs font-medium text-ds-ink hover:bg-ds-hover disabled:opacity-45">
          <Plus size={13} aria-hidden />{t('projectBoardNewTask')}</button>
      </div>
      <div className="flex min-w-0 items-center gap-2 text-xs">
        <span className="shrink-0 text-ds-muted">{t('conversationBoardCurrent')}</span>
        <strong className="min-w-0 flex-1 truncate font-medium text-ds-ink" title={title}>{title || t(threadId ? 'conversationBoardUntitled' : 'conversationBoardNoSelection')}</strong>
        <button type="button" disabled={!scope} aria-expanded={finding} className={textButton} onClick={() => { setFinding(!finding); setQuery('') }}>
          <Search size={13} aria-hidden className="mr-1 inline" />{t('projectBoardSearch')}</button>
      </div>
      {finding && <input ref={searchInput} className={field} type="search" aria-label={t('conversationBoardSearch')} placeholder={t('conversationBoardSearch')}
        value={query} onChange={e => { setQuery(e.target.value); setHighlight(null); setTargetMissing(false) }} onKeyDown={e => { if (e.key === 'Escape') { setFinding(false); setQuery('') } }} />}
      {adding && <form className="flex items-center gap-1" onSubmit={addTask}>
        <input ref={addInput} className={field} required maxLength={300} disabled={!canWrite} aria-label={t('projectBoardTaskTitle')} placeholder={t('conversationBoardAddPlaceholder')}
          value={newTitle} onChange={e => setNewTitle(e.target.value)} />
        <button type="submit" className={textButton} disabled={!canWrite || !newTitle.trim()}>{t('conversationBoardAdd')}</button>
        <button type="button" className={textButton} onClick={() => { setAdding(false); setNewTitle('') }}>{t('projectBoardCancel')}</button>
      </form>}
    </header>
    <div className="min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain p-3 text-xs text-ds-muted">
      {scope && !ready && <p role="status">{t('projectBoardOffline')}</p>}
      {snapshot?.warning && <p role="alert" className="rounded-lg bg-amber-500/10 p-2">{snapshot.warning}</p>}
      {error && !editing && <div role="alert" className="break-words rounded-lg bg-red-500/10 p-2 text-red-700 dark:text-red-300">{error}
        {scope && ready && <button type="button" className={textButton} onClick={() => void load(scope, true)}>{t('projectBoardRetry')}</button>}</div>}
      {targetMissing && <p role="status">{t('conversationBoardTargetMissing')}</p>}
      {!scope ? <p className="px-2 py-5 text-center">{t(threadId ? 'conversationBoardNoWorkspace' : 'conversationBoardPick')}</p>
        : !snapshot ? ready && !error && <p role="status" className="p-3">{t('conversationBoardLoading')}</p>
        : empty ? !snapshot.warning && !snapshot.truncated && <div className="space-y-1 px-2 py-6 text-center" role="status">
          <p className="font-medium text-ds-ink">{t(searching ? 'conversationBoardNoMatch' : 'conversationBoardEmpty')}</p>
          {searching ? <button type="button" className={textButton} onClick={() => { setQuery(''); searchInput.current?.focus() }}>{t('conversationBoardClearSearch')}</button>
            : <p>{t('conversationBoardEmptyHint')}</p>}
        </div> : <>
          {!rows.attention.length && !searching && <p className="px-1 py-0.5">{t('conversationBoardNoAttention')}</p>}
          {conversationSections.map(section => {
            const items = rows[section]
            if (!items.length) return null
            const open = !!expanded[section] || searching
            const Caret = open ? ChevronDown : ChevronRight
            return <section key={section} data-split-board-column={section} className="space-y-1.5">
              <h3><button type="button" aria-expanded={open} disabled={searching} onClick={() => toggle(section)}
                className="flex w-full items-center gap-1.5 rounded-md px-1 py-1.5 text-left font-semibold text-ds-ink enabled:hover:bg-ds-hover">
                <Caret size={14} aria-hidden className="text-ds-faint" />{t(sectionLabels[section])}
                <span className={`ml-auto rounded-full px-2 font-normal tabular-nums ${section === 'attention' ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300' : 'text-ds-muted'}`}>{items.length}</span>
              </button></h3>
              {open && items.map(row => <ConversationBoardRowView key={row.id} row={row} section={section}
                open={!!expanded[row.id] || searching} searching={searching} toggle={() => toggle(row.id)} highlightedId={highlight?.id}
                canWrite={canWrite} onArchive={archive} onEdit={setEditing} />)}
            </section>
          })}
        </>}
    </div>
    {editing && <ProjectBoardCardDialog card={editing} initialStatus={editing.status} busy={!canWrite}
      saveError={error} onClose={() => setEditing(null)} onSubmit={saveEdit} />}
  </div>
}
