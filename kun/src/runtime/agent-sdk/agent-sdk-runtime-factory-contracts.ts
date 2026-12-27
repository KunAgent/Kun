/**
 * Binds the decoupled {@link AgentSdkRuntime} to kun's real runtime services.
 * This is the only place that touches the SDK package and kun's concrete stores,
 * keeping the orchestration (and its tests) free of both.
 */
import { AgentSdkRuntime } from './agent-sdk-runtime.js'
import type { SdkStreamResourceLimits } from './sdk-event-mapper.js'
import type { RuntimeEventRecorder } from '../../services/runtime-event-recorder.js'
import type { LlmDebugSink } from '../../services/llm-debug-recorder.js'
import type { TurnService } from '../../services/turn-service.js'
import type { SessionStore } from '../../ports/session-store.js'
import type { ThreadStore } from '../../ports/thread-store.js'
import type { CapabilityRegistry } from '../../adapters/tool/capability-registry.js'
import type { ToolHost, ToolHostContext } from '../../ports/tool-host.js'
import {
  type ApprovalPolicy,
  type ApprovalReviewer,
  type SandboxMode
} from '../../contracts/policy.js'
import type { ServeProviderConfig } from '../../config/kun-config.js'
import type { AttachmentStore } from '../../attachments/attachment-store.js'
import type { SkillRuntime } from '../../skills/skill-runtime.js'
import type { InstructionRuntime } from '../../instructions/instruction-runtime.js'
import type { MemoryStore } from '../../memory/memory-store.js'
import type { MemoryRetrievalFeedbackTarget } from '../../memory/memory-retrieval-feedback.js'
import type { UserInputGate } from '../../ports/user-input-gate.js'
import type { ApprovalGate } from '../../ports/approval-gate.js'
import type { ApprovalReviewPort } from '../../ports/approval-review.js'
import type { TurnLimitsConfig } from '../../loop/turn-limits.js'
import { type DelegatedSessionCoordinator } from '../delegated-session-binding.js'

