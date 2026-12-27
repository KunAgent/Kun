import { AttachmentAliasesSchema } from './attachment-aliases.js'
import { GraphLeadLifecycleSchema, GraphPlanningLifecycleSchema } from './turn-graph-lifecycle.js'
export { GraphLeadLifecycleSchema, GraphPlanningLifecycleSchema, type GraphLeadLifecycle, type GraphPlanningLifecycle } from './turn-graph-lifecycle.js'
import { QueuedEditSchema } from './queued-edit.js'
import { RequiredToolGateSchema } from './turn-required-tool-gate.js'
export { RequiredToolGateSchema, type RequiredToolGate } from './turn-required-tool-gate.js'
import { PaperTurnContextSchema, validatePaperTurnCombination } from './paper-turn-context.js'
import { HarnessGatewayBindingSchema, HarnessGatewayAliasGrantSchema } from './harness-gateway-binding.js'
import { z } from 'zod'
import { MemoryRelationAnnotation, MEMORY_CONTEXT_MAX_RELATIONS } from './memory-working-context.js'
import { SteeringDeliverySchema } from './steering-delivery.js'
import { TurnItem, UserFileReferenceSchema, UserMessageSource, WatchAction } from './items.js'
import { GuiDesignArtifactContextSchema, GuiPlanContextSchema } from './turn-gui-context.js'
export { GuiDesignArtifactContextSchema, GuiPlanContextSchema, GuiPlanOperationSchema } from './turn-gui-context.js'
export type { GuiDesignArtifactContextJson, GuiPlanContextJson, GuiPlanOperationJson } from './turn-gui-context.js'
import {
  ApprovalPolicySchema,
  ApprovalReviewerSchema,
  SandboxModeSchema
} from './policy.js'
import { MAX_TURN_ATTACHMENT_IDS } from './attachments.js'
import {
  ComposerContextAttachmentSchema,
  MAX_COMPOSER_CONTEXT_ATTACHMENTS
} from './composer-context.js'
import { GraphOrchestrationStrategySchema } from './graph.js'
import { nativeReasoningHarness, TurnReasoningEffortSchema } from './turn-reasoning.js'
import { TurnModelTimingSchema } from './turn-model-timing.js'
import { ThreadRetentionPolicySchema } from './thread-retention.js'
import {
  DesignDocumentTargetSchema,
  DesignImagePlacementTargetSchema,
  DesignTaskProfileInputSchema,
  DesignTaskProfileSchema
} from './design-task-profile.js'
import { WriteTurnContextSchema } from './write-turn-context.js'
import { HarnessCredentialModeSchema, HarnessIdSchema } from './harness.js'
import { HarnessNativeAgentIdSchema } from './harness-native-agents.js'
import { ActingTurnModelRouteSchema } from './turn-acting-route.js'
import { ManagerLeaseSettlementSchema } from './turn-manager-lease.js'
import { HarnessSettingValuesSchema } from './harness-session-settings.js'
export * from './turn-manager-lease.js'

export { TurnReasoningEffortSchema } from './turn-reasoning.js'
export { TurnModelTimingSchema, type TurnModelTiming } from './turn-model-timing.js'
export type { TurnReasoningEffort } from './turn-reasoning.js'

/**
 * Upper bound for a turn-scoped persona. Personas are short stance/voice
 * guidance, not documents; the cap keeps a mistyped paste from displacing
 * conversation context.
 */
export const TURN_PERSONA_MAX_CHARS = 2000

/**
 * Mode enum, inlined here (instead of importing `ThreadMode` from
 * `threads.js`) to avoid a `threads <-> turns` module init cycle:
 * `threads.ts` already imports `TurnSchema` from this file. The two
 * literals must stay in sync with `ThreadMode` in `threads.ts`.
 */
const TurnModeSchema = z.enum(['agent', 'plan'])
export const SubagentResumeRequestSchema = z.object({
  childId: z.string().trim().min(1).max(256),
  expectedResumeCount: z.number().int().nonnegative()
}).strict()
export type SubagentResumeRequest = z.infer<typeof SubagentResumeRequestSchema>
/**
 * Runtime-authored provenance for a restart auto-resume turn. It keeps the
 * continuation chain bounded: a turn that only exists to recover an interrupted
 * turn must never be auto-resumed again.
 */
export const InterruptedTurnResumeSchema = z.object({
  /** The interrupted turn this continuation was launched for. */
  sourceTurnId: z.string().trim().min(1).max(256)
}).strict()
export type InterruptedTurnResume = z.infer<typeof InterruptedTurnResumeSchema>
/**
 * Codex service tier on a Kun turn. `priority` is Fast and `ultrafast` is
 * Ultrafast. Standard speed is the absence of this field on a Kun request;
 * a native Codex turn sends the wire value `default` so a previous thread
 * tier does not stick.
 */
