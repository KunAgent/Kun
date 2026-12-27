import type { Room, RoomMember, SendRoomMessage } from '../contracts/rooms.js'
import type { RoomTask } from '../contracts/room-tasks.js'
import type { RoomDelivery } from '../contracts/room-deliveries.js'
import type { RoomContextSnapshot } from '../contracts/rooms-product.js'
import type { ThreadService } from '../services/thread-service.js'
import type { TurnService } from '../services/turn-service.js'
import type { SessionStore } from '../ports/session-store.js'
import type { ThreadStore } from '../ports/thread-store.js'
import type { ApprovalGate } from '../ports/approval-gate.js'
import type { UserInputGate } from '../ports/user-input-gate.js'
import type { RoomStore } from './room-store.js'
import type { RoomRepositoryObservation } from './task-workspace-service.js'
import type { SubagentProfileConfig } from '../contracts/capabilities-core.js'
import type { ArtifactStore } from '../artifacts/artifact-store.js'

export type RoomRequestState = {
  privateProtocol?: 'direct-v1'
  /** Host admission decision: never backfill a message sent while learning was off. */
  privateMemoryDisabled?: true
  privateInput?: string
  privateModel?: { model: string; providerId?: string; accountId?: string }
  privateRunId?: string
  /** Immutable provenance for a host-queued continuation, never supplied by a model. */
  privateContinuation?: {
    sourceTurnId: string
    sourceCallId?: string
    sourceFingerprint?: string
    assistantTaskId?: string
    assistantOwnerId?: string
    assistantResultId?: string
    kind: import('./room-continuation-dispatch.js').RoomContinuation['kind']
    goalCreatedAt?: string
    inboxId?: string
    /** Exact accepted parent route and authority; a task return cannot select a new engine. */
    route?: Pick<import('../contracts/turns.js').Turn, 'model' | 'providerId' | 'accountId' | 'harnessId' |
      'credentialMode' | 'gatewayBinding' | 'reasoningEffort' | 'serviceTier' | 'harnessAgentId' | 'harnessSettings'>
    policy?: import('../contracts/policy.js').KunToolPermissionSettings
  }
  /** Provenance of the durable reminder that woke this private request. */
  privateReminder?: import('../contracts/room-reminders.js').RoomPrivateReminder
  /** Host-enforced read-only patrol metadata; blocks all write/dispatch tools. */
  privateLookAround?: { onlyChanges?: boolean; focus?: string; triggeredBy: 'user' | 'reminder' | 'trigger'; triggeredAt: string }
  /** Provenance of an authenticated local inbound event trigger; never treated as a human user turn. */
  privateInboundTrigger?: {
    triggerId: string
    source: string
    event: string
    title: string
    receivedAt: string
  }
  privateWorkspace?: string
  /**
   * Durable steer intent for a plain user message admitted into a running
   * private turn. `operationId` is idempotent; `targetRunId` is recorded so the
   * source run can link to the response it merged into.
   */
  steer?: { operationId: string; targetTurnId: string; targetRunId: string }
  handoffReturnId?: string
  taskParticipants?: RoomMember[]
  pollInvitation?: import('../contracts/room-interactions.js').RoomPollInvitation
  id: string
  roomId: string
  rootRequestId?: string
  collaborationProtocol?: 'legacy' | 'peer'
  peerLatestRequestId?: string
  peerCoordinationDone?: boolean
  status: 'pending' | 'running' | 'completed' | 'needs_input' | 'failed' | 'stopping' | 'cancelled' | 'recovery_required'
  message: SendRoomMessage
  clientSurface?: 'gui' | 'im' | 'api'
  remoteDeviceId?: string
  imConnectionId?: string
  sourceMessageId: string
  roomSnapshot: Room
  threadId: string
  turnId?: string
  admissionAttempted?: boolean
  error?: string
  /** Document revision at which the user saw this failure; any later write raises attention again. */
  failureAcknowledgedRevision?: number
  round?: number
  stage?: 'coordinate' | 'discuss'
  stepAttempt?: number
  resultRepairs?: number
  repairInstruction?: string
  contextId?: string
  continuation?: number
  originalMessage?: SendRoomMessage
  originalSourceMessageId?: string
  clarification?: string
  cancellationRequested?: boolean
  previousDiscussions?: NonNullable<RoomRequestState['discussions']>
  discussionHistoryTruncated?: boolean
  compressionId?: string
  contextState?: 'compressing' | 'ready'
  summaryThreadId?: string
  ruleAdoption?: import('../contracts/rooms-product.js').RoomRule
  discussions?: Array<{ memberId: string; threadId: string; turnId?: string; admissionAttempted?: boolean; response?: string; error?: string; attempt?: number; round?: number; continuation?: number; sourceMessageId?: string; messageId?: string }>
  referencedTask?: { task: RoomTask; requirement: string; delivery?: RoomDelivery; diffExcerpt?: string }
}
export type RoomWorkspace = {
  id: string
  roomId: string
  taskId: string
  path: string
  branch: string
  baseRevision: string
  repository: RoomRepositoryObservation
  state: 'reserved' | 'ready'
}
export type RoomTaskExecution = {
  sharedMessageIds?: string[]
  task: RoomTask
  prompt: string
  attachmentIds: string[]
  dependencyTaskIds: string[]
  dependencyDeliveries?: Array<{ taskId: string; deliveryId: string; versionHash: string; summary: string }>
  turnId?: string
  attempt: number
  reworkRounds: number
  reviewer?: RoomMember
  reviewThreadId?: string
  reviewTurnId?: string
  completedReviewRunId?: string
  configuration: SubagentProfileConfig | null
  reviewerConfiguration?: SubagentProfileConfig | null
  reviewRequest?: { body: string; attachmentIds: string[] }
  reviewRepairs?: number
  recoveryResolved?: boolean
  abandoned?: boolean
  previousExecutionThreadIds?: string[]
  ruleAdoptions?: Array<{ ruleId: string; version: number; requestId: string; active: boolean }>
  rulesSnapshot?: unknown[]
  agreements?: import('../contracts/rooms-product.js').RoomAgreementContext
  contextSnapshot?: RoomContextSnapshot
}
export type RoomRuntimeDeps = {
  explainProjectChoice?: import('./room-project-actions.js').ProjectExplanation
  watchReasoner?: import('../workbench-bridge/watch-reasoner.js').WatchReasoner
  watchEvents?: import('../services/runtime-event-recorder.js').RuntimeEventRecorder
  watchAutopilot?: (threadId: string) => Promise<boolean>
  watchWorkerBusy?: (threadId: string, turnId: string) => Promise<boolean>
  githubPatrolRead?: import('../github-app/patrol-reader.js').PatrolRead
  followUpFeatures?: () => { enabled: boolean; auto: boolean; github: boolean }
  /**
   * Authoritative artifact head for version-bound acceptance. Absent by default:
   * acceptance then fails closed instead of judging a version nobody re-read.
   */
  observedHead?: (resourceKey: string) => Promise<{ headSha: string; observationRevision: number } | null>
  manualFollowUp?: {
    stage: (participantAgentId: string, commitmentId: string,
      command: import('../contracts/collaboration-followup-api.js').ContinueCommitment) =>
      Promise<import('../contracts/collaboration-followup-api.js').ContinueCommitmentResult>
    /** Manager-only steps; each revalidates its own authority and fence. */
    claim: (attemptId: string) => Promise<import('../contracts/collaboration-followup-api.js').ManualFollowUpClaim>
    issue: (attemptId: string, claimToken: number) =>
      Promise<import('../contracts/collaboration-effects.js').CommitmentExecutionPermit>
    beginDispatch: (attemptId: string, claimToken: number) =>
      Promise<import('../contracts/collaboration-followup-api.js').ManualFollowUpDispatch>
    reconcile: (attemptId: string) => Promise<import('../contracts/collaboration-effects.js').FollowUpReceipt>
  }
  assistantContinuationAuthority?: (input: import('./room-continuation-dispatch.js').RoomContinuation) => Promise<{ authorized: boolean; unavailable?: boolean; result?: { id: string; body: string } }>

  /** Global execution ceiling; per-room limits remain independently enforced. */
  maxConcurrentTasks?: number
  eventBus?: import('../ports/event-bus.js').EventBus
  discussionFairness?: import('../agents/agent-discussion-fairness.js').AgentDiscussionFairness
  agentDirectory?: import('../agents/agent-identity-service.js').AgentIdentityService
  agentHandoffs?: import('../agents/agent-handoff-service.js').AgentHandoffService
  agentMemory?: import('../agents/agent-memory-service.js').AgentMemoryService
  memoryStore?: import('../memory/memory-store.js').MemoryStore
  memoryEnabled?: () => boolean
  /** Revoked on opt-out. Work admitted before a later opt-in must stay cancelled. */
  routineMemorySignal?: () => AbortSignal
  /** Live Code memory settings for the shared, direct-user memory channel. */
  routineMemoryPolicy?: () => Pick<import('../contracts/capabilities.js').MemoryCapabilityConfig, 'enabled' | 'scopes' | 'maxInjectedRecords'> | undefined
  validateAgentAvatars?: (members: RoomMember[]) => Promise<void>
  artifacts?: ArtifactStore
  store: RoomStore
  threads: ThreadService
  threadStore: ThreadStore
  turns: TurnService
  sessions: SessionStore
  approvals: ApprovalGate
  inputs: UserInputGate
  runTurn: (threadId: string, turnId: string) => Promise<unknown>
  dataDir: string
  model: () => { model: string; providerId?: string; accountId?: string }
  /** Same provider-aware capacity resolver used by the native request composer. */
  modelCapabilities?: (model: string, providerId?: string) => import('../contracts/capabilities.js').ModelCapabilityMetadata
  modelSnapshot?: () => Promise<import('../contracts/model-connections.js').ModelConnectionSnapshot>
  profiles: () => Record<string, SubagentProfileConfig>
  /**
   * Agent roster lookup that also sees a repository's `.kun/agents` roles;
   * execution tasks resolve unsnapshotted member roles through it.
   */
  workspaceProfile?: (presetId: string, workspace: string) => Promise<SubagentProfileConfig | undefined>
  /** Agent memory has its own model preference, independent of chat and participation. */
  memoryExtraction?: import('../memory/memory-extraction-model.js').MemoryModelDependencies['memoryExtraction']
  peerModels?: {
    client: import('../ports/model-client.js').ModelClient
    roles: () => import('../config/kun-config.js').RolesConfig | undefined
  }
  /** Wait only before admitting a new API mutation, never while resuming side effects. */
  waitForOwnership?: (signal?: AbortSignal) => Promise<void>
  assertOwnership: () => Promise<void>
  proveStopped?: (threadId: string, turnId?: string) => Promise<boolean>
  /** Stop verification for one cancelled task; unrelated user turns remain independent. */
  proveTurnStopped?: (threadId: string, turnId: string) => Promise<boolean>
  unsupportedProviderIds?: () => string[]
  /** Exact native background owners for lifecycle stop; no process commands or captured output. */
  activeBackgroundTurns?: () => Array<{ threadId: string; turnId?: string }>
  backgroundExecutionActive?: (threadId: string) => boolean
  stopBackgroundExecution?: (threadId: string, turnId?: string) => Promise<void>
}
