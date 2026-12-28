import { HostBridgeBrowserController } from '../adapters/browser-use/browser-controller.js'
import { workerCapacity } from '../ade/team-execution-policy.js'
import { configuredHarnessModel } from '../harness/harness-route-resolution.js'
import { freezeHarnessGatewayAliases } from '../harness/gateway-alias-binding.js'
import { QueuedTurnDispatcher } from './queued-turn-dispatcher.js'
import { createExecutionTaskTurnSettledHook } from './execution-task-turn-settlement.js'
import {
  composeDelegatedTurnRuntimes,
  ReplaceableDelegatedTurnRuntime,
  LocalToolHost,
  ExtensionToolRegistry,
  DEFAULT_APPROVAL_REVIEWER,
  AgentLoop,
  type AgentLoopOptions,
  type TurnRunOutcome,
  type ToolHostContext,
  createGraphRuntimeStartOptions,
  waitForWorkspaceCheckpoint,
  ExtensionAgentProfileRegistry,
  ExtensionAgentService
} from './runtime-factory-dependencies.js'
import type { createRuntimeRegistry } from './runtime-composition-registry.js'
import { extensionAgentRunOptionsForOptions } from './runtime-factory-model.js'
import {
  buildMainDelegatedRuntime as buildDelegatedRuntimeMap,
  type MainDelegatedRuntimeInput
} from './runtime-composition-delegated.js'
import { resumeInterruptedGraphPlanning } from './runtime-graph-lifecycle.js'
import { CanvasReceiptRegistry } from '../services/canvas-receipt-registry.js'
import { buildHarnessRuntimes } from '../harness/build-harness-runtimes.js'
import { HarnessRouter, HarnessRuntimeMap } from '../harness/harness-router.js'
import { createKunToolBridgeHost } from '../harness/kun-tool-bridge-host.js'
import { CHART_TOOL_NAME } from '../adapters/tool/chart-tool-provider.js'
import { COMPONENT_DESIGN_TOOL_NAME } from '../adapters/tool/component-design-tool-provider.js'
import { CONVERSATION_VISUALIZATION_TOOL_NAME } from '../adapters/tool/conversation-visualization-tool-provider.js'
import { DESIGN_OPEN_TOOL_NAME } from '../adapters/tool/design-open-tool.js'
import { DIAGRAM_VISUALIZATION_TOOL_NAME } from '../adapters/tool/diagram-visualization-tool-provider.js'
import { FAST_CONTEXT_TOOL_NAME } from '../adapters/tool/fast-context-tool-provider.js'
import { REPORT_OPEN_TOOL_NAME } from '../adapters/tool/report-open-tool.js'
import { FileTeamStore } from '../ade/team-store.js'
import { handleAdeThreadDeleted } from '../ade/team-lifecycle.js'
import { DispatchDeliverer } from '../ade/dispatch-deliverer.js'
import { WorkerNoticeCoordinator } from '../ade/worker-notice-coordinator.js'
import {
  createActivityHibernation,
  createCapabilitiesForRoute,
  createManagerRuntime,
  createProviderPoolAccess,
  registerAdeManagerTooling
} from './runtime-composition-manager.js'
import { createGraphHarnessSummary } from '../ade/graph-harness-summary.js'
import { createAdeManagerContext } from '../ade/manager-context.js'
import { setDispatchPreferenceSource, setTopicBriefGuidanceSource } from '../ade/dispatch-guidance.js'
import { createTaskSuggestionContext } from '../delegation/task-suggestion-context.js'
import { createTaskSuggestionToolProvider } from '../adapters/tool/task-suggestion-tool-provider.js'
import { createRuntimeAgentRoster } from './runtime-composition-roster.js'
import { createDelegationContext } from '../delegation/delegation-context.js'
import { createLearnedRosterProfiles } from '../graph/graph-learned-roster.js'
import { createAgentDispatchToolProvider } from '../adapters/tool/agent-dispatch-tool-provider.js'
import { createQuotaSnapshot } from '../ade/quota-snapshot.js'
import { FileDelegationStore } from './runtime-factory-dependencies.js'
import { join } from 'node:path'

