import { reconcileUserInput } from './user-input-resolution'
import type { ChatBlock, ThreadDeltaEvent, ToolBlock, ToolEventPayload } from '../agent/types'
import {
  dedupeTimelineTextBlocks,
  isSyntheticTimelineTextBlock
} from '../agent/timeline-text-blocks'
import type { ChatState } from './chat-store-types'
import { mergeToolPresentations } from '../agent/tool-presentation'

export function monotonicToolStatus(
  current: ToolBlock['status'],
  incoming: ToolBlock['status']
): ToolBlock['status'] {
  // A persisted replay may contain the historical tool_call_started record
  // after the snapshot already contains its terminal result.  Terminal state
  // is durable; only a running -> terminal transition is actionable.
  return current !== 'running' && incoming === 'running' ? current : incoming
}

export function isNewChildAttempt(
  current: Pick<ToolBlock, 'meta' | 'detail'>,
  incoming: Pick<ToolEventPayload, 'meta' | 'detail'>
): boolean {
  const currentCount = toolProjectionResumeCount(current)
  const incomingCount = toolProjectionResumeCount(incoming)
  return incomingCount !== undefined && incomingCount > (currentCount ?? 0)
}

export function isStaleChildAttempt(
  current: Pick<ToolBlock, 'meta' | 'detail'>,
  incoming: Pick<ToolEventPayload, 'meta' | 'detail'>
): boolean {
  const currentCount = toolProjectionResumeCount(current) ?? 0
  const incomingCount = toolProjectionResumeCount(incoming) ?? 0
  return currentCount > incomingCount
}

const CUMULATIVE_SNAPSHOT_MIN_CHARS = 4

/**
 * Returns only text that is not already present in the projected assistant /
 * reasoning buffer. Offset overlap handles replayed chunks inside the existing
 * prefix; content-aware rules catch cumulative snapshots and full final-text
 * redelivery without swallowing legitimate repeated tokens (e.g. `#`, `- `, `\n`).
 */
export function unseenDeltaText(
  delta: ThreadDeltaEvent,
  blocks: ChatBlock[],
  liveText: string,
  liveItemId: string | undefined
): string {
  if (!delta.text) return ''

  const blockKind = delta.kind === 'agent_message' ? 'assistant' : 'reasoning'
  let hydrated: ChatBlock | undefined
  if (delta.itemId) {
    for (let index = blocks.length - 1; index >= 0; index -= 1) {
      const candidate = blocks[index]
      if (candidate?.kind === blockKind && candidate.id === delta.itemId) {
        hydrated = candidate
        break
      }
    }
  }
  const hydratedText = hydrated && (
    hydrated.kind === 'assistant' || hydrated.kind === 'reasoning'
  ) ? hydrated.text : ''
  const liveContribution = delta.itemId && liveItemId === delta.itemId ? liveText : ''
  const projectedLength = hydratedText.length + liveContribution.length
  const offset = delta.deltaOffset
  const hasValidOffset = Boolean(
    delta.itemId &&
    typeof offset === 'number' &&
    Number.isSafeInteger(offset) &&
    offset >= 0
  )
  // An append at the projected end carries a shorter fragment: skip the O(L) trim.
  if (hasValidOffset && offset === projectedLength && delta.text.length < projectedLength) return delta.text
  const projectedText = hydratedText + liveContribution
  if (hasValidOffset && offset! < projectedText.length) {
    const overlapLength = Math.min(delta.text.length, projectedText.length - offset!)
    if (projectedText.slice(offset!, offset! + overlapLength) !== delta.text.slice(0, overlapLength)) {
      // Offset is only a dedup hint. Prefer dropping a mismatched fragment over
      // fail-open appending the full body (Answer×N in one bubble).
      return ''
    }
    return delta.text.slice(overlapLength)
  }

  const contentAware = unseenAssistantFragment(projectedText, delta.text)
  return contentAware !== null ? contentAware : delta.text
}