export interface AgentSdkRuntimeFactoryDeps {
  readiness?: Pick<import('../../harness/harness-readiness.js').HarnessReadinessService, 'validateTurn'>
  registry: CapabilityRegistry
  /**
   * The canonical host boundary for bridged Kun tool execution. Serve always
   * supplies this; an omitted host is denied closed rather than bypassing the
   * policy, sandbox, approval, hook, and operation-journal layers.
   */
  toolHost?: ToolHost
  turns: TurnService
  sessionStore: SessionStore
  threadStore: ThreadStore
  events: RuntimeEventRecorder
  receipts?: import('../../services/canvas-receipt-registry.js').CanvasReceiptRegistry
  /** Existing Agent Perspective model-request trace sink. */
  debugSink?: LlmDebugSink
  ids: { next(prefix: string): string }
  prefix: { systemPrompt: string }
  /** serve.providers map; `kind:'agent-sdk'` entries carry the OAuth token in apiKey. */
  providerConfigs: Record<string, ServeProviderConfig>
  /** Provider ids whose kind is 'agent-sdk' (this runtime owns them). */
  agentSdkProviderIds: ReadonlySet<string>
  defaultApprovalPolicy: ApprovalPolicy
  defaultSandboxMode?: SandboxMode
  defaultApprovalReviewer?: ApprovalReviewer
  /** Isolated, no-tools automatic reviewer shared with native Kun turns. */
  approvalReview?: ApprovalReviewPort
  /** Runtime default model — used as the Claude model when a thread carries a non-Anthropic id. */
  defaultModel?: string
  /** True when the runtime's own default provider is agent-sdk (Claude sub as main model). */
  defaultIsAgentSdk?: boolean
  /** Token for the default provider (used when a turn doesn't target a specific provider). */
  defaultToken?: string
  /** Protected source for the default route; resolved for every turn. */
  defaultCredentialSourceId?: string
  /**
   * Request-time credential authority. A configured source must resolve here;
   * cached providerConfig.apiKey material is never a fallback because another
   * Runtime may have installed a durable replacement fence.
   */
  resolveCredentialSource?: (sourceId: string, expectedAccountId?: string) => Promise<{ apiKey: string } | null>
  /** Resolves a turn's image attachments so they can be forwarded to the model. */
  attachmentStore?: AttachmentStore
  /** Skill engine — injects the available-skills catalog + activated skills per turn. */
  skillRuntime?: SkillRuntime
  /** Native Kun AGENTS.md instruction engine — injects global/workspace instructions per turn. */
  instructionRuntime?: InstructionRuntime
  /** Long-term memory store — injects relevant memories per turn. */
  memoryStore?: MemoryStore
  memoryFeedback?: MemoryRetrievalFeedbackTarget
  /** Interactive-input gate rendered by whichever supported client initiated the turn. */
  userInputGate?: UserInputGate
  /** Approval gate shared with native tool execution. Missing means deny closed. */
  approvalGate?: ApprovalGate
  /** Clock for stamping item timestamps (falls back to Date when absent). */
  nowIso?: () => string
  /** Cap for the replayed history transcript (bytes); defaults to the assembler's. */
  historyTranscriptMaxBytes?: number
  /** Native runtime safety limits, also applied to delegated Agent SDK turns. */
  turnLimits?: TurnLimitsConfig
  /**
   * Static capability envelope applied to every tool discovery and execution
   * context owned by this runtime (used by delegated child turns).
   */
  toolContextBoundary?: Pick<
    ToolHostContext,
    | 'allowedModelProviderIds'
    | 'allowedModelIds'
    | 'allowedProviderIds'
    | 'allowedToolNames'
    | 'allowedSkillIds'
    | 'allowedReadPaths'
    | 'allowHostReads'
    | 'allowedWritePaths'
    | 'allowedArtifactIds'
    | 'blockedProviderIds'
    | 'blockedToolNames'
    | 'blockedSkillIds'
  >
  /** Child runtimes disable SDK-native tools so all execution crosses Kun's child host. */
  allowSdkBuiltins?: boolean
  /** Optional SDK stream-budget overrides; omitted in normal production wiring. */
  sdkStreamLimits?: Partial<SdkStreamResourceLimits>
  pathToClaudeCodeExecutable?: string
  /** Shared durable provider-session coordinator. */
  sessionCoordinator?: DelegatedSessionCoordinator
  /** Host task-workspace index for handoff work-state merging. */
  taskWorkspaces?: import('../workspace-roots.js').WorkspaceIsolationLookup & {
    list(filter?: { ownerThreadId?: string }): Array<{
      ownerThreadId: string
      path: string
      branch?: string
      changedFiles: readonly string[]
    }>
  }
  /**
   * `ade.deterministicHandoff` — when false the runtime sends the raw portable
   * transcript instead of the deterministic brief.
   */
  deterministicHandoff?: boolean
  contextProfile?: (model: string, providerId?: string) => {
    contextWindowTokens: number
    softThresholdTokens: number
    hardThresholdTokens: number
  }
  /**
   * `kun-gateway` mode wiring: the token service issuing
   * turn-scoped `kgw_` grants, the loopback serve base URL, the roles config
   * for the small/fast model, the harness catalog for the gateway env block,
   * and the real default provider id for routes that omit `turn.providerId`.
   */
  harnessTokens?: Pick<
    import('../../harness/harness-token-service.js').HarnessTokenService,
    'issue'
  >
  harnessGatewayBaseUrl?: () => string | undefined
  resolveGatewayAliases?: (binding: import('../../contracts/harness-gateway-binding.js').HarnessGatewayBinding) => Promise<import('../../contracts/harness-gateway-binding.js').HarnessGatewayAliasGrant[]>
  roles?: () => import('../../config/kun-config.js').RolesConfig | undefined
  harnessCatalog?: Pick<
    import('../../harness/harness-catalog.js').HarnessCatalog,
    'get'
  >
  /**
   * Dynamic Graph planning harness summary: injected into
   * `contextInstructions` while the turn is still in the planning phase.
   */
  graphHarnessSummary?: () => Promise<string | undefined>
  resolveDefaultProviderId?: () => Promise<string | undefined>
  /**
   * Models a configured provider advertises (`models` + `selectedModel`); used
   * to fail gateway turns early when the picked model cannot be served.
   */
  listProviderModels?: (providerId: string) => Promise<string[] | undefined>
}

/** Lazily load the real SDK without a static import (so kun typechecks without it). */
