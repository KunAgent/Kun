import {
  TOPIC_BRIEF_MAX_ANSWER_CHARS,
  TOPIC_BRIEF_MAX_COMPLETED_ITEMS,
  TOPIC_BRIEF_MAX_WAITING_ITEMS,
  type AnswerTopicBriefItem,
  type PatchTopicBriefRequest,
  type TopicBriefCompletedInput,
  type TopicBriefDocument,
  type TopicBriefWaitingItem,
  type TopicBriefWaitingUpsert
} from '../contracts/topic-brief.js'
import type { IdGenerator } from '../ports/id-generator.js'
import type { ThreadStore } from '../ports/thread-store.js'
import type { ThreadService } from './thread-service.js'
import type { FileTopicBriefStore } from '../adapters/file/file-topic-brief-store.js'
import { waitingItemMatchesWorkspace } from './topic-brief-workspace-waiting.js'

export type TopicBriefServiceOptions = {
  store: FileTopicBriefStore
  threadStore: Pick<ThreadStore, 'get'>
  threadService?: Pick<ThreadService, 'update'>
  ids: IdGenerator
  nowIso: () => string
}

export class TopicBriefService {
  constructor(private readonly options: TopicBriefServiceOptions) {}

  peekCached(threadId: string): TopicBriefDocument | undefined {
    return this.options.store.peekCached(threadId)
  }

  async get(threadId: string): Promise<TopicBriefDocument> {
    return this.options.store.read(threadId)
  }

  async isAutopilot(threadId: string): Promise<boolean> {
    const brief = await this.options.store.read(threadId).catch(() => null)
    return brief?.autopilot === true
  }

  async patch(threadId: string, request: PatchTopicBriefRequest): Promise<TopicBriefDocument> {
    const now = this.options.nowIso()
    const updated = await this.options.store.mutate(
      threadId,
      (current) => {
        if (request.autopilot !== undefined) current.autopilot = request.autopilot
        if (request.goal !== undefined) current.goal = request.goal
        if (request.progress !== undefined) current.progress = request.progress
        if (request.next !== undefined) current.next = request.next
        if (request.resolveWaitingIds?.length) {
          const resolvedSet = new Set(request.resolveWaitingIds)
          current.waitingOnYou = current.waitingOnYou.map((item) =>
            resolvedSet.has(item.id) && !item.answeredAt
              ? { ...item, answeredAt: now }
              : item
          )
        }
        if (request.upsertWaiting?.length) {
          current.waitingOnYou = mergeWaitingItems(
            current.waitingOnYou,
            request.upsertWaiting,
            () => this.options.ids.next('tbw'),
            now
          )
        }
        if (request.recordCompleted?.length) {
          current.recentCompleted = prependCompletedItems(
            current.recentCompleted,
            request.recordCompleted,
            () => this.options.ids.next('tbc'),
            now
          )
        }
        return current
      },
      request.expectedRevision
    )

    if (request.autopilot === true) {
      await this.ensureCollaborationEnabledWhenIdle(threadId)
    }
    return updated
  }

  /**
   * Ensures persistent collaboration is enabled on the thread so manager
   * dispatch tools are advertised. If a turn is currently running, the
   * phase-end observer applies it as soon as the turn settles.
   */
  async ensureCollaborationEnabledWhenIdle(threadId: string): Promise<void> {
    if (!this.options.threadService) return
    const thread = await this.options.threadStore.get(threadId).catch(() => null)
    if (!thread || thread.collaboration?.enabled === true) return
    if (thread.status === 'running' || thread.turns.some((t) => t.status === 'running')) return
    await this.options.threadService.update(threadId, {
      collaboration: { enabled: true }
    }).catch(() => undefined)
  }

  async recordDispatch(
    threadId: string,
    input: {
      title: string
      userIntent?: string
      taskSeq?: number
      dispatchIntentId?: string
    }
  ): Promise<void> {
    await this.options.store.mutate(threadId, (current) => {
      if (!current.goal.trim() && input.userIntent?.trim()) {
        current.goal = input.userIntent.replace(/\s+/g, ' ').trim().slice(0, 400)
      }
      const seqLabel = input.taskSeq ? `#${input.taskSeq} ` : ''
      current.progress = `${seqLabel}${input.title}`.slice(0, 4_000)
      return current
    })
  }

