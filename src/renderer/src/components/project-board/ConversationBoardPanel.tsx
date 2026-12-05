import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type DragEvent,
  type ReactElement
} from 'react'
import {
  AlertCircle,
  Archive,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Columns3,
  MessageSquare,
  Plus,
  RefreshCw,
  Search
} from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { useShallow } from 'zustand/react/shallow'
import { normalizeWorkspaceRoot } from '../../lib/workspace-path'
import {
  cardKanbanPhase,
  groupProjectBoardCardsByKanbanPhase,
  selectVisibleProjectBoardCards
} from '../../project-board/project-board-selectors'
import { useProjectBoardStore } from '../../project-board/project-board-store'
import {
  DEFAULT_PROJECT_BOARD_FILTERS,
  PROJECT_BOARD_DRAG_MIME,
  type ProjectBoardCard,
  type ProjectBoardKanbanPhase,
  type ProjectBoardStatus
} from '../../project-board/project-board-types'
import { useChatStore } from '../../store/chat-store'
import { useTopicBriefStore } from '../../topic-brief/topic-brief-store'
import { ListExitRow } from '../sidebar/ListExitRow'
import { useListExitMotion } from '../sidebar/use-list-exit-motion'
import { openWorkerSession } from '../workers/worker-view-store'
import { ProjectBoardCardDialog, type ProjectBoardCardDraft } from './ProjectBoardCardDialog'

const PHASES: ProjectBoardKanbanPhase[] = [
  'pending',
  'in_progress',
  'needs_confirmation',
  'completed'
]

