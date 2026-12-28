import { toolGroupProvider } from '../adapters/tool/tool-group-provider.js'
import { codeModeProvider } from '../adapters/tool/code-mode-tool-provider.js'
import { buildGitHubAppProvider } from '../adapters/tool/github-app-provider.js'
import { buildHistoryReferenceToolProvider } from '../adapters/tool/history-reference-tool.js'
import { buildThreadHistoryToolProviders } from '../adapters/tool/thread-history-tool-provider.js'
import { buildGmailToolProvider } from '../adapters/tool/gmail-tool-provider.js'
import { buildFigmaToolProvider } from '../adapters/tool/figma-tool-provider.js'
import { buildXGrokToolProvider } from '../adapters/tool/x-grok-tool-provider.js'
import {
  join,
  isDeepStrictEqual,
  CapabilityRegistry,
  buildGoalLocalTools,
  buildExecutionTaskLocalTools,
  buildDefaultLocalTools,
  createReadArtifactTool,
  buildMcpToolProviders,
  buildMemoryToolProviders,
  buildContextWindowToolProviders,
  buildContextCompactToolProviders,
  buildKnowledgeToolProvider,
  buildSkillToolProviders,
  buildDelegationToolProviders,
  buildComponentDesignToolProviders,
  buildDiagramVisualizationToolProvider,
  buildConversationVisualizationToolProvider,
  buildChartToolProvider,
  buildGenUiToolProvider,
  buildWebToolProviders,
  buildImageGenToolProviders,
  protocolSupportsImageEdit,
  buildComputerUseToolProviders,
  buildBrowserUseToolProviders,
  buildMusicGenToolProviders,
  buildSpeechGenToolProviders,
  buildVideoGenToolProviders,
  buildRuntimeCapabilityManifest,
  DEFAULT_APPROVAL_REVIEWER,
  AgentLoop,
  type AgentLoopOptions,
  modelCapabilitiesForModel,
  modelContextProfilesFromConfig,
  DEFAULT_QUALITY_CONFIG,
  buildBuiltinHooks,
  mergeBuiltinSubagentProfiles,
  buildFastContextToolProvider,
  type RuntimeConfigApplyRequest,
  type RuntimeConfigApplyResponse,
  type RuntimeConfigApplyRejectedSection,
  SkillRuntime,
  InstructionRuntime,
  resolveConfiguredHooks
} from './runtime-factory-dependencies.js'
import { buildPaperSearchToolProvider, resolvePaperSearchCredentials } from '../adapters/tool/paper-search-tool-provider.js'
import { buildColabToolProviders } from '../adapters/tool/colab-tool-provider.js'
import { buildEgoBrowserToolProviders } from '../adapters/tool/ego-browser-tool-provider.js'
import type { CapabilityToolProvider } from '../adapters/tool/capability-registry.js'
import type { createRuntimeExtensionComposition } from './runtime-composition-extensions.js'
import { buildHarnessRuntimes } from '../harness/build-harness-runtimes.js'
import { composeDelegatedTurnRuntimes } from '../runtime/delegated-turn-runtime.js'
import {
  buildPptDeckRuntimeProvider,
  builtinToolOptionsForOptions,
  applyMcpServersUpdate,
  contextWindowModeFor,
  llmDebugCaptureEnabled,
  localModelGatewayApplyIssue,
  mergeRuntimeConfigApplyOptions,
  modelRequestCaptureDefaultEnabled,
  skillsConfigForRuntime,
  tokenEconomyConfigForOptions
} from './runtime-factory-config.js'
import { stageBrowserUseHostBinding } from './runtime-browser-use-binding.js'
import { isNativeNetworkOnlyApply, isUnchangedNativeNetworkApply, OfficeCliRunnerReuse, reusableMcpProviders } from './runtime-config-apply-reuse.js'
import { hydrateLegacyCredentialOptions, modelContextProfilesByProvider } from './runtime-factory-model.js'
import { createPersistentAttachmentStore, createPersistentMemoryStore, createReadyPersistentMemoryFeedback } from './runtime-factory-storage.js'
import { delegationRuntimeConfigView } from './runtime-delegation-config-view.js'

const builtinProvider = (
  id: string,
  tools: CapabilityToolProvider['tools']
): CapabilityToolProvider => ({
  id,
  kind: 'built-in',
  enabled: true,
  available: true,
  tools
})