  async recordCompleted(
    threadId: string,
    input: TopicBriefCompletedInput & { clearWaitingForIntentId?: string; clearWaitingForWorkerId?: string }
  ): Promise<void> {
    const now = this.options.nowIso()
    await this.options.store.mutate(threadId, (current) => {
      current.recentCompleted = prependCompletedItems(
        current.recentCompleted,
        [input],
        () => this.options.ids.next('tbc'),
        now
      )
      if (input.clearWaitingForIntentId || input.clearWaitingForWorkerId) {
        current.waitingOnYou = current.waitingOnYou.map((item) => {
          if (item.answeredAt) return item
          const matchesIntent = Boolean(
            input.clearWaitingForIntentId && item.dispatchIntentId === input.clearWaitingForIntentId
          )
          const matchesWorker = Boolean(
            input.clearWaitingForWorkerId && item.workerId === input.clearWaitingForWorkerId
          )
          return matchesIntent || matchesWorker ? { ...item, answeredAt: now } : item
        })
      }
      const seqLabel = input.taskSeq ? `#${input.taskSeq} ` : ''
      current.progress = `${seqLabel}${input.title}${input.integrated ? ' (integrated)' : ' (completed)'}`.slice(0, 4_000)
      return current
    })
  }

  async resolveWaitingForWorkspace(
    threadId: string,
    record: { workspaceId: string; label?: string; unitId?: string },
    answer: string
  ): Promise<{ brief: TopicBriefDocument; resolvedItems: TopicBriefWaitingItem[] }> {
    const brief = await this.get(threadId)
    const matches = brief.waitingOnYou.filter((item) => waitingItemMatchesWorkspace(item, {
      workspaceId: record.workspaceId,
      label: record.label,
      unitId: record.unitId
    }))
    if (matches.length === 0) return { brief, resolvedItems: [] }
    return this.answerWaiting(threadId, matches.map((item) => ({
      id: item.id,
      handled: true,
      answer
    })))
  }

  async answerWaiting(
    threadId: string,
    answers: readonly AnswerTopicBriefItem[]
  ): Promise<{ brief: TopicBriefDocument; resolvedItems: TopicBriefWaitingItem[] }> {
    const now = this.options.nowIso()
    const byId = new Map(answers.map((entry) => [entry.id, entry]))
    const resolvedItems: TopicBriefWaitingItem[] = []
    const brief = await this.options.store.mutate(threadId, (current) => {
      current.waitingOnYou = current.waitingOnYou.map((item) => {
        const match = byId.get(item.id)
        if (!match || item.answeredAt) return item
        const resolved = resolveWaitingAnswer(item, match)
        const updated: TopicBriefWaitingItem = {
          ...item,
          answeredAt: now,
          ...(resolved.selectedOptionIds?.length ? { selectedOptionIds: resolved.selectedOptionIds } : {}),
          ...(resolved.answer ? { answer: resolved.answer } : {})
        }
        resolvedItems.push(updated)
        return updated
      })
      return current
    })
    return { brief, resolvedItems }
  }

  async recordAutoCompaction(threadId: string, turnId: string): Promise<TopicBriefDocument> {
    return this.options.store.mutate(threadId, (current) => {
      current.compactionCount += 1
      current.lastAutoCompactedTurnId = turnId
      return current
    })
  }

  async delete(threadId: string): Promise<void> {
    await this.options.store.delete(threadId)
  }
}

function resolveWaitingAnswer(
  item: TopicBriefWaitingItem,
  entry: AnswerTopicBriefItem
): { selectedOptionIds?: string[]; answer?: string } {
  const note = entry.answer?.trim()
  const rawSelected = entry.selectedOptionIds?.length
    ? [...new Set(entry.selectedOptionIds.map((id) => id.trim()).filter(Boolean))]
    : []
  const optionById = new Map((item.options ?? []).map((opt) => [opt.id, opt]))
  const validSelected = optionById.size > 0
    ? rawSelected.filter((id) => optionById.has(id))
    : rawSelected
  const effectiveKind = item.inputKind ?? (item.options?.length ? 'single_select' : 'text')
  const selectedOptionIds = effectiveKind === 'single_select'
    ? validSelected.slice(0, 1)
    : validSelected

  if (selectedOptionIds.length === 0) {
    return note ? { answer: note.slice(0, TOPIC_BRIEF_MAX_ANSWER_CHARS) } : {}
  }

  const labels = selectedOptionIds.map((id) => {
    const option = optionById.get(id)
    return option ? option.label : id
  })
  const selectedText = labels.join('; ')
  const combined = note ? `${selectedText} — ${note}` : selectedText
  return {
    selectedOptionIds,
    answer: combined.slice(0, TOPIC_BRIEF_MAX_ANSWER_CHARS)
  }
}

