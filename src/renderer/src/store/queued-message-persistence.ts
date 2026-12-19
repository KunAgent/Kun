import { PaperTurnContextSchema } from '@shared/paper/paper-turn-context'
import { HarnessGatewayBindingSchema } from '../../../../kun/src/contracts/harness-gateway-binding.js'
import { browserStorage, type BrowserStorageLike } from '../lib/browser-storage'
import { queueAdmissionPending } from './queue-admission-fence'
import type { ChatBlock } from '../agent/types'
import type { ApprovalPolicy, ApprovalReviewer, SandboxMode } from '@shared/app-settings'
import type { QueuedUserMessage } from './chat-store-types'

export type QueuedMessageDeliveryState = 'pending' | 'paused' | 'starting' | 'in_flight' | 'failed'

export type QueuedMessageRegistry = {
  version: 1
  threads: Record<string, {
    messages: QueuedUserMessage[]
    updatedAt: string
  }>
}

const QUEUED_MESSAGE_REGISTRY_KEY = 'kun.queuedMessages.v1'

export function emptyQueuedMessageRegistry(): QueuedMessageRegistry {
  return { version: 1, threads: {} }
}

function normalizedString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

const APPROVAL_POLICY_VALUES: readonly string[] = [
  'always', 'on-request', 'untrusted', 'never', 'auto', 'suggest'
]
const SANDBOX_MODE_VALUES: readonly string[] = [
  'read-only', 'workspace-write', 'danger-full-access', 'external-sandbox'
]
const APPROVAL_REVIEWER_VALUES: readonly string[] = ['user', 'agent']

function isApprovalPolicy(value: unknown): value is ApprovalPolicy {
  return typeof value === 'string' && APPROVAL_POLICY_VALUES.includes(value)
}

function isSandboxMode(value: unknown): value is SandboxMode {
  return typeof value === 'string' && SANDBOX_MODE_VALUES.includes(value)
}

function isApprovalReviewer(value: unknown): value is ApprovalReviewer {
  return typeof value === 'string' && APPROVAL_REVIEWER_VALUES.includes(value)
}

function normalizeDesignImagePlacementTarget(
  value: unknown
): QueuedUserMessage['designImagePlacementTarget'] | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const source = value as Record<string, unknown>
  const shapeId = normalizedString(source.shapeId)
  const expectedImageUrl = normalizedString(source.expectedImageUrl)
  const expectedHolderKind = source.expectedHolderKind === 'explicit' ? 'explicit' as const
    : source.expectedHolderKind === 'implicit-image' ? 'implicit-image' as const
      : source.expectedHolderKind === 'implicit-frame' ? 'implicit-frame' as const
        : source.expectedHolderKind === 'implicit-rect' ? 'implicit-rect' as const
          : undefined
  if (!shapeId || shapeId.length > 256 || expectedImageUrl.length > 8_192 ||
    Boolean(expectedImageUrl) === Boolean(expectedHolderKind)) return undefined
  return {
    shapeId,
    ...(expectedImageUrl ? { expectedImageUrl } : { expectedHolderKind })
  }
}

function normalizeWriteContext(
  value: unknown
): QueuedUserMessage['writeContext'] | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const source = value as Record<string, unknown>
  const workspaceRoot = normalizedString(source.workspaceRoot)
  const activeFilePath = source.activeFilePath === null
    ? null
    : normalizedString(source.activeFilePath)
  const documentEpoch = source.documentEpoch
  const contentRevision = source.contentRevision
  const threadId = normalizedString(source.threadId)
  const whiteboardId = normalizedString(source.whiteboardId)
  const whiteboardRevision = source.whiteboardRevision
  const expectedSha256 = normalizedString(source.expectedSha256)
  if (
    !workspaceRoot || !threadId ||
    (activeFilePath !== null && !activeFilePath) ||
    typeof documentEpoch !== 'number' || !Number.isInteger(documentEpoch) || documentEpoch < 0 ||
    typeof contentRevision !== 'number' || !Number.isInteger(contentRevision) || contentRevision < 0 ||
    (whiteboardId && (
      typeof whiteboardRevision !== 'number' || !Number.isInteger(whiteboardRevision) || whiteboardRevision < 0
    )) ||
    (expectedSha256 && !/^[a-f0-9]{64}$/.test(expectedSha256))
  ) return undefined
  return {
    workspaceRoot,
    activeFilePath,
    documentEpoch,
    contentRevision,
    threadId,
    ...(whiteboardId ? { whiteboardId } : {}),
    ...(whiteboardId && Number.isInteger(whiteboardRevision)
      ? { whiteboardRevision: whiteboardRevision as number }
      : {}),
    ...(expectedSha256 ? { expectedSha256 } : {})
  }
}

