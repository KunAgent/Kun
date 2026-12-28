import type { NativeFollowUpAdmission } from '../contracts/native-followup-requests.js'
import type { FollowUpReceipt } from '../contracts/collaboration-effects.js'
import type { AttachmentAliases } from '../contracts/attachment-aliases.js'
import type { DelegatedSteering } from './delegated-steering.js'
import type {
  CompactRequest,
  CompactResponse,
  PrunePreviewRequest,
  PrunePreviewResponse,
  PruneThreadRequest,
  PruneThreadResponse,
  RestoreSnapshotResponse,
  RewindThreadResponse,
  ScheduleMissedPolicy,
  StartTurnRequest,
  StartTurnResponse,
  SteeringEntry,
  ThreadSnapshotsResponse,
  Turn,
  TurnStatus
} from '../contracts/turns.js'
import type { TurnItem, UserMessageSource } from '../contracts/items.js'
import type { RuntimeErrorSeverity } from '../contracts/errors.js'
import type { ModelRequestFailureContext } from '../contracts/model-request-failure.js'
import type { RestartRecoverySource } from '../loop/restart-recovery-source.js'
import { finishTurn } from '../domain/turn.js'
import type { InternalTurnRuntimeContext } from '../domain/internal-turn-runtime-context.js'
import type { ThreadMetadataScan } from './thread-metadata-scan.js'
import type { TurnServiceDeps, TerminalTurnStatus, TurnSettlement, GraphLeadSuspensionResult, GraphLeadResumeResult } from './turn-service-core.js'