export const TurnServiceTierSchema = z.enum(['priority', 'ultrafast'])
export type TurnServiceTier = z.infer<typeof TurnServiceTierSchema>
export const TurnClientSurfaceSchema = z.enum(['gui', 'tui', 'cli', 'api', 'im', 'extension'])
export type TurnClientSurface = z.infer<typeof TurnClientSurfaceSchema>

export { ActingTurnModelRouteSchema, type ActingTurnModelRoute } from './turn-acting-route.js'


export const TurnStatus = z.enum([
  'queued',
  'running',
  'completed',
  'failed',
  'aborted'
])
export type TurnStatus = z.infer<typeof TurnStatus>

/** Behavior when a scheduled turn's target time was missed beyond the grace window. */
export const ScheduleMissedPolicySchema = z.enum(['pause', 'send_immediately'])
export type ScheduleMissedPolicy = z.infer<typeof ScheduleMissedPolicySchema>

export const InjectedMemorySummarySchema = z.object({
  id: z.string().min(1),
  content: z.string()
})
export type InjectedMemorySummary = z.infer<typeof InjectedMemorySummarySchema>

export const InjectedInstructionSourceSchema = z.object({
  scope: z.enum(['global', 'workspace']),
  path: z.string().min(1),
  bytes: z.number().int().nonnegative(),
  truncated: z.boolean().default(false)
})
export type InjectedInstructionSource = z.infer<typeof InjectedInstructionSourceSchema>


