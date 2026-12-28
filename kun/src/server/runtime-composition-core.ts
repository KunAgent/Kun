import { modelContextProfilesForProvider } from '../loop/model-context-profile.js'
import { GenUiStore } from '../gen-ui/gen-ui-store.js'
import { FileTopicBriefStore } from '../adapters/file/file-topic-brief-store.js'
import { TopicBriefService } from '../services/topic-brief-service.js'
import {
  mkdir,
  join,
  ThreadEventStreamRegistry,
  InMemoryApprovalGate,
  InMemoryUserInputGate,
  InMemoryEventBus,
  ManagerRemoteArtifactStore,
  DelegatedSessionCoordinator,
  FileDelegatedSessionBindingStore,
  delegatedSessionRoot,
  AcpConnectionPool,
  AcpClientHost,
  AcpSessionManager,
  FileArtifactStore,
  type ArtifactStore,
  LocalWorkspaceInspector,
  createImmutablePrefix,
  DEFAULT_APPROVAL_REVIEWER,
  ContextCompactor,
  DEFAULT_CONTEXT_THRESHOLDS,
  modelCapabilitiesForModel,
  modelCapabilitiesForProviderModel,
  modelContextProfilesFromConfig,
  DEFAULT_GRAPH_RUNTIME_CONFIG,
  type GraphRuntimeConfig,
  createAgentObservabilityRecorder,
  InflightTracker,
  ToolCancellationRegistry,
  SteeringQueue,
  RandomIdGenerator,
  type SessionStore,
  type ThreadStore,
  KUN_SYSTEM_PROMPT,
  RuntimeEventRecorder,
  ThreadActivityRegistry,
  ActivityStore,
  ActivityFactsStore,
  TaskWorkspaceStore,
  TaskWorkspaceService,
  TaskWorkspaceSetupRunner,
  fillTaskWorktreeEnvironment,
  createApprovedSetupResolver,
  userSharedPathsForRepo,
  loadKunProjectConfig,
  createWorktreeLifecycle,
  workspaceGit,
  workspaceCommitGit,
  assertWorkspaceWriteFence,
  withWorkspaceWriteCommit,
  GraphRuntimeComposition,
  LifecycleFencedSessionStore,
  LifecycleFencedThreadStore,
  ThreadLifecycleFence,
  LlmDebugRecorder,
  ThreadService,
  ContextWindowService,
  ContextWindowNotes,
  ContextWindowTurnModes,
  ContextWindowTransitionCoordinator,
  ContextCompactCoordinator,
  ContextWindowBudget,
  ContextWindowStateRestore,
  FileContextWindowStateStore,
  countOrdinaryWorkItems,
  FileContextWindowStore,
  CONTEXT_WINDOWS_NOTE_FILE_MAX_BYTES,
  CONTEXT_WINDOWS_NOTE_MAX_FILES_PER_THREAD,
  CONTEXT_WINDOWS_NOTE_TOTAL_MAX_BYTES,
  FileProjectBoardStore,
  ProjectBoardService,
  UsageService,
  ModelConnectionRegistry,
  type RuntimeDataDirLease
} from './runtime-factory-dependencies.js'
import {
  liveContextWindowMode,
  llmDebugCaptureEnabled,
  modelRequestCaptureDefaultEnabled,
  tokenEconomyConfigForOptions
} from './runtime-factory-config.js'
import { modelContextProfilesByProvider } from './runtime-factory-model.js'
import { delegatedContextProfile as resolveDelegatedContextProfile } from './delegated-context-profile.js'
import { FileTeamStore } from '../ade/team-store.js'
import { createPersistentStores } from './runtime-factory-storage.js'
import type { KunServeRuntimeOptions } from './runtime-factory-types.js'
import { HistoryReferenceService } from '../history/history-reference-service.js'
import { consumeNativeAgentNetworkEnvironment } from '../contracts/native-agent-network.js'
import { mergeModelContextProfiles } from '../loop/model-context-profile-merge.js'

