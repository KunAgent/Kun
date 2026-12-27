import type { DispatchRecord, QuestionRecord, TeamRecord, WorkerNotice } from '../contracts/ade.js'
import type { AgentDispatchIntent } from '../contracts/agent-dispatch-intents.js'

/** Dispatches that still count as unfinished work. */
const OPEN_DISPATCH_STATES: ReadonlySet<DispatchRecord['state']> = new Set([
  'pending',
  'delivering',
  'uncertain',
  'accepted'
])

/** Questions with no answer yet; escalated still waits on the user. */
const OPEN_QUESTION_STATES: ReadonlySet<QuestionRecord['state']> = new Set([
  'open',
  'escalated'
])

/** These facts ride the next message; they do not start a manager turn. */
export const QUIET_NOTICE_KINDS: ReadonlySet<WorkerNotice['kind']> = new Set([
  'worker_released', 'worker_detached', 'worker_taken_over', 'dispatch_cancelled'
])

/** Share the coordinator's exact handling proof. A verdict alone isn't an acknowledgement. */
export function handledCompletionNoticeIds(
  managerThreadId: string,
  pending: readonly WorkerNotice[],
  reads: ReadonlyMap<string, DispatchRecord | null>
): string[] {
  const handled: string[] = []
  for (const notice of pending) {
    if (notice.kind !== 'dispatch_completed' && notice.kind !== 'dispatch_failed') continue
    if (notice.teamId !== managerThreadId || !notice.dispatchId) continue
    const dispatch = reads.get(notice.dispatchId)
    if (!dispatch?.completionHandledAt) continue
    if (dispatch.teamId !== managerThreadId || dispatch.workerId !== notice.workerId) continue
    const terminal = notice.kind === 'dispatch_completed' ? 'completed' : 'failed'
    if (dispatch.state !== terminal) continue
    handled.push(notice.noticeId)
  }
  return handled
}

type ManagerWorkStores = {
  teams: { get(id: string, strict: boolean): Promise<TeamRecord | null> }
  dispatches: { list(id: string, strict: boolean): Promise<DispatchRecord[]> }
  questions: { listOpen(id: string, strict: boolean): Promise<unknown[]> }
  notices: { pending(id: string, strict: boolean): Promise<WorkerNotice[]> }
}
export type WorkerCard = Pick<AgentDispatchIntent, 'kind' | 'state'> &
  Partial<Pick<AgentDispatchIntent, 'takenOver' | 'cancellationRequested'>>
export type WorkerCards = { list(id: string): Promise<WorkerCard[]> }

/** Collaboration is a capability, not an owner. A dispatch card can precede the
 * team; after settlement its question, wake-up or review may still be pending. */
export async function hasManagerWork(stores: ManagerWorkStores | undefined, intents: WorkerCards | undefined,
  threadId: string, turnId: string, purpose: 'ownership' | 'continuation' = 'ownership') {
  const [cards, team] = await Promise.all([intents?.list(threadId) ?? [], stores?.teams.get(threadId, true)])
  if (cards.some(c => c.kind === 'worker' && !['completed', 'failed', 'cancelled'].includes(c.state) &&
    (purpose === 'ownership' || (!c.takenOver && !c.cancellationRequested)))) return true
  if (!team || !stores) return false
  const [dispatches, questions, notices] = await Promise.all([
    stores.dispatches.list(threadId, true), stores.questions.listOpen(threadId, true), stores.notices.pending(threadId, true)
  ])
  if (questions.length || dispatches.some(d => OPEN_DISPATCH_STATES.has(d.state) ||
    d.parentTurnId === turnId && d.workerReport && (!d.verdict || d.verdict.status === 'pending'))) return true
  // Watch ownership is conservative. Completion, however, must not wait forever
  // for a notice that cannot wake the manager or has already been handled.
  if (purpose === 'ownership' || !notices.length) return notices.length > 0
  const handled = new Set(handledCompletionNoticeIds(threadId, notices, new Map(dispatches.map(d => [d.dispatchId, d]))))
  return notices.some(n => !QUIET_NOTICE_KINDS.has(n.kind) && !handled.has(n.noticeId))
}

export type WorkerOpenWorkStores = {
  teams: { list(): Promise<TeamRecord[]> }
  dispatches: {
    listByWorker(teamId: string, workerId: string): Promise<DispatchRecord[]>
  }
  questions: {
    listByWorker(teamId: string, workerId: string): Promise<QuestionRecord[]>
  }
}

/**
 * Dormancy gate: does this worker still
 * have an unfinished dispatch or an unanswered question? Queried live from
 * the ADE stores instead of being mirrored into ActivityStore rows.
 */
export async function hasOpenWorkerWork(
  stores: WorkerOpenWorkStores,
  workerId: string
): Promise<boolean> {
  const teams = await stores.teams.list()
  const team = teams.find((t) => t.workers.some((w) => w.workerId === workerId))
  if (!team) return false
  const [dispatches, questions] = await Promise.all([
    stores.dispatches.listByWorker(team.teamId, workerId),
    stores.questions.listByWorker(team.teamId, workerId)
  ])
  return (
    dispatches.some((d) => OPEN_DISPATCH_STATES.has(d.state)) ||
    questions.some((q) => OPEN_QUESTION_STATES.has(q.state))
  )
}
