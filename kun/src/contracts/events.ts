import { AgentDispatchIntentEvent } from './agent-dispatch-event.js'
import { TaskSuggestionEvent } from './task-suggestion-event.js'
import { HarnessContinuationFailureSchema, HarnessContinuationPayloadSchema } from './harness-continuation.js'
import { z } from 'zod'
import { ContextSnapshotEvent } from './context-snapshot.js'
export { ContextSnapshotEvent, RequestContextTokenBreakdownSchema, type RequestContextTokenBreakdown } from './context-snapshot.js'
import { HarnessSessionStateEvent } from './harness-session-state.js'
export { HarnessSessionStateEvent } from './harness-session-state.js'
import { ApprovalChoiceSchema } from './approval-choice.js'
import {
  isPublicTurnItem,
  ContextWindowTurnItem,
  TurnItem,
  UserInputAnswerSchema,
  UserInputQuestionSchema,
  UserMessageSource
} from './items.js'
import { ThreadAgentSurface, ThreadGoalSchema, ThreadTodoListSchema } from './threads.js'
import { UsageEventSourceSchema, UsageSnapshotSchema } from './usage.js'
import { RuntimeErrorSeverity } from './errors.js'
import {
  ApprovalPolicySchema,
  ApprovalReviewerSchema,
  SandboxModeSchema
} from './policy.js'
import {
  ApprovalActionEnvelopeSchema,
  ApprovalReviewTerminalStatusSchema
} from './approvals.js'
import { RuntimeEventBase } from './runtime-event-base.js'
export { ChildRunActivity } from './runtime-event-base.js'
import {
  GraphEventEnvelopeV1Schema,
  GraphPlanningLifecycleEventV1Schema
} from './graph.js'
import {
  ScheduleMissedPolicySchema,
  SteeringEntrySchema,
  TurnClientSurfaceSchema,
  TurnReasoningEffortSchema,
  TurnServiceTierSchema
} from './turns.js'
import { MAX_TURN_ATTACHMENT_IDS } from './attachments.js'
import {
  DesignDocumentTargetSchema,
  DesignTaskProfileSchema
} from './design-task-profile.js'
import { WriteTurnContextSchema } from './write-turn-context.js'
import { ModelRequestFailureContextSchema } from './model-request-failure.js'
import { HarnessIdSchema } from './harness.js'
import { HarnessCapabilitiesSchema } from './harness-capabilities.js'
import { TaskWorkspaceEventPayloadSchema } from './task-workspace.js'

/**
 * Persisted runtime events. Every event has a per-thread `seq` so the
 * SSE stream can be replayed with `since_seq` after reconnects.
 */
export const RuntimeEventKind = z.enum([
  'harness_continuation_failed',
  'harness_session_recreated',
  'harness_session_recreation_failed',
  'agent_dispatch_intent',
  'task_suggestion',
  'thread_created',
  'thread_updated',
  'thread_pruned',
  'thread_restored',
  'turn_started',
  'turn_queued',
  'turn_schedule_updated',
  'turn_schedule_missed',
  'turn_completed',
  'turn_failed',
  'turn_aborted',
  'turn_steered',
  'turn_steering_updated',
  'item_created',
  'item_updated',
  'item_completed',
  'assistant_text_delta',
  'assistant_reasoning_delta',
  'tool_call_ready',
  'required_tool_gate',
  'model_request_retry',
  'model_route_switch',
  'tool_result_upload_wait',
  'tool_storm_suppressed',
  'source_tool_page',
  'tool_catalog_changed',
  'tool_call_started',
  'tool_call_finished',
  'approval_requested',
  'approval_resolved',
  'approval_review_started',
  'approval_review_completed',
  'user_input_requested',
  'user_input_resolved',
  'compaction_started',
  'compaction_completed',
  'context_window',
  'goal_updated',
  'goal_cleared',
  'todos_updated',
  'todos_cleared',
  'bash_session_started',
  'bash_session_updated',
  'bash_session_completed',
  'pipeline_stage',
  'delegated_runtime',
  'harness_runtime',
  'harness_session_state',
  'handoff_injected',
  'graph_planning',
  'graph_event',
  'task_workspace',
  'context_snapshot',
  'usage',
  'error',
  'canvas_receipt',
  'cursor_checkpoint',
  'heartbeat'
])
export type RuntimeEventKind = z.infer<typeof RuntimeEventKind>

