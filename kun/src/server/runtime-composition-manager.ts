import {
  HARNESS_CAPABILITY_KEYS,
  unsupported,
  type HarnessCapabilities,
  type HarnessCapabilityStatuses
} from '../contracts/harness-capabilities.js'
import type { ManagerRuntimeDeps } from '../ade/manager-runtime.js'
import { createManagerToolProvider } from '../adapters/tool/manager-tool-provider.js'
import { TeamBudgetGate } from '../ade/team-budget.js'
import { ManagerRuntime } from '../ade/manager-runtime.js'
import { verifyUltraIntegration } from '../ade/ultra-quality.js'
import { reportLanguage } from '../ade/user-report.js'
import { ActivityHibernation } from '../services/activity-hibernation.js'
import { createQuotaSnapshot } from '../ade/quota-snapshot.js'
import { costTierFromPricing } from '../ade/worker-selector.js'
import { createApprovedChecksResolver } from '../workspace-tasks/approved-setup.js'
import { effectiveCapabilitiesForRoute } from '../harness/effective-capabilities.js'
import { harnessDefaultsFor } from '../harness/harness-defaults.js'
import type { HarnessRoute } from '../contracts/harness.js'
import type { HarnessRuntimeMap } from '../harness/harness-router.js'
import type { DelegationRuntime } from '../delegation/delegation-runtime.js'
import type { AgentRoster } from '../delegation/agent-roster.js'
import type { createRuntimeServices } from './runtime-composition-services.js'
import type { FileReviewStore } from '../ade/review-store.js'
import { reanchorWorkspaceComments } from '../ade/review-reanchor.js'
import { createAttributionObserver } from '../ade/attribution-observer.js'
import type { TaskWorkspaceService } from '../workspace-tasks/task-workspace-service.js'
import type {
  HarnessListDeps,
  HarnessProviderModelGroup
} from '../ade/tools/harness-list.js'
import { isModelConnectionProfileUsable } from '../contracts/model-connections.js'
import { configuredHarnessModel } from '../harness/harness-route-resolution.js'
import { providerModelIds } from './routes/model-gateway-core.js'
import { exposableProvider } from '../domain/model-gateway-export-policy.js'

type RuntimeServices = Awaited<ReturnType<typeof createRuntimeServices>>

export function noHarnessCapabilities(): HarnessCapabilities {
  return {
    statuses: Object.fromEntries(
      HARNESS_CAPABILITY_KEYS.map((key) => [key, unsupported('not-implemented')])
    ) as HarnessCapabilityStatuses,
    facts: { sandbox: 'none', usageReporting: 'none', compactionOwner: 'none' }
  }
}

export function createCapabilitiesForRoute(
  catalog: Pick<ManagerRuntimeDeps['catalog'], 'get'>,
  harnessRuntimeMap: HarnessRuntimeMap
): (route: HarnessRoute) => Promise<HarnessCapabilities> {
  return (route) => {
    const def = catalog.get(route.harnessId)
    return Promise.resolve(def
      ? effectiveCapabilitiesForRoute(
          def,
          harnessRuntimeMap.get()[def.transport],
          route.providerId
        )
      : noHarnessCapabilities())
  }
}

/**
 * Provider-pool access shared by worker-route validation and `harness_list`:
 * reads the modelConnections snapshot, tolerating snapshot failures
 * as "no providers" so the manager tools degrade to static lists.
 */
export function createProviderPoolAccess(
  modelConnections: Pick<RuntimeServices['model'], 'modelConnections'>['modelConnections']
): {
  providers: () => Promise<HarnessProviderModelGroup[]>
  poolEntry: NonNullable<ManagerRuntimeDeps['providerPool']>
} {
  const profiles = async () => (await Promise.all([
    modelConnections.snapshot().catch(() => undefined),
    modelConnections.harnessAccounts?.snapshot().catch(() => undefined)
  ])).flatMap((snapshot) => snapshot?.providers.filter(isModelConnectionProfileUsable) ?? [])
  const providers = async () =>
    (await profiles()).map((provider) => ({
      providerId: provider.id,
      label: provider.name,
      kind: provider.kind,
      gatewayExportable: exposableProvider(provider),
      models: providerModelIds(provider)
    }))
  const poolEntry = async (providerId: string) => {
    const provider = (await profiles())
      .find((candidate) => candidate.id === providerId)
    return provider ? { kind: provider.kind, models: providerModelIds(provider), gatewayExportable: exposableProvider(provider) } : undefined
  }
  return { providers, poolEntry }
}

/**
 * `harness_list` deps: catalog + detector + runtime map plus the
 * cached probe read and provider pool for per-credential-mode model lists.
 */
export function createHarnessListDeps(input: {
  services: Pick<RuntimeServices, 'harnesses'>
  harnessRuntimeMap: HarnessRuntimeMap
  listProfiles: () => Array<{
    name: string
    model?: string
    providerId?: string
    description?: string
  }>
  providers?: () => Promise<HarnessProviderModelGroup[]>
  gatewayAliasModel?: HarnessListDeps['gatewayAliasModel']
}): HarnessListDeps {
  return {
    catalog: input.services.harnesses.catalog,
    readiness: input.services.harnesses.readiness,
    detector: input.services.harnesses.detector,
    runtimes: input.harnessRuntimeMap,
    probedModels: (definition) => input.services.harnesses.probedModels(definition),
    ...(input.providers ? { providers: input.providers } : {}),
    profiles: input.listProfiles,
    gatewayAliasModel: input.gatewayAliasModel
  }
}

