import { classifyToolDispatchLane } from './tool-dispatch-policy.js'
import { callAllowed, turnExecutionPolicy } from './turn-execution-policy.js'
import type { ToolCallLike } from '../ports/tool-host.js'
import type { ToolResultTurnItem } from '../contracts/items.js'
import { GraphPlanningDraftV1Schema } from '../contracts/graph-planning.js'
import { CREATE_PLAN_TOOL_NAME } from '../adapters/tool/create-plan-tool.js'
import { GRAPH_DEFINE_PLAN_TOOL_NAME } from '../adapters/tool/graph-define-plan-tool.js'
import {
  DESIGN_SVG_ANIMATE_TOOL_NAME,
  DESIGN_SVG_EDIT_TOOL_NAME,
  DESIGN_SVG_VALIDATE_TOOL_NAME
} from '../adapters/tool/design-svg-tool.js'
import { isPostToolFailureProgressText } from './continuation-instructions.js'
import { svgArtifactCompletionState } from './svg-artifact-completion.js'
import type { ModelRoundOutcome } from './turn-execution-types.js'
import { RoundOutcomeRecoveryPhase } from './round-outcome-recovery-phase.js'
import {
  GRAPH_CREATE_RUN_TOOL_NAME,
  CANVAS_RECEIPT_TIMEOUT_MS,
  IM_PUBLICATION_MAX_RECOVERY_STEPS,
  type RoundOutcomeInput
} from './round-outcome-state.js'
import { SEND_IM_MESSAGE_TOOL_NAME } from '../rooms/room-im-message-tool.js'
import { PRIVATE_PUBLICATION_TOOL_NAMES, isCardRequestTool } from '../rooms/room-im-delivery.js'

export {
  GRAPH_CREATE_RUN_TOOL_NAME,
  IM_PUBLICATION_MAX_RECOVERY_STEPS,
  MAX_GRAPH_CREATE_RUN_ATTEMPTS,
  MAX_GRAPH_CREATE_RUN_RECOVERY_STEPS,
  type GraphCreateRunRecoveryReason,
  type RoundOutcomeCoordinatorDeps,
  type RoundOutcomeInput,
  type RoundToolProviderMetadata
} from './round-outcome-state.js'

/**
 * Converts one completed model stream into the next loop action. It owns the
 * bounded post-stream recovery windows, but not request construction, model
 * streaming, tool execution, or terminal turn settlement.
 */
export class RoundOutcomeCoordinator extends RoundOutcomeRecoveryPhase {
  private async recoverPrivatePublication(input: RoundOutcomeInput): Promise<ModelRoundOutcome> {
    const steps = (this.imPublicationRecoveryByTurn.get(input.turnId) ?? 0) + 1
    if (steps <= IM_PUBLICATION_MAX_RECOVERY_STEPS) {
      this.imPublicationRecoveryByTurn.set(input.turnId, steps)
      await this.deps.events.record({
        kind: 'error', threadId: input.threadId, turnId: input.turnId,
        message: 'Conversation needs a user-visible response before continuing.',
        code: 'im_message_missing', severity: 'warning'
      })
      return 'continue'
    }
    return this.failHardRequiredTool(input, 'im_final_missing',
      'The private Agent could not publish a complete response after two attempts. No pending work was replayed.')
  }
  /**
   * A room step's deliverable is its accepted scoped submission
   * (submit_room_plan, submit_room_review, declare_room_checks,
   * send_room_message, or an accepted agent handoff). Providers may then end
   * the turn with a bare reasoning item and no visible output; the durable
   * submission makes that a normal completion, not an empty response.
   */
  private hasAcceptedRoomSubmission(input: RoundOutcomeInput): boolean {
    if (!input.prepared.toolDiscoveryContext.roomStepKind) return false
    return input.prepared.history.some((item) =>
      item.turnId === input.turnId &&
      item.kind === 'tool_result' &&
      item.isError !== true &&
      typeof item.output === 'object' && item.output !== null &&
      (item.output as { accepted?: unknown }).accepted === true
    )
  }