export const PipelineStage = z.enum([
  'setup',
  'pre_start',
  'post_start',
  'input_received',
  'input_cached',
  'input_routed',
  'input_compressed',
  'input_remembered',
  'pre_send',
  'post_send',
  'response_received'
])
export type PipelineStage = z.infer<typeof PipelineStage>

/**
 * For assistant_*_delta events, item.text is the newly emitted fragment and
 * consumers MUST append it once by stable item id after applying the seq
 * idempotency gate. item_created/item_updated/item_completed and tool item
 * events carry authoritative snapshots and replace the projected item.
 */
export const ItemEvent = RuntimeEventBase.extend({
  kind: z.enum([
    'item_created',
    'item_updated',
    'item_completed',
    'assistant_text_delta',
    'assistant_reasoning_delta',
    'tool_call_started',
    'tool_call_finished'
  ]),
  /**
   * UTF-16 string offset of an assistant delta within the complete item text.
   * New producers persist the cumulative item snapshot before recording the
   * delta. Consumers can use this offset to make replay idempotent when a
   * hydration snapshot already contains some or all of the fragment. Legacy
   * events omit the field and retain append-once semantics.
   */
  deltaOffset: z.number().int().nonnegative().optional(),
  /** Execution start for a promoted queued user item; its createdAt stays unchanged. */
  turnStartedAt: z.string().optional(),
  item: TurnItem
})
export type ItemEvent = z.infer<typeof ItemEvent>

export const ThreadLifecycleEvent = RuntimeEventBase.extend({
  kind: z.enum(['thread_created', 'thread_updated', 'thread_pruned', 'thread_restored']),
  title: z.string().optional(),
  titleAuto: z.boolean().optional(),
  status: z.string().optional(),
  mode: z.enum(['agent', 'plan']).optional(),
  workspace: z.string().optional(),
  additionalWorkspaces: z.array(z.string()).optional(),
  knowledgeBases: z.array(z.object({
    id: z.string(),
    root: z.string(),
    name: z.string(),
    source: z.literal('write-workspace'),
    access: z.literal('read-only')
  })).optional(),
  approvalPolicy: ApprovalPolicySchema.optional(),
  approvalReviewer: ApprovalReviewerSchema.optional(),
  sandboxMode: SandboxModeSchema.optional(),
  modelRequestCaptureEnabled: z.boolean().optional(),
  agentSurface: ThreadAgentSurface.optional(),
  designProfile: DesignTaskProfileSchema.optional()
})
export type ThreadLifecycleEvent = z.infer<typeof ThreadLifecycleEvent>

export const TurnLifecycleEvent = RuntimeEventBase.extend({
  kind: z.enum([
    'turn_started',
    'turn_queued',
    'turn_schedule_updated',
    'turn_schedule_missed',
    'turn_completed',
    'turn_failed',
    'turn_aborted',
    'turn_steered'
  ]),
  status: z.string().optional(),
  scheduledFor: z.string().datetime({ offset: true }).optional(),
  scheduleTimeZone: z.string().optional(),
  scheduleMissedPolicy: ScheduleMissedPolicySchema.optional(),
  scheduleMissedAt: z.string().datetime({ offset: true }).optional(),
  text: z.string().optional(),
  displayText: z.string().optional(),
  messageSource: UserMessageSource.optional(),
  attachmentIds: z.array(z.string().min(1)).max(MAX_TURN_ATTACHMENT_IDS).optional(),
  message: z.string().optional(),
  code: z.string().optional(),
  details: z.unknown().optional(),
  modelRequestFailure: ModelRequestFailureContextSchema.optional(),
  severity: RuntimeErrorSeverity.optional(),
  model: z.string().min(1).optional(),
  providerId: z.string().min(1).optional(),
  accountId: z.string().min(1).optional(),
  reasoningEffort: TurnReasoningEffortSchema.optional(),
  serviceTier: TurnServiceTierSchema.optional(),
  clientSurface: TurnClientSurfaceSchema.optional(),
  approvalPolicy: ApprovalPolicySchema.optional(),
  sandboxMode: SandboxModeSchema.optional(),
  approvalReviewer: ApprovalReviewerSchema.optional(),
  mode: z.enum(['agent', 'plan']).optional(),
  /** Durable thread ownership; `agentSurface` below is only the turn intent. */
  threadAgentSurface: ThreadAgentSurface.optional(),
  agentSurface: ThreadAgentSurface.optional(),
  designProfile: DesignTaskProfileSchema.optional(),
  designDocumentTarget: DesignDocumentTargetSchema.optional(),
  writeContext: WriteTurnContextSchema.optional()
})
export type TurnLifecycleEvent = z.infer<typeof TurnLifecycleEvent>