/**
 * ADE manager control plane wiring: assembles ManagerRuntime
 * deps from the composition composites. The runtime fills
 * isolated/unattended/routeHealth/managerRoute/language per call.
 */
export function createManagerRuntime(input: {
  services: Pick<RuntimeServices, 'adeStores' | 'harnesses' | 'workerCallbacks' | 'attribution' | 'agentDispatchService'>
  core: Pick<
    RuntimeServices['model']['core'],
    | 'taskWorkspaces'
    | 'activityStore'
    | 'activeOptions'
    | 'modelCapabilities'
    | 'artifactStore'
    | 'events'
    | 'topicBriefService'
    | 'projectBoardService'
  >
  delegationRuntime: DelegationRuntime | undefined
  harnessRuntimeMap: HarnessRuntimeMap
  agentRoster: AgentRoster
  listQuota(): ReturnType<RuntimeServices['model']['providerQuotaService']['list']>
} & Omit<
  ManagerRuntimeDeps,
  | 'teams' | 'dispatches' | 'questions' | 'taskWorkspaces' | 'activity' | 'catalog'
  | 'detector' | 'capabilitiesForRoute' | 'delegation' | 'selector'
  | 'allowUnattendedFullAccess' | 'teamLimits' | 'managerMayApprove'
  | 'workerCallbacks' | 'language' | 'roster'
>): ManagerRuntime {
  const {
    services,
    core,
    delegationRuntime,
    harnessRuntimeMap,
    agentRoster,
    listQuota,
    ...runtimeDeps
  } = input
  // AI line attribution: file-change items feed the ledger.
  wireAttributionObserver(core, services, runtimeDeps.threads, runtimeDeps.nowIso)
  const deps: ManagerRuntimeDeps = {
    ...runtimeDeps,
    ...services.adeStores,
    // The raw notice store in adeStores only persists; the caller's sink is
    // the wake-up coordinator that actually tells the manager.
    notices: runtimeDeps.notices,
    taskWorkspaces: core.taskWorkspaces,
    activity: core.activityStore,
    delegation: delegationRuntime,
    roster: agentRoster,
    catalog: services.harnesses.catalog,
    detector: services.harnesses.detector,
    capabilitiesForRoute: createCapabilitiesForRoute(
      services.harnesses.catalog,
      harnessRuntimeMap
    ),
    language: () => Intl.DateTimeFormat().resolvedOptions().locale,
    agentDispatchService: input.services.agentDispatchService,
    topicBriefs: core.topicBriefService,
    isAutopilot: (threadId) => core.topicBriefService.isAutopilot(threadId),
    ensureDispatchSeq: (workspace, intentId) => core.projectBoardService.ensureDispatchSeq(workspace, intentId),
    canStartNewWork: () => core.activeOptions.capabilities?.subagents?.enabled !== false,
    allowUnattendedFullAccess: () => core.activeOptions.ade?.allowUnattendedFullAccess === true,
    teamLimits: () => core.activeOptions.ade?.limits,
    teamBudgetPolicy: () => core.activeOptions.ade?.budget,
    teamBudget: runtimeDeps.teamBudget
      ?? (runtimeDeps.usage ? new TeamBudgetGate(runtimeDeps.usage) : undefined),
    workerCallbacks: services.workerCallbacks,
    managerMayApprove: () => core.activeOptions.ade?.managerMayApprove === true,
    // Approved worktree.checks runner — digest-bound like setup.
    checks: {
      approvedChecks: createApprovedChecksResolver({
        approvedEntries: () => core.activeOptions.ade?.approvedWorktreeConfigs ?? []
      }),
      artifacts: core.artifactStore
    },
    harnessDefaults: (harnessId) =>
      harnessDefaultsFor(core.activeOptions.harnesses, harnessId),
    selector: {
      configuredModel: (id, source, mode) => configuredHarnessModel(core.activeOptions, id, source, mode),
      gatewayAliasModel: (binding) => core.activeOptions.routePools?.find((pool) => pool.id === binding.main.routeId && pool.enabled)?.modelId,
      // The worker selector scores the same roster catalog every lane reads.
      profiles: (workspace) => agentRoster.catalogDocuments({ workspace }),
      quota: createQuotaSnapshot({ list: listQuota }),
      agentOrder: () => core.activeOptions.harnesses?.agentOrder ?? [],
      modelCostTier: (route) =>
        costTierFromPricing(core.modelCapabilities(route.model, route.providerId).pricing)
    }
  }
  // HTTP/UI and the manager share the service, stores and live approval resolver.
  core.taskWorkspaces.setIntegrationGate((record, reviewed) =>
    verifyUltraIntegration(deps, record, reviewed, reportLanguage(deps.language?.()) === 'zh'))
  return new ManagerRuntime(deps)
}

