import { bindAgentSend } from './agent-render-timing'
import type { GuiDesignArtifactMessageContext } from '../store/chat-store-message-types'
import type { PaperTurnContext } from '@shared/paper/paper-turn-context'
import type { HarnessGatewayBinding } from '../../../../kun/src/contracts/harness-gateway-binding.js'
import { harnessAccountKind } from '../../../../kun/src/contracts/harness-accounts.js'
import { learningSession } from '../term-learning/learning-preference'
import { getKunThreadDetail } from './kun-runtime-thread-detail'
import type { AgentProvider, NormalizedThread } from './types'
import type { WriteTurnContext } from './write-turn-context'
import type { ThreadListOptions, ThreadListPage } from './provider-types'
import { getKunRuntimeSettings } from '@shared/app-settings-kun-defaults'
import type {
  ApprovalPolicy as KunApprovalPolicy,
  ApprovalReviewer as KunApprovalReviewer,
  SandboxMode as KunSandboxMode
} from '@shared/app-settings'
import {
  KUN_HEALTH_PATH,
  KUN_THREADS_CONTENT_SEARCH_PATH,
  kunThreadEventsPath,
  kunThreadTurnsPath,
  normalizeThreadMode,
  type KunThreadMode
} from '@shared/kun-endpoints'
import { runtimeErrorToError } from '@shared/runtime-error'
import { createKunActivityClient } from './kun-activity-client'
import { createKunTaskWorkspaceClient } from './kun-task-workspace-client'
import { createKunReviewClient } from './kun-review-client'
import { createKunTeamsClient } from './kun-teams-client'
import { createKunHarnessesClient } from './kun-harnesses-client'
import { extraRootsForWorkspace } from '../lib/code-workspace-folder-lookup'
import { additionalWorkspacesForThread, readCodeWorkspaceFolderSets } from '../lib/code-workspace-folder-sets'
import {
  workspaceDirectoryExists,
  workspaceMissingError
} from '../lib/workspace-availability'
import type {
  CoreStartTurnResponseJson,
  CoreThreadJson,
  CoreThreadSummaryJson
} from './kun-contract'
import { buildQuery, threadFromCore } from './kun-mapper'
import { rendererRuntimeClient } from './runtime-client'
import { sharedDefaultModelSelection } from './kun-runtime-shared-default'
import type { ComposerContextAttachment } from '@kun/extension-api'
import { KunRuntimeThreadServices } from './kun-runtime-thread-services'
import { readRuntimeError, readRuntimeJson } from './kun-runtime-services'
import { harnessAgentRequestField } from '../lib/harness-native-agent'
import { harnessSettingsRequestField } from '../lib/harness-session-settings'
import type {
  DesignDocumentTarget,
  DesignImagePlacementTarget,
  DesignTaskProfile,
  DesignTaskProfileInput
} from './design-task-profile'

/**
 * GUI-side adapter for the Kun HTTP/SSE contract.
 *
 * The provider owns renderer orchestration only: HTTP calls, SSE
 * reconnection, and approval policy decisions. DTO and chat-block
 * mapping live in `kun-contract.ts` and `kun-mapper.ts`.
 */
/** One conversation whose message content matched a deep-search term. */
export type ThreadContentMatch = {
  threadId: string
  title: string
  workspace: string
  snippet: string
  updatedAt: string
  kind?: 'goal' | 'todo' | 'scheduled' | 'missed'
}

function logRuntimeProbeFailure(path: string, status: number): void {
  void (async () => {
    let baseUrl: string | undefined
    try {
      const settings = await rendererRuntimeClient.getSettings()
      const port = settings.agents.kun.port
      if (typeof port === 'number' && Number.isFinite(port) && port > 0) {
        baseUrl = `http://127.0.0.1:${port}`
      }
    } catch {
      // Probe logging is best-effort; the thrown health error is the user path.
    }
    if (typeof window.kunGui?.logError !== 'function') return
    await window.kunGui.logError('runtime-probe', 'Kun runtime health probe failed', {
      path,
      status,
      ...(baseUrl ? { baseUrl } : {})
    })
  })()
}