function normalizeQueuedMessage(value: unknown): QueuedUserMessage | null {
  if (!value || typeof value !== 'object') return null
  const source = value as Record<string, unknown>
  const id = normalizedString(source.id)
  const text = normalizedString(source.text)
  if (!id || !text) return null
  const paper = source.paperContext === undefined ? undefined : PaperTurnContextSchema.safeParse(source.paperContext)
  if (paper && !paper.success) return null
  if (source.gatewayBinding !== undefined && !HarnessGatewayBindingSchema.safeParse(source.gatewayBinding).success) return null
  const hasWriteContext = source.writeContext !== undefined
  const writeContext = normalizeWriteContext(source.writeContext)
  if (hasWriteContext && !writeContext) return null

  const deliveryState: QueuedMessageDeliveryState =
    source.deliveryState === 'paused' || source.deliveryState === 'starting' || source.deliveryState === 'in_flight' || source.deliveryState === 'failed'
    ? source.deliveryState
    : 'pending'
  const deliveryTurnId = normalizedString(source.deliveryTurnId)
  const deliveryUserMessageItemId = normalizedString(source.deliveryUserMessageItemId)
  const normalized: QueuedUserMessage = {
    ...(source as QueuedUserMessage),
    id,
    text,
    deliveryState
  }
  if (deliveryTurnId && deliveryState !== 'pending') normalized.deliveryTurnId = deliveryTurnId
  else delete normalized.deliveryTurnId
  if (deliveryUserMessageItemId && deliveryState !== 'pending') {
    normalized.deliveryUserMessageItemId = deliveryUserMessageItemId
  } else {
    delete normalized.deliveryUserMessageItemId
  }
  if (source.editIntent === 'cancelling' || source.editIntent === 'restoring') {
    normalized.editIntent = source.editIntent
    normalized.deliveryState = 'paused'
  } else delete normalized.editIntent
  if (source.serviceTier === 'priority' || source.serviceTier === 'ultrafast') normalized.serviceTier = source.serviceTier
  else delete normalized.serviceTier
  if (source.messageSource === 'design_continuation') {
    normalized.messageSource = 'design_continuation'
  } else {
    delete normalized.messageSource
  }
  const backgroundRuntimeText = typeof source.backgroundRuntimeText === 'string'
    ? source.backgroundRuntimeText
    : ''
  if (backgroundRuntimeText) normalized.backgroundRuntimeText = backgroundRuntimeText
  else delete normalized.backgroundRuntimeText
  const backgroundCheckpointRequestId = normalizedString(source.backgroundCheckpointRequestId)
  if (backgroundCheckpointRequestId) normalized.backgroundCheckpointRequestId = backgroundCheckpointRequestId
  else delete normalized.backgroundCheckpointRequestId
  const clientRequestId = normalizedString(source.clientRequestId)
  if (clientRequestId) normalized.clientRequestId = clientRequestId
  else delete normalized.clientRequestId
  if (source.waitForRuntimeAdmission === true) normalized.waitForRuntimeAdmission = true
  else delete normalized.waitForRuntimeAdmission
  const scheduledFor = normalizedString(source.scheduledFor)
  if (scheduledFor) normalized.scheduledFor = scheduledFor
  else delete normalized.scheduledFor
  const scheduleTimeZone = normalizedString(source.scheduleTimeZone)
  if (scheduleTimeZone && scheduledFor) normalized.scheduleTimeZone = scheduleTimeZone
  else delete normalized.scheduleTimeZone
  if ((source.scheduleMissedPolicy === 'pause' || source.scheduleMissedPolicy === 'send_immediately') && scheduledFor) {
    normalized.scheduleMissedPolicy = source.scheduleMissedPolicy
  } else {
    delete normalized.scheduleMissedPolicy
  }
  const scheduleMissedAt = normalizedString(source.scheduleMissedAt)
  if (scheduleMissedAt && scheduledFor) normalized.scheduleMissedAt = scheduleMissedAt
  else delete normalized.scheduleMissedAt
  if (isApprovalPolicy(source.approvalPolicy)) normalized.approvalPolicy = source.approvalPolicy
  else delete normalized.approvalPolicy
  if (isSandboxMode(source.sandboxMode)) normalized.sandboxMode = source.sandboxMode
  else delete normalized.sandboxMode
  if (isApprovalReviewer(source.approvalReviewer)) normalized.approvalReviewer = source.approvalReviewer
  else delete normalized.approvalReviewer
  if (paper?.success) normalized.paperContext = paper.data
  else delete normalized.paperContext
  if (writeContext) normalized.writeContext = writeContext
  else delete normalized.writeContext
  const placementTarget = normalizeDesignImagePlacementTarget(source.designImagePlacementTarget)
  if (placementTarget) normalized.designImagePlacementTarget = placementTarget
  else delete normalized.designImagePlacementTarget
  const expectedThreadId = normalizedString(source.expectedThreadId)
  if (expectedThreadId) normalized.expectedThreadId = expectedThreadId
  else delete normalized.expectedThreadId
  if (source.taskWorkspace !== undefined) {
    const workspace = source.taskWorkspace && typeof source.taskWorkspace === 'object'
      ? source.taskWorkspace as Record<string, unknown> : {}
    const workspaceId = normalizedString(workspace.workspaceId)
    // Keep a malformed requirement parked rather than dropping the message or isolation guard.
    normalized.taskWorkspace = { sourceRoot: normalizedString(workspace.sourceRoot),
      ...(workspaceId ? { workspaceId } : {}) }
  } else delete normalized.taskWorkspace
  const resume = source.subagentResume
  if (resume && typeof resume === 'object' && !Array.isArray(resume)) {
    const childId = normalizedString((resume as Record<string, unknown>).childId)
    const expectedResumeCount = (resume as Record<string, unknown>).expectedResumeCount
    if (
      childId &&
      typeof expectedResumeCount === 'number' &&
      Number.isInteger(expectedResumeCount) &&
      expectedResumeCount >= 0
    ) {
      normalized.subagentResume = { childId, expectedResumeCount }
    } else {
      delete normalized.subagentResume
    }
  } else {
    delete normalized.subagentResume
  }
  return normalized
}

