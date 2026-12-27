import { withAdeWorkspacePathUse } from '../ade/workspace-reclaim.js'
import { TurnConflictError } from '../services/turn-service-core.js'
import { createRuntimeAgentDispatch } from './runtime-composition-dispatch.js'
import { createRuntimeTaskSuggestions } from './runtime-composition-tasks.js'
import { freezeHarnessGatewayAliases } from '../harness/gateway-alias-binding.js'
import { createReviewContextResolver } from '../services/review-composer-context.js'
import { ManagerRemoteMemoryDistillationPendingStore } from '../manager/remote-memory-distillation-pending.js'
import {
  join,
  type AttachmentStore,
  ManagerThreadExecutionLeaseClient,
  forwardRequestToExecutionOwner,
  CapabilityRegistry,
  buildDesignCanvasLocalTools,
  buildPptBoardLocalTools,
  buildDesignMotionLocalTools,
  buildDesignSvgLocalTools,
  LocalToolHost,
  buildDefaultLocalTools,
  buildExecutionTaskLocalTools,
  createReadArtifactTool,
  buildMcpToolProviders,
  buildMemoryToolProviders,
  buildContextWindowToolProviders,
  buildContextCompactToolProviders,
  KnowledgeBaseService,
  buildKnowledgeToolProvider,
  buildSkillToolProviders,
  buildWebToolProviders,
  buildImageGenToolProviders,
  buildComputerUseToolProviders,
  buildBrowserUseToolProviders,
  buildOfficeCliToolProviders,
  createConfiguredOfficeCliRunner,
  buildMusicGenToolProviders,
  buildSpeechGenToolProviders,
  buildVideoGenToolProviders,
  DEFAULT_QUALITY_CONFIG,
  buildBuiltinHooks,
  ScopedMigrationMaintenanceLock,
  ToolCancellationService,
  TurnService,
  ownerLeaseExpiredTurnAbortReason,
  ReviewService,
  SkillRuntime,
  InstructionRuntime,
  resolveConfiguredHooks,
  BackgroundShellRuntime,
  stopBashSessionById, writeBashSessionStdin,
  createBashLocalTool,
  createBackgroundShellTool,
  type LocalTool,
  InMemoryPublisherTrustStore,
  RuntimeMigrationService,
  RuntimeMigrationImportService
} from './runtime-factory-dependencies.js'
import type { createRuntimeModelComposition } from './runtime-composition-model.js'
import type { KunServeRuntimeOptions } from './runtime-factory-types.js'
import {
  buildPptDeckRuntimeProvider,
  builtinToolOptionsForOptions,
  contextWindowModeFor,
  skillsConfigForRuntime,
  toolOutputLimitsForOptions
} from './runtime-factory-config.js'
import {
  createPersistentAttachmentStore,
  createPersistentMemoryFeedback,
  createPersistentMemoryStore,
  seedUsageCarryover
} from './runtime-factory-storage.js'
import { createRuntimeBackgroundMaintenance } from './runtime-background-maintenance.js'
import { createMaintenanceCompletionLog } from './runtime-maintenance-schedule.js'
import { createRuntimeMaintenanceSlices } from './runtime-maintenance-slices.js'
import { ThreadStoreGuardian } from '../services/thread-store-guardian.js'
import { ThreadSnapshotStore } from '../services/thread-snapshot-store.js'
import { SessionGuardian } from '../services/session-guardian.js'
import { WorkerCallbackService } from '../services/worker-callback-service.js'
import { TerminalAgentRegistry } from '../services/terminal-agent-registry.js'
import {
  kunCommandParts,
  kunHookCommand,
  writeHookConfig
} from '../harness/hook-config-writer.js'
import { FileTeamStore } from '../ade/team-store.js'
import { FileDispatchStore } from '../ade/dispatch-store.js'
import { reconcileWorkerReviewActivity } from '../ade/worker-review-activity.js'
import { restoreWorkerActivityRows } from '../ade/worker-activity-restore.js'
import { captureReviewRevision } from '../workspace-tasks/review-revision.js'
import { FileQuestionStore } from '../ade/question-store.js'
import { FileWorkerNoticeStore } from '../ade/worker-notice-store.js'
import { FileReviewStore } from '../ade/review-store.js'
import { FileRaceStore } from '../ade/race.js'
import { AttributionLedger } from '../ade/attribution-ledger.js'
import { ChangeRequestService } from '../ade/change-request-service.js'
import { createWorkerCallbackToolProvider } from '../adapters/tool/worker-callback-tool-provider.js'
import {
  MemoryDistillationCoordinator,
  MemoryDistillationPendingStore
} from '../memory/index.js'
import { createWriteDocumentGuard } from './runtime-write-document-guard.js'
import { createHarnessComposition } from '../harness/harness-runtime.js'
import { harnessSecretRefResolver } from '../harness/harness-secret-env.js'
import { KunToolsMcpProvider } from '../runtime/acp/kun-tools-mcp.js'
import { createAcpCredentialEnv } from '../runtime/acp/acp-credential-env.js'
import { createMemoryHarnessClientFactory } from '../agents/agent-memory-harness.js'
import { providerKindsForOptions, roomUnsupportedProviderIdsForOptions } from './runtime-factory-model.js'
import { buildThreadHistoryToolProviders } from '../adapters/tool/thread-history-tool-provider.js'
import { buildGitHubAppProvider } from '../adapters/tool/github-app-provider.js'
import { buildGmailToolProvider } from '../adapters/tool/gmail-tool-provider.js'
import { buildFigmaToolProvider } from '../adapters/tool/figma-tool-provider.js'