export const SteeringEvent = RuntimeEventBase.extend({
  kind: z.literal('turn_steering_updated'),
  entries: z.array(SteeringEntrySchema)
})
export type SteeringEvent = z.infer<typeof SteeringEvent>

export const ApprovalEvent = RuntimeEventBase.extend({
  kind: z.enum(['approval_requested', 'approval_resolved']),
  approvalId: z.string().min(1),
  toolName: z.string().min(1),
  status: z.enum(['pending', 'allowed', 'denied', 'expired']),
  approvalPolicy: ApprovalPolicySchema.optional(),
  approvalReviewer: ApprovalReviewerSchema.optional(),
  decisionSource: ApprovalReviewerSchema.optional(),
  sandboxMode: SandboxModeSchema.optional(),
  summary: z.string().optional(),
  reason: z.string().optional(),
  choice: ApprovalChoiceSchema.optional(),
  action: ApprovalActionEnvelopeSchema.optional()
})
export type ApprovalEvent = z.infer<typeof ApprovalEvent>

export const ApprovalReviewRouteSchema = z.object({
  providerId: z.string().min(1).max(128).optional(),
  accountId: z.string().min(1).max(128).optional(),
  model: z.string().min(1).max(512)
}).strict()

export const ApprovalReviewStartedEvent = RuntimeEventBase.extend({
  kind: z.literal('approval_review_started'),
  reviewId: z.string().min(1),
  approvalId: z.string().min(1),
  toolName: z.string().min(1),
  reviewer: z.literal('agent'),
  status: z.literal('in-progress'),
  summary: z.string().min(1).max(2_048),
  reviewModelSource: z.enum(['inherit', 'fixed']).optional(),
  reviewModelRoute: ApprovalReviewRouteSchema.optional(),
  action: ApprovalActionEnvelopeSchema.optional()
}).strict()
export type ApprovalReviewStartedEvent = z.infer<typeof ApprovalReviewStartedEvent>

export const ApprovalReviewCompletedEvent = RuntimeEventBase.extend({
  kind: z.literal('approval_review_completed'),
  reviewId: z.string().min(1),
  approvalId: z.string().min(1),
  toolName: z.string().min(1),
  reviewer: z.literal('agent'),
  status: ApprovalReviewTerminalStatusSchema,
  summary: z.string().min(1).max(2_048),
  decision: z.enum(['allow', 'deny']).optional(),
  riskLevel: z.enum(['low', 'medium', 'high', 'critical']).optional(),
  rationale: z.string().min(1).max(2_048),
  reviewModelSource: z.enum(['inherit', 'fixed']).optional(),
  reviewModelRoute: ApprovalReviewRouteSchema.optional()
}).strict()
export type ApprovalReviewCompletedEvent = z.infer<typeof ApprovalReviewCompletedEvent>

export const UserInputEvent = RuntimeEventBase.extend({
  kind: z.enum(['user_input_requested', 'user_input_resolved']),
  answeredBy: z.enum(['kun_watch', 'watch_user', 'mobile', 'remote']).optional(),
  inputId: z.string().min(1),
  status: z.enum(['pending', 'submitted', 'cancelled', 'timeout']),
  prompt: z.string().optional(),
  questions: z.array(UserInputQuestionSchema).optional(),
  answers: z.array(UserInputAnswerSchema).optional(),
  timeoutSeconds: z.number().int().positive().optional()
})
export type UserInputEvent = z.infer<typeof UserInputEvent>