export function normalizeQueuedMessageRegistry(raw: unknown): QueuedMessageRegistry {
  if (!raw || typeof raw !== 'object') return emptyQueuedMessageRegistry()
  const source = raw as { threads?: unknown }
  if (!source.threads || typeof source.threads !== 'object') return emptyQueuedMessageRegistry()

  const entries: Array<[string, QueuedMessageRegistry['threads'][string]]> = []
  for (const [threadIdKey, value] of Object.entries(source.threads as Record<string, unknown>)) {
    const threadId = normalizedString(threadIdKey)
    if (!threadId || !value || typeof value !== 'object') continue
    const record = value as { messages?: unknown; updatedAt?: unknown }
    if (!Array.isArray(record.messages)) continue
    const seenIds = new Set<string>()
    const messages = record.messages.flatMap((message) => {
      const normalized = normalizeQueuedMessage(message)
      if (normalized?.writeContext && normalized.writeContext.threadId !== threadId) {
        return []
      }
      if (!normalized || seenIds.has(normalized.id)) return []
      seenIds.add(normalized.id)
      return [normalized]
    })
    if (messages.length === 0) continue
    entries.push([
      threadId,
      {
        messages,
        updatedAt: normalizedString(record.updatedAt) || new Date(0).toISOString()
      }
    ])
  }

  return {
    version: 1,
    threads: Object.fromEntries(entries)
  }
}

