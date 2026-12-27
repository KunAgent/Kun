import { InMemoryApprovalGate } from '../adapters/in-memory-approval-gate.js'
import { InMemoryEventBus } from '../adapters/in-memory-event-bus.js'
import { InMemorySessionStore } from '../adapters/in-memory-session-store.js'
import { InMemoryThreadStore } from '../adapters/in-memory-thread-store.js'
import { InMemoryUserInputGate } from '../adapters/in-memory-user-input-gate.js'
import { setSystemPrompt, type ImmutablePrefix } from '../cache/immutable-prefix.js'
import type { ModelCapabilityMetadata } from '../contracts/capabilities.js'
import { readOnlyToolCeiling } from '../contracts/ade.js'
import { ChildRunFailureSchema, type ChildRunFailure } from '../contracts/subagent-retry.js'
import {
  DEFAULT_APPROVAL_REVIEWER,
  type ApprovalPolicy,
  type ApprovalReviewer,
  type SandboxMode
} from '../contracts/policy.js'
import type { RuntimeTuningConfig } from '../config/kun-config.js'
import { AgentLoop } from '../loop/agent-loop.js'
import { normalizeRoleReasoningEffort } from '../loop/reasoning-effort.js'
import type {
  ContextCompactionConfig,
  ModelConfig,
  ModelContextProfile
} from '../loop/model-context-profile.js'
import { ContextCompactor } from '../loop/context-compactor.js'
import { InflightTracker } from '../loop/inflight-tracker.js'
import { SteeringQueue } from '../loop/steering-queue.js'
import type { TokenEconomyConfig } from '../loop/token-economy.js'
import type { MemoryStore } from '../memory/memory-store.js'
import type { MemoryRetrievalFeedbackTarget } from '../memory/memory-retrieval-feedback.js'
import type { ArtifactStore } from '../artifacts/artifact-store.js'
import type { AttachmentStore } from '../attachments/attachment-store.js'
import type { ModelClient } from '../ports/model-client.js'
import { RandomIdGenerator } from '../ports/id-generator.js'
import type { ApprovalGate } from '../ports/approval-gate.js'
import type { ApprovalReviewPort } from '../ports/approval-review.js'
import type { SessionStore } from '../ports/session-store.js'
import type { ThreadStore } from '../ports/thread-store.js'
import type { ToolHost } from '../ports/tool-host.js'
import { findTurnLimitStop } from '../adapters/session-event-query.js'
import type { SkillRuntime } from '../skills/skill-runtime.js'
import type { InstructionRuntime } from '../instructions/instruction-runtime.js'
import { RuntimeEventRecorder } from '../services/runtime-event-recorder.js'
import { ThreadService } from '../services/thread-service.js'
import { isHostShutdownTurnSuspension, TurnService } from '../services/turn-service.js'
import { UsageService } from '../services/usage-service.js'
import { submittedDesignTaskProfile } from '../domain/design-task-profile.js'
import type { ChildRunExecutor } from './delegation-runtime.js'
import {
  ChildResultExecutionError,
  childResultSource,
  materializeChildResult
} from './child-result-materializer.js'
import { buildFastContextEvidencePack } from './fast-context-evidence.js'
import { createFastContextToolHost } from './fast-context-tool-host.js'
import { resolveChildEpisodeLimits, shouldUseFastContextEpisodeBudget } from './child-episode-limits.js'
import { withGlobalSubagentTools } from './subagent-global-tool-policy.js'
import {
  childContinuationEvidence,
  childToolEvidence,
  fastContextFinalAnswer,
  findChildFailure
} from './child-agent-result-support.js'

export type { ChildDelegatedRuntimeFactory } from './child-delegated-runtime-factory.js'
import type { ChildDelegatedRuntimeFactory } from './child-delegated-runtime-factory.js'

