import type { RuntimeEvent, TurnLifecycleEvent } from '../contracts/events.js'
import type { TurnItem } from '../contracts/items.js'
import type {
  ApprovalPolicy,
  ApprovalReviewer,
  SandboxMode
} from '../contracts/policy.js'
import type { UsageSnapshot } from '../contracts/usage.js'
import { emptyUsageSnapshot } from '../contracts/usage.js'
import { addUsage } from './usage.js'

export type EventSourcedTurnStatus = 'unknown' | 'queued' | 'running' | 'completed' | 'failed' | 'aborted'

export type EventSourcedTurnProjection = {
  id: string
  threadId: string
  status: EventSourcedTurnStatus
  startedAt?: string
  finishedAt?: string
  approvalPolicy?: ApprovalPolicy
  sandboxMode?: SandboxMode
  approvalReviewer?: ApprovalReviewer
  steering: string[]
  itemIds: string[]
}

export type EventSourcedChildRunProjection = {
  childId: string
  parentThreadId: string
  parentTurnId: string
  label?: string
  status: 'queued' | 'running' | 'completed' | 'failed' | 'aborted'
  seq: number
  updatedAt: string
  text?: string
  /** Observability metrics carried on the child lifecycle events. */
  model?: string
  profile?: string
  profileName?: string
  toolPolicy?: 'readOnly' | 'inherit'
  prefixReused?: boolean
  inheritedHistoryItems?: number
  toolInvocations?: number
  attemptStartedAt?: string
  attemptDurationMs?: number
  durationMs?: number
  queuedMs?: number
  totalTokens?: number
  cacheHitRate?: number | null
  costUsd?: number
  costCny?: number
}

export type EventSourcedRuntimeProjection = {
  threadId: string
  lastSeq: number
  startedAt?: string
  updatedAt?: string
  title?: string
  threadStatus?: string
  turns: EventSourcedTurnProjection[]
  items: TurnItem[]
  usage: UsageSnapshot
  childRuns: EventSourcedChildRunProjection[]
  approvalReviews: EventSourcedApprovalReviewProjection[]
  compactions: Array<{
    itemId?: string
    turnId?: string
    summary?: string
    replacedTokens?: number
    pinnedConstraints?: string[]
    sourceDigest?: string
    digestMarker?: string
    sourceItemIds?: string[]
  }>
	  toolCatalog?: {
	    fingerprint: string
	    toolCount: number
	    changeKind?: 'additive' | 'breaking'
	    toolNames?: string[]
	    message?: string
  }
  errors: Array<{
    seq: number
    turnId?: string
    itemId?: string
    message: string
    code?: string
    details?: unknown
    severity?: 'info' | 'warning' | 'error'
  }>
}

export type EventSourcedApprovalReviewProjection = {
  reviewId: string
  approvalId: string
  turnId?: string
  toolName: string
  reviewer: 'agent'
  status: 'in-progress' | 'approved' | 'denied' | 'timed-out' | 'failed-closed' | 'aborted'
  summary: string
  action?: Extract<RuntimeEvent, { kind: 'approval_review_started' }>['action']
  decision?: 'allow' | 'deny'
  riskLevel?: 'low' | 'medium' | 'high' | 'critical'
  rationale?: string
  startedAt?: string
  finishedAt?: string
}

type MutableProjection = EventSourcedRuntimeProjection & {
  turns: EventSourcedTurnProjection[]
  items: TurnItem[]
  childRuns: EventSourcedChildRunProjection[]
  approvalReviews: EventSourcedApprovalReviewProjection[]
  errors: EventSourcedRuntimeProjection['errors']
  compactions: EventSourcedRuntimeProjection['compactions']
}

export function createRuntimeEventProjection(threadId = ''): EventSourcedRuntimeProjection {
  return {
    threadId,
    lastSeq: 0,
    turns: [],
    items: [],
    usage: emptyUsageSnapshot(),
    childRuns: [],
    approvalReviews: [],
    compactions: [],
    errors: []
  }
}

export function replayRuntimeEvents(
  events: readonly RuntimeEvent[],
  initial: EventSourcedRuntimeProjection = createRuntimeEventProjection(events[0]?.threadId ?? '')
): EventSourcedRuntimeProjection {
  return [...events]
    .sort((a, b) => a.seq - b.seq)
    .reduce((projection, event) => applyRuntimeEvent(projection, event), initial)
}

