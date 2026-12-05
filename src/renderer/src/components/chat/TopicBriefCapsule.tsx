import { useEffect, useMemo, useState, type ReactElement } from 'react'
import {
  AlertCircle,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Columns3,
  FileText,
  Send,
  Sparkles,
  X,
  Zap
} from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { normalizeWorkspaceRoot } from '../../lib/workspace-path'
import { useProjectBoardStore } from '../../project-board/project-board-store'
import { useChatStore } from '../../store/chat-store'
import { useTopicBriefStore } from '../../topic-brief/topic-brief-store'
import { requestOpenProjectBoardPanel } from '../../topic-brief/topic-brief-types'

export function TopicBriefCapsule({
  activeThreadId,
  workspaceRoot,
  route,
  side
}: {
  activeThreadId: string | null
  workspaceRoot: string
  route: string
  side?: boolean
}): ReactElement | null {
  const { t } = useTranslation('common')
  const runtimeReady = useChatStore((s) => s.runtimeConnection === 'ready')
  const brief = useTopicBriefStore((s) => (activeThreadId ? s.briefByThreadId[activeThreadId] : undefined))
  const submitting = useTopicBriefStore((s) => (activeThreadId ? s.busyByThreadId[activeThreadId] === true : false))
  const boardFilterThreadId = useTopicBriefStore((s) => s.boardFilterThreadId)
  const answerWaitingItems = useTopicBriefStore((s) => s.answerWaitingItems)

  const normalizedWorkspace = useMemo(() => normalizeWorkspaceRoot(workspaceRoot), [workspaceRoot])
  const snapshot = useProjectBoardStore((s) => s.snapshotByWorkspace[normalizedWorkspace])
  const loadBoard = useProjectBoardStore((s) => s.loadBoard)

  const [open, setOpen] = useState(false)
  const [view, setView] = useState<'brief' | 'reply'>('brief')
  const [stepIndex, setStepIndex] = useState(0)
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [selectedOptions, setSelectedOptions] = useState<Record<string, string[]>>({})

  useEffect(() => {
    setOpen(false)
    setStepIndex(0)
    setSelectedOptions({})
  }, [activeThreadId])

  useEffect(() => {
    if (!activeThreadId || !normalizedWorkspace || !runtimeReady || side) return
    if (!snapshot) void loadBoard(normalizedWorkspace)
  }, [activeThreadId, normalizedWorkspace, runtimeReady, side, snapshot, loadBoard])

  if (side || !activeThreadId || (route !== 'chat' && route !== 'ade')) {
    return null
  }

  const pendingWaiting = (brief?.waitingOnYou ?? []).filter((item) => !item.answeredAt)
  const topicCards = (snapshot?.cards ?? []).filter(
    (card) => !card.archived && card.source.threadId === activeThreadId
  )
  const hasBriefContent = Boolean(
    brief?.autopilot ||
    brief?.goal.trim() ||
    brief?.progress.trim() ||
    brief?.next.trim() ||
    pendingWaiting.length > 0 ||
    (brief?.recentCompleted.length ?? 0) > 0
  )

  if (!hasBriefContent && topicCards.length === 0) {
    return null
  }

  const clampedIndex = Math.min(stepIndex, Math.max(0, pendingWaiting.length - 1))
  const currentWaiting = pendingWaiting[clampedIndex]
  const answeredDraftEntries = pendingWaiting
    .map((item) => {
      const answer = drafts[item.id]?.trim() ?? ''
      const picked = selectedOptions[item.id] ?? []
      return {
        id: item.id,
        ...(answer ? { answer } : {}),
        ...(picked.length > 0 ? { selectedOptionIds: picked } : {})
      }
    })
    .filter((entry) => Boolean(entry.answer) || Boolean(entry.selectedOptionIds?.length))

  const toggleOption = (itemId: string, optionId: string, multi: boolean): void => {
    setSelectedOptions((prev) => {
      const current = prev[itemId] ?? []
      if (!multi) {
        return { ...prev, [itemId]: current[0] === optionId ? [] : [optionId] }
      }
      const next = current.includes(optionId)
        ? current.filter((id) => id !== optionId)
        : [...current, optionId]
      return { ...prev, [itemId]: next }
    })
  }

  const locateInChat = (sourceTurnId: string): void => {
    setOpen(false)
    if (typeof document === 'undefined') return
    const target = document.querySelector(`[data-inline-decision-turn="${CSS.escape(sourceTurnId)}"]`)
    target?.scrollIntoView({ block: 'center', behavior: 'smooth' })
  }

  const openCapsule = (): void => {
    if (open) {
      setOpen(false)
      return
    }
    setView(pendingWaiting.length > 0 ? 'reply' : 'brief')
    setOpen(true)
  }

  const submitAnswers = async (): Promise<void> => {
    if (!activeThreadId || answeredDraftEntries.length === 0) return
    const result = await answerWaitingItems(activeThreadId, answeredDraftEntries)
    if (result) {
      setDrafts((prev) => {
        const next = { ...prev }
        for (const entry of answeredDraftEntries) delete next[entry.id]
        return next
      })
      setSelectedOptions((prev) => {
        const next = { ...prev }
        for (const entry of answeredDraftEntries) delete next[entry.id]
        return next
      })
      setOpen(false)
    }
  }

  const markCurrentHandled = async (): Promise<void> => {
    if (!activeThreadId || !currentWaiting) return
    const result = await answerWaitingItems(activeThreadId, [{ id: currentWaiting.id, handled: true }])
    if (result && pendingWaiting.length <= 1) {
      setOpen(false)
    }
  }

  const boardFilteredHere = boardFilterThreadId === activeThreadId

  return (
    <div className="ds-no-drag flex w-full flex-col items-end gap-2" data-topic-brief-host>
      {open ? (
        <section
          role="dialog"
          aria-label={t('topicBriefDialogTitle', { defaultValue: 'Topic brief' })}
          data-topic-brief-sheet
          className="w-full overflow-hidden rounded-2xl border border-ds-border bg-ds-card text-left shadow-lg"
        >
          <header className="flex items-center justify-between gap-2 border-b border-ds-border-muted px-4 py-2.5">
            <div className="flex min-w-0 items-center gap-2">
              {view === 'reply' && pendingWaiting.length > 0 ? (
                <button
                  type="button"
                  onClick={() => setView('brief')}
                  className="inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-[12px] font-medium text-ds-muted hover:bg-ds-hover hover:text-ds-ink"
                >
                  <ChevronLeft className="h-3.5 w-3.5" />
                  <span>{t('topicBriefBackToBrief', { defaultValue: 'Brief' })}</span>
                </button>
              ) : (
                <>
                  <FileText className="h-4 w-4 shrink-0 text-accent" />
                  <h4 className="truncate text-[13px] font-semibold text-ds-ink">
                    {t('topicBriefTitle', { defaultValue: 'Topic Brief' })}
                  </h4>
                </>
              )}
              {brief?.autopilot ? (
                <span className="inline-flex items-center gap-0.5 rounded-full bg-indigo-500/15 px-2 py-0.5 text-[10.5px] font-semibold text-indigo-600 dark:text-indigo-300">
                  <Zap className="h-3 w-3 fill-current" />
                  AUTO
                </span>
              ) : null}
              {brief && brief.compactionCount > 0 ? (
                <span className="rounded-full bg-ds-subtle px-2 py-0.5 text-[10.5px] text-ds-faint">
                  {t('topicBriefCompactions', { count: brief.compactionCount, defaultValue: `Compacted ${brief.compactionCount}x` })}
                </span>
              ) : null}
            </div>
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="rounded-lg p-1 text-ds-faint hover:bg-ds-hover hover:text-ds-ink"
              aria-label={t('close', { defaultValue: 'Close' })}
            >
              <X className="h-4 w-4" />
            </button>
          </header>

          {view === 'reply' && currentWaiting ? (
            <div className="space-y-3 px-4 py-3 text-[12.5px]">
              <div className="flex items-center justify-between gap-2 text-[11.5px] text-ds-muted">
                <span className="font-semibold text-amber-600 dark:text-amber-300">
                  {t('topicBriefWaitingItemHeader', {
                    current: clampedIndex + 1,
                    total: pendingWaiting.length,
                    defaultValue: `Waiting on you (${clampedIndex + 1}/${pendingWaiting.length})`
                  })}
                </span>
                {pendingWaiting.length > 1 ? (
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      aria-label={t('previousItem')}
                      disabled={clampedIndex === 0}
                      onClick={() => setStepIndex((i) => Math.max(0, i - 1))}
                      className="rounded p-1 hover:bg-ds-hover disabled:opacity-40"
                    >
                      <ChevronLeft className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      aria-label={t('nextItem')}
                      disabled={clampedIndex >= pendingWaiting.length - 1}
                      onClick={() => setStepIndex((i) => Math.min(pendingWaiting.length - 1, i + 1))}
                      className="rounded p-1 hover:bg-ds-hover disabled:opacity-40"
                    >
                      <ChevronRight className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ) : null}
              </div>

              <div className="rounded-xl border border-ds-border-muted bg-ds-main/50 p-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2 font-semibold text-ds-ink">
                    {currentWaiting.taskSeq !== undefined ? (
                      <button
                        type="button"
                        onClick={() => requestOpenProjectBoardPanel({ filterThreadId: activeThreadId, highlightSeq: currentWaiting.taskSeq })}
                        className="rounded bg-accent/15 px-1.5 py-0.5 font-mono text-[11px] text-accent hover:bg-accent/25"
                      >
                        #{currentWaiting.taskSeq}
                      </button>
                    ) : null}
                    <span className="truncate">{currentWaiting.title}</span>
                  </div>
                  {currentWaiting.sourceTurnId && (currentWaiting.options?.length ?? 0) > 0 ? (
                    <button
                      type="button"
                      onClick={() => locateInChat(currentWaiting.sourceTurnId!)}
                      className="shrink-0 rounded-md px-1.5 py-0.5 text-[11px] font-medium text-accent hover:bg-accent/10"
                    >
                      {t('inlineDecisionLocateInChat', { defaultValue: 'View in chat' })}
                    </button>
                  ) : null}
                </div>
                {currentWaiting.detail ? (
                  <p className="mt-1.5 whitespace-pre-wrap text-[12px] leading-5 text-ds-muted">
                    {currentWaiting.detail}
                  </p>
                ) : null}
              </div>

              {(currentWaiting.options?.length ?? 0) > 0 ? (
                <div className="max-h-40 space-y-1.5 overflow-y-auto">
                  {currentWaiting.options!.map((option) => {
                    const multi = currentWaiting.inputKind === 'multi_select'
                    const active = (selectedOptions[currentWaiting.id] ?? []).includes(option.id)
                    return (
                      <button
                        key={option.id}
                        type="button"
                        onClick={() => toggleOption(currentWaiting.id, option.id, multi)}
                        className={`flex w-full items-center gap-2 rounded-xl border px-3 py-1.5 text-left text-[12px] transition ${
                          active
                            ? 'border-accent bg-accent/10 text-ds-ink'
                            : 'border-ds-border-muted bg-ds-main/40 text-ds-ink hover:bg-ds-hover'
                        }`}
                      >
                        <span
                          className={`flex h-3.5 w-3.5 shrink-0 items-center justify-center border ${
                            multi ? 'rounded' : 'rounded-full'
                          } ${active ? 'border-accent bg-accent text-white' : 'border-ds-border bg-ds-card'}`}
                        >
                          {active ? <Check className="h-2.5 w-2.5" strokeWidth={3} /> : null}
                        </span>
                        <span className="min-w-0 flex-1 truncate font-medium">{option.label}</span>
                        {option.recommended ? (
                          <span className="shrink-0 rounded-full bg-indigo-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-indigo-600 dark:text-indigo-300">
                            {t('inlineDecisionRecommended', { defaultValue: 'Recommended' })}
                          </span>
                        ) : null}
                      </button>
                    )
                  })}
                </div>
              ) : null}

              <textarea
                rows={2}
                value={drafts[currentWaiting.id] ?? ''}
                onChange={(e) => setDrafts((prev) => ({ ...prev, [currentWaiting.id]: e.target.value }))}
                placeholder={(currentWaiting.options?.length ?? 0) > 0
                  ? t('inlineDecisionOtherPlaceholder', { defaultValue: 'Add a note or custom preference (optional)…' })
                  : t('topicBriefReplyPlaceholder', { defaultValue: 'Type your decision or answer…' })}
                className="w-full rounded-xl border border-ds-border bg-ds-main px-3 py-2 text-[12.5px] text-ds-ink placeholder:text-ds-faint focus:border-accent focus:outline-none"
              />

              <div className="flex flex-wrap items-center justify-between gap-2">
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => void markCurrentHandled()}
                  className="inline-flex h-8 items-center rounded-lg px-2.5 text-[12px] font-medium text-ds-muted hover:bg-ds-hover hover:text-ds-ink disabled:opacity-45"
                >
                  {t('topicBriefHandledButton', { defaultValue: "I've handled it" })}
                </button>
                <button
                  type="button"
                  disabled={submitting || answeredDraftEntries.length === 0}
                  onClick={() => void submitAnswers()}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-accent px-3 text-[12px] font-semibold text-white transition hover:brightness-110 disabled:opacity-45"
                >
                  <Send className="h-3.5 w-3.5" />
                  <span>
                    {t('topicBriefSendAnswers', {
                      count: answeredDraftEntries.length,
                      defaultValue: `Send (${answeredDraftEntries.length})`
                    })}
                  </span>
                </button>
              </div>
            </div>
          ) : (
            <div className="max-h-64 space-y-2.5 overflow-y-auto px-4 py-3 text-[12.5px]">
              {brief?.goal.trim() ? (
                <div>
                  <div className="text-[11px] font-semibold uppercase tracking-wide text-ds-faint">
                    {t('topicBriefGoal', { defaultValue: 'Goal' })}
                  </div>
                  <p className="mt-0.5 whitespace-pre-wrap text-ds-ink">{brief.goal}</p>
                </div>
              ) : null}
              {brief?.progress.trim() ? (
                <div>
                  <div className="text-[11px] font-semibold uppercase tracking-wide text-ds-faint">
                    {t('topicBriefProgress', { defaultValue: 'Progress' })}
                  </div>
                  <p className="mt-0.5 whitespace-pre-wrap text-ds-muted">{brief.progress}</p>
                </div>
              ) : null}
              {brief?.next.trim() ? (
                <div>
                  <div className="text-[11px] font-semibold uppercase tracking-wide text-ds-faint">
                    {t('topicBriefNext', { defaultValue: 'Next' })}
                  </div>
                  <p className="mt-0.5 whitespace-pre-wrap text-ds-muted">{brief.next}</p>
                </div>
              ) : null}
              {pendingWaiting.length > 0 ? (
                <div className="pt-1">
                  <button
                    type="button"
                    onClick={() => setView('reply')}
                    className="inline-flex h-7 items-center gap-1.5 rounded-lg bg-amber-500/15 px-2.5 text-[12px] font-semibold text-amber-700 hover:bg-amber-500/25 dark:text-amber-300"
                  >
                    <AlertCircle className="h-3.5 w-3.5" />
                    <span>
                      {t('topicBriefAnswerPending', {
                        count: pendingWaiting.length,
                        defaultValue: `Answer ${pendingWaiting.length} pending item(s)`
                      })}
                    </span>
                  </button>
                </div>
              ) : null}
              {(brief?.recentCompleted.length ?? 0) > 0 ? (
                <div>
                  <div className="text-[11px] font-semibold uppercase tracking-wide text-ds-faint">
                    {t('topicBriefRecentCompleted', { defaultValue: 'Recently accepted' })}
                  </div>
                  <ul className="mt-1 space-y-1">
                    {brief!.recentCompleted.slice(0, 5).map((item) => (
                      <li key={item.id} className="flex items-center gap-1.5 text-[12px] text-ds-muted">
                        <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
                        {item.taskSeq !== undefined ? (
                          <button
                            type="button"
                            onClick={() => requestOpenProjectBoardPanel({ filterThreadId: activeThreadId, highlightSeq: item.taskSeq })}
                            className="font-mono text-[11px] font-semibold text-accent hover:underline"
                          >
                            #{item.taskSeq}
                          </button>
                        ) : null}
                        <span className="truncate text-ds-ink">{item.title}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
              {!brief?.goal.trim() && !brief?.progress.trim() && !brief?.next.trim() && pendingWaiting.length === 0 && (brief?.recentCompleted.length ?? 0) === 0 ? (
                <p className="text-[12px] text-ds-faint">
                  {t('topicBriefEmptyHint', {
                    defaultValue: 'Autopilot is active. Send your wishes in chat — Chief will split tasks, track progress here, and merge verified changes.'
                  })}
                </p>
              ) : null}
            </div>
          )}
        </section>
      ) : null}

      <div className="inline-flex items-center overflow-hidden rounded-full border border-ds-border bg-ds-card text-[12px] shadow-sm">
        <button
          type="button"
          data-topic-brief-pill
          onClick={openCapsule}
          className={`inline-flex h-7 items-center gap-1.5 px-3 font-medium transition hover:bg-ds-hover ${
            pendingWaiting.length > 0
              ? 'bg-amber-500/15 font-semibold text-amber-700 dark:text-amber-300'
              : 'text-ds-ink'
          }`}
        >
          {pendingWaiting.length > 0 ? (
            <>
              <AlertCircle className="h-3.5 w-3.5 shrink-0" />
              <span>
                {t('topicBriefWaitingCapsule', {
                  answered: answeredDraftEntries.length,
                  total: pendingWaiting.length,
                  defaultValue: `Answer ${answeredDraftEntries.length}/${pendingWaiting.length}`
                })}
              </span>
            </>
          ) : (
            <>
              {brief?.autopilot ? (
                <Zap className="h-3.5 w-3.5 shrink-0 fill-current text-indigo-500" />
              ) : (
                <Sparkles className="h-3.5 w-3.5 shrink-0 text-accent" />
              )}
              <span>{t('topicBriefCapsuleLabel', { defaultValue: 'Brief' })}</span>
            </>
          )}
        </button>

        <button
          type="button"
          data-topic-board-pill
          onClick={() => requestOpenProjectBoardPanel({
            filterThreadId: activeThreadId,
            toggleTopicFilter: true
          })}
          title={t('topicBriefToggleBoardHint', { defaultValue: "Show this topic's tasks on the right-side Kanban board" })}
          className={`inline-flex h-7 items-center gap-1 border-l border-ds-border-muted px-2.5 font-mono text-[11.5px] font-medium transition hover:bg-ds-hover ${
            boardFilteredHere
              ? 'bg-indigo-500/15 text-indigo-600 dark:text-indigo-300'
              : 'text-ds-muted hover:text-ds-ink'
          }`}
        >
          <Columns3 className="h-3.5 w-3.5 shrink-0" />
          <span>{topicCards.length}</span>
        </button>
      </div>
    </div>
  )
}