/**
 * Activity stall + dormancy scanner. A dormant
 * worker keeps its session binding; the next turn resumes natively or
 * falls back to portable through the delegated session coordinator.
 */
export function createActivityHibernation(input: {
  core: Pick<
    RuntimeServices['model']['core'],
    'activityStore' | 'activeOptions' | 'acpConnectionPool'
  >
  managerRuntime: ManagerRuntime
  catalog: Pick<ManagerRuntimeDeps['catalog'], 'get'>
}): ActivityHibernation {
  const { core, managerRuntime, catalog } = input
  const hibernation = new ActivityHibernation(
    {
      apply: (unitId, patch) => core.activityStore.apply(unitId, patch, 'inferred'),
      list: () => core.activityStore.list(),
      lastEventAt: (unitId) => core.activityStore.lastEventAt(unitId),
      hasOpenWork: (row) => managerRuntime.hasOpenWork(row.unitId),
      // Structured harnesses always continue portably; terminal agents
      // resume only when the harness declares `terminal.resumeArgs`.
      canResume: (row) =>
        row.kind === 'worker' ||
        (row.kind === 'terminal-agent' &&
          (catalog.get(row.harnessId)?.terminal?.resumeArgs?.length ?? 0) > 0),
      releaseResident: (row) => core.acpConnectionPool?.releaseForUnit(row.threadId)
    },
    {
      thresholds: () => {
        const ade = core.activeOptions.ade
        return {
          enabled: ade?.hibernation?.enabled !== false,
          dormantMs: (ade?.hibernation?.idleMinutes ?? 30) * 60_000,
          stallStructuredMs: (ade?.stall?.structuredMinutes ?? 10) * 60_000,
          stallTerminalMs: (ade?.stall?.terminalMinutes ?? 20) * 60_000
        }
      }
    }
  )
  hibernation.start()
  return hibernation
}

/**
 * Task-workspace change side-effects: deliver dispatches queued while the
 * workspace was provisioning, and re-anchor unresolved review
 * comments after every fresh capture.
 */
export function wireTaskWorkspaceChange(
  taskWorkspaces: Pick<TaskWorkspaceService, 'onChange'>,
  managerRuntime: ManagerRuntime,
  reviews: FileReviewStore
): void {
  taskWorkspaces.onChange((record) => {
    void managerRuntime.handleWorkspaceChange(record).catch((error) =>
      console.warn('[kun] ade workspace-change delivery failed:', error))
    if (record.state === 'captured' && record.patchArtifactId) {
      void reanchorWorkspaceComments(reviews, record).catch((error) =>
        console.warn('[kun] ade review reanchor failed:', error))
    }
  })
}

/**
 * AI line attribution: file-change tool items from every runtime
 * feed the per-workspace ledger through the recorder's observer tap.
 */
export function wireAttributionObserver(
  core: Pick<RuntimeServices['model']['core'], 'events' | 'taskWorkspaces'>,
  services: Pick<RuntimeServices, 'attribution' | 'adeStores'>,
  threads: Parameters<typeof createAttributionObserver>[0]['threads'],
  nowIso: () => string
): void {
  core.events.addObserver(createAttributionObserver({
    ledger: services.attribution,
    taskWorkspaces: core.taskWorkspaces,
    threads,
    teams: services.adeStores.teams,
    dispatches: services.adeStores.dispatches,
    nowIso
  }))
}

/** ADE manager tool surface + workspace review wiring. */
export function registerAdeManagerTooling(input: {
  registry: { registerProvider(provider: unknown): void }
  managerRuntime: ManagerRuntime
  services: RuntimeServices
  harnessRuntimeMap: HarnessRuntimeMap
  delegationRuntime?: DelegationRuntime
  providerPool: {
    providers: HarnessListDeps['providers']
  }
  core: RuntimeServices['model']['core']
}): ReturnType<typeof createManagerToolProvider> {
  const provider = createManagerToolProvider({
      manager: input.managerRuntime,
      harnessList: createHarnessListDeps({
        services: input.services,
        harnessRuntimeMap: input.harnessRuntimeMap,
        listProfiles: () => input.delegationRuntime?.listProfiles() ?? [],
        providers: input.providerPool.providers,
        gatewayAliasModel: (binding) => input.core.activeOptions.routePools?.find((pool) => pool.id === binding.main.routeId && pool.enabled)?.modelId
      }),
      managerMayApprove: () =>
        input.core.activeOptions.ade?.managerMayApprove === true,
      canStartNewWork: () => input.core.activeOptions.capabilities?.subagents?.enabled !== false,
      advancedCollaborationEnabled: () => input.core.activeOptions.ade?.enabled === true,
      race: input.managerRuntime.raceServiceDeps,
      checks: input.managerRuntime.checkRunnerDeps,
      topicBriefs: input.core.topicBriefService
    })
  input.registry.registerProvider(provider)
  wireTaskWorkspaceChange(
    input.core.taskWorkspaces,
    input.managerRuntime,
    input.services.adeStores.reviews
  )
  return provider
}