  /**
   * A peer reply or a coordination plan is the step's whole deliverable: the
   * host publishes the accepted submission and discards any later prose. Ending
   * the turn here skips that discarded model round, which also keeps the window
   * in which a parallel member's answer makes this staged draft stale small.
   * A held (not accepted) draft keeps the turn going so the member can revise.
   */
  private async acceptedFinalRoomSubmission(input: RoundOutcomeInput,
    calls: readonly { callId: string; toolName: string }[]): Promise<boolean> {
    const context = input.prepared.toolDiscoveryContext
    const toolName = context.roomStepKind === 'coordination' ? 'submit_room_plan'
      : context.roomStepKind === 'discussion' && context.roomPeer === true ? 'send_room_message' : undefined
    if (!toolName || !calls.some((call) => call.toolName === toolName)) return false
    const items = await this.deps.sessionStore.loadItems(input.threadId)
    return items.some((item) => item.turnId === input.turnId && item.kind === 'tool_result' &&
      item.toolName === toolName && item.isError !== true &&
      calls.some((call) => call.callId === item.callId) &&
      typeof item.output === 'object' && item.output !== null &&
      (item.output as { accepted?: unknown }).accepted === true)
  }

  /**
   * A bot conversation turn owes the user a visible bubble. It is still
   * pending while the turn has no successful send_im_message result and the
   * model can still call the tool (not during tool-disabled recovery).
   */
  private conversationPublicationPending(input: RoundOutcomeInput): boolean {
    const context = input.prepared.toolDiscoveryContext
    if (context.roomStepKind !== 'conversation' || context.roomAgent !== true) return false
    if (input.prepared.privateDelivery) {
      const delivery = input.prepared.privateDelivery
      return delivery.finalResponseRequired && !delivery.waitingOnUser && !delivery.finalCurrent
    }
    if (input.toolCallsDisabled || !input.toolKinds.has(SEND_IM_MESSAGE_TOOL_NAME)) return false
    return !input.prepared.history.some((item) =>
      item.turnId === input.turnId &&
      item.kind === 'tool_result' &&
      item.toolName === SEND_IM_MESSAGE_TOOL_NAME &&
      item.isError !== true
    )
  }

  /**
   * A successful send_im_message call is the visible deliverable of a bot
   * conversation or remote IM turn. Once it lands, a silent stop is a normal
   * completion — the bubble already answered the user — rather than a
   * missing final answer.
   */
  private conversationPublicationDelivered(input: RoundOutcomeInput): boolean {
    const context = input.prepared.toolDiscoveryContext
    const scoped =
      (context.roomStepKind === 'conversation' && context.roomAgent === true) ||
      context.imContext === true
    if (!scoped) return false
    if (input.prepared.privateDelivery) {
      return input.prepared.privateDelivery.waitingOnUser || input.prepared.privateDelivery.finalCurrent
    }
    return input.prepared.history.some((item) =>
      item.turnId === input.turnId &&
      item.kind === 'tool_result' &&
      item.toolName === SEND_IM_MESSAGE_TOOL_NAME &&
      item.isError !== true
    )
  }

  private async executionPolicy(input: RoundOutcomeInput) {
    const steering = this.deps.steering
    const turn = steering?.hasDurablePending(input.turnId)
      ? await this.deps.turns.getTurn(input.threadId, input.turnId) ?? input.turn : input.turn
    return turnExecutionPolicy(turn, input.prepared.history, steering?.peek(input.turnId))
  }

  /** Only host-authored, independent read-only calls. Use the same dispatch
   * boundary as ordinary tools, without touching model recovery counters. */
  async dispatchInvestigation(input: RoundOutcomeInput, call: ToolCallLike, signal: AbortSignal) {
    const policy = await this.executionPolicy(input)
    const dispatch = { ...this.toolDispatchInput(input, [call], true), signal }
    if (policy && !callAllowed(policy, { name: call.toolName }, call.arguments)) {
      await this.deps.suppressToolCalls(dispatch, 'User steering disabled further delegation.')
      return 'all_suppressed' as const
    }
    return this.deps.dispatchToolCalls(dispatch)
  }