export const MCP_STARTUP_CONNECTION_BUDGET_MS = 3_000

export function prepareInitialCapabilities<M, S, C>(
  mcp: () => Promise<M>, skills: () => Promise<S>, computerUse: () => Promise<C>
): Promise<[M, S, C]> {
  return Promise.all([mcp(), skills(), computerUse()])
}

export async function createRuntimeServices(
  model: Awaited<ReturnType<typeof createRuntimeModelComposition>>
) {
  const agentDispatchService = createRuntimeAgentDispatch(model)
  const taskSuggestionService = createRuntimeTaskSuggestions(model)
  const { core } = model
  const gmail = model.gmail
  const { options } = core
  const {
    stores,
    rawSessionStore,
    rawThreadStore,
    lifecycleFence,
    sessionStore,
    threadStore,
    approvalGate,
    userInputGate,
    usageService,
    inflight,
    toolCancellation,
    steering,
    profilesForProvider,
    compactor,
    ids,
    nowIso,
    events,
    prefix,
    delegatedSessions,
    threadService,
    artifactStore,
    graphRuntime,
    resolveGraphLeadRun,
    graphToolsProvider,
    modelCapabilities
  } = core
  const {
    timedModelClient,
    resolveCapabilityProviderCredential,
    oauthEncryptor
  } = model
  let [mcpProviders, skillRuntime, computerUseProviders] = await prepareInitialCapabilities(
    () => buildMcpToolProviders(core.activeOptions.capabilities?.mcp, {
      // Failed connections continue through the existing background reconnect.
      startupConnectTimeoutMs: MCP_STARTUP_CONNECTION_BUDGET_MS,
      oauthStorageDir: join(core.activeOptions.dataDir, 'mcp-oauth'),
      catalogCachePath: join(core.activeOptions.dataDir, 'mcp-catalog-cache.json'),
      ...(oauthEncryptor ? { oauthEncryptor } : {})
    }),
    () => SkillRuntime.create(skillsConfigForRuntime(core.activeOptions)),
    () => buildComputerUseToolProviders(core.activeOptions.capabilities?.computerUse)
  )
  let instructionRuntime = new InstructionRuntime(core.activeOptions.capabilities?.instructions)
  const migrationMaintenance = new ScopedMigrationMaintenanceLock()
  let attachmentStore: AttachmentStore | undefined
  const executionLeases = options.serviceManager
    ? new ManagerThreadExecutionLeaseClient(
        options.serviceManager,
        options.runtimeFlavor ?? 'production',
        options.instanceId ?? 'embedded'
      )
    : undefined
  const threadStoreGuardian = new ThreadStoreGuardian({
    dataDir: core.activeOptions.dataDir,
    threadStore: rawThreadStore,
    nowIso
  })
  const threadSnapshots = new ThreadSnapshotStore({
    dataDir: core.activeOptions.dataDir,
    nowIso
  })
  const sessionGuardian = new SessionGuardian({
    dataDir: core.activeOptions.dataDir,
    nowIso
  })
  const harnesses = createHarnessComposition(() => core.activeOptions, {
    // custom-agent `secretEnv` refs resolve against the credential
    // store at spawn/probe time; values never reach config or logs.
    revision: () => core.optionsRevision,
    readinessProofStorePath: join(core.activeOptions.dataDir, 'harness-readiness.json'),
    modelCatalogStorePath: join(core.activeOptions.dataDir, 'harness-model-catalogs.json'),
    resolveProviderCredential: model.resolveLegacyRequestCredentials,
    resolveHarnessCredential: model.resolveHarnessCredential,
    resolveGatewayAliases: async (binding) => freezeHarnessGatewayAliases(await model.modelConnections.snapshot(), binding),
    resolveSecretEnv: harnessSecretRefResolver(model.extensionCredentials)
  })
  // Per-turn `kun-tools` grants + http/stdio MCP descriptors for ACP sessions
  //. One provider is shared across every delegated-runtime build so
  // revocation stays consistent no matter which runtime built the turn.
  const kunToolsMcp = new KunToolsMcpProvider({
    tokens: harnesses.tokens,
    endpoint: () => harnesses.gatewayEndpoint.baseUrl,
    command: kunCommandParts
  })
  // Per-turn `kun-gateway` grants + generated per-harness provider config for
  // ACP children. One resolver shared by every delegated-runtime build.
  const acpCredentialEnv = createAcpCredentialEnv({
    tokens: harnesses.tokens,
    endpoint: () => harnesses.gatewayEndpoint.baseUrl,
    configDir: () => join(core.activeOptions.dataDir, 'acp-gateway'),
    resolveAliases: async (binding) => freezeHarnessGatewayAliases(await model.modelConnections.snapshot(), binding)
  })
  const providerKinds = () =>
    providerKindsForOptions(core.activeOptions, {
      defaultIsAgentSdk,
      defaultIsCursorSdk,
      defaultIsAntigravity
    })
  const turnService = new TurnService({
    withWorkspaceAdmission: async (threadId, operation) => {
      const thread = await (threadStore.getMetadata?.(threadId) ?? threadStore.get(threadId))
      if (!thread) return operation()
      let admitted = false
      try {
        return await withAdeWorkspacePathUse(core.taskWorkspaces, thread.workspace, () => {
          admitted = true
          return operation()
        }, thread.taskWorkspaceId, thread.additionalWorkspaces)
      } catch (error) {
        if (admitted) throw error
        throw new TurnConflictError('Task workspace is unavailable')
      }
    },
    threadStore,
    sessionStore,
    events,
    inflight,
    steering,
    compactor,
    model: timedModelClient,
    usage: usageService,
    prefix,
    attachmentStore: () => attachmentStore,
    resolveReviewRequests: (thread, contexts) => createReviewContextResolver({
      reviews: adeStores.reviews, taskWorkspaces: core.taskWorkspaces
    })(thread, contexts),
    writeDocumentGuard: createWriteDocumentGuard(),
    defaultModel: options.model,
    contextCompaction: options.contextCompaction,
    maxConcurrentTurns: core.activeOptions.runtime?.turnLimits?.maxConcurrentTurns,
    lifecycleFence,
    executionLeases,
    dataDir: core.activeOptions.dataDir,
    snapshots: threadSnapshots,
    onCompacted: (threadId) => delegatedSessions.invalidate(threadId),
    contextWindowModes: core.contextWindowModes,
    contextWindows: core.contextWindows,
    modelCapabilities,
    resolveGraphLeadRun,
    createGraphPlanningDraft: (input) => graphRuntime.createPlanningDraft(input),
	    resolveGraphPlanningDraft: (input) => graphRuntime.resolvePlanningDraft(input),
	    transitionGraphPlanningDraft: (input) =>
	      graphRuntime.transitionPlanningDraft(input),
	    cancelGraphSourceRuns: ({ threadId, sourceTurnId }) =>
	      graphRuntime.cancelSourceTurnRunsExplicitly(threadId, sourceTurnId),
	    migrationMaintenance,
	    ids,
	    nowIso,
	    providerKinds,
	    gatewayAliasProfilesEnabled: () => core.activeOptions.ade?.harnessRouter !== false,
            resolveGatewayAliasModel: (binding) => core.activeOptions.routePools?.find((pool) => pool.id === binding.main.routeId && pool.enabled)?.modelId,
            harnessCatalog: harnesses.catalog
  })
  executionLeases?.setLeaseLostHandler((lease) => {
    turnService.abortTurnExecution(lease.turnId, ownerLeaseExpiredTurnAbortReason(lease))
    void events.syncExternalEvents(lease.threadId).catch(() => undefined)
  })
  const forwardThreadControl = options.serviceManager
    ? (request: Request, threadId: string) => forwardRequestToExecutionOwner({
        manager: options.serviceManager!,
        currentInstanceId: options.instanceId ?? 'embedded',
        request,
        threadId
      })
    : undefined
  const forwardControlById = options.serviceManager
    ? (request: Request, kind: 'approval' | 'user-input', id: string) =>
        forwardRequestToExecutionOwner({
          manager: options.serviceManager!,
          currentInstanceId: options.instanceId ?? 'embedded',
          request,
          control: { kind, id }
        })
    : undefined
  core.abortThreadExecution = (threadId) => turnService.abortThreadExecution(threadId)
  const backgroundShellRuntime = new BackgroundShellRuntime({
    events,
    threadStore,
    turns: turnService,
    nowIso
  })
  const toolCancellationService = new ToolCancellationService(
    turnService,
    toolCancellation,
    nowIso
  )
  const supplyChainTrust = new InMemoryPublisherTrustStore()
  backgroundShellRuntime.bindStopHandler(stopBashSessionById)
  backgroundShellRuntime.bindStdinHandler(async (id, input) => (await writeBashSessionStdin(id, input, 1)) !== null)
  const backgroundShellTool = createBackgroundShellTool({
    listBackgroundSessions: (threadId) => backgroundShellRuntime.listSessions(threadId)
  })
  const withBackgroundShellTools = (
    tools: LocalTool[],
    optionsForTools: KunServeRuntimeOptions = core.activeOptions
  ): LocalTool[] => {
    const outputLimits = toolOutputLimitsForOptions(optionsForTools)
    const mapped = tools.map((tool) =>
      tool.name === 'bash'
        ? createBashLocalTool({
            ...outputLimits,
            backgroundShell: backgroundShellRuntime.bashHooks(),
            backgroundShellDataDir: optionsForTools.dataDir
          })
        : tool
    )
    const withoutBackgroundShell = mapped.filter((tool) => tool.name !== 'background_shell')
    return [...withoutBackgroundShell, backgroundShellTool]
  }
  const reviewDeps = {
    threadStore,
    turns: turnService,
    model: timedModelClient,
    defaultModel: core.activeOptions.model,
    nowIso,
    modelCapabilities,
    profilesForProvider,
	    ...(core.activeOptions.models ? { models: core.activeOptions.models } : {}),
	    ...(core.activeOptions.contextCompaction ? { contextCompaction: core.activeOptions.contextCompaction } : {}),
		    ...(core.tokenEconomy ? { tokenEconomy: core.tokenEconomy } : {}),
	    ...(core.activeOptions.runtime ? { runtime: core.activeOptions.runtime } : {}),
	    ...(core.activeOptions.roles?.codeReviewReasoningEffort
	      ? { reasoningEffort: core.activeOptions.roles.codeReviewReasoningEffort }
	      : {}),
	    ...(core.activeOptions.roles?.codeReviewModel ? { roleModel: core.activeOptions.roles.codeReviewModel } : {}),
	    ...(core.activeOptions.roles?.codeReviewProviderId ? { roleProviderId: core.activeOptions.roles.codeReviewProviderId } : {}),
	    ...(core.activeOptions.roles?.codeReviewAccountId ? { roleAccountId: core.activeOptions.roles.codeReviewAccountId } : {})
	  }
	  const reviewService = new ReviewService(reviewDeps)
	  let webProviders = buildWebToolProviders(core.activeOptions.capabilities?.web, { runtimeOptions: () => core.activeOptions, resolveCredential: resolveCapabilityProviderCredential, nowIso })
	  attachmentStore = createPersistentAttachmentStore(core.activeOptions, nowIso)
  const prepareUsageCarryover = () => seedUsageCarryover({
    threadStore, sessionStore, usageService
  })
  let activeCheckAt = 0
  let activeCheckValue = false
  const hasActiveTurns = async (): Promise<boolean> => {
    if (Date.now() - activeCheckAt < 1_000) return activeCheckValue
    activeCheckValue = (await threadService.list({ includeSide: true }))
      .some((thread) => thread.status === 'running')
    activeCheckAt = Date.now()
    return activeCheckValue
  }
  const maintenanceSlices = createRuntimeMaintenanceSlices({
    dataDir: core.activeOptions.dataDir,
    threads: threadService,
    attachments: () => attachmentStore,
    guardian: sessionGuardian,
    eventIndexRebuild: async () => (await sessionStore.runEventIndexRebuildSlice?.()) ?? true,
    nowIso,
    hasActiveTurns,
    onGuardianReport: async (report) => {
      if (report.messagesBytes <= 32 * 1024 * 1024 || !sessionStore.scheduleItemHistoryCompaction) return
      const thread = await threadService.getMetadata(report.threadId).catch(() => null)
      if (thread && thread.status !== 'running' && thread.status !== 'deleted') {
        sessionStore.scheduleItemHistoryCompaction(report.threadId)
      }
    },
    log: (message) => console.warn(message)
  })
  const pruneUnsentAttachments = async (store: AttachmentStore | undefined): Promise<void> => {
    if (store === attachmentStore) await maintenanceSlices.runAttachmentSlice()
  }
  const backgroundMaintenance = createRuntimeBackgroundMaintenance({
    pruneAttachments: maintenanceSlices.runAttachmentSlice,
    inspectThreads: maintenanceSlices.runGuardianSlice,
    rebuildEventIndex: maintenanceSlices.runEventIndexSlice,
    completions: createMaintenanceCompletionLog(core.activeOptions.dataDir),
    onError: (task, error) => {
      console.warn(`[kun] background ${task} failed:`, error)
    }
  })
  sessionStore.setEventIndexRebuildWake?.(() => backgroundMaintenance.wake())
  let memoryStore = createPersistentMemoryStore(core.activeOptions, nowIso)
  let memoryFeedback = createPersistentMemoryFeedback(core.activeOptions, memoryStore)
  await memoryFeedback?.ready().catch((error) => {
    console.warn('[kun] memory feedback initialization failed:', error)
  })
  const memoryDistillationPending = core.activeOptions.serviceManager
    ? new ManagerRemoteMemoryDistillationPendingStore(core.activeOptions.serviceManager)
    : new MemoryDistillationPendingStore({ dataDir: core.activeOptions.dataDir, nowIso })
  const memoryModels = {
    modelCapabilities,
    modelSnapshot: () => model.modelConnections.snapshot(),
    unsupportedProviderIds: () => [...roomUnsupportedProviderIdsForOptions(core.activeOptions)],
    memoryExtraction: {
      settings: () => core.activeOptions.capabilities?.memory?.extraction,
      assertProviderRevision: (revision: number) => model.modelConnections.assertActiveConfiguration(revision),
      harnessClient: createMemoryHarnessClientFactory({
        harnesses, options: () => core.activeOptions,
        accountSnapshot: () => model.modelConnections.harnessAccounts.snapshot(),
        resolveHarnessCredential: model.resolveHarnessCredential
      })
    }
  }
  const memoryDistillation = new MemoryDistillationCoordinator({
    extraction: memoryModels,
    threads: threadStore,
    model: timedModelClient,
    pending: memoryDistillationPending,
    memoryStore: () => memoryStore,
    usage: usageService,
    events,
    enabled: () => core.activeOptions.capabilities?.memory.enabled === true &&
      core.activeOptions.capabilities.memory.distillation.enabled === true,
    nowIso,
    onDiagnostic: ({ threadId, turnId, message }) => {
      console.warn('[kun] memory distillation failed', { threadId, turnId, message })
    }
  })
  await memoryDistillation.ready()
  const officeCliRunner = createConfiguredOfficeCliRunner({
    binaryPath: process.env.KUN_OFFICECLI_BINARY,
    profileDir: join(core.activeOptions.dataDir, 'officecli-profile')
  })
  const knowledgeBaseService = new KnowledgeBaseService({
    dataDir: core.activeOptions.dataDir,
    threadStore,
    nowIso
  })
  knowledgeBaseService.setOfficeExtractorDependencies({
    ...(officeCliRunner ? { officeCli: officeCliRunner } : {})
  })
	  const migrationService = new RuntimeMigrationService({
	    rootDir: join(core.activeOptions.dataDir, 'migrations', 'exports'),
        historyReferences: core.historyReferences.store,
	    threads: threadService,
	    turns: turnService,
	    sessions: sessionStore,
	    approvals: approvalGate,
	    userInputs: userInputGate,
	    artifactStore,
	    attachmentStore: () => attachmentStore,
	    memoryStore: () => memoryStore,
	    nowIso
	  })
	  const migrationImportService = new RuntimeMigrationImportService({
	    rootDir: join(core.activeOptions.dataDir, 'migrations', 'imports'),
        historyReferences: core.historyReferences.store,
	    threadStore: rawThreadStore,
	    sessionStore: rawSessionStore,
	    maintenance: migrationMaintenance,
	    attachmentStore: () => attachmentStore,
	    artifactStore,
	    memoryStore: () => memoryStore,
	    onThreadImported: (threadId) => delegatedSessions.invalidate(threadId)
	  })
	  let imageGenProviders = buildImageGenToolProviders(core.activeOptions.capabilities?.imageGen, {
	    attachmentStore,
	    nowIso,
	    resolveCredential: resolveCapabilityProviderCredential,
	    proxyUrl: core.activeOptions.modelProxyUrl
	  })
	  let speechGenProviders = buildSpeechGenToolProviders(core.activeOptions.capabilities?.speechGen, {
	    nowIso,
	    resolveCredential: resolveCapabilityProviderCredential,
	    proxyUrl: core.activeOptions.modelProxyUrl
	  })
	  let musicGenProviders = buildMusicGenToolProviders(core.activeOptions.capabilities?.musicGen, {
	    nowIso,
	    resolveCredential: resolveCapabilityProviderCredential,
	    proxyUrl: core.activeOptions.modelProxyUrl
	  })
	  let videoGenProviders = buildVideoGenToolProviders(core.activeOptions.capabilities?.videoGen, {
	    nowIso,
	    resolveCredential: resolveCapabilityProviderCredential,
	    proxyUrl: core.activeOptions.modelProxyUrl
	  })
	  let browserUseProviders = buildBrowserUseToolProviders(core.activeOptions.capabilities?.browserUse)
  const designCanvasProvider = {
    id: 'design-canvas',
    kind: 'gui' as const,
    enabled: true,
    available: true,
    effects: {
      network: false,
      externalWrite: false,
      processExecution: false,
      guiAutomation: true
    },
    // Safe to include in child runs: the tool is still gated per turn by
    // `context.guiDesignCanvas`, so only design-canvas child turns see it.
    tools: [
      ...buildDesignCanvasLocalTools(),
      ...buildDesignMotionLocalTools(),
      ...buildDesignSvgLocalTools(),
      // PPTD → whiteboard conversion; same guiDesignCanvas gating as the
      // design tools, and also available on Design whiteboard turns.
      ...buildPptBoardLocalTools()
    ]
  }
  const pptDeckProvider = buildPptDeckRuntimeProvider(() => core.activeOptions, () => imageGenProviders.available)
  const officeCliProviders = buildOfficeCliToolProviders({
    binaryPath: process.env.KUN_OFFICECLI_BINARY,
    profileDir: join(core.activeOptions.dataDir, 'officecli-profile'),
    ...(officeCliRunner ? { runner: officeCliRunner } : {})
  })
  const adeStores = {
    teams: new FileTeamStore(core.activeOptions.dataDir, nowIso),
    dispatches: new FileDispatchStore(core.activeOptions.dataDir, nowIso),
    questions: new FileQuestionStore(core.activeOptions.dataDir, nowIso),
    notices: new FileWorkerNoticeStore(core.activeOptions.dataDir, nowIso),
    reviews: new FileReviewStore(core.activeOptions.dataDir, nowIso, (p) => ids.next(p), async (id) => {
      const workspace = core.taskWorkspaces.get(id)
      if (!workspace) throw new Error('task workspace not found')
      return captureReviewRevision(id, workspace.path)
    }, artifactStore),
    races: new FileRaceStore(core.activeOptions.dataDir, nowIso)
  }
  await restoreWorkerActivityRows({ teams: adeStores.teams, dispatches: adeStores.dispatches,
    threads: threadStore, activity: core.activityStore, taskWorkspaces: core.taskWorkspaces })
  await reconcileWorkerReviewActivity(
    adeStores.dispatches, core.activityStore, adeStores.teams, core.taskWorkspaces
  )
  const attribution = new AttributionLedger(core.activeOptions.dataDir, nowIso)
  const changeRequests = new ChangeRequestService({
    taskWorkspaces: core.taskWorkspaces,
    teams: adeStores.teams,
    dispatches: adeStores.dispatches,
    nowIso
  })
  const workerCallbacks = new WorkerCallbackService({
    threadStore,
    sessionStore,
    ...adeStores,
    activity: core.activityStore, topicBriefs: core.topicBriefService,
    nowIso,
    idGenerator: () => ids.next('q')
  })
  const terminalAgents = new TerminalAgentRegistry({
    dataDir: core.activeOptions.dataDir,
    activity: core.activityStore,
    nowIso,
    idGenerator: () => ids.next('tu')
  })
  const hookWriter = (unitId: string, hooks: { kind: string; events: string[] }) =>
    writeHookConfig(core.activeOptions.dataDir, unitId, hooks, kunHookCommand())
	  let baseToolProviders = [
    buildGmailToolProvider(gmail, core.threadStore, model.gmailDataPolicy),
    ...(model.githubApp ? [buildGitHubAppProvider(model.githubApp.service, core.threadStore, model.githubApp.mcp)] : []),
    ...(model.figma ? [buildFigmaToolProvider(model.figma.service, model.figma.state)] : []),
    { id: 'execution-tasks', kind: 'built-in' as const, enabled: true, available: true,
      tools: buildExecutionTaskLocalTools(threadService.executionTasks, core.activeOptions.runtime?.executionTaskTools) },
    {
      id: 'builtin',
      kind: 'built-in' as const,
      enabled: true,
      available: true,
      effects: {
        network: false,
        externalWrite: false,
        processExecution: false,
        guiAutomation: false
      },
      tools: withBackgroundShellTools(
        buildDefaultLocalTools({}, builtinToolOptionsForOptions(core.activeOptions)),
        core.activeOptions
      )
    },
    {
      id: 'artifacts',
      kind: 'built-in' as const,
      enabled: true,
      available: true,
      effects: {
        network: false,
        externalWrite: false,
        processExecution: false,
        guiAutomation: false
      },
      tools: [createReadArtifactTool()]
    },
    graphToolsProvider,
    ...mcpProviders.providers,
    ...webProviders.providers,
    ...buildMemoryToolProviders(memoryStore),
    ...buildContextWindowToolProviders({
      service: core.contextWindows,
      mode: contextWindowModeFor(core.contextWindowModes),
      newContextTransition: (context, args) => core.contextWindowTransition.asToolTransition(context.model?.id)(context, args)
    }),
    ...buildContextCompactToolProviders({
      mode: contextWindowModeFor(core.contextWindowModes),
      compact: core.contextCompact.asTool()
    }),
    ...buildThreadHistoryToolProviders({ sessionStore, threadStore }),
    buildKnowledgeToolProvider(knowledgeBaseService),
    createWorkerCallbackToolProvider(workerCallbacks),
    ...buildSkillToolProviders(skillRuntime),
    ...imageGenProviders.providers,
    ...speechGenProviders.providers,
    ...musicGenProviders.providers,
    ...videoGenProviders.providers,
    ...officeCliProviders,
    pptDeckProvider,
    designCanvasProvider,
    // NOTE: computer_use is intentionally NOT in baseToolProviders — host
    // control must not be delegable to subagents. browser_use follows the
    // same primary-only rule and is added to the main registry below.
  ]
  // Builtin hooks are first-party and always assembled before config hooks.
  // The design-quality linter folds findings into write/edit results so the
  // model self-corrects; config-loaded command hooks run after it.
	  let resolvedHooks = [
	    ...buildBuiltinHooks({ quality: core.activeOptions.quality ?? DEFAULT_QUALITY_CONFIG }),
	    ...resolveConfiguredHooks(core.activeOptions.hooks)
	  ]
	  let childRegistry = new CapabilityRegistry(baseToolProviders)
  const childToolHost = new LocalToolHost({
    threadStore,
    registry: childRegistry,
    readTracker: true,
    ...(executionLeases ? { leaseAuthority: executionLeases } : {}),
    ...(resolvedHooks.length ? { hooks: resolvedHooks } : {})
  })
  const defaultIsAgentSdk = process.env.KUN_RUNTIME_PROVIDER_KIND === 'agent-sdk'
  const defaultIsAntigravity = process.env.KUN_RUNTIME_PROVIDER_KIND === 'antigravity-cli'
  const defaultIsCursorSdk = process.env.KUN_RUNTIME_PROVIDER_KIND === 'cursor-sdk'
  return {
    model,
    gmail,
    agentDispatchService,
    taskSuggestionService,
    migrationMaintenance,
    executionLeases,
    turnService,
    forwardThreadControl,
    forwardControlById,
    backgroundShellRuntime,
    toolCancellationService,
    supplyChainTrust,
    backgroundShellTool,
    withBackgroundShellTools,
    reviewService,
    pruneUnsentAttachments,
    backgroundMaintenance,
    prepareUsageCarryover,
    threadStoreGuardian,
    threadSnapshots,
    sessionGuardian,
    migrationService,
    migrationImportService,
    knowledgeBaseService,
    memoryDistillation,
    memoryModels,
    designCanvasProvider,
    officeCliProviders,
    officeCli: { runner: officeCliRunner, providers: officeCliProviders },
    childToolHost,
    adeStores,
    attribution,
    changeRequests,
    workerCallbacks,
    terminalAgents,
    hookWriter,
    defaultIsAgentSdk,
    defaultIsAntigravity,
    defaultIsCursorSdk,
    harnesses,
    kunToolsMcp,
    acpCredentialEnv,
    providerKinds,
    get mcpProviders() { return mcpProviders },
    set mcpProviders(value: typeof mcpProviders) { mcpProviders = value },
    get skillRuntime() { return skillRuntime },
    set skillRuntime(value: typeof skillRuntime) { skillRuntime = value },
    get instructionRuntime() { return instructionRuntime },
    set instructionRuntime(value: typeof instructionRuntime) { instructionRuntime = value },
    get attachmentStore() { return attachmentStore },
    set attachmentStore(value: typeof attachmentStore) { attachmentStore = value },
    get memoryStore() { return memoryStore },
    set memoryStore(value: typeof memoryStore) { memoryStore = value },
    get memoryFeedback() { return memoryFeedback },
    set memoryFeedback(value: typeof memoryFeedback) { memoryFeedback = value },
    get webProviders() { return webProviders },
    set webProviders(value: typeof webProviders) { webProviders = value },
    get imageGenProviders() { return imageGenProviders },
    set imageGenProviders(value: typeof imageGenProviders) { imageGenProviders = value },
    get speechGenProviders() { return speechGenProviders },
    set speechGenProviders(value: typeof speechGenProviders) { speechGenProviders = value },
    get musicGenProviders() { return musicGenProviders },
    set musicGenProviders(value: typeof musicGenProviders) { musicGenProviders = value },
    get videoGenProviders() { return videoGenProviders },
    set videoGenProviders(value: typeof videoGenProviders) { videoGenProviders = value },
    get computerUseProviders() { return computerUseProviders },
    set computerUseProviders(value: typeof computerUseProviders) {
      computerUseProviders = value
    },
    get browserUseProviders() { return browserUseProviders },
    set browserUseProviders(value: typeof browserUseProviders) { browserUseProviders = value },
    get baseToolProviders() { return baseToolProviders },
    set baseToolProviders(value: typeof baseToolProviders) { baseToolProviders = value },
    get resolvedHooks() { return resolvedHooks },
    set resolvedHooks(value: typeof resolvedHooks) { resolvedHooks = value },
    get childRegistry() { return childRegistry },
    set childRegistry(value: typeof childRegistry) { childRegistry = value }
  }
}
