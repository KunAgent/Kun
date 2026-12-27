import { QuotaCoordinator } from '../services/quota-coordinator.js'
import { nativeComposerSubscriptionProfile } from '../services/native-composer-subscription-quota.js'
import { ProductAnalyticsObserver } from '../analytics/observer.js'
import { join } from 'node:path'
import { RoomNotificationObserver } from '../rooms/room-notification-observer.js'
import { bindRoutineMemory, routineMemoryTurnObserver } from '../agents/routine-memory-runtime.js'
import { createProjectExplanation } from '../rooms/room-project-actions.js'
import { createWatchReasoner } from '../workbench-bridge/watch-reasoner.js'
import { hasManagerWork } from '../ade/worker-open-work.js'
import { GatewayMiddlewareHost } from './routes/gateway-middleware.js'
import { bindAgentCommitmentService } from '../agents/agent-commitment-tools.js'
import { bindAgentArtifactLibrary } from '../agents/agent-artifact-library.js'
import {
  KUN_SERVICE_VERSION,
  KUN_MANAGER_PROTOCOL_VERSION,
  shutdownAllLspSessions,
  DEFAULT_KUN_CAPABILITIES_CONFIG,
  DEFAULT_APPROVAL_REVIEWER,
  DEFAULT_MODEL_ENDPOINT_FORMAT,
  CURRENT_MANIFEST_VERSION,
  SUPPORTED_EXTENSION_API_VERSIONS
} from './runtime-factory-dependencies.js'
import type { createRuntimeExtensionComposition } from './runtime-composition-extensions.js'
import type { createRuntimeConfigController } from './runtime-composition-config.js'
import { bindRoomRuleStore } from '../rooms/room-rule-read-tool.js'
import { bindRoomPeerStore } from '../rooms/room-peer-tools.js'
import { bindImMessageService } from '../rooms/room-im-message-tool.js'
import { bindRoomAppAccess } from '../rooms/room-app-connection-tools.js'
import { bindAgentHandoffService } from '../agents/agent-handoff-tools.js'
import { bindAgentSetupDirectory } from '../agents/agent-setup-tools.js'
import { WorkbenchHarnessService } from '../workbench-bridge/harnesses.js'
import { bindWorkbenchBridge } from '../workbench-bridge/bridge.js'
import {
  persistRuntimeCapabilitySection,
  persistRuntimeSkillsConfig
} from './runtime-factory-config.js'
import {
  abandonMcpTransaction,
  beginMcpTransaction,
  endMcpTransaction,
  recoverPendingMcpTransaction
} from './runtime-mcp-transaction.js'
import { persistMcpServerChange, readMcpServerSnapshots } from './runtime-mcp-persist.js'
import { assertMcpLockHeld, mcpDataLockPath, withMcpLock } from './runtime-mcp-lock.js'
import { kunConfigPathForDataDir } from '../config/kun-config.js'
import { settleCleanupSteps } from './runtime-factory-cleanup.js'
import { shutdownRuntimeExecutionForHost } from './runtime-graph-lifecycle.js'
import { disposeProxyAgents } from '../adapters/model/proxy-fetch.js'
import type { ServerRuntime } from './runtime-factory-dependencies.js'
import { createAcpToolOutputReader } from '../services/acp-tool-output-reader.js'
import { AutopilotPhaseCompactor } from '../services/autopilot-phase-compactor.js'
import { mutateMcpServer } from './runtime-mcp-mutation.js'
import { createRuntimeRoomComposition } from './runtime-composition-rooms.js'
import { CodeWardrobeObserver } from '../rooms/code-wardrobe-observer.js'
import { beginOwnedProcessShutdown, shutdownOwnedProcesses } from '../process/owned-process.js'
import { ownedServiceManagerProcesses } from '../manager/owned-service-manager-session.js'
import { workbenchExecutionControl } from './runtime-workbench-execution.js'
import { loadExtensionAgentProviders } from './extension-agent-provider-loader.js'
import { TaskSuggestionLauncher } from '../delegation/task-suggestion-launcher.js'