  async resolve(input: RoundOutcomeInput): Promise<ModelRoundOutcome> {
    if (input.streamed.kind === 'aborted') return 'aborted'
    if (input.streamed.kind === 'context_overflow') return 'failed'
    if (input.streamed.kind === 'failed') return 'failed'

    const streamSnapshot = input.streamed.snapshot
    let completedToolCalls = [...streamSnapshot.toolCalls]
    if (completedToolCalls.length === 0) {
      if (input.requiredToolName) {
        return this.resolveMissingRequiredTool(input)
      }
      if (input.svgCompletion && !input.svgCompletion.validationAfterMutation) {
        return this.recoverRequiredSvgCompletion(input, input.svgCompletion)
      }
      const toolSuppressionRecoverySteps = this.toolSuppressionRecoverySteps(input.turnId)
      if (toolSuppressionRecoverySteps > 0 && !streamSnapshot.text.trim()) {
        return this.resolveEmptyToolSuppressionRecovery(input)
      }
      if (toolSuppressionRecoverySteps > 0 && !input.softRequiredToolName) {
        // A non-empty answer is the successful terminal outcome of suppression
        // recovery. Do not clear the phase and then fall through to active-goal
        // continuation: that would advertise tools again and let the same
        // suppressed calls restart an unbounded loop.
        this.toolSuppressionRecoveryStepsByTurn.delete(input.turnId)
        if (input.prepared.activeGoalInstruction) {
          this.deps.suppressGoalResume(input.turnId, 'stalled')
        }
        return 'stop'
      }
      if (input.softRequiredToolName) {
        return this.resolveMissingSoftRequiredTool(input, streamSnapshot.text)
      }
      if (streamSnapshot.text.trim()) {
        this.toolSuppressionRecoveryStepsByTurn.delete(input.turnId)
      }
      // In a bot IM conversation, ordinary assistant text is internal and
      // never shown: stopping without a send_im_message bubble leaves the
      // user with nothing. Nudge toward the explicit publication tool, then
      // let normal settlement mark the unpublished run as skipped.
      if (
        streamSnapshot.stopReason !== 'length' &&
        this.conversationPublicationPending(input)
      ) {
        if (input.prepared.privateDelivery?.finalResponseRequired) {
          if (input.toolCallsDisabled) return this.failHardRequiredTool(input, 'im_final_missing',
            'The private Agent cannot publish a complete response because tools are unavailable.')
          return this.recoverPrivatePublication(input)
        }
        const steps = (this.imPublicationRecoveryByTurn.get(input.turnId) ?? 0) + 1
        if (steps <= IM_PUBLICATION_MAX_RECOVERY_STEPS) {
          this.imPublicationRecoveryByTurn.set(input.turnId, steps)
          return 'continue'
        }
      }
      const hasCurrentTurnFileChange = input.prepared.history.some(
        (item) =>
          item.turnId === input.turnId &&
          item.kind === 'tool_call' &&
          item.toolKind === 'file_change' &&
          item.toolName !== CREATE_PLAN_TOOL_NAME
      )
      if (
        streamSnapshot.stopReason === 'stop' &&
        !streamSnapshot.text.trim() &&
        hasCurrentTurnFileChange &&
        !this.conversationPublicationDelivered(input)
      ) {
        return this.resolveEmptyPostToolResponse(input)
      }
      if (streamSnapshot.stopReason === 'stop' && input.prepared.activeGoalInstruction) {
        return this.resolveGoalNoToolResponse(input, streamSnapshot.text)
      }
      if (
        streamSnapshot.stopReason === 'stop' &&
        streamSnapshot.text.trim() &&
        input.prepared.orchestration !== 'graph' &&
        !input.prepared.planTurnActive &&
        this.hasFailedOrdinaryToolResult(input) &&
        isPostToolFailureProgressText(streamSnapshot.text)
      ) {
        return this.advancePostToolFailureRecovery(input)
      }
      if (streamSnapshot.stopReason === 'length') {
        return this.advanceOutputTruncationRecovery(input)
      }
      if (
        streamSnapshot.stopReason === 'stop' &&
        !streamSnapshot.text.trim() &&
        !streamSnapshot.reasoning.trim()
      ) {
        if (this.hasAcceptedRoomSubmission(input)) return 'stop'
        if (this.conversationPublicationDelivered(input)) return 'stop'
        return this.failEmptyTerminalResponse(input)
      }
      return 'stop'
    }

    // Tool activity ends a text-only streak, but does not by itself reset
    // the separate outcome-evidence budget.
    this.goalNoToolRecoveryStepsByTurn.delete(input.turnId)
    this.emptyPostToolRecoveryStepsByTurn.delete(input.turnId)
    this.outputTruncationRecoveryStepsByTurn.delete(input.turnId)
    if (input.toolCallsDisabled) {
      const message = input.fastContextSynthesis
        ? 'Fast Context expected final synthesis; tool requests were not executed.'
        : 'Tool calls are disabled during final-answer recovery; the provider-emitted calls were not executed.'
      await this.deps.suppressToolCalls(
        this.toolDispatchInput(input, completedToolCalls, true),
        message
      )
      return this.failToolSuppressionRecovery(input.threadId, input.turnId, input.fastContextSynthesis)
    }
    if (input.investigationOnly && completedToolCalls.some(call => classifyToolDispatchLane(call, {
      approvalPolicy: input.prepared.approvalPolicy, toolProviderKinds: input.toolProviderKinds
    }) !== 'read_only')) {
      await this.deps.suppressToolCalls(this.toolDispatchInput(input, completedToolCalls, true),
        'Only independent local reads are allowed until the investigation joins. Reassess other actions after the reports arrive.')
      return 'continue'
    }
    // A provider can emit an unadvertised call. Enforce the user's opt-out at
    // execution as well as hiding the tools from the effective catalog.
    const policy = await this.executionPolicy(input)
    if (policy) {
      const prohibited = completedToolCalls.filter(call => !callAllowed(policy, {
        name: call.toolName, toolKind: input.toolKinds.get(call.toolName) ?? call.toolKind
      }, call.arguments))
      if (prohibited.length) {
        await this.deps.suppressToolCalls(this.toolDispatchInput(input, prohibited, true),
          'The user restricted this action. Do not retry it. Continue within the remaining permissions.')
        completedToolCalls = completedToolCalls.filter(call => !prohibited.includes(call))
        if (!completedToolCalls.length) return this.advanceToolSuppressionRecovery(input)
      }
    }
    const gate = input.prepared.privateDelivery?.gate ?? 'none'
    const forbidden = gate === 'none' ? [] : completedToolCalls.filter((call) =>
      !PRIVATE_PUBLICATION_TOOL_NAMES.includes(call.toolName as typeof PRIVATE_PUBLICATION_TOOL_NAMES[number]))
    if (forbidden.length) {
      await this.deps.suppressToolCalls(this.toolDispatchInput(input, forbidden, true),
        `Private Room ${gate} gate: this call was not executed. This is not a service failure. ` +
        `If still gated, call send_im_message alone with phase ${gate}, or phase final if complete. ` +
        `After an accepted ${gate} message, retry still-needed work separately in the next model step.`)
    }
    const permittedCalls = forbidden.length ? completedToolCalls.filter((call) => !forbidden.includes(call)) : completedToolCalls
    if (gate !== 'none' && permittedCalls.length === 0) return this.recoverPrivatePublication(input)
    const dispatchableToolCalls = await this.suppressMismatchedRequiredToolCalls(
      input,
      permittedCalls
    )
    if (input.requiredToolName && dispatchableToolCalls.length === 0) {
      if (input.requiredToolName === GRAPH_CREATE_RUN_TOOL_NAME) {
        return this.advanceGraphCreateRunRecovery(input, 'mismatch')
      }
      return this.failHardRequiredTool(input, 'required_tool_mismatch', [
        `Model called a tool other than the required \`${input.requiredToolName}\`.`,
        'The mismatched call was suppressed and was not executed.'
      ].join(' '))
    }
    const dispatch = this.toolDispatchInput(input, dispatchableToolCalls, true)
    const dispatched = await this.deps.dispatchToolCalls(
      policy?.allowParallelExecution === false ? { ...dispatch, serialOnly: true } : dispatch
    )
    if (dispatched === 'aborted') return 'aborted'
    if (dispatched === 'goal_stopped') return 'stop'
    if (dispatched === 'budget_exhausted') return 'failed'
    if (await this.acceptedFinalRoomSubmission(input, dispatchableToolCalls)) return 'stop'
    const publicationCalls = dispatchableToolCalls.filter((call) => PRIVATE_PUBLICATION_TOOL_NAMES.includes(
      call.toolName as typeof PRIVATE_PUBLICATION_TOOL_NAMES[number]))
    if (publicationCalls.length) {
      const settled = await this.deps.sessionStore.loadItems(input.threadId)
      const published = settled.some((item) => item.turnId === input.turnId && item.kind === 'tool_result' &&
        publicationCalls.some((call) => call.callId === item.callId && call.toolName === item.toolName) &&
        item.isError !== true && (item.toolName !== SEND_IM_MESSAGE_TOOL_NAME ||
          (typeof item.output === 'object' && item.output !== null &&
            (item.output as { accepted?: unknown }).accepted === true)) &&
        (!isCardRequestTool(item.toolName) ||
          (typeof item.output === 'object' && item.output !== null &&
            (item.output as { requested?: unknown }).requested === true)))
      if (published) this.imPublicationRecoveryByTurn.delete(input.turnId)
      else if (gate !== 'none') return this.recoverPrivatePublication(input)
    }
    const graphCreateCalls = dispatchableToolCalls.filter(
      (call) => call.toolName === GRAPH_CREATE_RUN_TOOL_NAME
    )
    if (input.requiredToolName === GRAPH_CREATE_RUN_TOOL_NAME && graphCreateCalls.length > 0) {
      return this.resolveDispatchedGraphCreate(input, graphCreateCalls)
    }
    const graphDefineCalls = dispatchableToolCalls.filter(
      (call) => call.toolName === GRAPH_DEFINE_PLAN_TOOL_NAME
    )
    if (graphDefineCalls.length > 0) {
      const callIds = new Set(graphDefineCalls.map((call) => call.callId))
      const latestItems = await this.deps.sessionStore.loadItems(input.threadId)
      const results = latestItems.filter((item): item is ToolResultTurnItem =>
        item.turnId === input.turnId &&
        item.kind === 'tool_result' &&
        item.toolName === GRAPH_DEFINE_PLAN_TOOL_NAME &&
        callIds.has(item.callId))
      const latestDraft = results
        .flatMap((result) => {
          if (!result.output || typeof result.output !== 'object') return []
          const parsed = GraphPlanningDraftV1Schema.safeParse(
            (result.output as Record<string, unknown>).draft
          )
          return parsed.success ? [parsed.data] : []
        })
        .sort((left, right) => right.revision - left.revision)[0]
      if (latestDraft) {
        await this.deps.turns.updateTurnMetadata(input.threadId, input.turnId, {
          graphPlanningLifecycle: {
            version: 1,
            draftId: latestDraft.id,
            reservedRunId: latestDraft.reservedRunId,
            state: latestDraft.status,
            draftRevision: latestDraft.revision
          }
        })
      }
      const paused = results.some((result) => {
        const output = result.output
        if (!output || typeof output !== 'object') return false
        const record = output as Record<string, unknown>
        const draft = record.draft
        const state = draft && typeof draft === 'object'
          ? (draft as Record<string, unknown>).status
          : undefined
        return record.retryable === false && state === 'needs_correction'
      })
      if (paused) return 'stop'
      const hostError = results.find((result) => {
        if (!result.output || typeof result.output !== 'object') return false
        const output = result.output as Record<string, unknown>
        const draft = output.draft
        const state = draft && typeof draft === 'object'
          ? (draft as Record<string, unknown>).status
          : undefined
        return output.code === 'graph_planning_host_error' || state === 'host_error'
      })
      if (hostError) {
        const output = hostError.output as Record<string, unknown>
        const message = typeof output.error === 'string'
          ? output.error
          : 'Graph planning stopped because the host could not persist or commit the draft.'
        this.deps.rememberFailure(input.turnId, {
          error: message,
          code: 'graph_planning_host_error',
          details: output,
          severity: 'error'
        })
        return 'failed'
      }
      if (results.some((result) => result.isError !== true)) {
        this.graphPlanNoToolRecoveryByTurn.delete(input.turnId)
      }
    }
    if (dispatched === 'all_suppressed') {
      if (gate !== 'none') return this.recoverPrivatePublication(input)
      if (input.prepared.dedicatedSvgTurn) {
        const latestItems = await this.deps.sessionStore.loadItems(input.threadId)
        const latestCompletion = svgArtifactCompletionState(latestItems, input.turnId)
        if (!latestCompletion.validationAfterMutation) {
          return this.recoverRequiredSvgCompletion(input, latestCompletion)
        }
      }
      return this.advanceToolSuppressionRecovery(input)
    }
    await this.updatePostToolFailureRecoveryAfterDispatch(input, dispatchableToolCalls)
    // Keep the recovery budget across unrelated successful rounds, too.
    // Otherwise alternating a suppressed call and echo can run forever.
    if (this.deps.receipts) {
      // Two-phase design tools: block the next model request until the
      // renderer confirms the canvas applied (or the timeout finalizes the
      // result as `unverified`). The model then sees the real outcome.
      await this.deps.receipts.awaitTurnReceipts(
        input.threadId,
        input.turnId,
        CANVAS_RECEIPT_TIMEOUT_MS
      )
    }
    if (input.prepared.dedicatedSvgTurn && completedToolCalls.some((call) =>
      call.toolName === DESIGN_SVG_EDIT_TOOL_NAME ||
      call.toolName === DESIGN_SVG_ANIMATE_TOOL_NAME ||
      call.toolName === DESIGN_SVG_VALIDATE_TOOL_NAME
    )) {
      const latestItems = await this.deps.sessionStore.loadItems(input.threadId)
      const latestCompletion = svgArtifactCompletionState(latestItems, input.turnId)
      const progressed =
        latestCompletion.mutationRevision !== input.svgCompletion?.mutationRevision ||
        (!input.svgCompletion?.validationAfterMutation && latestCompletion.validationAfterMutation)
      if (!progressed) {
        return this.recoverRequiredSvgCompletion(input, latestCompletion)
      }
      this.svgCompletionRecoveryStepsByTurn.delete(input.turnId)
    }
    // Unrelated successful calls must not mask a repeating suppressed failure.
    if (dispatched === 'some_suppressed') return this.advanceToolSuppressionRecovery(input)
    return 'continue'
  }
}