export class KunRuntimeProvider extends KunRuntimeThreadServices implements AgentProvider {
  readonly id = 'kun' as const
  readonly displayName = 'Kun'

  // Store-driven sends carry a durable snapshot. Direct provider clients can
  // retry a lost POST too; remember just the preference, never the session id.
  private readonly codePreferences = new Map<string, boolean>()

  private codePreference(threadId: string, requestId?: string, snapshot?: boolean): boolean {
    const id = requestId?.trim()
    if (!id) return snapshot ?? Boolean(learningSession())
    const key = JSON.stringify([threadId, id])
    const prior = this.codePreferences.get(key)
    if (prior !== undefined) return prior
    const enabled = snapshot ?? Boolean(learningSession())
    this.codePreferences.set(key, enabled)
    if (this.codePreferences.size > 256) this.codePreferences.delete(this.codePreferences.keys().next().value!)
    return enabled
  }

  getCapabilities(): {
    interrupt: boolean
    stream: boolean
    approvals: boolean
    attachFiles: boolean
    review: boolean
  } {
    return { interrupt: true, stream: true, approvals: true, attachFiles: true, review: true }
  }

  private supportsDesignPatterns = false

  async connect(): Promise<void> {
    this.supportsDesignPatterns = false
    const health = await rendererRuntimeClient.runtimeRequest(KUN_HEALTH_PATH, 'GET')
    if (health.ok) {
      try {
        this.supportsDesignPatterns = JSON.parse(health.body)?.designPatternVersion === 1
      } catch { /* A legacy probe may only return a status string. */ }
      return
    }
    logRuntimeProbeFailure(KUN_HEALTH_PATH, health.status)
    throw runtimeErrorToError(readRuntimeError(health.body, `runtime unhealthy (${health.status || 0})`))
  }

  /**
   * Deep-search conversation message content across recent threads in every
   * project. Returns one snippet per matching conversation, most recently
   * updated first; each match carries the workspace it belongs to.
   */
  async searchThreadContent(
    query: string,
    options: { limit?: number; workspace?: string; followUp?: boolean; signal?: AbortSignal } = {}
  ): Promise<ThreadContentMatch[]> {
    const normalized = query.trim()
    if (options.followUp ? !options.workspace : !normalized) return []
    const params = new URLSearchParams({
      q: normalized,
      limit: String(options.limit ?? 12),
      ...(options.workspace && { workspace: options.workspace }),
      ...(options.followUp && { view: 'followUp' })
    })
    const path = KUN_THREADS_CONTENT_SEARCH_PATH + '?' + params.toString()
    const response = options.signal
      ? await rendererRuntimeClient.runtimeRequest(path, 'GET', undefined, { signal: options.signal })
      : await rendererRuntimeClient.runtimeRequest(path, 'GET')
    if (!response.ok) {
      throw runtimeErrorToError(readRuntimeError(response.body, 'failed to search thread content'))
    }
    const body = readRuntimeJson<{ matches: ThreadContentMatch[] }>(
      response.body,
      'runtime returned an invalid thread content search response'
    )
    return Array.isArray(body.matches) ? body.matches : []
  }

  async listThreads(options: ThreadListOptions = {}): Promise<NormalizedThread[]> {
    const threads: NormalizedThread[] = []
    let cursor = options.cursor
    do {
      const page = await this.listThreadsPage({
        ...options,
        limit: options.limit ?? 500,
        ...(cursor ? { cursor } : {})
      })
      if (options.workbenchScope && page.workbenchScopeApplied !== true) {
        throw new Error(options.workbenchScope === 'code'
          ? 'Kun runtime does not support the unified Code workbench query'
          : 'Kun runtime does not support the Work workbench query')
      }
      threads.push(...page.threads)
      cursor = page.hasMore ? page.nextCursor : undefined
    } while (cursor)
    return threads
  }