export const ToolCallReadyEvent = RuntimeEventBase.extend({
  kind: z.literal('tool_call_ready'),
  toolName: z.string().min(1),
  callId: z.string().min(1),
  readyCount: z.number().int().positive()
})
export type ToolCallReadyEvent = z.infer<typeof ToolCallReadyEvent>

/** Structured progress for a hard named-tool gate; never assistant text. */
export const RequiredToolGateEvent = RuntimeEventBase.extend({
  kind: z.literal('required_tool_gate'),
  toolName: z.string().min(1).max(256),
  phase: z.enum(['preparing', 'retrying', 'succeeded', 'failed']),
  attempt: z.number().int().positive(),
  maxAttempts: z.number().int().positive(),
  failureSummary: z.string().min(1).max(2_048).optional()
})
export type RequiredToolGateEvent = z.infer<typeof RequiredToolGateEvent>

export const ModelRequestRetryEvent = RuntimeEventBase.extend({
  kind: z.literal('model_request_retry'),
  status: z.number().int().min(100).max(599).optional(),
  attempt: z.number().int().positive(),
  maxAttempts: z.number().int().positive(),
  delayMs: z.number().int().nonnegative(),
  reason: z.enum(['network', 'stream_transport', 'context_overflow']).optional(),
  /** Sanitized upstream failure retained so a retry row can expose details. */
  failureSummary: z.string().min(1).max(1_024).optional()
})
export type ModelRequestRetryEvent = z.infer<typeof ModelRequestRetryEvent>

/** Progress event when a routing layer abandons one target for the next. */
export const ModelRouteSwitchEvent = RuntimeEventBase.extend({
  kind: z.literal('model_route_switch'),
  fromProviderId: z.string().min(1).max(128),
  fromModelId: z.string().min(1).max(512),
  toProviderId: z.string().min(1).max(128),
  toModelId: z.string().min(1).max(512),
  /** Unified failure reason (credit/quota/rate/overloaded/...) when known. */
  reason: z.string().min(1).max(64).optional(),
  failureSummary: z.string().min(1).max(1_024).optional()
})
export type ModelRouteSwitchEvent = z.infer<typeof ModelRouteSwitchEvent>

export const ToolUploadStatusEvent = RuntimeEventBase.extend({
  kind: z.literal('tool_result_upload_wait'),
  status: z.literal('waiting'),
  transport: z.enum(['HTTP', 'WebSocket']).optional(),
  toolResultCount: z.number().int().nonnegative()
})
export type ToolUploadStatusEvent = z.infer<typeof ToolUploadStatusEvent>

export const ToolStormSuppressedEvent = RuntimeEventBase.extend({
  kind: z.literal('tool_storm_suppressed'),
  toolName: z.string().min(1),
  callId: z.string().min(1),
  message: z.string()
})
export type ToolStormSuppressedEvent = z.infer<typeof ToolStormSuppressedEvent>

export const SourceToolPageEvent = RuntimeEventBase.extend({
  kind: z.literal('source_tool_page'),
  toolName: z.enum(['read', 'grep', 'glob', 'find']),
  callId: z.string().min(1),
  hasMore: z.boolean(),
  continuation: z.enum(['offset', 'cursor', 'none']),
  budgetTokens: z.number().int().nonnegative().optional()
})
export type SourceToolPageEvent = z.infer<typeof SourceToolPageEvent>

export const ToolCatalogEvent = RuntimeEventBase.extend({
  kind: z.literal('tool_catalog_changed'),
  fingerprint: z.string().min(1),
  toolCount: z.number().int().nonnegative(),
  changeKind: z.enum(['additive', 'breaking']).optional(),
  toolNames: z.array(z.string().min(1)).optional(),
  message: z.string().optional()
})
export type ToolCatalogEvent = z.infer<typeof ToolCatalogEvent>