/** Shared content-idempotent merge for cumulative assistant/reasoning snapshots. */
export function unseenAssistantFragment(
  projectedText: string,
  fragment: string
): string | null {
  if (!fragment) return ''
  if (projectedText.trim().length >= CUMULATIVE_SNAPSHOT_MIN_CHARS) {
    if (projectedText === fragment) return ''
    if (fragment.startsWith(projectedText)) return fragment.slice(projectedText.length)
  }
  return null
}

export function flushLiveProjection(
  state: ChatState,
  now: number,
  base: Partial<ChatState> = {}
): Partial<ChatState> {
  let nextBlocks = state.blocks
  const createdAt = new Date(now).toISOString()
  if (state.liveReasoning.trim()) {
    nextBlocks = upsertTimelineBlock(nextBlocks, {
      kind: 'reasoning',
      id: state.liveReasoningItemId ?? `r-${now}`,
      turnId: state.liveReasoningTurnId ?? state.currentTurnId ?? undefined,
      createdAt: state.liveReasoningCreatedAt ?? createdAt,
      text: state.liveReasoning
    })
  }
  if (state.liveAssistant.trim()) {
    nextBlocks = upsertTimelineBlock(nextBlocks, {
      kind: 'assistant',
      id: state.liveAssistantItemId ?? `a-${now}`,
      turnId: state.liveAssistantTurnId ?? state.currentTurnId ?? undefined,
      createdAt: state.liveAssistantCreatedAt ?? createdAt,
      text: state.liveAssistant
    })
  }
  if (
    nextBlocks === state.blocks &&
    !state.liveReasoningItemId &&
    !state.liveReasoningTurnId &&
    !state.liveReasoningCreatedAt &&
    !state.liveAssistantItemId &&
    !state.liveAssistantTurnId &&
    !state.liveAssistantCreatedAt
  ) return base
  return {
    ...base,
    ...(nextBlocks !== state.blocks ? { blocks: nextBlocks } : {}),
    liveReasoning: '',
    liveAssistant: '',
    liveReasoningItemId: undefined,
    liveReasoningTurnId: undefined,
    liveReasoningCreatedAt: undefined,
    liveAssistantItemId: undefined,
    liveAssistantTurnId: undefined,
    liveAssistantCreatedAt: undefined
  }
}

export function updateProjectedThreadStatus(
  threads: ChatState['threads'],
  threadId: string,
  status: string,
  latestTurnStatus?: string | null,
  latestTurnId?: string
): ChatState['threads'] {
  let changed = false
  const next = threads.map((thread) => {
    if (thread.id !== threadId) return thread
    const nextLatestTurnStatus = latestTurnStatus === null ? undefined : latestTurnStatus
    if (thread.status === status && (
      latestTurnStatus === undefined || thread.latestTurnStatus === nextLatestTurnStatus
    ) && (
      latestTurnId === undefined || thread.latestTurnId === latestTurnId
    )) {
      return thread
    }
    changed = true
    return {
      ...thread,
      status,
      ...(latestTurnStatus === null
        ? { latestTurnStatus: undefined }
        : latestTurnStatus
          ? { latestTurnStatus }
          : {}),
      ...(latestTurnId ? { latestTurnId } : {})
    }
  })
  return changed ? next : threads
}

export function settleProjectedThreadStatus(
  threads: ChatState['threads'],
  threadId: string,
  latestTurnStatus: 'completed' | 'failed' | 'aborted',
  turnId?: string
): ChatState['threads'] {
  const thread = threads.find((candidate) => candidate.id === threadId)
  if (!thread) return threads
  const currentStatus = thread.status?.trim().toLowerCase()
  const latestTurnId = thread.latestTurnId?.trim()
  // Without a terminal turnId, keep the historical behavior: only a running
  // thread may be settled. With a terminal turnId, the event is authoritative
  // for that turn; settle when the projection tracks the same turn or has no
  // latestTurnId yet. Only a different latestTurnId means a newer turn has
  // superseded this terminal event and must not be overwritten.
  const maySettle = turnId
    ? currentStatus === 'running' || !latestTurnId || latestTurnId === turnId
    : currentStatus === 'running'
  if (!maySettle) return threads
  return updateProjectedThreadStatus(threads, threadId, 'idle', latestTurnStatus, turnId)
}