  async listThreadsPage(options: ThreadListOptions = {}): Promise<ThreadListPage> {
    const query = buildQuery({
      limit: options.limit,
      search: options.search,
      include_archived: options.includeArchived,
      archived_only: options.archivedOnly,
      include: options.includeSide ? 'side' : undefined,
      cursor: options.cursor,
      workspace: options.workspace,
      workspace_mode: options.workspaceMode,
      workbench_scope: options.workbenchScope,
      lean: options.lean === true ? '1' : undefined
    })
    // Repeatable `workspaces` params carry the project's worktree roots; each
    // root must keep its own encoded value (paths can contain commas).
    const extra = (options.workspaces ?? [])
      .map((value) => value.trim())
      .filter(Boolean)
      .slice(0, 64)
      .map((value) => `workspaces=${encodeURIComponent(value)}`)
      .join('&')
    const suffix = extra ? `${query ? '&' : '?'}${extra}` : ''
    const response = await rendererRuntimeClient.runtimeRequest(`/v1/threads${query}${suffix}`, 'GET')
    if (!response.ok) {
      throw runtimeErrorToError(readRuntimeError(response.body, 'failed to list threads'))
    }
    const body = readRuntimeJson<{
      threads: CoreThreadSummaryJson[]
      workbenchScope?: 'code' | 'work'
      nextCursor?: string
      hasMore?: boolean
      total?: number
      indexStatus?: { status: 'not_started' | 'running' | 'ready' | 'failed' | 'unavailable'; indexed: number; total: number }
    }>(
      response.body,
      'runtime returned an invalid thread list response'
    )
    return {
      threads: body.threads.map(threadFromCore),
      ...(options.workbenchScope ? { workbenchScopeApplied: body.workbenchScope === options.workbenchScope } : {}),
      nextCursor: body.nextCursor,
      hasMore: body.hasMore === true,
      total: body.total,
      ...(body.indexStatus ? { indexStatus: body.indexStatus } : {})
    }
  }

  /** Execution-unit activity surface. */
  private readonly activity = createKunActivityClient()
  readonly getActivitySnapshot = this.activity.getActivitySnapshot
  readonly pollActivity = this.activity.pollActivity
  readonly ackActivity = this.activity.ackActivity
  readonly dismissActivity = this.activity.dismissActivity
  readonly pinActivity = this.activity.pinActivity
  readonly reportActivityForeground = this.activity.reportActivityForeground
  readonly listPendingApprovals = this.activity.listPendingApprovals

  /** Host task-workspace surface. */
  private readonly taskWorkspaces = createKunTaskWorkspaceClient()
  readonly listTaskWorkspaces = this.taskWorkspaces.listTaskWorkspaces
  readonly createTaskWorkspace = this.taskWorkspaces.createTaskWorkspace
  readonly retryTaskWorkspace = this.taskWorkspaces.retryTaskWorkspace
  readonly getTaskWorkspaceDiff = this.taskWorkspaces.getTaskWorkspaceDiff
  readonly getTaskWorkspaceDiffFile = this.taskWorkspaces.getTaskWorkspaceDiffFile
  readonly getTaskWorkspaceAttribution = this.taskWorkspaces.getTaskWorkspaceAttribution
  readonly getChangeRequest = this.taskWorkspaces.getChangeRequest
  readonly createChangeRequest = this.taskWorkspaces.createChangeRequest
  readonly getTaskWorkspaceIntegratePreview = this.taskWorkspaces.getTaskWorkspaceIntegratePreview
  readonly integrateTaskWorkspace = this.taskWorkspaces.integrateTaskWorkspace
  readonly getTaskWorkspace = this.taskWorkspaces.getTaskWorkspace
  readonly previewTaskWorkspaceReclaim = this.taskWorkspaces.previewTaskWorkspaceReclaim
  readonly reclaimTaskWorkspace = this.taskWorkspaces.reclaimTaskWorkspace
  readonly keepTaskWorkspace = this.taskWorkspaces.keepTaskWorkspace
  readonly previewTaskWorkspaceDiscard = this.taskWorkspaces.previewTaskWorkspaceDiscard
  readonly discardTaskWorkspace = this.taskWorkspaces.discardTaskWorkspace
  readonly cleanupTaskWorkspace = this.taskWorkspaces.cleanupTaskWorkspace
  readonly listPreservedBranches = this.taskWorkspaces.listPreservedBranches

