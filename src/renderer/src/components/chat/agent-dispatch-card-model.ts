import type { AdeDispatchRecord, AdeQuestionRecord } from '@shared/ade-teams'
import type { ActivityRow } from '@shared/activity-row'
import type {
  AgentDispatchAssignmentRoute,
  AgentDispatchAssignmentView,
  AgentDispatchIntentView
} from '@shared/agent-dispatch'
import type { WorkbenchModel } from '../rooms/workbench-agent-selection'

/** Card-level phase: which header badge, controls and worker rows apply. */
export type DispatchPhase =
  | 'waiting' | 'paused' | 'reviewing' | 'active' | 'review' | 'completed' | 'failed' | 'cancelled'

export function dispatchPhase(state: AgentDispatchIntentView['state']): DispatchPhase {
  switch (state) {
    case 'pending_confirmation': case 'countdown': return 'waiting'
    case 'paused': return 'paused'
    case 'reviewing': return 'reviewing'
    case 'awaiting_parent': return 'review'
    case 'completed': case 'failed': case 'cancelled': return state
    default: return 'active'
  }
}

/** Route choices stay open until the card is admitted; a review in flight must settle first. */
export function dispatchRoutesEditable(intent: AgentDispatchIntentView): boolean {
  return ['pending_confirmation', 'countdown', 'paused'].includes(intent.state)
}

/**
 * One row per worker. Cards written before per-worker routes existed carry
 * only the joined batch title; split it when it lines up with the workers.
 */
export function dispatchAssignments(intent: AgentDispatchIntentView, dispatches: readonly AdeDispatchRecord[] = []): AgentDispatchAssignmentView[] {
  const recommendation = intent.recommendation
  if (recommendation.assignments?.length) return recommendation.assignments
  const route = { agentId: recommendation.agentId,
    ...(recommendation.agentName ? { agentName: recommendation.agentName } : {}),
    ...(recommendation.model ? { model: recommendation.model } : {}) }
  const workers = intent.target?.workerIds?.length ?? 0
  const labels = recommendation.title.split(' / ').map((label) => label.trim())
  if (workers > 1 && labels.length === workers && labels.every(Boolean)) {
    return labels.map((label) => ({ ...route, label: label.slice(0, 64) }))
  }
  if (workers > 1) return intent.target!.workerIds!.map((workerId, index) => ({ ...route,
    label: dispatches.find((entry) => entry.dispatchId === intent.target?.dispatchIds?.[index] && entry.workerId === workerId)?.title ?? workerId }))
  return [{ ...route, label: recommendation.title.slice(0, 64) }]
}

export function assignmentRoute(assignment: AgentDispatchAssignmentRoute): AgentDispatchAssignmentRoute {
  return { agentId: assignment.agentId, ...(assignment.profileId ? { profileId: assignment.profileId } : {}),
    ...(assignment.model ? { model: assignment.model } : {}),
    ...(assignment.reasoningEffort ? { reasoningEffort: assignment.reasoningEffort } : {}),
    ...(assignment.providerId ? { providerId: assignment.providerId } : {}),
    ...(assignment.credentialMode ? { credentialMode: assignment.credentialMode } : {}) }
}

/** The `update` body names every worker's route in card order. */
export function replaceAssignmentRoute(assignments: readonly AgentDispatchAssignmentRoute[], index: number,
  next: AgentDispatchAssignmentRoute): AgentDispatchAssignmentRoute[] {
  return assignments.map((assignment, position) => assignmentRoute(position === index ? next : assignment))
}

export function sameAssignmentRoute(left: AgentDispatchAssignmentRoute, right: AgentDispatchAssignmentRoute): boolean {
  return left.agentId === right.agentId && (left.profileId ?? '') === (right.profileId ?? '') &&
    (left.model ?? '') === (right.model ?? '') && (left.reasoningEffort ?? '') === (right.reasoningEffort ?? '') &&
    (left.providerId ?? '') === (right.providerId ?? '') && (left.credentialMode ?? '') === (right.credentialMode ?? '')
}

/** The room task picker helpers speak WorkbenchModel; dispatch routes map onto it 1:1. */
export function workbenchModelFromRoute(route: AgentDispatchAssignmentRoute): WorkbenchModel {
  return { harnessId: route.agentId as WorkbenchModel['harnessId'], model: route.model ?? '',
    ...(route.providerId ? { providerId: route.providerId } : {}),
    ...(route.credentialMode ? { credentialMode: route.credentialMode } : {}) }
}

/** A route switch keeps the role the user (or the Agent) picked for this worker. */
export function withRouteRole(next: AgentDispatchAssignmentRoute, current: AgentDispatchAssignmentRoute): AgentDispatchAssignmentRoute {
  return current.profileId ? { ...next, profileId: current.profileId } : next
}