export function createRuntimeConfigController(
  extensions: Awaited<ReturnType<typeof createRuntimeExtensionComposition>>
) {
  const { agent } = extensions
  const { registryComposition } = agent
  const { services } = registryComposition
  const { model } = services
  const { core } = model
  const {
    nowIso,
    threadService,
    graphRuntime,
    graphToolsProvider,
    modelCapabilities
  } = core
  const {
    refreshDelegatedProviderIds,
    extensionCredentialKeyProvider,
    extensionModelProviders,
    legacyCredentialMigration,
    modelConnections,
    migrateLegacyProviderCredentials,
    buildApprovalReviewClients,
    buildGmailAwareModelClients,
    directModelClient,
    approvalReviewModelClient,
    modelClient,
    timedModelClient,
    subagentRouter,
    resolveCapabilityProviderCredential,
    gatewayCredentials,
    oauthEncryptor
  } = model
  const {
    turnService,
    withBackgroundShellTools,
    reviewService,
    pruneUnsentAttachments,
    designCanvasProvider,
    childToolHost
  } = services
  const { delegationRuntime } = registryComposition
  const {
    toolHost,
    extensionTools,
    buildMainDelegatedRuntime,
    sdkRuntime,
    harnessRuntimeMap,
    extensionAgent
  } = agent
  const { extensionPreparations } = extensions
  let activeOptions = core.activeOptions
  // A short off/on cycle can fit entirely between two room ticks. Never reuse a
  // revoked capture lifetime, even when the new settings are otherwise identical.
  let routineMemory = new AbortController()
  if (activeOptions.capabilities?.memory.enabled === false) routineMemory.abort()
  let modelProfiles = core.modelProfiles
  let providerModelProfiles = core.providerModelProfiles
  let tokenEconomy = core.tokenEconomy
  let mcpProviders = services.mcpProviders
  let skillRuntime = services.skillRuntime
  let instructionRuntime = services.instructionRuntime
  let attachmentStore = services.attachmentStore
  let memoryStore = services.memoryStore
  let webProviders = services.webProviders
  let imageGenProviders = services.imageGenProviders
  let speechGenProviders = services.speechGenProviders
  let musicGenProviders = services.musicGenProviders
  let videoGenProviders = services.videoGenProviders
  let computerUseProviders = services.computerUseProviders
  let browserUseProviders = services.browserUseProviders
  let baseToolProviders = services.baseToolProviders
  let resolvedHooks = services.resolvedHooks
  let childRegistry = services.childRegistry
  let registry = registryComposition.registry
  let capabilities = registryComposition.capabilities
  let loopOptions = agent.loopOptions
  let loop = agent.loop
	  const capabilitySnapshot = () => ({
	    options: activeOptions,
	    mcp: mcpProviders,
	    web: webProviders,
	    skills: skillRuntime,
	    instructions: instructionRuntime,
	    attachments: attachmentStore,
	    memory: memoryStore,
	    subagentsAvailable: Boolean(delegationRuntime?.enabled()),
	    imageGen: imageGenProviders,
	    speechGen: speechGenProviders,
	    musicGen: musicGenProviders,
	    videoGen: videoGenProviders,
	    computerUse: computerUseProviders,
	    browserUse: browserUseProviders
	  })
	  const buildCapabilities = (snapshot: ReturnType<typeof capabilitySnapshot>): typeof capabilities => buildRuntimeCapabilityManifest({
	    config: snapshot.options.capabilities,
	    model: modelCapabilities(snapshot.options.model),
	    mcp: {
	      configuredServers: Object.keys(snapshot.options.capabilities?.mcp.servers ?? {}).length,
	      connectedServers: snapshot.mcp.connectedServers,
	      toolCount: snapshot.mcp.toolCount,
	      lastError: snapshot.mcp.diagnostics.find((diagnostic) => diagnostic.lastError)?.lastError,
	      search: {
	        active: snapshot.mcp.search.active,
	        indexedToolCount: snapshot.mcp.search.indexedToolCount,
	        advertisedToolCount: snapshot.mcp.search.advertisedToolCount
	      }
	    },
	    web: {
	      fetchAvailable: snapshot.web.fetchAvailable,
	      searchAvailable: snapshot.web.searchAvailable,
	      provider: snapshot.web.provider,
	      reason: snapshot.web.diagnostics.find((diagnostic) => diagnostic.reason)?.reason
	    },
	    skills: {
	      configuredRoots: snapshot.options.capabilities?.skills.roots.length,
	      discoveredSkills: snapshot.skills.count(),
	      reason: snapshot.skills.diagnostics().validationErrors[0]?.message
	    },
	    instructions: {
	      available: snapshot.instructions.enabled(),
	      lastSourceCount: snapshot.instructions.diagnostics().lastInjection?.sources.length ?? 0,
	      lastInjectedBytes: snapshot.instructions.diagnostics().lastInjection?.injectedBytes ?? 0
	    },
	    attachments: {
	      available: Boolean(snapshot.attachments)
	    },
	    memory: {
	      available: Boolean(snapshot.memory)
	    },
	    subagents: {
	      available: snapshot.subagentsAvailable
	    },
	    imageGen: {
	      available: snapshot.imageGen.available,
	      reason: snapshot.imageGen.diagnostics.find((diagnostic) => diagnostic.reason)?.reason,
	      supportsReferenceEdit: protocolSupportsImageEdit(snapshot.options.capabilities?.imageGen?.protocol)
	    },
	    speechGen: {
	      available: snapshot.speechGen.available,
	      reason: snapshot.speechGen.diagnostics.find((diagnostic) => diagnostic.reason)?.reason
	    },
	    musicGen: {
	      available: snapshot.musicGen.available,
	      reason: snapshot.musicGen.diagnostics.find((diagnostic) => diagnostic.reason)?.reason
	    },
	    videoGen: {
	      available: snapshot.videoGen.available,
	      reason: snapshot.videoGen.diagnostics.find((diagnostic) => diagnostic.reason)?.reason
	    },
	    computerUse: {
	      available: snapshot.computerUse.available,
	      reason: snapshot.computerUse.diagnostics.find((diagnostic) => diagnostic.reason)?.reason
	    },
	    browserUse: {
	      available: snapshot.browserUse.available,
	      interactionRequired: snapshot.browserUse.interactionRequired,
	      reason: snapshot.browserUse.reason
	    }
	  })
	  const startedAt = activeOptions.startedAt ?? nowIso()
  const officeCliReuse = new OfficeCliRunnerReuse()
  officeCliReuse.seed(process.env.KUN_OFFICECLI_BINARY, join(activeOptions.dataDir, 'officecli-profile'), services.officeCli)
	  const rebuildCapabilities = (): typeof capabilities => buildCapabilities(capabilitySnapshot())
	  let applyConfigQueue: Promise<void> = Promise.resolve()
	  const withConfigLock = <T>(operation: (apply: typeof applyConfigOnce) => Promise<T>): Promise<T> => {
	    const task = applyConfigQueue.then(() => operation(applyConfigOnce))
	    applyConfigQueue = task.then(() => undefined, () => undefined)
	    return task
	  }
	  const applyConfig = (request: RuntimeConfigApplyRequest): Promise<RuntimeConfigApplyResponse> =>
	    withConfigLock((apply) => apply(request))
	  const applyConfigOnce = async (
	    request: RuntimeConfigApplyRequest
	  ): Promise<RuntimeConfigApplyResponse> => {
	    activeOptions = core.activeOptions
	    if (isNativeNetworkOnlyApply(request)) {
	      if (isUnchangedNativeNetworkApply(request, activeOptions)) return { ok: true }
	      activeOptions = { ...activeOptions, nativeAgentNetwork: request.nativeAgentNetwork }
	      core.activeOptions = activeOptions
	      return { ok: true }
	    }
	    if (
	      request.serve?.observability !== undefined &&
	      !isDeepStrictEqual(request.serve.observability, activeOptions.observability ?? {})
	    ) {
	      return {
	        ok: false,
	        code: 'restart_required',
	        message: 'observability exporter changes require a runtime restart'
	      }
	    }
	    const mergedOptions = mergeRuntimeConfigApplyOptions(activeOptions, request)
	    const mcpUpdate = applyMcpServersUpdate(activeOptions, mergedOptions, request.mcpServers)
	    if (mcpUpdate.conflict) {
	      return { ok: false, code: 'invalid_config', message: mcpUpdate.conflict }
	    }
	    if (llmDebugCaptureEnabled(mergedOptions) !== llmDebugCaptureEnabled(activeOptions)) {
	      return {
	        ok: false,
	        code: 'restart_required',
	        message: 'Agent Perspective capture changes require a runtime restart'
	      }
	    }
	    let nextOptions = await hydrateLegacyCredentialOptions(
	      mcpUpdate.options,
	      legacyCredentialMigration
	    )
	    const nextSubagentsEnabled = nextOptions.capabilities?.subagents.enabled === true
	    if (nextSubagentsEnabled && !delegationRuntime) {
	      return {
	        ok: false,
	        code: 'restart_required',
	        message: 'enabling subagents requires a runtime restart'
	      }
	    }

	    const nextModelProfiles = modelContextProfilesFromConfig({
	      contextCompaction: nextOptions.contextCompaction,
	      models: nextOptions.models
	    })
	    const nextProviderModelProfiles = modelContextProfilesByProvider(nextOptions.providers)
	    const nextTokenEconomy = tokenEconomyConfigForOptions(nextOptions)
	    const nextMcpHasOAuth = Object.values(nextOptions.capabilities?.mcp?.servers ?? {}).some((server) =>
	      server.oauth?.enabled !== false && Boolean(server.oauth) && server.transport !== 'stdio'
	    )
	    const nextOAuthEncryptor = nextMcpHasOAuth
	      ? extensionCredentialKeyProvider.encryptor
	      : undefined
	    const [nextMcpProviders, nextSkillRuntime] = await Promise.all([
	      reusableMcpProviders(mcpProviders, activeOptions, nextOptions) ?? buildMcpToolProviders(nextOptions.capabilities?.mcp, {
	        oauthStorageDir: join(activeOptions.dataDir, 'mcp-oauth'), catalogCachePath: join(activeOptions.dataDir, 'mcp-catalog-cache.json'),
	        ...(nextOAuthEncryptor ? { oauthEncryptor: nextOAuthEncryptor } : {})
	      }),
      SkillRuntime.create(skillsConfigForRuntime(nextOptions))
	    ])
	    const stagedBrowserUseBinding = stageBrowserUseHostBinding(request)
	    let stagedGenerationCommitted = false
	    const rejectedSections: Record<string, RuntimeConfigApplyRejectedSection> = {}
	    try {
	    const nextInstructionRuntime = new InstructionRuntime(
	      nextOptions.capabilities?.instructions
	    )
	    const nextAttachmentStore = createPersistentAttachmentStore(nextOptions, nowIso)
	    await pruneUnsentAttachments(nextAttachmentStore)
	    const nextMemoryStore = createPersistentMemoryStore(nextOptions, nowIso)
            const nextMemoryFeedback = await createReadyPersistentMemoryFeedback(nextOptions, nextMemoryStore)
	    const nextWebProviders = buildWebToolProviders(nextOptions.capabilities?.web, { runtimeOptions: () => nextOptions, resolveCredential: resolveCapabilityProviderCredential, nowIso })
	    const nextImageGenProviders = buildImageGenToolProviders(nextOptions.capabilities?.imageGen, {
	      attachmentStore: nextAttachmentStore,
	      nowIso,
	      resolveCredential: resolveCapabilityProviderCredential, proxyUrl: nextOptions.modelProxyUrl
	    })
	    const nextSpeechGenProviders = buildSpeechGenToolProviders(nextOptions.capabilities?.speechGen, {
	      nowIso,
	      resolveCredential: resolveCapabilityProviderCredential, proxyUrl: nextOptions.modelProxyUrl
	    })
	    const nextMusicGenProviders = buildMusicGenToolProviders(nextOptions.capabilities?.musicGen, {
	      nowIso,
	      resolveCredential: resolveCapabilityProviderCredential, proxyUrl: nextOptions.modelProxyUrl
	    })
	    const nextVideoGenProviders = buildVideoGenToolProviders(nextOptions.capabilities?.videoGen, {
	      nowIso,
	      resolveCredential: resolveCapabilityProviderCredential, proxyUrl: nextOptions.modelProxyUrl
	    })
	    const nextComputerUseProviders = await buildComputerUseToolProviders(nextOptions.capabilities?.computerUse)
	    const nextBrowserUseProviders = buildBrowserUseToolProviders(nextOptions.capabilities?.browserUse)
    const nextPptDeckProvider = buildPptDeckRuntimeProvider(() => nextOptions, () => nextImageGenProviders.available)
	    const nextResolvedHooks = [
	      ...buildBuiltinHooks({ quality: nextOptions.quality ?? DEFAULT_QUALITY_CONFIG }),
	      ...resolveConfiguredHooks(nextOptions.hooks)
	    ]
	    const { runner: nextOfficeCliRunner, providers: nextOfficeCliProviders } =
	      officeCliReuse.resolve(process.env.KUN_OFFICECLI_BINARY, join(nextOptions.dataDir, 'officecli-profile'))
	    const nextSubagentConfig = nextOptions.capabilities?.subagents
	      ? mergeBuiltinSubagentProfiles(nextOptions.capabilities.subagents)
	      : undefined
	    const nextDelegationRuntime = delegationRuntimeConfigView(
	      delegationRuntime,
	      nextSubagentConfig
	    )
	    const nextBaseToolProviders = [
	      buildGmailToolProvider(services.gmail, core.threadStore, model.gmailDataPolicy),
        ...(model.githubApp ? [buildGitHubAppProvider(model.githubApp.service, core.threadStore, model.githubApp.mcp)] : []),
        ...(model.figma ? [buildFigmaToolProvider(model.figma.service, model.figma.state)] : []),
	      builtinProvider('execution-tasks', buildExecutionTaskLocalTools(threadService.executionTasks, nextOptions.runtime?.executionTaskTools)),
	      builtinProvider('builtin', withBackgroundShellTools(
	        buildDefaultLocalTools({}, builtinToolOptionsForOptions(nextOptions)),
	        nextOptions
	      )),
	      builtinProvider('artifacts', [createReadArtifactTool()]),
	      graphToolsProvider,
	      ...nextMcpProviders.providers,
	      ...nextWebProviders.providers,
	      ...buildMemoryToolProviders(nextMemoryStore),
	      ...buildContextWindowToolProviders({ service: core.contextWindows, mode: contextWindowModeFor(core.contextWindowModes), newContextTransition: (context, args) => core.contextWindowTransition.asToolTransition(context.model?.id)(context, args) }),
	      ...buildContextCompactToolProviders({ mode: contextWindowModeFor(core.contextWindowModes), compact: core.contextCompact.asTool() }),
	      ...buildThreadHistoryToolProviders({
	        sessionStore: services.model.core.sessionStore,
	        threadStore: services.model.core.threadStore
	      }),
	      buildKnowledgeToolProvider(services.knowledgeBaseService),
	      ...buildSkillToolProviders(nextSkillRuntime),
	      ...nextImageGenProviders.providers,
	      ...nextSpeechGenProviders.providers,
	      ...nextMusicGenProviders.providers,
	      ...nextVideoGenProviders.providers,
	      ...nextOfficeCliProviders,
      nextPptDeckProvider,
	      designCanvasProvider
	    ]
	    const nextChildRegistry = new CapabilityRegistry(nextBaseToolProviders)
    const nextRegistry = new CapabilityRegistry([
      agent.managerToolProvider, agent.taskSuggestionToolProvider, agent.agentDispatchToolProvider,
      buildHistoryReferenceToolProvider(services.model.core.historyReferences),
      roomResultProvider(services.model.core.threadStore),
	      ...nextBaseToolProviders,
      buildXGrokToolProvider(model.xGrok, core.threadStore),
	      ...nextComputerUseProviders.providers,
	      ...nextBrowserUseProviders.providers,
	      ...buildEgoBrowserToolProviders({ skillRuntime: nextSkillRuntime }),
	      ...buildColabToolProviders(),
	      builtinProvider('goal', buildGoalLocalTools(threadService)),
	      ...buildDelegationToolProviders(nextDelegationRuntime, subagentRouter),
	      ...buildFastContextToolProvider(
	        nextDelegationRuntime,
	        () => activeOptions.fastContext,
	        registryComposition.fastContextRouteSupport
	      ),
	      ...buildComponentDesignToolProviders(delegationRuntime),
	      ...buildDiagramVisualizationToolProvider(
	        () => activeOptions.lab?.conversationVisualization,
	        delegationRuntime
	      ),
	      toolGroupProvider(),
	      codeModeProvider(() => activeOptions.lab?.codeMode?.enabled),
	      ...buildConversationVisualizationToolProvider(
	        () => activeOptions.lab?.conversationVisualization
	      ),
	      ...buildChartToolProvider(() => activeOptions.lab?.conversationVisualization),
	      ...buildGenUiToolProvider(() => core.genUiStore),
	      ...buildPaperSearchToolProvider({
	        proxyUrl: () => activeOptions.modelProxyUrl,
	        enabledSources: () => activeOptions.capabilities?.paperSearch?.enabledSources,
	        credentials: () => resolvePaperSearchCredentials(activeOptions.capabilities?.paperSearch),
	        parentThreadId: async (threadId) => (await services.model.core.threadStore.get(threadId))?.parentThreadId
	      })
            ])
            // GUI/TUI own the live Registry through revisioned writes. Hot apply is
	    // a read-only Registry consumer: startup composition or explicit
	    // model-connection APIs perform initialization and selection mutations.
	    // Keeping this path read-only guarantees failed preflight cannot leave a
	    // partially applied provider catalog/default behind.
	    const materializedConnections = await modelConnections.materializeReadOnly()
	    if (materializedConnections.providers.size > 0 || (materializedConnections.registryRevision ?? 0) > 0 ||
	      Object.keys(core.activeOptions.harnessAccounts ?? {}).length > 0) {
	      const selected = materializedConnections.selected
	      nextOptions = {
	        ...nextOptions,
	        activeProviderId: selected?.profile.id,
                modelConnectionSelectionRequired: true,
	        ...(selected
	          ? {
	              model: selected.model,
	              apiKey: selected.config.apiKey,
	              credentialSourceId: selected.config.credentialSourceId,
	              baseUrl: selected.config.baseUrl ?? nextOptions.baseUrl,
	              endpointFormat: selected.config.endpointFormat ?? nextOptions.endpointFormat,
	              modelProxyUrl: selected.config.modelProxyUrl,
	              headers: selected.config.headers,
	              geminiAuth: selected.config.geminiAuth
	            }
	          : { apiKey: '', credentialSourceId: undefined, headers: undefined, geminiAuth: undefined }),
	        providers: Object.fromEntries(materializedConnections.providers.entries()),
	        modelProxyUrl: selected?.config.modelProxyUrl,
	        routePools: materializedConnections.routePools,
	        providerFailover: materializedConnections.failover
	      }
            }
            // The Registry owns the gateway section even with zero providers.
            nextOptions = { ...nextOptions, localModelGateway: materializedConnections.localModelGateway }
            // Segmented gateway validation: a missing key or
            // non-loopback host rejects only the localModelGateway section.
            const gatewayIssue = localModelGatewayApplyIssue(nextOptions, gatewayCredentials)
            if (gatewayIssue) {
              rejectedSections.localModelGateway = gatewayIssue
              nextOptions = { ...nextOptions, localModelGateway: { ...nextOptions.localModelGateway!, enabled: false } }
            }
            await migrateLegacyProviderCredentials(nextOptions)
	    const nextModelClients = await buildGmailAwareModelClients(
	      nextOptions,
	      (model) => modelCapabilitiesForModel(model, nextModelProfiles)
	    )
            for (const [providerId, client] of extensionModelProviders.clientMap()) {
              nextModelClients.providers.set(providerId, client)
            }
            const nextDelegatedRuntime = buildMainDelegatedRuntime({
	      options: nextOptions,
	      registry: nextRegistry,
	      skillRuntime: nextSkillRuntime,
	      instructionRuntime: nextInstructionRuntime,
	      attachmentStore: nextAttachmentStore,
	      memoryStore: nextMemoryStore,
	      memoryFeedback: nextMemoryFeedback,
	      taskWorkspaces: core.taskWorkspaces
	    })
	    const nextLoopOptions: AgentLoopOptions = {
	      ...loopOptions,
	      skillRuntime: nextSkillRuntime,
	      instructionRuntime: nextInstructionRuntime,
	      tokenEconomy: nextTokenEconomy,
	      contextCompaction: nextOptions.contextCompaction,
	      roles: nextOptions.roles,
	      toolStorm: nextOptions.runtime?.toolStorm,
	      turnLimits: nextOptions.runtime?.turnLimits,
	      toolArgumentRepair: nextOptions.runtime?.toolArgumentRepair,
	      hooks: nextResolvedHooks,
	      attachmentStore: nextAttachmentStore,
	      memoryStore: nextMemoryStore,
	      memoryFeedback: nextMemoryFeedback
	    }
	    const nextLoop = new AgentLoop(nextLoopOptions)
	    const previousLoop = loop
	    const previousMcpProviders = mcpProviders
	    const graphChanged = !isDeepStrictEqual(activeOptions.graph, nextOptions.graph)
	    const nextApprovalReviewClients = buildApprovalReviewClients(nextOptions, nextModelClients)
	    const nextExtensionAgentConfig = extensionAgent.stageRuntimeConfig({
	      defaultBinding: { providerId: 'default', modelId: nextOptions.model }
	    })
	    const nextCapabilities = buildCapabilities({
	      options: nextOptions,
	      mcp: nextMcpProviders,
	      web: nextWebProviders,
	      skills: nextSkillRuntime,
	      instructions: nextInstructionRuntime,
	      attachments: nextAttachmentStore,
	      memory: nextMemoryStore,
	      subagentsAvailable: nextSubagentConfig?.enabled === true,
	      imageGen: nextImageGenProviders,
	      speechGen: nextSpeechGenProviders,
	      musicGen: nextMusicGenProviders,
	      videoGen: nextVideoGenProviders,
	      computerUse: nextComputerUseProviders,
	      browserUse: nextBrowserUseProviders
	    })
	    // This is the final throwing preflight. No await occurs between this
	    // snapshot and publication, so live extension registrations cannot drift.
	    const stagedExtensionRegistry = extensionTools.stageRegistry(nextRegistry)
	    activeOptions = { ...nextOptions, harnessAccounts: core.activeOptions.harnessAccounts }
    core.activeOptions = activeOptions
	    modelProfiles = nextModelProfiles
	    providerModelProfiles = nextProviderModelProfiles
	    tokenEconomy = nextTokenEconomy
    core.modelProfiles = modelProfiles
    core.providerModelProfiles = providerModelProfiles
    modelConnections.invalidateSnapshotCache?.() // Registry projections derive capabilities from these profiles.
    core.tokenEconomy = tokenEconomy
	    refreshDelegatedProviderIds()
	    directModelClient.replace(nextModelClients)
	    approvalReviewModelClient.replace(nextApprovalReviewClients)
	    modelClient.replacePools(activeOptions.routePools ?? [])
	    modelClient.replaceFailoverGroups(activeOptions.providerFailover ?? [])
	    if (delegationRuntime && nextSubagentConfig) {
	      delegationRuntime.replaceConfig(nextSubagentConfig)
	    }
	    skillRuntime = nextSkillRuntime
	    instructionRuntime = nextInstructionRuntime
	    mcpProviders = nextMcpProviders
	    webProviders = nextWebProviders
	    attachmentStore = nextAttachmentStore
	    memoryStore = nextMemoryStore
            services.memoryFeedback = nextMemoryFeedback
	    imageGenProviders = nextImageGenProviders
	    speechGenProviders = nextSpeechGenProviders
	    musicGenProviders = nextMusicGenProviders
	    videoGenProviders = nextVideoGenProviders
	    computerUseProviders = nextComputerUseProviders
	    browserUseProviders = nextBrowserUseProviders
	    services.knowledgeBaseService.setOfficeExtractorDependencies({
	      ...(nextOfficeCliRunner ? { officeCli: nextOfficeCliRunner } : {})
	    })
	    resolvedHooks = nextResolvedHooks
	    baseToolProviders = nextBaseToolProviders
	    childRegistry = nextChildRegistry
	    registry = nextRegistry
	    extensionTools.publishStagedRegistry(stagedExtensionRegistry)
	    childToolHost.replaceRuntimeComponents({ registry: childRegistry, hooks: resolvedHooks })
	    toolHost.replaceRuntimeComponents({ registry, hooks: resolvedHooks })
	    // Hot config swaps rebuild the transport map wholesale: the router reads
	    // it live while the legacy provider-inference runtime stays in sync.
	    const nextHarnessRuntimes = buildHarnessRuntimes(nextDelegatedRuntime)
	    harnessRuntimeMap.replace(nextHarnessRuntimes)
	    sdkRuntime.replace(composeDelegatedTurnRuntimes(Object.values(nextHarnessRuntimes)))
	    turnService.updateRuntimeConfig({
	      defaultModel: activeOptions.model,
	      contextCompaction: activeOptions.contextCompaction,
	      model: timedModelClient,
	      maxConcurrentTurns: activeOptions.runtime?.turnLimits?.maxConcurrentTurns
	    })
	    extensionAgent.publishRuntimeConfig(nextExtensionAgentConfig)
	    extensionPreparations.clear()
	    threadService.updateRuntimeDefaults({
	      approvalPolicy: activeOptions.approvalPolicy,
	      sandboxMode: activeOptions.sandboxMode,
	      approvalReviewer: activeOptions.approvalReviewer ?? DEFAULT_APPROVAL_REVIEWER,
	      modelRequestCaptureEnabled: modelRequestCaptureDefaultEnabled(activeOptions)
	    })
	    reviewService.updateRuntimeConfig({
	      defaultModel: activeOptions.model,
	      models: activeOptions.models,
	      contextCompaction: activeOptions.contextCompaction,
	      tokenEconomy,
	      runtime: activeOptions.runtime,
	      reasoningEffort: activeOptions.roles?.codeReviewReasoningEffort,
	      roleModel: activeOptions.roles?.codeReviewModel,
	      roleProviderId: activeOptions.roles?.codeReviewProviderId,
	      roleAccountId: activeOptions.roles?.codeReviewAccountId
	    })
	    loopOptions = nextLoopOptions
	    loop = nextLoop
	    capabilities = nextCapabilities
    services.instructionRuntime = instructionRuntime
    services.mcpProviders = mcpProviders
    services.skillRuntime = skillRuntime
    services.attachmentStore = attachmentStore
    services.memoryStore = memoryStore
    services.webProviders = webProviders
    services.imageGenProviders = imageGenProviders
    services.speechGenProviders = speechGenProviders
    services.musicGenProviders = musicGenProviders
    services.videoGenProviders = videoGenProviders
    services.computerUseProviders = computerUseProviders
    services.browserUseProviders = browserUseProviders
    services.resolvedHooks = resolvedHooks
    services.baseToolProviders = baseToolProviders
    services.childRegistry = childRegistry
    registryComposition.registry = registry
    registryComposition.capabilities = capabilities
    agent.loopOptions = loopOptions
    agent.loop = loop
	    previousLoop.shutdownGoalResume()
	    previousLoop.shutdownInterruptedResume()
	    stagedGenerationCommitted = true
    if (activeOptions.capabilities?.memory.enabled === false) routineMemory.abort()
    else if (routineMemory.signal.aborted) routineMemory = new AbortController()
	    stagedBrowserUseBinding.commit()
	    if (graphChanged) {
	      await graphRuntime.reconfigureBackgroundServices().catch((error) => {
	        console.warn('[kun] Graph background-service reconcile failed after config apply:', error)
	      })
	    }
	    void mcpProviders.startBackgroundReconnect({
	      register: (provider) => {
	        try {
	          registry.registerProvider(provider)
	        } catch {
	          // ignore duplicate/colliding registration
	        }
	        try {
	          childRegistry.registerProvider(provider)
	        } catch {
	          // ignore duplicate/colliding registration
	        }
	      },
	      unregister: (providerId) => {
	        try {
	          registry.unregisterProvider(providerId)
	        } catch {
	          // ignore missing/colliding removal
	        }
	        try {
	          childRegistry.unregisterProvider(providerId)
	        } catch {
	          // ignore missing/colliding removal
	        }
	      },
	      replace: (provider) => {
	        try { registry.replaceProvider(provider) } catch { /* ignore missing/colliding replacement */ }
	        try { childRegistry.replaceProvider(provider) } catch { /* ignore missing/colliding replacement */ }
	      }
	    }).catch((error) => {
	      console.warn('[kun] MCP background reconnect failed after config apply:', error)
	    })
	    if (previousMcpProviders !== mcpProviders) void previousMcpProviders.close().catch(() => undefined)
	    return {
	      ok: true,
	      ...(Object.keys(rejectedSections).length ? { rejectedSections } : {})
	    }
	    } catch (error) {
	      if (stagedGenerationCommitted) {
	        console.warn('[kun] Runtime config post-commit reconciliation failed:', error)
	        return {
	          ok: true,
	          ...(Object.keys(rejectedSections).length ? { rejectedSections } : {})
	        }
	      }
	      return {
	        ok: false,
	        code: 'invalid_config',
	        message: error instanceof Error ? error.message : String(error)
	      }
	    } finally {
	      stagedBrowserUseBinding.rollback()
	      if (!stagedGenerationCommitted && nextMcpProviders !== mcpProviders) {
	        await nextMcpProviders.close().catch(() => undefined)
	      }
	    }
	  }
  return {
    applyConfig,
    withConfigLock,
    rebuildCapabilities,
    startedAt,
    get activeOptions() { return activeOptions },
    get routineMemorySignal() { return routineMemory.signal },
    get capabilities() { return capabilities },
    get registry() { return registry },
    get loopOptions() { return loopOptions },
    get loop() { return loop }
  }
}
import { roomResultProvider } from '../rooms/room-result-tools.js'
