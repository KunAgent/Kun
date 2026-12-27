import { randomUUID } from 'node:crypto'
import type { ToolCallLike, ToolHostContext, ToolHostResult } from '../ports/tool-host.js'
import { collectTurnPaths } from '../domain/turn-change-paths.js'
import { makeToolResultItem } from '../domain/item.js'
import { exclusiveNewContextBatchError } from '../services/context-window-transition-coordinator.js'
import type { ToolDispatchInput, ToolDispatchOutcome } from './turn-execution-types.js'
import { collectParallelToolDispatchCandidates } from './tool-dispatch-policy.js'
import { toolCallFingerprint, type ToolStormBreaker } from './tool-storm-breaker.js'
import type { ToolExecutionService } from './tool-execution-service.js'
import {
  FAST_CONTEXT_SOURCE_TOOL_CAPACITY,
  withFastContextSourceToolSlot
} from './fast-context-source-semaphore.js'

export type ToolCallDispatcherInput = {
  dispatch: ToolDispatchInput
  context: ToolHostContext
  stormBreaker?: Pick<ToolStormBreaker, 'inspect' | 'recordResult' | 'inspectRejectedBatch'>
  onToolExecuted?: (toolName: string, result: ToolHostResult) => void
  /** Host-owned budget guard between batches; pending calls still get results. */
  canContinue?: () => boolean | Promise<boolean>
  maxParallelCalls?: () => number
}

/**
 * Ordered dispatcher for model-ready tool calls. It never emits tool_call
 * records itself: the model round has already persisted those before calling
 * into this boundary. Execution and result persistence live in
 * ToolExecutionService so this class can focus on batching and ordering.
 */
export class ToolCallDispatcher {
  constructor(
    private readonly toolExecution: Pick<
      ToolExecutionService,
      'executeSafely' | 'persistResult' | 'persistSuppressed'
    > & Partial<Pick<ToolExecutionService, 'clearDeferredPresentation' | 'finalizeToolBatch'>>
  ) {}

  async suppressAll(dispatch: ToolDispatchInput, reason: string): Promise<void> {
    for (const call of dispatch.calls) {
      await this.toolExecution.persistSuppressed({
        threadId: dispatch.threadId,
        turnId: dispatch.turnId,
        call,
        reason
      })
    }
  }