export function runtimeEventStartedAt(createdAt: string | undefined, now: number): number {
  if (!createdAt) return now
  const parsed = Date.parse(createdAt)
  if (!Number.isFinite(parsed)) return now
  const maxPastAgeMs = 30 * 60_000
  const maxFutureSkewMs = 5_000
  return parsed < now - maxPastAgeMs || parsed > now + maxFutureSkewMs ? now : parsed
}

export function finalizeTurnTimingAt(state: ChatState, now: number): Partial<ChatState> {
  const userId = state.currentTurnUserId
  if (!userId) return {}
  // A mid-turn hydration resets turnStartedAtByUserId to {} but keeps the
  // persisted turn start in currentTurnStartedAtMs; fall back to it so the
  // duration is still recorded when the turn settles.
  const startedAt = state.turnStartedAtByUserId[userId] ?? state.currentTurnStartedAtMs ?? undefined
  if (typeof startedAt !== 'number') return { currentTurnUserId: null }
  return {
    currentTurnUserId: null,
    turnDurationByUserId: {
      ...state.turnDurationByUserId,
      [userId]: Math.max(0, now - startedAt)
    }
  }
}

export function upsertProjectedTimelineBlock(
  state: Pick<ChatState, 'blocks' | 'currentTurnId'>,
  incoming: ChatBlock
): ChatBlock[] {
  const incomingTurnId = incoming.turnId?.trim()
  if (!incomingTurnId) return upsertTimelineBlock(state.blocks, incoming)
  if (state.blocks.some((block) => block.id === incoming.id)) {
    return upsertTimelineBlock(state.blocks, incoming)
  }
  if (state.blocks.some((block) => block.turnId?.trim() === incomingTurnId)) {
    return upsertTimelineBlock(state.blocks, incoming)
  }
  if (state.blocks.length === 0) return upsertTimelineBlock(state.blocks, incoming)
  if (state.currentTurnId === incomingTurnId) {
    return upsertTimelineBlock(state.blocks, incoming)
  }
  return state.blocks
}

export function toolBlockChildId(block: ToolBlock): string | undefined {
  const child = block.meta?.child
  if (child && typeof child === 'object' && !Array.isArray(child)) {
    const nested = (child as Record<string, unknown>).childId
    if (typeof nested === 'string' && nested.trim()) return nested.trim()
  }
  return childIdFromDetail(block.detail)
}

export function toolEventChildId(event: ToolEventPayload): string | undefined {
  const child = event.meta?.child
  if (child && typeof child === 'object' && !Array.isArray(child)) {
    const nested = (child as Record<string, unknown>).childId
    if (typeof nested === 'string' && nested.trim()) return nested.trim()
  }
  return childIdFromDetail(event.detail)
}

type ChildToolProjectionScope = { childId: string; parentTurnId: string }

function childToolProjectionScope(
  value: Pick<ToolEventPayload, 'turnId' | 'meta' | 'detail'>
): ChildToolProjectionScope | undefined {
  const child = value.meta?.child
  const childRecord = child && typeof child === 'object' && !Array.isArray(child)
    ? child as Record<string, unknown>
    : undefined
  const detail = !childRecord && (!value.detail || !value.detail.includes('childId'))
    ? null
    : detailRecord(value.detail)
  const childIds = uniqueProjectionStrings(childRecord?.childId, detail?.childId)
  const parentTurnIds = uniqueProjectionStrings(childRecord?.parentTurnId, detail?.parentTurnId, value.turnId)
  if (childIds.length !== 1 || parentTurnIds.length !== 1) return undefined
  return { childId: childIds[0]!, parentTurnId: parentTurnIds[0]! }
}

function uniqueProjectionStrings(...values: unknown[]): string[] {
  return [...new Set(values.flatMap((value) =>
    typeof value === 'string' && value.trim() ? [value.trim()] : []
  ))]
}

export function toolEventChildProjectionKey(event: ToolEventPayload): string | undefined {
  const scope = childToolProjectionScope(event)
  return scope ? JSON.stringify([scope.parentTurnId, scope.childId]) : undefined
}