/** Pick a roster role: a role bound to an engine also moves the route onto that engine. */
export function routeForRole(current: AgentDispatchAssignmentRoute, role: {
  id: string
  engine: { kind: 'lane-default' } | { kind: 'bound'; harnessId: string; credentialMode: AgentDispatchAssignmentRoute['credentialMode']; model?: string; providerId?: string }
} | undefined): AgentDispatchAssignmentRoute {
  const { profileId: _previous, ...base } = current
  if (!role) return base
  if (role.engine.kind !== 'bound') return { ...base, profileId: role.id }
  return { agentId: role.engine.harnessId, profileId: role.id,
    ...(role.engine.model ? { model: role.engine.model } : {}),
    ...(role.engine.providerId ? { providerId: role.engine.providerId } : {}),
    ...(role.engine.credentialMode ? { credentialMode: role.engine.credentialMode } : {}) }
}

export function routeFromWorkbenchModel(model: WorkbenchModel): AgentDispatchAssignmentRoute {
  return { agentId: model.harnessId || 'kun', ...(model.model ? { model: model.model } : {}),
    ...(model.providerId ? { providerId: model.providerId } : {}),
    ...(model.credentialMode ? { credentialMode: model.credentialMode } : {}) }
}

/**
 * Remaining share of the no-response window. The host stamps `updatedAt` in the
 * same write that sets the deadline, so their gap is the full window.
 */
export function dispatchCountdown(intent: AgentDispatchIntentView, now: number):
  { remainingMs: number; fraction: number } | null {
  if (intent.state !== 'countdown' || !intent.deadline) return null
  const deadline = Date.parse(intent.deadline)
  const total = Math.max(1_000, deadline - Date.parse(intent.updatedAt))
  const remainingMs = Math.max(0, deadline - now)
  return { remainingMs, fraction: Math.min(1, remainingMs / total) }
}

export function formatDispatchClock(ms: number): string {
  const seconds = Math.max(0, Math.ceil(ms / 1000))
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
}

export type DispatchReviewState = 'awaiting_review' | 'needs_changes' | 'rejected' | 'passed' | 'waived'

export function completedReview(dispatch: AdeDispatchRecord): DispatchReviewState {
  const status = dispatch.verdict?.status
  return !status || status === 'pending' ? 'awaiting_review' : status
}

export function originalDispatch(intent: AgentDispatchIntentView, index: number,
  dispatches: readonly AdeDispatchRecord[]): AdeDispatchRecord | undefined {
  return dispatches.find((entry) => entry.dispatchId === intent.target?.dispatchIds?.[index] &&
    entry.workerId === intent.target?.workerIds?.[index])
}

export type WorkerExecutionState = 'pending' | 'working' | 'waiting' | 'done' | 'failed' | 'cancelled' | 'unknown' | 'refused' | 'skipped'
export type WorkerProgressState = WorkerExecutionState | 'partial' | 'incomplete' | 'checks_failed' | 'rejected'
export type WorkerProgress = {
  workerId?: string
  /** Visible outcome, distinct from both the execution clock and the acceptance verdict. */
  state: WorkerProgressState
  executionState: WorkerExecutionState
  detail?: string
  activityAt?: string
  tool?: string
  note?: string
  summary?: string
  startedAt?: string
  finishedAt?: string
  reportOutcome?: 'succeeded' | 'partial' | 'failed'
  waitingReason?: ActivityRow['waitingReason']
}

/** A routine parent review isn't a request for the user to intervene. Never parse free-form notes. */
function completedResult(record: AdeDispatchRecord): Pick<WorkerProgress, 'state' | 'detail'> {
  const { workerReport: report, verdict } = record
  if (report?.outcome === 'failed' || record.outcome === 'failed' || record.failureReason?.trim()) {
    return { state: 'failed', detail: record.failureReason?.trim() }
  }
  if (verdict?.status === 'rejected') return { state: 'rejected', detail: verdict.notes }
  const failed = verdict?.checks?.find(check => check.status === 'failed') ?? report?.checks?.find(check => check.status === 'failed')
  if (failed) return { state: 'checks_failed', detail: failed.name }
  if (report?.outcome === 'partial') return { state: 'partial' }
  if (verdict?.status === 'needs_changes') {
    const output = report?.summary.trim() || record.resultExcerpt?.trim()
    if (!output || verdict.decidedBy === 'user' || verdict.decidedBy === 'reviewer') {
      return { state: 'incomplete', detail: verdict.notes }
    }
  }
  return { state: 'done' }
}

function fallbackProgress(intent: AgentDispatchIntentView): WorkerExecutionState {
  if (['pending_confirmation', 'countdown', 'paused', 'reviewing', 'queued', 'starting'].includes(intent.state)) return 'pending'
  if (intent.state === 'cancelled') return 'cancelled'
  return 'unknown'
}

