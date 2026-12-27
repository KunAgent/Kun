import type { AgentDispatchService } from '../../delegation/agent-dispatch-service.js'
import type { ThreadActivityRegistry } from '../../services/thread-activity-registry.js'
import type { ThreadService } from '../../services/thread-service.js'
import type { TurnService } from '../../services/turn-service.js'
import type { ThreadStore } from '../../ports/thread-store.js'
import type { TurnRunOutcome } from '../../loop/turn-execution-types.js'
import type { UsageService } from '../../services/usage-service.js'
import type { ReviewService } from '../../services/review-service.js'
import type { EventBus } from '../../ports/event-bus.js'
import type { SessionStore } from '../../ports/session-store.js'
import type { ApprovalGate } from '../../ports/approval-gate.js'
import type { UserInputGate } from '../../ports/user-input-gate.js'
import type { WorkspaceInspector } from '../../ports/workspace-inspector.js'
import type { ToolHost, ToolProviderPolicy } from '../../ports/tool-host.js'
import type { RuntimeEventRecorder } from '../../services/runtime-event-recorder.js'
import type { CanvasReceiptRegistry } from '../../services/canvas-receipt-registry.js'
import type { LlmDebugRecorder } from '../../services/llm-debug-recorder.js'
import type { RuntimeInfoResponse } from '../../contracts/runtime-info.js'
import type {
  McpCapabilityConfig,
  McpServerConfig
} from '../../contracts/capabilities.js'
import type { ModelCapabilityMetadata } from '../../contracts/capabilities-core.js'
export type McpServerMutation = McpServerConfig | null | ((current: McpServerConfig | undefined) => McpServerConfig | null | 'exists' | 'missing' | 'unchanged')