  private readonly teams = createKunTeamsClient()
  readonly getTeamOverview = this.teams.getTeamOverview
  readonly answerTeamQuestion = this.teams.answerTeamQuestion
  readonly getTeamWorker = this.teams.getTeamWorker
  readonly controlTeamWorker = this.teams.controlTeamWorker
  readonly getRaceComparison = this.teams.getRaceComparison
  readonly decideRace = this.teams.decideRace
  readonly discardRaceOthers = this.teams.discardRaceOthers
  readonly runTeamWorkerChecks = this.teams.runTeamWorkerChecks

  private readonly harnesses = createKunHarnessesClient()
  readonly listHarnesses = this.harnesses.listHarnesses
  readonly listHarnessModels = this.harnesses.listHarnessModels
  readonly probeHarness = this.harnesses.probeHarness
  readonly testHarness = this.harnesses.testHarness
  readonly probeHarnessDefinition = this.harnesses.probeHarnessDefinition
  readonly storeHarnessSecret = this.harnesses.storeHarnessSecret
  readonly deleteHarnessSecret = this.harnesses.deleteHarnessSecret

  private readonly reviews = createKunReviewClient()
  readonly listReviewComments = this.reviews.listReviewComments
  readonly createReviewComment = this.reviews.createReviewComment
  readonly updateReviewComment = this.reviews.updateReviewComment
  readonly sendReview = this.reviews.sendReview

  /** Rebuild a recorded handoff brief on demand. */
  async getHandoffPreview(threadId: string, turnId: string): Promise<{
    turnId: string
    reason: string
    mode: string
    from: { harnessName: string; model?: string }
    to: { harnessName: string; model?: string }
    brief: string
    briefDigest: string
    recordedBriefDigest: string
  }> {
    const response = await rendererRuntimeClient.runtimeRequest(
      `/v1/threads/${encodeURIComponent(threadId)}/handoff-preview${buildQuery({ turnId })}`,
      'GET'
    )
    if (!response.ok) {
      throw runtimeErrorToError(readRuntimeError(response.body, 'failed to load handoff preview'))
    }
    return readRuntimeJson(response.body, 'runtime returned an invalid handoff preview')
  }

