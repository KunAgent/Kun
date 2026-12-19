import { dirname } from 'node:path'
import { mkdir, writeFile } from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import type { CacheRequestSignature } from '../cache/cache-diagnostics.js'
import type { TurnItem } from '../contracts/items.js'
import type { ActingTurnModelRoute } from '../contracts/turns.js'
import { kunAgentTransfer, kunUltraMode } from '../ports/model-client.js'
import { supportsUltraParallelTools } from './kun-ultra.js'
import { ultraBatch } from './kun-ultra-workflow.js'
import { makeToolCallItem } from '../domain/item.js'
import { resolveWorkspacePath } from '../adapters/tool/builtin-tool-utils.js'
import { buildThreadProfileInstruction } from '../prompt/kun-prompt-context.js'
import { filterGoalContextsForActiveGoal } from './continuation-instructions.js'
import { modelClientDiagnostics } from './model-client-diagnostics.js'
import { recoverModelContextOverflow } from './model-context-overflow-recovery.js'
import { modelStepRequestBudget } from './model-step-request-budget.js'
import {
  assumedWindowOutputBudget,
  describeContextCapFailure,
  sourceResultBudgetTokensFor
} from './context-cap-guard.js'
import {
  collectWindowContextInstructions,
  composeWindowPreflight,
  sameItemReferences
} from './context-window-instructions.js'
import { svgArtifactCompletionState } from './svg-artifact-completion.js'
import { attachmentRequestPipelineDetails } from './turn-attachment-service.js'
import type { ModelRoundOutcome, PreparedTurnContext } from './turn-execution-types.js'
import { normalizeTurnLimits } from './turn-limits.js'
import { buildPromptCachePartition } from '../cache/prompt-cache-partition.js'
import { ModelStepPreparationService } from './model-step-preparation-service.js'
import type { ModelStepServiceDeps } from './model-step-service-types.js'
import { isPoolAliasActingRoute, sameActingModelRoute } from './model-step-preparation-helpers.js'
import { composeForwardedModelRequest } from './forwarded-model-request.js'
export type { ModelStepServiceDeps } from './model-step-service-types.js'
export { buildExtensionProfileInstruction } from './model-step-preparation-helpers.js'

export class ModelStepService extends ModelStepPreparationService {
  private readonly workspaceCheckpointGates = new Map<string, Promise<void>>()

  constructor(deps: ModelStepServiceDeps) {
    super(deps)
  }