export function createServerRuntimeComposition(
  extensions: Awaited<ReturnType<typeof createRuntimeExtensionComposition>>,
  config: ReturnType<typeof createRuntimeConfigController>
): ServerRuntime {
  const remoteCleanups = new Set<() => Promise<void>>()
  const { agent } = extensions
  const { registryComposition } = agent
  const { services } = registryComposition
  const { model } = services
  const { core } = model
  const {
    eventBus,
    eventStreamRegistry,
    stores,
    sessionStore,
    approvalGate,
    userInputGate,
    workspaceInspector,
    usageService,
    inflight,
    nowIso,
    allocateSeq,
    llmDebug,
    agentObservability,
    events,
    threadActivity,
    activityStore,
    activityFacts,
    taskWorkspaces,
    prefix,
    threadService,
    projectBoardService,
    topicBriefService,
    artifactStore,
    graphConfig,
    graphRuntime
  } = core
  const { dataDirLease } = core
  const {
    extensionProviderAccounts,
    extensionCredentials,
    extensionAccountAudit,
    extensionAccounts,
    extensionModelProviders,
    modelConnections,
    routeHealth,
    directModelClient,
    modelClient,
    routePoolTests,
    providerQuotaService,
    modelConnectionOAuth,
    officialProviderCli,
    officialProviderAuth,
    gatewayCredentials,
    gatewayUsage,
    gatewayBudget,
    stopExtensionModelListener
  } = model
  const {
    executionLeases,
    turnService,
    forwardThreadControl,
    forwardControlById,
    backgroundShellRuntime,
    toolCancellationService,
    supplyChainTrust,
    reviewService,
    backgroundMaintenance,
    prepareUsageCarryover,
    migrationService,
    migrationImportService,
    knowledgeBaseService
  } = services
  const { delegationRuntime } = registryComposition
  const {
    toolHost,
    extensionTools,
    canvasReceipts,
    kunToolBridge,
    activeRuntimeRuns,
    runAgentTurn,
    runReview,
    extensionAgent
  } = agent
  const {
    extensionPaths,
    extensionRegistry,
    extensionValidation,
    extensionPackageManager,
    extensionState,
    extensionConfiguration,
    extensionMediaHandles,
    extensionArtifacts,
    extensionJobDiagnostics,
    extensionJobs,
    extensionMediaJobs,
    extensionAudioAnalysisJobs,
    extensionMediaArchiveJobs,
    extensionViewSessions,
    extensionSecretReveals,
    extensionBroker,
    extensionManager,
    bundledSeedResults,
    extensionIndexClient
  } = extensions
  const { startedAt, rebuildCapabilities, applyConfig: applyConfigNow } = config
  // The desktop watchdog and attachment paths poll /v1/runtime/info; the
  // capability manifest is rebuilt at most every few seconds and immediately
  // after any config apply.
  let capabilitiesMemo: { at: number; value: ReturnType<typeof rebuildCapabilities> } | undefined
  const currentCapabilities = (): ReturnType<typeof rebuildCapabilities> => {
    const now = Date.now()
    if (capabilitiesMemo && now - capabilitiesMemo.at < 5_000) return capabilitiesMemo.value
    capabilitiesMemo = { at: now, value: rebuildCapabilities() }
    return capabilitiesMemo.value
  }
  const applyConfig: typeof applyConfigNow = async (request) => {
    try {
      return await applyConfigNow(request)
    } finally {
      capabilitiesMemo = undefined
    }
  }
  // Extension-declared Agents join the catalog once their
  // extension is enabled with `agents.register`; listing Agents refreshes them.
  services.harnesses.extensionAgents.setLoader(() =>
    loadExtensionAgentProviders({ registry: extensionRegistry, packageManager: extensionPackageManager }))
  void services.harnesses.extensionAgents.refresh()
  const roomComposition = createRuntimeRoomComposition({
    options: () => config.activeOptions,
    services: { threads: threadService, threadStore: stores.threadStore, eventBus,
      githubPatrolRead: model.githubApp?.service.readPatrol,
      explainProjectChoice: createProjectExplanation(modelClient),
      watchReasoner: createWatchReasoner(modelClient),
      watchEvents: events, watchAutopilot: async (id) => (await topicBriefService.get(id)).autopilot === true,
      watchWorkerBusy: (id, turnId) => hasManagerWork(services.adeStores, services.agentDispatchService, id, turnId),
      artifacts: artifactStore, modelCapabilities: core.modelCapabilities,
      memoryStore: services.memoryStore,
      routineMemoryPolicy: () => config.activeOptions.capabilities?.memory,
      routineMemorySignal: () => config.routineMemorySignal,
      turns: turnService, sessions: sessionStore, approvals: approvalGate, inputs: userInputGate,
      runTurn: runAgentTurn,
      workspaceProfile: async (presetId, workspace) => {
        const resolution = await agent.agentRoster.resolve(presetId, { lane: 'conversation', workspace, engineOverridden: true })
        return resolution.ok ? resolution.profile : undefined
      },
      peerModels: { client: modelClient, roles: () => config.activeOptions.roles },
      modelSnapshot: services.memoryModels.modelSnapshot,
      memoryExtraction: services.memoryModels.memoryExtraction,
      activeBackgroundTurns: () => backgroundShellRuntime.listSessions().filter(item => item.status === 'running')
        .map(item => ({ threadId: item.threadId, turnId: item.turnId })),
      backgroundExecutionActive: (threadId) => backgroundShellRuntime.listSessions(threadId).some((item) => item.status === 'running'),
      ...workbenchExecutionControl({ turns: turnService, threads: threadService, sessions: sessionStore,
        backgroundShells: backgroundShellRuntime, executionLeases }) }
  })
  const unbindRoutineMemory = bindRoutineMemory(roomComposition.rooms, [stores.threadStore, core.threadStore])
  events.addObserver(routineMemoryTurnObserver(core.threadStore))
  events.addObserver(new RoomNotificationObserver({ threadStore: stores.threadStore, store: roomComposition.rooms.deps.store }))
  // Code task turns roll wardrobe bottles too; Agent conversation turns are counted by their room runs.
  events.addObserver(new CodeWardrobeObserver({ threadStore: stores.threadStore, turns: turnService, store: roomComposition.rooms.deps.store }))
  events.addObserver(new ProductAnalyticsObserver({ store: roomComposition.rooms.deps.store, threads: stores.threadStore, turns: turnService }))
  bindAgentCommitmentService(core.threadStore, roomComposition.rooms.commitments)
  bindAgentArtifactLibrary(core.threadStore, roomComposition.rooms.artifactLibrary)
  bindRoomRuleStore(core.threadStore, roomComposition.rooms.service.store)
  // Tool providers bind to the lifecycle-fenced facade, while room admission
  // retains the backing store. Bind both identities to the same room scope.
  bindRoomPeerStore(core.threadStore, roomComposition.rooms.deps.store)
  bindImMessageService(core.threadStore, roomComposition.rooms.service)
  bindRoomAppAccess(core.threadStore, async (scopeId) => ({
    servers: (config.activeOptions.capabilities ?? DEFAULT_KUN_CAPABILITIES_CONFIG).mcp.servers,
    statuses: Object.fromEntries(services.mcpProviders.diagnostics.map((item) => [item.id, item.status])),
    gmail: await services.gmail.status(scopeId),
    github: await model.githubApp?.service.status(scopeId)
  }))
  bindAgentHandoffService(core.threadStore, roomComposition.rooms.handoffs)
  bindAgentSetupDirectory(core.threadStore, roomComposition.rooms.agents)
  // The tool registry holds the lifecycle-fenced facade, which is a different identity from the room runtime's store.
  bindWorkbenchBridge(core.threadStore, roomComposition.rooms.workbench)
  events.addObserver({ record: (event) => {
    if (event.kind === 'agent_dispatch_intent' && event.dispatchIntent.kind === 'workbench') roomComposition.rooms.workbench.wake()
  } })
  services.taskSuggestionService.attach(new TaskSuggestionLauncher({
    threads: threadService, turns: turnService, taskWorkspaces, roster: agent.agentRoster }))
  events.addObserver({ record: (event) => services.taskSuggestionService.observe(event) })
  const autopilotCompactor = new AutopilotPhaseCompactor({
    topicBriefs: topicBriefService,
    threads: stores.threadStore,
    sessionStore,
    turns: turnService,
    contextWindowForModel: (modelId, providerId) => core.modelCapabilities(modelId ?? config.activeOptions.model, providerId).contextWindowTokens
  })
  events.addObserver({ record: (event) => autopilotCompactor.observe(event) })
  roomComposition.rooms.workbench.attach({ taskWorkspaces, projectBoard: projectBoardService, agentDispatch: services.agentDispatchService,
    harnesses: new WorkbenchHarnessService({ catalog: services.harnesses.catalog, detector: services.harnesses.detector, readiness: services.harnesses.readiness,
      runtimes: agent.harnessRuntimeMap, router: agent.harnessRouter,
      probedModels: (definition) => services.harnesses.probedModels(definition),
      probeModels: (definition) => services.harnesses.probeModelsInBackground(definition),
      snapshot: () => modelConnections.snapshot(), accountSnapshot: () => modelConnections.harnessAccounts.snapshot(),
      defaultModel: () => roomComposition.rooms.deps.model() }) })
  const quotaCoordinator = new QuotaCoordinator(join(config.activeOptions.dataDir, 'quota-monitor.json'),
    id => threadService.getMetadata(id), (target, workspaceRoot) => providerQuotaService.recoverySource(target, async id => {
      const definition = services.harnesses.catalog.get(id)
      if (!definition?.credentialModes.includes('native-login')) return undefined
      return nativeComposerSubscriptionProfile({ definition, workspaceRoot, resolveSecretEnv: services.harnesses.resolveSecretEnv })
    }))
  turnService.setQuotaCoordinator(quotaCoordinator)
  events.addObserver(quotaCoordinator)
  return {
    quotaCoordinator,
    readAcpToolOutput: createAcpToolOutputReader(threadService, sessionStore, core.delegatedSessions.store),
    threadService,
    gmail: services.gmail,
    githubApp: model.githubApp?.service,
    gmailDataPolicy: model.gmailDataPolicy,
    gmailLocalModel: model.gmailLocalModel,
    agentDispatchService: services.agentDispatchService,
    taskSuggestionService: services.taskSuggestionService,
    agentRoster: agent.agentRoster,
    historyReferences: core.historyReferences,
    agentHistory: {
      directory: core.acpSessionManager.directory,
      peek: async (id: string) => await core.delegatedSessions.store.peek?.(id) ?? null
    },
    rooms: roomComposition.rooms,
    projectBoardService,
    topicBriefService,
    genUi: { store: core.genUiStore },
    mcpApps: () => services.mcpProviders.apps,
    turnService,
    threadStore: stores.threadStore,
    toolCancellationService,
    reviewService,
    usageService,
    eventBus,
    sessionStore,
    events,
    threadActivity,
    activityStore,
    activityFacts,
    activityHibernation: agent.activityHibernation,
    taskWorkspaces,
    attribution: services.attribution,
    changeRequests: services.changeRequests,
    eventStreamRegistry,
    llmDebug,
    canvasReceipts,
    kunToolBridge,
    harnessTokens: services.harnesses.tokens,
    ade: {
      stores: services.adeStores,
      workerCallbacks: services.workerCallbacks,
      terminalAgents: services.terminalAgents,
      hookWriter: services.hookWriter,
      manager: agent.managerRuntime,
      deliverer: agent.dispatchDeliverer,
      noticeCoordinator: agent.workerNoticeCoordinator,
      races: agent.raceDeps
    },
    liveCounters: () => ({
      inflight: inflight.size(),
      activeCaptures: llmDebug?.activeCaptureCount ?? 0
    }),
    setManagerHeartbeatAuthority: (state) => executionLeases?.setRuntimeAuthority(state),
    startBackgroundMaintenance: () => {
      backgroundMaintenance.start()
      quotaCoordinator.start()
      roomComposition.start()
      void services.agentDispatchService.start().catch((error) => console.warn('[kun] Agent dispatch startup failed:', error))
      void services.taskSuggestionService.start().catch((error) => console.warn('[kun] Task suggestion startup failed:', error))
    },
    prepareForRequests: async () => {
      await prepareUsageCarryover()
      await quotaCoordinator.restore()
      // Interrupted ask_manager waiters can never resolve after a restart;
      // mark their persisted questions timed out before serving requests.
      await services.workerCallbacks.reconcileAllTeams().catch(() => undefined)
      // Terminal-agent units whose exit reports were lost with the last
      // session come back as restoredUnconfirmed rows.
      await services.terminalAgents.restore().catch(() => undefined)
      // Re-resolve dispatches stuck in delivering/uncertain before the crash
      //: found turns are adopted; missing ones redeliver idempotently.
      await agent.managerRuntime.reconcileOnStartup().catch((error) => {
        console.warn('[kun] ade dispatch reconciliation failed:', error)
      })
      // Restart replay: notices still unacknowledged after the last
      // run get one merged wake-up per manager thread.
      await agent.workerNoticeCoordinator.replayPending().catch((error) => {
        console.warn('[kun] ade worker-notice replay failed:', error)
      })
    },
    inspectThreadStore: () => services.threadStoreGuardian.run(),
    sessionGuardian: services.sessionGuardian,
    threadSnapshots: services.threadSnapshots,
    approvalGate,
	    userInputGate,
	    workspaceInspector,
	    toolHost,
	    get attachmentStore() {
	      return services.attachmentStore
	    },
	    get memoryStore() {
	      return services.memoryStore
	    },
	    get memoryFeedback() {
	      return services.memoryFeedback
	    },
	    memoryDistillation: services.memoryDistillation,
	    migrationService,
	    migrationImportService,
	    knowledgeBaseService,
	    get delegationRuntime() {
	      return delegationRuntime
	    },
	    graph: {
	      control: graphRuntime.control,
	      store: graphRuntime.store,
	      drafts: graphRuntime.drafts,
	      config: graphConfig,
	      scheduler: graphRuntime.scheduler,
	      supervisor: graphRuntime.supervisor,
	      mailbox: graphRuntime.mailbox,
	      writes: graphRuntime.writes,
	      recovery: graphRuntime.recovery,
	      registry: graphRuntime.registry,
	      learning: graphRuntime.learning,
	      references: graphRuntime.references,
	      artifacts: artifactStore
	    },
	    backgroundShellRuntime,
	    supplyChainTrust,
	    extensionPlatform: {
	      paths: extensionPaths,
	      registry: extensionRegistry,
	      packageManager: extensionPackageManager,
	      manager: extensionManager,
	      indexClient: extensionIndexClient,
	      validation: extensionValidation,
	      broker: extensionBroker,
	      agent: extensionAgent,
	      tools: extensionTools,
	      modelProviders: extensionModelProviders,
	      providerAccounts: extensionProviderAccounts,
	      accounts: extensionAccounts,
	      credentials: extensionCredentials,
	      state: extensionState,
	      configuration: extensionConfiguration,
	      mediaHandles: extensionMediaHandles,
	      artifacts: extensionArtifacts,
	      viewSessions: extensionViewSessions,
	      secretReveals: extensionSecretReveals,
	      jobs: extensionJobs,
	      bundledSeedResults
	    },
	    harnesses: services.harnesses,
	    providerConfigs: () => config.activeOptions.providers ?? {},
	    modelClient: model.gmailDataPolicy,
	    directModelClient,
	    modelGateway: {
	      requiresAdminToken: () => config.activeOptions.localModelGateway?.enabled === true ||
            gatewayCredentials.hasActiveCredentials() || gatewayCredentials.listClients().length > 0,
	      enabled: () => config.activeOptions.localModelGateway?.enabled === true && gatewayCredentials.hasActiveCredentials(),
      exposeProviderModels: () => config.activeOptions.localModelGateway?.exposeProviderModels === true,
	      pools: () => modelClient.routePools(),
	      configuredPools: () => modelClient.configuredPools(),
          previewOrder: (pool, targets) => modelClient.previewOrder(pool, targets),
	      health: routeHealth,
	      tests: routePoolTests,
	      credentials: gatewayCredentials,
          budget: gatewayBudget,
	      usage: gatewayUsage,
	      modelCapabilities: core.modelCapabilities,
	      extensionExports: () => config.activeOptions.localModelGateway?.extensionExports ?? [],
	      experimentalSubscriptionExports: () => config.activeOptions.localModelGateway?.experimentalSubscriptionExports ?? [],
	      advertiseDiscovery: () => config.activeOptions.localModelGateway?.advertiseDiscovery !== false,
	      middleware: new GatewayMiddlewareHost(join(config.activeOptions.dataDir, 'gateway-middleware'),
	        () => config.activeOptions.localModelGateway?.middleware ?? [])
	    },
	    modelConnections,
	    harnessAccounts: modelConnections.harnessAccounts,
	    modelConnectionOAuth,
	    officialProviderCli,
	    officialProviderAuth,
	    providerQuotaService,
	    get defaultModel() {
	      return config.activeOptions.model
	    },
	    get roles() {
	      return config.activeOptions.roles
	    },
	    immutablePrefix: prefix,
    runTurn(threadId, turnId) {
      return runAgentTurn(threadId, turnId)
    },
    queuedTurnDispatcher: agent.queuedTurnDispatcher,
    resumeInterruptedGoals(sources) {
      return agent.loop.resumeInterruptedGoals(sources)
    },
    resumeInterruptedTurns(sources, childRecoveryCandidates) {
      return agent.loop.resumeInterruptedTurns(sources, childRecoveryCandidates)
    },
    runReview(input) {
      return runReview(input)
	    },
	    runtimeToken: config.activeOptions.runtimeToken,
        remoteProtectedPaths: [config.activeOptions.dataDir,
          ...(config.activeOptions.configPath ? [config.activeOptions.configPath] : []),
          ...(core.options.serviceManager ? [core.options.serviceManager.discovery.settingsPath] : [])],
	    insecure: config.activeOptions.insecure,
	    ...(core.options.serviceManager
	      ? { managerProtocolVersion: KUN_MANAGER_PROTOCOL_VERSION }
	      : {}),
	    ...(forwardThreadControl ? { forwardThreadControl } : {}),
	    ...(forwardControlById ? { forwardControlById } : {}),
	    allocateSeq,
	    nowIso,
	    applyConfig,
	    activeTurnCount: () => activeRuntimeRuns.size,
	    info: () => {
	      const memory = process.memoryUsage()
	      const peakRssBytes = Math.max(memory.rss, process.resourceUsage().maxRSS * 1024)
	      return {
	        instanceId: config.activeOptions.instanceId ?? 'embedded',
	        serviceVersion: KUN_SERVICE_VERSION,
	        ...(config.activeOptions.buildId ? { buildId: config.activeOptions.buildId } : {}),
	        launchMode: config.activeOptions.launchMode ?? 'foreground',
	        host: config.activeOptions.host,
	        port: config.activeOptions.port,
	        configPath: config.activeOptions.configPath,
	        dataDir: config.activeOptions.dataDir,
	        model: config.activeOptions.model,
	        endpointFormat: config.activeOptions.endpointFormat ?? DEFAULT_MODEL_ENDPOINT_FORMAT,
	        approvalPolicy: config.activeOptions.approvalPolicy,
	        sandboxMode: config.activeOptions.sandboxMode,
	        approvalReviewer:
	          config.activeOptions.approvalReviewer ?? DEFAULT_APPROVAL_REVIEWER,
	        tokenEconomyMode: config.activeOptions.tokenEconomyMode,
	        insecure: config.activeOptions.insecure,
        startedAt,
        pid: process.pid,
        memoryUsage: {
          rssBytes: memory.rss,
          peakRssBytes,
          heapUsedBytes: memory.heapUsed,
          heapTotalBytes: memory.heapTotal,
          externalBytes: memory.external
        },
        capabilities: currentCapabilities(),
	        extensions: {
	          enabled: true,
	          apiVersions: [...SUPPORTED_EXTENSION_API_VERSIONS],
	          manifestVersions: [CURRENT_MANIFEST_VERSION],
	          packageRoot: extensionPaths.packageRoot,
	          dataRoot: extensionPaths.dataRoot
	        }
      }
    },
	    toolDiagnostics: async () => ({
	      providers: config.registry.diagnostics(),
	      mcpServers: services.mcpProviders.diagnostics,
      mcpOAuth: services.mcpProviders.oauth,
      mcpSearch: services.mcpProviders.search,
	      webProviders: services.webProviders.diagnostics,
      skills: services.skillRuntime.diagnostics(),
      instructions: services.instructionRuntime.diagnostics(),
      attachments: services.attachmentStore
        ? await services.attachmentStore.diagnostics()
        : { enabled: false, rootDir: '', count: 0, totalBytes: 0 },
      memory: services.memoryStore
        ? await services.memoryStore.diagnostics()
        : { enabled: false, rootDir: '', activeCount: 0, tombstoneCount: 0, lastInjectedIds: [] },
      imageGen: services.imageGenProviders.diagnostics,
      speechGen: services.speechGenProviders.diagnostics,
      musicGen: services.musicGenProviders.diagnostics,
	      videoGen: services.videoGenProviders.diagnostics,
	      extensions: {
	        tools: extensionTools.list(),
	        providers: [...extensionModelProviders.clientMap().keys()].sort(),
	        providerDiagnostics: extensionModelProviders.diagnostics(),
	        hosts: await extensionManager.listDiagnostics(),
	        jobs: {
	          activeCount: extensionJobs.activeCount,
	          subscriptionCount: extensionJobs.subscriptionCount,
	          recent: extensionJobDiagnostics.map((diagnostic) => ({ ...diagnostic }))
	        }
	      }
	    }),
    mcpOAuth: async () => services.mcpProviders.oauth,
    clearMcpOAuth: async (serverId) => services.mcpProviders.clearOAuthCredentials(serverId),
    authorizeMcpOAuth: async (serverId) => services.mcpProviders.authorizeOAuth(serverId),
    mcpConfig: () => structuredClone(
      (config.activeOptions.capabilities ?? DEFAULT_KUN_CAPABILITIES_CONFIG).mcp
    ),
    setMcpServer: async (serverId, mutation) => {
      const dataDir = config.activeOptions.dataDir
      const lockPath = mcpDataLockPath(dataDir)
      // The data lock serializes this mutation against GUI synchronization and
      // startup recovery, so a stale GUI snapshot can never be committed over
      // a transaction that already finished here.
      return withMcpLock(lockPath, async (lockOwner) => config.withConfigLock(async (apply) => {
        const sharedMcpConfigPath = config.activeOptions.sharedMcpConfigPath
        // Finish an interrupted mutation before reading the state it left.
        const recovered = await recoverPendingMcpTransaction({
          dataDir,
          configPath: config.activeOptions.configPath ?? kunConfigPathForDataDir(dataDir),
          sharedMcpConfigPath
        })
        const currentOptions = config.activeOptions.capabilities ?? DEFAULT_KUN_CAPABILITIES_CONFIG
        const servers = { ...currentOptions.mcp.servers }
        for (const id of recovered.serverIds) {
          const server = servers[id]
          if (server && server.enabled !== false) servers[id] = { ...server, enabled: false }
        }
        const mcp = recovered.serverIds.length
          ? { ...currentOptions.mcp, servers }
          : currentOptions.mcp
        if (recovered.serverIds.length > 0) {
          const result = await apply({ capabilities: { ...currentOptions, mcp } })
          capabilitiesMemo = undefined
          if (!result.ok) {
            throw new Error(`interrupted MCP mutation could not be rolled back: ${result.message}`)
          }
        }
        return mutateMcpServer({
          mcp, serverId, mutation,
          apply: async (next) => {
            try { return await apply({ capabilities: { ...currentOptions, mcp: next } }) }
            finally { capabilitiesMemo = undefined }
          },
          readExpected: (id) => readMcpServerSnapshots(dataDir, sharedMcpConfigPath, id),
          persist: (target, stage) => persistMcpServerChange({
            dataDir, sharedMcpConfigPath, target, ...stage
          }),
          fence: () => assertMcpLockHeld(lockPath, lockOwner),
          transaction: {
            begin: (ids) => beginMcpTransaction(dataDir, ids),
            end: (txnId) => endMcpTransaction(dataDir, txnId),
            abandon: (txnId) => abandonMcpTransaction(dataDir, txnId)
          }
        })
      }))
    },
    skills: (workspace) => workspace
      ? services.skillRuntime.diagnosticsForWorkspace(workspace)
      : services.skillRuntime.diagnostics(),
    refreshSkills: async () => services.skillRuntime.refresh(),
    setSkillsEnabled: async (enabled) => config.withConfigLock(async (apply) => {
      const capabilities = config.activeOptions.capabilities ?? DEFAULT_KUN_CAPABILITIES_CONFIG
      const result = await apply({
        capabilities: {
          ...capabilities,
          skills: { ...capabilities.skills, enabled }
        }
      }).finally(() => { capabilitiesMemo = undefined })
      if (result.ok) {
        await persistRuntimeSkillsConfig(
          config.activeOptions.dataDir,
          (config.activeOptions.capabilities ?? DEFAULT_KUN_CAPABILITIES_CONFIG).skills
        )
      }
      return result
    }),
    setLocalCapabilityEnabled: async (id, enabled) => config.withConfigLock(async (apply) => {
      const capabilities = config.activeOptions.capabilities ?? DEFAULT_KUN_CAPABILITIES_CONFIG
      const result = await apply({
        capabilities: {
          ...capabilities,
          [id]: { ...capabilities[id], enabled }
        }
      }).finally(() => { capabilitiesMemo = undefined })
      if (result.ok) {
        await persistRuntimeCapabilitySection(
          config.activeOptions.dataDir,
          id,
          (config.activeOptions.capabilities ?? DEFAULT_KUN_CAPABILITIES_CONFIG)[id]
        )
      }
      return result
    }),
    registerRemoteCleanup(cleanup) { remoteCleanups.add(cleanup) },
    shutdown: async () => {
      beginOwnedProcessShutdown()
      await settleCleanupSteps([
        () => quotaCoordinator.shutdown(),
        () => core.historyReferences.stopProjectWatch(),
        () => services.harnesses.acpModels.dispose(),
        async () => {
          await shutdownRuntimeExecutionForHost({
            prepare: async () => {
              eventStreamRegistry.closeAll()
              await Promise.allSettled([...remoteCleanups].map((cleanup) => cleanup()))
              remoteCleanups.clear()
              await services.agentDispatchService.stop()
              services.taskSuggestionService.stop()
              unbindRoutineMemory()
              await roomComposition.close()
              agent.shuttingDown = true
              await agent.queuedTurnDispatcher.dispose()
              backgroundMaintenance.stop()
              modelConnectionOAuth.close()
              eventStreamRegistry.closeAll()
              agent.loop.shutdownGoalResume()
              agent.loop.shutdownInterruptedResume()
              await turnService.closeAdmissionForShutdown()
            },
            graphRuntime,
            turnService,
            activeRuntimeRuns,
            shutdownLeases: async () => { await executionLeases?.shutdown() }
          })
        },
        () => { agent.activityHibernation.stop() },
        async () => { await services.memoryDistillation.shutdown() },
        () => services.harnesses.updates.dispose(),
        () => services.harnesses.modelCatalogs.flush(),
        () => backgroundShellRuntime.shutdown(),
        () => extensionJobs.handleRuntimeShutdown(),
        () => { extensionMediaJobs.dispose() },
        () => { extensionAudioAnalysisJobs.dispose() },
        () => { extensionMediaArchiveJobs.dispose() },
        () => { stopExtensionModelListener() },
        () => { extensionViewSessions.disposeAll() },
        () => extensionManager.shutdown(),
        () => extensionBroker.dispose(),
        () => { extensionSecretReveals.dispose() },
        () => extensionAccountAudit.flush(),
        () => { extensionTools.disposeAll() },
        () => extensionModelProviders.disposeAll(),
        () => shutdownAllLspSessions(),
        () => services.mcpProviders.close(),
        () => services.gmail.dispose(),
        () => model.githubApp?.service.dispose(),
        () => model.xGrok.dispose(),
        () => model.gmailLocalModel?.dispose(),
        () => migrationService.shutdown(),
        () => migrationImportService.shutdown(),
        () => routeHealth.flush(),
        () => shutdownOwnedProcesses({ graceMs: 500, timeoutMs: 3000, exclude: ownedServiceManagerProcesses() }),
        async () => { await llmDebug?.shutdown() },
        async () => { await agentObservability?.shutdown() },
        async () => { await stores.shutdown?.() },
        async () => { await dataDirLease?.release() },
        () => { disposeProxyAgents() }
      ])
    }
  }
}