export function toolBlockMatchesToolEvent(block: ToolBlock, event: ToolEventPayload): boolean {
  const eventScope = childToolProjectionScope(event)
  if (block.id === event.itemId) {
    if (!eventScope) return true
    const blockScope = childToolProjectionScope(block)
    return !blockScope || (
      blockScope.childId === eventScope.childId &&
      blockScope.parentTurnId === eventScope.parentTurnId
    )
  }
  if (!eventScope) return false
  const blockScope = childToolProjectionScope(block)
  return Boolean(
    blockScope &&
    blockScope.childId === eventScope.childId &&
    blockScope.parentTurnId === eventScope.parentTurnId
  )
}

export function findMatchingToolBlockIndex(
  blocks: readonly ChatBlock[],
  event: ToolEventPayload
): number {
  const eventScope = childToolProjectionScope(event)
  for (let index = blocks.length - 1; index >= 0; index -= 1) {
    const block = blocks[index]
    if (block?.kind === 'tool' && block.id === event.itemId) {
      const blockScope = eventScope ? childToolProjectionScope(block) : undefined
      if (!blockScope || !eventScope || (blockScope.childId === eventScope.childId && blockScope.parentTurnId === eventScope.parentTurnId)) return index
    }
  }
  if (!eventScope) return -1
  for (let index = blocks.length - 1; index >= 0; index -= 1) {
    const block = blocks[index]
    if (block?.kind === 'tool') {
      const blockScope = childToolProjectionScope(block)
      if (blockScope && blockScope.childId === eventScope.childId && blockScope.parentTurnId === eventScope.parentTurnId) return index
    }
  }
  return -1
}

export function mergeToolProjectionEvents(
  base: ToolEventPayload,
  update: ToolEventPayload
): ToolEventPayload {
  const newAttempt = isNewChildAttempt(base, update)
  const staleAttempt = isStaleChildAttempt(base, update)
  const status = mergedToolProjectionStatus(base, update, newAttempt, staleAttempt)
  // The pending update may be an older queued/running lifecycle snapshot that
  // raced ahead of the settled tool result. Keep terminal summary/detail intact
  // instead of replacing them with the minimal lifecycle payload.
  const staleRunning = staleAttempt || (!newAttempt && status !== update.status)
  const preserveTerminalResult = shouldPreserveTerminalResult(base, update, newAttempt)
  return {
    ...base,
    turnId: staleAttempt ? base.turnId : (update.turnId ?? base.turnId),
    createdAt: base.createdAt ?? update.createdAt,
    summary: staleRunning || preserveTerminalResult ? base.summary : (update.summary || base.summary),
    status,
    toolKind: update.toolKind ?? base.toolKind,
    detail: staleRunning || preserveTerminalResult ? base.detail : (update.detail ?? base.detail),
    filePath: update.filePath ?? base.filePath,
    meta: mergeToolProjectionMeta(base.meta, update.meta, {
      preserveResult: staleRunning || preserveTerminalResult, newAttempt, staleAttempt
    })
  }
}

function shouldPreserveTerminalResult(
  base: ToolEventPayload, update: ToolEventPayload, newAttempt: boolean
): boolean {
  if (newAttempt || update.updateOnly !== true || !base.detail) return false
  const rich = (r?: Record<string, unknown>) => Boolean(r && (r.evidencePack !== undefined || typeof r.summary === 'string' || Array.isArray(r.tasks)))
  if (rich(detailRecord(base.detail)) && !rich(detailRecord(update.detail))) return true
  const current = childProjectionStatus(base)
  const incoming = childProjectionStatus(update)
  return Boolean(current && incoming && isTerminalChildStatus(current) && isTerminalChildStatus(incoming))
}

function mergedToolProjectionStatus(
  base: ToolEventPayload,
  update: ToolEventPayload,
  newAttempt: boolean,
  staleAttempt: boolean
): ToolEventPayload['status'] {
  if (staleAttempt) return base.status
  if (!newAttempt && base.meta?.sourceItemKind === 'tool_result' && update.meta?.sourceItemKind === 'tool_call') return base.status
  const childStatus = authoritativeChildStatus(base, update, newAttempt)
  const detached = newAttempt
    ? isDetachedSubagentToolEvent(update)
    : isDetachedSubagentToolEvent(base) || isDetachedSubagentToolEvent(update)
  if (detached && (childStatus === 'queued' || childStatus === 'running')) return 'running'
  if (childStatus === 'completed') return 'success'
  if (childStatus === 'failed' || childStatus === 'aborted') return 'error'
  return newAttempt ? update.status : monotonicToolStatus(base.status, update.status)
}