export const TurnSchema = z.object({
  id: z.string().min(1),
  threadId: z.string().min(1),
  /** Client-generated admission key. Missing on turns created by legacy clients. */
  clientRequestId: z.string().trim().min(1).max(256).optional(),
  /** SHA-256 of the canonical start request bound to clientRequestId. */
  clientRequestFingerprint: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  /** Set when the user item and any first-turn ownership locks are durably committed. */
  admissionCompletedAt: z.string().optional(),
  /**
   * Marks a start record whose user item/profile commit has not reached the
   * durable admission boundary yet. Missing is intentional for committed and
   * legacy turns so restart recovery never mistakes old history for debris.
   */
  admissionPending: z.literal(true).optional(),
  /** Host-only provenance, never accepted as part of StartTurnRequest. */
  sessionWatch: z.object({ id: z.string(), parent: z.string(), phase: WatchAction,
    inheritAccess: z.literal(true).optional(),
    writePaths: z.array(z.string().min(1).max(1024)).max(24).optional(),
    verificationPaths: z.array(z.string().min(1).max(1024)).min(1).max(24).optional() }).optional(),
  status: TurnStatus,
  prompt: z.string(),
  paperContext: PaperTurnContextSchema.optional(),
  paperContextSha256: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  paperModelRequests: z.number().int().min(0).max(1).optional(),
  messageSource: UserMessageSource.optional(),
  /** Explicit one-click continuation request for an interrupted generic child. */
  subagentResume: SubagentResumeRequestSchema.optional(),
  /** Set only on restart auto-resume turns. */
  interruptedResume: InterruptedTurnResumeSchema.optional(),
  model: z.string().optional(),
  providerId: z.string().optional(),
  /** Frozen harness identity; inferred at admission when absent on legacy records. */
  harnessId: HarnessIdSchema.optional(),
  /** Persistent-team permission captured at admission; pending task edits cannot widen this turn. */
  collaborationEnabled: z.boolean().optional(),
  /** Frozen credential mode for the frozen harness; defaults to the harness's first mode. */
  credentialMode: HarnessCredentialModeSchema.optional(),
  /** Native Agent (OpenCode primary agent) frozen for this turn; absent keeps permission mapping. */
  harnessAgentId: HarnessNativeAgentIdSchema.optional(),
  harnessSettings: HarnessSettingValuesSchema.optional(),
  gatewayBinding: HarnessGatewayBindingSchema.optional(),
  gatewayAliasGrants: z.array(HarnessGatewayAliasGrantSchema).max(2).optional(),
  accountId: z.string().min(1).optional(),
  /** First successfully resolved route; immutable for the remainder of this turn. */
  actingModelRoute: ActingTurnModelRouteSchema.optional(),
  reasoningEffort: TurnReasoningEffortSchema.optional(),
  serviceTier: TurnServiceTierSchema.optional(),
  /** Client that initiated this turn. Used only for per-turn capability and prompt scoping. */
  clientSurface: TurnClientSurfaceSchema.optional(),
  /** Immutable execution-authority snapshot captured when this turn starts. */
  approvalPolicy: ApprovalPolicySchema.optional(),
  sandboxMode: SandboxModeSchema.optional(),
  approvalReviewer: ApprovalReviewerSchema.optional(),
  /** Steered text queued by the user mid-turn. Cleared on completion. */
  steering: z.array(z.string()).default([]),
  steeringDeliveries: z.array(SteeringDeliverySchema).max(256).optional(),
  queueEdit: QueuedEditSchema.optional(),
  /** Trusted shared-turn view metadata; never parsed from StartTurnRequest. */
  attachmentAliases: AttachmentAliasesSchema.optional(),
  steeredToTurnId: z.string().optional(),
  createdAt: z.string(),
  /** Optional UTC ISO 8601 timestamp gating when a queued turn becomes eligible to start. */
  scheduledFor: z.string().datetime({ offset: true }).optional(),
  /** Optional IANA timezone captured when the user picked the scheduled wall-clock time. */
  scheduleTimeZone: z.string().trim().min(1).max(128).optional(),
  /** What to do if the host wakes or restarts after the missed-schedule grace window. */
  scheduleMissedPolicy: ScheduleMissedPolicySchema.optional(),
  /** Set when a scheduled turn missed its window and was parked for user review. */
  scheduleMissedAt: z.string().datetime({ offset: true }).optional(),
  startedAt: z.string().optional(),
  /** Last executable history item before durable queue promotion. */
  queueExecutionAnchorItemId: z.string().optional(),
  /** Fresh input admitted after Stop when no older queued input existed. */
  queueResumeSourceTurnId: z.string().optional(),
  finishedAt: z.string().optional(),
  /** Average TTFT and tok/s over this turn's model calls; set when it settles. */
  modelTiming: TurnModelTimingSchema.optional(),
  items: z.array(TurnItem).default([]),
  attachmentIds: z.array(z.string().min(1)).default([]),
  composerContexts: z.array(ComposerContextAttachmentSchema).max(MAX_COMPOSER_CONTEXT_ATTACHMENTS).optional(),
  activeSkillIds: z.array(z.string().min(1)).default([]),
  injectedMemoryIds: z.array(z.string().min(1)).default([]),
  injectedMemorySummaries: z.array(InjectedMemorySummarySchema).default([]),
  injectedMemoryRelations: z.array(MemoryRelationAnnotation).max(MEMORY_CONTEXT_MAX_RELATIONS).optional(),
  /** User-approved standing rules injected this turn; see injectedMemoryIds. */
  injectedDirectiveIds: z.array(z.string().min(1)).default([]),
  injectedDirectiveSummaries: z.array(InjectedMemorySummarySchema).default([]),
  skillInjectionBytes: z.number().int().nonnegative().optional(),
  injectedInstructionSources: z.array(InjectedInstructionSourceSchema).default([]),
  instructionInjectionBytes: z.number().int().nonnegative().optional(),
  workspaceCheckpointId: z.string().min(1).optional(),
  /** Pending GUI checkpoint whose completion gates the first mutating tool. */
  workspaceCheckpointRequestId: z.string().min(1).optional(),
  toolCatalogFingerprint: z.string().optional(),
  toolCatalogToolCount: z.number().int().nonnegative().optional(),
  toolCatalogDrift: z.boolean().optional(),
  /** Optional persisted hard-tool gate. Missing legacy values mean inactive. */
  requiredToolGate: RequiredToolGateSchema.optional(),
  /** Optional durable ownership state for a suspended/resumable Graph Lead. */
  graphLeadLifecycle: GraphLeadLifecycleSchema.optional(),
  /** Durable pre-GraphRun planning ownership for Graph turns. */
  graphPlanningLifecycle: GraphPlanningLifecycleSchema.optional(),
  /** Extension-run budget accounting persisted across runtime restarts. */
  extensionBudgetTokenBaseline: z.number().int().nonnegative().optional(),
  extensionModelRequests: z.number().int().nonnegative().optional(),
  extensionToolInvocations: z.number().int().nonnegative().optional(),
  guiPlan: GuiPlanContextSchema.optional(),
  /**
   * True for renderer-owned design canvas turns. Kun advertises the
   * `design_canvas` tool only for these turns; the renderer applies the
   * returned ops to its canvas store.
   */
  guiDesignCanvas: z.boolean().optional(),
  /**
   * True for renderer-owned Excalidraw canvas turns. Kun advertises
   * `design_apply_excalidraw` only for these turns; ShapeOps stay hidden.
   */
  guiExcalidrawCanvas: z.boolean().optional(),
  /** True only for product Design-mode turns; Code canvas turns leave it unset. */
  guiDesignMode: z.boolean().optional(),
  /** Client presentation hint, not authority to run a local program. */
  guiBlender: z.boolean().optional(),
  /** Desktop preference for a brief explanation in Code delivery, never a tool grant. */
  guiCodeLearning: z.boolean().optional(),
  /** Product surface that owns this turn. Missing legacy values behave as Code. */
  agentSurface: z.enum(['code', 'write', 'design']).optional(),
  /** Effective immutable Design profile snapshotted at admission. */
  designProfile: DesignTaskProfileSchema.optional(),
  /** Explicit replay target duplicated from the effective Design profile. */
  designDocumentTarget: DesignDocumentTargetSchema.optional(),
  /** Durable document reference for Write turns; verified again at promotion. */
  writeContext: WriteTurnContextSchema.optional(),
  /**
   * Turn-scoped persona text chosen by the user in the composer. Rendered as
   * a `user`-authority dynamic context block after history, so it never
   * touches the immutable prefix or the cached history span.
   */
  persona: z.string().max(TURN_PERSONA_MAX_CHARS).optional(),
  /** Reserved first-class SVG artifact for structured SVG tools. */
  guiDesignArtifact: GuiDesignArtifactContextSchema.optional(),
  /**
   * Optional per-turn mode override. When set, it takes precedence over
   * the thread mode for this turn (e.g. a Plan-mode turn inside an
   * otherwise agent thread, or a Build turn that runs as agent).
   */
  mode: TurnModeSchema.optional(),
  /** Per-turn orchestration strategy. Missing legacy values behave as direct. */
  orchestration: GraphOrchestrationStrategySchema.default('direct'),
  /** Original Graph admission, retained even when a queue edit returns to direct. */
  orchestrationSource: z.enum(['swarm', 'ultra', 'explicit']).optional(),
  /**
   * True when no interactive user is attached to this turn (IM bridges,
   * headless runs). Kun hides `user_input`/`request_user_input` and
   * rejects calls to them instead of blocking on a GUI answer.
   */
  disableUserInput: z.boolean().optional(),
  /** IM-bridge turn; gates IM-only tools such as outbound attachment delivery. */
  imContext: z.boolean().optional(),
  /** Managed plan build: selects the `plan-build` admission usage. */
  planBuild: z.boolean().optional(),
  /** Optional stable machine-readable reason for a terminal turn. */
  terminalCode: z.string().trim().min(1).max(128).optional(),
  /** Internal Manager-authored ownership-expiry provenance. */
  managerLeaseSettlement: ManagerLeaseSettlementSchema.optional(),
  error: z.string().optional()
})
export type Turn = z.infer<typeof TurnSchema>

