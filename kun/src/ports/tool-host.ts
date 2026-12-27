import type {
  ApprovalPolicy,
  ApprovalReviewer,
  SandboxMode
} from '../contracts/policy.js'
import type { ApprovalRequest, ApprovalResolution } from '../domain/approval.js'
import type { TurnItem, UserMessageSource } from '../contracts/items.js'
import type { ModelCapabilityMetadata } from '../contracts/capabilities.js'
import type {
  ActingTurnModelRoute,
  SubagentResumeRequest,
  TurnClientSurface
} from '../contracts/turns.js'
import type { ArtifactStore } from '../artifacts/artifact-store.js'
import type { ExtensionToolCatalogEpoch, KnowledgeBaseMount } from '../contracts/threads.js'
import type { AttachmentAliases } from '../contracts/attachment-aliases.js'
import type {
  UserInputRequest,
  UserInputResolution
} from './user-input-gate.js'

export type ToolProviderKind =
  | 'built-in'
  | 'mcp'
  | 'web'
  | 'skill'
  | 'memory'
  | 'gui'
  | 'delegation'
  | 'image'
  | 'audio'
  | 'video'
  | 'extension'

export type ToolEffects = {
  network: boolean
  externalWrite: boolean
  processExecution: boolean
  guiAutomation: boolean
}

export type ToolProviderPolicy = {
  id: string
  kind: ToolProviderKind
  enabled: boolean
  available: boolean
  reason?: string
  /** Host-authored effects. Omission means unknown and is denied by restricted Graph workers. */
  effects?: ToolEffects
}

/**
 * Optional GUI plan context advertised by the renderer when starting
 * draft or refine plan turns. When present, Kun exposes the
 * `create_plan` tool to the model and gates the corresponding tool
 * adapter to this exact path/workspace. The struct is stable across
 * reconnects so replays reproduce the same gating.
 */
export type GuiPlanContext = {
  /** Operation that triggered the plan tool exposure. */
  operation: 'draft' | 'refine'
  /** Workspace root the plan must be written under. */
  workspaceRoot: string
  /** Reserved plan relative path the tool is allowed to write to. */
  relativePath: string
  /** Stable plan id; matches `GuiPlanArtifact.id` on the GUI side. */
  planId: string
  /** Keep the host-reserved path instead of deriving a new path from the model's title. */
  fixedPath?: boolean
  /** Original user request that originated the plan turn. */
  sourceRequest?: string
  /** Display title for the plan. */
  title?: string
  /** Optional turn id for debugging. */
  turnId?: string
}

export type GuiDesignArtifactContext =
  | { kind: 'svg'; artifactId: string; relativePath: string }
  | { kind: 'html'; artifactId: string; relativePath: string; designMdPath?: string }

export type ApprovedExternalWriteTarget = {
  /** Physical path shown in the approval prompt. */
  path: string
  /** Stable file identity captured before prompting. */
  device: bigint
  inode: bigint
  /** Stable parent-directory identity captured before prompting. */
  parentDevice: bigint
  parentInode: bigint
}

/**
 * Ephemeral proof minted by LocalToolHost after the active call crossed and
 * passed a Kun approval boundary. Callers cannot supply or reuse this proof:
 * the host strips incoming values and binds the replacement to the resolved
 * call name, id, and normalized argument hash.
 */
export type KunActionApprovalGrant = {
  id: string
  source: ApprovalReviewer | 'full-access'
  toolName: string
  callId: string
  argumentsHash: string
  issuedAt: string
  expiresAt: string
}