  async run(
    threadId: string,
    turnId: string,
    signal: AbortSignal,
    stepIndex = 0,
    maxToolCallsPerStep = normalizeTurnLimits(this.deps.turnLimits).maxToolCallsPerStep,
    contextOverflowRetryAttempt = 0
  ): Promise<ModelRoundOutcome> {
    const preparation = await this.prepareModelStep(
      threadId,
      turnId,
      signal,
      stepIndex,
      contextOverflowRetryAttempt > 0 ? { reserveModelRequest: false } : undefined
    )
    if (typeof preparation === 'string') return preparation
    const {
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
      prepared,
      attachments,
      toolContext,
      skillResolution,
      toolProviderMetadata,
      streamToolMetadata,
      toolProviderKinds,
      toolKinds,
      hardRequiredToolName,
      softRequiredToolName,
      forceToolSuppressionFinalAnswerRecovery,
      boundedFinalSynthesis,
      requestToolSpecs,
      promptCachePhase,
      svgCompletion,
      contextInstructions,
      redactedRequestValues,
      skillContextInstructions,
      modeInstruction, recordMemoryRetrieved
    } = preparation
    if (turn.reasoningEffort === 'kun-ultra' && !hardRequiredToolName && !softRequiredToolName &&
        !boundedFinalSynthesis && !forceToolSuppressionFinalAnswerRecovery && !this.deps.readOnlyChild &&
        !contextOverflowRetryAttempt && stepIndex + 1 < (this.deps.turnLimits?.maxSteps ?? Infinity)) {
      const calls = ultraBatch({ thread, turn, prepared, tools: requestToolSpecs, step: stepIndex,
        limit: maxToolCallsPerStep, nextId: prefix => this.deps.ids.next(prefix) })
      if (calls.length) {
        // Share permission, approval, cancellation and result handling without a fictional model request.
        if (signal.aborted) return 'aborted'
        for (const [index, call] of calls.entries()) {
          const itemId = `item_tool_${turnId}_${call.callId}`
          await this.deps.turns.applyItem(threadId, makeToolCallItem({ ...call, id: itemId, threadId, turnId,
            meta: { origin: 'kun-ultra' } }))
          await this.deps.events.record({ kind: 'tool_call_ready', threadId, turnId, itemId,
            callId: call.callId, toolName: call.toolName, readyCount: index + 1 })
        }
        return this.deps.roundOutcome.resolve({ threadId, turnId, turn, prepared,
          streamed: { kind: 'tool_calls', snapshot: { text: '', reasoning: '', stopReason: 'tool_calls', toolCalls: calls } },
          modelProviderId: providerId, modelReasoningEffort: modelRoute.reasoningEffort ?? 'auto',
          toolProviderMetadata, toolKinds, toolProviderKinds, svgCompletion })
      }
    }
    const clientDiagnostics = modelClientDiagnostics(this.deps.model, providerId)
    const threadProfileInstruction = buildThreadProfileInstruction(thread.systemPrompt)
    const promptCachePartition = buildPromptCachePartition({
      model,
      providerId,
      endpointFormat: modelCapabilities.endpointFormat ?? clientDiagnostics.endpointFormat,
      responsesMode: modelCapabilities.responsesMode,
      phase: promptCachePhase,
      immutablePrefixFingerprint: this.deps.prefix.fingerprint,
      ...(threadProfileInstruction ? { threadProfileInstruction } : {}),
      tools: requestToolSpecs
    })
    // Compaction preflight needs the non-history floor AND the full upcoming
    // request estimate so window-mode budget thresholds see real usage.
    const { requestOverheadTokens, requestInputTokens, composed: preflightComposed } = composeWindowPreflight({
      threadId, turnId, model, providerId, accountId,
      reasoningEffort: modelRoute.reasoningEffort, serviceTier,
      promptCachePartition: promptCachePartition.hash,
      immutablePrefix: this.deps.prefix,
      threadSystemPrompt: thread.systemPrompt,
      modeInstruction,
      contextInstructions, redactedRequestValues, historyRoutesByTurnId,
      attachments, tools: requestToolSpecs, requiredToolName: hardRequiredToolName,
      tokenEconomy: this.deps.tokenEconomy, signal,
      history: items
    })
    const { requestMaxInputTokens, requestHardCapTokens, outputReserveTokens, effectiveBudget } =
      modelStepRequestBudget(modelCapabilities, this.deps.compactor.hardCap(model, providerId))
    let outputBudgetTokens = outputReserveTokens
    // History compaction retries from the latest canonical snapshot to avoid
    // losing concurrent writes. That snapshot deliberately retains internal
    // goal records, including records for goals that later ended or changed.
    // Always restore the model-facing projection after a compaction result so
    // a CAS retry cannot resurrect an obsolete system instruction.
    const projectCompactedGoalHistory = async (candidate: TurnItem[], compacted: boolean): Promise<TurnItem[]> => {
      if (!compacted && sameItemReferences(candidate, items)) return items
      const latest = planTurnSuppressesGoalContext
        ? undefined
        : await (this.deps.threadStore.getMetadata
            ? this.deps.threadStore.getMetadata(threadId)
            : this.deps.threadStore.get(threadId))
      return filterGoalContextsForActiveGoal(candidate, latest?.goal)
    }
    const firstCompaction = await this.deps.historyCompaction.compactIfNeeded({
      items,
      model,
      ...(providerId ? { providerId } : {}),
      ...(accountId ? { accountId } : {}),
      ...(serviceTier ? { serviceTier } : {}),
      signal,
      threadId,
      turnId,
      clientSurface: prepared.clientSurface,
      toolSpecs: requestToolSpecs,
      requestOverheadTokens,
      requestInputTokens,
      outputBudgetTokens,
      requestHardCapTokens, requestMaxInputTokens,
      reserveModelRequest: () => this.deps.budgetGate.reserveAdditionalModelRequest(threadId, turnId)
    })
    if (signal.aborted) return 'aborted'
    // Window-mode context that must ride the NEXT model request: the durable
    // per-window initialization (persisted after transitions) plus one
    // transient budget notice. Both stay out of the immutable system prefix.
    let windowContextInstructions = collectWindowContextInstructions(firstCompaction.history, firstCompaction.notice)
    const postCompactionBudgetGate = await this.deps.budgetGate.recheckReservedMainModelRequest(
      threadId,
      turnId
    )
    if (postCompactionBudgetGate === 'blocked') {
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
    let history = await projectCompactedGoalHistory(firstCompaction.history, firstCompaction.compacted)
    let fallbackCompactionAttempted = false
    let fallbackCompactionApplied = false
    let replacedTokens = firstCompaction.replacedTokens
    const canReusePreflight =
      !firstCompaction.compacted &&
      windowContextInstructions.length === 0 &&
      skillContextInstructions.length === 0 &&
      sameItemReferences(history, items)
    let composedRequest = await composeForwardedModelRequest({
      history,
      threadId,
      thread,
      turnId,
      model,
      modelCapabilities,
      providerId,
      accountId,
      reasoningEffort: modelRoute.reasoningEffort,
      serviceTier,
      modeInstruction,
      contextInstructions: [...contextInstructions, ...windowContextInstructions],
      skillContextInstructions,
      redactedRequestValues,
      historyRoutesByTurnId,
      requestToolSpecs,
      attachments,
      hardRequiredToolName,
      promptCachePartition: promptCachePartition.hash,
      immutablePrefix: this.deps.prefix,
      tokenEconomy: this.deps.tokenEconomy,
      turnAttachments: this.deps.turnAttachments,
      ...(canReusePreflight ? { preflightComposed } : {}),
      signal
    })
    if (signal.aborted) return 'aborted'
    let inputTokens = composedRequest.sentInputTokens
    outputBudgetTokens = effectiveBudget(inputTokens)
    composedRequest = {
      ...composedRequest,
      request: outputBudgetTokens > 0
        ? { ...composedRequest.request, maxTokens: outputBudgetTokens }
        : composedRequest.request
    }
    // Send-boundary fallback: the final request is rebuilt with transient
    // image/browser-use rehydration, token economy, and history hygiene, so it
    // can legitimately be larger than the compaction preflight estimated. When
    // the exact `input + output` still breaks the cap, compact once more with
    // the exact input as the floor and the deterministic heuristic summary
    // (never a second model call), rebuild, and only then fail if it still
    // does not fit. No loops, no recursion, no upstream dispatch before this
    // guard passes.
    if (inputTokens > (requestMaxInputTokens ?? Infinity) || inputTokens + outputBudgetTokens > requestHardCapTokens) {
      fallbackCompactionAttempted = true
      const fallbackCompaction = await this.deps.historyCompaction.compactIfNeeded({
        items: history,
        model,
        ...(providerId ? { providerId } : {}),
        ...(accountId ? { accountId } : {}),
        ...(serviceTier ? { serviceTier } : {}),
        signal,
        threadId,
        turnId,
        clientSurface: prepared.clientSurface,
        toolSpecs: requestToolSpecs,
        requestOverheadTokens,
        requestInputTokens: inputTokens,
        outputBudgetTokens: outputReserveTokens,
        requestHardCapTokens, requestMaxInputTokens,
        allowModelSummary: false,
        reserveModelRequest: () => this.deps.budgetGate.reserveAdditionalModelRequest(threadId, turnId)
      })
      if (signal.aborted) return 'aborted'
      history = await projectCompactedGoalHistory(fallbackCompaction.history, fallbackCompaction.compacted)
      // The fallback may have transitioned to a NEW window: re-collect from
      // the REBUILT history so the retried request never carries stale init.
      windowContextInstructions = collectWindowContextInstructions(history, fallbackCompaction.notice ?? firstCompaction.notice)
      fallbackCompactionApplied = fallbackCompaction.compacted
      replacedTokens += fallbackCompaction.replacedTokens
      composedRequest = await composeForwardedModelRequest({
        history,
        threadId,
        thread,
        turnId,
        model,
        modelCapabilities,
        providerId,
        accountId,
        reasoningEffort: modelRoute.reasoningEffort,
        serviceTier,
        modeInstruction,
        contextInstructions: [...contextInstructions, ...windowContextInstructions],
        skillContextInstructions,
        redactedRequestValues,
        historyRoutesByTurnId,
        requestToolSpecs,
        attachments,
        hardRequiredToolName,
        promptCachePartition: promptCachePartition.hash,
        immutablePrefix: this.deps.prefix,
        tokenEconomy: this.deps.tokenEconomy,
        turnAttachments: this.deps.turnAttachments,
        signal
      })
      if (signal.aborted) return 'aborted'
      inputTokens = composedRequest.sentInputTokens
      outputBudgetTokens = effectiveBudget(inputTokens)
      composedRequest = {
        ...composedRequest,
        request: outputBudgetTokens > 0
          ? { ...composedRequest.request, maxTokens: outputBudgetTokens }
          : composedRequest.request
      }
    }
    const assumedWindowBudget = assumedWindowOutputBudget(modelCapabilities, {
      inputTokens, outputBudgetTokens, outputReserveTokens, requestHardCapTokens, requestMaxInputTokens
    })
    if (assumedWindowBudget !== undefined) {
      outputBudgetTokens = assumedWindowBudget
      if (outputBudgetTokens > 0) {
        composedRequest = { ...composedRequest, request: { ...composedRequest.request, maxTokens: outputBudgetTokens } }
      }
    } else if (inputTokens > (requestMaxInputTokens ?? Infinity) || inputTokens + outputBudgetTokens > requestHardCapTokens) {
      const { reason, message } = describeContextCapFailure({ inputTokens, outputBudgetTokens, outputReserveTokens,
        requestHardCapTokens, requestMaxInputTokens, fallbackCompactionAttempted, fallbackCompactionApplied })
      const details = {
        inputTokens,
        outputBudgetTokens,
        requestHardCapTokens, requestMaxInputTokens,
        softThresholdTokens: this.deps.compactor.thresholds(model, providerId).softThreshold,
        hardThresholdTokens: this.deps.compactor.thresholds(model, providerId).hardThreshold,
        fallbackCompactionAttempted,
        fallbackCompactionApplied,
        replacedTokens,
        reason
      }
      this.deps.rememberFailure(turnId, {
        error: message,
        code: 'context_window_exceeded',
        severity: 'warning',
        details
      })
      await this.deps.events.record({
        kind: 'error',
        threadId,
        turnId,
        message,
        code: 'context_window_exceeded',
        severity: 'warning',
        details
      })
      return 'failed'
    }
    await this.deps.recordPipelineStage(threadId, turnId, 'input_compressed', {
      historyItems: composedRequest.request.history.length,
      requestOverheadTokens,
      outputBudgetTokens,
      outputReserveTokens,
      requestHardCapTokens, requestMaxInputTokens,
      fallbackCompactionAttempted,
      fallbackCompactionApplied
    })
    const { request: composedModelRequest, rawInputTokens, sentInputTokens, tokenEconomy } = composedRequest
    const allowUltraParallelTools = maxToolCallsPerStep > 1 && composedModelRequest.tools.length > 0 &&
      !composedModelRequest.requiredToolName && !softRequiredToolName && composedModelRequest.parallelToolCalls !== false
    const request = {
      ...composedModelRequest,
      ...(turn.reasoningEffort === 'persistent' ? { persistentTurnStartedAt: turn.startedAt ?? turn.createdAt } : {}),
      ...(turn.reasoningEffort === 'kun-ultra' ? {
        [kunUltraMode]: { allowParallelTools: allowUltraParallelTools },
        ...(allowUltraParallelTools && supportsUltraParallelTools(modelCapabilities) ? { parallelToolCalls: true } : {})
      } : {}),
      trace: { roundId: this.deps.ids.next('round_model'), step: stepIndex, purpose: 'assistant' as const },
      [kunAgentTransfer]: (transport: 'HTTP' | 'WebSocket') => {
        if (signal.aborted) return
        void this.deps.events.record({
          kind: 'tool_result_upload_wait', threadId, turnId, status: 'waiting', transport,
          toolResultCount: history.filter(item => item.turnId === turnId && item.kind === 'tool_result').length
        }).catch(() => undefined)
      }
    }
    const requestContext = composedRequest.breakdown
    // Tool results become input to the *next* request. Reserve the bounded
    // ordinary reservation (not the possibly larger forwarded `max_tokens`) so
    // built-in source tools can return the largest honest page that has a
    // realistic chance of fitting instead of relying on the send-time history
    // cleaner to silently rewrite it.
    const sourceResultBudgetTokens = sourceResultBudgetTokensFor(modelCapabilities,
      { inputTokens, outputReserveTokens, requestHardCapTokens, requestMaxInputTokens })
    const contextThresholds = this.deps.compactor.thresholds(model, providerId)
    const contextWindowTokens = modelCapabilities.contextWindowTokens ??
      Math.max(contextThresholds.softThreshold, contextThresholds.hardThreshold)
    await this.deps.events.record({
      kind: 'context_snapshot',
      threadId,
      turnId,
      model: request.model,
      ...(request.providerId ? { providerId: request.providerId } : {}),
      stepIndex,
      contextWindowTokens,
      ...(requestMaxInputTokens ? { maxInputTokens: requestMaxInputTokens } : {}),
      softThresholdTokens: contextThresholds.softThreshold,
      hardThresholdTokens: contextThresholds.hardThreshold,
      estimatedInputTokens: requestContext.total,
      breakdown: {
        tools: requestContext.tools,
        system: requestContext.system,
        skills: requestContext.skills,
        messages: requestContext.messages,
        other: requestContext.other
      },
      toolCount: request.tools.length,
      activeSkillIds: skillResolution.activeSkillIds,
      contextManagement: 'kun-managed',
      nativeHistory: 'none'
    })
    if (tokenEconomy.enabled) {
      await this.deps.recordTokenEconomySavings({
        threadId,
        turnId,
        model,
        rawInputTokens,
        sentInputTokens
      })
    }
    const replayedMessageAttachments = Object.values(request.messageAttachments ?? {})
    const replayedAttachmentCount = replayedMessageAttachments.reduce(
      (count, entry) => count + entry.images.length + entry.textFallbacks.length + entry.documents.length,
      0
    )
    const unavailableAttachmentCount = replayedMessageAttachments.reduce(
      (count, entry) => count + entry.unavailable.length,
      0
    )
    const cacheSignature: CacheRequestSignature = {
      model: request.model,
      providerId: request.providerId?.trim() || clientDiagnostics.provider || 'default',
      endpointFormat: promptCachePartition.protocolVariant,
      prefixFingerprint: promptCachePartition.stableInstructionFingerprint,
      toolCatalogFingerprint: promptCachePartition.toolCatalogFingerprint,
      partitionHash: promptCachePartition.hash,
      partitionPhase: promptCachePartition.phase,
      unavailableAttachmentCount,
      activeSkillIds: skillResolution.activeSkillIds
    }
    const modelContextCount = request.history.filter((item) => item.kind === 'model_context').length
    let effectiveActingModelRoute: ActingTurnModelRoute = actingModelRoute
    let streamRouteResolved = false
    const streamed = await this.deps.modelRoundEngine.run({
      threadId,
      turnId,
      signal,
      request,
      onModelDispatched: recordMemoryRetrieved,
      maxToolCallsPerStep,
      // A retrieval model can occasionally emit one extra parallel call.
      // Preserve the bounded accepted batch instead of failing the whole child.
      ...(toolContext.fastContext
        ? { toolCallOverflowBehavior: 'truncate' as const }
        : {}),
      streamToolMetadata,
      ...(this.deps.toolArgumentRepair?.maxStringBytes !== undefined
        ? { maxToolArgumentStringBytes: this.deps.toolArgumentRepair.maxStringBytes }
        : {}),
      cacheSignature,
      preSendDetails: {
        model: request.model,
        ...clientDiagnostics,
        historyItems: request.history.length,
        toolCount: request.tools.length,
        promptCachePartition: promptCachePartition.hash,
        promptCachePhase: promptCachePartition.phase,
        modelContextCount,
        replayedAttachmentMessageCount: replayedMessageAttachments.length,
        replayedAttachmentCount,
        unavailableAttachmentCount,
        ...(request.requiredToolName ? { requiredToolName: request.requiredToolName } : {}),
        ...attachmentRequestPipelineDetails({
          attachmentIds: turn?.attachmentIds ?? [],
          imageAttachments: attachments.imageAttachments,
          textFallbacks: attachments.textFallbacks,
          documents: attachments.documents,
          modelCapabilities
        })
      },
      postSendDetails: {
        model: request.model,
        ...clientDiagnostics
      },
      onRouteSelected: async (route) => {
        const resolved: ActingTurnModelRoute = {
          model: route.modelId,
          providerId: route.providerId,
          ...(routeAccountId ? { accountId: routeAccountId } : {})
        }
        if (!routeSelectionDeferred && !sameActingModelRoute(actingModelRoute, resolved)) {
          // A frozen local-gateway alias can still resolve mid-stream to one
          // of its pool targets (for example when a wrapper hid
          // selectsRouteTargetDuringStream). Accept the late resolution and
          // pin the concrete target instead of failing the whole turn.
          if (!isPoolAliasActingRoute(actingModelRoute, route)) {
            throw new Error(
              'model route changed after the acting route was frozen: ' +
              `${actingModelRoute.providerId ?? 'default'}/${actingModelRoute.model} -> ` +
              `${resolved.providerId ?? 'default'}/${resolved.model}`
            )
          }
        }
        if (routeSelectionDeferred || !sameActingModelRoute(actingModelRoute, resolved)) {
          effectiveActingModelRoute = resolved
          streamRouteResolved = true
          await this.deps.turns.updateTurnMetadata(threadId, turnId, {
            actingModelRoute: resolved
          })
        }
      },
      writeGeneratedImage: async ({ imageBase64 }) => {
        await this.ensureWorkspaceCheckpoint(
          threadId,
          turnId,
          turn.workspaceCheckpointRequestId,
          signal
        )
        const imgDir = '.kun/images'
        const stamp = new Date().toISOString().replace(/\D/g, '').slice(0, 14)
        const fileName = `img-${stamp}-${randomBytes(2).toString('hex')}.png`
        const relativePath = `${imgDir}/${fileName}`
        const target = await resolveWorkspacePath(relativePath, toolContext, {
          enforceWorkspaceBoundary: true
        })
        await mkdir(dirname(target.absolutePath), { recursive: true })
        const absolutePath = (await resolveWorkspacePath(relativePath, toolContext, {
          enforceWorkspaceBoundary: true
        })).absolutePath
        await writeFile(absolutePath, Buffer.from(imageBase64, 'base64'))
        return { markdown: `\n![generated image](${relativePath})\n` }
      }
    })
    if (streamed.kind === 'context_overflow') {
      return recoverModelContextOverflow({
        deps: this.deps, streamed, history, model, providerId, accountId, serviceTier,
        signal, threadId, turnId, clientSurface: prepared.clientSurface,
        toolSpecs: requestToolSpecs, requestOverheadTokens, requestInputTokens: inputTokens,
        outputBudgetTokens, requestHardCapTokens, retryAttempt: contextOverflowRetryAttempt,
        retry: () => this.run(
          threadId, turnId, signal, stepIndex, maxToolCallsPerStep,
          contextOverflowRetryAttempt + 1
        )
      })
    }
    if (routeSelectionDeferred && streamed.kind === 'tool_calls' && !streamRouteResolved) {
      const message = 'route pool emitted tool calls without resolving a concrete model target'
      this.deps.rememberFailure(turnId, {
        error: message,
        code: 'model_route_unresolved',
        severity: 'error'
      })
      await this.deps.events.record({
        kind: 'error',
        threadId,
        turnId,
        message,
        code: 'model_route_unresolved',
        severity: 'error'
      })
      return 'failed'
    }
    const effectivePrepared: PreparedTurnContext =
      effectiveActingModelRoute === actingModelRoute
        ? prepared
        : { ...prepared, actingModelRoute: effectiveActingModelRoute }
    return this.deps.roundOutcome.resolve({
      threadId,
      turnId,
      streamed,
      ...(request.requiredToolName ? { requiredToolName: request.requiredToolName } : {}),
      ...(softRequiredToolName && !forceToolSuppressionFinalAnswerRecovery
        ? { softRequiredToolName }
        : {}),
      ...(forceToolSuppressionFinalAnswerRecovery || boundedFinalSynthesis
        ? { toolCallsDisabled: true }
        : {}),
      turn,
      prepared: effectivePrepared,
      ...(effectiveActingModelRoute.providerId
        ? { modelProviderId: effectiveActingModelRoute.providerId }
        : {}),
      modelReasoningEffort: modelRoute.reasoningEffort ?? 'auto',
      sourceResultBudgetTokens,
      toolProviderMetadata,
      toolKinds,
      toolProviderKinds,
      svgCompletion
    })
  }

  private async ensureWorkspaceCheckpoint(
    threadId: string,
    turnId: string,
    checkpointRequestId: string | undefined,
    signal: AbortSignal
  ): Promise<void> {
    if (!checkpointRequestId || !this.deps.awaitWorkspaceCheckpoint) return
    const key = `${turnId}:${checkpointRequestId}`
    let gate = this.workspaceCheckpointGates.get(key)
    if (!gate) {
      const pending = (async () => {
        const checkpointId = await this.deps.awaitWorkspaceCheckpoint!(checkpointRequestId, signal)
        if (!checkpointId) return
        await this.deps.turns.updateTurnMetadata(threadId, turnId, {
          workspaceCheckpointId: checkpointId
        })
        await this.deps.turns.updateItem(threadId, `item_${turnId}_user`, {
          workspaceCheckpointId: checkpointId
        })
      })()
      const tracked = pending.finally(() => {
        if (this.workspaceCheckpointGates.get(key) === tracked) {
          this.workspaceCheckpointGates.delete(key)
        }
      })
      gate = tracked
      this.workspaceCheckpointGates.set(key, gate)
    }
    await gate
  }
}