export function readQueuedMessageRegistry(
  storage: BrowserStorageLike | null = browserStorage()
): QueuedMessageRegistry {
  if (!storage) return emptyQueuedMessageRegistry()
  try {
    const raw = storage.getItem(QUEUED_MESSAGE_REGISTRY_KEY)
    return normalizeQueuedMessageRegistry(raw ? JSON.parse(raw) : null)
  } catch {
    return emptyQueuedMessageRegistry()
  }
}

export function saveQueuedMessageRegistry(
  registry: QueuedMessageRegistry,
  storage: BrowserStorageLike | null = browserStorage()
): boolean {
  if (!storage) return true
  try {
    storage.setItem(
      QUEUED_MESSAGE_REGISTRY_KEY,
      JSON.stringify(normalizeQueuedMessageRegistry(registry))
    )
    return true
  } catch {
    return false
  }
}

export function queuedMessagesForThread(
  threadId: string,
  storage: BrowserStorageLike | null = browserStorage()
): QueuedUserMessage[] {
  const id = normalizedString(threadId)
  if (!id) return []
  return readQueuedMessageRegistry(storage).threads[id]?.messages ?? []
}

export function saveQueuedMessagesForThread(
  threadId: string,
  messages: readonly QueuedUserMessage[],
  storage: BrowserStorageLike | null = browserStorage()
): boolean {
  const id = normalizedString(threadId)
  if (!id) return true
  if (!storage) return true
  const registry = readQueuedMessageRegistry(storage)
  const threads = { ...registry.threads }
  const normalizedMessages = messages.flatMap((message) => {
    const normalized = normalizeQueuedMessage(message)
    return normalized ? [normalized] : []
  })
  if (normalizedMessages.length === 0) {
    delete threads[id]
  } else {
    delete threads[id]
    threads[id] = {
      messages: normalizedMessages,
      updatedAt: new Date().toISOString()
    }
  }
  return saveQueuedMessageRegistry({ version: 1, threads }, storage)
}

export function forgetQueuedMessagesForThread(
  threadId: string,
  storage: BrowserStorageLike | null = browserStorage()
): void {
  const id = normalizedString(threadId)
  if (!id || !storage) return
  const registry = readQueuedMessageRegistry(storage)
  if (!registry.threads[id]) return
  const threads = { ...registry.threads }
  delete threads[id]
  saveQueuedMessageRegistry({ version: 1, threads }, storage)
}

export function isPendingQueuedMessage(message: QueuedUserMessage): boolean {
  return !message.editIntent && (!message.deliveryState || message.deliveryState === 'pending')
}

/**
 * Pause every undelivered queued message after an interrupt. Runtime-owned
 * entries (marked by clientRequestId) keep their server-side turn identity so
 * remove/restore can still cancel the durable queued turn; purely local rows
 * drop their delivery markers as before.
 */
export function pauseQueuedMessagesForInterrupt(
  messages: readonly QueuedUserMessage[]
): QueuedUserMessage[] {
  return messages.map((message) => {
    if (message.scheduledFor) return message
    if (message.deliveryState === 'in_flight') {
      // Runtime-owned entry: keep its server turn identity so remove/restore
      // can still cancel the durable queued turn behind it.
      return { ...message, deliveryState: 'paused' as const }
    }
    if (message.deliveryState && message.deliveryState !== 'pending') return message
    const paused = { ...message, deliveryState: 'paused' as const }
    delete paused.deliveryTurnId
    delete paused.deliveryUserMessageItemId
    return paused
  })
}