export type ChildAgentExecutorOptions = {
  providerKinds?: () => import('../harness/resolve-turn-harness.js').ProviderKindsView
  harnessCatalog?: import('../services/turn-service-core.js').TurnServiceDeps['harnessCatalog']
  model: ModelClient
  toolHost: ToolHost
  prefix: ImmutablePrefix
  defaultModel: string
  models?: ModelConfig
  contextCompaction?: ContextCompactionConfig
  approvalPolicy?: ApprovalPolicy
  sandboxMode?: SandboxMode
  approvalReviewer?: ApprovalReviewer
  tokenEconomy?: TokenEconomyConfig
  runtime?: RuntimeTuningConfig
  nowIso?: () => string
  modelCapabilities?: (model: string, providerId?: string) => ModelCapabilityMetadata
  profilesForProvider?: (
    providerId: string | undefined
  ) => readonly ModelContextProfile[]
  skillRuntime?: SkillRuntime
  instructionRuntime?: InstructionRuntime
  memoryStore?: MemoryStore
  memoryFeedback?: MemoryRetrievalFeedbackTarget
  attachmentStore?: () => AttachmentStore | undefined
  artifactStore?: ArtifactStore
  /** Runtime-owned approval channel shared with the HTTP decision endpoint. */
  approvalGate?: ApprovalGate
  /** Isolated automatic reviewer used when the inherited reviewer is `agent`. */
  approvalReview?: ApprovalReviewPort
  /**
   * Host-owned provider-native runtime composition. The callback receives the
   * already narrowed child capability envelope and child turn services.
   */
  createDelegatedRuntime?: ChildDelegatedRuntimeFactory
  /**
   * Persistence wiring. When the main runtime's stores + event recorder are
   * supplied, the child runs as a persisted `relation: 'side'` thread on the
   * shared event bus: its full session (reasoning, tool calls, results) is
   * queryable via `getThreadDetail(childId)` and streams live to UI
   * subscribers. The thread is hidden from the default thread list (the store
   * filters `side`). When omitted (e.g. in unit tests) the child falls back to
   * throwaway in-memory stores, preserving full isolation.
   */
  sessionStore?: SessionStore
  threadStore?: ThreadStore
  events?: RuntimeEventRecorder
  /**
   * Shared runtime usage ledger. When supplied, child usage counts live in the
   * runtime aggregate under the child thread id; tests that omit it keep an
   * isolated throwaway counter.
   */
  usage?: UsageService
}