export const StartTurnRequest = z.object({
  prompt: z.string().min(1),
  paperContext: PaperTurnContextSchema.optional(),
  /** Retry-stable client-generated admission key, scoped to this thread. */
  clientRequestId: z.string().trim().min(1).max(256).optional(),
  /** Quota recovery: null requires a new thread; an id requires that failure to still be latest. */
  /** Ephemeral routing reservation; not copied onto the stored turn. */
  quotaLease: z.string().uuid().optional(),
  expectedLatestTurnId: z.string().trim().min(1).max(256).nullable().optional(),
  /**
   * Opaque one-time host proof for the first turn in a managed plan-build
   * fork. It contributes to the canonical request fingerprint but is never
   * copied into a durable Turn record.
   */
  displayText: z.string().optional(),
  messageSource: UserMessageSource.optional(),
  /** Binds this turn to one interrupted child and its last observed attempt. */
  subagentResume: SubagentResumeRequestSchema.optional(),
  /** Marks a restart auto-resume turn and the turn it continues. */
  interruptedResume: InterruptedTurnResumeSchema.optional(),
  model: z.string().optional(),
  providerId: z.string().optional(),
  /**
   * Explicit harness override for this turn. Absent means "inherit the
   * thread's harness (or infer from the provider for legacy records)".
   */
  harnessId: HarnessIdSchema.optional(),
  /** Explicit credential mode; absent means "the harness's default". */
  credentialMode: HarnessCredentialModeSchema.optional(),
  /** Native Agent for harnesses that declare `nativeAgents`; ignored by others. */
  harnessAgentId: HarnessNativeAgentIdSchema.optional(),
  /** Values for Agent-published settings; unknown ids are ignored. */
  harnessSettings: HarnessSettingValuesSchema.optional(),
  gatewayBinding: HarnessGatewayBindingSchema.optional(),
  accountId: z.string().min(1).optional(),
  reasoningEffort: TurnReasoningEffortSchema.optional(),
  serviceTier: TurnServiceTierSchema.optional(),
  /** Initiating client surface. It does not grant authority beyond the advertised tool policy. */
  clientSurface: TurnClientSurfaceSchema.optional(),
  approvalPolicy: ApprovalPolicySchema.optional(),
  sandboxMode: SandboxModeSchema.optional(),
  approvalReviewer: ApprovalReviewerSchema.optional(),
  /**
   * Optional per-turn mode. Overrides the thread mode for this turn so
   * the GUI can toggle Plan/agent without recreating the thread. In Plan
   * mode Kun advertises `create_plan` for the whole conversation.
   */
  mode: TurnModeSchema.optional(),
  /**
   * Optional persona text for this turn only. It guides tone, stance, and
   * working style; it cannot grant tools or relax policy. Kun renders it as
   * a `user`-authority context block after history so switching personas
   * mid-thread leaves the cached prefix and history byte-stable.
   */
  persona: z.string().max(TURN_PERSONA_MAX_CHARS).optional(),
  /**
   * Explicitly selects host-owned Graph orchestration for this turn.
   * Missing values preserve the existing direct agent loop.
   */
  orchestration: GraphOrchestrationStrategySchema.default('direct'),
  attachments: z
    .array(
      z.object({
        path: z.string().min(1),
        name: z.string().min(1)
      })
    )
    .optional(),
  attachmentIds: z.array(z.string().min(1)).max(MAX_TURN_ATTACHMENT_IDS).refine(
    (ids) => new Set(ids).size === ids.length,
    { message: 'attachmentIds must not contain duplicates' }
  ).default([]),
  composerContexts: z.array(ComposerContextAttachmentSchema)
    .max(MAX_COMPOSER_CONTEXT_ATTACHMENTS)
    .refine(
      (attachments) => new Set(attachments.map((attachment) => attachment.attachmentId)).size === attachments.length,
      { message: 'composerContexts must not contain duplicate attachmentId values' }
    )
    .default([]),
  /**
   * ADE manager threads: pending worker-notice ids attached via
   * composerContexts, acked after admission. Request-scoped, not persisted.
   */
  ackNoticeIds: z.array(z.string().trim().min(1).max(256)).max(1_024).optional(),
  fileReferences: z.array(UserFileReferenceSchema).default([]),
  workspaceCheckpointId: z.string().min(1).optional(),
  workspaceCheckpointRequestId: z.string().min(1).optional(),
  /**
   * Optional GUI plan context. When set, Kun advertises the
   * `create_plan` tool for the turn and writes only to the reserved
   * path advertised in the context.
   */
  guiPlan: GuiPlanContextSchema.optional(),
  /**
   * True for renderer-owned design canvas turns. Enables the `design_canvas`
   * tool for this turn only.
   */
  guiDesignCanvas: z.boolean().optional(),
  /**
   * True for renderer-owned Excalidraw canvas turns. Kun advertises
   * `design_apply_excalidraw` only for these turns; ShapeOps stay hidden.
   */
  guiExcalidrawCanvas: z.boolean().optional(),
  /** True only for product Design-mode turns; Code canvas turns leave it unset. */
  guiDesignMode: z.boolean().optional(),
  /** GUI has a compatible local presentation renderer. */
  guiBlender: z.boolean().optional(),
  /** Desktop preference for a brief explanation in Code delivery, never a tool grant. */
  guiCodeLearning: z.boolean().optional(),
  /** Product surface used to scope subagent discovery and execution. */
  agentSurface: z.enum(['code', 'write', 'design']).optional(),
  /** Candidate profile for the first Design turn, or a matching later-turn snapshot. */
  designProfile: DesignTaskProfileInputSchema.optional(),
  /** Canvas routing target; when supplied it must match designProfile.documentTarget. */
  designDocumentTarget: DesignDocumentTargetSchema.optional(),
  /** Durable document reference for Write turns. */
  writeContext: WriteTurnContextSchema.optional(),
  /** Frozen target for durable placement of a generated primary image. */
  designImagePlacementTarget: DesignImagePlacementTargetSchema.optional(),
  /** Reserved first-class SVG artifact for structured SVG tools. */
  guiDesignArtifact: GuiDesignArtifactContextSchema.optional(),
  /**
   * True when the caller cannot relay structured input prompts to a
   * user (IM bridges such as WeChat/Feishu, headless runs). The turn
   * runs without the `user_input`/`request_user_input` tools.
   */
  disableUserInput: z.boolean().optional(),
  /**
   * True when the turn is handled through an IM bridge. This gates
   * IM-only tool exposure separately from generic headless turns.
   */
  imContext: z.boolean().optional(),
  /** External-harness plan build: admission enforces the host worktree. */
  planBuild: z.boolean().optional(),
  /**
   * When true and the thread already has an active turn, the request is
   * persisted as a queued turn instead of being rejected with a busy
   * conflict. The runtime starts queued turns in order once the active
   * turn settles. Callers that omit this keep the historical 409 behavior.
   */
  enqueueIfBusy: z.boolean().optional(),
  /**
   * Optional future UTC ISO 8601 timestamp for Scheduled Send on this thread.
   * Requests carrying a future `scheduledFor` are persisted directly as durable
   * queued turns (even on an idle thread) and dispatched once due.
   */
  scheduledFor: z.string().datetime({ offset: true }).optional(),
  /** IANA timezone recorded when the user scheduled this send. */
  scheduleTimeZone: z.string().trim().min(1).max(128).optional(),
  /** Policy when the host was offline past the missed-schedule grace window. */
  scheduleMissedPolicy: ScheduleMissedPolicySchema.optional()
}).superRefine((value, ctx) => {
  validatePaperTurnCombination(value, ctx)
  if (value.reasoningEffort === 'kun-ultra' && value.harnessId && value.harnessId !== 'kun') {
    ctx.addIssue({ code: 'custom', path: ['reasoningEffort'], message: 'Kun Ultra requires Kun Agent.' })
  }
  const nativeHarness = nativeReasoningHarness(value.reasoningEffort)
  if (nativeHarness && ((value.harnessId && value.harnessId !== nativeHarness) ||
    (value.credentialMode && value.credentialMode !== 'native-login'))) {
    ctx.addIssue({ code: 'custom', path: ['reasoningEffort'], message: `${value.reasoningEffort} requires native ${nativeHarness}` })
  }
  if (Boolean(value.designProfile) !== Boolean(value.designDocumentTarget)) {
    ctx.addIssue({
      code: 'custom',
      path: ['designDocumentTarget'],
      message: 'designProfile and designDocumentTarget must be supplied together'
    })
  }
  if (
    value.designProfile &&
    value.designDocumentTarget &&
    (
      value.designProfile.documentTarget.documentId !== value.designDocumentTarget.documentId ||
      value.designProfile.documentTarget.boardArtifactId !== value.designDocumentTarget.boardArtifactId
    )
  ) {
    ctx.addIssue({
      code: 'custom',
      path: ['designDocumentTarget'],
      message: 'designDocumentTarget must match designProfile.documentTarget'
    })
  }
  if (value.designProfile && value.agentSurface && value.agentSurface !== 'design') {
    ctx.addIssue({
      code: 'custom',
      path: ['agentSurface'],
      message: 'a Design profile requires agentSurface design'
    })
  }
  if (value.designImagePlacementTarget && value.designProfile?.outputMedium !== 'image') {
    ctx.addIssue({
      code: 'custom',
      path: ['designImagePlacementTarget'],
      message: 'image placement requires an image Design profile'
    })
  }
})
export type StartTurnRequest = z.input<typeof StartTurnRequest>