/**
 * Collect the item ids of user blocks currently in the timeline. These are the
 * durable identities a queued item is matched against once its turn starts.
 */
export function userMessageItemIdsFromBlocks(
  blocks: readonly ChatBlock[] | undefined
): ReadonlySet<string> {
  const ids = new Set<string>()
  for (const block of blocks ?? []) {
    if (block.kind === 'user') ids.add(block.id)
  }
  return ids
}

/**
 * A `starting`/`in_flight` queue item has left the waiting queue once the
 * runtime is actually executing its turn: its delivery turn id equals the live
 * turn, or its delivery user-message item id already appears in the timeline.
 * Later turns stay queued because their delivery turn id differs from the live
 * turn and their user item has not been emitted yet.
 */
export function queuedMessageStartedByRuntime(
  message: QueuedUserMessage,
  runtime: { turnId?: string | null; userMessageItemIds?: ReadonlySet<string> }
): boolean {
  if (message.steeringRequest) return false
  const state = message.deliveryState
  if (state !== 'starting' && state !== 'in_flight') return false
  const liveTurnId = normalizedString(runtime.turnId)
  const deliveryTurnId = normalizedString(message.deliveryTurnId)
  if (liveTurnId && deliveryTurnId && deliveryTurnId === liveTurnId) return true
  const deliveryUserMessageItemId = normalizedString(message.deliveryUserMessageItemId)
  if (deliveryUserMessageItemId && runtime.userMessageItemIds?.has(deliveryUserMessageItemId)) {
    return true
  }
  return false
}

/**
 * Drop queue items the runtime has already started, preserving the original
 * array reference when nothing changes so callers can cheaply detect a no-op.
 */
export function consumeQueuedMessagesStartedByRuntime(
  messages: readonly QueuedUserMessage[] | undefined,
  runtime: { turnId?: string | null; userMessageItemIds?: ReadonlySet<string> }
): QueuedUserMessage[] | undefined {
  if (!messages) return undefined
  let changed = false
  const kept: QueuedUserMessage[] = []
  for (const message of messages) {
    if (queuedMessageStartedByRuntime(message, runtime)) {
      changed = true
    } else {
      kept.push(message)
    }
  }
  return changed ? kept : (messages as QueuedUserMessage[])
}

/**
 * Reconcile durable delivery markers against the runtime's current thread state.
 * A runtime-started in-flight item is removed; a settled in-flight item is
 * removed; an interrupted pre-send item is returned to pending so it cannot be
 * silently lost after an app restart.
 */
export type RuntimeQueuedTurnsSnapshot = readonly RuntimeQueuedTurnRef[] & {
  readonly queueBlocked?: boolean
}

