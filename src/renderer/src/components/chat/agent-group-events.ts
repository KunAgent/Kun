import type { AdeDispatchRecord, AdeQuestionRecord } from '@shared/ade-teams'
import type { AgentDispatchIntentView } from '@shared/agent-dispatch'
import { originalDispatch, type WorkerProgress } from './agent-dispatch-card-model'

export type AgentGroupEvent = {
  id: string
  memberIndex: number
  kind: 'assignment' | 'question' | 'reply' | 'userReply' | 'report' | 'failure' | 'progress'
  text: string
  at: number
  fromUser?: boolean
}

const order = { assignment: 0, question: 1, reply: 2, userReply: 2, progress: 3, report: 4, failure: 4 }

/** A team overview can include later tasks and questions for the same worker. */
export function dispatchGroupEvents(intent: AgentDispatchIntentView, dispatches: readonly AdeDispatchRecord[],
  questions: readonly AdeQuestionRecord[], progresses: readonly WorkerProgress[] = []): AgentGroupEvent[] {
  const events: AgentGroupEvent[] = []
  intent.target?.workerIds?.forEach((workerId, memberIndex) => {
    const dispatch = originalDispatch(intent, memberIndex, dispatches)
    if (!workerId || !dispatch?.dispatchId || dispatch.prelaunchDisposition) return
    const { dispatchId, state, workerReport, resultExcerpt, startedAt, finishedAt } = dispatch
    // A failed delivery or cancellation before launch isn't a conversation.
    if (state === 'failed' || state === 'cancelled') {
      if (!startedAt && !dispatch.turnId && !workerReport && !resultExcerpt?.trim()) return
    } else if (state !== 'accepted' && state !== 'completed') return

    const add = (kind: AgentGroupEvent['kind'], value?: string, time?: string, questionId?: string, fromUser = false) => {
      const text = value?.trim()
      if (!text) return
      const id = JSON.stringify([workerId, dispatchId, kind, questionId])
      events.push({ id, memberIndex, kind, text, at: Date.parse(time ?? '') || 0, fromUser })
    }
    add('assignment', dispatch.title, dispatch.createdAt || startedAt)
    const progress = progresses[memberIndex]
    if (progress?.state === 'working') add('progress', progress.detail, progress.activityAt || dispatch.updatedAt)
    for (const q of questions) {
      if (q.workerId !== workerId || q.dispatchId !== dispatchId || !q.questionId) continue
      add('question', q.question, q.createdAt, q.questionId, q.answeredBy === 'user' || q.state === 'escalated')
      if (q.state !== 'answered') continue
      if (q.answeredBy === 'manager') add('reply', q.answer, q.updatedAt, q.questionId)
      if (q.answeredBy === 'user') add('userReply', q.answer, q.updatedAt, q.questionId, true)
    }
    const report = workerReport?.summary?.trim() || resultExcerpt?.trim()
    add('report', report, workerReport?.submittedAt || finishedAt)
    if (dispatch.failureReason?.trim() !== report) add('failure', dispatch.failureReason, finishedAt)
  })
  return events.sort((a, b) => b.at - a.at || order[b.kind] - order[a.kind])
}