export const CompactionEvent = RuntimeEventBase.extend({
  kind: z.enum(['compaction_started', 'compaction_completed']),
  /** Optional on older events. A model attempt can still fall back to a heuristic. */
  summaryModelAttempted: z.boolean().optional(),
  initiatedByTool: z.boolean().optional(),
  summary: z.string().optional(),
  replacedTokens: z.number().int().nonnegative().optional(),
  // Whether the compaction was triggered automatically by the loop
  // (context threshold) or explicitly requested by the user via the
  // `/compact` command. Absent on legacy/auto events (treated as auto).
  auto: z.boolean().optional(),
  pinnedConstraints: z.array(z.string()).optional(),
  sourceDigest: z.string().min(1).optional(),
  digestMarker: z.string().min(1).optional(),
  sourceItemIds: z.array(z.string().min(1)).optional(),
  /** Post-compaction estimated input tokens for the next request. */
  contextEstimate: z.number().int().nonnegative().optional(),
  /** Token budget the verbatim tail was trimmed to, when configured. */
  tailTokenBudget: z.number().int().positive().optional(),
  /** Number of model_context deltas folded into the canonical baseline. */
  squashedContextItems: z.number().int().nonnegative().optional()
})
export type CompactionEvent = z.infer<typeof CompactionEvent>

export const ContextWindowEvent = RuntimeEventBase.extend({
  kind: z.literal('context_window'),
  /** Checkpoint item snapshot; replay reconstructs it once in seq order. */
  item: ContextWindowTurnItem
})
export type ContextWindowEvent = z.infer<typeof ContextWindowEvent>

export const GoalEvent = RuntimeEventBase.extend({
  kind: z.enum(['goal_updated', 'goal_cleared']),
  goal: ThreadGoalSchema.nullable().optional(),
  cleared: z.boolean().optional()
})
export type GoalEvent = z.infer<typeof GoalEvent>

export const TodoEvent = RuntimeEventBase.extend({
  kind: z.enum(['todos_updated', 'todos_cleared']),
  todos: ThreadTodoListSchema.nullable().optional(),
  cleared: z.boolean().optional()
})
export type TodoEvent = z.infer<typeof TodoEvent>

export const BashSessionEvent = RuntimeEventBase.extend({
  kind: z.enum(['bash_session_started', 'bash_session_updated', 'bash_session_completed']),
  sessionId: z.string().min(1),
  command: z.string(),
  cwd: z.string(),
  shell: z.string(),
  status: z.enum(['running', 'completed', 'stopped', 'failed']),
  startedAt: z.string(),
  finishedAt: z.string().optional(),
  exitCode: z.number().int().nullable().optional(),
  detached: z.boolean(),
  output: z.string().default(''),
  outputTruncated: z.boolean().optional(),
  outputFilePath: z.string().optional(),
  error: z.string().optional()
})
export type BashSessionEvent = z.infer<typeof BashSessionEvent>

export const HarnessContinuationFailedEvent = RuntimeEventBase.merge(HarnessContinuationPayloadSchema).extend({
  kind: z.literal('harness_continuation_failed')
})
export const HarnessSessionRecreatedEvent = RuntimeEventBase.merge(HarnessContinuationPayloadSchema).extend({
  kind: z.literal('harness_session_recreated')
})
export const HarnessSessionRecreationFailedEvent = RuntimeEventBase.merge(HarnessContinuationPayloadSchema).extend({
  kind: z.literal('harness_session_recreation_failed')
})

export const DelegatedRuntimeCapabilitiesSchema = z.object({
  nativeResume: z.boolean(),
  structuredStreaming: z.boolean(),
  kunTools: z.boolean(),
  externalApproval: z.boolean(),
  liveSteering: z.boolean(),
  nativeContextTelemetry: z.boolean(),
  fork: z.boolean()
})

export const DelegatedRuntimeEvent = RuntimeEventBase.extend({
  kind: z.literal('delegated_runtime'),
  providerKind: z.enum([
    'agent-sdk',
    'cursor-sdk',
    'antigravity-cli',
    'acp',
    'codex-app-server',
    'pi-rpc'
  ]),
  providerId: z.string().min(1),
  /** Explicit harness identity for the delegated turn. */
  harnessId: HarnessIdSchema.optional(),
  phase: z.enum(['portable', 'resumed', 'rebased']),
  reason: z.enum([
    'new',
    'route_changed',
    'capabilities_changed',
    'history_changed',
    'workspace_roots_changed',
    'native_state_unavailable'
  ]).optional(),
  capabilities: DelegatedRuntimeCapabilitiesSchema,
  /** Capability-v2 view; preferred over `capabilities` when present. */
  capabilitiesV2: HarnessCapabilitiesSchema.optional()
})
export type DelegatedRuntimeEvent = z.infer<typeof DelegatedRuntimeEvent>