export function applyRuntimeEvent(
  projection: EventSourcedRuntimeProjection,
  event: RuntimeEvent
): EventSourcedRuntimeProjection {
  if (event.seq <= projection.lastSeq) return projection
  const next: MutableProjection = cloneProjection(projection)
  next.threadId ||= event.threadId
  next.lastSeq = event.seq
  next.updatedAt = event.timestamp

  switch (event.kind) {
    case 'thread_created':
    case 'thread_updated':
      if (event.title) next.title = event.title
      if (event.status) next.threadStatus = event.status
      if (event.kind === 'thread_created') next.startedAt = next.startedAt ?? event.timestamp
      break
    case 'turn_started':
    case 'turn_queued':
    case 'turn_schedule_updated':
    case 'turn_schedule_missed':
    case 'turn_completed':
    case 'turn_failed':
    case 'turn_aborted':
    case 'turn_steered':
      applyTurnEvent(next, event)
      break
    case 'item_created':
    case 'item_updated':
    case 'item_completed':
    case 'tool_call_started':
    case 'tool_call_finished':
      upsertItem(next, event.item, 'replace')
      break
    case 'assistant_text_delta':
    case 'assistant_reasoning_delta':
      upsertItem(next, event.item, 'append-delta', event.deltaOffset)
      break
    case 'approval_requested':
    case 'approval_resolved':
      upsertApprovalFromEvent(next, event)
      break
    case 'approval_review_started':
    case 'approval_review_completed':
      upsertApprovalReviewFromEvent(next, event)
      break
    case 'user_input_requested':
    case 'user_input_resolved':
      upsertUserInputFromEvent(next, event)
      break
    case 'compaction_started':
    case 'compaction_completed':
      applyCompactionEvent(next, event)
      break
	    case 'tool_call_ready':
	    case 'tool_result_upload_wait':
	    case 'tool_storm_suppressed':
    case 'pipeline_stage':
    case 'cursor_checkpoint':
    case 'heartbeat':
    case 'goal_updated':
    case 'goal_cleared':
    case 'todos_updated':
    case 'todos_cleared':
      break
	    case 'tool_catalog_changed':
	      next.toolCatalog = {
	        fingerprint: event.fingerprint,
	        toolCount: event.toolCount,
	        ...(event.changeKind ? { changeKind: event.changeKind } : {}),
	        ...(event.toolNames ? { toolNames: event.toolNames } : {}),
        ...(event.message ? { message: event.message } : {})
      }
      break
    case 'usage':
      next.usage = addUsage(next.usage, event.usage)
      break
    case 'error':
      next.errors.push({
        seq: event.seq,
        ...(event.turnId ? { turnId: event.turnId } : {}),
        ...(event.itemId ? { itemId: event.itemId } : {}),
        message: event.message,
        ...(event.code ? { code: event.code } : {}),
        ...(event.details !== undefined ? { details: event.details } : {}),
        ...(event.severity ? { severity: event.severity } : {})
      })
      if (event.itemId && event.turnId) {
        upsertItem(next, {
          id: event.itemId,
          turnId: event.turnId,
          threadId: event.threadId,
          role: 'system',
          status: 'failed',
          createdAt: event.timestamp,
          finishedAt: event.timestamp,
          kind: 'error',
          message: event.message,
          ...(event.code ? { code: event.code } : {}),
          ...(event.details !== undefined ? { details: event.details } : {}),
          ...(event.severity ? { severity: event.severity } : {})
        }, 'replace')
      }
      break
  }
  return freezeProjection(next)
}

