import { freezeHarnessGatewayAliases } from '../harness/gateway-alias-binding.js'
import { nativeAgentNetworkEnv } from '../harness/native-agent-network.js'
import { acpSessionCatalog } from '../harness/acp-model-catalog.js'
/**
 * Delegated-turn-runtime dep assembly for the main serve scope. Extracted
 * from runtime-composition-agent.ts to keep that file under the line-count
 * gate: everything captured from the composition scope arrives via `ctx`.
 */
import {
  type AttachmentStore,
  type CapabilityRegistry,
  type AgentSdkRuntimeFactoryDeps,
  type AntigravityCliRuntimeDeps,
  type CursorSdkRuntimeFactoryDeps,
  type AcpRuntimeDeps,
  DEFAULT_APPROVAL_REVIEWER,
  type InstructionRuntime,
  type LocalToolHost,
  type MemoryStore,
  type MemoryFeedbackRuntime,
  resolveAntigravityCliCommand,
  type SkillRuntime,
  waitForWorkspaceCheckpoint
} from './runtime-factory-dependencies.js'
import type { KunServeRuntimeOptions } from './runtime-factory-types.js'
import type { createRuntimeRegistry } from './runtime-composition-registry.js'
import type { createProviderPoolAccess } from './runtime-composition-manager.js'
import {
  agentSdkProviderIdsForOptions,
  antigravityProviderIdsForOptions,
  cursorSdkProviderIdsForOptions
} from './runtime-factory-model.js'
import { CanvasReceiptRegistry } from '../services/canvas-receipt-registry.js'
import type { TaskWorkspaceService } from '../workspace-tasks/task-workspace-service.js'
import { harnessDefaultsFor } from '../harness/harness-defaults.js'
import { buildCodexAppServerDeps } from './runtime-composition-codex.js'
import { buildPiRpcDeps } from './runtime-composition-pi.js'
import type { createGraphHarnessSummary } from '../ade/graph-harness-summary.js'
import { harnessCommandOverride } from '../config/kun-config-harness-providers.js'
import { acpHarnessBinaryOverride } from '../harness/harness-runtime.js'
import { claudeCodeSdkExecutable } from '../harness/claude-code-executable.js'
import type { AcpDesignDeliveryHost } from '../runtime/acp/acp-design-delivery.js'

export type MainDelegatedRuntimeInput = {
  options: KunServeRuntimeOptions
  registry: CapabilityRegistry
  skillRuntime: SkillRuntime
  instructionRuntime: InstructionRuntime
  attachmentStore?: AttachmentStore
  memoryStore?: MemoryStore
  taskWorkspaces?: TaskWorkspaceService
  memoryFeedback?: MemoryFeedbackRuntime
}

export type MainDelegatedRuntimeContext = {
  services: ReturnType<typeof createRuntimeRegistry>['services']
  canvasReceipts: CanvasReceiptRegistry
  toolHost: LocalToolHost
  providerPool: ReturnType<typeof createProviderPoolAccess>
  graphHarnessSummary: ReturnType<typeof createGraphHarnessSummary>
  /** Real bridge + event bus: only the main desktop scope publishes to the canvas. */
  designDelivery: AcpDesignDeliveryHost
}