  async createThread(input: Parameters<AgentProvider['createThread']>[0]): Promise<NormalizedThread> {
    const settings = await rendererRuntimeClient.getSettings()
    const runtime = getKunRuntimeSettings(settings)
    const workspace = (input.workspace || settings.workspaceRoot || '').trim()
    if (!workspace || !(await workspaceDirectoryExists(workspace))) {
      throw new Error(workspaceMissingError())
    }
    const sharedDefault = await sharedDefaultModelSelection()
    // Native logins, named SDK slots and granted aliases are not HTTP model
    // connections. Never fill their provider/account from the shared default.
    const harnessNativeLogin = Boolean(input.harnessId?.trim()) && input.credentialMode === 'native-login'
    const sdkLogin = harnessAccountKind(input.harnessId ?? '', input.credentialMode ?? '')
    const namedSlot = sdkLogin && input.providerId?.trim() !== 'default' ? input.providerId?.trim() : undefined
    const alias = input.credentialMode === 'kun-gateway' && Boolean(input.gatewayBinding)
    const inheritWithoutProvider = input.routeIntent === 'inherit' && !input.providerId?.trim()
    const useRegistry = !harnessNativeLogin && !sdkLogin && !alias && !inheritWithoutProvider
    const requestedProviderId = useRegistry ? input.providerId?.trim() || sharedDefault.providerId : namedSlot
    const requestedModel = input.model?.trim() ||
      (useRegistry && requestedProviderId === sharedDefault.providerId ? sharedDefault.model : undefined)
    const requestedProfile = sharedDefault.providers?.find((profile) =>
      profile.id === requestedProviderId
    )
    const requestedAccountId = useRegistry
      ? input.accountId?.trim() || requestedProfile?.accountId ||
        (requestedProviderId === sharedDefault.providerId ? sharedDefault.accountId : undefined)
      : namedSlot ? input.accountId?.trim() : undefined
    if (
      useRegistry && sharedDefault.registryAvailable &&
      (
        !requestedProviderId ||
        !requestedModel ||
        !requestedProfile?.configured ||
        (requestedProfile.models.length > 0 && !requestedProfile.models.includes(requestedModel))
      )
    ) {
      throw new Error('No connected model is selected. Connect a provider or choose an available shared model first.')
    }
    const additionalWorkspaces = additionalWorkspacesForThread(
      workspace,
      input.additionalWorkspaces ?? extraRootsForWorkspace(workspace, readCodeWorkspaceFolderSets())
    )
    const response = await rendererRuntimeClient.runtimeRequest(
      '/v1/threads',
      'POST',
      JSON.stringify({
        workspace,
        ...(additionalWorkspaces.length ? { additionalWorkspaces } : {}),
        title: input.title,
        ...(input.titleAuto !== undefined ? { titleAuto: input.titleAuto } : {}),
        ...(input.agentSurface ? { agentSurface: input.agentSurface } : {}),
        ...(input.workspaceMode ? { workspaceMode: input.workspaceMode } : {}),
        ...(input.collaboration ? { collaboration: input.collaboration } : {}),
        ...(input.routeIntent ? { routeIntent: input.routeIntent } : {}),
        ...(input.workspaceIsolation ? { workspaceIsolation: input.workspaceIsolation } : {}),
        ...(input.projectDefaultsRevision
          ? { projectDefaultsRevision: input.projectDefaultsRevision } : {}),
        ...(input.harnessId?.trim() ? { harnessId: input.harnessId.trim() } : {}),
        ...(input.credentialMode ? { credentialMode: input.credentialMode } : {}),
        ...(input.gatewayBinding ? { gatewayBinding: input.gatewayBinding } : {}),
        ...(input.taskWorkspaceId?.trim() ? { taskWorkspaceId: input.taskWorkspaceId.trim() } : {}),
        model: requestedModel || (harnessNativeLogin ? 'default' : runtime.model),
        mode: normalizeThreadMode(input.mode),
        approvalPolicy: runtime.approvalPolicy,
        sandboxMode: runtime.sandboxMode,
        approvalReviewer: runtime.approvalReviewer,
        modelRequestCaptureEnabled: runtime.llmDebug.defaultThreadCaptureEnabled,
        ...(requestedProviderId
          ? { providerId: requestedProviderId }
          : {}),
        ...(requestedAccountId ? { accountId: requestedAccountId } : {}),
        ...(input.agentId?.trim() ? { agentId: input.agentId.trim() } : {}),
        ...(input.systemPrompt?.trim() ? { systemPrompt: input.systemPrompt.trim() } : {})
      })
    )
    if (!response.ok) {
      throw runtimeErrorToError(readRuntimeError(response.body, 'failed to create thread'))
    }
    return threadFromCore(readRuntimeJson<CoreThreadJson>(
      response.body,
      'runtime returned an invalid thread response'
    ))
  }

  getThreadDetail: AgentProvider['getThreadDetail'] = getKunThreadDetail

