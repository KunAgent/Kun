import { nativeAgentNetworkEnv } from '../harness/native-agent-network.js'
import { acpSessionCatalog } from '../harness/acp-model-catalog.js'
import {
  join,
  CapabilityRegistry,
  createAgentSdkRuntime,
  AntigravityCliRuntime,
  createCursorSdkRuntime,
  composeDelegatedTurnRuntimes,
  buildGoalLocalTools,
  buildDelegationToolProviders,
  buildComponentDesignToolProviders,
  buildDiagramVisualizationToolProvider,
  buildConversationVisualizationToolProvider,
  buildChartToolProvider,
  buildGenUiToolProvider,
  protocolSupportsImageEdit,
  buildRuntimeCapabilityManifest,
  DEFAULT_APPROVAL_REVIEWER,
  mergeBuiltinSubagentProfiles,
  buildFastContextToolProvider,
  createFastContextModelRouteSupport,
  DelegationRuntime,
  FileDelegationStore,
  createChildAgentExecutor,
  type ChildDelegatedRuntimeFactory,
  resolveAntigravityCliCommand
} from './runtime-factory-dependencies.js'
import { buildHarnessRuntimes } from '../harness/build-harness-runtimes.js'
import { HarnessRouter } from '../harness/harness-router.js'
import type { createRuntimeServices } from './runtime-composition-services.js'
import { diffUsage, hasUsage } from '../domain/usage.js'
import { roomResultProvider } from '../rooms/room-result-tools.js'
import { buildHistoryReferenceToolProvider } from '../adapters/tool/history-reference-tool.js'
import { buildPaperSearchToolProvider, resolvePaperSearchCredentials } from '../adapters/tool/paper-search-tool-provider.js'
import { buildColabToolProviders } from '../adapters/tool/colab-tool-provider.js'
import { harnessCommandOverride } from '../config/kun-config-harness-providers.js'
import { acpHarnessBinaryOverride } from '../harness/harness-runtime.js'
import { claudeCodeSdkExecutable } from '../harness/claude-code-executable.js'
import { buildCodexAppServerDeps, type CodexRuntimeSharedDeps } from './runtime-composition-codex.js'
import { buildPiRpcDeps } from './runtime-composition-pi.js'

