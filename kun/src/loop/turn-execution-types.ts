import type { ModelCapabilityMetadata } from '../contracts/capabilities.js'
import type { RuntimeErrorSeverity } from '../contracts/errors.js'
import type { ModelRequestFailureContext } from '../contracts/model-request-failure.js'
import type { TurnItem, UserMessageSource } from '../contracts/items.js'
import type { MemoryRecord } from '../contracts/memory.js'
import type { MemoryRelationContextResult } from '../contracts/memory-working-context.js'
import type {
  ModelDocumentAttachment,
  ModelInputAttachment,
  ModelTextAttachmentFallback
} from '../ports/model-client.js'
import type { InstructionTurnResolution } from '../instructions/instruction-runtime.js'
import type { SkillTurnResolution } from '../skills/skill-runtime.js'
import type {
  GuiDesignArtifactContext,
  GuiPlanContext,
  ToolCallLike,
  ToolHost,
  ToolHostContext,
  ToolProviderKind
} from '../ports/tool-host.js'
import type {
  ActingTurnModelRoute,
  SubagentResumeRequest,
  TurnClientSurface
} from '../contracts/turns.js'
import type { KnowledgeBaseMount } from '../contracts/threads.js'
import type { PrivateDeliveryState } from '../rooms/room-im-delivery.js'
import type { AttachmentAliases } from '../contracts/attachment-aliases.js'

/** Terminal status exposed by the public AgentLoop turn boundary. */
export type TurnExecutionStatus = 'completed' | 'failed' | 'aborted'

/**
 * One process-local execution slice may park while its durable turn remains
 * active. Pending-supervision parks stay distinct so the host can schedule a
 * future Lead wake without treating an ordinary idle suspension as work.
 */
export type TurnRunOutcome =
  | TurnExecutionStatus
  | 'suspended'
  | 'suspended_pending_supervision'

/** Failure metadata retained until the lifecycle facade finalizes a turn. */
export type TurnExecutionFailure = {
  error: string
  code?: string
  details?: unknown
  modelRequestFailure?: ModelRequestFailureContext
  severity?: RuntimeErrorSeverity
}

/** Outcome returned by one native model round to the loop orchestrator. */
export type ModelRoundOutcome = 'continue' | 'stop' | 'failed' | 'aborted'

/** Outcome returned after the ordered tool-dispatch stage. */
export type ToolDispatchOutcome = 'continue' | 'aborted' | 'all_suppressed' | 'some_suppressed' | 'budget_exhausted' | 'goal_stopped'

export type ResolvedTurnAttachments = Readonly<{
  imageAttachments: readonly ModelInputAttachment[]
  textFallbacks: readonly ModelTextAttachmentFallback[]
  documents: readonly ModelDocumentAttachment[]
}>

export type DiscoveredTool = Awaited<ReturnType<ToolHost['listTools']>>[number]

/**
 * Immutable per-model-step snapshot. Dynamic history and approved tool
 * results are deliberately represented by a fresh snapshot on the next step,
 * rather than mutating this record after a request begins.
 */
export type PreparedTurnContext = Readonly<{
  threadId: string
  turnId: string
  workspace: string
  orchestration: 'direct' | 'graph'
  messageSource?: UserMessageSource
  subagentResume?: SubagentResumeRequest
  additionalWorkspaces?: readonly string[]
  knowledgeBases?: readonly KnowledgeBaseMount[]
  clientSurface: TurnClientSurface
  model: string
  actingModelRoute?: ActingTurnModelRoute
  mode: 'agent' | 'plan'
  dedicatedSvgTurn: boolean
  planContextStale: boolean
  activePlanContext?: GuiPlanContext
  approvalPolicy: ToolHostContext['approvalPolicy']
  approvalReviewer?: NonNullable<ToolHostContext['approvalReviewer']>
  sandboxMode: NonNullable<ToolHostContext['sandboxMode']>
  signal: AbortSignal
  history: readonly TurnItem[]
  modelCapabilities: ModelCapabilityMetadata
  attachments: ResolvedTurnAttachments
  skillResolution: SkillTurnResolution
  instructionResolution: InstructionTurnResolution
  memories: readonly MemoryRecord[]
  /** User-approved standing rules injected this turn (empty when none/on rooms). */
  memoryDirectives: readonly MemoryRecord[]
  memoryReferenceBlocks?: readonly string[]
  routineMemoryReferenceBlock?: string
  projectMemoryIndexBlock?: string
  memoryRelationContext?: MemoryRelationContextResult
  activeGoalInstruction: string | null
  activeGoalRevision?: string
  goalRecoveryInstruction: string | null
  activeTodoInstruction: string | null
  planTurnActive: boolean
  allowedToolNames?: readonly string[]
  extensionToolCatalogEpoch?: ToolHostContext['extensionToolCatalogEpoch']
  userInputDisabled: boolean
  toolDiscoveryContext: ToolHostContext
  tools: readonly DiscoveredTool[]
  privateDelivery?: PrivateDeliveryState & { communicationRequired: boolean; finalResponseRequired: boolean }
}>