function applyTurnEvent(
  projection: MutableProjection,
  event: TurnLifecycleEvent
): void {
  if (event.child) {
    upsertChildRun(projection, event)
    return
  }
  if (!event.turnId) return
  const turn = ensureTurn(projection, event.threadId, event.turnId)
  switch (event.kind) {
    case 'turn_started':
      turn.status = 'running'
      turn.startedAt = turn.startedAt ?? event.timestamp
      if (event.approvalPolicy) turn.approvalPolicy = event.approvalPolicy
      if (event.sandboxMode) turn.sandboxMode = event.sandboxMode
      if (event.approvalReviewer) turn.approvalReviewer = event.approvalReviewer
      break
    case 'turn_queued':
    case 'turn_schedule_updated':
    case 'turn_schedule_missed':
      turn.status = 'queued'
      break
    case 'turn_completed':
      turn.status = 'completed'
      turn.finishedAt = event.timestamp
      break
    case 'turn_failed':
      turn.status = 'failed'
      turn.finishedAt = event.timestamp
      break
    case 'turn_aborted':
      turn.status = 'aborted'
      turn.finishedAt = event.timestamp
      break
    case 'turn_steered':
      if (event.text) turn.steering.push(event.text)
      break
  }
}

function upsertChildRun(
  projection: MutableProjection,
  event: TurnLifecycleEvent
): void {
  const child = event.child
  if (!child) return
  const existingIndex = projection.childRuns.findIndex((run) => run.childId === child.childId)
  const next: EventSourcedChildRunProjection = {
    childId: child.childId,
    parentThreadId: child.parentThreadId,
    parentTurnId: child.parentTurnId,
    ...(child.childLabel ? { label: child.childLabel } : {}),
    status: child.childStatus,
    seq: child.childSeq,
    updatedAt: event.timestamp,
    ...(event.text ? { text: event.text } : {}),
    ...(child.childModel ? { model: child.childModel } : {}),
    ...(child.childProfile ? { profile: child.childProfile } : {}),
    ...(child.childProfileName ? { profileName: child.childProfileName } : {}),
    ...(child.childToolPolicy ? { toolPolicy: child.childToolPolicy } : {}),
    ...(child.prefixReused !== undefined ? { prefixReused: child.prefixReused } : {}),
    ...(child.inheritedHistoryItems !== undefined ? { inheritedHistoryItems: child.inheritedHistoryItems } : {}),
    ...(child.toolInvocations !== undefined ? { toolInvocations: child.toolInvocations } : {}),
    ...(child.attemptStartedAt ? { attemptStartedAt: child.attemptStartedAt } : {}),
    ...(child.attemptDurationMs !== undefined ? { attemptDurationMs: child.attemptDurationMs } : {}),
    ...(child.durationMs !== undefined ? { durationMs: child.durationMs } : {}),
    ...(child.queuedMs !== undefined ? { queuedMs: child.queuedMs } : {}),
    ...(child.totalTokens !== undefined ? { totalTokens: child.totalTokens } : {}),
    ...(child.cacheHitRate !== undefined ? { cacheHitRate: child.cacheHitRate } : {}),
    ...(child.costUsd !== undefined ? { costUsd: child.costUsd } : {}),
    ...(child.costCny !== undefined ? { costCny: child.costCny } : {})
  }
  if (existingIndex >= 0) projection.childRuns[existingIndex] = next
  else projection.childRuns.push(next)
}

function applyCompactionEvent(
  projection: MutableProjection,
  event: Extract<RuntimeEvent, { kind: 'compaction_started' | 'compaction_completed' }>
): void {
  projection.compactions.push({
    ...(event.itemId ? { itemId: event.itemId } : {}),
    ...(event.turnId ? { turnId: event.turnId } : {}),
    ...(event.summary ? { summary: event.summary } : {}),
    ...(event.replacedTokens !== undefined ? { replacedTokens: event.replacedTokens } : {}),
    ...(event.pinnedConstraints ? { pinnedConstraints: event.pinnedConstraints } : {}),
    ...(event.sourceDigest ? { sourceDigest: event.sourceDigest } : {}),
    ...(event.digestMarker ? { digestMarker: event.digestMarker } : {}),
    ...(event.sourceItemIds ? { sourceItemIds: event.sourceItemIds } : {})
  })
  if (event.kind !== 'compaction_completed' || !event.itemId || !event.turnId || !event.replacedTokens) return
  upsertItem(projection, {
    id: event.itemId,
    turnId: event.turnId,
    threadId: event.threadId,
    role: 'system',
    status: 'completed',
    createdAt: event.timestamp,
    finishedAt: event.timestamp,
    kind: 'compaction',
    summary: event.summary ?? '',
    replacedTokens: event.replacedTokens,
    pinnedConstraints: event.pinnedConstraints ?? [],
    ...(event.sourceDigest ? { sourceDigest: event.sourceDigest } : {}),
    ...(event.digestMarker ? { digestMarker: event.digestMarker } : {}),
    ...(event.sourceItemIds ? { sourceItemIds: event.sourceItemIds } : {})
  }, 'replace')
}

