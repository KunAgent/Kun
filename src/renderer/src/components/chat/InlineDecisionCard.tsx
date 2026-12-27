import { useMemo, useState, type ReactElement } from 'react'
import { Check, CheckCircle2, ListChecks } from 'lucide-react'
import { KubaiSend as Send, KubaiSparkles as Sparkles } from '../icons/kubai-main-icons'
import { useTranslation } from 'react-i18next'
import { isSourceHistoryTurn } from '../../history-reference/history-reference-api'
import { useChatStore } from '../../store/chat-store'
import { turnContentId, type Turn } from './message-timeline-turns'
import { usePendingDecisionRef } from './TimelineDecisionScope'
import { useTopicBriefStore } from '../../topic-brief/topic-brief-store'
import {
  requestOpenProjectBoardPanel,
  requestOpenTaskWorkspaceReview,
  type TopicBriefAnswerInput,
  type TopicBriefWaitingItem
} from '../../topic-brief/topic-brief-types'
import {
  waitingItemHasOptions,
  waitingItemNeedsWorkspaceReview,
  waitingItemWorkspaceId
} from '../../topic-brief/waiting-item-workspace'

export type InlineDecisionGroup = {
  groupId: string
  items: TopicBriefWaitingItem[]
}

const EMPTY_WAITING: TopicBriefWaitingItem[] = []

function itemVisibleOnTurn(
  item: TopicBriefWaitingItem,
  turnId: string,
  latestTurn: boolean
): boolean {
  // Never duplicate a pending action on its original turn and the latest turn.
  if (item.sourceTurnId) return item.sourceTurnId === turnId
  return latestTurn && !item.answeredAt
}

export function groupTurnDecisionItems(
  waitingOnYou: readonly TopicBriefWaitingItem[],
  turnId: string,
  options: { latestTurn?: boolean } = {}
): InlineDecisionGroup[] {
  if (!turnId) return []
  const latestTurn = options.latestTurn === true
  const matching = waitingOnYou.filter((item) => itemVisibleOnTurn(item, turnId, latestTurn))
  return groupDecisionItems(matching)
}

function groupDecisionItems(matching: readonly TopicBriefWaitingItem[]): InlineDecisionGroup[] {
  const byGroup = new Map<string, TopicBriefWaitingItem[]>()
  for (const item of matching) {
    const key = item.groupId || item.id
    const list = byGroup.get(key)
    if (list) list.push(item)
    else byGroup.set(key, [item])
  }
  return [...byGroup.entries()].map(([groupId, items]) => ({ groupId, items }))
}

export function TurnInlineDecisionCards({
  threadId,
  turnId,
  turnBusy,
  latestTurn = false,
  readOnly = false
}: {
  threadId?: string
  turnId?: string
  turnBusy: boolean
  latestTurn?: boolean
  readOnly?: boolean
}): ReactElement | null {
  const waitingOnYou = useTopicBriefStore((state) =>
    threadId ? state.briefByThreadId[threadId]?.waitingOnYou ?? EMPTY_WAITING : EMPTY_WAITING
  )
  const groups = useMemo(
    () => turnId ? groupTurnDecisionItems(waitingOnYou, turnId, { latestTurn }) : [],
    [turnId, waitingOnYou, latestTurn]
  )
  if (!threadId || !turnId || !groups.length) return null
  return (
    <div data-inline-decision-turn={turnId} data-inline-decision-latest={latestTurn || undefined}>
      <InlineDecisionCards threadId={threadId} groups={groups} turnBusy={turnBusy} readOnly={readOnly} />
    </div>
  )
}

/** A collapsed or unloaded source turn must not strand its questions. */
export function UnplacedDecisionCards({ threadId, visibleTurns, turnBusy }: {
  threadId: string
  visibleTurns: readonly Turn[]
  turnBusy: boolean
}): ReactElement | null {
  const waiting = useTopicBriefStore((state) => state.briefByThreadId[threadId]?.waitingOnYou ?? EMPTY_WAITING)
  const groups = useMemo(() => {
    if (!waiting.some(item => !item.answeredAt)) return []
    const mounted = new Set(visibleTurns.map(turnContentId))
    const latest = visibleTurns.at(-1)
    const hasLatestCardHost = latest && !isSourceHistoryTurn(latest) && turnContentId(latest)
    return groupDecisionItems(waiting.filter(item => {
      if (item.answeredAt) return false
      if (!item.sourceTurnId) return !hasLatestCardHost
      return !mounted.has(item.sourceTurnId) && !isSourceHistoryTurn({ turnId: item.sourceTurnId })
    }))
  }, [waiting, visibleTurns])
  return groups.length ? <InlineDecisionCards threadId={threadId} groups={groups} turnBusy={turnBusy} /> : null
}