export function createChildAgentExecutor(options: ChildAgentExecutorOptions): ChildRunExecutor {
  const nowIso = options.nowIso ?? (() => new Date().toISOString())
  // Keep the same stores/ledger across automatic continuations, including
  // embedded in-memory executors. Child ids still isolate their histories.
  const sessionStore: SessionStore = options.sessionStore ?? new InMemorySessionStore()
  const threadStore: ThreadStore = options.threadStore ?? new InMemoryThreadStore()
  const events =
    options.events ??
    (() => {
      const eventBus = new InMemoryEventBus()
      return new RuntimeEventRecorder({
        eventBus,
        sessionStore,
        allocateSeq: (threadId) => eventBus.allocateSeq(threadId),
        nowIso
      })
    })()
  const usage = options.usage ?? new UsageService()
  return async (input) => {
    const fastContextTaskCount = input.fastContextTasks?.length ?? 1
    const toolHost = input.fastContext
      ? createFastContextToolHost(options.toolHost, fastContextTaskCount, {
        ...(input.fastContextHintPaths ? { hintPaths: input.fastContextHintPaths } : {}),
        ...(input.fastContextTasks ? { tasks: input.fastContextTasks } : {})
      })
      : options.toolHost
    // Fast Context source calls are confined to a parent-minted read scope.
    // An omitted scope still means the captured workspace only, never the host,
    // unless the parent explicitly granted host-wide reads.
    const allowHostReads = input.security?.allowHostReads === true &&
      input.security.allowedReadPaths === undefined
    const allowedReadPaths = input.fastContext
      ? input.security?.allowedReadPaths ?? (allowHostReads ? undefined : ['.'])
      : input.security?.allowedReadPaths
    const blockedSkillIds = unique([
      ...(input.security?.blockedSkillIds ?? []),
      ...(input.blockedSkills ?? [])
    ])
    const attachmentStore = options.attachmentStore?.()
    const ids = new RandomIdGenerator()
    const inflight = new InflightTracker()
    const steering = new SteeringQueue()
    const compactor = new ContextCompactor({
      contextCompaction: options.contextCompaction,
      models: options.models,
      profilesForProvider: options.profilesForProvider
    })
    const turns = new TurnService({
      ...(!input.fastContext ? { providerKinds: options.providerKinds, harnessCatalog: options.harnessCatalog } : {}),
      threadStore,
      sessionStore,
      events,
      inflight,
      steering,
      compactor,
      ids,
      ...(attachmentStore ? { attachmentStore: () => attachmentStore } : {}),
      nowIso
    })
    const threads = new ThreadService({
      threadStore,
      sessionStore,
      events,
      ids,
      nowIso
    })
    // Every ordinary allow-list is an upper bound. Global host-owned child
    // capabilities are added only after that narrowing and remain subject to
    // the parent snapshot plus explicit tool/provider deny-lists.
    const ordinaryAllowedToolNames = intersectDefinedLists(
      input.toolPolicy === 'readOnly' ? readOnlyToolCeiling(input.executionUnit) : undefined,
      input.fastContext ? ['grep', 'glob', 'read'] : undefined,
      input.allowedTools,
      input.security?.allowedToolNames
    )
    const blockedToolNames = unique([
      ...(input.security?.blockedToolNames ?? []),
      ...(input.blockedTools ?? [])
    ])
    const blockedProviderIds = unique([
      ...(input.security?.blockedProviderIds ?? []),
      ...(input.blockedMcpServers ?? []).map((serverId) => `mcp:${serverId}`)
    ])
    const forcedAllowedToolNames = withGlobalSubagentTools({
      allowedToolNames: ordinaryAllowedToolNames,
      parentAllowedToolNames: input.security?.allowedToolNames,
      blockedToolNames,
      parentAllowedProviderIds: input.security?.allowedProviderIds,
      parentBlockedProviderIds: blockedProviderIds,
      fastContext: input.fastContext === true
    })
    // A custom system prompt augments the base prefix (kun tool/safety
    // conventions stay) on a distinct fingerprint, so same-agent calls still
    // hit the prompt cache; cross-agent reuse is intentionally given up.
    // omitBasePrompt replaces the base with the role prompt when present.
    const source = input.source
    if (source && source.prompt !== input.prompt) {
      throw new Error('child source prompt must exactly match the delegated prompt')
    }
    if (source?.agentSurface && input.agentSurface && source.agentSurface !== input.agentSurface) {
      throw new Error('child source surface must match the delegated surface')
    }
    const agentSurface = source?.agentSurface ?? input.agentSurface
    const rolePrompt = input.systemPrompt?.trim()
    const childPrefix = rolePrompt
      ? setSystemPrompt(
        options.prefix,
        input.omitBasePrompt === true
          ? rolePrompt
          : `${options.prefix.systemPrompt}\n\n${rolePrompt}`.trim()
      )
      : options.prefix
    const model = input.model?.trim() || options.defaultModel
    const approvalPolicy = input.approvalPolicy ?? options.approvalPolicy ?? 'auto'
    const sandboxMode = input.sandboxMode ?? options.sandboxMode
    const approvalReviewer =
      input.approvalReviewer ?? options.approvalReviewer ?? DEFAULT_APPROVAL_REVIEWER
    // Provider-native SDKs own separate shell/search tool catalogs. Fast
    // Context deliberately stays in Kun's managed loop so its exact source
    // tool allow-list, semaphore, and result bounds cannot be bypassed.
    const delegated = input.fastContext ? undefined : options.createDelegatedRuntime?.({
      threads,
      turns,
      sessionStore,
      threadStore,
      events,
      ids,
      prefix: childPrefix,
      toolPolicy: input.toolPolicy,
      ...(input.security?.allowedModelProviderIds
        ? { allowedModelProviderIds: input.security.allowedModelProviderIds }
        : {}),
      ...(input.security?.allowedModelIds
        ? { allowedModelIds: input.security.allowedModelIds }
        : {}),
      ...(forcedAllowedToolNames ? { allowedToolNames: forcedAllowedToolNames } : {}),
      ...(input.security?.allowedProviderIds
        ? { allowedProviderIds: input.security.allowedProviderIds }
        : {}),
      ...(input.security?.allowedSkillIds
        ? { allowedSkillIds: input.security.allowedSkillIds }
        : {}),
      ...(allowedReadPaths
        ? { allowedReadPaths }
        : {}),
      ...(allowHostReads ? { allowHostReads: true } : {}),
      ...(input.security?.allowedWritePaths
        ? { allowedWritePaths: input.security.allowedWritePaths }
        : {}),
      ...(input.security?.allowedArtifactIds
        ? { allowedArtifactIds: input.security.allowedArtifactIds }
        : {}),
      ...(blockedToolNames.length ? { blockedToolNames } : {}),
      ...(blockedProviderIds.length ? { blockedProviderIds } : {}),
      ...(blockedSkillIds.length ? { blockedSkillIds } : {}),
      skillsEnabled: input.skillsEnabled !== false,
      instructionsEnabled: input.security?.instructionsEnabled !== false,
      memoryEnabled: input.security?.memoryEnabled !== false
    })
    const loop = new AgentLoop({
      threadStore,
      sessionStore,
      approvalGate: options.approvalGate ?? new InMemoryApprovalGate(),
      ...(options.approvalReview ? { approvalReview: options.approvalReview } : {}),
      userInputGate: new InMemoryUserInputGate(),
      model: options.model,
      toolHost,
      ...(delegated?.delegated ? { sdkRuntime: delegated.delegated } : {}),
      ...(delegated?.router ? { harnessRouter: delegated.router } : {}),
      usage,
      events,
      turns,
      inflight,
      steering,
      compactor,
      prefix: childPrefix,
      ids,
      nowIso,
      ...(forcedAllowedToolNames ? { forcedAllowedToolNames } : {}),
      ...(input.security?.allowedModelProviderIds
        ? { allowedModelProviderIds: input.security.allowedModelProviderIds }
        : {}),
      ...(input.security?.allowedModelIds
        ? { allowedModelIds: input.security.allowedModelIds }
        : {}),
      ...(input.security?.allowedProviderIds ? { allowedProviderIds: input.security.allowedProviderIds } : {}),
      ...(input.security?.allowedSkillIds ? { allowedSkillIds: input.security.allowedSkillIds } : {}),
      ...(allowedReadPaths
        ? { allowedReadPaths }
        : {}),
      ...(allowHostReads ? { allowHostReads: true } : {}),
      ...(input.security?.allowedWritePaths
        ? { allowedWritePaths: input.security.allowedWritePaths }
        : {}),
      ...(input.security?.allowedArtifactIds
        ? { allowedArtifactIds: input.security.allowedArtifactIds }
        : {}),
      ...(blockedToolNames.length ? { blockedToolNames } : {}),
      ...(blockedProviderIds.length ? { blockedProviderIds } : {}),
      ...(blockedSkillIds.length ? { blockedSkillIds } : {}),
      ...(options.modelCapabilities ? { modelCapabilities: options.modelCapabilities } : {}),
      ...(input.fastContext !== true && input.skillsEnabled !== false && options.skillRuntime
        ? { skillRuntime: options.skillRuntime }
        : {}),
      ...(input.fastContext !== true && options.instructionRuntime && input.security?.instructionsEnabled !== false
        ? { instructionRuntime: options.instructionRuntime }
        : {}),
      ...(input.fastContext !== true && options.memoryStore && input.security?.memoryEnabled !== false
        ? { memoryStore: options.memoryStore }
        : {}),
      ...(input.fastContext !== true && options.memoryFeedback && input.security?.memoryEnabled !== false
        ? { memoryFeedback: options.memoryFeedback }
        : {}),
      ...(attachmentStore ? { attachmentStore } : {}),
      ...(options.artifactStore ? { artifactStore: options.artifactStore } : {}),
      ...(options.contextCompaction ? { contextCompaction: options.contextCompaction } : {}),
      ...(options.tokenEconomy ? { tokenEconomy: options.tokenEconomy } : {}),
      readOnlyChild: input.toolPolicy === 'readOnly' && !input.fastContext,
      turnLimits: resolveChildEpisodeLimits(
        options.runtime?.turnLimits,
        shouldUseFastContextEpisodeBudget({ fastContext: input.fastContext }),
        input.ultraInvestigation
      ),
      ...(input.fastContext
        ? {
            fastContext: true,
            fastContextScopeId: input.parentThreadId,
            fastContextTasks: input.fastContextTasks,
            fastContextTaskCount
          }
        : {}),
      ...(options.runtime?.toolStorm ? { toolStorm: options.runtime.toolStorm } : {}),
      ...(options.runtime?.toolArgumentRepair ? { toolArgumentRepair: options.runtime.toolArgumentRepair } : {})
    })

    const title = childThreadTitle(input.childId, input.label, input.profile)
    // Worker/side threads belong to the parent's workspace mode: a child of an
    // ADE thread stays in ADE and never leaks into the Code listing.
    const parentThread = input.resumeChild
      ? null
      : (threadStore.getMetadata
          ? await threadStore.getMetadata(input.parentThreadId)
          : await threadStore.get(input.parentThreadId))
    const thread = input.resumeChild
      ? await threadStore.get(input.childId)
      : await threads.create({
        collaboration: { enabled: false },
        title,
        workspace: input.workspace?.trim() || '~',
        model,
        mode: 'agent',
        approvalPolicy,
        ...(sandboxMode ? { sandboxMode } : {}),
        approvalReviewer,
        ...(parentThread?.workspaceMode ? { workspaceMode: parentThread.workspaceMode } : {}),
        // Route the child to the profile's provider. ThreadService threads
        // providerId into every ModelRequest, and the executor's model is the
        // MultiProviderModelClient, so this single field is all routing needs.
        ...(!input.gatewayBinding && input.providerId ? { providerId: input.providerId } : {}),
        ...(input.accountId ? { accountId: input.accountId } : {}),
        // Persist the resolved profile id so the GUI can label explore/side
        // sessions (e.g. return-bar "viewing explore process").
        ...(input.profile?.trim() ? { agentId: input.profile.trim() } : {}),
        // ADE workers pin the dispatch's harness so resumes reuse the engine.
        ...(input.harnessId ? { harnessId: input.harnessId } : {}),
        ...(input.credentialMode ? { credentialMode: input.credentialMode } : {}),
        ...(input.gatewayBinding ? { gatewayBinding: input.gatewayBinding } : {})
      }, {
        id: input.childId,
        title,
        // Persist as a side branch of the parent: hidden from the default thread
        // list, but loadable on demand so the user can open the subagent's own
        // session from the parent's delegate_task card.
        relation: 'side',
        parentThreadId: input.parentThreadId,
        // Host-only ADE worker/team identity; callbacks never trust args.
        ...(input.executionUnit ? { executionUnit: input.executionUnit } : {})
      })
    if (!thread) throw new Error(`child thread ${input.childId} no longer exists`)
    if (input.resumeChild && (thread.relation !== 'side' || thread.parentThreadId !== input.parentThreadId)) {
      throw new Error(`child thread ${input.childId} is not a side thread of the expected parent`)
    }
    const parentDesignProfile = agentSurface === 'design' && !thread.designProfile
      ? (parentThread ?? (threadStore.getMetadata
          ? await threadStore.getMetadata(input.parentThreadId)
          : await threadStore.get(input.parentThreadId)))?.designProfile
      : undefined
    const designAdmission = parentDesignProfile
      ? {
          designProfile: submittedDesignTaskProfile(parentDesignProfile),
          designDocumentTarget: parentDesignProfile.documentTarget
        }
      : undefined
    // A profile preamble rides in the prompt body (not the system prompt) so
    // the cached stable prefix stays byte-identical to the main agent's.
    const promptBase = source
      ? source.prompt
      : input.promptPreamble?.trim()
      ? `${input.promptPreamble.trim()}\n\n${input.prompt}`
      : input.prompt
    const prompt = input.returnFormat === 'evidence'
      ? `${promptBase}\n\nReturn a concise evidence-based conclusion. Inspect the task with tools so the parent can verify the result.`
      : promptBase
    if (input.serviceTier === 'priority') {
      // Mirror the main loop's service-tier gating so users are not silently
      // charged for a "fast" request the routed model cannot honor.
      const capabilityProviderId = input.providerId?.trim().toLowerCase() === 'default'
        ? undefined
        : input.providerId
      const capabilities = options.modelCapabilities?.(model, capabilityProviderId)
      if (!capabilities?.serviceTiers?.includes('priority')) {
        console.warn(`[kun] fast (serviceTier=priority) requested but unsupported for child model=${model}${input.providerId ? ` provider=${input.providerId}` : ''}`)
      }
    }
    const started = await turns.startTurn({
      threadId: thread.id,
      request: {
        prompt,
        ...(input.clientRequestId ? { clientRequestId: input.clientRequestId } : {}),
        ...(source?.displayText !== undefined ? { displayText: source.displayText } : {}),
        ...(source?.attachmentIds.length ? { attachmentIds: source.attachmentIds } : {}),
        ...(source?.composerContexts.length ? { composerContexts: source.composerContexts } : {}),
        ...(source?.fileReferences.length ? { fileReferences: source.fileReferences } : {}),
        model,
        clientSurface: input.guiDesignCanvas || input.guiExcalidrawCanvas ? 'gui' : input.clientSurface ?? 'api',
        ...(!input.gatewayBinding && input.providerId ? { providerId: input.providerId } : {}),
        ...(input.harnessId ? { harnessId: input.harnessId } : {}),
        ...(input.credentialMode ? { credentialMode: input.credentialMode } : {}),
        ...(input.gatewayBinding ? { gatewayBinding: input.gatewayBinding } : {}),
        ...(input.accountId ? { accountId: input.accountId } : {}),
        approvalPolicy,
        ...(sandboxMode ? { sandboxMode } : {}),
        approvalReviewer,
        mode: 'agent',
        reasoningEffort: normalizeRoleReasoningEffort(input.reasoningEffort),
        ...(input.serviceTier ? { serviceTier: input.serviceTier } : {}),
        ...(input.guiDesignCanvas ? { guiDesignCanvas: true } : {}),
        ...(input.guiExcalidrawCanvas ? { guiExcalidrawCanvas: true } : {}),
        ...(agentSurface ? { agentSurface } : {}),
        ...(designAdmission ?? {}),
        // Child runs have no independent interactive surface for structured prompts.
        disableUserInput: true
      }
    }, {
      ...(input.controlPrompt?.trim()
        ? { runtimeContext: { kind: 'host-control', content: input.controlPrompt.trim() } }
        : {})
    })
    const abortChild = (): void => {
      console.warn(`[kun] foreground subagent parent abort received child=${thread.id} turn=${started.turnId} parentThread=${input.parentThreadId} parentTurn=${input.parentTurnId}`)
      if (isHostShutdownTurnSuspension(input.signal)) return
      void turns.interruptTurn({
        threadId: thread.id,
        turnId: started.turnId
      }).catch(() => undefined)
    }
    if (input.signal.aborted) {
      console.warn(`[kun] foreground subagent started with aborted parent signal child=${thread.id} turn=${started.turnId}`)
      abortChild()
    } else {
      console.warn(`[kun] foreground subagent abort bridge armed child=${thread.id} turn=${started.turnId} parentThread=${input.parentThreadId} parentTurn=${input.parentTurnId}`)
      input.signal.addEventListener('abort', abortChild, { once: true })
    }
    let status: 'completed' | 'failed' | 'aborted' = input.signal.aborted ? 'aborted' : 'failed'
    let executionError: unknown
    try {
      const outcome = await loop.runTurn(thread.id, started.turnId)
      if (
        outcome === 'suspended' ||
        outcome === 'suspended_pending_supervision'
      ) {
        throw new Error(`non-Graph child turn suspended unexpectedly: ${started.turnId}`)
      }
      status = outcome
    } catch (error) {
      executionError = error
      status = input.signal.aborted ? 'aborted' : 'failed'
    } finally {
      input.signal.removeEventListener('abort', abortChild)
    }
    console.warn(`[kun] foreground subagent turn settled child=${thread.id} turn=${started.turnId} status=${status}`)
    const items = await sessionStore.loadItems(thread.id)
    // Settlement snapshot for every terminal status: failed and aborted runs
    // must still report the tokens they already burned (issue #1155).
    const childUsage = usage.forThread(thread.id)
    const answer = input.fastContext && status === 'completed'
      ? fastContextFinalAnswer(items, started.turnId) : undefined
    const evidencePack = input.fastContext && input.fastContextTasks?.length
      ? buildFastContextEvidencePack({
          tasks: input.fastContextTasks, items, turnId: started.turnId,
          includePriorTurns: input.providerFallbackContinuation, summary: answer
        })
      : undefined
    const toolInvocations = evidencePack ? evidencePack.callStats?.executedCalls ?? 0 : items.filter(
      (item) => item.turnId === started.turnId && item.kind === 'tool_call'
    ).length
    const settlement = { usage: childUsage, toolInvocations }
    const allowPartial = status !== 'aborted' && !input.signal.aborted && executionError === undefined &&
      !!evidencePack && evidencePack.partialReason !== 'no_source_evidence'
    const { fatal, partialReason, truncatedCalls } = await findChildFailure(
      sessionStore, thread.id, started.turnId, allowPartial, input.providerFallbackContinuation
    )
    if (evidencePack?.callStats && truncatedCalls) {
      evidencePack.callStats.requestedCalls += truncatedCalls
      evidencePack.callStats.suppressedCalls += truncatedCalls
    }
    const limit = status === 'failed'
      ? await findTurnLimitStop(sessionStore, thread.id, started.turnId).catch(() => null)
      : null
    // Only a synthesis/step failure can be salvaged. Preserve the failed turn
    // for diagnostics while returning its usable, explicitly partial product.
    const reason = limit ? (limit.code === 'turn_step_limit' ? limit.code : undefined) : partialReason
    if (status === 'failed' && evidencePack && allowPartial && !fatal && !input.signal.aborted && reason) {
      evidencePack.partialReason = reason
      evidencePack.uncertainties = [
        `Partial evidence only: synthesis did not finish (${reason}). Verify the cited sources.`,
        ...evidencePack.uncertainties
      ].slice(0, 6)
      status = 'completed'
    }
    if (evidencePack && status !== 'completed') {
      evidencePack.uncertainties = [`Retrieval child ${status}.`, ...evidencePack.uncertainties].slice(0, 6)
    }
    // Select before materialization: a progress message or tool fallback must
    // not become a child summary, an artifact, or a task conclusion.
    const content = !evidencePack ? childResultSource(items, started.turnId, status)
      : status !== 'completed' ? 'Fast Context retrieval incomplete; see evidence pack.'
        : evidencePack.partialReason === 'no_source_evidence' ? 'Fast Context found no direct source evidence.'
          : evidencePack.partialReason ? 'Fast Context returned partial evidence; see evidence pack.'
            : answer!
    const result = await materializeChildResult({
      content, childId: thread.id, parentThreadId: input.parentThreadId,
      ...(options.artifactStore ? { artifactStore: options.artifactStore } : {})
    })
    const structuredResult = {
      ...result,
      ...(evidencePack ? { evidencePack } : {})
    }
    if ((fatal?.kind === 'error' || fatal?.kind === 'turn_failed') && fatal.message) {
      throw new ChildResultExecutionError(fatal.message, structuredResult, {
        ...settlement,
        failure: childFailureFromRuntimeError(fatal)
      })
    }
    if (executionError !== undefined) {
      throw new ChildResultExecutionError(childExecutionErrorMessage(executionError), structuredResult, {
        ...settlement,
        failure: { source: 'runtime' }
      })
    }
    const evidence = input.returnFormat === 'evidence'
      ? input.providerFallbackContinuation
        ? childContinuationEvidence(items)
        : childToolEvidence(items, started.turnId)
      : undefined
    if (status !== 'completed') {
      throw new ChildResultExecutionError(
        limit ? `Child stopped: ${limit.message}` : result.summary || `child agent ${status}`,
        structuredResult,
        { ...settlement, failure: { source: 'runtime', ...(limit ? { code: limit.code } : {}) } }
      )
    }
    return {
      ...result,
      ...(evidence ? { evidence } : {}),
      ...(evidencePack ? { evidencePack } : {}),
      usage: childUsage,
      toolInvocations,
      // Only a stable role system prompt changes the immutable prefix.
      // Host workflow control is private chronological model context.
      prefixReused: !input.systemPrompt?.trim(),
      inheritedHistoryItems: 0
    }
  }
}

