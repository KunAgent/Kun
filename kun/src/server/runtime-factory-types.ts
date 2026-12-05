import type {
  ApprovalPolicy,
  ApprovalReviewer,
  ApprovalReviewModelSelection,
  ContextCompactionConfig,
  FastContextConfig,
  FaultInjectionController,
  GeminiCodeAssistCredential,
  GraphRuntimeConfig,
  HooksConfig,
  KunCapabilitiesConfig,
  LabConfig,
  LocalModelGatewayConfig,
  ModelConfig,
  ModelEndpointFormat,
  ModelFailoverGroup,
  ModelRequestRetryConfig,
  ModelRoutePoolConfig,
  NodeHttpServerHandle,
  ObservabilityConfig,
  QualityConfig,
  RolesConfig,
  RuntimeFlavor,
  RuntimeClientOwnerKind,
  RuntimeTuningConfig,
  SandboxMode,
  ServerRuntime,
  ServiceManagerConnection,
  ServeProviderConfig,
  StorageConfig,
  TokenEconomyConfig,
  ToolOutputLimitsConfig
} from './runtime-factory-dependencies.js'
import type { AdeConfig, HarnessesConfig } from '../config/kun-config-application.js'
import type { NativeAgentNetworkSnapshot } from '../contracts/native-agent-network.js'

export type KunServeRuntimeOptions = {
  host: string
  port: number
  configPath?: string
  dataDir: string
  sharedMcpConfigPath?: string
  bundledExtensionsDir?: string
  runtimeToken: string
  apiKey: string
  /** Selected model-connection identity, including anonymous providers. */
  activeProviderId?: string
  /** Registry ownership prevents stale root credentials or anonymous URLs from becoming a fallback. */
  modelConnectionSelectionRequired?: boolean
  credentialSourceId?: string
  geminiAuth?: GeminiCodeAssistCredential
  baseUrl: string
  modelProxyUrl?: string
  endpointFormat?: ModelEndpointFormat
  retry?: ModelRequestRetryConfig
  headers?: Record<string, string>
  providers?: Record<string, ServeProviderConfig>
  /** Agent-owned SDK accounts. Historical turns address these by their original connection ID. */
  harnessAccounts?: Record<string, ServeProviderConfig>
  legacyHarnessAccountId?: string
  routePools?: ModelRoutePoolConfig[]
  providerFailover?: ModelFailoverGroup[]
  localModelGateway?: LocalModelGatewayConfig
  model: string
  approvalPolicy: ApprovalPolicy
  sandboxMode: SandboxMode
  approvalReviewer?: ApprovalReviewer
  approvalReview?: ApprovalReviewModelSelection
  tokenEconomyMode: boolean
  tokenEconomy?: TokenEconomyConfig
  toolOutputLimits?: ToolOutputLimitsConfig
  insecure: boolean
  models?: ModelConfig
  contextCompaction?: ContextCompactionConfig
  runtime?: RuntimeTuningConfig
  roles?: RolesConfig
  storage?: StorageConfig
  observability?: ObservabilityConfig
  graph?: GraphRuntimeConfig
  capabilities?: KunCapabilitiesConfig
  hooks?: HooksConfig
  quality?: QualityConfig
  /** `harnesses` config section (per-harness enable/path/custom entries). */
  harnesses?: HarnessesConfig
  nativeAgentNetwork?: NativeAgentNetworkSnapshot
  /** `ade` config section (runtime-side ADE switches). */
  ade?: AdeConfig
  fastContext?: FastContextConfig
  lab?: LabConfig
  startedAt?: string
  instanceId?: string
  buildId?: string
  launchMode?: 'foreground' | 'shared' | 'gui'
  clientOwnerKind?: RuntimeClientOwnerKind
  runtimeFlavor?: RuntimeFlavor
  discoveryDir?: string
  /** Publish `~/.kun/gateway.json` for external agents (production serve only). */
  advertiseGatewayDiscovery?: boolean
  serviceManager?: ServiceManagerConnection
  logPath?: string
  faultInjection?: FaultInjectionController
  extensionHostRunnerPath?: string
  /**
   * Keep the live event bus's retained tail (`snapshotSince`). Production
   * replay reads the durable session store, so serve omits the tail by
   * default; tests that inspect the bus opt back in here.
   */
  eventBusRetainTail?: boolean
}

export type KunServeHandle = NodeHttpServerHandle & {
  runtime: ServerRuntime
  instanceId: string
  shutdownRequested: Promise<void>
}