export type ToolHostContext = {
  /** Host-only grant attached to a single foreground dispatch. */
  codeModeGrant?: import('../codemode/policy.js').Grant
  /** Host-authored shared metadata snapshot. [] keeps the restricted fallback, undefined is an ordinary turn. */
  attachmentAliases?: AttachmentAliases
  /** Host-authored room step scope, never accepted from model arguments. */
  roomAgent?: boolean
  roomParticipantAgentId?: string
  roomStepKind?: 'coordination' | 'discussion' | 'execution' | 'review' | 'conversation'
  roomPeer?: boolean
  /** Direct desktop chat with access to the active personal notebook. */
  guiDailyNotes?: boolean
  /** File tools explicitly assigned by the frozen unattended room; never supplied by the model. */
  unattendedRoomReads?: readonly ('read' | 'ls')[]
  threadId: string
  turnId: string
  workspace: string
  /** Pending desktop checkpoint gate for the first workspace mutation. */
  workspaceCheckpointRequestId?: string
  orchestration?: 'direct' | 'graph'
  messageSource?: UserMessageSource
  /** Structured child identity bound to a one-click resume turn. */
  subagentResume?: SubagentResumeRequest
  /** Additional explicitly trusted workspace roots for this persisted thread. */
  additionalWorkspaces?: readonly string[]
  /** User-mounted, read-only knowledge sources exposed only through knowledge tools. */
  knowledgeBases?: readonly KnowledgeBaseMount[]
  /** Initiating client surface used to hide providers that require a desktop workbench. */
  clientSurface?: TurnClientSurface
  /**
   * Thread mode advertised by the GUI. Kun restricts plan tools
   * to `plan` threads plus `planDraft`/`planRefine` turn kinds. The
   * field is optional for backward compatibility with older call sites.
   */
  threadMode?: 'agent' | 'plan'
  /** Optional GUI plan context (see above). */
  guiPlan?: GuiPlanContext
  /** True when the active GUI turn is allowed to mutate the design canvas. */
  guiDesignCanvas?: boolean
  /** True when the active GUI turn may apply Excalidraw scene files. */
  guiExcalidrawCanvas?: boolean
  /** True for a writable GUI private-chat (conversation) room with Excalidraw board capability. */
  guiRoomExcalidrawCanvas?: boolean
  /** True only for product Design turns (not Code sidebar canvas turns). */
  guiDesignMode?: boolean
  /** Current GUI turn published a canvas/component artifact; keep browser QA in-app. */
  designPreviewOnly?: boolean
  /** Code is the compatibility default when an older turn omits the field. */
  agentSurface?: 'code' | 'write' | 'design'
  /** Reserved SVG artifact exposed to structured SVG tools for this turn. */
  guiDesignArtifact?: GuiDesignArtifactContext
  /** True when the active turn originated from an IM bridge. */
  imContext?: boolean
  /** Active model capability metadata used by capability-aware providers. */
  model?: ModelCapabilityMetadata
  /**
   * Transient model-visible token allowance for source-tool results in this
   * dispatch. It is derived immediately before execution and is never stored
   * in the session log or exposed in a tool schema.
   */
  sourceResultBudgetTokens?: number
  /**
   * Internal marker for the budgeted Fast Context retrieval child. It is set
   * by AgentLoop context factories only; ordinary agent tool semantics remain
   * unchanged.
   */
  fastContext?: boolean
  /** Stable parent chat thread that owns this retrieval child's source-tool budget. */
  fastContextScopeId?: string
  /** Number of grouped Fast Context tasks; source calls carry task_indexes for durable attribution. */
  fastContextTaskCount?: number
  /**
   * Host-owned state for one Fast Context retrieval run. Only the Fast Context
   * tool-host wrapper attaches it; it is never derived from model arguments.
   */
  fastContextRun?: FastContextRunScope
  /** Host-derived terms for the tasks that own this evidence shortlist. */
  fastContextEvidenceTerms?: readonly string[]
  /** Host-derived snapshot of completed prior discoveries visible to this grep's task set. */
  fastContextEvidenceContext?: FastContextEvidenceContext
  /** Host callback registering a bounded rescore closure for parallel Fast Context batch finalization. */
  onFastContextShortlistCapture?: (
    rescore: (evidenceContext: FastContextEvidenceContext) => Promise<FastContextShortlistAnchor[]>
  ) => void
  /** Active model provider id selected for this turn. Child agents inherit this routing unless a profile overrides it. */
  modelProviderId?: string
  /** Frozen harness identity for this turn; tool providers use it for harness-aware behavior. */
  harnessId?: string
  /** Host proof that the active external route has a working, cancellable Kun tool bridge. */
  managerToolBridgeAvailable?: boolean
  /**
   * Owning workspace mode of the turn's thread ('code' | 'ade'). Manager
   * (`worker_*`) tools advertise only when this is 'ade'; missing counts as
   * 'code'.
   */
  workspaceMode?: 'code' | 'ade'
  /** Thread policy snapshot; absent legacy ADE retains manager admission. */
  collaborationEnabled?: boolean
  /** Allows read/stop/answer controls after new delegation is disabled. */
  collaborationEverEnabled?: boolean
  /** Host-computed task demand, separate from permission to collaborate. */
  executionTaskToolsRequested?: boolean
  /** Host-owned eligibility, independent of the model's native effort level. */
  ultraPlanning?: boolean
  /**
   * Execution-unit classification for the owning thread. P0 has no worker
   * execution unit yet, so ADE workers leave this unset until task
   * workspaces land.
   */
  executionUnitKind?: 'worker'
  /** Frozen model/provider/account route used by automatic approval review. */
  actingModelRoute?: ActingTurnModelRoute
  /** Bounded initiating intent supplied only to the isolated approval reviewer. */
  approvalIntent?: string
  /** Effective reasoning strength selected for this model round. Custom child agents inherit it. */
  reasoningEffort?: string
  /** Effective Codex service tier for this turn. `priority` is Fast and `ultrafast` is Ultrafast. */
  serviceTier?: 'priority' | 'ultrafast'
  /** Skill ids activated for this turn, if the Skill runtime is enabled. */
  activeSkillIds?: readonly string[]
  /** Optional memory recall/mutation policy for this turn. */
  memoryPolicy?: {
    enabled: boolean
    scopes?: readonly string[]
  }
  /** Optional delegation policy for this turn. */
  delegationPolicy?: {
    enabled: boolean
    maxParallel?: number
  }
  /** Optional model-provider allow-list captured at a delegated child boundary. */
  allowedModelProviderIds?: readonly string[]
  /** Optional model allow-list captured at a delegated child boundary. */
  allowedModelIds?: readonly string[]
  /** Optional provider allow-list. When set, other providers are not advertised or executed. */
  allowedProviderIds?: readonly string[]
  /** Optional tool-name allow-list. When set, other tools are not advertised or executed. */
  allowedToolNames?: readonly string[]
  /** Optional skill-id allow-list. When set, other skills are hidden and cannot be loaded. */
  allowedSkillIds?: readonly string[]
  /** Relative paths or host-minted absolute paths within the delegated workspace. */
  allowedReadPaths?: readonly string[]
  /**
   * When true and no delegated read scopes are set, file-read tools may resolve
   * paths outside the thread workspace. Writes and commands stay on sandboxMode.
   */
  allowHostReads?: boolean
  /** Relative paths or host-minted absolute paths within the delegated workspace. */
  allowedWritePaths?: readonly string[]
  /** Immutable artifact capability set captured at a delegated child boundary. */
  allowedArtifactIds?: readonly string[]
  /** Immutable extension-tool catalog snapshot pinned to this thread boundary. */
  extensionToolCatalogEpoch?: ExtensionToolCatalogEpoch
  /** Optional provider deny-list. Providers listed here are never advertised or executed (deny-list layered on inherit). */
  blockedProviderIds?: readonly string[]
  /** Optional tool-name deny-list. Tools listed here are never advertised or executed (deny-list layered on inherit). */
  blockedToolNames?: readonly string[]
  /** Optional skill-id deny-list for this turn: hides skills from the catalog + auto-activation and rejects `load_skill`. */
  blockedSkillIds?: readonly string[]
  approvalPolicy: ApprovalPolicy
  /** Missing only for legacy/custom callers; runtime contexts always supply `user | agent`. */
  approvalReviewer?: ApprovalReviewer
  /** Filesystem/command sandbox selected for this turn. Defaults at execution time for old callers. */
  sandboxMode?: SandboxMode
  /** Existing physical files approved only for the active tool invocation. */
  approvedExternalWriteTargets?: readonly ApprovedExternalWriteTarget[]
  /** Internal one-call Kun approval proof, visible only while executing the approved tool. */
  kunActionApprovalGrant?: Readonly<KunActionApprovalGrant>
  /** Host-observed paths for focused verification; only used to narrow the live Git diff. */
  verificationPaths?: readonly string[]
  /** A host-owned follow-up must never fall back to an unrelated workspace diff. */
  watchVerificationPaths?: readonly string[]
  /** Host-only local implementation ceiling. Never an external write grant. */
  watchSourceOnly?: boolean
  /** Host-injected active tool-call id. Callers cannot supply or persist it. */
  activeToolCallId?: string
  /** Host-internal, never derived from an action argument. */
  canvasBrowserRequestId?: string
  /** Kun runtime data root; used to allow sandbox-safe reads of background shell output files. */
  runtimeDataDir?: string
  /** Store used to offload oversized tool results from model context. */
  artifactStore?: ArtifactStore
  abortSignal: AbortSignal
  /** Resolves a pending approval with the user's decision. */
  awaitApproval: (
    approval: ApprovalRequest
  ) => Promise<'allow' | 'deny' | ApprovalResolution>
  /** Resolves structured input through the initiating interactive client. */
  awaitUserInput?: (
    input: Omit<UserInputRequest, 'threadId' | 'turnId'>
  ) => Promise<UserInputResolution>
}