/** A card follows its dispatch, never the worker's subsequent assignment. */
export function workerProgress(intent: AgentDispatchIntentView, index: number,
  rows: Readonly<Record<string, ActivityRow>>, dispatches: readonly AdeDispatchRecord[] = [],
  questions: readonly AdeQuestionRecord[] = []): WorkerProgress {
  const workerId = intent.target?.workerIds?.[index]
  const original = originalDispatch(intent, index, dispatches)
  const fallback = fallbackProgress(intent)
  if (!original) return {
    ...(workerId && !intent.target?.dispatchIds?.[index] ? { workerId } : {}),
    state: fallback, executionState: fallback
  }
  return dispatchProgress(original, rows, questions)
}

/** Shared by the dispatch card and the timeline, including question and verdict precedence. */
export function dispatchProgress(original: AdeDispatchRecord, rows: Readonly<Record<string, ActivityRow>>,
  questions: readonly AdeQuestionRecord[] = []): WorkerProgress {
  const { workerId } = original
  const summary = original.workerReport?.summary?.trim() || original.resultExcerpt?.trim() || original.failureReason?.trim() || undefined
  const base = {
    ...(workerId && !original.prelaunchDisposition ? { workerId } : {}),
    ...(summary ? { summary } : {}),
    ...(original.startedAt ? { startedAt: original.startedAt } : {}),
    ...(original.finishedAt ? { finishedAt: original.finishedAt } : {}),
    ...(original.workerReport ? { reportOutcome: original.workerReport.outcome } : {})
  }
  if (original.prelaunchDisposition) return { ...base, state: original.prelaunchDisposition, executionState: original.prelaunchDisposition }
  if (original.state === 'completed') return { ...base, ...completedResult(original), executionState: 'done' }
  if (original.state === 'failed' || original.state === 'cancelled') return { ...base, state: original.state, executionState: original.state }
  if (original.state === 'uncertain') return { ...base, state: 'unknown', executionState: 'unknown' }
  if (original.state !== 'accepted') return { ...base, state: 'pending', executionState: 'pending' }
  const activity = workerId ? rows[workerId] ?? Object.values(rows).find((entry) => entry.unitId === workerId || entry.threadId === workerId) : undefined
  // An unbound/restored activity row is not evidence of this dispatch's execution.
  const row = activity && original.turnId && activity.turnId === original.turnId && !activity.restoredUnconfirmed ? activity : undefined
  const state = row?.state === 'waiting' ? 'waiting' : original.startedAt || row?.state === 'working' ? 'working' : 'pending'
  // The question and activity streams may arrive in either order. Show the actual question
  // instead of the ask_manager tool name, without displacing an approval or input prompt.
  if (state !== 'waiting' || !row?.waitingReason || row.waitingReason === 'question') {
    const question = questions.find(q => q.workerId === workerId && q.dispatchId === original.dispatchId &&
      (q.state === 'open' || q.state === 'escalated') && q.question.trim())
    if (question) return { ...base, state: 'waiting', executionState: state, waitingReason: 'question', detail: question.question }
  }
  const detail = row?.currentTool || row?.progressNote || undefined
  const note = state === 'working' && row?.progressNote && row.progressNote !== detail ? row.progressNote : undefined
  return { ...base, state, executionState: state, ...(note ? { note } : {}),
    ...(state === 'working' && row?.currentTool ? { tool: row.currentTool } : {}),
    ...(detail ? { detail, activityAt: row?.updatedAt } : {}),
    ...(state === 'waiting' && row?.waitingReason ? { waitingReason: row.waitingReason } : {}) }
}

type RollupState = WorkerExecutionState | 'incomplete'

export function dispatchRollup(progresses: readonly WorkerProgress[]): Record<RollupState, number> {
  const counts: Record<RollupState, number> = { pending: 0, working: 0, waiting: 0, done: 0, incomplete: 0, failed: 0, cancelled: 0, unknown: 0, refused: 0, skipped: 0 }
  for (const { state } of progresses) {
    const key = state === 'partial' || state === 'checks_failed' || state === 'rejected' ? 'incomplete' : state
    counts[key] += 1
  }
  return counts
}

/** Missing historical boundaries stay unknown; review writes never extend execution. */
export function workerElapsed(progress: WorkerProgress, now: number): number | null {
  const start = Date.parse(progress.startedAt ?? '')
  const end = progress.finishedAt ? Date.parse(progress.finishedAt)
    : ['working', 'waiting'].includes(progress.executionState) ? now : NaN
  return Number.isFinite(start) && Number.isFinite(end) && end >= start ? end - start : null
}

export function dispatchGroupElapsed(progresses: readonly WorkerProgress[], now: number): number | null {
  const executed = progresses.filter((progress) => !['refused', 'skipped'].includes(progress.executionState) &&
    !(progress.executionState === 'cancelled' && !progress.startedAt))
  const timed = executed.filter((progress) => workerElapsed(progress, now) !== null)
  if (!timed.length || timed.length !== executed.length) return null
  const starts = timed.map((progress) => Date.parse(progress.startedAt!))
  const ends = timed.map((progress) => progress.finishedAt ? Date.parse(progress.finishedAt) : now)
  return Math.max(0, Math.max(...ends) - Math.min(...starts))
}