function mergeWaitingItems(
  existing: readonly TopicBriefWaitingItem[],
  upserts: readonly TopicBriefWaitingUpsert[],
  nextId: () => string,
  now: string
): TopicBriefWaitingItem[] {
  const list = [...existing]
  const added: TopicBriefWaitingItem[] = []
  for (const item of upserts) {
    const normalizedInputKind = item.inputKind ?? (item.options?.length ? 'single_select' : undefined)
    const index = list.findIndex((candidate) =>
      (item.id && candidate.id === item.id) ||
      (!candidate.answeredAt && item.questionId && candidate.questionId === item.questionId) ||
      (!candidate.answeredAt && item.workspaceId && candidate.workspaceId === item.workspaceId) ||
      (!candidate.answeredAt && item.dispatchIntentId && candidate.dispatchIntentId === item.dispatchIntentId && candidate.title === item.title)
    )
    if (index >= 0) {
      const prev = list[index]!
      list[index] = {
        ...prev,
        title: item.title,
        detail: item.detail ?? prev.detail,
        ...(item.groupId !== undefined ? { groupId: item.groupId } : {}),
        ...(item.sourceTurnId !== undefined ? { sourceTurnId: item.sourceTurnId } : {}),
        ...(normalizedInputKind !== undefined ? { inputKind: normalizedInputKind } : {}),
        ...(item.options !== undefined ? { options: item.options } : {}),
        ...(item.allowOther !== undefined ? { allowOther: item.allowOther } : {}),
        ...(item.taskSeq !== undefined ? { taskSeq: item.taskSeq } : {}),
        ...(item.dispatchIntentId ? { dispatchIntentId: item.dispatchIntentId } : {}),
        ...(item.workerId ? { workerId: item.workerId } : {}),
        ...(item.questionId ? { questionId: item.questionId } : {}),
        ...(item.workspaceId ? { workspaceId: item.workspaceId } : {}),
        selectedOptionIds: undefined,
        answeredAt: undefined,
        answer: undefined
      }
    } else {
      added.push({
        id: item.id ?? nextId(),
        title: item.title,
        detail: item.detail ?? '',
        ...(item.groupId ? { groupId: item.groupId } : {}),
        ...(item.sourceTurnId ? { sourceTurnId: item.sourceTurnId } : {}),
        ...(normalizedInputKind ? { inputKind: normalizedInputKind } : {}),
        ...(item.options?.length ? { options: item.options } : {}),
        ...(item.allowOther !== undefined ? { allowOther: item.allowOther } : {}),
        ...(item.taskSeq !== undefined ? { taskSeq: item.taskSeq } : {}),
        ...(item.dispatchIntentId ? { dispatchIntentId: item.dispatchIntentId } : {}),
        ...(item.workerId ? { workerId: item.workerId } : {}),
        ...(item.questionId ? { questionId: item.questionId } : {}),
        ...(item.workspaceId ? { workspaceId: item.workspaceId } : {}),
        createdAt: now
      })
    }
  }
  if (added.length > 0) {
    list.unshift(...added)
  }
  const active = list.filter((item) => !item.answeredAt)
  const answered = list.filter((item) => Boolean(item.answeredAt))
  return [...active, ...answered].slice(0, TOPIC_BRIEF_MAX_WAITING_ITEMS)
}

function prependCompletedItems(
  existing: readonly TopicBriefDocument['recentCompleted'][number][],
  additions: readonly TopicBriefCompletedInput[],
  nextId: () => string,
  now: string
): TopicBriefDocument['recentCompleted'] {
  const next = [...existing]
  for (const entry of additions) {
    const dedupeIndex = entry.dispatchIntentId
      ? next.findIndex((c) => c.dispatchIntentId === entry.dispatchIntentId)
      : -1
    const record = {
      id: entry.id ?? (dedupeIndex >= 0 ? next[dedupeIndex]!.id : nextId()),
      title: entry.title,
      summary: entry.summary ?? '',
      ...(entry.taskSeq !== undefined ? { taskSeq: entry.taskSeq } : {}),
      ...(entry.dispatchIntentId ? { dispatchIntentId: entry.dispatchIntentId } : {}),
      integrated: entry.integrated ?? false,
      completedAt: now
    }
    if (dedupeIndex >= 0) next.splice(dedupeIndex, 1)
    next.unshift(record)
  }
  return next.slice(0, TOPIC_BRIEF_MAX_COMPLETED_ITEMS)
}