/** Compact summary of one completed Fast Context discovery, scoped to its owning tasks. */
export interface FastContextPriorDiscovery {
  readonly id: number
  readonly kind: 'grep' | 'glob'
  readonly taskIndexes: readonly number[]
  readonly pattern: string
  readonly literal: boolean
  readonly pathArg?: string
  readonly paths: readonly string[]
  readonly matches: readonly { readonly relative_path: string; readonly line: number; readonly text: string }[]
}

/** Compact import and bare-filename clues extracted from a completed read's visible window. */
export interface FastContextPriorRead {
  readonly taskIndexes: readonly number[]
  readonly path: string
  readonly importSpecs: readonly string[]
  readonly bareFileNames: readonly string[]
}

/** Bounded prefix summary cached per (read scope, path) across one Fast Context child run. */
export interface FastContextFileBodySummary {
  readonly prefixLines: number
  readonly expToks: ReadonlySet<string>
  readonly declSyms: ReadonlySet<string>
  readonly headToks: ReadonlySet<string>
  readonly dl: number
  readonly tf: ReadonlyMap<string, number>
  readonly firstNonEmpty: { readonly line: number; readonly text: string } | null
}

/** Single advisory entry in a Fast Context grep evidence shortlist. */
export interface FastContextShortlistAnchor {
  readonly relative_path: string
  readonly line: number
  readonly text: string
  readonly source: 'grep' | 'related_line' | 'related_file'
}

