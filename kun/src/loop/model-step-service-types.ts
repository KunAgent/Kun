import type { ImmutablePrefix } from '../cache/immutable-prefix.js'
import type { PipelineStage } from '../contracts/events.js'
import type { ModelCapabilityMetadata } from '../contracts/capabilities.js'
import type { IdGenerator } from '../ports/id-generator.js'
import type { ModelClient } from '../ports/model-client.js'
import type { SessionStore } from '../ports/session-store.js'
import type { ThreadStore } from '../ports/thread-store.js'
import type { GuiPlanContext } from '../ports/tool-host.js'
import type { RuntimeEventRecorder } from '../services/runtime-event-recorder.js'
import type { TurnService } from '../services/turn-service.js'
import type { ThreadItemProjectionService } from '../services/thread-item-projection.js'
import type { GoalTurnCoordinator } from './goal-turn-coordinator.js'
import type { CompactionDispatch } from './context-window-strategy.js'
import type { LoopTelemetry } from './loop-telemetry.js'
import type { ModelRoutingService } from './model-routing-service.js'
import type { ModelRoundEngine } from './model-round-engine.js'
import type { RoundOutcomeCoordinator } from './round-outcome-coordinator.js'
import type { TurnAttachmentService } from './turn-attachment-service.js'
import type { TurnBudgetGate } from './turn-budget-gate.js'
import type { TurnContextResolver } from './turn-context-resolver.js'
import type { TurnExecutionFailure } from './turn-execution-types.js'
import type { TokenEconomyConfig } from './token-economy.js'
import type { TurnLimitsConfig } from './turn-limits.js'
import type { MemoryRetrievalFeedbackTarget } from '../memory/memory-retrieval-feedback.js'

export type ModelStepServiceDeps = {
  threadStore: ThreadStore
  sessionStore: SessionStore
  turns: Pick<TurnService, 'getTurn' | 'applyItem' | 'updateItem' | 'updateTurnMetadata' | 'ensureGoalContext'>
  events: Pick<RuntimeEventRecorder, 'record'>
  model: ModelClient
  compactor: import('./context-compactor.js').ContextCompactor
  prefix: ImmutablePrefix
  ids: Pick<IdGenerator, 'next'>
  nowIso: () => string
  memoryFeedback?: MemoryRetrievalFeedbackTarget
  modelCapabilities?: (model: string, providerId?: string) => ModelCapabilityMetadata
  activePlanContext?: GuiPlanContext
  tokenEconomy?: TokenEconomyConfig
  toolArgumentRepair?: { maxStringBytes?: number }
  turnLimits?: TurnLimitsConfig
  finalAnswerOnlyStep?: number
  fastContextTasks?: readonly import('../delegation/fast-context-evidence.js').FastContextTask[]
  readOnlyChild?: boolean
  modelRouting: ModelRoutingService
  budgetGate: TurnBudgetGate
  goalTurns: Pick<GoalTurnCoordinator, 'suppressResume'>
  threadItems: Pick<ThreadItemProjectionService, 'syncFromSession'>
  turnContextResolver: TurnContextResolver
  telemetry: Pick<LoopTelemetry, 'recordToolCatalogFingerprint'>
  historyCompaction: CompactionDispatch
  turnAttachments: TurnAttachmentService
  modelRoundEngine: ModelRoundEngine
  roundOutcome: RoundOutcomeCoordinator
  recordPipelineStage: (
    threadId: string,
    turnId: string,
    stage: PipelineStage,
    details?: Record<string, unknown>
  ) => Promise<void>
  recordToolCatalogDrift: (input: {
    threadId: string
    turnId: string
    fingerprint: string
    toolCount: number
    toolNames: string[]
    changeKind: 'additive' | 'breaking'
    message: string
  }) => Promise<void>
  recordTokenEconomySavings: (input: {
    threadId: string
    turnId: string
    model: string
    rawInputTokens: number
    sentInputTokens: number
  }) => Promise<void>
  rememberFailure: (turnId: string, failure: TurnExecutionFailure) => void
  /** Dynamic Graph planning harness summary; per-turn, never prefix. */
  graphHarnessSummary?: () => Promise<string | undefined>
  /**
   * ADE manager turn context: bounded per-turn block for
   * `workspaceMode === 'ade'` Kun-harness manager turns, never prefix.
   */
  adeManagerContext?: import('../ade/manager-context.js').ManagerContextResolver
  /** Suggestion cards owned by the thread: bounded per-turn block, never prefix. */
  taskSuggestionContext?: (input: { threadId: string }) => Promise<string | undefined>
  /** Role ownership hints for top-level native conversations. */
  delegationContext?: (input: import('../delegation/delegation-context.js').DelegationContextRequest) => Promise<string | undefined>
  awaitWorkspaceCheckpoint?: (
    checkpointRequestId: string,
    signal: AbortSignal
  ) => Promise<string | null>
}
