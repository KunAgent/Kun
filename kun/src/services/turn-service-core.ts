import { TurnConflictError } from './turn-conflict-error.js'
import { isQueueExecutionBlocked, threadStatusForRecord } from '../domain/queue-execution-state.js'
import { nativeFollowUpOperations } from './native-followup-admission.js'
import type { NativeFollowUpAdmission } from '../contracts/native-followup-requests.js'
import type { ThreadAgentSurface, ThreadRecord, ThreadStatus } from '../contracts/threads.js'
export { fingerprintStartTurnRequest, canonicalizeFingerprintValue } from '../domain/turn-request-fingerprint.js'
import type {
  CompactRequest,
  CompactResponse,
  RewindThreadResponse,
  StartTurnRequest,
  StartTurnResponse,
  SteeringEntry,
  Turn,
  GraphPlanningLifecycle,
  TurnStatus
} from '../contracts/turns.js'
import type { TurnItem, UserMessageSource } from '../contracts/items.js'
import type { WriteTurnContext } from '../contracts/write-turn-context.js'
import type { RuntimeErrorSeverity } from '../contracts/errors.js'
import type { ThreadExecutionLease } from '../contracts/runtime-flavor.js'
import type { SessionStore } from '../ports/session-store.js'
import type { ThreadStore } from '../ports/thread-store.js'
import type { MigrationMaintenanceLock } from '../ports/migration-maintenance-lock.js'
import {
  ThreadExecutionBusyError,
  type ThreadExecutionLeasePort
} from '../ports/thread-execution-lease.js'
import type { IdGenerator } from '../ports/id-generator.js'
import type { ModelClient } from '../ports/model-client.js'
import type { ImmutablePrefix } from '../cache/immutable-prefix.js'
import type { AttachmentStore } from '../attachments/attachment-store.js'
import type { InflightTracker } from '../loop/inflight-tracker.js'
import type { SteeringQueue } from '../loop/steering-queue.js'
import type { ModelCapabilityMetadata } from '../contracts/capabilities.js'
import type { ContextWindowTurnModes } from './context-window-turn-modes.js'
import type { ContextWindowService } from './context-window-service.js'
import { ContextCompactor, extractSkillPins } from '../loop/context-compactor.js'
import {
  effectiveHistoryAfterLatestCompaction,
  insertCompactionIntoVisibleHistory
} from '../loop/compaction-history.js'
import {
  resolveCoherentProviderAccount,
  resolveCompactionModel,
  summarizeCompactionWithModel
} from '../loop/compaction-summary.js'
import type { ContextCompactionConfig } from '../loop/model-context-profile.js'
import { reserveExtensionModelRequest } from '../loop/turn-budget-gate.js'
import { makeGoalContextItem, makeUserItem, makeErrorItem } from '../domain/item.js'
import { appendTurnItem, createTurnRecord, finishTurn, replaceTurnItem, startTurn as startTurnRecord } from '../domain/turn.js'
import { finalizeTurnItems } from '../domain/turn-item-finalization.js'
import { touchThread } from '../domain/thread.js'
import type { RuntimeEventRecorder } from './runtime-event-recorder.js'
import type { UsageService } from './usage-service.js'
import { createImmutablePrefix } from '../cache/immutable-prefix.js'
import { rewriteItemHistoryWithRetry } from './history-commit-coordinator.js'
import { withThreadStoreMutation } from './thread-mutation-coordinator.js'
import type { ThreadLifecycleFence } from './thread-lifecycle-fence.js'
import { ThreadItemProjectionService } from './thread-item-projection.js'
import { ComposerContextAttachmentSchema } from '../contracts/composer-context.js'
import {
  goalContextInstruction,
  goalContextKey
} from '../loop/continuation-instructions.js'
import { installServiceOperations } from './service-operation-install.js'
import { turnServiceAdmissionOperations } from './turn-service-admission-operations.js'
import { turnServiceSteeringOperations } from './turn-service-steering-operations.js'
import { turnServiceCompactionOperations } from './turn-service-compaction-operations.js'
import { turnServicePruneOperations } from './turn-service-prune-operations.js'
import type { ThreadSnapshotStore } from './thread-snapshot-store.js'
import { turnServiceGraphOperations } from './turn-service-graph-operations.js'
import { turnServiceQueuedEditOperations } from './turn-service-queued-edit.js'
import { turnServiceQueueControlOperations } from './turn-service-queue-control.js'
import { turnServiceQueueOperations } from './turn-service-queue-operations.js'
import { turnServiceRuntimeStateOperations } from './turn-service-runtime-state-operations.js'
import { turnServiceItemPersistenceOperations } from './turn-service-item-persistence-operations.js'
import type { TurnServiceOperations } from './turn-service-operations-contract.js'