/**
 * Stable inputs shared by tool discovery and tool execution. Discovery keeps
 * approval inert; the execution factory is the only boundary that may await a
 * real approval or persist interactive state.
 */
export type ToolTurnContextInput = {
  /** Discovery snapshot is a ceiling, never a grant over live settings. */
  memoryPolicy?: ToolHostContext['memoryPolicy']
  attachmentAliases?: AttachmentAliases
  threadId: string
  turnId: string
  workspace: string
  workspaceCheckpointRequestId?: string
  orchestration?: 'direct' | 'graph'
  messageSource?: UserMessageSource
  subagentResume?: SubagentResumeRequest
  additionalWorkspaces?: readonly string[]
  knowledgeBases?: readonly KnowledgeBaseMount[]
  clientSurface: TurnClientSurface
  threadMode?: 'agent' | 'plan'
  activePlanContext?: GuiPlanContext
  guiDesignCanvas?: boolean
  guiExcalidrawCanvas?: boolean
  guiDesignMode?: boolean
  designPreviewOnly?: boolean
  agentSurface?: 'code' | 'write' | 'design'
  guiDesignArtifact?: GuiDesignArtifactContext
  modelProviderId?: string
  /** Frozen harness identity; copied to the tool context verbatim. */
  harnessId?: string
  /** Owning workspace mode of the turn's thread; copied verbatim. */
  workspaceMode?: 'code' | 'ade'
  /** Explicit persistent-team authorization captured from the owning thread. */
  collaborationEnabled?: boolean
  collaborationEverEnabled?: boolean
  /** Host-computed task demand, separate from permission to collaborate. */
  executionTaskToolsRequested?: boolean
  /** Host-owned eligibility, independent of the model's native effort level. */
  ultraPlanning?: boolean
  /** Worker execution-unit marker for future ADE task threads. */
  executionUnitKind?: 'worker'
  actingModelRoute?: ActingTurnModelRoute
  approvalIntent?: string
  reasoningEffort?: string
  serviceTier?: 'priority' | 'ultrafast'
  modelCapabilities: ModelCapabilityMetadata
  activeSkillIds: readonly string[]
  allowedToolNames?: readonly string[]
  extensionToolCatalogEpoch?: ToolHostContext['extensionToolCatalogEpoch']
  userInputDisabled?: boolean
  imContext?: boolean
  approvalPolicy: ToolHostContext['approvalPolicy']
  approvalReviewer?: NonNullable<ToolHostContext['approvalReviewer']>
  sandboxMode: NonNullable<ToolHostContext['sandboxMode']>
  signal: AbortSignal
}

/** Internal boundary between the model round and ordered tool execution. */
export type ToolDispatchInput = ToolTurnContextInput & {
  serialOnly?: boolean
  codeModeMethods?: readonly import('../codemode/runtime.js').Method[]
  verificationPaths?: ToolHostContext['verificationPaths']
  activeGoalRevision?: string
  calls: ToolCallLike[]
  toolProviderKinds: ReadonlyMap<string, ToolProviderKind | undefined>
  /** Aggregate model-visible allowance for source results in this dispatch. */
  sourceResultBudgetTokens?: number
}