export const StartTurnResponse = z.object({
  threadId: z.string().min(1),
  turnId: z.string().min(1),
  userMessageItemId: z.string().min(1),
  /** Present for enqueueIfBusy requests persisted as queued turns. */
  status: TurnStatus.optional(),
  /** 1-based position among this thread's queued turns when status is queued. */
  queuedPosition: z.number().int().positive().optional(),
  /** Present when the turn is scheduled for a future time. */
  scheduledFor: z.string().datetime({ offset: true }).optional(),
  /** Durable thread ownership; distinct from the effective surface of this turn. */
  threadAgentSurface: z.enum(['code', 'write', 'design']).optional(),
  /** Effective surface for this turn. */
  agentSurface: z.enum(['code', 'write', 'design']).optional(),
  designProfile: DesignTaskProfileSchema.optional(),
  designDocumentTarget: DesignDocumentTargetSchema.optional(),
  writeContext: WriteTurnContextSchema.optional()
})
export type StartTurnResponse = z.infer<typeof StartTurnResponse>

export const CancelQueuedTurnResponse = z.object({
  threadId: z.string().min(1),
  turnId: z.string().min(1),
  status: z.literal('aborted')
}).strict()
export type CancelQueuedTurnResponse = z.infer<typeof CancelQueuedTurnResponse>