function authoritativeChildStatus(
  base: Pick<ToolEventPayload, 'meta' | 'detail'>,
  update: Pick<ToolEventPayload, 'meta' | 'detail'>,
  newAttempt: boolean
): string | undefined {
  const current = childProjectionStatus(base)
  const incoming = childProjectionStatus(update)
  if (newAttempt) return incoming
  if (current && isTerminalChildStatus(current) && (incoming === 'queued' || incoming === 'running')) {
    return current
  }
  return incoming ?? current
}

function childProjectionStatus(
  value: Pick<ToolEventPayload, 'meta' | 'detail'>
): string | undefined {
  const child = value.meta?.child
  if (child && typeof child === 'object' && !Array.isArray(child)) {
    const status = (child as Record<string, unknown>).childStatus
    if (typeof status === 'string') return status
  }
  const status = detailRecord(value.detail)?.status
  return typeof status === 'string' ? status : undefined
}

export function mergeToolProjectionMeta(
  current: ToolBlock['meta'],
  incoming: ToolEventPayload['meta'],
  options: { preserveResult?: boolean; newAttempt?: boolean; staleAttempt?: boolean } = {}
): ToolBlock['meta'] {
  if (!current) return incoming
  if (!incoming) return current
  const merged = { ...current, ...incoming }
  const presentation = options.staleAttempt
    ? mergeToolPresentations(current.toolPresentation, undefined)
    : mergeToolPresentations(options.newAttempt ? undefined : current.toolPresentation, incoming.toolPresentation,
      options.preserveResult || (current.sourceItemKind === 'tool_result' && incoming.sourceItemKind === 'tool_call'))
  if (presentation) merged.toolPresentation = presentation
  else if (options.newAttempt) delete merged.toolPresentation
  if (!options.newAttempt && current.sourceItemKind === 'tool_result' && incoming.sourceItemKind === 'tool_call') {
    merged.sourceItemKind = current.sourceItemKind
    merged.sourceItemId = current.sourceItemId
  }
  const currentChild = current.child
  const incomingChild = incoming.child
  if (
    currentChild && typeof currentChild === 'object' && !Array.isArray(currentChild) &&
    incomingChild && typeof incomingChild === 'object' && !Array.isArray(incomingChild)
  ) {
    merged.child = mergeChildMetadata(
      currentChild as Record<string, unknown>,
      incomingChild as Record<string, unknown>
    )
  }
  return merged
}

/**
 * Child lifecycle metadata is monotonic: a terminal `childStatus` recorded by
 * the settled result must survive an older queued/running snapshot, while a
 * genuine running -> terminal transition still wins.
 */
function mergeChildMetadata(
  current: Record<string, unknown>,
  incoming: Record<string, unknown>
): Record<string, unknown> {
  const currentResumeCount = childResumeCount(current) ?? 0
  const incomingResumeCount = childResumeCount(incoming) ?? 0
  if (currentResumeCount > incomingResumeCount) return { ...incoming, ...current }
  const currentStatus = current.childStatus
  const incomingStatus = incoming.childStatus
  const newAttempt = incomingResumeCount > currentResumeCount
  if (newAttempt) return mergeNewChildAttemptMetadata(current, incoming)
  const merged = { ...current, ...incoming }
  if (
    !newAttempt &&
    typeof currentStatus === 'string' &&
    typeof incomingStatus === 'string' &&
    isTerminalChildStatus(currentStatus) &&
    (incomingStatus === 'queued' || incomingStatus === 'running')
  ) {
    merged.childStatus = currentStatus
  }
  return merged
}

const CHILD_ATTEMPT_SCOPED_KEYS = [
  'detached', 'childTerminationReason', 'resumable', 'failure', 'proactiveRetry',
  'activity', 'toolInvocations', 'attemptStartedAt', 'attemptDurationMs', 'durationMs', 'queuedMs', 'totalTokens',
  'summaryTruncated', 'resultRef', 'resultUnavailableReason'
] as const