function intersectDefinedLists(...lists: Array<readonly string[] | undefined>): string[] | undefined {
  const defined = lists.filter((list): list is readonly string[] => Boolean(list))
  if (!defined.length) return undefined
  let result = unique(defined[0] ?? [])
  for (const list of defined.slice(1)) {
    const allowed = new Set(list)
    result = result.filter((value) => allowed.has(value))
  }
  return result
}

function unique(values: readonly string[]): string[] {
  return [...new Set(values)]
}

function childThreadTitle(childId: string, label?: string, profile?: string): string {
  const suffix = label?.trim() || profile?.trim() || childId
  return `Child agent: ${suffix}`
}

function childExecutionErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function childFailureFromRuntimeError(
  event: Pick<Extract<import('../contracts/events.js').RuntimeEvent, { kind: 'error' }>,
    'code' | 'details' | 'modelRequestFailure'> & { message?: string }
): ChildRunFailure {
  if (/ServiceManagerTransportError|Kun Service Manager connection failed/i.test(event.message ?? '')) {
    return { source: 'runtime', code: 'service_manager_unavailable' }
  }
  const details = event.details && typeof event.details === 'object' && !Array.isArray(event.details)
    ? event.details as Record<string, unknown>
    : undefined
  const nativeCategories: Record<string, ChildRunFailure['category']> = {
    cursor_sdk_authentication_failed: 'authentication',
    cursor_sdk_rate_limited: 'rate_limit',
    cursor_sdk_network_failed: 'network',
    cursor_sdk_configuration_failed: 'request',
    cursor_sdk_unavailable: 'unavailable'
  }
  const nativeCategory = nativeCategories[event.code ?? '']
  const modelFailure = event.modelRequestFailure ?? details?.modelFailure ??
    (nativeCategory ? { category: nativeCategory } : undefined)
  const parsed = ChildRunFailureSchema.safeParse(
    modelFailure && typeof modelFailure === 'object' && !Array.isArray(modelFailure)
      ? {
          source: 'model',
          code: event.code,
          category: (modelFailure as Record<string, unknown>).category,
          httpStatus: (modelFailure as Record<string, unknown>).httpStatus,
          retryAfterMs: (modelFailure as Record<string, unknown>).retryAfterMs
        }
      : { source: 'runtime', code: event.code }
  )
  return parsed.success ? parsed.data : { source: 'runtime' }
}