export const MoveQueuedTurnRequest = z.object({
  /** Move the queued turn directly before this queued sibling. */
  beforeTurnId: z.string().min(1).optional(),
  /** Move the queued turn directly after this queued sibling. */
  afterTurnId: z.string().min(1).optional()
}).refine(
  (value) => Boolean(value.beforeTurnId) !== Boolean(value.afterTurnId),
  { message: 'exactly one of beforeTurnId or afterTurnId is required' }
)
export type MoveQueuedTurnRequest = z.infer<typeof MoveQueuedTurnRequest>

export const UpdateQueuedTurnScheduleRequest = z.object({
  /** Clear the schedule and promote this queued turn for immediate dispatch. */
  sendNow: z.boolean().optional(),
  /** New future ISO 8601 timestamp (with offset) for this queued turn. */
  scheduledFor: z.string().datetime({ offset: true }).optional(),
  scheduleTimeZone: z.string().trim().min(1).max(128).optional(),
  scheduleMissedPolicy: ScheduleMissedPolicySchema.optional()
}).strict().refine(
  (value) => value.sendNow === true || Boolean(value.scheduledFor),
  { message: 'either sendNow=true or scheduledFor is required' }
).refine(
  (value) => !(value.sendNow === true && value.scheduledFor),
  { message: 'sendNow and scheduledFor cannot both be set' }
)
export type UpdateQueuedTurnScheduleRequest = z.infer<typeof UpdateQueuedTurnScheduleRequest>