export interface TurnServiceOperations {
  withTurnMutationFence<T>(threadId: string, turnId: string, operation: () => T): T;
  updateRuntimeConfig(
    patch: Partial<Pick<TurnServiceDeps, 'model' | 'defaultModel' | 'contextCompaction' | 'maxConcurrentTurns'>>
  ): void;
  startTurn(input: {
    threadId: string
    request: StartTurnRequest
  }, options?: {
    /** Host-authored attachment view; never accepted from StartTurnRequest. */
    attachmentAliases?: AttachmentAliases
    /** Internal extension-broker accounting baseline; not part of StartTurnRequest. */
    extensionBudgetTokenBaseline?: number
    /** Private host-authored context; never accepted from HTTP or projected to clients. */
    runtimeContext?: InternalTurnRuntimeContext
    /** Atomically bind an automatic restart continuation to its proven failed source. */
    expectedLatestFailedTurnId?: string
    /** Fail closed on changes to the reviewed Agent route or permissions while waiting. */
    expectedRecoveryRevision?: number
    /** Revalidate delayed goal continuations inside the admission fence. */
    expectedGoalRevision?: string
    sessionWatch?: { origin: NonNullable<Turn['sessionWatch']>; check: (current: import('../contracts/threads.js').ThreadRecord) => Promise<void> }
    /** Runs only for a newly admitted turn, never for an idempotent replay. */
    onAdmitted?: (response: StartTurnResponse) => void | Promise<void>
  } ): Promise<StartTurnResponse>;
  /** Persist a start request as a durable queued turn for later execution. */
  enqueueTurn(input: {
    threadId: string
    request: StartTurnRequest
  }, options?: { attachmentAliases?: AttachmentAliases; nativeFollowUp?: NativeFollowUpAdmission }): Promise<StartTurnResponse>;
  /** Authoritative native receipt; a missing visible turn is never proof of non-admission. */
  lookupNativeFollowUpRequest(input: { threadId: string; admission: NativeFollowUpAdmission }): Promise<FollowUpReceipt>;
  /**
   * Promote the oldest queued turn to running after re-running full
   * admission. Returns null when execution cannot start yet (busy thread,
   * full capacity, closing, or no queued turns). Transiently unadmittable
   * queued turns are marked failed and skipped within the same call.
   */
  pauseQueuedTurns(threadId: string, reason: 'user_stop' | 'restart_recovery', sourceTurnId: string): Promise<void>;
  resumeQueuedTurns(threadId: string, options?: { expectedRevision: string }): Promise<void>;
  editQueuedTurn(input: import('./turn-service-queued-edit.js').QueuedEditInput): Promise<{ threadId: string; turnId: string }>;
  reconcileQueuedEdits(threadId: string): Promise<void>;
  startNextQueuedTurn(threadId: string | { threadId: string }): Promise<{ turnId: string } | null>;
  /** Abort a queued turn before it starts; running turns must use interrupt. */
  cancelQueuedTurn(input: {
    expectedQueueRevision?: string
    threadId: string
    turnId: string
  }): Promise<{ threadId: string; turnId: string; status: 'aborted' }>;
  /** Reorder a queued turn relative to another queued sibling. */
  moveQueuedTurn(input: {
    threadId: string
    turnId: string
    beforeTurnId?: string
    afterTurnId?: string
  }): Promise<{ threadId: string; turnId: string; queuedPosition: number }>;
  /** Update the scheduled time of a queued turn or promote it immediately (`sendNow: true`). */
  updateQueuedTurnSchedule(input: {
    threadId: string
    turnId: string
    sendNow?: boolean
    scheduledFor?: string
    scheduleTimeZone?: string
    scheduleMissedPolicy?: ScheduleMissedPolicy
  }): Promise<{
    threadId: string
    turnId: string
    status: TurnStatus
    scheduledFor?: string
    scheduleTimeZone?: string
    scheduleMissedPolicy?: ScheduleMissedPolicy
  }>;
  rewindThread(input: {
    threadId: string
    turnId: string
  }): Promise<RewindThreadResponse>;
  steerTurn(input: {
    requiredClientSurface?: 'api'
    operationId?: string
    sourceTurnId?: string
    threadId: string
    turnId: string
    text: string
    displayText?: string
    messageSource?: UserMessageSource
    attachmentIds?: string[]
  }): Promise<void>;
  steerQueuedTurn(input: import('./durable-steering.js').QueuedSteerInput): Promise<void>;
  /** Reopen steering for a delegated runtime that delivers guidance mid-turn. */
  openDelegatedSteering(threadId: string, turnId: string): DelegatedSteering;
  steeringQueue(input: { threadId: string; turnId: string }): Promise<SteeringEntry[]>;
  replaceSteering(input: {
    threadId: string
    turnId: string
    entries: readonly SteeringEntry[]
  }): Promise<SteeringEntry[]>;
  interruptTurn(input: { threadId: string; turnId: string; discard?: boolean; preserveQueue?: boolean }): Promise<{ status: TurnStatus }>;
  interruptActiveTurns(): Promise<number>;
  closeAdmissionForShutdown(): Promise<void>;
  suspendActiveTurnsForShutdown(): Promise<number>;
  reconcileManagerSettledInterruptions(input?: {
    settledAfter?: string
    scan?: ThreadMetadataScan
  }): Promise<RestartRecoverySource[]>;
  suspendTurnForHostShutdown(input: {
    threadId: string
    turnId: string
  }): Promise<void>;
  compact(input: {
    threadId: string
    turnId?: string
    request: CompactRequest
    signal?: AbortSignal
    /** Marks this compaction as automatic (memory-pressure sweep), not user-requested. */
    auto?: boolean
  }): Promise<CompactResponse>;
  pruneThread(input: {
    threadId: string
    request: PruneThreadRequest & { expectedThreadRevision?: number }
  }): Promise<PruneThreadResponse>;
  previewThreadPrune(input: {
    threadId: string
    request: PrunePreviewRequest
  }): Promise<PrunePreviewResponse>;
  listThreadSnapshots(input: {
    threadId: string
  }): Promise<ThreadSnapshotsResponse>;
  restoreThreadSnapshot(input: {
    threadId: string
    snapshotId: string
  }): Promise<RestoreSnapshotResponse>;
  finishTurn(input: {
    threadId: string
    turnId: string
    status: TerminalTurnStatus
    error?: string
    code?: string
    details?: unknown
    modelRequestFailure?: ModelRequestFailureContext
    severity?: RuntimeErrorSeverity
  }): Promise<TurnSettlement>;
  suspendGraphLeadTurn(input: {
    threadId: string
    turnId: string
    /** Host shutdown must park even when in-memory steering is pending. */
    force?: boolean
    /** Host shutdown must not acknowledge Graph events the Lead has not handled. */
    preserveDeliveryCursor?: boolean
    /** Permit parking while durable Graph review/supervision work remains pending. */
    allowPendingSupervision?: boolean
    /** Keep Manager ownership until host-shutdown suspended accounting completes. */
    releaseLease?: boolean
  }): Promise<GraphLeadSuspensionResult>;
  suspendGraphPlanningTurn(input: {
    threadId: string
    turnId: string
    /** Host shutdown must park even when in-memory steering is pending. */
    force?: boolean
    /** Keep Manager ownership until host-shutdown suspended accounting completes. */
    releaseLease?: boolean
  }): Promise<GraphLeadSuspensionResult>;
  resumeGraphPlanningTurn(input: {
    threadId: string
    turnId: string
  }): Promise<GraphLeadResumeResult>;
  graphRunOwnsLeadLimits(input: {
    threadId: string
    turnId: string
  }): Promise<boolean>;
  resumeGraphLeadTurn(input: {
    threadId: string
    turnId: string
    runId: string
    lastDeliveredSeq: number
    terminal: boolean
  }): Promise<GraphLeadResumeResult>;
  isTurnExecutionActive(turnId: string): boolean;
  getAbortController(turnId: string): AbortSignal | undefined;
  abortTurnExecution(turnId: string, reason?: unknown): boolean;
  abortThreadExecution(threadId: string): number;
  reconcileOrphanedTurns(input?: { scan?: ThreadMetadataScan }): Promise<RestartRecoverySource[]>;
  getTurn(threadId: string, turnId: string): Promise<Turn | null>;
  ensureGoalContext(threadId: string, turnId: string, signal?: AbortSignal): Promise<void>;
  updateTurnMetadata(
    threadId: string,
    turnId: string,
    patch: Omit<Pick<
      Partial<Turn>,
      | 'activeSkillIds'
      | 'injectedMemoryIds'
      | 'injectedMemorySummaries'
      | 'injectedMemoryRelations'
      | 'injectedDirectiveIds'
      | 'injectedDirectiveSummaries'
      | 'skillInjectionBytes'
      | 'injectedInstructionSources'
      | 'instructionInjectionBytes'
      | 'toolCatalogFingerprint'
      | 'toolCatalogToolCount'
      | 'toolCatalogDrift'
      | 'requiredToolGate'
      | 'paperModelRequests'
      | 'extensionModelRequests'
      | 'extensionToolInvocations'
      | 'workspaceCheckpointId'
      | 'actingModelRoute'
      | 'gatewayAliasGrants'
      | 'graphPlanningLifecycle'
    >, 'requiredToolGate'>
      & { requiredToolGate?: Turn['requiredToolGate'] | null }
  ): Promise<void>;
  applyItem(threadId: string, item: TurnItem): Promise<void>;
  applyAssistantDelta(
    threadId: string,
    item: TurnItem,
    deltaText: string,
    deltaOffset: number
  ): Promise<void>;
  publishTransientItem(threadId: string, item: TurnItem): Promise<void>;
  compactItemHistory(threadId: string): Promise<void>;
  updateItem(
    threadId: string,
    itemId: string,
    patch: Partial<TurnItem>
  ): Promise<TurnItem | null>;
}