function InlineDecisionCards({ threadId, groups, turnBusy, readOnly = false }: {
  threadId: string
  groups: InlineDecisionGroup[]
  turnBusy: boolean
  readOnly?: boolean
}): ReactElement {
  const submitting = useTopicBriefStore((state) =>
    threadId ? state.busyByThreadId[threadId] === true : false
  )
  const submitError = useTopicBriefStore((state) =>
    threadId ? state.errorByThreadId[threadId] ?? null : null
  )
  const answerWaitingItems = useTopicBriefStore((state) => state.answerWaitingItems)
  const threadBusy = useChatStore((state) =>
    Boolean(threadId && state.activeThreadId === threadId && state.busy)
  )

  return (
    <div className="flex flex-col gap-3">
      {groups.map((group) => (
        <InlineDecisionCardGroup
          key={`${threadId}:${group.groupId}`}
          threadId={threadId}
          group={group}
          submitting={submitting}
          submitError={submitError}
          blockedByBusy={turnBusy || threadBusy}
          readOnly={readOnly}
          onSubmit={answerWaitingItems}
        />
      ))}
    </div>
  )
}

function InlineDecisionCardGroup({
  threadId,
  group,
  submitting,
  submitError,
  blockedByBusy,
  readOnly,
  onSubmit
}: {
  threadId: string
  group: InlineDecisionGroup
  submitting: boolean
  submitError: string | null
  blockedByBusy: boolean
  readOnly: boolean
  onSubmit: (threadId: string, answers: TopicBriefAnswerInput[]) => Promise<unknown>
}): ReactElement {
  const { t } = useTranslation('common')
  const pendingRef = usePendingDecisionRef()
  const [selectedByItem, setSelectedByItem] = useState<Record<string, string[]>>({})
  const [notesByItem, setNotesByItem] = useState<Record<string, string>>({})

  const pendingItems = useMemo(
    () => group.items.filter((item) => !item.answeredAt),
    [group.items]
  )
  const pendingChoiceItems = pendingItems.filter((item) => waitingItemHasOptions(item))
  const pendingReplies = pendingItems.filter(item =>
    waitingItemHasOptions(item) || item.questionId || !waitingItemNeedsWorkspaceReview(item)
  )
  const allConfirmed = pendingItems.length === 0
  const taskSeq = group.items.find((item) => item.taskSeq !== undefined)?.taskSeq
  const hasAnyRecommended = pendingChoiceItems.some((item) =>
    (item.options ?? []).some((option) => option.recommended)
  )

  const toggleOption = (item: TopicBriefWaitingItem, optionId: string): void => {
    if (readOnly || submitting || Boolean(item.answeredAt)) return
    const isMulti = item.inputKind === 'multi_select'
    setSelectedByItem((prev) => {
      const current = prev[item.id] ?? []
      if (!isMulti) {
        return { ...prev, [item.id]: current[0] === optionId ? [] : [optionId] }
      }
      const next = current.includes(optionId)
        ? current.filter((id) => id !== optionId)
        : [...current, optionId]
      return { ...prev, [item.id]: next }
    })
  }

  const applyRecommended = (): void => {
    if (readOnly || submitting) return
    setSelectedByItem((prev) => {
      const next = { ...prev }
      for (const item of pendingChoiceItems) {
        const recommendedIds = (item.options ?? [])
          .filter((opt) => opt.recommended)
          .map((opt) => opt.id)
        if (recommendedIds.length === 0) continue
        next[item.id] = item.inputKind === 'multi_select'
          ? recommendedIds
          : [recommendedIds[0]!]
      }
      return next
    })
  }

  const answeredCount = pendingReplies.filter((item) => {
    const picked = selectedByItem[item.id] ?? []
    const note = notesByItem[item.id]?.trim() ?? ''
    return picked.length > 0 || note.length > 0
  }).length
  const canConfirm = !readOnly && !submitting && !blockedByBusy &&
    pendingReplies.length > 0 && answeredCount === pendingReplies.length

  const handleConfirm = async (): Promise<void> => {
    if (!canConfirm) return
    const payload: TopicBriefAnswerInput[] = pendingReplies.map((item) => {
      const picked = selectedByItem[item.id] ?? []
      const note = notesByItem[item.id]?.trim()
      return {
        id: item.id,
        ...(picked.length > 0 ? { selectedOptionIds: picked } : {}),
        ...(note ? { answer: note } : {})
      }
    })
    const result = await onSubmit(threadId, payload)
    if (result) {
      setSelectedByItem({})
      setNotesByItem({})
    }
  }

  const handleMarkHandled = async (item: TopicBriefWaitingItem): Promise<void> => {
    if (readOnly || submitting || blockedByBusy || item.answeredAt) return
    await onSubmit(threadId, [{ id: item.id, handled: true }])
  }

  if (allConfirmed) {
    return (
      <section
        data-inline-decision-card={group.groupId}
        data-inline-decision-state="confirmed"
        className="rounded-2xl border border-ds-border-muted bg-ds-card/70 px-4 py-3 text-[12.5px]"
      >
        <header className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-500" />
            <span className="font-semibold text-ds-ink">
              {t('inlineDecisionConfirmedTitle', { defaultValue: 'Decisions confirmed' })}
            </span>
            {taskSeq !== undefined ? (
              <button
                type="button"
                onClick={() => requestOpenProjectBoardPanel({ filterThreadId: threadId, highlightSeq: taskSeq })}
                className="rounded bg-accent/15 px-1.5 py-0.5 font-mono text-[11px] font-medium text-accent hover:bg-accent/25"
              >
                #{taskSeq}
              </button>
            ) : null}
          </div>
        </header>
        <ol className="mt-2.5 space-y-2">
          {group.items.map((item, idx) => {
            const optionById = new Map((item.options ?? []).map((opt) => [opt.id, opt]))
            const selectedIds = item.selectedOptionIds ?? []
            const selectedLabels = selectedIds
              .map((id) => optionById.get(id)?.label ?? id)
              .filter(Boolean)
            return (
              <li
                key={item.id}
                className="rounded-xl border border-ds-border-muted/80 bg-ds-main/40 px-3 py-2"
              >
                <div className="text-[12px] font-medium text-ds-muted">
                  {idx + 1}. {item.title}
                </div>
                <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                  {selectedLabels.length > 0 ? (
                    selectedLabels.map((label) => (
                      <span
                        key={label}
                        className="inline-flex items-center gap-1 rounded-lg bg-accent/12 px-2 py-0.5 text-[12px] font-medium text-accent"
                      >
                        <Check className="h-3 w-3 shrink-0" />
                        <span>{label}</span>
                      </span>
                    ))
                  ) : null}
                  {item.answer && (selectedLabels.length === 0 || item.answer !== selectedLabels.join('; ')) ? (
                    <span className="text-[12px] text-ds-ink">{item.answer}</span>
                  ) : null}
                </div>
              </li>
            )
          })}
        </ol>
      </section>
    )
  }

  return (
    <section
      data-inline-decision-card={group.groupId}
      data-inline-decision-state="pending"
      className="rounded-2xl border border-ds-border bg-ds-card px-4 py-3.5 text-[12.5px] shadow-xs"
    >
      <header className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-ds-border-muted">
        <div className="flex min-w-0 items-center gap-2">
          <ListChecks className="h-4 w-4 shrink-0 text-accent" />
          <h4 className="text-[13px] font-semibold text-ds-ink">
            {pendingChoiceItems.length > 0
              ? t('inlineDecisionTitle', { defaultValue: 'Confirm decisions' })
              : t('inlineWaitingTitle', { defaultValue: 'Waiting on you' })}
          </h4>
          {taskSeq !== undefined ? (
            <button
              type="button"
              onClick={() => requestOpenProjectBoardPanel({ filterThreadId: threadId, highlightSeq: taskSeq })}
              className="rounded bg-accent/15 px-1.5 py-0.5 font-mono text-[11px] font-medium text-accent hover:bg-accent/25"
            >
              #{taskSeq}
            </button>
          ) : null}
        </div>
        {hasAnyRecommended && !readOnly ? (
          <button
            type="button"
            disabled={submitting}
            onClick={applyRecommended}
            data-inline-decision-apply-recommended
            className="inline-flex h-7 items-center gap-1 rounded-lg bg-indigo-500/12 px-2.5 text-[11.5px] font-medium text-indigo-600 transition hover:bg-indigo-500/20 disabled:opacity-45 dark:text-indigo-300"
          >
            <Sparkles className="h-3 w-3" />
            <span>{t('inlineDecisionApplyRecommended', { defaultValue: 'Pick recommended' })}</span>
          </button>
        ) : null}
      </header>

      <div className="mt-3 space-y-4">
        {group.items.map((item, idx) => {
          const isMulti = item.inputKind === 'multi_select'
          const isAnswered = Boolean(item.answeredAt)
          const selected = isAnswered
            ? (item.selectedOptionIds ?? [])
            : (selectedByItem[item.id] ?? [])
          const note = isAnswered ? (item.answer ?? '') : (notesByItem[item.id] ?? '')
          return (
            <div key={item.id} data-inline-decision-item={item.id}
              ref={!readOnly && !isAnswered ? pendingRef : undefined}
              data-pending-decision={!readOnly && !isAnswered ? item.id : undefined}
              tabIndex={!readOnly && !isAnswered ? -1 : undefined}
              className="space-y-2 rounded-lg focus-visible:outline-accent">
              <div className="flex flex-wrap items-baseline gap-1.5">
                <span className="font-semibold text-ds-ink">
                  {idx + 1}. {item.title}
                </span>
                {isMulti ? (
                  <span className="rounded bg-ds-subtle px-1.5 py-0.5 text-[10.5px] font-medium text-ds-muted">
                    {t('inlineDecisionMultiHint', { defaultValue: 'Multi-select' })}
                  </span>
                ) : null}
              </div>
              {item.detail.trim() ? (
                <p className="text-[12px] leading-5 text-ds-muted">{item.detail}</p>
              ) : null}

              {!waitingItemHasOptions(item) && pendingReplies.includes(item) && !readOnly ? (
                <textarea
                  rows={2}
                  aria-label={item.title}
                  value={note}
                  maxLength={4000}
                  disabled={submitting}
                  onChange={e => setNotesByItem(prev => ({ ...prev, [item.id]: e.target.value }))}
                  placeholder={t('inlineDecisionReply')}
                  className="block w-full resize-y rounded-xl border border-ds-border-muted bg-ds-main px-3 py-2 text-[13px] text-ds-ink placeholder:text-ds-faint focus:border-accent focus:outline-none"
                />
              ) : null}
              {!waitingItemHasOptions(item) && !isAnswered && !item.questionId ? (
                <div className="flex flex-wrap items-center gap-2">
                  {waitingItemNeedsWorkspaceReview(item) ? (
                    <button
                      type="button"
                      data-inline-waiting-open-review={item.id}
                      disabled={readOnly}
                      onClick={() => requestOpenTaskWorkspaceReview({
                        threadId,
                        workspaceId: waitingItemWorkspaceId(item)
                      })}
                      className="inline-flex h-8 items-center rounded-lg bg-accent/12 px-3 text-[12px] font-medium text-accent hover:bg-accent/20 disabled:opacity-45"
                    >
                      {t('inlineWaitingOpenReview', { defaultValue: 'Open review' })}
                    </button>
                  ) : null}
                  {!readOnly ? (
                    <button
                      type="button"
                      data-inline-waiting-handled={item.id}
                      disabled={submitting || blockedByBusy || !!note.trim()}
                      onClick={() => void handleMarkHandled(item)}
                      className="inline-flex h-8 items-center rounded-lg px-2.5 text-[12px] font-medium text-ds-muted hover:bg-ds-hover hover:text-ds-ink disabled:opacity-45"
                    >
                      {t('inlineWaitingHandled', { defaultValue: "I've handled it" })}
                    </button>
                  ) : null}
                </div>
              ) : null}

              {waitingItemHasOptions(item) ? (
                <div className="space-y-1.5" role={isMulti ? 'group' : 'radiogroup'} aria-label={item.title}>
                  {(item.options ?? []).map((option) => {
                    const active = selected.includes(option.id)
                    return (
                      <button
                        key={option.id}
                        type="button"
                        role={isMulti ? 'checkbox' : 'radio'}
                        aria-checked={active}
                        disabled={readOnly || submitting || isAnswered}
                        data-inline-decision-option={`${item.id}:${option.id}`}
                        onClick={() => toggleOption(item, option.id)}
                        className={`flex w-full items-start gap-2.5 rounded-xl border px-3 py-2 text-left transition disabled:cursor-default ${
                          active
                            ? 'border-accent bg-accent/8 text-ds-ink'
                            : 'border-ds-border-muted bg-ds-main/40 text-ds-ink hover:border-ds-border hover:bg-ds-hover/60'
                        }`}
                      >
                        <span
                          className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center border transition ${
                            isMulti ? 'rounded' : 'rounded-full'
                          } ${
                            active
                              ? 'border-accent bg-accent text-white'
                              : 'border-ds-border bg-ds-card'
                          }`}
                        >
                          {active ? <Check className="h-2.5 w-2.5" strokeWidth={3} /> : null}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="flex flex-wrap items-center gap-1.5 font-medium leading-5">
                            <span>{option.label}</span>
                            {option.recommended ? (
                              <span className="rounded-full bg-indigo-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-indigo-600 dark:text-indigo-300">
                                {t('inlineDecisionRecommended', { defaultValue: 'Recommended' })}
                              </span>
                            ) : null}
                          </span>
                          {option.description?.trim() ? (
                            <span className="mt-0.5 block text-[11.5px] leading-4 text-ds-muted">
                              {option.description}
                            </span>
                          ) : null}
                        </span>
                      </button>
                    )
                  })}
                </div>
              ) : null}

              {waitingItemHasOptions(item) && item.allowOther !== false && !isAnswered && !readOnly ? (
                <input
                  type="text"
                  maxLength={4000}
                  aria-label={item.title}
                  value={note}
                  disabled={submitting}
                  onChange={(e) => setNotesByItem((prev) => ({ ...prev, [item.id]: e.target.value }))}
                  placeholder={t('inlineDecisionOtherPlaceholder', {
                    defaultValue: 'Add a note or custom preference (optional)…'
                  })}
                  className="w-full rounded-xl border border-ds-border-muted bg-ds-main px-3 py-1.5 text-[12px] text-ds-ink placeholder:text-ds-faint focus:border-accent focus:outline-none"
                />
              ) : null}
            </div>
          )
        })}
      </div>

      {!readOnly && (pendingReplies.length > 0 || submitError || blockedByBusy) ? (
        <footer className="mt-3.5 flex flex-wrap items-center justify-between gap-2 border-t border-ds-border-muted pt-2.5">
          <div className="min-w-0 text-[11.5px]">
            {submitError ? (
              <span className="text-red-600 dark:text-red-400">{submitError}</span>
            ) : blockedByBusy ? (
              <span className="text-ds-faint">
                {t('inlineDecisionWaitForTurn', { defaultValue: 'Waiting for reply to finish…' })}
              </span>
            ) : null}
          </div>
          {pendingReplies.length > 0 ? (
            <button
              type="button"
              disabled={!canConfirm}
              data-inline-decision-submit
              onClick={() => void handleConfirm()}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-accent px-3.5 text-[12px] font-semibold text-white transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-45"
            >
              <Send className="h-3.5 w-3.5" />
              <span>
                {submitting
                  ? t('inlineDecisionSubmitting', { defaultValue: 'Submitting…' })
                  : !pendingChoiceItems.length && pendingReplies.length === 1
                    ? t('inlineDecisionSend')
                    : t('inlineDecisionConfirmAction', {
                        selected: answeredCount,
                        total: pendingReplies.length,
                        defaultValue: `Confirm & continue (${answeredCount}/${pendingReplies.length})`
                      })}
              </span>
            </button>
          ) : null}
        </footer>
      ) : null}
    </section>
  )
}