import type {
  RuntimeConfigApplyRequest,
  RuntimeConfigApplyResponse
} from '../../contracts/runtime-config.js'
import type {
  McpOAuthAuthorizeResult,
  McpOAuthClearResult,
  McpOAuthDiagnostic,
  McpServerDiagnostic
} from '../../adapters/tool/mcp-tool-provider.js'
import type { McpSearchRuntimeDiagnostic } from '../../adapters/tool/mcp-tool-search.js'
import type { WebProviderDiagnostic } from '../../adapters/tool/web-tool-provider.js'
import type { ImageGenDiagnostic } from '../../adapters/tool/image-gen-tool-provider.js'
import type {
  MusicGenDiagnostic,
  SpeechGenDiagnostic,
  VideoGenDiagnostic
} from '../../adapters/tool/media-gen-tool-provider.js'
import type { SkillRuntimeDiagnostics } from '../../skills/skill-runtime.js'
import type { InstructionRuntimeDiagnostics } from '../../instructions/instruction-runtime.js'
import type { AttachmentDiagnostics } from '../../contracts/attachments.js'
import type { AttachmentStore } from '../../attachments/attachment-store.js'
import type { MemoryDiagnostics } from '../../contracts/memory.js'
import type { MemoryStore } from '../../memory/memory-store.js'
import type { MemoryFeedbackRuntime } from '../../memory/memory-feedback-runtime.js'
import type { MemoryDistillationCoordinator } from '../../memory/memory-distillation-coordinator.js'
import type { ReviewTarget } from '../../contracts/review.js'
import type { DelegationRuntime } from '../../delegation/delegation-runtime.js'
import type { BackgroundShellRuntime } from '../../services/background-shell-runtime.js'
import type { ModelClient } from '../../ports/model-client.js'
import type { ModelRoutePoolConfig } from '../../contracts/model-route-pool.js'
import type { GatewayCredentialService } from '../../services/gateway-credential-service.js'
import type { GatewayUsageService } from '../../services/gateway-usage-service.js'
import type { RoutePoolHealthStore } from '../../adapters/model/route-pool-model-client.js'
import type { RoutePoolTestService } from '../../services/route-pool-test-service.js'
import type { GraphRuntimeConfig, RolesConfig } from '../../config/kun-config.js'
import type { ServeProviderConfig } from '../../config/kun-config-application.js'
import type { HarnessCatalog } from '../../harness/harness-catalog.js'
import type { HarnessDetector } from '../../harness/harness-detector.js'
import type { AcpModelProbe } from '../../harness/acp-model-probe.js'
import type { AgentSdkModelProbe } from '../../harness/agent-sdk-model-probe.js'
import type { CodexModelProbe } from '../../harness/codex-model-probe.js'
import type { HarnessDefinition, HarnessStatus } from '../../contracts/harness.js'
import type {
  FileGraphWriteCoordinator,
  FileGraphThreadReferenceStore,
  FileGraphPlanningDraftStore,
  GraphControlService,
  GraphLearningService,
  GraphMailbox,
  GraphRecoveryService,
  GraphRunStore,
  GraphScheduler,
  GraphSupervisor,
  ProjectAgentRegistry
} from '../../graph/index.js'
import type { ImmutablePrefix } from '../../cache/immutable-prefix.js'
import type { PublisherTrustStore } from '../../supplychain/publisher-trust-store.js'
import type { ThreadEventStreamRegistry } from '../thread-event-stream-registry.js'
import type {
  ArchiveValidationOptions,
  ExtensionIndexClient,
  ExtensionManager,
  ExtensionPackageManager,
  ExtensionPaths,
  ExtensionRegistry,
  ExtensionStateStore,
  BundledExtensionSeedResult
} from '../../extensions/index.js'
import type { ExtensionHostBroker } from '../../services/extension-host-broker.js'
import type { ExtensionAgentService } from '../../services/extension-agent-service.js'
import type { ExtensionToolRegistry } from '../../adapters/tool/extension-tool-provider.js'
import type { ExtensionModelProviderRegistry } from '../../adapters/model/extension-model-provider.js'
import type { ExtensionProviderAccountStore } from '../../services/extension-provider-account-store.js'
import type { ExtensionAccountBroker } from '../../services/extension-account-broker.js'
import type { ExtensionCredentialStore } from '../../services/extension-credential-store.js'
import type { ExtensionViewSessionService } from '../../services/extension-view-session-service.js'
import type { ExtensionSecretRevealConsentService } from '../../services/extension-secret-reveal-consent.js'
import type { ExtensionConfigurationService } from '../../services/extension-configuration-service.js'
import type { ExtensionArtifactService } from '../../services/extension-artifact-service.js'
import type { ExtensionMediaHandleService } from '../../services/extension-media-handle-service.js'
import type { ExtensionJobService } from '../../services/extension-job-service.js'
import type { RuntimeMigrationService } from '../../services/runtime-migration-service.js'
import type { RuntimeMigrationImportService } from '../../services/runtime-migration-import-service.js'
import type { ArtifactStore } from '../../artifacts/artifact-store.js'
import type { ModelConnectionRegistry } from '../../services/model-connection-registry.js'
import type { ModelConnectionOAuthService } from '../../services/model-connection-oauth.js'
import type {
  OfficialProviderAuthService,
  OfficialProviderCliService
} from '../../services/official-provider-cli.js'
import type { ProviderQuotaService } from '../../services/provider-quota-service.js'
import type { ToolCancellationService } from '../../services/tool-cancellation-service.js'
import type { KnowledgeBaseService } from '../../knowledge/knowledge-base-service.js'
import type { ProjectBoardService } from '../../services/project-board-service.js'
import type { TopicBriefService } from '../../services/topic-brief-service.js'
import type { RoomRuntime } from '../../rooms/room-runtime.js'

export type RuntimeToolDiagnostics = {
  providers: ToolProviderPolicy[]
  mcpServers: McpServerDiagnostic[]
  mcpOAuth?: McpOAuthDiagnostic[]
  mcpSearch?: McpSearchRuntimeDiagnostic
  webProviders: WebProviderDiagnostic[]
  skills: SkillRuntimeDiagnostics
  instructions?: InstructionRuntimeDiagnostics
  attachments: AttachmentDiagnostics
  memory: MemoryDiagnostics
  imageGen?: ImageGenDiagnostic[]
  speechGen?: SpeechGenDiagnostic[]
  musicGen?: MusicGenDiagnostic[]
  videoGen?: VideoGenDiagnostic[]
  extensions?: {
    tools: ReturnType<ExtensionToolRegistry['list']>
    providers: string[]
    providerDiagnostics: ReturnType<ExtensionModelProviderRegistry['diagnostics']>
    hosts: Awaited<ReturnType<ExtensionManager['listDiagnostics']>>
    jobs?: {
      activeCount: number
      subscriptionCount: number
      recent: Array<{
        jobId: string
        ownerExtensionId: string
        kind: string
        state: string
        executionAttempt: number
        action: string
        code?: string
      }>
    }
  }
}