export function reconcileQueuedMessages(
  messages: readonly QueuedUserMessage[],
  runtime: { busy: boolean; turnId?: string | null; blocks?: readonly ChatBlock[]; queueBlocked?: boolean },
  runtimeQueuedTurns?: RuntimeQueuedTurnsSnapshot
): QueuedUserMessage[] {
  const activeTurnId = normalizedString(runtime.turnId)
  const liveUserItemIds = userMessageItemIdsFromBlocks(runtime.blocks)
  const serverQueueBlocked =
    runtime.queueBlocked === true ||
    runtimeQueuedTurns?.queueBlocked === true ||
    Boolean(runtimeQueuedTurns?.some((turn) => turn.queueBlocked === true))
  const queuedTurnByClientRequestId = new Map<string, string>()
  const queuedTurnById = new Map<string, RuntimeQueuedTurnRef>()
  const queuedTurnIds = new Set<string>()
  for (const turn of runtimeQueuedTurns ?? []) {
    if (turn.status && turn.status !== 'queued') continue
    queuedTurnIds.add(turn.turnId)
    queuedTurnById.set(turn.turnId, turn)
    const requestId = normalizedString(turn.clientRequestId)
    if (requestId) queuedTurnByClientRequestId.set(requestId, turn.turnId)
  }
  const matchedTurnIds = new Set<string>()
  const reconciled: QueuedUserMessage[] = []
  for (const message of messages) {
    const state = message.deliveryState ?? 'pending'
    if (message.steeringRequest) { reconciled.push(message); continue }
    const receipt = runtimeQueuedTurns?.find((turn) =>
      turn.turnId === message.deliveryTurnId || Boolean(message.clientRequestId && turn.clientRequestId === message.clientRequestId))
    if (message.editIntent) {
      if (receipt?.status === 'running' || receipt?.status === 'completed' ||
        (receipt?.status === 'aborted' && receipt.terminalCode !== 'queue_cancelled')) continue
      reconciled.push({ ...message, deliveryState: 'paused',
        ...(receipt?.terminalCode === 'queue_cancelled' ? { editIntent: 'restoring' as const } : {}) })
      continue
    }
    if (receipt?.status === 'admission_pending') {
      reconciled.push({ ...message, deliveryState: 'starting', deliveryTurnId: receipt.turnId })
      continue
    }
    if (receipt?.status === 'failed') {
      reconciled.push({ ...message, deliveryState: 'failed', deliveryTurnId: receipt.turnId,
        errorCode: receipt.terminalCode ?? 'queued_turn_failed' })
      continue
    }
    if (receipt?.status === 'running' || receipt?.status === 'completed' || receipt?.status === 'aborted') continue
    // A terminal failure stays failed across reconciliation; only an explicit
    // user retry or removal moves it.
    if (state === 'failed') {
      reconciled.push({
        ...message,
        deliveryState: 'failed'
      })
      continue
    }
    if (state === 'starting' && message.clientRequestId && !message.deliveryTurnId &&
      !queuedTurnByClientRequestId.has(message.clientRequestId) && runtime.busy) {
      reconciled.push(message)
      continue
    }
    // Admission persists user items before execution. The authoritative queue
    // wins over stale active-turn ids and timeline item presence. Preserve
    // explicit interrupt state while retaining the server-side identity.
    const rowClientRequestId = normalizedString(message.clientRequestId)
    const runtimeTurnId =
      (rowClientRequestId && queuedTurnByClientRequestId.get(rowClientRequestId)) ||
      (message.deliveryTurnId && queuedTurnIds.has(message.deliveryTurnId)
        ? message.deliveryTurnId
        : undefined)
    if (runtimeTurnId) {
      matchedTurnIds.add(runtimeTurnId)
      const runtimeTurn = queuedTurnById.get(runtimeTurnId) ?? receipt
      const nextScheduledFor = runtimeTurn?.scheduledFor?.trim() || undefined
      const isScheduled = Boolean(nextScheduledFor)
      const blocked = !isScheduled && (receipt?.queueBlocked === true || serverQueueBlocked)
      const updated: QueuedUserMessage = {
        ...message,
        deliveryState: !isScheduled && (state === 'paused' || blocked) ? 'paused' : 'in_flight',
        deliveryTurnId: runtimeTurnId
      }
      if (nextScheduledFor) {
        updated.scheduledFor = nextScheduledFor
        if (runtimeTurn?.scheduleTimeZone) updated.scheduleTimeZone = runtimeTurn.scheduleTimeZone
        else delete updated.scheduleTimeZone
        if (runtimeTurn?.scheduleMissedPolicy) updated.scheduleMissedPolicy = runtimeTurn.scheduleMissedPolicy
        else delete updated.scheduleMissedPolicy
        if (runtimeTurn?.scheduleMissedAt) updated.scheduleMissedAt = runtimeTurn.scheduleMissedAt
        else delete updated.scheduleMissedAt
      } else {
        delete updated.scheduledFor
        delete updated.scheduleTimeZone
        delete updated.scheduleMissedPolicy
        delete updated.scheduleMissedAt
      }
      reconciled.push(updated)
      continue
    }
    if (queuedMessageStartedByRuntime(message, {
      turnId: activeTurnId || null,
      userMessageItemIds: liveUserItemIds
    })) {
      continue
    }
    if (runtimeQueuedTurns !== undefined && !receipt && message.clientRequestId &&
      state === 'in_flight' && !queueAdmissionPending(message.id)) {
      const nextState = serverQueueBlocked && !runtime.busy ? 'paused' as const : 'pending' as const
      const retained = { ...message, deliveryState: nextState }
      delete retained.deliveryTurnId
      delete retained.deliveryUserMessageItemId
      reconciled.push(retained)
      continue
    }
    if (state === 'pending' || state === 'paused') {
      const effectiveState = state === 'pending' && serverQueueBlocked && !runtime.busy
        ? 'paused' as const
        : state
      // A runtime-owned paused entry (interrupt after enqueueIfBusy admission)
      // keeps its server turn identity so remove/restore can cancel the
      // durable queued turn behind it.
      if (effectiveState === 'paused' && message.clientRequestId) {
        const paused = { ...message, deliveryState: 'paused' as const }
        reconciled.push(paused)
        continue
      }
      if (
        message.deliveryState === effectiveState &&
        !message.deliveryTurnId &&
        !message.deliveryUserMessageItemId
      ) {
        reconciled.push(message)
      } else {
        const retained = { ...message, deliveryState: effectiveState }
        delete retained.deliveryTurnId
        delete retained.deliveryUserMessageItemId
        reconciled.push(retained)
      }
      continue
    }
    if (state === 'starting') {
      if (!runtime.busy) {
        const nextState = serverQueueBlocked ? 'paused' as const : 'pending' as const
        const pending = { ...message, deliveryState: nextState }
        delete pending.deliveryTurnId
        delete pending.deliveryUserMessageItemId
        reconciled.push(pending)
        continue
      }
      reconciled.push({
        ...message,
        deliveryState: 'in_flight',
        ...(activeTurnId ? { deliveryTurnId: activeTurnId } : {})
      })
      continue
    }
    if (!runtime.busy) {
      if (
        message.deliveryState === 'in_flight' &&
        message.deliveryTurnId &&
        message.deliveryTurnId !== activeTurnId &&
        message.clientRequestId
      ) {
        // Runtime-queue ownership (clientRequestId marks an enqueueIfBusy
        // admission): the server drains this entry, so a local reset to
        // pending would double-send. Entries without the marker keep the
        // historical evidence-based settlement below.
        reconciled.push(message)
        continue
      }
      const deliveryTurnId = normalizedString(message.deliveryTurnId)
      const deliveryUserMessageItemId = normalizedString(message.deliveryUserMessageItemId)
      const wasAccepted = runtime.blocks?.some((block) =>
        (deliveryUserMessageItemId && block.kind === 'user' && block.id === deliveryUserMessageItemId) ||
        (deliveryTurnId && 'turnId' in block && block.turnId === deliveryTurnId) ||
        (deliveryTurnId && block.kind === 'user' && block.meta?.turnId === deliveryTurnId)
      ) === true
      if (wasAccepted) continue
      const pending = { ...message, deliveryState: 'pending' as const }
      delete pending.deliveryTurnId
      delete pending.deliveryUserMessageItemId
      reconciled.push(pending)
      continue
    }
    const deliveryTurnId = normalizedString(message.deliveryTurnId)
    if (deliveryTurnId && activeTurnId && deliveryTurnId !== activeTurnId) {
      // Parked runtime-queue entry: the active turn belongs to an earlier
      // message, this one still waits in the server-side queue.
      reconciled.push(message)
      continue
    }
    const resolvedTurnId = deliveryTurnId || activeTurnId
    if (message.deliveryState === 'in_flight' && message.deliveryTurnId === resolvedTurnId) {
      reconciled.push(message)
      continue
    }
    reconciled.push({
      ...message,
      deliveryState: 'in_flight',
      ...(resolvedTurnId
        ? { deliveryTurnId: resolvedTurnId }
        : {})
    })
  }
  if (runtimeQueuedTurns) {
    for (const turn of runtimeQueuedTurns) {
      if ((turn.status && turn.status !== 'queued') || !turn.scheduledFor || matchedTurnIds.has(turn.turnId)) {
        continue
      }
      const promptText = normalizedString(turn.prompt) || normalizedString(turn.displayText)
      if (!promptText) continue
      const displayText = normalizedString(turn.displayText)
      reconciled.push({
        id: `sched-${turn.turnId}`,
        text: promptText,
        ...(displayText && displayText !== promptText ? { displayText } : {}),
        ...(turn.clientRequestId ? { clientRequestId: turn.clientRequestId } : {}),
        deliveryState: 'in_flight',
        deliveryTurnId: turn.turnId,
        scheduledFor: turn.scheduledFor,
        ...(turn.scheduleTimeZone ? { scheduleTimeZone: turn.scheduleTimeZone } : {}),
        ...(turn.scheduleMissedPolicy ? { scheduleMissedPolicy: turn.scheduleMissedPolicy } : {}),
        ...(turn.scheduleMissedAt ? { scheduleMissedAt: turn.scheduleMissedAt } : {}),
        ...(turn.model ? { model: turn.model } : {}),
        ...(turn.mode ? { mode: turn.mode } : {})
      })
    }
    const position = new Map(runtimeQueuedTurns.filter((turn) => !turn.status || turn.status === 'queued')
      .map((turn, index) => [turn.turnId, turn.position ?? index]))
    const owned = reconciled.filter((row) => row.deliveryTurnId && position.has(row.deliveryTurnId))
      .sort((a, b) => position.get(a.deliveryTurnId!)! - position.get(b.deliveryTurnId!)!)
    let index = 0
    return reconciled.map((row) => row.deliveryTurnId && position.has(row.deliveryTurnId) ? owned[index++] : row)
  }
  return reconciled
}