export type TurnServiceDeps = {
  /** Manager serializes this operation against stop/takeover, not just a preflight read. */
  withFollowUpAdmission?: <T>(input: { thread: ThreadRecord; admission: NativeFollowUpAdmission; stage: 'enqueue' | 'promote' }, operation: () => Promise<T>) => Promise<T>
  threadStore: ThreadStore
  sessionStore: SessionStore
  events: RuntimeEventRecorder
  inflight: InflightTracker
  steering: SteeringQueue
  compactor: ContextCompactor
  model?: ModelClient
  usage?: UsageService
  prefix?: ImmutablePrefix
  attachmentStore?: () => AttachmentStore | undefined
  /** Resolve review references to immutable host-authored per-turn content. */
  resolveReviewRequests?: import('./review-composer-context.js').ReviewContextResolver
  /** Verify a durable Write document reference at promotion; null means valid. */
  writeDocumentGuard?: (context: WriteTurnContext) => Promise<string | null>
  defaultModel?: string
  contextCompaction?: ContextCompactionConfig
  /** Maximum number of active turns this in-process runtime may admit. */
  maxConcurrentTurns?: number
  /** Reject turn admission while this thread is being destructively removed. */
  lifecycleFence?: ThreadLifecycleFence
  migrationMaintenance?: MigrationMaintenanceLock
  /** Cross-runtime ownership fence supplied by the stable Service Manager. */
  executionLeases?: ThreadExecutionLeasePort
  /** Dispose machine-local continuation state after a successful manual compaction. */
  onCompacted?: (threadId: string) => Promise<void>
  /** Per-turn context-window mode snapshots frozen at turn admission. */
  contextWindowModes?: ContextWindowTurnModes
  /** Window service used to register summary boundaries after manual compaction. */
  contextWindows?: ContextWindowService
  /**
   * Resolve effective model capabilities for the route a turn would use.
   * Window-mode and model-initiated compact admission fail closed when the
   * route cannot execute tools.
   */
  modelCapabilities?: (model: string, providerId?: string) => ModelCapabilityMetadata
  /**
   * Provider-kind lookup used to freeze `harnessId` at turn admission.
   * Optional so test scaffolds keep working; absent => every provider id maps
   * to the native loop.
   */
  providerKinds?: () => import('../harness/resolve-turn-harness.js').ProviderKindsView
  gatewayAliasProfilesEnabled?: () => boolean
  resolveGatewayAliasModel?: (binding: import('../contracts/harness-gateway-binding.js').HarnessGatewayBinding) => string | undefined
  /** Optional harness catalog used to pick the default credential mode. */
  harnessCatalog?: { get(id: string): import('../contracts/harness.js').HarnessDefinition | undefined; isProfileEnabled?(route: Pick<import('../contracts/harness.js').HarnessRoute, 'harnessId' | 'credentialMode' | 'providerId' | 'gatewayBinding'>): boolean }
  /** Resolve durable Graph ownership without coupling TurnService to the Graph store. */
  resolveGraphLeadRun?: (input: {
    threadId: string
    turnId: string
  }) => Promise<{
    runId: string
    lastEventSeq: number
    terminal: boolean
    supervisionPending?: boolean
  } | null>
  createGraphPlanningDraft?: (input: {
    threadId: string
    sourceTurnId: string
    goal: string
    workspace?: string
  }) => Promise<GraphPlanningLifecycle>
  /** Resolve the latest durable draft so stale turn metadata can self-heal after restart. */
  resolveGraphPlanningDraft?: (input: {
    threadId: string
    sourceTurnId: string
  }) => Promise<GraphPlanningLifecycle | null>
  transitionGraphPlanningDraft?: (input: {
    threadId: string
    sourceTurnId: string
    action: 'suspend' | 'resume' | 'cancel'
  }) => Promise<GraphPlanningLifecycle | null>
  /**
   * Durably cancel any GraphRun owned by this source turn before the source
   * turn itself is persisted as aborted. This ordering is the explicit Stop
   * fence: a process exit between the two writes can never leave an aborted
   * source turn attached to a still-completing run.
   */
  cancelGraphSourceRuns?: (input: {
    threadId: string
    sourceTurnId: string
  }) => Promise<void>
  /** Runtime data directory; enables full pre-prune snapshots and previews. */
  dataDir?: string
  /** Snapshot store shared with the maintenance runtime; enables prune/restore. */
  snapshots?: ThreadSnapshotStore
  ids: IdGenerator
  nowIso: () => string
}