export type ExtensionPlatformRuntime = {
  paths: ExtensionPaths
  registry: ExtensionRegistry
  packageManager: ExtensionPackageManager
  manager: ExtensionManager
  indexClient: ExtensionIndexClient
  validation: ArchiveValidationOptions
  broker: ExtensionHostBroker
  agent: ExtensionAgentService
  tools: ExtensionToolRegistry
  modelProviders: ExtensionModelProviderRegistry
  providerAccounts: ExtensionProviderAccountStore
  accounts: ExtensionAccountBroker
  credentials: ExtensionCredentialStore
  state: ExtensionStateStore
  configuration: ExtensionConfigurationService
  mediaHandles: ExtensionMediaHandleService
  artifacts: ExtensionArtifactService
  viewSessions: ExtensionViewSessionService
  secretReveals: ExtensionSecretRevealConsentService
  jobs?: ExtensionJobService
  bundledSeedResults?: readonly BundledExtensionSeedResult[]
}

/**
 * Dependencies that the HTTP router needs. Bundled into a single
 * type so callers can compose the runtime from the in-memory or
 * file-backed adapters without leaking concrete types into routes.
 */
export type ServerRuntime = {
  agentHistory?: {
    directory: import('../../runtime/acp/acp-session-directory.js').AcpSessionDirectory
    peek: (threadId: string) => Promise<import('../../runtime/delegated-session-binding.js').DelegatedSessionBinding | null>
  }
  readAcpToolOutput?: (threadId: string, turnId: string, callId: string) =>
    Promise<import('../../contracts/acp-tool-output.js').AcpToolOutput | null>
  /** Native installed-app Gmail connection; credentials remain in the local encrypted store. */
  githubApp?: import('../../github-app/service.js').GitHubAppServicePort
  gmail?: import('../../gmail/ports.js').GmailServicePort
  /** Read-only Figma REST connector shared by tools and the connections surface. */
  figma?: {
    credentials: import('../../figma/figma-credential-store.js').FigmaCredentialStore
    service: import('../../figma/ports.js').FigmaReadServicePort
    state: { connected: boolean }
  }
  /** App connection catalog, aggregated status, and account-level operations. */
  appConnections?: import('../../services/app-connections-service.js').AppConnectionsService
  gmailDataPolicy?: import('../../gmail/model-data-policy.js').GmailModelDataPolicyPort
  gmailLocalModel?: Pick<import('../../gmail/local-ollama-service.js').ManagedLocalGmailOllama, 'status' | 'prepare'>
  agentDispatchService?: AgentDispatchService
  taskSuggestionService?: import('../../delegation/task-suggestion-service.js').TaskSuggestionService
  /** The one list of dispatchable roles shared by every dispatch lane. */
  agentRoster?: import('../../delegation/agent-roster.js').AgentRoster
  historyReferences?: import('../../history/history-reference-service.js').HistoryReferenceService
  threadService: ThreadService
  rooms?: RoomRuntime
  projectBoardService?: ProjectBoardService
  topicBriefService?: TopicBriefService
  dailyNotesDir?: string
  /** Generated conversation UI storage served to the desktop sandbox host. */
  genUi?: { store: import('../../gen-ui/gen-ui-store.js').GenUiStore }
  /** Live MCP Apps access; reads the current MCP provider build. */
  mcpApps?: () => import('../../adapters/tool/mcp-apps-access.js').McpAppsAccess | undefined
  turnService: TurnService
  toolCancellationService?: ToolCancellationService
  usageService: UsageService
  reviewService?: ReviewService
  eventBus: EventBus
  sessionStore: SessionStore
  events: RuntimeEventRecorder
  /** Compact process-wide invalidations used by sidebar observers. */
  threadActivity?: ThreadActivityRegistry
  /** Execution-unit activity rows shared by all clients. */
  activityStore?: import('../../services/activity-store.js').ActivityStore
  /** Persisted user facts (ack/dismiss/pin) for activity rows. */
  activityFacts?: import('../../services/activity-facts-store.js').ActivityFactsStore
  /** Stall/dormancy scanner plus the client foreground registry. */
  activityHibernation?: import('../../services/activity-hibernation.js').ActivityHibernation
  /** Host-owned task workspaces. */
  taskWorkspaces?: import('../../workspace-tasks/task-workspace-service.js').TaskWorkspaceService
  /** AI line-attribution ledger for workspace files. */
  attribution?: import('../../ade/attribution-ledger.js').AttributionLedger
  /** Forge change requests on workspace branches. */
  changeRequests?: import('../../ade/change-request-service.js').ChangeRequestService
  /** Active SSE streams, so a successful thread delete can close them. */
  eventStreamRegistry?: ThreadEventStreamRegistry
  /** Optional troubleshooting buffer of the most recent LLM rounds (in-memory). */
  llmDebug?: LlmDebugRecorder
  /** Two-phase design canvas tool receipts (renderer application confirmation). */
  canvasReceipts?: CanvasReceiptRegistry
  /**
   * Cheap non-sensitive live counters for stall/heartbeat diagnostics.
   * Must never touch the filesystem or await persistence.
   */
  liveCounters?: () => { inflight: number; activeCaptures: number }
  /** Local liveness control; uncertain Manager ownership parks new side effects. */
  setManagerHeartbeatAuthority?: (state: import('../../ports/thread-execution-lease.js').ThreadLeaseAuthorityState) => void
  approvalGate: ApprovalGate
  userInputGate: UserInputGate
  workspaceInspector: WorkspaceInspector
  toolHost?: ToolHost
  attachmentStore?: AttachmentStore
  memoryStore?: MemoryStore
  memoryFeedback?: MemoryFeedbackRuntime
  memoryDistillation?: MemoryDistillationCoordinator
  knowledgeBaseService?: KnowledgeBaseService
  migrationService?: RuntimeMigrationService
  migrationImportService?: RuntimeMigrationImportService
  /**
   * Active delegation runtime exposed for diagnostics + agent profile
   * listing. Optional so test scaffolds can omit it.
   */
  delegationRuntime?: DelegationRuntime
  graph?: {
    control: GraphControlService
    store: GraphRunStore
    drafts: FileGraphPlanningDraftStore
    config(): GraphRuntimeConfig
    scheduler: GraphScheduler
    supervisor: GraphSupervisor
    mailbox: GraphMailbox
    writes: FileGraphWriteCoordinator
    recovery: GraphRecoveryService
    registry: ProjectAgentRegistry
    learning: GraphLearningService
    references: FileGraphThreadReferenceStore
    artifacts: ArtifactStore
  }
  backgroundShellRuntime?: BackgroundShellRuntime
  supplyChainTrust?: PublisherTrustStore
  /** Single extension platform instance shared by HTTP, CLI-style services, tools, and model routing. */
  extensionPlatform?: ExtensionPlatformRuntime
  /**
   * Harness catalog + detection status cache for `/v1/harnesses`. Optional so
   * test scaffolds can omit it.
   */
  harnesses?: {
    catalog: HarnessCatalog
    integration?: import('../../harness/harness-runtime.js').HarnessRuntimeComposition['integration']
    resolveIntegration?: import('../../harness/harness-runtime.js').HarnessRuntimeComposition['resolveIntegration']
    updates?: import('../../harness/harness-updates.js').HarnessUpdates
    invalidateModels?: (id: string) => void
    readiness?: import('../../harness/harness-readiness.js').HarnessReadinessService
    detector: HarnessDetector
    /** ACP `session/new` model probing for `modelSource: 'probe'` harnesses. */
    acpModels?: AcpModelProbe
    /** Agent SDK `supportedModels()` probing for `modelSource: 'probe'` harnesses. */
    agentSdkModels?: AgentSdkModelProbe
    /** Codex app-server `model/list` probing. */
    codexModels?: CodexModelProbe
    piModels?: import('../../harness/pi-model-probe.js').PiModelProbe
    antigravityModels?: import('../../harness/antigravity-model-probe.js').AntigravityModelProbe
    /** Account catalog for Cursor provider mode. Absent in tests that keep saved model ids. */
    cursorModels?: import('../../harness/cursor-subscription-catalog.js').CursorSubscriptionCatalogSource
    installNetwork?: () => import('../../contracts/native-agent-network.js').NativeAgentNetworkPolicy | undefined
    /**
     * Spawn-free model list: this process's fresh probe, else the catalog the
     * Agent listed before a restart; `undefined` means neither is known.
     */
    probedModels?: (definition: HarnessDefinition) => string[] | undefined
    /** Spawn-free read of this process's fresh probe only. */
    liveProbedModels?: (definition: HarnessDefinition) => string[] | undefined
    /** Agent model catalogs kept across restarts (display-only, identity-checked). */
    modelCatalogs?: import('../../harness/harness-runtime.js').HarnessRuntimeComposition['modelCatalogs']
    /**
     * Loopback `kun serve` endpoint shared with harness env injection; the
     * serve layer fills `baseUrl` once the listener binds.
     */
    gatewayEndpoint?: { baseUrl?: string }
    /**
     * Resolves `launch.secretEnv` credential-store refs at spawn/probe time;
     * undefined when the runtime has no credential store.
     */
    resolveSecretEnv?: import('../../harness/harness-secret-env.js').HarnessSecretRefResolver
    /** Agents declared by enabled extensions. */
    extensionAgents?: import('../../harness/extension-agent-providers.js').ExtensionAgentProviderSource
  }
  /**
   * Process-local `kgw_` bearer tokens scoped to spawned harnesses.
   * Optional so test scaffolds can omit it.
   */
  harnessTokens?: import('../../harness/harness-token-service.js').HarnessTokenService
  /**
   * Shared Kun-tool bridge host backing the `/mcp/kun` route. Optional so test scaffolds can omit it.
   */
  kunToolBridge?: import('../../harness/kun-tool-bridge-host.js').KunToolBridgeHost
  /**
   * ADE control-plane stores + worker callback service. Optional so test scaffolds can omit it.
   */
  ade?: {
    stores: {
      teams: import('../../ade/team-store.js').FileTeamStore
      dispatches: import('../../ade/dispatch-store.js').FileDispatchStore
      questions: import('../../ade/question-store.js').FileQuestionStore
      notices: import('../../ade/worker-notice-store.js').FileWorkerNoticeStore
      /** Line-level review comments per task workspace. */
      reviews: import('../../ade/review-store.js').FileReviewStore
    }
    workerCallbacks: import('../../services/worker-callback-service.js').WorkerCallbackService
    /** Same-task race records + services; optional for test scaffolds. */
    races?: import('../../ade/race.js').RaceServiceDeps
    /**
     * Tier-0 terminal-agent units + scoped token issuance.
     * Optional so test scaffolds can omit it.
     */
    terminalAgents?: import('../../services/terminal-agent-registry.js').TerminalAgentRegistry
    /**
     * Managed-hook config writer for terminal launches.
     * Returns argv/env additions; null when the harness kind is unsupported.
     */
    hookWriter?: (
      unitId: string,
      hooks: { kind: string; events: string[] }
    ) => Promise<{ args: string[]; env: Record<string, string>; dir: string } | null>
    /** Manager control plane + exactly-once dispatch delivery. */
    manager?: import('../../ade/manager-runtime.js').ManagerRuntime
    deliverer?: import('../../ade/dispatch-deliverer.js').DispatchDeliverer
    /** Manager wake-up batching + composer holds. */
    noticeCoordinator?: import('../../ade/worker-notice-coordinator.js').WorkerNoticeCoordinator
  }
  /**
   * Admission evaluation for a harness in a usage surface (one-to-one,
   * worker, graph, ...). Added in the admission step; routes only call it
   * when present.
   */
  harnessAdmission?(input: {
    definition: HarnessDefinition
    status: HarnessStatus
    usage: string
  }): Promise<unknown>
  /** Read-only view of the configured provider map (serve.providers). */
  providerConfigs?(): Record<string, ServeProviderConfig>
  /**
   * Default ModelClient + model id for one-shot completions outside the
   * agent loop (e.g. AI-generated subagent profiles). Optional so test
   * scaffolds can omit it.
   */
  modelClient?: ModelClient
  /**
   * Unrouted provider client (MultiProviderModelClient) used by probes and
   * diagnostics that must hit the exact requested provider — a failover pool
   * would silently pass a probe through a healthy alternative and pollute
   * shared route health with probe results.
   */
  directModelClient?: ModelClient
  modelConnections?: ModelConnectionRegistry
  harnessAccounts?: ModelConnectionRegistry
  modelConnectionOAuth?: ModelConnectionOAuthService
  officialProviderAuth?: OfficialProviderAuthService
  officialProviderCli?: OfficialProviderCliService
  quotaCoordinator?: import('../../services/quota-coordinator.js').QuotaCoordinator
  providerQuotaService?: Pick<ProviderQuotaService, 'list'> & Partial<Pick<ProviderQuotaService, 'subscription'>>
  modelGateway?: {
    requiresAdminToken?(): boolean
    enabled(): boolean
    exposeProviderModels(): boolean
    pools(): ModelRoutePoolConfig[]
    configuredPools(): ModelRoutePoolConfig[]
    previewOrder?(pool: ModelRoutePoolConfig, targets: import('../../contracts/model-route-pool.js').ModelRouteTargetConfig[]): import('../../contracts/model-route-pool.js').ModelRouteTargetConfig[]
    health: RoutePoolHealthStore
    tests: RoutePoolTestService
    budget?: import('../../services/gateway-token-budget.js').GatewayTokenBudget
    credentials: GatewayCredentialService
    usage?: GatewayUsageService
    /**
     * Capability lookup for a gateway-addressed model (pool model id or a
     * providerId/modelId pair). Lets gateway entry points reject inputs the
     * resolved model cannot consume (e.g. images for text-only models).
     * Optional for test scaffolds.
     */
    modelCapabilities?(model: string, providerId?: string): ModelCapabilityMetadata
    /** User-selected extension provider exports (provider + account). */
    extensionExports?(): { providerId: string; accountId: string }[]
    /** Experimental opt-in subscription connections exported through the gateway. */
    experimentalSubscriptionExports?(): string[]
    /** Request/reply transforms for external gateway traffic. Optional for test scaffolds. */
    middleware?: import('./gateway-middleware.js').GatewayMiddlewareHost
    /** Whether the user wants the discovery file published (default true). */
    advertiseDiscovery?(): boolean
    /** Live discovery-file state, set by the production server once it listens. */
    discovery?: { readonly instanceId: string; status(): import('../gateway-discovery-file.js').GatewayDiscoveryStatus }
  }
  defaultModel?: string
  /**
   * Internal-LLM role model routing. Used by on-demand routes (e.g. session
   * summary) to resolve the summary/title/codeReview model precedence
   * (role override -> smallModel -> defaultModel). Optional for test scaffolds.
   */
  roles?: RolesConfig
  /**
   * Immutable prefix (systemPrompt + few-shots + fingerprint). Exposed so
   * one-shot internal routes can reuse the runtime's systemPrompt. Optional.
   */
  immutablePrefix?: ImmutablePrefix
  runTurn(threadId: string, turnId: string): Promise<TurnRunOutcome> | void
  /**
   * Relaunch goal continuation turns for threads whose in-flight turn was
   * just reconciled to `failed` after a runtime restart. Returns the number
   * of goals resumed. Optional so embedders without the agent loop can omit it.
   */
  resumeInterruptedGoals?(
    sources: readonly import('../../loop/restart-recovery-source.js').RestartRecoverySource[]
  ): Promise<number>
  /**
   * Relaunch continuation turns for ordinary threads (no active goal) whose
   * in-flight turn was just reconciled to `failed` after a runtime restart.
   * Optional so embedders without the agent loop can omit it.
   */
  resumeInterruptedTurns?(
    sources: readonly import('../../loop/restart-recovery-source.js').RestartRecoverySource[],
    childRecoveryCandidates?: readonly import('../../loop/interrupted-turn-coordinator.js').InterruptedSubagentRecoveryCandidate[]
  ): Promise<number>
  /**
   * Durable per-thread turn queue drain, used by turn settlement and by the
   * restart sweep. Optional so embedders without the agent loop can omit it.
   */
  queuedTurnDispatcher?: import('../queued-turn-dispatcher.js').QueuedTurnDispatcher
  /**
   * Canonical thread store, exposed for maintenance sweeps (e.g. the
   * memory-pressure monitor compacting idle thread histories).
   */
  threadStore?: ThreadStore
  runReview?(input: {
    threadId: string
    turnId: string
    reviewItemId: string
    target: ReviewTarget
    model?: string
    providerId?: string
    accountId?: string
    reasoningEffort?: import('../../contracts/turn-reasoning.js').TurnReasoningEffort
  }): Promise<'completed' | 'failed' | 'aborted'> | void
  /** Canonical private runtime/config authorities excluded from remote project browsing. */
  remoteProtectedPaths?: string[]
  runtimeToken: string
  insecure: boolean
  allocateSeq: (threadId: string) => number | Promise<number>
  nowIso: () => string
  info(): RuntimeInfoResponse
  /** Present only when all canonical persistence is fenced by the manager. */
  managerProtocolVersion?: number
  activeTurnCount?(): number
  requestShutdown?(instanceId: string): Promise<boolean>
  /** Starts non-critical historical scans only after the HTTP server is live. */
  startBackgroundMaintenance?(): void
  /** Restores usage counters before the server accepts turns or usage reads. */
  prepareForRequests?(): Promise<void>
  /** Runs the bounded thread-store guardian immediately. */
  inspectThreadStore?(): Promise<import('../../services/thread-store-guardian.js').ThreadStoreGuardianResult>
  /** Read-only session storage health scans (guardian). */
  sessionGuardian?: import('../../services/session-guardian.js').SessionGuardian
  /** Shared thread snapshot store for prune/restore flows. */
  threadSnapshots?: import('../../services/thread-snapshot-store.js').ThreadSnapshotStore
  /** Forward active-turn controls to the flavor that currently owns the lease. */
  forwardThreadControl?(request: Request, threadId: string): Promise<Response | null>
  forwardControlById?(
    request: Request,
    kind: 'approval' | 'user-input',
    id: string
  ): Promise<Response | null>
  applyConfig(request: RuntimeConfigApplyRequest): Promise<RuntimeConfigApplyResponse>
  toolDiagnostics?(): RuntimeToolDiagnostics | Promise<RuntimeToolDiagnostics>
  mcpOAuth?(): McpOAuthDiagnostic[] | Promise<McpOAuthDiagnostic[]>
  clearMcpOAuth?(serverId?: string): Promise<McpOAuthClearResult>
  authorizeMcpOAuth?(serverId: string): Promise<McpOAuthAuthorizeResult>
  mcpConfig?(): McpCapabilityConfig
  setMcpServer?(serverId: string, server: McpServerMutation): Promise<RuntimeConfigApplyResponse>
  skills?(workspace?: string): SkillRuntimeDiagnostics | Promise<SkillRuntimeDiagnostics>
  refreshSkills?(): Promise<void>
  setSkillsEnabled?(enabled: boolean): Promise<RuntimeConfigApplyResponse>
  setLocalCapabilityEnabled?(
    id: 'attachments' | 'memory',
    enabled: boolean
  ): Promise<RuntimeConfigApplyResponse>
  registerRemoteCleanup?(cleanup: () => Promise<void>): void
  shutdown?(): Promise<void>
}