export function buildMainDelegatedRuntime(
  input: MainDelegatedRuntimeInput,
  ctx: MainDelegatedRuntimeContext
) {
  const { services, canvasReceipts, toolHost, providerPool, graphHarnessSummary } = ctx
  const { model } = services
  const { core } = model
  const {
    sessionStore,
    threadStore,
    events,
    ids,
    prefix,
    approvalGate,
    userInputGate,
    llmDebug,
    nowIso,
    delegatedSessions,
    delegatedContextProfile,
    threadService
  } = core
  const { resolveLegacyRequestCredentials, approvalReviewService, modelConnections } = model
  const { turnService, defaultIsAgentSdk, defaultIsAntigravity, defaultIsCursorSdk } = services
  const providerConfigs = Object.fromEntries(
    Object.entries(input.options.providers ?? {}).map(([id, provider]) => [id, { ...provider }])
  )
  const legacyAccount = input.options.harnessAccounts?.[input.options.legacyHarnessAccountId ?? '']
  const sdkRuntimeDeps: AgentSdkRuntimeFactoryDeps = {
    readiness: services.harnesses.readiness,
    registry: input.registry,
    receipts: canvasReceipts,
    toolHost,
    turns: turnService,
    sessionStore,
    threadStore,
    events,
    ids,
    prefix,
    providerConfigs: { ...providerConfigs, ...input.options.harnessAccounts },
    agentSdkProviderIds: new Set(agentSdkProviderIdsForOptions(input.options)),
    defaultApprovalPolicy: input.options.approvalPolicy,
    defaultSandboxMode: input.options.sandboxMode,
    defaultApprovalReviewer: input.options.approvalReviewer ?? DEFAULT_APPROVAL_REVIEWER,
    defaultModel: legacyAccount?.kind === 'agent-sdk' ? legacyAccount.selectedModel : undefined,
    defaultIsAgentSdk,
    defaultToken: legacyAccount?.kind === 'agent-sdk' ? legacyAccount.apiKey : undefined,
    defaultCredentialSourceId: legacyAccount?.kind === 'agent-sdk' ? legacyAccount.credentialSourceId : undefined,
    resolveCredentialSource: model.resolveHarnessCredential,
    turnLimits: input.options.runtime?.turnLimits,
    approvalGate,
    approvalReview: approvalReviewService,
    skillRuntime: input.skillRuntime,
    instructionRuntime: input.instructionRuntime,
    userInputGate,
    nowIso,
    ...(input.attachmentStore ? { attachmentStore: input.attachmentStore } : {}),
    ...(input.memoryStore ? { memoryStore: input.memoryStore } : {}),
    ...(input.memoryFeedback ? { memoryFeedback: input.memoryFeedback } : {}),
    ...withClaudeCodeExecutable(claudeCodeSdkExecutable(harnessCommandOverride(input.options.harnesses, 'claude-code'))),
    sessionCoordinator: delegatedSessions,
    contextProfile: delegatedContextProfile,
    deterministicHandoff: input.options.ade?.deterministicHandoff !== false,
    // `kun-gateway` credential mode: grant issuance,
    // loopback endpoint, roles, and the catalog's gateway env block.
    harnessTokens: services.harnesses.tokens,
    harnessGatewayBaseUrl: () => services.harnesses.gatewayEndpoint.baseUrl,
    resolveGatewayAliases: async (binding) => freezeHarnessGatewayAliases(await modelConnections.snapshot(), binding),
    roles: () => core.activeOptions.roles,
    harnessCatalog: services.harnesses.catalog,
    graphHarnessSummary,
    resolveDefaultProviderId: async () => (await modelConnections.snapshot()).defaultProviderId,
    listProviderModels: async (providerId) => {
      const provider = await providerPool.poolEntry(providerId)
      return provider?.gatewayExportable ? provider.models : []
    },
    ...(input.taskWorkspaces ? { taskWorkspaces: input.taskWorkspaces } : {})
  }
  const antigravityRuntimeDeps: AntigravityCliRuntimeDeps = {
    nativeNetworkEnv: () => nativeAgentNetworkEnv(services.harnesses.catalog.get('antigravity')),
    resolveCredentialSource: resolveLegacyRequestCredentials,
    readiness: services.harnesses.readiness,
    providerConfigs,
    providerIds: new Set(antigravityProviderIdsForOptions(input.options)),
    defaultIsAntigravity,
    defaultModel: input.options.model,
    systemPrompt: prefix.systemPrompt,
    binaryPath:
      harnessCommandOverride(input.options.harnesses, 'antigravity') ?? process.env.KUN_ANTIGRAVITY_BINARY ??
      resolveAntigravityCliCommand(core.activeOptions.dataDir)?.command,
    threadStore,
    sessionStore,
    turns: turnService,
    events,
    ids,
    ...(input.attachmentStore ? { attachmentStore: input.attachmentStore } : {}),
    ...(llmDebug ? { debugSink: llmDebug } : {}),
    turnLimits: input.options.runtime?.turnLimits,
    sessionCoordinator: delegatedSessions,
    contextProfile: delegatedContextProfile,
    deterministicHandoff: input.options.ade?.deterministicHandoff !== false,
    ...(input.taskWorkspaces ? { taskWorkspaces: input.taskWorkspaces } : {})
  }
  const cursorRuntimeDeps: CursorSdkRuntimeFactoryDeps = {
    readiness: services.harnesses.readiness,
    registry: input.registry,
    toolHost,
    receipts: canvasReceipts,
    providerConfigs: input.options.harnessAccounts ?? providerConfigs,
    providerIds: new Set(cursorSdkProviderIdsForOptions(input.options)),
    defaultIsCursor: defaultIsCursorSdk,
    defaultApiKey: legacyAccount?.kind === 'cursor-sdk' ? legacyAccount.apiKey : undefined,
    defaultCredentialSourceId: legacyAccount?.kind === 'cursor-sdk' ? legacyAccount.credentialSourceId : undefined,
    resolveCredentialSource: model.resolveHarnessCredential,
    defaultModel: legacyAccount?.kind === 'cursor-sdk' ? legacyAccount.selectedModel : undefined,
    defaultApprovalPolicy: input.options.approvalPolicy,
    defaultSandboxMode: input.options.sandboxMode,
    defaultApprovalReviewer: input.options.approvalReviewer ?? DEFAULT_APPROVAL_REVIEWER,
    systemPrompt: prefix.systemPrompt,
    threadStore,
    sessionStore,
    turns: turnService,
    events,
    ids,
    ...(llmDebug ? { debugSink: llmDebug } : {}),
    approvalGate,
    approvalReview: approvalReviewService,
    userInputGate,
    skillRuntime: input.skillRuntime,
    instructionRuntime: input.instructionRuntime,
    graphHarnessSummary,
    nowIso,
    ...(input.memoryStore ? { memoryStore: input.memoryStore } : {}),
    ...(input.memoryFeedback ? { memoryFeedback: input.memoryFeedback } : {}),
    ...(input.attachmentStore ? { attachmentStore: input.attachmentStore } : {}),
    turnLimits: input.options.runtime?.turnLimits,
    sessionCoordinator: delegatedSessions,
    contextProfile: delegatedContextProfile,
    deterministicHandoff: input.options.ade?.deterministicHandoff !== false,
    ...(input.taskWorkspaces ? { taskWorkspaces: input.taskWorkspaces } : {})
  }
  const acpRuntimeDeps: AcpRuntimeDeps = {
    readiness: services.harnesses.readiness,
    catalog: services.harnesses.catalog,
    onNativeSession: (definition, session) => services.harnesses.acpModels.seed(definition, acpSessionCatalog(definition, session)),
    binaryPath: (harnessId) => acpHarnessBinaryOverride(core.activeOptions.harnesses, core.activeOptions.dataDir, harnessId),
    harnessDefaults: (id) => harnessDefaultsFor(core.activeOptions.harnesses, id),
    resolveSecretEnv: services.harnesses.resolveSecretEnv, threadStore, sessionStore,
    turns: turnService,
    events,
    ids,
    systemPrompt: prefix.systemPrompt,
    sessionCoordinator: delegatedSessions,
    connectionPool: core.acpConnectionPool,
    clientHost: core.acpClientHost,
    sessionManager: core.acpSessionManager,
    approvalGate, approvalReview: approvalReviewService,
    userInputGate, workerCallbacks: services.workerCallbacks,
    kunToolsMcp: services.kunToolsMcp, kunToolBridge: ctx.designDelivery.bridge, credentialEnv: services.acpCredentialEnv,
    designDelivery: ctx.designDelivery,
    ...(input.attachmentStore ? { attachmentStore: input.attachmentStore } : {}),
    deterministicHandoff: input.options.ade?.deterministicHandoff !== false,
    allowUnattendedFullAccess: input.options.ade?.allowUnattendedFullAccess === true,
    defaultApprovalPolicy: input.options.approvalPolicy, defaultSandboxMode: input.options.sandboxMode,
    defaultApprovalReviewer: input.options.approvalReviewer ?? DEFAULT_APPROVAL_REVIEWER,
    turnLimits: input.options.runtime?.turnLimits,
    awaitWorkspaceCheckpoint: (id, sig) => waitForWorkspaceCheckpoint(core.activeOptions.dataDir, id, sig),
    // a real launch failure outweighs any earlier probe verdict.
    onLaunchFailure: (id, detail) => services.harnesses.detector.recordLaunchFailure(id, detail),
    ...(llmDebug ? { debugSink: llmDebug } : {}),
    nowIso,
    ...(input.taskWorkspaces ? { taskWorkspaces: input.taskWorkspaces } : {})
  }
  return {
    agentSdk: sdkRuntimeDeps,
    antigravity: antigravityRuntimeDeps,
    cursor: cursorRuntimeDeps,
    acp: acpRuntimeDeps,
    // native `codex app-server` transport on the shared session layer;
    // dep assembly lives in runtime-composition-codex.ts.
    codexAppServer: buildCodexAppServerDeps(input.options, services.harnesses, {
      sessionCoordinator: delegatedSessions,
      threadStore,
      sessionStore,
      turns: turnService,
      events,
      ids,
      credentialEnv: services.acpCredentialEnv,
      systemPrompt: prefix.systemPrompt,
      approvalGate,
      approvalReview: approvalReviewService,
      userInputGate,
      attachmentStore: input.attachmentStore,
      taskWorkspaces: input.taskWorkspaces,
      debugSink: llmDebug,
      kunToolsMcp: services.kunToolsMcp,
      kunToolBridge: ctx.designDelivery.bridge,
      nowIso
    }),
    // native `pi --mode rpc` transport on the shared session layer;
    // dep assembly lives in runtime-composition-pi.ts.
    piRpc: buildPiRpcDeps(input.options, services.harnesses, {
      sessionCoordinator: delegatedSessions,
      threadStore,
      sessionStore,
      turns: turnService,
      events,
      ids,
      credentialEnv: services.acpCredentialEnv,
      systemPrompt: prefix.systemPrompt,
      approvalGate,
      approvalReview: approvalReviewService,
      userInputGate,
      attachmentStore: input.attachmentStore,
      taskWorkspaces: input.taskWorkspaces,
      debugSink: llmDebug,
      kunToolsMcp: services.kunToolsMcp,
      kunToolBridge: ctx.designDelivery.bridge,
      nowIso
    }),
    // External-agent usage is folded into the same cumulative ledger as
    // native turns so the usage index and composer footer stay correct.
    usage: core.usageService
  }
}

function withClaudeCodeExecutable(path: string | undefined): { pathToClaudeCodeExecutable?: string } {
  return path ? { pathToClaudeCodeExecutable: path } : {}
}