export { TurnConflictError } from './turn-conflict-error.js'

export class TurnInProgressError extends TurnConflictError {
  constructor(message: string) {
    super(message)
    this.name = 'TurnInProgressError'
  }
}

export class ThreadClosingError extends TurnConflictError {
  constructor(readonly threadId: string) {
    super(`thread is closing: ${threadId}`)
    this.name = 'ThreadClosingError'
  }
}

export class TaskSurfaceLockedError extends TurnConflictError {
  constructor(
    readonly lockedSurface: ThreadAgentSurface,
    readonly requestedSurface: ThreadAgentSurface
  ) {
    super(`task surface is locked to ${lockedSurface}; received ${requestedSurface}`)
    this.name = 'TaskSurfaceLockedError'
  }
}

export class DesignProfileLockedError extends TurnConflictError {
  constructor(
    readonly lockedAtTurnId: string,
    readonly details: {
      lockedDocumentId?: string
      lockedBoardArtifactId?: string
      mismatch?: 'profile' | 'document-target'
    } = {}
  ) {
    super('Design task profile is locked and does not match the submitted profile')
    this.name = 'DesignProfileLockedError'
  }
}

/**
 * The serve runtime has accepted as many active turns as it is configured to
 * execute. Unlike a per-thread conflict, callers may retry this on another
 * thread after any active turn settles.
 */
export class TurnCapacityError extends Error {
  constructor(readonly maxConcurrentTurns: number) {
    super(`runtime turn capacity reached (${maxConcurrentTurns} active turns); retry after a turn finishes`)
    this.name = 'TurnCapacityError'
  }
}

export type TerminalTurnStatus = Extract<TurnStatus, 'completed' | 'failed' | 'aborted'>

/**
 * Authoritative result of attempting to persist a terminal state. Callers
 * must use this rather than assuming their requested status won a race with
 * interrupt, delete, or another execution owner.
 */
export type TurnSettlement =
  | { kind: 'applied'; status: TerminalTurnStatus; error?: string }
  | { kind: 'already_terminal'; status: TerminalTurnStatus; error?: string }
  | { kind: 'missing' }

export type GraphLeadSuspensionResult =
  | 'not_graph'
  | 'graph_terminal'
  | 'pending_steering'
  | 'supervision_pending'
  | 'suspended'
  | 'suspended_pending_supervision'

export type GraphLeadResumeResult = 'resumed' | 'already_running'

export const HOST_SHUTDOWN_TURN_SUSPENSION_CODE = 'host_shutdown_turn_suspension'
export const OWNER_LEASE_EXPIRED_TURN_ABORT_CODE = 'owner_lease_expired'

export type OwnerLeaseExpiredTurnAbortReason = {
  code: typeof OWNER_LEASE_EXPIRED_TURN_ABORT_CODE
  ownerFlavor: string
  ownerInstanceId: string
}

export function hostShutdownTurnSuspensionReason(): { code: string } {
  return { code: HOST_SHUTDOWN_TURN_SUSPENSION_CODE }
}

/** True only for the process-local abort used to park work during host shutdown. */
export function isHostShutdownTurnSuspension(signal: AbortSignal): boolean {
  const reason = signal.reason
  return Boolean(
    reason &&
    typeof reason === 'object' &&
    'code' in reason &&
    reason.code === HOST_SHUTDOWN_TURN_SUSPENSION_CODE
  )
}

export function ownerLeaseExpiredTurnAbortReason(input: {
  ownerFlavor: string
  ownerInstanceId: string
}): OwnerLeaseExpiredTurnAbortReason {
  return {
    code: OWNER_LEASE_EXPIRED_TURN_ABORT_CODE,
    ownerFlavor: input.ownerFlavor,
    ownerInstanceId: input.ownerInstanceId
  }
}

export function ownerLeaseExpiredTurnAbortFrom(
  signal: AbortSignal
): OwnerLeaseExpiredTurnAbortReason | null {
  const reason = signal.reason
  if (!reason || typeof reason !== 'object') return null
  if (!('code' in reason) || reason.code !== OWNER_LEASE_EXPIRED_TURN_ABORT_CODE) return null
  if (!('ownerFlavor' in reason) || typeof reason.ownerFlavor !== 'string') return null
  if (!('ownerInstanceId' in reason) || typeof reason.ownerInstanceId !== 'string') return null
  return {
    code: OWNER_LEASE_EXPIRED_TURN_ABORT_CODE,
    ownerFlavor: reason.ownerFlavor,
    ownerInstanceId: reason.ownerInstanceId
  }
}