  async sendUserMessage(
    threadId: string,
    text: string,
    options?: {
      clientRequestId?: string
      guiCodeLearning?: boolean
      expectedLatestTurnId?: string | null
      quotaLease?: string
      /** Renderer-only: recheck after asynchronous preparation, before the POST. */
      submissionGuard?: () => boolean
      mode?: KunThreadMode
      orchestration?: 'direct' | 'graph'
      model?: string
      providerId?: string
      accountId?: string
      /** ADE harness override for this turn; absent inherits the thread. */
      harnessId?: string
      inheritHarnessPreferences?: boolean
      /** Harness credential path; absent = the harness's default. */
      gatewayBinding?: HarnessGatewayBinding; credentialMode?: 'native-login' | 'provider' | 'kun-gateway'
      reasoningEffort?: string
      serviceTier?: 'priority' | 'ultrafast'
      subagentResume?: { childId: string; expectedResumeCount: number }
      messageSource?: 'design_continuation'
      displayText?: string
      guiPlan?: {
        operation: 'draft' | 'refine'
        workspaceRoot: string
        relativePath: string
        planId: string
        sourceRequest?: string
        title?: string
      }
      guiDesignCanvas?: boolean
      guiExcalidrawCanvas?: boolean
      guiDesignMode?: boolean
      persona?: string
      agentSurface?: 'code' | 'write' | 'design'
      approvalPolicy?: KunApprovalPolicy
      sandboxMode?: KunSandboxMode
      approvalReviewer?: KunApprovalReviewer
      designProfile?: DesignTaskProfileInput
      designDocumentTarget?: DesignDocumentTarget
      designImagePlacementTarget?: DesignImagePlacementTarget
      guiDesignArtifact?: GuiDesignArtifactMessageContext
      attachmentIds?: string[]
      /** Queue this turn durably when the thread already has an active turn. */
      enqueueIfBusy?: boolean
      scheduledFor?: string
      scheduleTimeZone?: string
      scheduleMissedPolicy?: 'pause' | 'send_immediately'
      workspaceCheckpointId?: string
      workspaceCheckpointRequestId?: string
      fileReferences?: Array<{ path: string; relativePath: string; name: string; kind?: 'file' | 'directory' }>
      composerContexts?: ComposerContextAttachment[]
      ackNoticeIds?: string[]
      /** Managed plan-build turn; Kun enforces isolated-worktree admission. */
      planBuild?: boolean
      paperContext?: PaperTurnContext
      writeContext?: WriteTurnContext
    }
  ): Promise<{
    turnId: string
    threadId: string
    userMessageItemId?: string
    status?: 'queued' | 'running' | 'completed' | 'failed' | 'aborted'
    queuedPosition?: number
    scheduledFor?: string
    scheduleTimeZone?: string
    scheduleMissedPolicy?: 'pause' | 'send_immediately'
    agentSurface?: 'code' | 'write' | 'design'
    threadAgentSurface?: 'code' | 'write' | 'design'
    designProfile?: DesignTaskProfile
    designDocumentTarget?: DesignDocumentTarget
  }> {
    const mode = options?.mode
    const guiCodeLearning = (options?.agentSurface ?? 'code') === 'code' && mode !== 'plan' &&
      !options?.guiDesignMode && !options?.guiDesignArtifact && !options?.guiDesignCanvas &&
      !options?.guiExcalidrawCanvas && this.codePreference(threadId, options?.clientRequestId, options?.guiCodeLearning)
    const settings = await rendererRuntimeClient.getSettings()
    const runtime = getKunRuntimeSettings(settings)
    const selectedModel = options?.model?.trim() ||
      (mode === 'plan' ? runtime.planModel?.trim() : '')
    const selectedProviderId = options?.providerId?.trim() ||
      (mode === 'plan' ? runtime.planProviderId?.trim() : '')
    const selectedAccountId = options?.accountId?.trim() ||
      (mode === 'plan' ? runtime.planAccountId?.trim() : '')
    const body: Record<string, unknown> = {
      prompt: text,
      ...(options?.quotaLease ? { quotaLease: options.quotaLease } : {}),
      ...(options?.expectedLatestTurnId !== undefined ? { expectedLatestTurnId: options.expectedLatestTurnId } : {}),
      ...(options?.clientRequestId?.trim()
        ? { clientRequestId: options.clientRequestId.trim() }
        : {}),
      ...(options?.enqueueIfBusy === true ? { enqueueIfBusy: true } : {}),
      ...(options?.scheduledFor?.trim() ? { scheduledFor: options.scheduledFor.trim() } : {}),
      ...(options?.scheduleTimeZone?.trim() ? { scheduleTimeZone: options.scheduleTimeZone.trim() } : {}),
      ...(options?.scheduleMissedPolicy ? { scheduleMissedPolicy: options.scheduleMissedPolicy } : {}),
      ...(options?.orchestration === 'graph' ? { orchestration: 'graph' } : {}),
      clientSurface: 'gui',
      ...(selectedModel ? { model: selectedModel } : {}),
      ...(selectedProviderId ? { providerId: selectedProviderId } : {}),
      ...(selectedAccountId ? { accountId: selectedAccountId } : {}),
      ...(options?.harnessId?.trim() ? { harnessId: options.harnessId.trim(),
        ...(options.inheritHarnessPreferences === false ? {} : {
          ...harnessAgentRequestField(options.harnessId), ...harnessSettingsRequestField(options.harnessId)
        }) } : {}),
      ...(options?.credentialMode ? { credentialMode: options.credentialMode } : {}),
      ...(options?.gatewayBinding ? { gatewayBinding: options.gatewayBinding } : {}),
      approvalPolicy: options?.approvalPolicy ?? runtime.approvalPolicy,
      sandboxMode: options?.sandboxMode ?? runtime.sandboxMode,
      approvalReviewer: options?.approvalReviewer ?? runtime.approvalReviewer
    }
    if (options?.subagentResume) {
      body.subagentResume = options.subagentResume
      body.messageSource = 'subagent_resume'
    } else if (options?.messageSource === 'design_continuation') {
      body.messageSource = options.messageSource
    }
    if (options?.reasoningEffort?.trim()) {
      body.reasoningEffort = options.reasoningEffort.trim()
    }
    if (options?.serviceTier === 'priority' || options?.serviceTier === 'ultrafast') {
      body.serviceTier = options.serviceTier
    }
    if (options?.displayText?.trim() && options.displayText.trim() !== text.trim()) {
      body.displayText = options.displayText.trim()
    }
    if (mode === 'agent' || mode === 'plan') {
      body.mode = mode
    }
    if (guiCodeLearning) body.guiCodeLearning = true
    if (options?.guiPlan) {
      body.guiPlan = {
        operation: options.guiPlan.operation,
        workspaceRoot: options.guiPlan.workspaceRoot,
        relativePath: options.guiPlan.relativePath,
        planId: options.guiPlan.planId,
        sourceRequest: options.guiPlan.sourceRequest,
        title: options.guiPlan.title
      }
    }
    // A capability hint for this desktop turn, never a program path or permission.
    // Probe metadata only. Missing IPC must not prevent ordinary chat from sending.
    if (options?.agentSurface !== 'write' && mode !== 'plan' && !options?.guiExcalidrawCanvas &&
        options?.guiDesignArtifact?.kind !== 'svg' && typeof window !== 'undefined' && window.kunGui?.blenderStatus) {
      const status = await window.kunGui.blenderStatus().catch(() => null)
      if (status) body.guiBlender = true
    }
    if (options?.guiDesignCanvas) {
      body.guiDesignCanvas = true
    }
    if (options?.guiExcalidrawCanvas) {
      body.guiExcalidrawCanvas = true
    }
    if (options?.guiDesignMode) {
      body.guiDesignMode = true
    }
    if (options?.planBuild) {
      body.planBuild = true
    }
    if (options?.persona?.trim()) {
      body.persona = options.persona.trim()
    }
    if (options?.agentSurface) {
      body.agentSurface = options.agentSurface
    }
    if (options?.designProfile) {
      const { patternSnapshot, ...legacy } = options.designProfile
      body.designProfile = patternSnapshot && !this.supportsDesignPatterns ? legacy : options.designProfile
    }
    if (options?.designDocumentTarget) {
      body.designDocumentTarget = options.designDocumentTarget
    }
    if (options?.designImagePlacementTarget) {
      body.designImagePlacementTarget = options.designImagePlacementTarget
    }
    if (options?.guiDesignArtifact) {
      body.guiDesignArtifact = options.guiDesignArtifact
    }
    if (options?.attachmentIds?.length) {
      body.attachmentIds = options.attachmentIds
    }
    if (options?.workspaceCheckpointId?.trim()) {
      body.workspaceCheckpointId = options.workspaceCheckpointId.trim()
    }
    if (options?.workspaceCheckpointRequestId?.trim()) {
      body.workspaceCheckpointRequestId = options.workspaceCheckpointRequestId.trim()
    }
    if (options?.fileReferences?.length) {
      body.fileReferences = options.fileReferences
    }
    if (options?.composerContexts?.length) {
      body.composerContexts = options.composerContexts
    }
    if (options?.ackNoticeIds?.length) {
      body.ackNoticeIds = options.ackNoticeIds
    }
    if (options?.paperContext) body.paperContext = options.paperContext
    if (options?.writeContext) {
      body.writeContext = options.writeContext
    }
    if (options?.submissionGuard?.() === false) {
      throw runtimeErrorToError({ code: 'conflict', message: 'The pending handoff is no longer current.' })
    }
    const payload = JSON.stringify(body)
    const sent = performance.now()
    const response = await rendererRuntimeClient.runtimeRequest(
      kunThreadTurnsPath(threadId),
      'POST',
      payload
    )
    if (!response.ok) {
      throw runtimeErrorToError(readRuntimeError(response.body, 'failed to start turn'))
    }
    const parsed = readRuntimeJson<CoreStartTurnResponseJson>(
      response.body,
      'runtime returned an invalid turn response'
    )
    if (options?.expectedLatestTurnId !== undefined &&
        (parsed?.threadId !== threadId || typeof parsed.turnId !== 'string' || !parsed.turnId.trim())) {
      throw new Error('runtime returned an invalid turn response')
    }
    if (parsed.threadId === threadId && parsed.status !== 'queued' && !options?.scheduledFor && options?.harnessId !== 'kun') {
      bindAgentSend(threadId, parsed.turnId, sent)
    }
    return {
      threadId: parsed.threadId,
      ...(parsed.status ? { status: parsed.status } : {}),
      ...(parsed.queuedPosition !== undefined ? { queuedPosition: parsed.queuedPosition } : {}),
      ...(parsed.scheduledFor ? { scheduledFor: parsed.scheduledFor } : {}),
      ...(parsed.scheduleTimeZone ? { scheduleTimeZone: parsed.scheduleTimeZone } : {}),
      ...(parsed.scheduleMissedPolicy ? { scheduleMissedPolicy: parsed.scheduleMissedPolicy } : {}),
      turnId: parsed.turnId,
      userMessageItemId: parsed.userMessageItemId,
      ...(parsed.agentSurface ? { agentSurface: parsed.agentSurface } : {}),
      ...(parsed.threadAgentSurface
        ? { threadAgentSurface: parsed.threadAgentSurface }
        : {}),
      ...(parsed.designProfile ? { designProfile: parsed.designProfile } : {}),
      ...(parsed.designDocumentTarget
        ? { designDocumentTarget: parsed.designDocumentTarget }
        : {})
    }
  }

}

export { KunSseSubscriptionError } from './kun-runtime-sse-subscription'
export { kunThreadEventsPath }