function upsertApprovalFromEvent(
  projection: MutableProjection,
  event: Extract<RuntimeEvent, { kind: 'approval_requested' | 'approval_resolved' }>
): void {
  if (!event.turnId) return
  const existing = projection.items.find((item) => item.kind === 'approval' && item.approvalId === event.approvalId)
  const status = event.status
  const item: TurnItem = existing?.kind === 'approval'
    ? {
        ...existing,
        status,
        ...(event.approvalReviewer
          ? { approvalReviewer: event.approvalReviewer }
          : {}),
        ...(event.decisionSource
          ? { decisionSource: event.decisionSource }
          : {}),
        ...(event.reason ? { reason: event.reason } : {}),
        ...(status !== 'pending' ? { finishedAt: event.timestamp } : {})
      }
    : {
        id: event.itemId ?? `item_${event.approvalId}`,
        turnId: event.turnId,
        threadId: event.threadId,
        role: 'tool',
        createdAt: event.timestamp,
        kind: 'approval',
        approvalId: event.approvalId,
        toolName: event.toolName,
        summary: event.summary ?? '',
        ...(event.action ? { action: event.action } : {}),
        status,
        ...(event.approvalReviewer
          ? { approvalReviewer: event.approvalReviewer }
          : {}),
        ...(event.decisionSource
          ? { decisionSource: event.decisionSource }
          : {}),
        ...(event.reason ? { reason: event.reason } : {}),
        ...(status !== 'pending' ? { finishedAt: event.timestamp } : {})
      }
  upsertItem(projection, item, 'replace')
}

function upsertApprovalReviewFromEvent(
  projection: MutableProjection,
  event: Extract<RuntimeEvent, {
    kind: 'approval_review_started' | 'approval_review_completed'
  }>
): void {
  const index = projection.approvalReviews.findIndex(
    (review) => review.reviewId === event.reviewId
  )
  const existing = index >= 0 ? projection.approvalReviews[index] : undefined
  const review: EventSourcedApprovalReviewProjection = {
    reviewId: event.reviewId,
    approvalId: event.approvalId,
    ...(event.turnId ? { turnId: event.turnId } : {}),
    toolName: event.toolName,
    reviewer: 'agent',
    status: event.status,
    summary: event.summary,
    ...(existing?.action ? { action: existing.action } : {}),
    ...(existing?.startedAt ? { startedAt: existing.startedAt } : {}),
    ...(event.kind === 'approval_review_started'
      ? {
          ...(event.action ? { action: event.action } : {}),
          startedAt: event.timestamp
        }
      : {
          finishedAt: event.timestamp,
          ...(event.decision ? { decision: event.decision } : {}),
          ...(event.riskLevel ? { riskLevel: event.riskLevel } : {}),
          rationale: event.rationale
        })
  }
  if (index >= 0) projection.approvalReviews[index] = review
  else projection.approvalReviews.push(review)
}

function upsertUserInputFromEvent(
  projection: MutableProjection,
  event: Extract<RuntimeEvent, { kind: 'user_input_requested' | 'user_input_resolved' }>
): void {
  if (!event.turnId) return
  const existing = projection.items.find((item) => item.kind === 'user_input' && item.inputId === event.inputId)
  const status = event.status
  const item: TurnItem = existing?.kind === 'user_input'
    ? { ...existing, status, ...(status !== 'pending' ? { finishedAt: event.timestamp } : {}) }
    : {
        id: event.itemId ?? `item_${event.inputId}`,
        turnId: event.turnId,
        threadId: event.threadId,
        role: 'tool',
        createdAt: event.timestamp,
        kind: 'user_input',
        inputId: event.inputId,
        prompt: event.prompt ?? '',
        questions: event.questions ?? [],
        status,
        ...(status !== 'pending' ? { finishedAt: event.timestamp } : {})
      }
  if (item.kind === 'user_input') {
    if (event.questions) item.questions = event.questions
    if (event.answers) item.answers = event.answers
    if (event.status === 'submitted' && event.answeredBy) item.answeredBy = event.answeredBy
    if (event.timeoutSeconds !== undefined) item.timeoutSeconds = event.timeoutSeconds
  }
  upsertItem(projection, item, 'replace')
}