export async function createRuntimeCore(
  options: KunServeRuntimeOptions,
  dataDirLease: RuntimeDataDirLease | undefined
) {
  const launchNetwork = consumeNativeAgentNetworkEnvironment(process.env)
  options = { ...options, nativeAgentNetwork: options.nativeAgentNetwork ?? launchNetwork }
  await mkdir(options.dataDir, { recursive: true, mode: 0o700 })
  let optionsRevision = 0
  let activeOptions: KunServeRuntimeOptions = { ...options }
  // Production replay reads the durable session store; nothing calls
  // snapshotSince on the live bus, so skip retaining a serialized tail.
  const eventBus = new InMemoryEventBus({
    retainTail: options.eventBusRetainTail === true
  })
  const eventStreamRegistry = new ThreadEventStreamRegistry()
  const stores = await createPersistentStores({
    dataDir: options.dataDir,
    storage: options.storage,
    nowIso: () => new Date().toISOString(),
    serviceManager: options.serviceManager
  })
  // Persisted thread/session files are shared by several asynchronous loops.
  // Put a lifecycle fence in front of every non-destructive write so a deleted
  // thread cannot be recreated by an old turn that finishes late.
  const rawSessionStore = stores.sessionStore
  const rawThreadStore = stores.threadStore
  const lifecycleFence = new ThreadLifecycleFence()
  const sessionStore: SessionStore = new LifecycleFencedSessionStore(rawSessionStore, lifecycleFence)
  const threadStore: ThreadStore = new LifecycleFencedThreadStore(rawThreadStore, lifecycleFence)
  const approvalGate = new InMemoryApprovalGate()
  const userInputGate = new InMemoryUserInputGate()
  const workspaceInspector = new LocalWorkspaceInspector()
  const usageService = new UsageService()
  const inflight = new InflightTracker()
  const toolCancellation = new ToolCancellationRegistry()
  const steering = new SteeringQueue()
  let modelProfiles = modelContextProfilesFromConfig({
    contextCompaction: activeOptions.contextCompaction,
    models: activeOptions.models
  })
  let providerModelProfiles = modelContextProfilesByProvider(activeOptions.providers)
  // Explicit provider profiles win; global preferences fill missing models.
  // Built-in vendor facts are scoped to the actual endpoint before budgeting.
  let mergedProfiles = new Map<string, ReturnType<typeof mergeModelContextProfiles>>()
  let mergedFor: [typeof providerModelProfiles, typeof modelProfiles, number] | undefined
  const profilesForProvider = (providerId?: string) => {
    if (mergedFor?.[0] !== providerModelProfiles || mergedFor[1] !== modelProfiles || mergedFor[2] !== optionsRevision) {
      mergedProfiles = new Map()
      mergedFor = [providerModelProfiles, modelProfiles, optionsRevision]
    }
    const key = (providerId ?? activeOptions.activeProviderId ?? '').trim().toLowerCase()
    let merged = mergedProfiles.get(key)
    if (!merged) {
      const provider = Object.entries(activeOptions.providers ?? {}).find(([id]) => id.toLowerCase() === key)?.[1]
      const scoped = providerModelProfiles.get(key)
      merged = modelContextProfilesForProvider({ providerId: key, presetSource: provider?.presetSource, kind: provider?.kind,
        presetMode: provider?.presetMode,
        endpointFormat: provider?.endpointFormat, endpoints: provider?.endpoints,
        baseUrl: provider?.baseUrl ?? (!providerId || key === activeOptions.activeProviderId?.toLowerCase() ? activeOptions.baseUrl : undefined) },
      scoped ? mergeModelContextProfiles(scoped, modelProfiles) : modelProfiles)
      mergedProfiles.set(key, merged)
    }
    return merged
  }
  const compactor = new ContextCompactor({
    contextCompaction: activeOptions.contextCompaction,
    models: activeOptions.models,
    profilesForProvider
  })
  let tokenEconomy = tokenEconomyConfigForOptions(activeOptions)
  const ids = new RandomIdGenerator()
  const nowIso = () => new Date().toISOString()
  const allocateSeq = (threadId: string) =>
    sessionStore.allocateEventSeq?.(threadId) ?? eventBus.allocateSeq(threadId)
  // Compact lifecycle metadata is always available. The legacy llmDebug
  // facility flag and per-thread switch now gate optional prompt/wire content.
  const llmDebug = new LlmDebugRecorder({
    dataDir: activeOptions.dataDir,
    shouldCapture: async (threadId) =>
      llmDebugCaptureEnabled(activeOptions) &&
      (await threadStore.get(threadId))?.modelRequestCaptureEnabled === true
  })
  const agentObservability = createAgentObservabilityRecorder({
    config: activeOptions.observability,
    dataDir: activeOptions.dataDir
  })
  const threadActivity = new ThreadActivityRegistry()
  const activityFacts = new ActivityFactsStore({ dataDir: activeOptions.dataDir })
  await activityFacts.load().catch(() => undefined)
  const activityStore: ActivityStore = new ActivityStore({
    nowIso,
    threadMetadata: (id) => threadStore.getMetadata?.(id) ?? Promise.resolve(null),
    facts: activityFacts,
    // Graph attempt rows are keyed by attemptId while event.child carries the
    // worker child thread id; resolved lazily at event time.
    unitIdForChild: (childId: string): string | undefined =>
      graphRuntime.workerSessions.get(childId)?.attemptId
  })
  const contextWindowModes = new ContextWindowTurnModes(
    liveContextWindowMode(() => activeOptions)
  )
  const contextWindowBudget = new ContextWindowBudget({
    profiles: modelProfiles,
    nowIso
  })
  const contextWindowNotes: ContextWindowNotes = new ContextWindowNotes({
    store: new FileContextWindowStore({
      dataDir: activeOptions.dataDir,
      limits: {
        maxFileBytes: CONTEXT_WINDOWS_NOTE_FILE_MAX_BYTES,
        maxFilesPerThread: CONTEXT_WINDOWS_NOTE_MAX_FILES_PER_THREAD,
        maxTotalBytes: CONTEXT_WINDOWS_NOTE_TOTAL_MAX_BYTES
      }
    }),
    // Version stamps need the thread's public history position at commit
    // time so a fork can copy only the revisions available at the fork
    // point; the closure resolves once `contextWindows` is assigned below.
    commitPosition: (threadId): Promise<number> => contextWindows.historyPosition(threadId)
  })
  const contextWindows: ContextWindowService = new ContextWindowService({
    sessionStore,
    notes: contextWindowNotes,
    ids,
    nowIso
  })
  // Rebuild activity rows for recently-active threads from durable turn
  // state before live events start flowing, then reapply
  // the persisted per-unit user facts.
  await activityStore.hydrate(threadStore)
  for (const [unitId, fact] of Object.entries(activityFacts.all())) {
    const row = activityStore.get(unitId)
    if (row) activityStore.apply(unitId, fact, row.provenance)
  }
  const observers = [
    threadActivity,
    activityStore,
    ...(agentObservability ? [agentObservability] : [])
  ]
  const events = new RuntimeEventRecorder({
    eventBus,
    sessionStore,
    allocateSeq,
    nowIso,
    lifecycleFence,
    observers
  })
  const taskWorkspaceStore = new TaskWorkspaceStore({ dataDir: activeOptions.dataDir })
  await taskWorkspaceStore.load().catch(() => undefined)
  const contextWindowState = new FileContextWindowStateStore({ dataDir: activeOptions.dataDir })
  const contextWindowStateRestore = new ContextWindowStateRestore({
    store: contextWindowState,
    modes: contextWindowModes,
    budget: contextWindowBudget,
    sessionStore,
    nowIso
  })
  const contextWindowTransition = new ContextWindowTransitionCoordinator({
    contextWindows,
    events,
    modes: contextWindowModes,
    budget: contextWindowBudget,
    ids,
    sessionStore,
    stateRestore: contextWindowStateRestore,
    hasPendingInteractions: (threadId, excludedCallId) =>
      approvalGate.pending(threadId).length > 0 ||
      userInputGate.pending(threadId).length > 0 ||
      inflight.list().some((record) =>
        record.threadId === threadId && record.kind === 'tool' && record.callId !== excludedCallId),
    requestItemCount: async (threadId) =>
      countOrdinaryWorkItems(await sessionStore.loadItems(threadId)),
    committedOperation: (threadId, operationId) => contextWindows.hasWindowOperation(threadId, operationId)
  })
  const contextCompact = new ContextCompactCoordinator({ sessionStore })
  // Late binding: restart restore completes the durable window initialization
  // for the restored checkpoint before any model request is served.
  contextWindowStateRestore.ensureInitialization = (checkpoint) =>
    contextWindowTransition.ensureInitialization(checkpoint)
  let prefix = createImmutablePrefix({
    systemPrompt: KUN_SYSTEM_PROMPT,
    pinnedConstraints: [
      'system: preserve user intent across compaction',
      'system: keep the HTTP/SSE contract stable for every Kun client',
      'system: keep the stable Kun prefix byte-stable for prompt-cache reuse'
    ]
  })
  let abortThreadExecution: ((threadId: string) => number) | undefined
  let stopThreadAuxiliaryWork:
    ((threadId: string, metadata?: import('../contracts/threads.js').ThreadRecord | null) => Promise<void>) |
    undefined
  let handleGraphThreadStatus:
    ((threadId: string, status: import('../contracts/threads.js').ThreadStatus) => Promise<void>) |
    undefined
  let handleGraphThreadFork:
    ((sourceThreadId: string, targetThreadId: string) => Promise<void>) |
    undefined
  const delegatedSessions = new DelegatedSessionCoordinator(
    new FileDelegatedSessionBindingStore(delegatedSessionRoot(activeOptions.dataDir)),
    nowIso
  )
  // ACP serve-process singletons: pooled agent connections and the mediation
  // host must outlive hot config reloads that rebuild the runtime objects.
  const acpConnectionPool = new AcpConnectionPool()
  const acpClientHost = new AcpClientHost()
  const acpSessionManager = new AcpSessionManager({ coordinator: delegatedSessions })
  const teamStoreForAdmission = new FileTeamStore(activeOptions.dataDir, nowIso)
  const genUiStore = new GenUiStore(join(options.dataDir, 'gen-ui'), nowIso)
  const threadService: ThreadService = new ThreadService({
    legacyTaskGraphRoot: join(activeOptions.dataDir, 'task-graphs'),
    threadStore,
    deleteThreadStore: rawThreadStore,
    sessionStore,
    events,
    ids,
    nowIso,
    projectSettings: () => ({
      projectDefaults: activeOptions.ade?.projectDefaults ?? {},
      defaultRoute: {
        model: activeOptions.model,
        ...(activeOptions.activeProviderId ? { providerId: activeOptions.activeProviderId } : {})
      },
      ...(activeOptions.ade?.managerModel ? { managerModel: activeOptions.ade.managerModel } : {}),
      ...(activeOptions.ade?.limits ? { limits: activeOptions.ade.limits } : {}),
      ...(activeOptions.ade?.budget ? { budget: activeOptions.ade.budget } : {})
    }),
    projectSourceRoot: (workspaceId) => taskWorkspaceStore.get(workspaceId)?.sourceRoot,
    hasActiveTeam: async (threadId) => {
      const team = await teamStoreForAdmission.get(threadId)
      return team?.workers.some((worker) => worker.state === 'active') ?? false
    },
    defaultApprovalPolicy: activeOptions.approvalPolicy,
    defaultSandboxMode: activeOptions.sandboxMode,
    defaultApprovalReviewer: activeOptions.approvalReviewer ?? DEFAULT_APPROVAL_REVIEWER,
    defaultModelRequestCaptureEnabled: modelRequestCaptureDefaultEnabled(activeOptions),
    lifecycleFence,
    onDeleting: async (threadId, metadata) => {
      abortThreadExecution?.(threadId)
      await stopThreadAuxiliaryWork?.(threadId, metadata)
    },
    recoverHistoryReference: (threadId) => historyReferences.recoverBinding(threadId),
    withHistoryReferenceMutation: (operation) => historyReferences.store.withLifecycleMutation(operation),
    onDeleted: async (threadId, historyRefId) => {
      eventStreamRegistry.closeThread(threadId)
      usageService.reset(threadId)
      events.clearThread(threadId)
      eventBus.clearThread(threadId)
      await Promise.all([
        ...(llmDebug ? [llmDebug.deleteThread(threadId)] : []),
        delegatedSessions.invalidate(threadId),
        genUiStore.deleteThreadState(threadId),
        contextWindows.deleteThreadData(threadId),
        contextWindowState.deleteThreadData(threadId),
        historyReferences.cleanupDeletedThread(threadId, historyRefId)
      ])
    },
    onStatusChanged: (threadId, status) => handleGraphThreadStatus?.(threadId, status),
    onForked: (sourceThreadId, targetThreadId) =>
      Promise.all([
        handleGraphThreadFork?.(sourceThreadId, targetThreadId),
        genUiStore.copyThreadState(sourceThreadId, targetThreadId),
        contextWindows.forkThreadData(sourceThreadId, targetThreadId)
      ]).then(() => undefined)
  })
  const historyReferences: HistoryReferenceService = new HistoryReferenceService({
    dataDir: options.dataDir,
    threadService,
    threadStore: rawThreadStore,
    enabled: () => activeOptions.lab?.codexReferenceBranches?.enabled === true,
    enabledFor: (provider) => provider === 'codex' ? activeOptions.lab?.codexReferenceBranches?.enabled === true
      : provider === 'claude-code' ? activeOptions.lab?.claudeCodeReferenceBranches?.enabled === true
        : activeOptions.lab?.opencodeReferenceBranches?.enabled === true,
    defaultModel: () => ({ model: activeOptions.model, providerId: activeOptions.activeProviderId })
  })
  const projectBoardStore = new FileProjectBoardStore({
    dataDir: options.dataDir,
    nowIso
  })
  const projectBoardService = new ProjectBoardService({
    store: projectBoardStore,
    threadStore,
    threadService,
    ids,
    nowIso
  })
  const topicBriefStore = new FileTopicBriefStore({
    dataDir: options.dataDir,
    nowIso
  })
  const topicBriefService = new TopicBriefService({
    store: topicBriefStore,
    threadStore,
    threadService,
    ids,
    nowIso
  })
  const artifactStore: ArtifactStore = activeOptions.serviceManager
    ? new ManagerRemoteArtifactStore(activeOptions.serviceManager)
    : new FileArtifactStore(join(activeOptions.dataDir, 'artifacts'), nowIso)
  const approvedSetup = createApprovedSetupResolver({
    approvedEntries: () => activeOptions.ade?.approvedWorktreeConfigs ?? []
  })
  const taskWorkspaces = new TaskWorkspaceService({
    store: taskWorkspaceStore,
    pressureOnly: activeOptions.launchMode === 'gui' || activeOptions.clientOwnerKind === 'gui',
    lifecycle: createWorktreeLifecycle({
      git: workspaceGit,
      commitGit: workspaceCommitGit,
      fence: assertWorkspaceWriteFence,
      withCommit: withWorkspaceWriteCommit
    }),
    events,
    projectConfig: async (repoRoot) => {
      const loaded = await loadKunProjectConfig(repoRoot).catch(() => null)
      return loaded?.status === 'valid' ? loaded : null
    },
    approvedSetup,
    environmentFill: (input) =>
      fillTaskWorktreeEnvironment({
        ...input,
        userSharedPaths: userSharedPathsForRepo(
          activeOptions.ade?.worktreeSharedPaths, input.repoRoot
        )
      }),
    setupRunner: new TaskWorkspaceSetupRunner({ artifacts: artifactStore }),
    artifacts: artifactStore
  })
  taskWorkspaces.recoverInterrupted()
  const graphConfig = (): GraphRuntimeConfig =>
    activeOptions.graph ?? DEFAULT_GRAPH_RUNTIME_CONFIG
  const graphRuntime: GraphRuntimeComposition = new GraphRuntimeComposition({
    dataDir: activeOptions.dataDir,
    config: graphConfig,
    artifactStore,
    runtimeEvents: events,
    threadStore,
    sessionStore,
    steering,
    ids,
    nowIso,
    ...(activeOptions.serviceManager ? { serviceManager: activeOptions.serviceManager } : {})
  })
  const resolveGraphLeadRun = async (input: {
    threadId: string
    turnId: string
  }): Promise<{
    runId: string
    lastEventSeq: number
    terminal: boolean
    supervisionPending: boolean
  } | null> => {
    const runs = await graphRuntime.store.list({ threadId: input.threadId })
    const run = runs
      .filter((candidate) => candidate.sourceTurnId === input.turnId)
      .sort((left, right) => right.lastEventSeq - left.lastEventSeq)[0]
    return run
      ? {
          runId: run.id,
          lastEventSeq: run.lastEventSeq,
	          terminal:
	            run.status === 'completed' ||
	            run.status === 'failed' ||
	            run.status === 'cancelled',
	          supervisionPending:
	            run.status === 'awaiting_supervision' ||
	            run.supervisionObligations.some((obligation) =>
	              obligation.state === 'pending' ||
	              obligation.state === 'delivering' ||
	              obligation.state === 'awaiting_action' ||
	              obligation.state === 'retry_scheduled') ||
	            Object.values(run.nodes).some((node) =>
	              node.status === 'submitted' || node.status === 'reviewing')
	        }
	      : null
  }
  handleGraphThreadFork = (sourceThreadId, targetThreadId) =>
    graphRuntime.handleThreadFork(sourceThreadId, targetThreadId)
  handleGraphThreadStatus = (threadId, status) =>
    graphRuntime.handleThreadStatus(threadId, status)
  const graphToolsProvider = graphRuntime.toolsProvider
  const modelCapabilities = (model: string, providerId?: string) => modelCapabilitiesForModel(
    model,
    profilesForProvider(providerId)
  )
  const registryModelCapabilities: ConstructorParameters<typeof ModelConnectionRegistry>[0]['modelCapabilities'] =
    (model, profile) => modelCapabilitiesForProviderModel({
      providerId: profile?.id,
      presetSource: profile?.presetSource,
      baseUrl: profile?.baseUrl,
      endpointFormat: profile?.endpointFormat, endpoints: profile?.endpoints,
      kind: profile?.kind,
      model
    }, modelProfiles)
  const delegatedContextProfile = (model: string, providerId?: string) =>
    resolveDelegatedContextProfile({
      model,
      ...(providerId ? { providerId } : {}),
      defaults: {
        softThreshold:
          activeOptions.contextCompaction?.defaultSoftThreshold ??
          DEFAULT_CONTEXT_THRESHOLDS.softThreshold,
        hardThreshold:
          activeOptions.contextCompaction?.defaultHardThreshold ??
          DEFAULT_CONTEXT_THRESHOLDS.hardThreshold
      },
      providers: activeOptions.providers,
      profilesForProvider,
      modelCapabilities
    })
  return {
    options,
    dataDirLease,
    eventBus,
    eventStreamRegistry,
    stores,
    rawSessionStore,
    rawThreadStore,
    lifecycleFence,
    sessionStore,
    threadStore,
    approvalGate,
    userInputGate,
    workspaceInspector,
    usageService,
    inflight,
    toolCancellation,
    steering,
    profilesForProvider,
    compactor,
    ids,
    nowIso,
    allocateSeq,
    llmDebug,
    agentObservability,
    contextWindows,
    contextWindowModes,
    contextWindowTransition,
    contextCompact,
    contextWindowBudget,
    contextWindowStateRestore,
    events,
    threadActivity,
    activityStore,
    activityFacts,
    taskWorkspaces,
    prefix,
    delegatedSessions,
    acpConnectionPool,
    acpClientHost,
    acpSessionManager,
    threadService,
    projectBoardStore,
    historyReferences,
    projectBoardService,
    topicBriefStore,
    topicBriefService,
    genUiStore,
    artifactStore,
    graphConfig,
    graphRuntime,
    resolveGraphLeadRun,
    graphToolsProvider,
    modelCapabilities,
    registryModelCapabilities,
    delegatedContextProfile,
    get activeOptions() { return activeOptions },
    set activeOptions(value: KunServeRuntimeOptions) {
      if (value.providers !== activeOptions.providers) providerModelProfiles = modelContextProfilesByProvider(value.providers)
      if (value.lab?.claudeCodeReferenceBranches?.enabled !== true) historyReferences.stopProjectWatch()
      activeOptions = value; optionsRevision += 1
    },
    get optionsRevision() { return optionsRevision },
    get modelProfiles() { return modelProfiles },
    set modelProfiles(value: typeof modelProfiles) { modelProfiles = value },
    get providerModelProfiles() { return providerModelProfiles },
    set providerModelProfiles(value: typeof providerModelProfiles) { providerModelProfiles = value },
    get tokenEconomy() { return tokenEconomy },
    set tokenEconomy(value: typeof tokenEconomy) { tokenEconomy = value },
    get abortThreadExecution() { return abortThreadExecution },
    set abortThreadExecution(value: typeof abortThreadExecution) { abortThreadExecution = value },
    get stopThreadAuxiliaryWork() { return stopThreadAuxiliaryWork },
    set stopThreadAuxiliaryWork(value: typeof stopThreadAuxiliaryWork) {
      stopThreadAuxiliaryWork = value
    },
    get handleGraphThreadStatus() { return handleGraphThreadStatus },
    set handleGraphThreadStatus(value: typeof handleGraphThreadStatus) {
      handleGraphThreadStatus = value
    },
    get handleGraphThreadFork() { return handleGraphThreadFork },
    set handleGraphThreadFork(value: typeof handleGraphThreadFork) {
      handleGraphThreadFork = value
    }
  }
}