function mergeNewChildAttemptMetadata(
  current: Record<string, unknown>,
  incoming: Record<string, unknown>
): Record<string, unknown> {
  const merged = { ...current, ...incoming }
  for (const key of CHILD_ATTEMPT_SCOPED_KEYS) {
    if (!(key in incoming)) delete merged[key]
  }
  return merged
}

function childResumeCount(value: unknown): number | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const count = (value as Record<string, unknown>).resumeCount
  return typeof count === 'number' && Number.isInteger(count) && count >= 0 ? count : undefined
}

function toolProjectionResumeCount(
  value: Pick<ToolBlock, 'meta' | 'detail'> | Pick<ToolEventPayload, 'meta' | 'detail'>
): number | undefined {
  return childResumeCount(value.meta?.child) ?? childResumeCount(detailRecord(value.detail))
}

function isTerminalChildStatus(status: string): boolean {
  return status === 'completed' || status === 'failed' || status === 'aborted'
}

export function isDetachedSubagentToolEvent(event: ToolEventPayload): boolean {
  const child = event.meta?.child
  if (child && typeof child === 'object' && !Array.isArray(child) &&
    (child as Record<string, unknown>).detached === true) return true
  return detailRecord(event.detail)?.detached === true
}

function childIdFromDetail(detail: string | undefined): string | undefined {
  const id = detailRecord(detail)?.childId
  return typeof id === 'string' && id.trim() ? id.trim() : undefined
}

const DETAIL_RECORD_CACHE_LIMIT = 256
const detailRecordCache = new Map<string, Record<string, unknown> | null>()

function detailRecord(detail: string | undefined): Record<string, unknown> | undefined {
  if (!detail?.trim()) return undefined
  if (detail.length <= 65_536 && detailRecordCache.has(detail)) {
    return detailRecordCache.get(detail) ?? undefined
  }
  try {
    const parsed = JSON.parse(detail) as unknown
    const record = parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : null
    if (detail.length <= 65_536) {
      detailRecordCache.set(detail, record)
      if (detailRecordCache.size > DETAIL_RECORD_CACHE_LIMIT) {
        const oldest = detailRecordCache.keys().next().value
        if (oldest !== undefined) detailRecordCache.delete(oldest)
      }
    }
    return record ?? undefined
  } catch {
    if (detail.length <= 65_536) detailRecordCache.set(detail, null)
    return undefined
  }
}

export function upsertTimelineBlock(blocks: ChatBlock[], incoming: ChatBlock): ChatBlock[] {
  return upsertTimelineBlockAtCanonicalPosition(incoming, blocks)
}

function upsertTimelineBlockAtCanonicalPosition(
  incoming: ChatBlock,
  canonicalBlocks: ChatBlock[]
): ChatBlock[] {
  const dedupedBlocks = dedupeTimelineTextBlocks(canonicalBlocks)
  const incomingKind = incoming.kind
  const incomingTurnId = incoming.turnId
  const incomingText = incoming.kind === 'assistant' || incoming.kind === 'reasoning'
    ? incoming.text
    : ''
  const incomingIsTextBlock = incoming.kind === 'assistant' || incoming.kind === 'reasoning'
  const incomingIsSynthetic = isSyntheticTimelineTextBlock(incoming)
  const index = dedupedBlocks.findIndex(
    (block) => block.kind === incomingKind && block.id === incoming.id
  )
  if (index < 0) {
    const syntheticIndex = !incomingIsTextBlock || incomingIsSynthetic
      ? -1
      : dedupedBlocks.findIndex((block) => (
          isSyntheticTimelineTextBlock(block) &&
          block.kind === incomingKind &&
          block.turnId === incomingTurnId &&
          block.text === incomingText
        ))
    if (syntheticIndex < 0) {
      const insertionIndex = timelineInsertionIndex(dedupedBlocks, incoming)
      if (insertionIndex >= dedupedBlocks.length) return [...dedupedBlocks, incoming]
      const next = [...dedupedBlocks]
      next.splice(insertionIndex, 0, incoming)
      return next
    }
    const next = [...dedupedBlocks]
    next[syntheticIndex] = incoming
    return next
  }
  const current = dedupedBlocks[index]
  if (sameStableTimelineBlock(current, incoming)) return dedupedBlocks
  const next = [...dedupedBlocks]
  next[index] = incoming
  return next
}