/**
 * Native-loop analogue of `delegated_runtime`: emitted once per turn so
 * clients can render harness state uniformly instead of special-casing Kun.
 */
export const HarnessRuntimeEvent = RuntimeEventBase.extend({
  kind: z.literal('harness_runtime'),
  harnessId: HarnessIdSchema,
  capabilitiesV2: HarnessCapabilitiesSchema
})
export type HarnessRuntimeEvent = z.infer<typeof HarnessRuntimeEvent>

export const GraphRuntimeEvent = RuntimeEventBase.extend({
  kind: z.literal('graph_event'),
  graph: GraphEventEnvelopeV1Schema
})
export type GraphRuntimeEvent = z.infer<typeof GraphRuntimeEvent>

/**
 * Display-only marker recorded when a deterministic handoff brief was spliced
 * into a delegated turn's prompt. Carries the rebuild inputs
 * so `GET /v1/threads/:id/handoff-preview` can reproduce the exact text.
 */
export const HandoffInjectedEvent = RuntimeEventBase.extend({
  kind: z.literal('handoff_injected'),
  continuationFailure: HarnessContinuationFailureSchema.optional(),
  harnessId: HarnessIdSchema.optional(),
  reason: z.enum(['harness-switch', 'rebase', 'worker-dispatch', 'context-overflow']),
  mode: z.enum(['full', 'delta']),
  sinceTurnId: z.string().min(1).optional(),
  from: z.object({
    harnessName: z.string().min(1).max(64),
    model: z.string().max(256).optional()
  }).strict(),
  to: z.object({
    harnessName: z.string().min(1).max(64),
    model: z.string().max(256).optional()
  }).strict(),
  workspace: z.object({
    path: z.string().max(4_096),
    branch: z.string().max(256).optional()
  }).strict().optional(),
  stats: z.object({
    totalCap: z.number().int().nonnegative().optional(),
    recentTurns: z.number().int().nonnegative(),
    digestLines: z.number().int().nonnegative(),
    files: z.number().int().nonnegative(),
    commands: z.number().int().nonnegative(),
    bytes: z.number().int().nonnegative()
  }).strict(),
  briefDigest: z.string().regex(/^[a-f0-9]{64}$/)
}).strict()
export type HandoffInjectedEvent = z.infer<typeof HandoffInjectedEvent>

/**
 * Task-workspace progress/state transitions. Emitted on
 * `threadId = ownerThreadId`; ActivityStore refreshes the bound unit's
 * workspace fields from the payload.
 */
export const TaskWorkspaceEvent = RuntimeEventBase.extend({
  kind: z.literal('task_workspace'),
  taskWorkspace: TaskWorkspaceEventPayloadSchema
}).strict()
export type TaskWorkspaceEvent = z.infer<typeof TaskWorkspaceEvent>

export const GraphPlanningRuntimeEvent = RuntimeEventBase.extend({
  kind: z.literal('graph_planning'),
  planning: GraphPlanningLifecycleEventV1Schema
}).strict()
export type GraphPlanningRuntimeEvent = z.infer<typeof GraphPlanningRuntimeEvent>

export const UsageCheckpointSchema = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('increment'), id: z.string().min(1) }),
  z.object({ mode: z.literal('response-snapshot'), id: z.string().min(1), counters: UsageSnapshotSchema }),
  z.object({ mode: z.literal('session-cumulative'), id: z.string().min(1), counters: UsageSnapshotSchema })
])

export const UsageEvent = RuntimeEventBase.extend({
  /** Auxiliary summary usage shares the thread ledger but is not an agent send. */
  summaryFor: z.string().min(1).optional(),
  /** Auxiliary calls have no main-loop response_received stage. */
  summaryGaps: z.object({ incompleteUsage: z.boolean(), incompleteCache: z.boolean(), incompleteCost: z.boolean() }).optional(),
  kind: z.literal('usage'),
  model: z.string().optional(),
  providerId: z.string().min(1).optional(),
  accountId: z.string().min(1).optional(),
  attribution: z.enum(['agent-turn', 'approval-review', 'memory-distillation']).optional(),
  source: UsageEventSourceSchema.optional(),
  harnessId: HarnessIdSchema.optional(),
  /** Source checkpoint; `usage` stays cumulative in the Kun thread ledger. */
  usageCheckpoint: UsageCheckpointSchema.optional(),
  usage: UsageSnapshotSchema
})
export type UsageEvent = z.infer<typeof UsageEvent>