  async dispatch(input: ToolCallDispatcherInput): Promise<ToolDispatchOutcome> {
    const { dispatch } = input
    let index = 0
    let executedAny = false
    let suppressedAny = false
    // Writes and verification run serially. Never infer a change from proposed
    // arguments or reuse an out-of-date scope for a same-batch check.
    const verifyPaths = dispatch.calls.some(call => call.toolName === 'verify_changes')
      ? new Set(input.context.verificationPaths) : undefined
    const observe = (result: ToolHostResult) => {
      if (!verifyPaths) return
      for (const path of collectTurnPaths([result.item], dispatch.turnId)) verifyPaths.add(path)
    }

    // Window transitions are exclusive: a batch mixing new_context with any
    // other call is rejected before a single side effect runs. Every call
    // still receives an error result so the model is told to retry the
    // transition on its own.
    const exclusiveError = exclusiveNewContextBatchError(dispatch.calls)
    if (exclusiveError) {
      const storm = input.stormBreaker?.inspectRejectedBatch(dispatch.calls)
      if (storm?.suppress) {
        await this.suppressAll(dispatch, storm.reason ?? exclusiveError.message)
        return 'all_suppressed'
      }
      for (const call of dispatch.calls) {
        await this.toolExecution.persistResult(dispatch.threadId, dispatch.turnId, call, {
          item: makeToolResultItem({
            id: `item_${call.callId}`,
            turnId: dispatch.turnId,
            threadId: dispatch.threadId,
            callId: call.callId,
            toolName: call.toolName,
            toolKind: call.toolKind ?? 'tool_call',
            output: { code: 'mixed_batch_rejected', error: exclusiveError.message },
            isError: true
          }),
          approved: false
        })
      }
      return 'continue'
    }

    while (index < dispatch.calls.length) {
      if (dispatch.signal.aborted) return 'aborted'
      if (input.canContinue && !await input.canContinue()) {
        await this.suppressAll({ ...dispatch, calls: dispatch.calls.slice(index) },
          'The active goal stopped because its outcome-progress budget was exhausted.')
        return 'budget_exhausted'
      }
      const call = dispatch.calls[index]
      if (!call) break

      const storm = input.stormBreaker?.inspect(call)
      if (storm?.suppress) {
        suppressedAny = true
        await this.toolExecution.persistSuppressed({
          threadId: dispatch.threadId,
          turnId: dispatch.turnId,
          call,
          reason: storm.reason
        })
        index += 1
        continue
      }

      const parallelCandidates = !dispatch.serialOnly && collectParallelToolDispatchCandidates({
        calls: dispatch.calls,
        startIndex: index,
        policy: {
          approvalPolicy: dispatch.approvalPolicy,
          toolProviderKinds: dispatch.toolProviderKinds,
          ...(input.context.fastContext
            ? { maxParallelReadOnly: FAST_CONTEXT_SOURCE_TOOL_CAPACITY }
            : {})
        }
      })
      if (!parallelCandidates) {
        if (input.context.abortSignal.aborted) {
          throw input.context.abortSignal.reason ?? new Error('Tool execution aborted')
        }
        const context = call.toolName === 'verify_changes' && verifyPaths?.size
          ? { ...input.context, verificationPaths: [...verifyPaths] }
          : contextForSourceCalls(input.context, [call])
        const result = await executeWithFastContextSlot(this.toolExecution, {
          threadId: dispatch.threadId,
          turnId: dispatch.turnId,
          call,
          context,
          deferSettledPresentation: true
        })
        if (input.context.abortSignal.aborted) {
          this.toolExecution.clearDeferredPresentation?.(dispatch.threadId, dispatch.turnId, call.callId)
          throw input.context.abortSignal.reason ?? new Error('Tool execution aborted')
        }
        executedAny = true
        await this.toolExecution.persistResult(dispatch.threadId, dispatch.turnId, call, result)
        observe(result)
        input.stormBreaker?.recordResult(call, result)
        input.onToolExecuted?.(call.toolName, result)
        index += 1
        continue
      }

      const batch: ToolCallLike[] = [call]
      index += 1
      let suppressedAfterBatch: { call: ToolCallLike; reason?: string } | undefined
      const batchLimit = Math.max(1, input.maxParallelCalls?.() ?? parallelCandidates.calls.length)
      const fingerprints = input.stormBreaker && batchLimit > 1 && parallelCandidates.calls.length > 1
        ? new Set([toolCallFingerprint(call)]) : undefined
      for (const next of parallelCandidates.calls.slice(1, batchLimit)) {
        // Settle identical calls before admitting another so one large batch
        // cannot run past the failure threshold before results are observed.
        if (fingerprints) {
          const fingerprint = toolCallFingerprint(next)
          if (fingerprints.has(fingerprint)) break
          fingerprints.add(fingerprint)
        }
        const nextStorm = input.stormBreaker?.inspect(next)
        if (nextStorm?.suppress) {
          suppressedAfterBatch = { call: next, reason: nextStorm.reason }
          index += 1
          break
        }
        batch.push(next)
        index += 1
      }

      const parallelBatchId = batch.length >= 2 ? randomUUID() : undefined
      const batchContext = contextForSourceCalls(input.context, input.context.fastContext ? dispatch.calls : batch)
      const settled = await Promise.allSettled(
        batch.map((entry) => executeWithFastContextSlot(this.toolExecution, {
          threadId: dispatch.threadId,
          turnId: dispatch.turnId,
          call: entry,
          context: batchContext,
          ...(parallelBatchId ? { parallelBatchId } : {}),
          deferSettledPresentation: true
        }))
      )
      executedAny = true
      const clearRemainingDeferred = (fromIndex: number): void => {
        for (let remaining = fromIndex; remaining < batch.length; remaining += 1) {
          const pendingCall = batch[remaining]
          if (pendingCall) {
            this.toolExecution.clearDeferredPresentation?.(dispatch.threadId, dispatch.turnId, pendingCall.callId)
          }
        }
      }
      let finalizedResults: ReadonlyArray<ToolHostResult | undefined> | undefined
      if (
        input.context.fastContext
        && batch.length >= 2
        && !input.context.abortSignal.aborted
        && this.toolExecution.finalizeToolBatch
      ) {
        const firstRejected = settled.findIndex((entry) => entry.status === 'rejected')
        const prefixLength = firstRejected === -1 ? batch.length : firstRejected
        if (prefixLength >= 2) {
          const batchEntries: Array<{ call: ToolCallLike; result: ToolHostResult }> = []
          for (let batchIndex = 0; batchIndex < prefixLength; batchIndex += 1) {
            const entry = settled[batchIndex]
            const batchCall = batch[batchIndex]
            if (entry?.status === 'fulfilled' && batchCall) {
              batchEntries.push({ call: batchCall, result: entry.value })
            }
          }
          if (batchEntries.length >= 2) {
            try {
              finalizedResults = await this.toolExecution.finalizeToolBatch(batchEntries, input.context)
            } catch (error) {
              clearRemainingDeferred(0)
              throw error
            }
          }
        }
      }
      for (let batchIndex = 0; batchIndex < batch.length; batchIndex += 1) {
        if (input.context.abortSignal.aborted) {
          clearRemainingDeferred(batchIndex)
          throw input.context.abortSignal.reason ?? new Error('Tool execution aborted')
        }
        const result = settled[batchIndex]
        const batchCall = batch[batchIndex]
        if (!result || !batchCall) continue
        if (result.status === 'rejected') {
          clearRemainingDeferred(batchIndex)
          throw result.reason
        }
        const finalResult = finalizedResults?.[batchIndex] ?? result.value
        await this.toolExecution.persistResult(dispatch.threadId, dispatch.turnId, batchCall, finalResult)
        observe(finalResult)
        input.stormBreaker?.recordResult(batchCall, finalResult)
        input.onToolExecuted?.(batchCall.toolName, finalResult)
      }

      if (suppressedAfterBatch) {
        if (input.context.abortSignal.aborted) {
          throw input.context.abortSignal.reason ?? new Error('Tool execution aborted')
        }
        suppressedAny = true
        await this.toolExecution.persistSuppressed({
          threadId: dispatch.threadId,
          turnId: dispatch.turnId,
          call: suppressedAfterBatch.call,
          reason: suppressedAfterBatch.reason
        })
      }
    }

    if (!executedAny) return 'all_suppressed'
    return suppressedAny ? 'some_suppressed' : 'continue'
  }
}

function executeWithFastContextSlot(
  toolExecution: Pick<ToolExecutionService, 'executeSafely'>,
  input: Parameters<ToolExecutionService['executeSafely']>[0]
) {
  return withFastContextSourceToolSlot({
    context: input.context,
    toolName: input.call.toolName,
    work: () => toolExecution.executeSafely(input)
  })
}

const SOURCE_TOOL_NAMES = new Set(['read', 'grep', 'glob', 'find'])

function contextForSourceCalls(context: ToolHostContext, calls: readonly ToolCallLike[]): ToolHostContext {
  const sourceCalls = calls.filter((call) => SOURCE_TOOL_NAMES.has(call.toolName))
  if (!context.sourceResultBudgetTokens || sourceCalls.length === 0) return context
  return {
    ...context,
    sourceResultBudgetTokens: Math.max(1, Math.floor(context.sourceResultBudgetTokens / sourceCalls.length))
  }
}
