import { presentCodeMode } from '../codemode/policy.js'
import { canLoadToolGroups, presentToolGroups } from './tool-groups.js'
import { codeDeliveryStyle, codeDirectAnswerStyle, prefersCodeExplanation } from './code-learning.js'
import { presentAgentTools } from './agent-tool-profile.js'
import { executableHistory } from './executable-history.js'
import type { ModelToolSpec } from '../ports/model-client.js'
import type { TurnItem } from '../contracts/items.js'
import { makeErrorItem } from '../domain/item.js'
import { repairModelHistoryItemsForModel } from '../domain/model-history-repair.js'
import {
  DESIGN_SVG_ANIMATE_TOOL_NAME,
  DESIGN_SVG_EDIT_TOOL_NAME,
  DESIGN_SVG_VALIDATE_TOOL_NAME
} from '../adapters/tool/design-svg-tool.js'
import { shellRuntimeInstruction } from '../adapters/tool/builtin-tool-utils.js'
import { VERIFY_CHANGES_TOOL_NAME } from '../adapters/tool/builtin-verify-tool.js'
import { GRAPH_DEFINE_PLAN_TOOL_NAME } from '../adapters/tool/graph-define-plan-tool.js'
import { buildToolPreferenceInstruction } from '../prompt/kun-system-prompt.js'
import {
  buildAdditionalWorkspacesInstruction,
  buildClientSurfaceInstruction,
  buildKunTurnContextInstructions,
  type KunTurnContextBlock
} from '../prompt/kun-prompt-context.js'
import { projectTurnDynamicContext } from '../prompt/turn-persona-context.js'
import { buildDesignTaskProfileInstruction } from '../prompt/design-task-profile.js'
import { WINDOW_INIT_ITEM_PREFIX } from './context-window-instructions.js'
import { effectiveHistoryAfterLatestCompaction } from './compaction-history.js'
import { resolveCoherentProviderAccount } from './compaction-summary.js'
import {
  EMPTY_POST_TOOL_FINAL_ANSWER_RECOVERY_STEP,
  filterGoalContextsForActiveGoal,
  hasSuccessfulCreatePlanResult,
  POST_TOOL_FAILURE_FINAL_ANSWER_RECOVERY_STEP,
  postToolFailureRecoveryInstruction,
  TOOL_SUPPRESSION_FINAL_ANSWER_RECOVERY_STEP,
  toolSuppressionRecoveryInstruction,
  conversationDeliveryInstruction,
  emptyPostToolRecoveryInstruction,
  userInputUnavailableInstruction
} from './continuation-instructions.js'
import { SEND_IM_MESSAGE_TOOL_NAME } from '../rooms/room-im-message-tool.js'
import { preparePrivateDelivery } from './private-delivery-preparation.js'
import { healLoadedHistoryItems } from './history-healing.js'
import {
  memoryContextBlocks,
  memoryInjectionMetadata
} from './model-step-preparation-memory.js'
import { modelCapabilitiesForModel } from './model-context-profile.js'
import { decideUltra, ultraRunStatus } from './kun-ultra-workflow.js'
import { policyTools, turnExecutionPolicy } from './turn-execution-policy.js'
import { delegationRestriction } from '../shared/ultra-routing.js'
import { classifyToolDispatchLane } from './tool-dispatch-policy.js'
import { normalizeTurnLimits } from './turn-limits.js'
import { highestSupportedModelEffort, kunUltraInstruction } from './kun-ultra.js'
import {
  resolvePlanModeToolSpecs,
  turnSourceVerification,
  verificationSuggestionInstruction
} from './plan-mode.js'
import { initialRuntimeContextInstruction } from './runtime-context.js'
import { historyReferenceContextBlocks } from '../prompt/history-reference-context.js'
import { GRAPH_CREATE_RUN_TOOL_NAME, IM_PUBLICATION_MAX_RECOVERY_STEPS } from './round-outcome-coordinator.js'
import { svgArtifactCompletionState } from './svg-artifact-completion.js'
import { imageGenerationReferenceInstructions } from './turn-attachment-service.js'
import { resolveTurnModeContext } from './turn-context-resolver.js'
import { resolveModelContextUpdate } from './model-context-history.js'
import { buildTurnModeInstruction } from './turn-mode-instruction.js'
import {
  detectVolatilePrefixContent
} from '../cache/prefix-volatility.js'
import {
  shouldVerifyImmutablePrefix,
  verifyImmutablePrefix
} from '../cache/immutable-prefix.js'
import { resolvePromptCachePhase } from '../cache/prompt-cache-partition.js'
import { rewriteItemHistoryWithRetry } from '../services/history-commit-coordinator.js'
import { TurnToolCatalogFreezer } from './turn-tool-catalog.js'
import type { ModelStepServiceDeps } from './model-step-service-types.js'
import {
  buildExtensionProfileInstruction,
  buildToolCatalogDriftMessage,
  graphPlanningStepTools,
  planningTeamContextBlocks,
  hasSuccessfulToolResult,
  knowledgeBaseContextBlocks,
  kunContextBlock,
  modelHistoryRoutesByTurnId,
  outputTruncationRecoveryBlocks,
  prefixVolatilityStageDetails,
  requiredWorkflowToolGate,
  tokenEconomyContextBlocks,
  toolCatalogPolicyScope,
  workerReportBudget
} from './model-step-preparation-helpers.js'
import { failRequiredToolConstraint } from './model-step-failure.js'
import { FastContextProgress } from './fast-context-progress.js'
import { recordRetrieved } from '../memory/memory-retrieval-feedback.js'
export abstract class ModelStepPreparationService {
  protected readonly turnToolCatalogs = new TurnToolCatalogFreezer()
  private fastContextProgress?: FastContextProgress
  constructor(protected readonly deps: ModelStepServiceDeps) {}
  protected async prepareModelStep(
    threadId: string,
    turnId: string,
    signal: AbortSignal,
    stepIndex: number,
    options?: { reserveModelRequest?: boolean; maxCalls?: number; investigationOnly?: boolean }
  ) {
    if (shouldVerifyImmutablePrefix()) {
      verifyImmutablePrefix(this.deps.prefix)
    }
    const thread = await (
      this.deps.threadStore.getMetadata
        ? this.deps.threadStore.getMetadata(threadId)
        : this.deps.threadStore.get(threadId)
    )
    const turn = thread?.turns.find((candidate) => candidate.id === turnId) ?? null
    // A delete/interrupt can win while a model step is waiting for its prior
    // I/O. Do not fall back to empty workspace/default settings: that would
    // let a stale continuation issue a new request or dispatch a tool after
    // its owning thread/turn no longer exists.
    if (signal.aborted || !thread || !turn) return 'aborted'
    const modeContext = resolveTurnModeContext({
      turn,
      workspace: thread.workspace,
      threadMode: thread.mode,
      ...(this.deps.activePlanContext ? { fallbackPlanContext: this.deps.activePlanContext } : {})
    })
    const { dedicatedSvgTurn, activePlanContext } = modeContext
    await this.deps.recordPipelineStage(threadId, turnId, 'input_received', { stepIndex })
    const budgetGate = options?.reserveModelRequest === false
      ? await this.deps.budgetGate.check(thread, threadId, turnId, { reserveModelRequest: false })
      : await this.deps.budgetGate.check(thread, threadId, turnId)
    // A deadline, lease loss, or explicit interruption can win while an
    // asynchronous budget check is settling. Do not materialize internal
    // history (or perform any further model preparation) for that aborted
    // execution merely because the persisted turn has not been finalized yet.
    if (signal.aborted) return 'aborted'
    if (budgetGate === 'blocked') {
      // A cost-budget stop is a deliberate cap, not an interrupted goal turn:
      // suppress goal auto-resume so it isn't relaunched straight back into
      // the same exhausted budget.
      this.deps.goalTurns.suppressResume(turnId)
      if (this.deps.roundOutcome.toolSuppressionRecoverySteps(turnId) > 0) {
        return this.deps.roundOutcome.failToolSuppressionRecovery(threadId, turnId)
      }
      if (dedicatedSvgTurn) {
        const persistedCompletion = svgArtifactCompletionState(
          await this.deps.sessionStore.loadItems(threadId),
          turnId
        )
        if (persistedCompletion.validationAfterMutation) return 'stop'
        this.deps.rememberFailure(turnId, {
          error: 'Dedicated SVG artifact turn could not satisfy its completion gate before the budget was exhausted.',
          code: 'svg_completion_budget_blocked',
          severity: 'error'
        })
        return 'failed'
      }
      return 'stop'
    }
    const planTurnSuppressesGoalContext = !modeContext.dedicatedSvgTurn && !modeContext.planContextStale && (
      modeContext.effectiveMode === 'plan' || Boolean(modeContext.activePlanContext)
    )
    if (!planTurnSuppressesGoalContext) {
      await this.deps.turns.ensureGoalContext(threadId, turnId, signal)
    }
    if (signal.aborted) return 'aborted'
    // Heal (and possibly rewrite) on-disk history once per turn via
    // `loadItemSnapshot`, avoiding a discarded `loadItems` read on step 0.
    let historyItems: TurnItem[]
    if (stepIndex === 0) {
      const healing = await rewriteItemHistoryWithRetry({
        sessionStore: this.deps.sessionStore,
        threadId,
        maxAttempts: 2,
        build: (snapshot) => {
          const healed = healLoadedHistoryItems(snapshot.items)
          return { changed: healed.changed, items: healed.items, value: undefined }
        }
      })
      if (healing.status === 'applied') {
        await this.deps.threadItems.syncFromSession(threadId)
        historyItems = healing.items
      } else if (healing.status === 'unchanged') {
        historyItems = healing.items
      } else {
        // A later step will retry persistence. Use a locally healed view now
        // rather than letting one malformed legacy record poison this request.
        historyItems = healLoadedHistoryItems(
          await this.deps.sessionStore.loadItems(threadId)
        ).items
      }
    } else {
      historyItems = await this.deps.sessionStore.loadItems(threadId)
    }
    // Keep historical goal records durable without replaying an instruction
    // for a goal that has since paused, ended, been cleared, or been replaced.
    // A plan turn intentionally suppresses goal continuation just as it did
    // before goal context became canonical history.
    const latestThread = await (
      this.deps.threadStore.getMetadata
        ? this.deps.threadStore.getMetadata(threadId)
        : this.deps.threadStore.get(threadId)
    )
    const goalForHistory = planTurnSuppressesGoalContext
      ? undefined
      : latestThread?.goal
    historyItems = filterGoalContextsForActiveGoal(executableHistory(historyItems, latestThread), goalForHistory)
    const turnDynamicContext = projectTurnDynamicContext({
      turnId,
      persona: turn.persona,
      // Window initialization is collected once from the winning post-cut
      // snapshot, never from the preflight's all-turn host controls.
      items: historyItems.filter(item => item.kind !== 'runtime_context_source' || !item.id.startsWith(WINDOW_INIT_ITEM_PREFIX))
    })
    // Source records feed context assembly only, never model/router/tool history.
    historyItems = [...turnDynamicContext.historyItems]
    await this.deps.recordPipelineStage(
      threadId,
      turnId,
      'input_cached',
      prefixVolatilityStageDetails(detectVolatilePrefixContent(this.deps.prefix))
    )
    if (stepIndex > 0) {
      const toolResultCount = historyItems.filter(
        (item) => item.turnId === turnId && item.kind === 'tool_result'
      ).length
      await this.deps.events.record({
        kind: 'tool_result_upload_wait',
        threadId,
        turnId,
        status: 'waiting',
        toolResultCount
      })
    }
    // Routing needs history only for an ambiguous auto route. Share that
    // projection with the request; a new context capsule invalidates it.
    let projected: TurnItem[] | undefined
    const modelHistory = () => projected ??= repairModelHistoryItemsForModel(
      effectiveHistoryAfterLatestCompaction(historyItems)
    )
    const inheritedProviderAccount = resolveCoherentProviderAccount({
      turnProviderId: turn.providerId,
      turnAccountId: turn.accountId,
      threadProviderId: thread.providerId,
      threadAccountId: thread.accountId
    })
    const routeProviderId = turn.actingModelRoute?.providerId ?? inheritedProviderAccount.providerId
    const routeAccountId = turn.actingModelRoute?.accountId ?? inheritedProviderAccount.accountId
    const kunUltra = turn.reasoningEffort === 'kun-ultra'
    const requestedEffort = kunUltra ? undefined : turn.reasoningEffort
    const selectedRoute = turn.actingModelRoute
      ? {
          model: turn.actingModelRoute.model,
          ...(requestedEffort ? { reasoningEffort: requestedEffort } : {})
        }
      : await this.deps.modelRouting.resolve({
          threadId,
          turnId,
          latestRequest: turn?.prompt ?? '',
          get items() { return modelHistory() },
          signal,
          ...(routeProviderId ? { providerId: routeProviderId } : {}),
          ...(routeAccountId ? { accountId: routeAccountId } : {}),
          reasoningEffort: requestedEffort,
          candidates: [turn?.model, thread?.model, this.deps.model.model]
        })
    const actingModelRoute = turn.actingModelRoute ?? {
      model: selectedRoute.model,
      ...(routeProviderId ? { providerId: routeProviderId } : {}),
      ...(routeAccountId ? { accountId: routeAccountId } : {})
    }
    const historyRoutesByTurnId = modelHistoryRoutesByTurnId(thread, actingModelRoute, turnId)
    const routeSelectionDeferred =
      !turn.actingModelRoute &&
      this.deps.model.selectsRouteTargetDuringStream?.({
        model: selectedRoute.model,
        ...(routeProviderId ? { providerId: routeProviderId } : {})
      }) === true
    if (!turn.actingModelRoute && !routeSelectionDeferred) {
      await this.deps.turns.updateTurnMetadata(threadId, turnId, { actingModelRoute })
    }
    const providerId = actingModelRoute.providerId
    const accountId = actingModelRoute.accountId
    const model = selectedRoute.model
    // `default` is the explicit turn pin for the runtime's implicit provider.
    // Capability resolvers historically receive that provider as `undefined`;
    // keep that contract while still sending the explicit alias to the model
    // router so a later thread selection cannot take over this turn.
    const capabilityProviderId = providerId?.trim().toLowerCase() === 'default'
      ? undefined
      : providerId
    const modelCapabilities =
      this.deps.modelCapabilities?.(model, capabilityProviderId) ?? modelCapabilitiesForModel(model)
    const modelRoute = kunUltra ? { model, reasoningEffort: highestSupportedModelEffort(modelCapabilities) } : selectedRoute
    await this.deps.recordPipelineStage(threadId, turnId, 'input_routed', {
      model,
      ...(kunUltra ? { agentMode: 'kun-ultra' } : {}),
      ...(modelRoute.reasoningEffort ? { reasoningEffort: modelRoute.reasoningEffort } : {})
    })
    const requestedTier = turn?.serviceTier === 'priority' || turn?.serviceTier === 'ultrafast'
      ? turn.serviceTier : undefined
    const serviceTier = requestedTier && modelCapabilities.serviceTiers?.includes(requestedTier)
      ? requestedTier : undefined
    const prepared = await this.deps.turnContextResolver.resolve({
      threadId,
      turnId,
      thread,
      turn,
      history: historyItems,
      model,
      actingModelRoute,
      modelCapabilities,
      signal,
      mode: modeContext,
      firstModelStep: stepIndex === 0,
      goalNoToolRecoverySteps: this.deps.roundOutcome.goalNoToolRecoverySteps(turnId)
    })
    const {
      mode: effectiveMode,
      approvalPolicy,
      sandboxMode,
      attachments,
      skillResolution,
      instructionResolution,
      memories,
      memoryDirectives,
      memoryReferenceBlocks,
      routineMemoryReferenceBlock,
      projectMemoryIndexBlock,
      memoryRelationContext,
      activeGoalInstruction,
      goalRecoveryInstruction,
      activeTodoInstruction,
      planTurnActive,
      allowedToolNames,
      userInputDisabled,
      toolDiscoveryContext: toolContext,
      tools: liveTools
    } = prepared
    const frozenToolCatalog = this.turnToolCatalogs.resolve(
      threadId,
      turnId,
      [...liveTools],
      toolCatalogPolicyScope(prepared)
    )
    const executionPolicy = turnExecutionPolicy(turn, historyItems)
    const restricted = executionPolicy && delegationRestriction(executionPolicy)
    const tools = policyTools(frozenToolCatalog.tools, executionPolicy)
    if (dedicatedSvgTurn) {
      const toolNames = new Set(tools.map((tool) => tool.name))
      const hasMutationTool = toolNames.has(DESIGN_SVG_EDIT_TOOL_NAME) || toolNames.has(DESIGN_SVG_ANIMATE_TOOL_NAME)
      const hasValidationTool = toolNames.has(DESIGN_SVG_VALIDATE_TOOL_NAME)
      const completionAlreadySatisfied = svgArtifactCompletionState(historyItems, turnId).validationAfterMutation
      if (!completionAlreadySatisfied && (approvalPolicy === 'never' || !hasMutationTool || !hasValidationTool)) {
        const message = approvalPolicy === 'never'
          ? 'Dedicated SVG artifact turns require tool execution, but the current approval policy disables tools.'
          : 'Dedicated SVG artifact tools are unavailable under the current plan, skill, or sandbox policy.'
        this.deps.rememberFailure(turnId, { error: message, code: 'svg_tools_unavailable', severity: 'error' })
        await this.deps.events.record({
          kind: 'error', threadId, turnId, message, code: 'svg_tools_unavailable', severity: 'error'
        })
        await this.deps.turns.applyItem(threadId, makeErrorItem({
          id: this.deps.ids.next('item_error'), turnId, threadId, message,
          code: 'svg_tools_unavailable', severity: 'error'
        }))
        return 'failed'
      }
    }
    const toolSpecs: ModelToolSpec[] = [...tools]
    const toolProviderMetadata = new Map(
      tools.map((tool) => [tool.name, { providerId: tool.providerId, providerKind: tool.providerKind }])
    )
    const streamToolMetadata = new Map(
      tools.map((tool) => [tool.name, { providerId: tool.providerId, toolKind: tool.toolKind }])
    )
    const toolProviderKinds = new Map(
      tools.map((tool) => [tool.name, tool.providerKind])
    )
    const toolCatalog = frozenToolCatalog.snapshot
    const previousTurnDrift = this.deps.telemetry.recordToolCatalogFingerprint({
      threadId,
      workspace: thread?.workspace ?? '',
      mode: effectiveMode ?? 'agent',
      model: modelCapabilities.id,
      activeSkillIds: skillResolution.activeSkillIds,
      allowedToolNames,
      executionTaskToolsRequested: toolContext.executionTaskToolsRequested,
      userInputDisabled,
      guiDesignCanvas: turn?.guiDesignCanvas === true,
      guiExcalidrawCanvas: turn?.guiExcalidrawCanvas === true,
      guiDesignMode: turn?.guiDesignMode === true,
      guiDesignArtifact: turn?.guiDesignArtifact,
      fingerprint: toolCatalog.fingerprint,
      toolNames: toolCatalog.toolNames,
      toolHashes: toolCatalog.toolHashes
    })
    const toolCatalogDrift = frozenToolCatalog.pendingDrift.kind !== 'none'
      ? frozenToolCatalog.pendingDrift
      : previousTurnDrift
    const diagnosticCatalog = frozenToolCatalog.pendingCatalog ?? toolCatalog
    const toolCatalogDriftMessage = toolCatalogDrift.kind !== 'none'
      ? buildToolCatalogDriftMessage(
          diagnosticCatalog,
          toolCatalogDrift.kind,
          frozenToolCatalog.pendingCatalog ? 'deferred' : 'applied'
        )
      : undefined
    if (toolCatalogDrift.kind !== 'none' && toolCatalogDriftMessage) {
      await this.deps.recordToolCatalogDrift({
        threadId,
        turnId,
        fingerprint: diagnosticCatalog.fingerprint,
        toolCount: diagnosticCatalog.toolCount,
        toolNames: diagnosticCatalog.toolNames,
        changeKind: toolCatalogDrift.kind,
        message: toolCatalogDriftMessage
      })
    }
    if (turn) {
      const metadataPatch = {
        activeSkillIds: skillResolution.activeSkillIds,
        skillInjectionBytes: skillResolution.injectedBytes,
        ...memoryInjectionMetadata({ memories, directives: memoryDirectives, relationContext: memoryRelationContext }),
        injectedInstructionSources: instructionResolution.sources,
        instructionInjectionBytes: instructionResolution.injectedBytes,
        toolCatalogFingerprint: toolCatalog.fingerprint,
        toolCatalogToolCount: toolCatalog.toolCount,
        toolCatalogDrift: toolCatalogDrift.kind !== 'none'
      }
      if (hasTurnMetadataChanges(turn as Record<string, unknown>, metadataPatch)) {
        await this.deps.turns.updateTurnMetadata(threadId, turnId, metadataPatch)
      }
    }
    const toolKinds = new Map(toolSpecs.map((tool) => [tool.name, tool.toolKind]))
    const createPlanSatisfied = planTurnActive
      ? hasSuccessfulCreatePlanResult(historyItems, turnId)
      : false
    const graphCreateSatisfied = turn.orchestration === 'graph'
      ? turn.graphPlanningLifecycle?.state === 'committed' ||
        hasSuccessfulToolResult(historyItems, turnId, GRAPH_DEFINE_PLAN_TOOL_NAME) ||
        hasSuccessfulToolResult(historyItems, turnId, GRAPH_CREATE_RUN_TOOL_NAME)
      : false
    const svgCompletion = turn?.guiDesignArtifact?.kind === 'svg'
      ? svgArtifactCompletionState(historyItems, turnId)
      : null
    const workflowGate = requiredWorkflowToolGate(
      turn, historyItems, turnId,
      svgCompletion?.mutationSucceeded && !svgCompletion.validationAfterMutation
        ? DESIGN_SVG_VALIDATE_TOOL_NAME
        : undefined
    )
    const hardRequiredToolName = workflowGate.requiredToolName
    // Plan-mode turns never require create_plan: the model decides whether a
    // request needs a saved plan, so a question answered in prose just ends
    // the turn instead of being written to .kunsdd/plan.
    const softRequiredToolName =
      turn.orchestration === 'graph' &&
      !graphCreateSatisfied &&
      toolSpecs.some((tool) => tool.name === GRAPH_DEFINE_PLAN_TOOL_NAME)
        ? GRAPH_DEFINE_PLAN_TOOL_NAME
        : undefined
    const verification = !planTurnActive && executionPolicy?.allowTests !== false && executionPolicy?.allowShell !== false &&
      (kunUltra || toolSpecs.some(tool => tool.name === VERIFY_CHANGES_TOOL_NAME))
      ? turnSourceVerification(historyItems, turnId, prepared.workspace) : undefined
    const unverifiedSourceChanges = verification?.state === 'pending' || verification?.state === 'unconfirmed'
    const effectiveToolSpecs = resolvePlanModeToolSpecs(toolSpecs, {
      planTurnActive,
      createPlanSatisfied,
      stepIndex
    })
    const emptyPostToolRecoveryStep = this.deps.roundOutcome.emptyPostToolRecoverySteps(turnId)
    const forceEmptyPostToolFinalAnswerRecovery =
      emptyPostToolRecoveryStep >= EMPTY_POST_TOOL_FINAL_ANSWER_RECOVERY_STEP
    const toolSuppressionRecoveryStep =
      this.deps.roundOutcome.toolSuppressionRecoverySteps(turnId)
    const forceToolSuppressionFinalAnswerRecovery =
      !hardRequiredToolName &&
      !softRequiredToolName &&
      !dedicatedSvgTurn &&
      toolSuppressionRecoveryStep >= TOOL_SUPPRESSION_FINAL_ANSWER_RECOVERY_STEP
    const postToolFailureRecoveryStep =
      this.deps.roundOutcome.postToolFailureRecoverySteps(turnId)
    const forcePostToolFailureFinalAnswerRecovery =
      postToolFailureRecoveryStep >= POST_TOOL_FAILURE_FINAL_ANSWER_RECOVERY_STEP
    const forceFinalAnswerRecovery =
      forceEmptyPostToolFinalAnswerRecovery ||
      forceToolSuppressionFinalAnswerRecovery ||
      forcePostToolFailureFinalAnswerRecovery
    const imPublicationRecoveryStep = this.deps.roundOutcome.imPublicationRecoverySteps(turnId)
    const stepTools = options?.investigationOnly ? effectiveToolSpecs.filter(tool =>
      classifyToolDispatchLane({ toolName: tool.name, toolKind: tool.toolKind, arguments: {}, callId: '' },
        { approvalPolicy, toolProviderKinds }) === 'read_only') : effectiveToolSpecs
    const planningToolSpecs = graphPlanningStepTools(stepTools,
      turn.orchestration === 'graph' && !restricted && !graphCreateSatisfied)
    // Only managed read-only workers may trade their last discovery step
    // for a report. A takeover or a mandatory workflow keeps its own rules.
    const reportBudget = this.deps.readOnlyChild && thread.executionUnit?.control === 'manager' &&
      !hardRequiredToolName && !forceFinalAnswerRecovery && turn.orchestration !== 'graph'
      ? workerReportBudget(this.deps.turnLimits, stepIndex, turn.startedAt, this.deps.nowIso())
      : undefined
    const limits = normalizeTurnLimits(this.deps.turnLimits)
    const remainingSteps = (limits.maxSteps ?? Infinity) - stepIndex
    const retrieval = toolContext.fastContext
      ? (this.fastContextProgress ??= new FastContextProgress()).prepare({
          turnId, step: stepIndex, history: historyItems, remainingSteps,
          taskCount: toolContext.fastContextTaskCount ?? 1, tasks: this.deps.fastContextTasks
        })
      : undefined
    const boundedFinalSynthesis = reportBudget?.final === true || retrieval?.final === true ||
      stepIndex >= (this.deps.finalAnswerOnlyStep ?? Number.POSITIVE_INFINITY)
    const { delivery, communicationRequired, finalResponseRequired, gate: deliveryGate,
      requiredToolName: effectiveHardRequiredToolName, requestToolSpecs: admittedTools } = await preparePrivateDelivery({
        thread, turn, threadStore: this.deps.threadStore, history: historyItems,
        planningTools: planningToolSpecs,
        hardRequiredToolName,
        forceFinalAnswerRecovery, boundedFinalSynthesis, nowMs: Date.now()
      })
    // Keep the full execution catalog intact. The smaller model-facing set
    // must also feed the context budget, prompt cache key and tool guidance.
    const toolProfile = !routeSelectionDeferred && !effectiveHardRequiredToolName && !planTurnActive &&
      !dedicatedSvgTurn && !delivery && !options?.investigationOnly && !toolContext.fastContext &&
      modelCapabilities.supportsToolCalling ? this.deps.model.agentToolProfile?.({ model, providerId, turnId }) : undefined
    const grouped = presentToolGroups(admittedTools, liveTools,
      canLoadToolGroups(toolContext) && !restricted && !boundedFinalSynthesis && !forceFinalAnswerRecovery &&
      modelCapabilities.supportsToolCalling && !routeSelectionDeferred &&
      !effectiveHardRequiredToolName && !softRequiredToolName && !planTurnActive && !dedicatedSvgTurn &&
      !delivery && !options?.investigationOnly && !this.deps.readOnlyChild && !thread.parentThreadId &&
      !thread.roomContext && !thread.ownerExtensionId && !thread.extensionBudget && !thread.executionUnit &&
      !turn.paperContext && !turn.interruptedResume && !turn.messageSource && !prepared.activeGoalRevision &&
      !skillResolution.activeSkillIds.length && !attachments.imageAttachments.length && !attachments.textFallbacks.length
        ? { turnId, prompt: turn.prompt ?? '', history: historyItems,
            // Ultra's planner must see already-authorized worker tools before
            // it decides whether to propose a batch. This never adds a capability.
            collaboration: kunUltra || toolContext.collaborationEnabled || toolContext.collaborationEverEnabled }
        : undefined)
    let requestToolSpecs = presentCodeMode(presentAgentTools(grouped, liveTools, toolProfile), liveTools,
      modelCapabilities.supportsToolCalling && !effectiveHardRequiredToolName && !planTurnActive &&
      !boundedFinalSynthesis && !forceFinalAnswerRecovery && !options?.investigationOnly && !delivery &&
      !this.deps.readOnlyChild && !thread.roomContext && !thread.extensionBudget && !thread.ownerExtensionId &&
      !thread.executionUnit && !prepared.activeGoalRevision && !turn.paperContext && !turn.messageSource)
    // Presentation can reintroduce live tools. Never expand the constrained catalog.
    if (executionPolicy) requestToolSpecs = policyTools(requestToolSpecs, executionPolicy)
    const conversationDeliveryAdvertised = toolContext.roomStepKind === 'conversation' &&
      toolContext.roomAgent === true &&
      requestToolSpecs.some((tool) => tool.name === SEND_IM_MESSAGE_TOOL_NAME)
    const promptCachePhase = resolvePromptCachePhase({
      svg: turn.guiDesignArtifact?.kind === 'svg',
      graph: turn.orchestration === 'graph',
      graphActive: graphCreateSatisfied,
      plan: planTurnActive
    })
    if (effectiveHardRequiredToolName && (
      requestToolSpecs.length !== 1 ||
      requestToolSpecs[0]?.name !== effectiveHardRequiredToolName ||
      !modelCapabilities.supportsToolCalling
    )) {
      return failRequiredToolConstraint(this.deps, {
        threadId,
        turnId,
        code: modelCapabilities.supportsToolCalling
          ? 'required_tool_unavailable'
          : 'required_tool_unsupported',
        message: modelCapabilities.supportsToolCalling
          ? `The required tool \`${effectiveHardRequiredToolName}\` is unavailable for this turn.`
          : `The selected model does not support the required tool \`${effectiveHardRequiredToolName}\`.`
      })
    }
    const runtimeContextInstruction = initialRuntimeContextInstruction({
      stepIndex,
      turnId,
      historyItems,
      workspace: thread.workspace,
      nowIso: this.deps.nowIso
    })
    // The turn catalog is frozen; a tool can lose admission between steps.
    const liveNames = new Set(liveTools.map(tool => tool.name))
    const callableTools = modelCapabilities.supportsToolCalling
      ? requestToolSpecs.filter(tool => liveNames.has(tool.name))
      : []
    const dedicated = turn.orchestration === 'graph' || !!turn.subagentResume
    const planning = await planningTeamContextBlocks(turn, graphCreateSatisfied,
      thread, threadId, this.deps.graphHarnessSummary, dedicated ? undefined : this.deps.adeManagerContext,
      this.deps.taskSuggestionContext, dedicated ? undefined : this.deps.delegationContext,
      new Set(callableTools.map(tool => tool.name)))
    const ultraDecision = kunUltra && !this.deps.readOnlyChild ? decideUltra({
      thread, turn, prepared, tools: callableTools, step: stepIndex, activeInvestigation: options?.investigationOnly,
      deferDelegation: planning.autopilot || planning.hasPendingWork,
      remainingSteps, limit: options?.maxCalls ?? limits.maxToolCallsPerStep,
      nextId: prefix => this.deps.ids.next(prefix),
      mandatory: !!(effectiveHardRequiredToolName || softRequiredToolName || boundedFinalSynthesis ||
        forceFinalAnswerRecovery || delivery || options?.reserveModelRequest === false)
    }) : undefined
    if (ultraDecision?.requirePlan) {
      requestToolSpecs = callableTools.filter(tool => tool.name === 'ultra_plan')
    }
    if (ultraDecision) {
      const anchor = historyItems.find(item => item.turnId === turnId && item.kind === 'user_message')
      const ultra = ultraRunStatus(ultraDecision)
      if (anchor?.kind === 'user_message' && JSON.stringify(anchor.ultra) !== JSON.stringify(ultra)) {
        await this.deps.turns.updateItem(threadId, anchor.id, { ultra })
      }
    }
    // A style preference is not part of the required input. Keep it out of
    // persisted context, tool selection, and both compaction passes.
    const ordinaryRequest = !planTurnActive && !prepared.activeGoalRevision && !options?.investigationOnly &&
      !toolContext.fastContext && !hardRequiredToolName && !softRequiredToolName && !forceFinalAnswerRecovery &&
      !this.deps.readOnlyChild && !planning.autopilot && !planning.hasPendingWork && !ultraDecision?.requirePlan &&
      !effectiveHardRequiredToolName && !delivery && !postToolFailureRecoveryStep && !emptyPostToolRecoveryStep &&
      !toolSuppressionRecoveryStep && !boundedFinalSynthesis && turn.orchestration !== 'graph'
    // Direct questions can finish on the first request without editing a file.
    // After tools, only suggest a change explanation at the first covered check.
    let optionalResponseStyle: string | undefined
    if (ordinaryRequest && prefersCodeExplanation(thread, turn, prepared.clientSurface)) {
      if (stepIndex === 0 && !unverifiedSourceChanges) optionalResponseStyle = codeDirectAnswerStyle
      else if (verification?.firstVerifiedNow && toolProviderKinds.get(VERIFY_CHANGES_TOOL_NAME) === 'built-in') {
        optionalResponseStyle = codeDeliveryStyle
      }
    }
    const toolPreferenceInstruction = buildToolPreferenceInstruction(callableTools, {
      dedicatedWorkflow: dedicated || planning.autopilot,
      directLookups: toolProfile?.directLookups
    })
    const additionalWorkspacesInstruction = buildAdditionalWorkspacesInstruction(prepared.additionalWorkspaces)
    const contextBlocks: KunTurnContextBlock[] = [
      ...historyReferenceContextBlocks(thread),
      kunContextBlock(
        'client-surface',
        'runtime',
        buildClientSurfaceInstruction(prepared.clientSurface)
      ),
      ...tokenEconomyContextBlocks(this.deps.tokenEconomy),
      ...(reportBudget ? [kunContextBlock('worker-report-budget', 'runtime', reportBudget.instruction)] : []),
      ...(retrieval?.instruction ? [kunContextBlock('fast-context-progress', 'runtime', retrieval.instruction)] : []),
      ...(runtimeContextInstruction
        ? [kunContextBlock('runtime-context', 'runtime', runtimeContextInstruction)]
        : []),
      ...planning.blocks,
      ...turnDynamicContext.blocks.filter((block) => block.authority === 'runtime'),
      ...(workflowGate.subagentResumeInstruction
        ? [kunContextBlock(
            'subagent-resume',
            'runtime',
            workflowGate.subagentResumeInstruction
          )]
        : []),
      ...(additionalWorkspacesInstruction
        ? [kunContextBlock(
            'additional-workspaces',
            'workspace',
            additionalWorkspacesInstruction
          )]
        : []),
      ...knowledgeBaseContextBlocks(thread),
      ...(thread.extensionProfile?.instructionOverlay?.trim()
        ? [kunContextBlock(
            'extension-profile',
            'extension',
            buildExtensionProfileInstruction(
              thread.ownerExtensionId ?? 'unknown',
              thread.extensionProfile.id,
              thread.extensionProfile.instructionOverlay
            )
          )]
        : []),
      ...(instructionResolution.instruction
        ? [kunContextBlock('agents-instructions', 'workspace', instructionResolution.instruction)]
        : []),
      ...(goalRecoveryInstruction && this.deps.roundOutcome.goalNoToolRecoverySteps(turnId) > 0
        ? [kunContextBlock('goal-recovery', 'runtime', goalRecoveryInstruction)]
        : []),
      ...(activeTodoInstruction && callableTools.some(tool => tool.name === 'task_list')
        ? [kunContextBlock('thread-todos', 'runtime', activeTodoInstruction)]
        : []),
      ...(emptyPostToolRecoveryStep > 0
        ? [kunContextBlock(
            'model-recovery',
            'runtime',
            emptyPostToolRecoveryInstruction(emptyPostToolRecoveryStep)
          )]
        : []),
      ...(toolSuppressionRecoveryStep > 0
        ? [kunContextBlock(
            'tool-loop-recovery',
            'runtime',
            toolSuppressionRecoveryInstruction(
              toolSuppressionRecoveryStep,
              forceToolSuppressionFinalAnswerRecovery
            )
          )]
        : []),
      ...(postToolFailureRecoveryStep > 0
        ? [kunContextBlock(
            'tool-failure-recovery',
            'runtime',
            postToolFailureRecoveryInstruction(postToolFailureRecoveryStep)
          )]
        : []),
      ...(conversationDeliveryAdvertised ? [kunContextBlock('conversation-delivery', 'runtime',
        conversationDeliveryInstruction(imPublicationRecoveryStep, IM_PUBLICATION_MAX_RECOVERY_STEPS, deliveryGate))] : []),
      ...outputTruncationRecoveryBlocks(this.deps.roundOutcome.outputTruncationRecoverySteps(turnId)),
      ...imageGenerationReferenceInstructions({
        imageAttachments: attachments.imageAttachments,
        textFallbacks: attachments.textFallbacks,
        workspace: thread?.workspace ?? '',
        tools: requestToolSpecs
      }).map((content) => kunContextBlock('attachment-reference', 'reference', content)),
      ...memoryContextBlocks({ memories, directives: memoryDirectives, referenceBlocks: memoryReferenceBlocks }),
      ...turnDynamicContext.blocks.filter((block) => block.authority === 'user'),
      ...(turn.designProfile
        ? [kunContextBlock(
            'design-task-profile',
            'runtime',
            buildDesignTaskProfileInstruction(turn.designProfile)
          )]
        : []),
      ...(skillResolution.catalogInstruction
        ? [kunContextBlock('skill-catalog', 'skill', skillResolution.catalogInstruction)]
        : []),
      ...skillResolution.instructions
        .map((content) => kunContextBlock('skill-instruction', 'skill', content)),
      ...(userInputDisabled
        ? [kunContextBlock('user-input-capability', 'runtime', userInputUnavailableInstruction())]
        : []),
      ...(toolPreferenceInstruction
        ? [kunContextBlock('tool-guidance', 'runtime', toolPreferenceInstruction)]
        : []),
      ...(this.deps.roundOutcome.graphPlanNoToolRecoverySteps(turnId) > 0 &&
          !graphCreateSatisfied
        ? [kunContextBlock(
            'graph-plan-finalization',
            'runtime',
            `You inspected or described the plan but did not call \`${GRAPH_DEFINE_PLAN_TOOL_NAME}\`. ` +
              'If no genuine user clarification is required, call it now using the advertised schema. ' +
              'Do not replace the tool call with prose.'
          )]
        : []),
      ...(requestToolSpecs.some((tool) => tool.name === 'bash')
        ? [kunContextBlock('shell-runtime', 'runtime', shellRuntimeInstruction())]
        : []),
      ...(kunUltra ? [kunContextBlock('kun-ultra', 'runtime', kunUltraInstruction({
        turnId, history: historyItems, tools: callableTools, unverifiedSourceChanges: verification?.state === 'pending', decision: ultraDecision
      }))] : []),
      ...((!kunUltra || verification?.state === 'unconfirmed') && !forceFinalAnswerRecovery && unverifiedSourceChanges
        ? [kunContextBlock('verification', 'runtime', verificationSuggestionInstruction(verification?.state === 'unconfirmed'))]
        : []),
      ...(toolCatalogDriftMessage
        ? [kunContextBlock('tool-catalog', 'runtime', toolCatalogDriftMessage)]
        : [])
    ]
    const contextInstructions = buildKunTurnContextInstructions(contextBlocks)
    await this.deps.recordPipelineStage(threadId, turnId, 'input_remembered', {
      memoryCount: memories.length,
      directiveCount: memoryDirectives.length,
      contextInstructionCount: contextInstructions.length
    })
    const modeInstruction = buildTurnModeInstruction(
      turn,
      planTurnActive,
      thread.roomContext,
      historyItems,
      turnId,
      {
        egoBrowserEnabled: requestToolSpecs.some((tool) => tool.name === 'ego_browser'),
        browserUseEnabled: callableTools.some((tool) => tool.name === 'browser_use')
      }
    )
    const contextInput = {
      threadId,
      turnId,
      stepIndex,
      ...(modeInstruction ? { modeInstruction } : {}),
      contextBlocks: contextBlocks.filter((block) =>
        block.kind !== 'persona' && block.kind !== 'host-control'),
      createdAt: this.deps.nowIso()
    }
    const modelContextUpdate = resolveModelContextUpdate({ ...contextInput, history: historyItems })
    if (modelContextUpdate && !modelContextUpdate.existing) {
      await this.deps.sessionStore.appendItem(threadId, modelContextUpdate.item)
      await this.deps.threadItems.syncFromSession(threadId)
      historyItems = [...historyItems, modelContextUpdate.item]
      projected = undefined
    }
    const items = modelHistory()
    // A pressure cut can happen *after* this step's delta was persisted.
    // Reuse the already resolved blocks, not a stale delta or another model call.
    let freshContext: ReturnType<typeof resolveModelContextUpdate> | undefined
    const windowContext = () => {
      if (freshContext === undefined) {
        freshContext = resolveModelContextUpdate({
          ...contextInput, history: [], stepIndex: (modelContextUpdate?.item.stepIndex ?? stepIndex) + 1
        })
      }
      return freshContext?.item
    }
    const rebuildWindowContext = async () => {
      const item = windowContext()
      if (!item) return
      await this.deps.sessionStore.appendItem(threadId, item)
      await this.deps.threadItems.syncFromSession(threadId)
      return item
    }
    const requestMemory = [routineMemoryReferenceBlock,
      requestToolSpecs.some(tool => tool.name === 'memory_read') ? projectMemoryIndexBlock : undefined
    ].filter((block): block is string => Boolean(block))
    return {
      windowContext, rebuildWindowContext,
      recordMemoryRetrieved: () => void recordRetrieved({ feedback: this.deps.memoryFeedback, selectedIds: memories.map((memory) => memory.id), threadId, turnId, occurredAt: turn.createdAt }),
      thread,
      turn,
      dedicatedSvgTurn,
      planTurnSuppressesGoalContext,
      items,
      routeAccountId,
      modelRoute,
      actingModelRoute,
      historyRoutesByTurnId,
      routeSelectionDeferred,
      providerId,
      accountId,
      model,
      modelCapabilities,
      serviceTier,
      prepared: delivery ? { ...prepared, privateDelivery: { ...delivery, communicationRequired, finalResponseRequired } } : prepared,
      attachments,
      toolContext,
      skillResolution,
      toolCatalog,
      toolProviderMetadata,
      streamToolMetadata,
      toolProviderKinds,
      toolKinds,
      hardRequiredToolName: ultraDecision?.requirePlan ? 'ultra_plan' : effectiveHardRequiredToolName,
      softRequiredToolName,
      forceToolSuppressionFinalAnswerRecovery,
      boundedFinalSynthesis,
      requestToolSpecs,
      callableTools,
      ultraDecision, remainingSteps,
      promptCachePhase,
      svgCompletion,
      contextInstructions: [...turnDynamicContext.instructions, ...requestMemory],
      optionalResponseStyle,
      redactedRequestValues: [...turnDynamicContext.privateValues, ...requestMemory],
      skillContextInstructions: [],
      modeInstruction: undefined
    }
  }

}

function hasTurnMetadataChanges(
  turn: Record<string, unknown>,
  patch: Record<string, unknown>
): boolean {
  for (const [key, nextValue] of Object.entries(patch)) {
    const currentValue = turn[key]
    if (Object.is(currentValue, nextValue)) continue
    if (
      Array.isArray(currentValue) &&
      Array.isArray(nextValue) &&
      currentValue.length === 0 &&
      nextValue.length === 0
    ) {
      continue
    }
    if (JSON.stringify(currentValue) !== JSON.stringify(nextValue)) return true
  }
  return false
}