export const UpdateQueuedTurnScheduleResponse = z.object({
  threadId: z.string().min(1),
  turnId: z.string().min(1),
  status: TurnStatus,
  scheduledFor: z.string().datetime({ offset: true }).optional(),
  scheduleTimeZone: z.string().optional(),
  scheduleMissedPolicy: ScheduleMissedPolicySchema.optional()
}).strict()
export type UpdateQueuedTurnScheduleResponse = z.infer<typeof UpdateQueuedTurnScheduleResponse>

export const SteerTurnRequest = z.object({
  operationId: z.string().trim().min(1).max(256).optional(),
  sourceTurnId: z.string().trim().min(1).optional(),
  text: z.string().min(1),
  displayText: z.string().optional(),
  messageSource: UserMessageSource.optional(),
  attachmentIds: z.array(z.string().trim().min(1)).max(MAX_TURN_ATTACHMENT_IDS).refine(
    (ids) => new Set(ids).size === ids.length,
    { message: 'attachmentIds must not contain duplicates' }
  ).optional()
})
export type SteerTurnRequest = z.infer<typeof SteerTurnRequest>

export const SteeringEntrySchema = z.object({
  text: z.string().trim().min(1),
  displayText: z.string().trim().min(1).optional(),
  messageSource: UserMessageSource.optional(),
  attachmentIds: z.array(z.string().trim().min(1)).max(MAX_TURN_ATTACHMENT_IDS).refine(
    (ids) => new Set(ids).size === ids.length,
    { message: 'attachmentIds must not contain duplicates' }
  ).optional()
}).strict()
export type SteeringEntry = z.infer<typeof SteeringEntrySchema>

export const ReplaceSteeringRequest = z.object({
  entries: z.array(SteeringEntrySchema).max(32)
}).strict()
export type ReplaceSteeringRequest = z.infer<typeof ReplaceSteeringRequest>

export const SteeringQueueResponse = z.object({
  threadId: z.string().min(1),
  turnId: z.string().min(1),
  entries: z.array(SteeringEntrySchema)
}).strict()
export type SteeringQueueResponse = z.infer<typeof SteeringQueueResponse>

export const InterruptTurnRequest = z.object({
  /**
   * When true, discard generated items from the interrupted turn while
   * preserving the user's prompt. Omitted/false keeps the aborted items
   * visible for inspection.
   */
  discard: z.boolean().optional()
})
export type InterruptTurnRequest = z.infer<typeof InterruptTurnRequest>

export const InterruptTurnResponse = z.object({
  threadId: z.string().min(1),
  turnId: z.string().min(1),
  status: TurnStatus
})
export type InterruptTurnResponse = z.infer<typeof InterruptTurnResponse>

export const CancelToolCallResponse = z.object({
  threadId: z.string().min(1),
  turnId: z.string().min(1),
  callId: z.string().min(1),
  status: z.enum(['cancellation_requested', 'already_requested'])
}).strict()
export type CancelToolCallResponse = z.infer<typeof CancelToolCallResponse>

export const CompactRequest = z.object({
  reason: z.string().optional(),
  /** Optional explicit token budget. */
  budgetTokens: z.number().int().positive().optional(),
  /** Archive history through this completed turn, preserving the later tail verbatim. */
  cutoffTurnId: z.string().trim().min(1).optional(),
  /** Internal prune path may explicitly skip the archive hook. */
  archiveBeforePrune: z.boolean().optional()
})
export type CompactRequest = z.infer<typeof CompactRequest>

export const CompactResponse = z.object({
  threadId: z.string().min(1),
  replacedTokens: z.number().int().nonnegative(),
  summary: z.string(),
  pinnedConstraints: z.array(z.string()),
  sourceDigest: z.string().min(1).optional(),
  digestMarker: z.string().min(1).optional(),
  sourceItemIds: z.array(z.string().min(1)).optional(),
  archivePath: z.string().min(1).optional(),
  archivedItems: z.number().int().nonnegative().optional(),
  retainedItems: z.number().int().nonnegative().optional(),
  contextEstimate: z.number().int().nonnegative().optional()
})
export type CompactResponse = z.infer<typeof CompactResponse>

export const PruneThreadRequest = ThreadRetentionPolicySchema
export type PruneThreadRequest = z.infer<typeof PruneThreadRequest>

export const PruneThreadResponse = z.object({
  threadId: z.string().min(1),
  policy: ThreadRetentionPolicySchema,
  pruned: z.boolean(),
  cutoffTurnId: z.string().min(1).optional(),
  archivedItems: z.number().int().nonnegative(),
  retainedItems: z.number().int().nonnegative(),
  archivePath: z.string().min(1).optional(),
  /** Complete pre-prune snapshot created before any canonical rewrite. */
  snapshotId: z.string().min(1).optional(),
  /** Number of turn skeletons removed from ThreadRecord.turns. */
  removedTurns: z.number().int().nonnegative().optional(),
  /** New replay floor for SSE clients; cursors below it must re-sync. */
  eventReplayFloorSeq: z.number().int().nonnegative().optional()
}).strict()
export type PruneThreadResponse = z.infer<typeof PruneThreadResponse>