export function ConversationBoardPanel({
  active = true,
  className
}: {
  active?: boolean
  className?: string
}): ReactElement {
  const { t } = useTranslation('common')
  const runtimeReady = useChatStore((s) => s.runtimeConnection === 'ready')
  const activeThreadId = useChatStore((s) => s.activeThreadId)
  const busy = useChatStore((s) => s.busy)
  const threads = useChatStore((s) => s.threads)
  const workspaceRoot = useChatStore((s) => s.workspaceRoot)
  const selectThread = useChatStore((s) => s.selectThread)

  const activeThreadWorkspace = useMemo(
    () => threads.find((item) => item.id === activeThreadId)?.workspace || workspaceRoot,
    [threads, activeThreadId, workspaceRoot]
  )
  const effectiveWorkspace = useMemo(
    () => normalizeWorkspaceRoot(activeThreadWorkspace) || normalizeWorkspaceRoot(workspaceRoot),
    [activeThreadWorkspace, workspaceRoot]
  )

  const boardFilterThreadId = useTopicBriefStore((s) => s.boardFilterThreadId)
  const setBoardFilterThreadId = useTopicBriefStore((s) => s.setBoardFilterThreadId)
  const highlightedSeq = useTopicBriefStore((s) => s.highlightedBoardSeq)
  const highlightedCardId = useTopicBriefStore((s) => s.highlightedBoardCardId)
  const setHighlightedBoardTarget = useTopicBriefStore((s) => s.setHighlightedBoardTarget)

  const board = useProjectBoardStore(useShallow((state) => ({
    selectedWorkspaceRoot: state.selectedWorkspaceRoot,
    snapshot: state.snapshotByWorkspace[effectiveWorkspace],
    loading: state.loading,
    mutatingCardIds: state.mutatingCardIds,
    error: state.error,
    selectWorkspace: state.selectWorkspace,
    loadBoard: state.loadBoard,
    createManualCard: state.createManualCard,
    patchManualCard: state.patchManualCard,
    patchTodoOverlay: state.patchTodoOverlay,
    patchDispatchOverlay: state.patchDispatchOverlay
  })))

  const [query, setQuery] = useState('')
  const [collapsed, setCollapsed] = useState<Record<ProjectBoardKanbanPhase, boolean>>({
    pending: false,
    in_progress: false,
    needs_confirmation: false,
    completed: false
  })
  const [dialog, setDialog] = useState<{ card?: ProjectBoardCard; status: ProjectBoardStatus } | null>(null)
  const cardExits = useListExitMotion<ProjectBoardCard>((card) => card.id)
  const clearCardExits = cardExits.clear
  useEffect(() => { clearCardExits() }, [clearCardExits, effectiveWorkspace, query, boardFilterThreadId])

  // Clear stale topic filter if the user switched to another thread while linked.
  useEffect(() => {
    if (boardFilterThreadId && activeThreadId && boardFilterThreadId !== activeThreadId) {
      setBoardFilterThreadId(activeThreadId)
    }
  }, [activeThreadId, boardFilterThreadId, setBoardFilterThreadId])

  useEffect(() => {
    if (!active || !effectiveWorkspace || !runtimeReady) return
    void board.loadBoard(effectiveWorkspace)
  }, [active, effectiveWorkspace, runtimeReady, activeThreadId, busy, board.loadBoard])

  useEffect(() => {
    if (!active || !effectiveWorkspace || !runtimeReady) return
    const interval = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void board.loadBoard(effectiveWorkspace)
      }
    }, 6_000)
    return () => window.clearInterval(interval)
  }, [active, effectiveWorkspace, runtimeReady, board.loadBoard])

  const allCards = board.snapshot?.cards ?? []
  const filterByTopic = Boolean(boardFilterThreadId && activeThreadId && boardFilterThreadId === activeThreadId)
  const visibleCards = useMemo(
    () => selectVisibleProjectBoardCards({
      cards: allCards,
      searchQuery: query,
      filters: DEFAULT_PROJECT_BOARD_FILTERS,
      archived: false,
      threadId: filterByTopic ? activeThreadId : null
    }),
    [allCards, query, filterByTopic, activeThreadId]
  )
  const grouped = useMemo(() => groupProjectBoardCardsByKanbanPhase(visibleCards), [visibleCards])

  // Auto-expand pending if tasks arrive in pending or a highlighted card sits inside a collapsed column.
  useEffect(() => {
    if (!highlightedSeq && !highlightedCardId) return
    const target = visibleCards.find(
      (c) => (highlightedCardId && c.id === highlightedCardId) || (highlightedSeq != null && c.source.seq === highlightedSeq)
    )
    if (!target) return
    const phase = cardKanbanPhase(target)
    setCollapsed((prev) => (prev[phase] ? { ...prev, [phase]: false } : prev))
    const timer = window.setTimeout(() => {
      const el = document.querySelector(`[data-split-board-card-id="${CSS.escape(target.id)}"]`)
      el?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
    }, 60)
    return () => window.clearTimeout(timer)
  }, [highlightedSeq, highlightedCardId, visibleCards])

  const handleDragStart = useCallback((card: ProjectBoardCard, event: DragEvent<HTMLElement>): void => {
    event.dataTransfer.effectAllowed = 'copyMove'
    event.dataTransfer.setData(PROJECT_BOARD_DRAG_MIME, JSON.stringify({
      workspaceRoot: effectiveWorkspace,
      status: card.status,
      cardIds: [card.id],
      cards: [{
        id: card.id,
        seq: card.source.seq,
        title: card.title,
        status: cardKanbanPhase(card),
        description: card.description,
        label: card.source.label,
        agentName: card.source.agentName
      }]
    }))
  }, [effectiveWorkspace])

  const handleOpenCard = useCallback((card: ProjectBoardCard): void => {
    setHighlightedBoardTarget({ cardId: null, seq: null })
    if (card.kind === 'agent_dispatch') {
      const workerId = card.source.workerIds?.[0]
      if (workerId) {
        openWorkerSession(workerId, card.title)
        return
      }
      if (card.source.threadId && card.source.threadId !== activeThreadId) {
        void selectThread(card.source.threadId)
      }
      return
    }
    if (card.kind === 'manual') {
      setDialog({ card, status: card.status })
      return
    }
    if (card.source.threadId) {
      void selectThread(card.source.threadId)
    }
  }, [activeThreadId, selectThread, setHighlightedBoardTarget])

  const archiveCard = useCallback((card: ProjectBoardCard): void => {
    if (!effectiveWorkspace) return
    if (board.selectedWorkspaceRoot !== effectiveWorkspace) {
      board.selectWorkspace(effectiveWorkspace)
    }
    cardExits.hold(card.id)
    const run = card.kind === 'manual'
      ? board.patchManualCard(card.id, { archived: true })
      : card.kind === 'thread_todo'
        ? board.patchTodoOverlay(card, { archived: true })
        : board.patchDispatchOverlay(card, { archived: true })
    void run.then(
      () => {
        if (useProjectBoardStore.getState().error) cardExits.cancel(card.id)
        else cardExits.commit(card.id)
      },
      () => { cardExits.cancel(card.id) }
    )
  }, [board, cardExits, effectiveWorkspace])

  const saveDialog = async (draft: ProjectBoardCardDraft): Promise<void> => {
    if (!dialog || !effectiveWorkspace) return
    if (board.selectedWorkspaceRoot !== effectiveWorkspace) {
      board.selectWorkspace(effectiveWorkspace)
    }
    if (!dialog.card) {
      await board.createManualCard({
        title: draft.title,
        description: draft.description,
        status: draft.status,
        category: draft.category ?? 'other',
        priority: draft.priority
      })
    } else if (dialog.card.kind === 'manual') {
      const leavesPhase = dialog.card.status !== draft.status
      if (leavesPhase) cardExits.hold(dialog.card.id)
      try {
        await board.patchManualCard(dialog.card.id, {
          title: draft.title,
          description: draft.description,
          status: draft.status,
          category: draft.category ?? 'other',
          priority: draft.priority
        })
        if (leavesPhase) {
          if (useProjectBoardStore.getState().error) cardExits.cancel(dialog.card.id)
          else cardExits.commit(dialog.card.id)
        }
      } catch (cause) {
        if (leavesPhase) cardExits.cancel(dialog.card.id)
        throw cause
      }
    } else if (dialog.card.kind === 'thread_todo') {
      await board.patchTodoOverlay(dialog.card, {
        description: draft.description,
        category: draft.category,
        priority: draft.priority
      })
    }
    setDialog(null)
  }

  if (!active) return <div className={className} data-conversation-board-inactive />

  const waitingOnYouCount = grouped.needs_confirmation.filter((c) => c.source.waitingOnYou).length
  const extraGateCount = grouped.needs_confirmation.length - waitingOnYouCount

  return (
    <div
      className={`ds-no-drag flex h-full min-h-0 min-w-0 flex-col bg-ds-main/30 ${className ?? ''}`}
      data-conversation-board-panel
    >
      <header className="flex shrink-0 flex-col gap-2 border-b border-ds-border-muted px-3.5 pb-2.5 pt-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <BoardOverviewRing
              pending={grouped.pending.length}
              inProgress={grouped.in_progress.length}
              needsConfirmation={grouped.needs_confirmation.length}
              completed={grouped.completed.length}
            />
            <span className="truncate text-[13.5px] font-semibold text-ds-ink">
              {t('rightPanelBoard', { defaultValue: 'Board' })}
            </span>
            <span className="rounded-full bg-ds-subtle px-2 py-0.5 font-mono text-[11px] tabular-nums text-ds-muted">
              {visibleCards.length}
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {activeThreadId ? (
              <button
                type="button"
                data-board-topic-filter
                aria-pressed={filterByTopic}
                onClick={() => setBoardFilterThreadId(filterByTopic ? null : activeThreadId)}
                className={`inline-flex h-7 items-center gap-1 rounded-full px-2.5 text-[11.5px] font-medium transition ${
                  filterByTopic
                    ? 'bg-indigo-500/15 text-indigo-600 ring-1 ring-indigo-500/35 dark:bg-indigo-400/20 dark:text-indigo-200'
                    : 'bg-ds-subtle text-ds-muted hover:bg-ds-hover hover:text-ds-ink'
                }`}
              >
                <span>
                  {filterByTopic
                    ? t('boardFilterCurrentTopicOnly', { defaultValue: 'This topic' })
                    : t('boardFilterAllTasks', { defaultValue: 'All tasks' })}
                </span>
              </button>
            ) : null}
            <button
              type="button"
              onClick={() => effectiveWorkspace && void board.loadBoard(effectiveWorkspace)}
              className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-ds-muted transition hover:bg-ds-hover hover:text-ds-ink"
              aria-label={t('refresh', { defaultValue: 'Refresh' })}
              title={t('refresh', { defaultValue: 'Refresh' })}
            >
              <RefreshCw className={`h-3.5 w-3.5 ${board.loading ? 'animate-spin' : ''}`} strokeWidth={1.9} />
            </button>
            <button
              type="button"
              onClick={() => setDialog({ status: 'pending' })}
              disabled={!effectiveWorkspace}
              className="inline-flex h-7 items-center gap-1 rounded-lg border border-ds-border bg-ds-card px-2 text-[11.5px] font-medium text-ds-ink transition hover:bg-ds-hover disabled:opacity-45"
            >
              <Plus className="h-3.5 w-3.5" strokeWidth={2} />
              <span>{t('new', { defaultValue: 'New' })}</span>
            </button>
          </div>
        </div>
        <div className="relative flex items-center">
          <Search className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-ds-faint" strokeWidth={1.9} />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t('boardSearchPlaceholder', { defaultValue: 'Filter #seq, title, or Agent…' })}
            className="h-7 w-full rounded-lg border border-ds-border-muted bg-ds-card pl-8 pr-2.5 text-[12px] text-ds-ink placeholder:text-ds-faint focus:border-accent focus:outline-none"
          />
        </div>
      </header>

      <div className="min-h-0 flex-1 space-y-2.5 overflow-y-auto p-3">
        {board.error ? (
          <div className="rounded-xl border border-red-500/25 bg-red-500/10 px-3 py-2 text-[12px] text-red-700 dark:text-red-200">
            {board.error}
          </div>
        ) : null}

        {PHASES.map((phase) => {
          const items = grouped[phase]
          const renderedItems = cardExits.merge(`split-board:${phase}`, items)
          const isCollapsed = collapsed[phase]
          return (
            <section
              key={phase}
              data-split-board-column={phase}
              className="overflow-hidden rounded-2xl border border-ds-border-muted bg-ds-card/65"
            >
              <button
                type="button"
                onClick={() => setCollapsed((prev) => ({ ...prev, [phase]: !prev[phase] }))}
                className="flex h-10 w-full items-center justify-between gap-2 px-3 text-left transition hover:bg-ds-hover/60"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <span className={`h-2 w-2 shrink-0 rounded-full ${phaseDotClass(phase)}`} aria-hidden />
                  <span className="truncate text-[12.5px] font-semibold text-ds-ink">
                    {phaseTitle(phase, t)}
                  </span>
                  {phase === 'needs_confirmation' && waitingOnYouCount > 0 ? (
                    <span className="inline-flex h-5 items-center rounded-full bg-indigo-500 px-1.5 font-mono text-[11px] font-semibold text-white">
                      {waitingOnYouCount}
                    </span>
                  ) : (
                    <span className="font-mono text-[11.5px] tabular-nums text-ds-faint">
                      {items.length}
                    </span>
                  )}
                  {phase === 'needs_confirmation' && waitingOnYouCount > 0 && extraGateCount > 0 ? (
                    <span className="font-mono text-[11px] text-ds-faint">+{extraGateCount}</span>
                  ) : null}
                </div>
                {isCollapsed ? (
                  <ChevronRight className="h-3.5 w-3.5 shrink-0 text-ds-faint" />
                ) : (
                  <ChevronDown className="h-3.5 w-3.5 shrink-0 text-ds-faint" />
                )}
              </button>

              {!isCollapsed ? (
                <div className="flex flex-col gap-2 border-t border-ds-border-muted/70 p-2.5">
                  {renderedItems.length === 0 ? (
                    <p className="px-1.5 py-2 text-center text-[11.5px] text-ds-faint">
                      {phaseEmptyText(phase, t)}
                    </p>
                  ) : (
                    renderedItems.map(({ item: card, exiting }) => {
                      const isHighlighted = !exiting && (
                        (highlightedCardId != null && card.id === highlightedCardId) ||
                        (highlightedSeq != null && card.source.seq === highlightedSeq)
                      )
                      return (
                        <ListExitRow key={card.id} exiting={exiting} gap={8}>
                          <SplitBoardCard
                            card={card}
                            highlighted={isHighlighted}
                            onDragStart={handleDragStart}
                            onOpen={handleOpenCard}
                            onArchive={archiveCard}
                            onFilterTopic={(threadId) => {
                              if (threadId === activeThreadId) {
                                setBoardFilterThreadId(filterByTopic ? null : threadId)
                              } else {
                                void selectThread(threadId)
                              }
                            }}
                          />
                        </ListExitRow>
                      )
                    })
                  )}
                </div>
              ) : null}
            </section>
          )
        })}

        {!board.loading && visibleCards.length === 0 ? (
          <div className="flex flex-col items-center gap-1.5 py-6 text-center text-[12px] text-ds-faint">
            <Columns3 className="h-5 w-5 opacity-60" strokeWidth={1.7} />
            <span>{t('boardDragHint', { defaultValue: 'Dispatched tasks appear here automatically. Drag any card into chat to reference it.' })}</span>
          </div>
        ) : null}
      </div>

      {dialog ? (
        <ProjectBoardCardDialog
          card={dialog.card}
          initialStatus={dialog.status}
          busy={Boolean(dialog.card ? board.mutatingCardIds[dialog.card.id] : board.mutatingCardIds.__new__)}
          onClose={() => setDialog(null)}
          onSubmit={saveDialog}
        />
      ) : null}
    </div>
  )
}