export const PipelineStageEvent = RuntimeEventBase.extend({
  kind: z.literal('pipeline_stage'),
  stage: PipelineStage,
  label: z.string().min(1).optional(),
  details: z.record(z.string(), z.unknown()).optional()
})
export type PipelineStageEvent = z.infer<typeof PipelineStageEvent>

export const ErrorEvent = RuntimeEventBase.extend({
  kind: z.literal('error'),
  message: z.string(),
  code: z.string().optional(),
  details: z.unknown().optional(),
  modelRequestFailure: ModelRequestFailureContextSchema.optional(),
  severity: RuntimeErrorSeverity.optional()
})
export type ErrorEvent = z.infer<typeof ErrorEvent>

export const HeartbeatEvent = RuntimeEventBase.extend({
  kind: z.literal('heartbeat')
})
export type HeartbeatEvent = z.infer<typeof HeartbeatEvent>

/**
 * Private durable cursor consumption for a live-only event. The payload that
 * used this sequence is deliberately not stored, but replay still has to
 * consume the sequence after a runtime restart.
 */
export const CursorCheckpointEvent = RuntimeEventBase.extend({
  kind: z.literal('cursor_checkpoint'),
  transientKind: RuntimeEventKind
}).strict()
export type CursorCheckpointEvent = z.infer<typeof CursorCheckpointEvent>

export const CanvasReceiptEvent = RuntimeEventBase.extend({
  kind: z.literal('canvas_receipt'),
  itemId: z.string().min(1),
  receiptKey: z.string().min(1),
  status: z.enum(['applied', 'failed']),
  errorCount: z.number().int().min(0).optional(),
  affectedCount: z.number().int().min(0).optional()
})
export type CanvasReceiptEvent = z.infer<typeof CanvasReceiptEvent>

export const RuntimeEvent = z.discriminatedUnion('kind', [
HarnessContinuationFailedEvent,
HarnessSessionRecreatedEvent,
HarnessSessionRecreationFailedEvent,
  AgentDispatchIntentEvent,
  TaskSuggestionEvent,
  ItemEvent,
  ThreadLifecycleEvent,
  TurnLifecycleEvent,
  SteeringEvent,
  ApprovalEvent,
  ApprovalReviewStartedEvent,
  ApprovalReviewCompletedEvent,
  UserInputEvent,
  ToolCallReadyEvent,
  RequiredToolGateEvent,
  ModelRequestRetryEvent,
  ModelRouteSwitchEvent,
  ToolUploadStatusEvent,
  ToolStormSuppressedEvent,
  SourceToolPageEvent,
  ToolCatalogEvent,
  CompactionEvent,
  ContextWindowEvent,
  GoalEvent,
  TodoEvent,
  BashSessionEvent,
  PipelineStageEvent,
  DelegatedRuntimeEvent,
  HarnessRuntimeEvent,
  HarnessSessionStateEvent,
  HandoffInjectedEvent,
  GraphPlanningRuntimeEvent,
  GraphRuntimeEvent,
  TaskWorkspaceEvent,
  ContextSnapshotEvent,
  UsageEvent,
  ErrorEvent,
  CanvasReceiptEvent,
  CursorCheckpointEvent,
  HeartbeatEvent
])
export type RuntimeEvent = z.infer<typeof RuntimeEvent>

/**
 * Runtime streams can contain model-only item records for durable internal
 * state. Public transports must never expose those records even if a legacy
 * migration or a future producer accidentally persists an item event for one.
 */
export function isPublicRuntimeEvent(event: RuntimeEvent): boolean {
  if (event.kind === 'cursor_checkpoint') return false
  return !('item' in event) || isPublicTurnItem(event.item)
}

export const RuntimeEventList = z.array(RuntimeEvent)
export type RuntimeEventList = z.infer<typeof RuntimeEventList>