export async function createRuntimeAgentComposition(
  registryComposition: ReturnType<typeof createRuntimeRegistry>
) {
  const { services } = registryComposition
  const { model } = services
  const { core } = model
  const {
    eventBus,
    sessionStore,
    threadStore,
    approvalGate,
    userInputGate,
    usageService,
    inflight,
    toolCancellation,
    steering,
    compactor,
    ids,
    nowIso,
    llmDebug,
    events,
    prefix,
    delegatedSessions,
    threadService,
    artifactStore,
    graphConfig,
    graphRuntime,
    modelCapabilities,
    delegatedContextProfile
  } = core
  const {
    agentSdkProviderIds,
    resolveLegacyRequestCredentials,
    approvalReviewService,
    timedModelClient,
    modelConnections
  } = model
  const {
    turnService,
    backgroundShellRuntime,
    reviewService,
    defaultIsAgentSdk,
    defaultIsAntigravity
  } = services
  const { delegationRuntime } = registryComposition
  let prepareExtensionContributions: ((context?: ToolHostContext) => Promise<void>) | undefined
  const toolHost = new LocalToolHost({
    threadStore,
    registry: registryComposition.registry,
    readTracker: true,
    prepare: (context) => prepareExtensionContributions?.(context),
    ...(services.executionLeases ? { leaseAuthority: services.executionLeases } : {}),
    ...(services.resolvedHooks.length ? { hooks: services.resolvedHooks } : {})
  })
  const extensionTools = new ExtensionToolRegistry({ registry: registryComposition.registry })
  // Keep retrying MCP servers that lost the fast startup connect race so a slow
  // npx cold start eventually shows up as connected instead of staying "error"
  // until the next runtime restart (issue #342). Both registries advertise the
  // MCP providers, so a late connection must be registered into each.
  void services.mcpProviders.startBackgroundReconnect({
    register: (provider) => {
      try {
        registryComposition.registry.registerProvider(provider)
      } catch {
        // ignore duplicate/colliding registration
      }
      try {
        services.childRegistry.registerProvider(provider)
      } catch {
        // ignore duplicate/colliding registration
      }
    },
    unregister: (providerId) => {
      try {
        registryComposition.registry.unregisterProvider(providerId)
      } catch {
        // ignore missing/colliding removal
      }
      try {
        services.childRegistry.unregisterProvider(providerId)
      } catch {
        // ignore missing/colliding removal
      }
    },
    replace: (provider) => {
      try {
        registryComposition.registry.replaceProvider(provider)
      } catch {
        // ignore missing/colliding replacement
      }
      try {
        services.childRegistry.replaceProvider(provider)
      } catch {
        // ignore missing/colliding replacement
      }
    }
  })
  // Provider-native subscription engines own whole turns and share the same
  // narrow delegated runtime boundary; keep them alive even with an empty
  // provider set so /connect can add an account without a TUI runtime restart.
  const canvasReceipts = new CanvasReceiptRegistry({ turns: turnService, events, nowIso })
  // Provider pool access shared by gateway env, worker-route validation, and
  // harness_list: kind + advertised models per connection.
  const providerPool = createProviderPoolAccess(modelConnections)
  // Route-level bridge host for the Kun Tools MCP server:
  // same execution authority as the SDK adapters with main-scope defaults.
  const kunToolBridge = createKunToolBridgeHost({
    workspaceRootsForTurn: (threadId, turnId) => services.kunToolsMcp.workspaceRootsForTurn(threadId, turnId),
    threadStore,
    sessionStore,
    registry: registryComposition.registry,
    toolHost,
    turns: turnService,
    events,
    ids,
    receipts: canvasReceipts,
    userInputGate,
    approvalGate,
    approvalReview: approvalReviewService,
    skillRuntime: services.skillRuntime,
    defaultApprovalPolicy: core.activeOptions.approvalPolicy,
    defaultSandboxMode: core.activeOptions.sandboxMode,
    defaultApprovalReviewer: core.activeOptions.approvalReviewer ?? DEFAULT_APPROVAL_REVIEWER,
    callIdPrefix: 'mcp',
    // ACP and Codex transcripts only carry their own MCP call items; record
    // Kun's card/visual tool results and MCP App / Gen UI sidebands so GUI cards and panels still open.
    recordResultItemTools: new Set([
      FAST_CONTEXT_TOOL_NAME,
      DESIGN_OPEN_TOOL_NAME,
      COMPONENT_DESIGN_TOOL_NAME,
      REPORT_OPEN_TOOL_NAME,
      CHART_TOOL_NAME,
      DIAGRAM_VISUALIZATION_TOOL_NAME,
      CONVERSATION_VISUALIZATION_TOOL_NAME
    ]),
    recordAppSurfaceResultItems: true,
    nowIso
  })
  // dep assembly extracted to runtime-composition-delegated.ts for the
  // line-count gate; the wrapper keeps the existing (input) signature for the
  // two local call sites and the runtime-composition-config.ts re-export.
  const buildMainDelegatedRuntime = (input: MainDelegatedRuntimeInput) =>
    buildDelegatedRuntimeMap(input, {
      services,
      canvasReceipts,
      toolHost,
      providerPool,
      graphHarnessSummary,
      // Main desktop ACP uses the real per-turn tool bridge and live bus, so a
      // canvas receipt is observed as soon as the MCP call lands.
      designDelivery: { bridge: kunToolBridge, events: eventBus }
    })

  const adeTeamStore = new FileTeamStore(core.activeOptions.dataDir, nowIso)
  // The main turn abort signal already reaches foreground children; detached
  // children and background shells keep independent lifetimes, so a destructive
  // thread delete cancels them before the lifecycle fence drains the thread dir.
  core.stopThreadAuxiliaryWork = async (threadId, metadata) => {
    delegationRuntime?.abortDetachedChildrenForThread(threadId)
    await Promise.all([
      graphRuntime.cancelThreadRuns(threadId),
      backgroundShellRuntime.stopThread(threadId).catch(() => 0),
      delegationRuntime?.cleanupThreadDeletion(
        threadId,
        (childId) => threadService.delete(childId)
      ),
      // ADE cascade: deleting a manager removes its team directory and
      // worker grants; deleting a worker marks its team record released.
      (async () => {
        const deleted = metadata !== undefined
          ? metadata
          : await threadService.getMetadata(threadId).catch(() => null)
        await handleAdeThreadDeleted({
          thread: deleted,
          teams: adeTeamStore,
          revokeThreadGrants: (id) => services.harnesses.tokens.revokeThread(id),
          nowIso,
          onManagerDeleted: (id) => workerNoticeCoordinator.clearManager(id)
        })
      })(),
      core.topicBriefService.delete(threadId).catch(() => undefined)
    ])
  }
  // Graph planning harness menu: shared by the native loop and the
  // delegated runtimes so the planner sees the same routing menu.
  const graphHarnessSummary = createGraphHarnessSummary({
    readiness: services.harnesses.readiness,
    catalog: services.harnesses.catalog,
    detector: services.harnesses.detector,
    quota: createQuotaSnapshot({ list: () => model.providerQuotaService.list() })
  })
  // manager turns get delegation contract + team state + harness menu.
  const adeManagerContext = createAdeManagerContext({
    ...services.adeStores,
    capacity: (threadId) => workerCapacity({ threads: threadStore, teams: services.adeStores.teams,
      teamLimits: () => core.activeOptions.ade?.limits }, threadId),
    language: () => Intl.DateTimeFormat().resolvedOptions().locale,
    harnessSummary: graphHarnessSummary,
    canStartNewWork: () => core.activeOptions.capabilities?.subagents?.enabled !== false,
    dispatchIntents: services.agentDispatchService,
    topicBriefs: core.topicBriefService,
    // Read per step: the Settings window and the Collaboration panel apply it without a restart.
    dispatchPreference: () => core.activeOptions.ade?.dispatch?.preferencePrompt
  })
  setDispatchPreferenceSource(() => core.activeOptions.ade?.dispatch?.preferencePrompt)
  setTopicBriefGuidanceSource((threadId) => core.topicBriefService.peekCached(threadId))
  core.projectBoardService.attachDispatchSources({
    dispatchIntents: services.agentDispatchService,
    dispatches: services.adeStores.dispatches,
    questions: services.adeStores.questions,
    taskWorkspaces: core.taskWorkspaces
  })
  const harnessRuntimeMap = new HarnessRuntimeMap(
    buildHarnessRuntimes(
      buildMainDelegatedRuntime({
        options: core.activeOptions,
        registry: registryComposition.registry,
        skillRuntime: services.skillRuntime,
        instructionRuntime: services.instructionRuntime,
        attachmentStore: services.attachmentStore,
        memoryStore: services.memoryStore,
        memoryFeedback: services.memoryFeedback,
        taskWorkspaces: core.taskWorkspaces
      })
    )
  )
  // One roster for delegate_task, workers, Graph tasks and conversation members.
  const agentRoster = createRuntimeAgentRoster({
    options: () => core.activeOptions,
    harnesses: services.harnesses,
    harnessRuntimeMap,
    learned: createLearnedRosterProfiles(graphRuntime.registry)
  })
  delegationRuntime?.attachRoster(agentRoster)
  // Legacy provider-inference view kept in sync with the router's map so the
  // disabled-router path behaves exactly as before.
  const sdkRuntime = new ReplaceableDelegatedTurnRuntime(
    composeDelegatedTurnRuntimes(Object.values(harnessRuntimeMap.get()))
  )
  const harnessRouter = new HarnessRouter({
    enabled: () => core.activeOptions.ade?.harnessRouter !== false,
    catalog: services.harnesses.catalog,
    readiness: services.harnesses.readiness,
    runtimes: () => harnessRuntimeMap.get(),
    providerKinds: services.providerKinds,
    defaultModel: () => core.activeOptions.model,
    accountModel: (id, source, mode) => configuredHarnessModel(core.activeOptions, id, source, mode),
    status: (id) => {
      const cached = services.harnesses.detector.cachedStatus(id)
      if (!cached) void services.harnesses.detector.status(id).catch(() => undefined)
      return cached
    },
    allowUnattendedFullAccess: () => core.activeOptions.ade?.allowUnattendedFullAccess === true,
    taskWorkspaceIsolated: (id) => core.taskWorkspaces.get(id)?.isolation === 'worktree'
  })
  // ADE manager control plane: durable dispatch delivery + the
  // worker_* tool surface; AbortControllers outlive the manager turn.
  const childRunStore = new FileDelegationStore(join(core.activeOptions.dataDir, 'child-runs'))
  const dispatchDeliverer = new DispatchDeliverer({
    notices: { enqueue: (notice) => workerNoticeCoordinator.enqueue(notice) },
    agentDispatchService: services.agentDispatchService,
    teams: services.adeStores.teams,
    dispatches: services.adeStores.dispatches,
    taskWorkspaces: core.taskWorkspaces,
    delegation: delegationRuntime ?? undefined,
    childRuns: childRunStore,
    threads: threadStore,
    turns: turnService,
    language: () => Intl.DateTimeFormat().resolvedOptions().locale
  })
  // Worker-notice wake-ups; runTurn is late-bound to runAgentTurn.
  const workerNoticeCoordinator = new WorkerNoticeCoordinator({
    dispatches: services.adeStores.dispatches,
    agentDispatchService: services.agentDispatchService,
    notices: services.adeStores.notices,
    teams: services.adeStores.teams,
    threads: threadStore,
    turns: turnService,
    runTurn: () => runAgentTurn,
    nowIso,
    language: () => Intl.DateTimeFormat().resolvedOptions().locale,
    managerModel: () => core.activeOptions.ade?.managerModel
  })
  services.workerCallbacks.setNoticeSink(workerNoticeCoordinator)
  const managerRuntime = createManagerRuntime({
    services,
    core,
    delegationRuntime,
    harnessRuntimeMap,
    agentRoster,
    listQuota: () => model.providerQuotaService.list(),
    notices: workerNoticeCoordinator,
    providerPool: providerPool.poolEntry,
    resolveGatewayAliases: async (binding) => freezeHarnessGatewayAliases(await model.modelConnections.snapshot(), binding),
    probedModels: (definition) => services.harnesses.probedModels(definition),
    threads: threadStore,
    turns: turnService,
    sessionStore,
    childRuns: childRunStore,
    deliverer: dispatchDeliverer,
    ids, nowIso, usage: usageService,
    approvalGate, approvalEvents: events
  })
  // Dispatch backfill + worker terminal hooks on the recorder.
  core.events.addObserver({ record: (event) => managerRuntime.handleRuntimeEvent(event) })
  const activityHibernation = createActivityHibernation({
    core, managerRuntime, catalog: services.harnesses.catalog
  })
  const managerToolProvider = registerAdeManagerTooling({
    registry: registryComposition.registry,
    managerRuntime,
    services,
    harnessRuntimeMap,
    delegationRuntime: delegationRuntime ?? undefined,
    providerPool,
    core
  })
  // Like the manager provider, config apply re-lists these card tools in the rebuilt registry.
  const taskSuggestionToolProvider = createTaskSuggestionToolProvider(services.taskSuggestionService)
  const agentDispatchToolProvider = createAgentDispatchToolProvider(services.agentDispatchService)
  registryComposition.registry.registerProvider(taskSuggestionToolProvider)
  registryComposition.registry.registerProvider(agentDispatchToolProvider)
  model.refreshModelConnectionDelegatedDeps = () => {
    const next = buildHarnessRuntimes(
      buildMainDelegatedRuntime({
        options: core.activeOptions,
        registry: registryComposition.registry,
        skillRuntime: services.skillRuntime,
        instructionRuntime: services.instructionRuntime,
        attachmentStore: services.attachmentStore,
        memoryStore: services.memoryStore,
        memoryFeedback: services.memoryFeedback,
        taskWorkspaces: core.taskWorkspaces
      })
    )
    harnessRuntimeMap.replace(next)
    sdkRuntime.replace(composeDelegatedTurnRuntimes(Object.values(next)))
  }
	  const activeRuntimeRuns = new Set<Promise<TurnRunOutcome>>()
	  let shuttingDown = false
	  let loop!: AgentLoop
	  const trackRuntimeRun = <T extends TurnRunOutcome>(run: Promise<T>): Promise<T> => {
	    activeRuntimeRuns.add(run)
	    void run.then(
	      () => activeRuntimeRuns.delete(run),
	      () => activeRuntimeRuns.delete(run)
	    )
	    return run
	  }
	  const runAgentTurn = (threadId: string, turnId: string): Promise<TurnRunOutcome> => {
	    if (shuttingDown) {
	      return trackRuntimeRun(
	        turnService.suspendTurnForHostShutdown({ threadId, turnId })
	          .then(() => 'suspended' as const)
	      )
	    }
	    return trackRuntimeRun((async () => {
	      await core.topicBriefService.get(threadId).catch(() => undefined)
	      const outcome = await loop.runTurn(threadId, turnId)
	      if (
	        outcome !== 'suspended' &&
	        outcome !== 'suspended_pending_supervision' &&
	        !shuttingDown
	      ) {
	        await graphRuntime.handleSourceTurnTerminal(threadId, turnId, outcome)
	        // worker terminal hook; idempotent with the event observer.
	        await managerRuntime.handleWorkerTurnTerminal(threadId, turnId, outcome)
	          .catch((error) => console.warn('[kun] ade worker terminal failed:', error))
	      }
	      return outcome
	    })())
	  }
	  let loopOptions: AgentLoopOptions = {
    taskWorkspaces: core.taskWorkspaces,
	    threadStore,
	    sessionStore,
	    approvalGate,
      approvalReview: approvalReviewService,
    userInputGate,
    model: timedModelClient,
    canvasBrowserController: () => services.browserUseProviders.available ? new HostBridgeBrowserController() : undefined,
    toolHost,
    sdkRuntime,
    harnessRouter,
    graphHarnessSummary, adeManagerContext,
    taskSuggestionContext: createTaskSuggestionContext(services.taskSuggestionService),
    delegationContext: createDelegationContext({
      roster: agentRoster,
      enabled: () => core.activeOptions.capabilities?.subagents?.enabled !== false
    }),
    usage: usageService,
    events,
    turns: turnService,
    inflight,
    toolCancellation,
    steering,
    compactor,
    prefix,
    ids,
	    nowIso,
	    runContinuationTurn: runAgentTurn,
	    receipts: canvasReceipts,
	    modelCapabilities,
		    skillRuntime: services.skillRuntime,
		    instructionRuntime: services.instructionRuntime,
		    tokenEconomy: core.tokenEconomy,
	    contextCompaction: core.activeOptions.contextCompaction,
	    contextWindowModes: core.contextWindowModes,
	    contextWindowTransition: core.contextWindowTransition,
	    contextCompact: core.contextCompact,
	    contextWindowBudget: core.contextWindowBudget,
	    contextWindowStateRestore: core.contextWindowStateRestore,
	    ...(core.activeOptions.roles ? { roles: core.activeOptions.roles } : {}),
	    ...(core.activeOptions.runtime?.toolStorm ? { toolStorm: core.activeOptions.runtime.toolStorm } : {}),
	    ...(core.activeOptions.runtime?.turnLimits ? { turnLimits: core.activeOptions.runtime.turnLimits } : {}),
	    ...(core.activeOptions.runtime?.toolArgumentRepair ? { toolArgumentRepair: core.activeOptions.runtime.toolArgumentRepair } : {}),
	    ...(core.activeOptions.runtime?.interruptedTurnResume ? { interruptedResume: core.activeOptions.runtime.interruptedTurnResume } : {}),
	    ...(services.resolvedHooks.length ? { hooks: services.resolvedHooks } : {}),
	    ...(services.attachmentStore ? { attachmentStore: services.attachmentStore } : {}),
	    artifactStore,
	    ...(services.memoryStore ? { memoryStore: services.memoryStore } : {}),
	    ...(services.memoryFeedback ? { memoryFeedback: services.memoryFeedback } : {}),
	    memoryDistillation: services.memoryDistillation,
	    runtimeDataDir: core.activeOptions.dataDir,
	    awaitWorkspaceCheckpoint: (checkpointRequestId, signal) =>
	      waitForWorkspaceCheckpoint(core.activeOptions.dataDir, checkpointRequestId, signal),
	    onPlanWritten: async ({ threadId, planId, relativePath, markdown }) => {
	      await threadService.syncTodosFromPlan(threadId, {
	        planId,
        relativePath,
        markdown,
	        mode: 'plan_write'
	      })
	    }
	  }
	  loop = new AgentLoop(loopOptions)
	  const runReview = (input: Parameters<typeof reviewService.runReview>[0]) => {
	    if (shuttingDown) {
	      return trackRuntimeRun(
	        turnService.suspendTurnForHostShutdown({ threadId: input.threadId, turnId: input.turnId })
	          .then(() => 'aborted' as const)
	      )
	    }
	    return trackRuntimeRun(reviewService.runReview(input))
	  }
	  // Plan-phase admission: define_plan validates each task's
	  // harnessId through the same catalog/detector/capability gates the
	  // HarnessRouter applies at dispatch time.
	  graphRuntime.harnessAdmission = {
	    catalog: services.harnesses.catalog,
	    detector: services.harnesses.detector,
	    capabilitiesForRoute: createCapabilitiesForRoute(services.harnesses.catalog, harnessRuntimeMap),
	    allowUnattendedFullAccess: () =>
	      core.activeOptions.ade?.allowUnattendedFullAccess === true,
	    roster: agentRoster
	  }
	  await graphRuntime.start(createGraphRuntimeStartOptions({
	    delegation: () => delegationRuntime,
	    threads: threadStore,
	    resumeTurn: (input) => turnService.resumeGraphLeadTurn(input),
	    isTurnExecutionActive: (turnId) => turnService.isTurnExecutionActive(turnId),
	    isShuttingDown: () => shuttingDown,
	    steerTurn: (input) => turnService.steerTurn(input),
	    runAgentTurn,
	    defaults: () => ({
	      model: core.activeOptions.model,
	      workerModel: graphConfig().workerModel,
	      approvalPolicy: core.activeOptions.approvalPolicy,
	      sandboxMode: core.activeOptions.sandboxMode,
	      approvalReviewer:
	        core.activeOptions.approvalReviewer ?? DEFAULT_APPROVAL_REVIEWER,
	      allowedMcpServers: Object.entries(core.activeOptions.capabilities?.mcp.servers ?? {})
	        .filter(([, server]) => server.enabled !== false)
	        .map(([serverId]) => serverId),
	      disabledSkillIds: [...(core.activeOptions.capabilities?.skills.disabledIds ?? [])],
	      networkAllowed:
	        core.activeOptions.capabilities?.web.fetchEnabled === true ||
	        core.activeOptions.capabilities?.web.searchEnabled === true
	    }),
	    tools: () => registryComposition.registry.listTools(),
	    skillIds: () => services.skillRuntime.diagnostics().skills.map((skill) => skill.id),
	    activity: core.activityStore
	  }))
	  await resumeInterruptedGraphPlanning({
	    graphRuntime,
	    turnService,
	    runTurn: runAgentTurn
	  })
	  const queuedTurnDispatcher = new QueuedTurnDispatcher({
	    turns: turnService,
	    threadStore,
	    runTurn: runAgentTurn
	  })
	  turnService.setTurnSettledHook(createExecutionTaskTurnSettledHook(
      threadService.executionTasks, queuedTurnDispatcher
    ))
	  // A queue commit may race the running turn's settlement; this trigger
	  // covers the window where settle fired before the record was durable.
	  turnService.setTurnQueuedHook((threadId) => queuedTurnDispatcher.requestDrain(threadId))
	  const extensionProfiles = new ExtensionAgentProfileRegistry()
	  const extensionAgent = new ExtensionAgentService({
	    threads: threadService,
	    turns: turnService,
	    sessions: sessionStore,
	    eventBus,
	    profiles: extensionProfiles,
	    runTurn: runAgentTurn,
	    defaultBinding: { providerId: 'default', modelId: core.activeOptions.model },
	    resolveRunOptions: () => extensionAgentRunOptionsForOptions(core.activeOptions),
	    headless: true,
	    resolveToolCatalogEpoch: async ({ principal, workspace, allowedTools }) => {
	      const owned = extensionTools.list(principal.extensionId, workspace)
	      const allowed = new Set(allowedTools)
	      const eligibleCanonicalToolIds = owned
	        .filter((entry) => allowed.size === 0 ||
	          allowed.has(entry.canonicalToolId) ||
	          allowed.has(entry.modelAlias) ||
	          allowed.has(entry.declaration.name))
	        .map((entry) => entry.canonicalToolId)
	      return extensionTools.createCatalogEpoch({ eligibleCanonicalToolIds, workspace })
	    }
	  })
  return {
    registryComposition,
    toolHost,
    extensionTools,
    canvasReceipts,
    kunToolBridge,
    buildMainDelegatedRuntime,
    sdkRuntime,
    harnessRouter,
    harnessRuntimeMap,
    harnesses: services.harnesses,
    agentRoster,
    activeRuntimeRuns,
    trackRuntimeRun,
    runAgentTurn,
    runReview,
    queuedTurnDispatcher,
    managerRuntime,
    managerToolProvider,
    taskSuggestionToolProvider,
    agentDispatchToolProvider,
    activityHibernation,
    dispatchDeliverer,
    childRunStore,
    workerNoticeCoordinator,
    raceDeps: managerRuntime.raceServiceDeps,
    extensionProfiles,
    extensionAgent,
    get prepareExtensionContributions() { return prepareExtensionContributions },
    set prepareExtensionContributions(value: typeof prepareExtensionContributions) {
      prepareExtensionContributions = value
    },
    get loopOptions() { return loopOptions },
    set loopOptions(value: typeof loopOptions) { loopOptions = value },
    get loop() { return loop },
    set loop(value: typeof loop) { loop = value },
    get shuttingDown() { return shuttingDown },
    set shuttingDown(value: boolean) { shuttingDown = value }
  }
}