/** Per-call immutable view of completed run state whose task set covers the active call. */
export interface FastContextEvidenceContext {
  readonly priorDiscoveries: readonly FastContextPriorDiscovery[]
  /** Discovery ids completed inside the same parallel batch as the focal call. */
  readonly currentDiscoveryIds?: ReadonlySet<number>
  readonly seenReadPaths: ReadonlySet<string>
  readonly priorReads?: readonly FastContextPriorRead[]
  readonly explicitFiles: readonly string[]
  readonly bareFileNames: readonly string[]
  readonly testIntent: boolean
  readonly taskText?: string
  readonly perTaskTexts?: readonly string[]
  readonly taskIndexes?: readonly number[]
  /** Shared per-run cache keyed by `${readScopeKey}\u0000${path}` to avoid rereading prefixes. */
  readonly bodyCache?: Map<string, Promise<FastContextFileBodySummary | null>>
  readonly readScopeKey?: string
}

/** Per-run Fast Context retrieval state shared by grep, glob, and read. */
export interface FastContextRunScope {
  /** Workspace-relative files or directories the parent marked as likely relevant. */
  readonly hintPaths: readonly string[]
  /** Lowercased identifier-like terms from the grouped task titles and queries. */
  readonly queryTerms: readonly string[]
  /** Source commands in this run that hit their time limit. */
  timedOutCommands: number
}

export type ToolCallLike = {
  callId: string
  toolName: string
  providerId?: string
  toolKind?: 'tool_call' | 'command_execution' | 'file_change'
  arguments: Record<string, unknown>
}

export type ToolExecutionUpdate = {
  output: unknown
  isError?: boolean
  /**
   * Structured sideband stored on the tool_result item for clients. It is
   * never projected into model context; keep `output` as the model-facing
   * summary when both are present.
   */
  meta?: Record<string, unknown>
}

export type ToolHostResult = {
  item: TurnItem
  /** True if the call was decided by an approval. */
  approved: boolean
}

/**
 * Port for executing tool calls. The local tool host uses approval
 * boundaries and abort-signal cancellation; a remote host can fan out
 * to a sandboxed environment. The loop and tests only see the port.
 */
export interface ToolHost {
  readonly id: string
  /**
   * List tools available for the current turn. Tool hosts MAY scope
   * the list by mode/client context (e.g. only expose `create_plan`
   * during plan turns) so the model is not tempted to call gated
   * tools in normal agent turns.
   */
  listTools(context?: ToolHostContext): Promise<{
    name: string
    description: string
    inputSchema: Record<string, unknown>
    toolKind?: 'tool_call' | 'command_execution' | 'file_change'
    providerId?: string
    providerKind?: ToolProviderKind
  }[]>
  execute(
    call: ToolCallLike,
    context: ToolHostContext,
    onUpdate?: (item: TurnItem) => Promise<void> | void
  ): Promise<ToolHostResult>
  /**
   * Optional hook run after a parallel Fast Context batch settles and before
   * results are persisted. Defined entries replace matching indices without
   * mutating the original result objects.
   */
  finalizeToolBatch?(
    entries: ReadonlyArray<{ readonly call: ToolCallLike; readonly result: ToolHostResult }>,
    context: ToolHostContext
  ): Promise<ReadonlyArray<ToolHostResult | undefined>>
  /** Optional runtime hygiene hook used when compaction/discard invalidates read context. */
  clearReadTracker?(threadId?: string): void
}