function SplitBoardCard({
  card,
  highlighted,
  onDragStart,
  onOpen,
  onArchive,
  onFilterTopic
}: {
  card: ProjectBoardCard
  highlighted: boolean
  onDragStart: (card: ProjectBoardCard, event: DragEvent<HTMLElement>) => void
  onOpen: (card: ProjectBoardCard) => void
  onArchive: (card: ProjectBoardCard) => void
  onFilterTopic: (threadId: string) => void
}): ReactElement {
  const { t } = useTranslation('common')
  return (
    <article
      data-split-board-card-id={card.id}
      draggable
      onDragStart={(e) => onDragStart(card, e)}
      onClick={() => onOpen(card)}
      className={`group cursor-pointer rounded-xl border bg-ds-card px-3 py-2.5 shadow-xs transition hover:border-ds-border hover:shadow-sm ${
        highlighted
          ? 'border-indigo-500 ring-2 ring-indigo-500/30'
          : 'border-ds-border-muted'
      }`}
    >
      <div className="flex items-start justify-between gap-2">
        <h4 className="line-clamp-2 min-w-0 flex-1 text-[12.5px] font-semibold leading-[18px] text-ds-ink">
          {card.title}
        </h4>
        {card.source.seq !== undefined ? (
          <span className="shrink-0 font-mono text-[11px] font-medium text-ds-faint">
            #{card.source.seq}
          </span>
        ) : null}
        <button
          type="button"
          onClick={(event) => {
            event.stopPropagation()
            onArchive(card)
          }}
          aria-label={t('projectBoardArchive')}
          title={t('projectBoardArchive')}
          className="-mr-1 -mt-0.5 shrink-0 rounded-md p-1 text-ds-faint opacity-0 transition hover:bg-ds-hover hover:text-ds-ink focus-visible:opacity-100 group-hover:opacity-100"
        >
          <Archive className="h-3.5 w-3.5" strokeWidth={1.9} />
        </button>
      </div>

      <div className="mt-2 flex flex-wrap items-center justify-between gap-1.5 text-[11px] text-ds-muted">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <span className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
            card.category === 'research'
              ? 'bg-violet-500/15 text-violet-700 dark:text-violet-300'
              : 'bg-ds-subtle text-ds-muted'
          }`}>
            {card.category === 'plan'
              ? t('projectBoardPlan')
              : t(`projectBoardCategory_${card.category}`, { defaultValue: card.category })}
          </span>
          {card.source.parentSeq !== undefined ? (
            <span className="rounded bg-ds-subtle px-1.5 py-0.5 font-mono text-[10px] text-ds-faint">
              from #{card.source.parentSeq}
            </span>
          ) : null}
          {card.source.agentName ? (
            <span className="max-w-28 truncate rounded bg-accent/10 px-1.5 py-0.5 text-[10px] font-medium text-accent">
              {card.source.agentName}
            </span>
          ) : null}
          {card.source.integrated ? (
            <span className="inline-flex items-center gap-0.5 text-[10px] font-medium text-emerald-600 dark:text-emerald-300">
              <CheckCircle2 className="h-3 w-3" />
              {t('boardIntegratedBadge', { defaultValue: 'Merged' })}
            </span>
          ) : null}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {card.source.waitingOnYou ? (
            <span
              className="inline-flex h-4 items-center gap-0.5 rounded-full bg-amber-500/15 px-1.5 text-[10px] font-semibold text-amber-700 dark:text-amber-300"
              title={t('boardWaitingOnYou', { defaultValue: 'Waiting on you' })}
            >
              <AlertCircle className="h-2.5 w-2.5" />
              {t('boardWaitingShort', { defaultValue: 'You' })}
            </span>
          ) : null}
          {card.source.threadId ? (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation()
                onFilterTopic(card.source.threadId!)
              }}
              title={card.source.threadTitle || t('boardOpenTopic', { defaultValue: 'Linked topic' })}
              className="rounded p-0.5 text-ds-faint hover:bg-ds-hover hover:text-ds-ink"
            >
              <MessageSquare className="h-3 w-3" />
            </button>
          ) : null}
        </div>
      </div>
    </article>
  )
}

function BoardOverviewRing({
  pending,
  inProgress,
  needsConfirmation,
  completed
}: {
  pending: number
  inProgress: number
  needsConfirmation: number
  completed: number
}): ReactElement {
  const total = pending + inProgress + needsConfirmation + completed
  if (total === 0) {
    return <span className="inline-block h-3.5 w-3.5 rounded-full border-2 border-ds-border" aria-hidden />
  }
  const r = 6
  const c = 2 * Math.PI * r
  const segments = [
    { count: completed, color: '#10b981' },
    { count: inProgress, color: '#3b82f6' },
    { count: needsConfirmation, color: '#f59e0b' },
    { count: pending, color: '#94a3b8' }
  ].filter((s) => s.count > 0)
  let offset = 0
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" className="-rotate-90 shrink-0" aria-hidden>
      {segments.map((seg, idx) => {
        const len = (seg.count / total) * c
        const el = (
          <circle
            key={idx}
            cx="8"
            cy="8"
            r={r}
            fill="none"
            stroke={seg.color}
            strokeWidth="2.4"
            strokeDasharray={`${len} ${c - len}`}
            strokeDashoffset={-offset}
          />
        )
        offset += len
        return el
      })}
    </svg>
  )
}

function phaseDotClass(phase: ProjectBoardKanbanPhase): string {
  switch (phase) {
    case 'pending': return 'bg-slate-400'
    case 'in_progress': return 'bg-blue-500'
    case 'needs_confirmation': return 'bg-amber-500'
    case 'completed': return 'bg-emerald-500'
  }
}

function phaseTitle(phase: ProjectBoardKanbanPhase, t: (key: string, opts?: Record<string, unknown>) => string): string {
  switch (phase) {
    case 'pending': return t('projectBoardPending', { defaultValue: 'Backlog' })
    case 'in_progress': return t('projectBoardInProgress', { defaultValue: 'In progress' })
    case 'needs_confirmation': return t('projectBoardNeedsConfirmation', { defaultValue: 'To confirm' })
    case 'completed': return t('projectBoardCompleted', { defaultValue: 'Done' })
  }
}

function phaseEmptyText(phase: ProjectBoardKanbanPhase, t: (key: string, opts?: Record<string, unknown>) => string): string {
  switch (phase) {
    case 'pending': return t('boardEmptyPending', { defaultValue: 'Nothing waiting to start' })
    case 'in_progress': return t('boardEmptyInProgress', { defaultValue: 'Nothing in progress' })
    case 'needs_confirmation': return t('boardEmptyNeedsConfirmation', { defaultValue: 'Nothing waiting on you' })
    case 'completed': return t('boardEmptyCompleted', { defaultValue: 'No completed tasks yet' })
  }
}