/**
 * A lightweight reference to one durable queued turn, as returned by the
 * runtime's `GET /v1/threads/:id/queued-turns` endpoint.
 */
export type RuntimeQueuedTurnRef = {
  turnId: string
  clientRequestId?: string
  position?: number
  status?: string
  terminalCode?: string
  queueBlocked?: boolean
  scheduledFor?: string
  scheduleTimeZone?: string
  scheduleMissedPolicy?: 'pause' | 'send_immediately'
  scheduleMissedAt?: string
  prompt?: string
  displayText?: string
  model?: string
  mode?: string
}

/**
 * Best-effort fetch of the runtime queue for a thread. Returns `undefined` when
 * the provider does not support queue lookup or the call fails, so callers can
 * fall back to evidence-based reconciliation without blocking thread loading.
 */
export async function fetchRuntimeQueuedTurnsBestEffort(
  provider: {
    getQueuedTurns?: (threadId: string) => Promise<{
      queuedTurns: readonly RuntimeQueuedTurnRef[]; settledTurns?: readonly RuntimeQueuedTurnRef[]
      pendingAdmissions?: readonly RuntimeQueuedTurnRef[]
      queueBlocked?: boolean
    }>
  },
  threadId: string
): Promise<RuntimeQueuedTurnsSnapshot | undefined> {
  if (typeof provider.getQueuedTurns !== 'function') return undefined
  try {
    const response = await provider.getQueuedTurns(threadId)
    const queued = response.queueBlocked
      ? response.queuedTurns.map((turn) => ({ ...turn, queueBlocked: true }))
      : response.queuedTurns
    const combined: RuntimeQueuedTurnRef[] = [
      ...queued,
      ...(response.settledTurns ?? []),
      ...(response.pendingAdmissions ?? []).map((turn) => ({ ...turn, status: 'admission_pending' }))
    ]
    return response.queueBlocked
      ? Object.assign(combined, { queueBlocked: true as const })
      : combined
  } catch {
    return undefined
  }
}