function upsertItem(
  projection: MutableProjection,
  item: TurnItem,
  mode: 'replace' | 'append-delta',
  deltaOffset?: number
): void {
  const index = projection.items.findIndex((candidate) => candidate.id === item.id)
  const nextItem = index >= 0 && mode === 'append-delta'
    ? appendDelta(projection.items[index]!, item, deltaOffset)
    : item
  if (index >= 0) projection.items[index] = nextItem
  else projection.items.push(nextItem)
  const turn = ensureTurn(projection, item.threadId, item.turnId)
  if (!turn.itemIds.includes(item.id)) turn.itemIds.push(item.id)
}

function appendDelta(existing: TurnItem, delta: TurnItem, deltaOffset?: number): TurnItem {
  if (
    (existing.kind === 'assistant_text' && delta.kind === 'assistant_text') ||
    (existing.kind === 'assistant_reasoning' && delta.kind === 'assistant_reasoning')
  ) {
    return {
      ...existing,
      text: mergeAssistantDelta(existing.text, delta.text, deltaOffset),
      status: delta.status,
      finishedAt: delta.finishedAt ?? existing.finishedAt
    }
  }
  return delta
}

const CUMULATIVE_SNAPSHOT_MIN_CHARS = 4

function mergeAssistantDelta(existing: string, fragment: string, offset?: number): string {
  if (!fragment) return existing
  if (
    offset !== undefined &&
    Number.isSafeInteger(offset) &&
    offset >= 0 &&
    offset < existing.length
  ) {
    const overlapLength = Math.min(existing.length - offset, fragment.length)
    if (existing.slice(offset, offset + overlapLength) !== fragment.slice(0, overlapLength)) {
      return existing
    }
    return `${existing}${fragment.slice(overlapLength)}`
  }
  // Cumulative snapshots and exact full-text redelivery must replace/extend,
  // never fail-open into Answer×N persistence, while short incremental tokens
  // matching an earlier prefix must still append normally.
  if (existing.trim().length >= CUMULATIVE_SNAPSHOT_MIN_CHARS) {
    if (existing === fragment) return existing
    if (fragment.startsWith(existing)) return fragment
  }
  return `${existing}${fragment}`
}

function ensureTurn(
  projection: MutableProjection,
  threadId: string,
  turnId: string
): EventSourcedTurnProjection {
  let turn = projection.turns.find((candidate) => candidate.id === turnId)
  if (!turn) {
    turn = {
      id: turnId,
      threadId,
      status: 'unknown',
      steering: [],
      itemIds: []
    }
    projection.turns.push(turn)
  }
  return turn
}

function cloneProjection(projection: EventSourcedRuntimeProjection): MutableProjection {
  return {
    ...projection,
    turns: projection.turns.map((turn) => ({
      ...turn,
      steering: [...turn.steering],
      itemIds: [...turn.itemIds]
    })),
    items: projection.items.map((item) => ({ ...item }) as TurnItem),
    usage: { ...projection.usage },
    childRuns: projection.childRuns.map((run) => ({ ...run })),
    approvalReviews: projection.approvalReviews.map((review) => ({
      ...review,
      ...(review.action ? { action: structuredClone(review.action) } : {})
    })),
    compactions: projection.compactions.map((compaction) => ({ ...compaction })),
    errors: projection.errors.map((error) => ({ ...error })),
    ...(projection.toolCatalog ? { toolCatalog: { ...projection.toolCatalog } } : {})
  }
}

function freezeProjection(projection: MutableProjection): EventSourcedRuntimeProjection {
  return {
    ...projection,
    turns: projection.turns.map((turn) => ({
      ...turn,
      steering: [...turn.steering],
      itemIds: [...turn.itemIds]
    })),
    items: [...projection.items],
    childRuns: [...projection.childRuns],
    approvalReviews: [...projection.approvalReviews],
    compactions: [...projection.compactions],
    errors: [...projection.errors]
  }
}