function timelineInsertionIndex(blocks: ChatBlock[], incoming: ChatBlock): number {
  const incomingTurnId = incoming.turnId?.trim()
  if (!incomingTurnId) return blocks.length
  for (let index = blocks.length - 1; index >= 0; index -= 1) {
    if (blocks[index]?.turnId?.trim() === incomingTurnId) return index + 1
  }
  return blocks.length
}

function sameStableTimelineBlock(left: ChatBlock, right: ChatBlock): boolean {
  if (left.kind !== right.kind || left.id !== right.id) return false
  if (
    (left.kind === 'assistant' && right.kind === 'assistant') ||
    (left.kind === 'reasoning' && right.kind === 'reasoning')
  ) {
    return (
      left.turnId === right.turnId &&
      left.createdAt === right.createdAt &&
      left.text === right.text &&
      left.renderMode === right.renderMode
    )
  }
  return left === right
}

export function reconcileSnapshotBlocks(current: ChatBlock[], persisted: ChatBlock[]): ChatBlock[] {
  const canonicalPersisted = dedupeTimelineTextBlocks(persisted)
  const currentByIdentity = new Map(
    current.map((block) => [`${block.kind}:${block.id}`, block] as const)
  )
  return canonicalPersisted.map((block) => {
    const existing = currentByIdentity.get(`${block.kind}:${block.id}`)
    if (existing?.kind === 'user_input' && block.kind === 'user_input') return reconcileUserInput(existing, block)
    return existing && sameStableTimelineBlock(existing, block) ? existing : block
  })
}

export function reconcileSnapshotTurn(
  current: ChatBlock[],
  persisted: ChatBlock[],
  turnId: string,
  userBlockId?: string | null
): ChatBlock[] {
  const persistedTurn = dedupeTimelineTextBlocks(persisted).filter(
    (block) => block.turnId === turnId || Boolean(userBlockId && block.id === userBlockId)
  )
  if (persistedTurn.length === 0) return current

  const currentByIdentity = new Map(
    current.map((block) => [`${block.kind}:${block.id}`, block] as const)
  )
  const stablePersistedTurn = persistedTurn.map((block) => {
    const existing = currentByIdentity.get(`${block.kind}:${block.id}`)
    if (existing?.kind === 'user_input' && block.kind === 'user_input') return reconcileUserInput(existing, block)
    return existing && sameStableTimelineBlock(existing, block) ? existing : block
  })
  const explicitTargetIndexes = current.flatMap((block, index) =>
    block.turnId === turnId || Boolean(userBlockId && block.id === userBlockId) ? [index] : []
  )
  const userIndex = userBlockId
    ? current.findIndex((block) => block.kind === 'user' && block.id === userBlockId)
    : -1
  let nextUserIndex = current.length
  if (userIndex >= 0) {
    for (let index = userIndex + 1; index < current.length; index += 1) {
      if (current[index]?.kind === 'user') {
        nextUserIndex = index
        break
      }
    }
  }
  const belongsToTarget = (block: ChatBlock, index: number): boolean => {
    if (block.turnId === turnId || Boolean(userBlockId && block.id === userBlockId)) return true
    return (
      userIndex >= 0 &&
      index > userIndex &&
      index < nextUserIndex &&
      !block.turnId &&
      (block.kind === 'assistant' || block.kind === 'reasoning')
    )
  }
  const insertionIndex = explicitTargetIndexes.length > 0
    ? Math.min(...explicitTargetIndexes)
    : current.length
  const before = current.slice(0, insertionIndex).filter((block, index) => !belongsToTarget(block, index))
  const after = current.slice(insertionIndex).filter(
    (block, offset) => !belongsToTarget(block, insertionIndex + offset)
  )
  return [...before, ...stablePersistedTurn, ...after]
}