export function ownerLeaseExpiredTurnMessage(reason: OwnerLeaseExpiredTurnAbortReason): string {
  return `Turn owner ${reason.ownerFlavor}/${reason.ownerInstanceId} stopped heartbeating.`
}

/**
 * Keep a finite backstop for one serve process while allowing a desktop user
 * to work across effectively all of their active conversations by default.
 */
export const DEFAULT_MAX_CONCURRENT_TURNS = 256

export type TurnCapacitySnapshot = {
  activeTurns: number
  queuedTurns: number
  maxConcurrentTurns: number
  busy: boolean
}

/**
 * Turn service: owns the turn lifecycle (start, finish, abort, steer,
 * compact). The service is the only place that emits turn lifecycle
 * events; the agent loop calls into it instead of mutating state
 * directly.
 */
export class TurnService {
  private deps: TurnServiceDeps
  private readonly leasedTurns = new Map<string, ThreadExecutionLease>()
  private readonly inflightTurns = new Map<string, AbortController>()
  private readonly pendingTurnAborts = new Map<string, unknown>()
  private readonly localInterruptions = new Set<string>()
  /** Turn ids that own one global admission slot. */
  private readonly admittedTurnThreads = new Map<string, string>()

  declare private findIdempotentStart: (input: {
    threadId: string
    request: StartTurnRequest
  }, requestFingerprint: string | undefined) => Promise<StartTurnResponse | null>
  declare private idempotentStartFromThread: (thread: ThreadRecord, request: StartTurnRequest, requestFingerprint: string | undefined, allowNativeRetry?: boolean) => StartTurnResponse | null
  declare private isRetryableFailedAdmission: (turn: Turn) => boolean
  declare private idempotentStartFromTurn: (
    turn: Turn,
    request: StartTurnRequest,
    requestFingerprint: string | undefined,
    threadAgentSurface?: ThreadAgentSurface
  ) => StartTurnResponse | null
  declare private resumeGraphTurnForSteering: (input: {
    threadId: string
    turnId: string
  }) => Promise<void>
  declare private beginGraphSteeringResume: (turnId: string) => void
  declare private endGraphSteeringResume: (turnId: string) => void
  declare private hasGraphSteeringResume: (turnId: string) => boolean
  declare private appendItem: (threadId: string, item: TurnItem) => Promise<void>
  declare private upsertThread: (threadId: string, mutator: (current: ThreadRecord) => ThreadRecord) => Promise<void>
  declare private withThreadMutation: <T>(threadId: string, operation: () => Promise<T>) => Promise<T>
  declare private withQueueDataMutation: <T>(threadId: string, operation: () => Promise<T>) => Promise<T>
  declare private commitThreadRecordCAS: (next: ThreadRecord, expectedRevision: number) => Promise<{ applied: boolean }>
  declare private markTurnAdmissionCompleted: (
    threadId: string,
    turnId: string,
    locks: Partial<Pick<
      ThreadRecord,
      'agentSurface' | 'designProfile' | 'approvalPolicy' | 'sandboxMode' | 'approvalReviewer'
    >>
  ) => Promise<ThreadRecord>
  declare private rollbackPendingAdmission: (threadId: string, turnId: string) => Promise<boolean>
  declare private persistQueuedTurnRecord: (
    thread: ThreadRecord,
    input: { threadId: string; request: StartTurnRequest },
    allocatedTurnId?: string,
    attachmentAliases?: import('../contracts/attachment-aliases.js').AttachmentAliases,
    nativeFollowUp?: NativeFollowUpAdmission
  ) => Promise<{ turnId: string; userItem: TurnItem }>
  declare private completeQueuedTurnAdmission: (input: {
    threadId: string
    request: StartTurnRequest
    attemptedTurnId: string
    userItem: TurnItem
  }) => Promise<StartTurnResponse>
  declare private tryAdmitTurn: (turnId: string, threadId: string) => boolean
  declare private clearRuntimeTurnState: (threadId: string, turnId: string, options?: { abort?: boolean; releaseLease?: boolean; settlementStatus?: TerminalTurnStatus } ) => void
  declare private releaseRuntimeTurnExecution: (threadId: string, turnId: string, options?: { abort?: boolean; releaseLease?: boolean; settlementStatus?: TerminalTurnStatus } ) => void
  declare private finalizeOpenItems: (turn: Turn, status: Extract<TurnStatus, 'completed' | 'failed' | 'aborted'>) => Turn
  declare private discardTurnItems: (threadId: string, turnId: string) => Promise<void>
  declare private finalizePersistedOpenItems: (threadId: string, turnId: string, status: Extract<TurnStatus, 'completed' | 'failed' | 'aborted'>) => Promise<void>
  declare private keepUserItems: (items: TurnItem[]) => TurnItem[]