export const PrunePreviewRequest = ThreadRetentionPolicySchema
export type PrunePreviewRequest = z.infer<typeof PrunePreviewRequest>

export const PrunePreviewResponse = z.object({
  threadId: z.string().min(1),
  cutoffTurnId: z.string().min(1).optional(),
  prunableTurns: z.number().int().nonnegative(),
  prunableItems: z.number().int().nonnegative(),
  retainedTurns: z.number().int().nonnegative(),
  retainedItems: z.number().int().nonnegative(),
  contextEstimateBefore: z.number().int().nonnegative(),
  contextEstimateAfter: z.number().int().nonnegative(),
  snapshotRequiredBytes: z.number().int().nonnegative(),
  blockedBy: z.array(z.enum(['active_turn', 'thread_missing', 'nothing_to_prune'])).default([]),
  /** Present when not blocked; pass back as expectedThreadRevision to prune. */
  threadRevision: z.number().int().nonnegative().optional()
}).strict()
export type PrunePreviewResponse = z.infer<typeof PrunePreviewResponse>

export const PruneCommitRequest = ThreadRetentionPolicySchema.extend({
  /** Optional optimistic-concurrency guard from a preceding preview. */
  expectedThreadRevision: z.number().int().nonnegative().optional()
})
export type PruneCommitRequest = z.infer<typeof PruneCommitRequest>

export const ThreadSnapshotSummary = z.object({
  snapshotId: z.string().min(1),
  createdAt: z.string().min(1),
  reason: z.enum(['prune', 'restore', 'scheduled', 'manual']),
  threadRevision: z.number().int().nonnegative(),
  bytes: z.number().int().nonnegative(),
  verified: z.boolean()
}).strict()
export type ThreadSnapshotSummary = z.infer<typeof ThreadSnapshotSummary>

export const ThreadSnapshotsResponse = z.object({
  threadId: z.string().min(1),
  snapshots: z.array(ThreadSnapshotSummary)
}).strict()
export type ThreadSnapshotsResponse = z.infer<typeof ThreadSnapshotsResponse>

export const RestoreSnapshotResponse = z.object({
  threadId: z.string().min(1),
  snapshotId: z.string().min(1),
  restored: z.boolean(),
  /** Safety snapshot captured immediately before the restore ran. */
  safetySnapshotId: z.string().min(1).optional()
}).strict()
export type RestoreSnapshotResponse = z.infer<typeof RestoreSnapshotResponse>

export const RewindThreadRequest = z.object({
  turnId: z.string().min(1)
})
export type RewindThreadRequest = z.infer<typeof RewindThreadRequest>

export const RewindThreadResponse = z.object({
  threadId: z.string().min(1),
  turnId: z.string().min(1),
  removedTurns: z.number().int().nonnegative(),
  remainingTurns: z.number().int().nonnegative()
})
export type RewindThreadResponse = z.infer<typeof RewindThreadResponse>

/**
 * A lightweight summary of one durable turn still waiting in a thread's queue.
 * Used by the renderer to reconcile locally-persisted rows against the runtime
 * after a crash between admission and local persistence.
 */
export const QueuedTurnSummarySchema = z.object({
  turnId: z.string().min(1),
  clientRequestId: z.string().trim().min(1).max(256).optional(),
  position: z.number().int().nonnegative(),
  createdAt: z.string(),
  scheduledFor: z.string().datetime({ offset: true }).optional(),
  scheduleTimeZone: z.string().optional(),
  scheduleMissedPolicy: ScheduleMissedPolicySchema.optional(),
  scheduleMissedAt: z.string().datetime({ offset: true }).optional(),
  prompt: z.string().optional(),
  displayText: z.string().optional(),
  model: z.string().optional(),
  mode: TurnModeSchema.optional()
}).strict()
export type QueuedTurnSummary = z.infer<typeof QueuedTurnSummarySchema>

export const QueuedTurnsResponseSchema = z.object({
  queuedTurns: z.array(QueuedTurnSummarySchema),
  queueBlocked: z.boolean().optional(),
  queuePauseReason: z.enum(['user_stop', 'restart_recovery']).optional(),
  pendingAdmissions: z.array(QueuedTurnSummarySchema.omit({ position: true })).optional(),
  settledTurns: z.array(z.object({
    turnId: z.string(), clientRequestId: z.string().optional(), status: TurnStatus,
    terminalCode: z.string().optional()
  })).optional()
}).strict()
export type QueuedTurnsResponse = z.infer<typeof QueuedTurnsResponseSchema>