export function createRuntimeRegistry(
  services: Awaited<ReturnType<typeof createRuntimeServices>>
) {
  const { model } = services
  const { core } = model
  const {
    eventBus,
    stores,
    sessionStore,
    threadStore,
    approvalGate,
    usageService,
    profilesForProvider,
    ids,
    nowIso,
    llmDebug,
    events,
    prefix,
    delegatedSessions,
    threadService,
    artifactStore,
    modelCapabilities,
    delegatedContextProfile
  } = core
  const {
    agentSdkProviderIds,
    antigravityProviderIds,
    cursorSdkProviderIds,
    approvalReviewService,
    timedModelClient,
    subagentRouter,
    modelConnections
  } = model
  const {
    turnService,
    childToolHost,
    defaultIsAgentSdk,
    defaultIsAntigravity,
    defaultIsCursorSdk
  } = services
  // Per-turn `kun-tools` grants for ACP child sessions; the bridge
  // host still narrows execution to each child's read/write boundary.
  const kunToolsMcp = services.kunToolsMcp
  const sessionLayerDeps = (child: Parameters<ChildDelegatedRuntimeFactory>[0]): CodexRuntimeSharedDeps => ({
    sessionCoordinator: delegatedSessions,
    threadStore: child.threadStore,
    sessionStore: child.sessionStore,
    turns: child.turns,
    events: child.events,
    ids: child.ids,
    credentialEnv: services.acpCredentialEnv,
    systemPrompt: child.prefix.systemPrompt,
    approvalGate,
    approvalReview: approvalReviewService,
    userInputGate: core.userInputGate,
    ...(services.attachmentStore ? { attachmentStore: services.attachmentStore } : {}),
    ...(core.taskWorkspaces ? { taskWorkspaces: core.taskWorkspaces } : {}),
    ...(llmDebug ? { debugSink: llmDebug } : {}),
    nowIso
  })
  const createChildDelegatedRuntime: ChildDelegatedRuntimeFactory = (child) => {
    const legacyAccount = core.activeOptions.harnessAccounts?.[core.activeOptions.legacyHarnessAccountId ?? '']
    const childRuntimes = buildHarnessRuntimes({
    usage: usageService,
    // Always present: pinned harness routes (ADE workers, graph attempts)
    // reach this runtime without a configured agent-sdk provider — claude-code
    // serves native-login/kun-gateway routes on its own subscription or grant.
    // Construction is lazy; the SDK is imported only when a turn runs.
    agentSdk:
    ({
          registry: services.childRegistry,
          toolHost: childToolHost,
          turns: child.turns,
          sessionStore: child.sessionStore,
          threadStore: child.threadStore,
          events: child.events,
          ...(llmDebug ? { debugSink: llmDebug } : {}),
          ids: child.ids,
          prefix: child.prefix,
          readiness: services.harnesses.readiness,
          providerConfigs: { ...core.activeOptions.providers, ...core.activeOptions.harnessAccounts },
          resolveCredentialSource: model.resolveHarnessCredential,
          defaultCredentialSourceId: legacyAccount?.kind === 'agent-sdk' ? legacyAccount.credentialSourceId : undefined,
          pathToClaudeCodeExecutable: claudeCodeSdkExecutable(harnessCommandOverride(core.activeOptions.harnesses, 'claude-code')),
          agentSdkProviderIds,
          defaultApprovalPolicy: core.activeOptions.approvalPolicy,
          defaultSandboxMode: core.activeOptions.sandboxMode,
          defaultApprovalReviewer: core.activeOptions.approvalReviewer ?? DEFAULT_APPROVAL_REVIEWER,
          defaultModel: core.activeOptions.model,
          defaultIsAgentSdk,
          defaultToken: legacyAccount?.kind === 'agent-sdk' ? legacyAccount.apiKey : undefined,
          turnLimits: core.activeOptions.runtime?.turnLimits,
          approvalGate,
          approvalReview: approvalReviewService,
          ...(child.instructionsEnabled
            ? { instructionRuntime: services.instructionRuntime }
            : {}),
          allowSdkBuiltins: false,
          toolContextBoundary: {
            ...(child.allowedModelProviderIds
              ? { allowedModelProviderIds: child.allowedModelProviderIds }
              : {}),
            ...(child.allowedModelIds ? { allowedModelIds: child.allowedModelIds } : {}),
            ...(child.allowedProviderIds ? { allowedProviderIds: child.allowedProviderIds } : {}),
            ...(child.allowedToolNames ? { allowedToolNames: child.allowedToolNames } : {}),
            ...(child.allowedSkillIds ? { allowedSkillIds: child.allowedSkillIds } : {}),
            ...(child.allowedReadPaths ? { allowedReadPaths: child.allowedReadPaths } : {}),
            ...(child.allowHostReads ? { allowHostReads: true } : {}),
            ...(child.allowedWritePaths ? { allowedWritePaths: child.allowedWritePaths } : {}),
            ...(child.allowedArtifactIds ? { allowedArtifactIds: child.allowedArtifactIds } : {}),
            ...(child.blockedProviderIds ? { blockedProviderIds: child.blockedProviderIds } : {}),
            ...(child.blockedToolNames ? { blockedToolNames: child.blockedToolNames } : {}),
            ...(child.blockedSkillIds ? { blockedSkillIds: child.blockedSkillIds } : {})
          },
          ...(child.skillsEnabled ? { skillRuntime: services.skillRuntime } : {}),
          ...(child.memoryEnabled && services.memoryStore
            ? { memoryStore: services.memoryStore }
            : {}),
          ...(child.memoryEnabled && services.memoryFeedback
            ? { memoryFeedback: services.memoryFeedback }
            : {}),
          ...(services.attachmentStore
            ? { attachmentStore: services.attachmentStore }
            : {}),
          ...(claudeCodeSdkExecutable()
            ? { pathToClaudeCodeExecutable: claudeCodeSdkExecutable() }
            : {}),
          nowIso,
          sessionCoordinator: delegatedSessions,
          contextProfile: delegatedContextProfile,
          deterministicHandoff: core.activeOptions.ade?.deterministicHandoff !== false,
          harnessTokens: services.harnesses.tokens,
          harnessGatewayBaseUrl: () => services.harnesses.gatewayEndpoint.baseUrl,
          roles: () => core.activeOptions.roles,
          harnessCatalog: services.harnesses.catalog,
          resolveDefaultProviderId: async () =>
            (await modelConnections.snapshot()).defaultProviderId,
          ...(core.taskWorkspaces ? { taskWorkspaces: core.taskWorkspaces } : {})
        }),
    antigravity: ((antigravityProviderIds.size > 0 || defaultIsAntigravity) &&
      !child.allowedReadPaths &&
      !child.allowedWritePaths
      ? ({
          nativeNetworkEnv: () => nativeAgentNetworkEnv(services.harnesses.catalog.get('antigravity')),
          readiness: services.harnesses.readiness,
          providerConfigs: core.activeOptions.providers ?? {},
          providerIds: antigravityProviderIds,
          defaultIsAntigravity,
          resolveCredentialSource: model.resolveLegacyRequestCredentials,
          defaultModel: core.activeOptions.model,
          systemPrompt: child.prefix.systemPrompt,
          binaryPath:
            harnessCommandOverride(core.activeOptions.harnesses, 'antigravity') ?? process.env.KUN_ANTIGRAVITY_BINARY ??
            resolveAntigravityCliCommand(core.activeOptions.dataDir)?.command,
          threadStore: child.threadStore,
          sessionStore: child.sessionStore,
          turns: child.turns,
          events: child.events,
          ids: child.ids,
          ...(services.attachmentStore ? { attachmentStore: services.attachmentStore } : {}),
          ...(llmDebug ? { debugSink: llmDebug } : {}),
          turnLimits: core.activeOptions.runtime?.turnLimits,
          enforceReadOnly: child.toolPolicy === 'readOnly',
          sessionCoordinator: delegatedSessions,
          contextProfile: delegatedContextProfile,
          deterministicHandoff: core.activeOptions.ade?.deterministicHandoff !== false,
          ...(core.taskWorkspaces ? { taskWorkspaces: core.taskWorkspaces } : {})
        }) : undefined),
    cursor: (cursorSdkProviderIds.size > 0 || defaultIsCursorSdk
      ? ({
          registry: services.childRegistry,
          toolHost: childToolHost,
          readiness: services.harnesses.readiness,
          providerConfigs: core.activeOptions.harnessAccounts ?? {},
          providerIds: cursorSdkProviderIds,
          resolveCredentialSource: model.resolveHarnessCredential,
          defaultCredentialSourceId: legacyAccount?.kind === 'cursor-sdk' ? legacyAccount.credentialSourceId : undefined,
          defaultIsCursor: defaultIsCursorSdk,
          defaultApiKey: legacyAccount?.kind === 'cursor-sdk' ? legacyAccount.apiKey : undefined,
          defaultModel: core.activeOptions.model,
          defaultApprovalPolicy: core.activeOptions.approvalPolicy,
          defaultSandboxMode: core.activeOptions.sandboxMode,
          defaultApprovalReviewer: core.activeOptions.approvalReviewer ?? DEFAULT_APPROVAL_REVIEWER,
          systemPrompt: child.prefix.systemPrompt,
          threadStore: child.threadStore,
          sessionStore: child.sessionStore,
          turns: child.turns,
          events: child.events,
          ids: child.ids,
          ...(llmDebug ? { debugSink: llmDebug } : {}),
          ...(services.attachmentStore
            ? { attachmentStore: services.attachmentStore }
            : {}),
          turnLimits: core.activeOptions.runtime?.turnLimits,
          enforceReadOnly: child.toolPolicy === 'readOnly',
          approvalGate,
          approvalReview: approvalReviewService,
          ...(child.instructionsEnabled
            ? { instructionRuntime: services.instructionRuntime }
            : {}),
          toolContextBoundary: {
            ...(child.allowedModelProviderIds
              ? { allowedModelProviderIds: child.allowedModelProviderIds }
              : {}),
            ...(child.allowedModelIds ? { allowedModelIds: child.allowedModelIds } : {}),
            ...(child.allowedProviderIds ? { allowedProviderIds: child.allowedProviderIds } : {}),
            ...(child.allowedToolNames ? { allowedToolNames: child.allowedToolNames } : {}),
            ...(child.allowedSkillIds ? { allowedSkillIds: child.allowedSkillIds } : {}),
            ...(child.allowedReadPaths ? { allowedReadPaths: child.allowedReadPaths } : {}),
            ...(child.allowHostReads ? { allowHostReads: true } : {}),
            ...(child.allowedWritePaths ? { allowedWritePaths: child.allowedWritePaths } : {}),
            ...(child.allowedArtifactIds ? { allowedArtifactIds: child.allowedArtifactIds } : {}),
            ...(child.blockedProviderIds ? { blockedProviderIds: child.blockedProviderIds } : {}),
            ...(child.blockedToolNames ? { blockedToolNames: child.blockedToolNames } : {}),
            ...(child.blockedSkillIds ? { blockedSkillIds: child.blockedSkillIds } : {})
          },
          ...(child.skillsEnabled ? { skillRuntime: services.skillRuntime } : {}),
          ...(child.memoryEnabled && services.memoryStore
            ? { memoryStore: services.memoryStore }
            : {}),
          nowIso,
          sessionCoordinator: delegatedSessions,
          contextProfile: delegatedContextProfile,
          deterministicHandoff: core.activeOptions.ade?.deterministicHandoff !== false,
          ...(core.taskWorkspaces ? { taskWorkspaces: core.taskWorkspaces } : {})
        })
      : undefined),
    // ACP children share the process-scoped pool/host/manager; mediation roots
    // narrow to the child's declared read/write boundary.
    acp: {
      catalog: services.harnesses.catalog,
      onNativeSession: (definition, session) => services.harnesses.acpModels.seed(definition, acpSessionCatalog(definition, session)),
      readiness: services.harnesses.readiness,
      binaryPath: (harnessId: string) =>
        acpHarnessBinaryOverride(core.activeOptions.harnesses, core.activeOptions.dataDir, harnessId),
      threadStore: child.threadStore,
      sessionStore: child.sessionStore,
      turns: child.turns,
      events: child.events,
      ids: child.ids,
      systemPrompt: child.prefix.systemPrompt,
      sessionCoordinator: delegatedSessions,
      connectionPool: core.acpConnectionPool,
      clientHost: core.acpClientHost,
      sessionManager: core.acpSessionManager,
      approvalGate,
      approvalReview: approvalReviewService,
      kunToolsMcp,
      credentialEnv: services.acpCredentialEnv,
      ...(services.attachmentStore
        ? { attachmentStore: services.attachmentStore }
        : {}),
      deterministicHandoff: core.activeOptions.ade?.deterministicHandoff !== false,
      enforceReadOnly: child.toolPolicy === 'readOnly',
      ...(child.allowedReadPaths
        ? { allowedReadPaths: child.allowedReadPaths }
        : {}),
      ...(child.allowedWritePaths
        ? { allowedWritePaths: child.allowedWritePaths }
        : {}),
      allowUnattendedFullAccess:
        core.activeOptions.ade?.allowUnattendedFullAccess === true,
      defaultApprovalPolicy: core.activeOptions.approvalPolicy,
      defaultSandboxMode: core.activeOptions.sandboxMode,
      defaultApprovalReviewer: core.activeOptions.approvalReviewer ?? DEFAULT_APPROVAL_REVIEWER,
      turnLimits: core.activeOptions.runtime?.turnLimits,
      ...(llmDebug ? { debugSink: llmDebug } : {}),
      nowIso,
      ...(core.taskWorkspaces ? { taskWorkspaces: core.taskWorkspaces } : {})
    },
    // Session-layer transports (codex app-server, pi rpc): dispatched workers
    // pinned to Codex/Pi run here, so the child map must register them too.
    codexAppServer: { ...buildCodexAppServerDeps(core.activeOptions, services.harnesses, sessionLayerDeps(child)),
      enforceReadOnly: child.toolPolicy === 'readOnly' },
    piRpc: { ...buildPiRpcDeps(core.activeOptions, services.harnesses, sessionLayerDeps(child)),
      enforceReadOnly: child.toolPolicy === 'readOnly' }
    })
    const childRouter = new HarnessRouter({
      enabled: () => core.activeOptions.ade?.harnessRouter !== false,
      catalog: services.harnesses.catalog,
      readiness: services.harnesses.readiness,
      runtimes: () => childRuntimes,
      providerKinds: services.providerKinds,
      defaultModel: () => core.activeOptions.model,
      status: (id) => {
        const cached = services.harnesses.detector.cachedStatus(id)
        if (!cached) void services.harnesses.detector.status(id).catch(() => undefined)
        return cached
      },
      allowUnattendedFullAccess: () =>
        core.activeOptions.ade?.allowUnattendedFullAccess === true
    })
    return {
      delegated: composeDelegatedTurnRuntimes(Object.values(childRuntimes)),
      router: childRouter
    }
  }
	  let delegationRuntime = core.activeOptions.capabilities?.subagents.enabled
	    ? new DelegationRuntime({
	        config: mergeBuiltinSubagentProfiles(core.activeOptions.capabilities.subagents),
	        store: new FileDelegationStore(join(core.activeOptions.dataDir, 'child-runs')),
	        events,
	        eventBus,
	        threadStore,
	        turns: turnService,
	        artifactStore,
	        nowIso,
	        // Background siblings that settle together (a failed batch) wake the parent once.
	        detachedNoticeMergeMs: 2_000,
	        executor: createChildAgentExecutor({
            providerKinds: services.providerKinds, harnessCatalog: services.harnesses.catalog,
	          model: timedModelClient,
	          toolHost: childToolHost,
	          prefix,
	          defaultModel: core.activeOptions.model,
	          models: core.activeOptions.models,
		          contextCompaction: core.activeOptions.contextCompaction,
		          approvalPolicy: core.activeOptions.approvalPolicy,
		          sandboxMode: core.activeOptions.sandboxMode,
		          approvalReviewer:
		            core.activeOptions.approvalReviewer ?? DEFAULT_APPROVAL_REVIEWER,
		          modelCapabilities,
	          profilesForProvider,
		          skillRuntime: services.skillRuntime,
		          instructionRuntime: services.instructionRuntime,
		          tokenEconomy: core.tokenEconomy,
	          approvalGate,
	          approvalReview: approvalReviewService,
          createDelegatedRuntime: createChildDelegatedRuntime,
          // Persist the child as a hidden `side` thread on the shared stores +
          // event bus so its session is loadable and streams live in the GUI.
          sessionStore,
          threadStore,
          events,
          // Share the runtime ledger so child usage stays live-queryable under
          // the child thread id without folding onto the parent.
          usage: usageService,
	          ...(core.activeOptions.runtime ? { runtime: core.activeOptions.runtime } : {}),
	          ...(services.memoryStore ? { memoryStore: services.memoryStore } : {}),
	          ...(services.memoryFeedback ? { memoryFeedback: services.memoryFeedback } : {}),
          attachmentStore: () => services.attachmentStore,
          artifactStore,
          nowIso
        }),
        recordExternalUsage: async (threadId, usage, attribution, cumulativeUsage) => {
          const target = cumulativeUsage ?? usage
          // Direct children already use this shared ledger and persist their
          // cumulative usage in AgentLoop. Only external runtimes need the
          // missing suffix settled here.
          if (!hasUsage(diffUsage(target, usageService.forThread(threadId)))) return
          await events.record({
            kind: 'usage',
            threadId,
            ...(attribution?.model ? { model: attribution.model } : {}),
            ...(attribution?.providerId ? { providerId: attribution.providerId } : {}),
            usage: target
          })
          const missing = diffUsage(target, usageService.forThread(threadId))
          if (hasUsage(missing)) usageService.record(threadId, missing)
        }
      })
    : undefined
	  let capabilities = buildRuntimeCapabilityManifest({
	    config: core.activeOptions.capabilities,
	    model: modelCapabilities(core.activeOptions.model),
	    mcp: {
	      configuredServers: Object.keys(core.activeOptions.capabilities?.mcp.servers ?? {}).length,
      connectedServers: services.mcpProviders.connectedServers,
      toolCount: services.mcpProviders.toolCount,
      lastError: services.mcpProviders.diagnostics.find((diagnostic) => diagnostic.lastError)?.lastError,
      search: {
        active: services.mcpProviders.search.active,
        indexedToolCount: services.mcpProviders.search.indexedToolCount,
        advertisedToolCount: services.mcpProviders.search.advertisedToolCount
      }
    },
    web: {
      fetchAvailable: services.webProviders.fetchAvailable,
      searchAvailable: services.webProviders.searchAvailable,
      provider: services.webProviders.provider,
      reason: services.webProviders.diagnostics.find((diagnostic) => diagnostic.reason)?.reason
	    },
	    skills: {
	      configuredRoots: core.activeOptions.capabilities?.skills.roots.length,
      discoveredSkills: services.skillRuntime.count(),
      reason: services.skillRuntime.diagnostics().validationErrors[0]?.message
    },
    instructions: {
      available: services.instructionRuntime.enabled(),
      lastSourceCount: services.instructionRuntime.diagnostics().lastInjection?.sources.length ?? 0,
      lastInjectedBytes: services.instructionRuntime.diagnostics().lastInjection?.injectedBytes ?? 0
    },
    attachments: {
      available: Boolean(services.attachmentStore)
    },
    memory: {
      available: Boolean(services.memoryStore)
    },
    subagents: {
      available: Boolean(delegationRuntime)
    },
    imageGen: {
      available: services.imageGenProviders.available,
      reason: services.imageGenProviders.diagnostics.find((diagnostic) => diagnostic.reason)?.reason,
      supportsReferenceEdit: protocolSupportsImageEdit(core.activeOptions.capabilities?.imageGen?.protocol)
    },
    speechGen: {
      available: services.speechGenProviders.available,
      reason: services.speechGenProviders.diagnostics.find((diagnostic) => diagnostic.reason)?.reason
    },
    musicGen: {
      available: services.musicGenProviders.available,
      reason: services.musicGenProviders.diagnostics.find((diagnostic) => diagnostic.reason)?.reason
    },
    videoGen: {
      available: services.videoGenProviders.available,
      reason: services.videoGenProviders.diagnostics.find((diagnostic) => diagnostic.reason)?.reason
    },
    computerUse: {
      available: services.computerUseProviders.available,
      reason: services.computerUseProviders.diagnostics.find((diagnostic) => diagnostic.reason)?.reason
    },
    browserUse: {
      available: services.browserUseProviders.available,
      interactionRequired: services.browserUseProviders.interactionRequired,
      reason: services.browserUseProviders.reason
    }
  })
  const fastContextRouteSupport = createFastContextModelRouteSupport({
    options: () => core.activeOptions,
    defaultIsDelegated: () =>
      services.defaultIsAgentSdk || services.defaultIsCursorSdk || services.defaultIsAntigravity,
    registeredDirectProviderIds: () => model.directModelClient.registeredProviderIds()
  })
  let registry = new CapabilityRegistry([
    buildHistoryReferenceToolProvider(core.historyReferences),
    roomResultProvider(threadStore),
    ...services.baseToolProviders,
    // Host control is available to the top-level agent only, never to
    // delegated subagents (which use childRegistry/baseToolProviders).
    ...services.computerUseProviders.providers,
    ...services.browserUseProviders.providers,
    ...buildColabToolProviders(),
    {
      id: 'goal',
      kind: 'built-in' as const,
      enabled: true,
      available: true,
      tools: buildGoalLocalTools(threadService)
    },
    ...buildDelegationToolProviders(delegationRuntime, subagentRouter),
    ...buildFastContextToolProvider(
      delegationRuntime,
      () => core.activeOptions.fastContext,
      fastContextRouteSupport
    ),
    ...buildComponentDesignToolProviders(delegationRuntime),
    ...buildDiagramVisualizationToolProvider(
      () => core.activeOptions.lab?.conversationVisualization,
      delegationRuntime
    ),
    ...buildConversationVisualizationToolProvider(
      () => core.activeOptions.lab?.conversationVisualization
    ),
    ...buildChartToolProvider(
      () => core.activeOptions.lab?.conversationVisualization
    ),
    ...buildGenUiToolProvider(() => core.genUiStore),
    ...buildPaperSearchToolProvider({
      proxyUrl: () => core.activeOptions.modelProxyUrl,
      enabledSources: () => core.activeOptions.capabilities?.paperSearch?.enabledSources,
      credentials: () => resolvePaperSearchCredentials(core.activeOptions.capabilities?.paperSearch),
      parentThreadId: async (threadId) => (await threadStore.get(threadId))?.parentThreadId
    })
  ])
  return {
    services,
    createChildDelegatedRuntime,
    delegationRuntime,
    fastContextRouteSupport,
    get capabilities() { return capabilities },
    set capabilities(value: typeof capabilities) { capabilities = value },
    get registry() { return registry },
    set registry(value: typeof registry) { registry = value }
  }
}