  private readonly threadItems: ThreadItemProjectionService
  /** Steering requests that are restoring a parked Graph lease before enqueueing. */
  private readonly graphSteeringResumeFences = new Map<string, number>()
  /** New turn/Graph execution admission is permanently closed once host shutdown starts. */
  private executionAdmissionClosed = false
  private activeExecutionAdmissions = 0
  private readonly executionAdmissionIdleWaiters = new Set<() => void>()
  private maxConcurrentTurns: number
  /** Late-bound queue drain trigger; the serve runtime installs it once its
   * agent-loop dispatcher exists. Receives the terminal status so the
   * dispatcher can distinguish capacity wake-ups from queue pauses. */
  private onTurnSettledHook:
    | ((threadId: string, status: TerminalTurnStatus) => void | Promise<void>)
    | null = null
  /** Late-bound hook fired after a queued turn record is durably committed;
   * lets the dispatcher promote it (or start it directly when the thread went
   * idle between the busy decision and the queue write). */
  private onTurnQueuedHook: ((threadId: string) => void | Promise<void>) | null = null

  /** Installed by the serve runtime; invoked after terminal settlement. */
  setTurnSettledHook(
    hook: (threadId: string, status: TerminalTurnStatus) => void | Promise<void>
  ): void {
    this.onTurnSettledHook = hook
  }

  notifyTurnSettled(threadId: string, status: TerminalTurnStatus): void {
    const hook = this.onTurnSettledHook
    if (!hook) return
    Promise.resolve()
      .then(() => hook(threadId, status))
      .catch((error) => {
        console.warn(
          `[kun] queued-turn drain failed for ${threadId}: ` +
          `${error instanceof Error ? error.message : String(error)}`
        )
      })
  }

  /** Installed by the serve runtime; invoked after a durable queue commit. */
  setTurnQueuedHook(hook: (threadId: string) => void | Promise<void>): void {
    this.onTurnQueuedHook = hook
  }

  notifyTurnQueued(threadId: string): void {
    const hook = this.onTurnQueuedHook
    if (!hook) return
    Promise.resolve()
      .then(() => hook(threadId))
      .catch((error) => {
        console.warn(
          `[kun] queued-turn promotion failed for ${threadId}: ` +
          `${error instanceof Error ? error.message : String(error)}`
        )
      })
  }

  constructor(deps: TurnServiceDeps) {
    this.deps = deps
    this.threadItems = new ThreadItemProjectionService({
      threadStore: deps.threadStore,
      sessionStore: deps.sessionStore,
      nowIso: deps.nowIso
    })
    this.maxConcurrentTurns = normalizeMaxConcurrentTurns(deps.maxConcurrentTurns)
  }

  /** Install the host-owned follow-up fence once the Rooms coordinator exists. */
  setFollowUpAdmissionGuard(guard: NonNullable<TurnServiceDeps['withFollowUpAdmission']>): void {
    if (this.deps.withFollowUpAdmission) throw new Error('follow-up admission guard is already configured')
    this.deps.withFollowUpAdmission = guard
  }

  registerInflightTurn(turnId: string, controller = new AbortController()): AbortController {
    this.inflightTurns.set(turnId, controller)
    if (this.pendingTurnAborts.has(turnId)) {
      const reason = this.pendingTurnAborts.get(turnId)
      this.pendingTurnAborts.delete(turnId)
      if (!controller.signal.aborted) controller.abort(reason)
    }
    return controller
  }

  /** Global persisted workload, including room and delegated side threads. */
  async capacitySnapshot(): Promise<TurnCapacitySnapshot> {
    const { threadStore } = this.deps
    const summaries = await threadStore.list({ includeArchived: true, includeSide: true })
    let activeTurns = 0
    let queuedTurns = 0
    for (const summary of summaries) {
      const thread = await (
        threadStore.getMetadata?.(summary.id) ?? threadStore.get(summary.id)
      )
      if (!thread) continue
      const blocked = isQueueExecutionBlocked(thread)
      for (const turn of thread.turns) {
        if (turn.status === 'running') activeTurns += 1
        if (turn.status === 'queued' && !blocked) queuedTurns += 1
      }
    }
    return {
      activeTurns,
      queuedTurns,
      maxConcurrentTurns: this.maxConcurrentTurns,
      busy: activeTurns > 0 || queuedTurns > 0
    }
  }

  async closeAdmissionForShutdown(): Promise<void> {
    this.executionAdmissionClosed = true
    if (this.activeExecutionAdmissions === 0) return
    await new Promise<void>((resolve) => {
      this.executionAdmissionIdleWaiters.add(resolve)
    })
  }

  private beginExecutionAdmission(): () => void {
    if (this.executionAdmissionClosed) {
      throw new TurnConflictError('runtime is shutting down')
    }
    this.activeExecutionAdmissions += 1
    let finished = false
    return () => {
      if (finished) return
      finished = true
      this.activeExecutionAdmissions -= 1
      if (this.activeExecutionAdmissions !== 0) return
      for (const resolve of this.executionAdmissionIdleWaiters) resolve()
      this.executionAdmissionIdleWaiters.clear()
    }
  }

}

export interface TurnService extends TurnServiceOperations {}

installServiceOperations(
  TurnService.prototype,
  nativeFollowUpOperations,
  turnServiceAdmissionOperations,
  turnServiceSteeringOperations,
  turnServiceCompactionOperations,
  turnServicePruneOperations,
  turnServiceGraphOperations,
  turnServiceQueueOperations,
  turnServiceQueueControlOperations,
  turnServiceQueuedEditOperations,
  turnServiceRuntimeStateOperations,
  turnServiceItemPersistenceOperations
)


export function isActiveTurn(turn: Turn): turn is Turn & { status: 'queued' | 'running' } {
  return turn.status === 'queued' || turn.status === 'running'
}

/**
 * A queued turn still in its two-phase admission window: its metadata has
 * been persisted but the session user item (the commit boundary) has not.
 * Idempotency must not replay this half-written record as an already-accepted
 * start, because restart reconciliation will either commit or roll it back.
 */
export function isPendingQueuedAdmission(
  turn: Pick<Turn, 'status' | 'admissionPending'>
): boolean {
  return turn.status === 'queued' && turn.admissionPending === true
}

export function terminalStatus(status: TurnStatus): TerminalTurnStatus {
  switch (status) {
    case 'completed':
    case 'failed':
    case 'aborted':
      return status
    default:
      throw new Error(`expected terminal turn status, got ${status}`)
  }
}

export function threadStatusFromTurns(
  turns: Turn[],
  queueState?: Pick<ThreadRecord, 'queueControl' | 'queueResumeSourceTurnId'>
): ThreadStatus {
  return threadStatusForRecord({
    status: 'idle',
    turns,
    queueControl: queueState?.queueControl,
    queueResumeSourceTurnId: queueState?.queueResumeSourceTurnId
  })
}

/**
 * `archived` is a visibility/lifecycle overlay rather than a turn-derived
 * execution state. A turn may finish or be interrupted after archival, but
 * that settlement must not implicitly unarchive the thread.
 */
export function threadStatusAfterTurnTransition(
  currentStatus: ThreadStatus,
  turns: Turn[],
  queueState?: Pick<ThreadRecord, 'queueControl' | 'queueResumeSourceTurnId'>
): ThreadStatus {
  return threadStatusForRecord({
    status: currentStatus,
    turns,
    queueControl: queueState?.queueControl,
    queueResumeSourceTurnId: queueState?.queueResumeSourceTurnId
  })
}

export function normalizeMaxConcurrentTurns(value: number | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return DEFAULT_MAX_CONCURRENT_TURNS
  return Math.max(1, Math.floor(value))
}

export function firstNonBlank(...values: Array<string | undefined>): string | undefined {
  for (const value of values) {
    const normalized = value?.trim()
    if (normalized) return normalized
  }
  return undefined
}

export function modelForManualCompaction(input: {
  turnModel?: string
  threadModel?: string
  defaultModel?: string
  clientModel?: string
}): string {
  for (const candidate of [input.turnModel, input.threadModel, input.defaultModel, input.clientModel]) {
    const normalized = candidate?.trim()
    if (!normalized || normalized.toLowerCase() === 'auto') continue
    return normalized
  }
  return input.turnModel?.trim() || input.threadModel?.trim() || input.defaultModel?.trim() || input.clientModel?.trim() || ''
}
