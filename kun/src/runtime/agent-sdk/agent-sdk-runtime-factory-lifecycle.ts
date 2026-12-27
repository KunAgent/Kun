/**
 * Binds the decoupled {@link AgentSdkRuntime} to kun's real runtime services.
 * This is the only place that touches the SDK package and kun's concrete stores,
 * keeping the orchestration (and its tests) free of both.
 */
import { AgentSdkRuntime, type SdkRuntimeDeps } from './agent-sdk-runtime.js'
import type { SdkApi } from './sdk-protocol.js'
import type { TurnRunOutcome } from '../../loop/turn-execution-types.js'
import { filterGoalContextsForGoalKey } from '../../loop/continuation-instructions.js'
import { type TurnItem } from '../../contracts/items.js'
import { sdkProcessBaseEnv } from './sdk-process-environment.js'
import { nativeAgentNetworkEnv } from '../../harness/native-agent-network.js'
import {
  delegatedGraphCompletionCheck,
  parkDelegatedGraphTurnAfterRecovery
} from '../delegated-graph-turn-policy.js'

import { maybeExternalSubagentRouting } from '../external-subagent-routing.js'
import { DelegatedItemTimes } from '../delegated-item-times.js'
import type { AgentSdkRuntimeFactoryDeps } from './agent-sdk-runtime-factory-contracts.js'
import type { AgentSdkFactoryContext } from './agent-sdk-runtime-factory-context.js'

export function createAgentSdkLifecycleRuntimeDeps(
  deps: AgentSdkRuntimeFactoryDeps,
  context: AgentSdkFactoryContext,
  loadSdk: () => Promise<SdkApi>
): Omit<
  SdkRuntimeDeps,
  'handlesProvider' | 'loadTurnContext' | 'executeKunTool' | 'decideToolApproval'
> {
  const { sessionIdsByTurn, sessionPreparationsByTurn, sessionGoalContextKeysByTurn, handoffBriefDigestsByTurn, observedModelWindows, rememberThreadCommands, skillTurnKey, nowIso, toolBridge, resolveImages } = context
  // Claude Code subagents are mirrored into hidden side threads (sdk-subagent-router).
  const subagents = maybeExternalSubagentRouting(deps)
  const applyParentItem = (threadId: string, item: TurnItem) => deps.turns.applyItem(threadId, item)
  const itemTimes = new DelegatedItemTimes()
  return {
    readiness: deps.readiness,
    ...(typeof deps.turns.openDelegatedSteering === 'function' ? {
      openDelegatedSteering: (threadId: string, turnId: string) => deps.turns.openDelegatedSteering(threadId, turnId),
      resolveSteeringImages: resolveImages
    } : {}),
    async recordEvent(draft): Promise<void> {
      if (draft.kind === 'context_snapshot' && !draft.child && draft.occupancySource === 'agent' && draft.contextWindowKnown && draft.contextWindowTokens > 0) {
        observedModelWindows.observe('claude-code', draft.model, draft.contextWindowTokens)
      } else if (draft.kind === 'harness_session_state' && draft.commands !== undefined) {
        rememberThreadCommands(draft.threadId, draft.commands)
      }
      if (subagents) await subagents.recordEvent(draft, async (parent) => { await deps.events.record(parent) })
      else await deps.events.record(draft)
    },

    async applyItem(threadId, item): Promise<void> {
      const stamped = itemTimes.stamp(item)
      if (subagents) await subagents.applyItem(threadId, stamped, applyParentItem)
      else await applyParentItem(threadId, stamped)
    },

    async applyAssistantDelta(threadId, item, deltaText, deltaOffset): Promise<void> {
      await deps.turns.applyAssistantDelta(threadId, itemTimes.stamp(item), deltaText, deltaOffset)
    },

    async finishTurn(threadId, turnId, status, error, code): Promise<TurnRunOutcome> {
      const key = skillTurnKey(threadId, turnId)
      try {
        await subagents?.settleTurn(threadId, turnId, applyParentItem)
        let outcome: TurnRunOutcome = status
        if (status === 'completed') {
          const graphCompletion = await parkDelegatedGraphTurnAfterRecovery(
            deps.turns,
            { threadId, turnId }
          )
          if (
            graphCompletion === 'suspended' ||
            graphCompletion === 'suspended_pending_supervision'
          ) {
            outcome = graphCompletion
          } else {
            await deps.turns.finishTurn({
              threadId,
              turnId,
              status,
              ...(error ? { error } : {}),
              ...(code ? { code } : {})
            })
          }
        } else {
          await deps.turns.finishTurn({
            threadId,
            turnId,
            status,
            ...(error ? { error } : {}),
            ...(code ? { code } : {})
          })
        }
        if (
          (
            outcome === 'completed' ||
            outcome === 'suspended' ||
            outcome === 'suspended_pending_supervision'
          ) &&
          deps.sessionCoordinator
        ) {
          const preparation = sessionPreparationsByTurn.get(key)
          if (preparation) {
            try {
              await deps.sessionCoordinator.commit({
                preparation,
                committedItems: filterGoalContextsForGoalKey(
                  await deps.sessionStore.loadItems(threadId),
                  sessionGoalContextKeysByTurn.get(key)
                ),
                lastCommittedTurnId: turnId,
                nativeSessionId: sessionIdsByTurn.get(key),
                ...(handoffBriefDigestsByTurn.has(key)
                  ? { handoffBriefDigest: handoffBriefDigestsByTurn.get(key) }
                  : {})
              })
            } catch {
              // Native continuation is an optimization. A failed checkpoint
              // commit must not turn a successfully persisted Kun turn into a
              // failed answer; the next history digest safely forces a rebase.
            }
          }
        }
        return outcome
      } finally {
        toolBridge.releaseTurn(threadId, turnId)
        sessionIdsByTurn.delete(key)
        sessionPreparationsByTurn.delete(key)
        sessionGoalContextKeysByTurn.delete(key)
        handoffBriefDigestsByTurn.delete(key)
        if (typeof deps.skillRuntime?.clearTurnActivation === 'function') {
          deps.skillRuntime.clearTurnActivation(threadId, turnId)
        }
      }
    },

    async checkGraphCompletion(threadId, turnId) {
      return delegatedGraphCompletionCheck(
        await deps.turns.suspendGraphLeadTurn({ threadId, turnId })
      )
    },

    async saveSessionId(threadId, turnId, sessionId): Promise<void> {
      sessionIdsByTurn.set(skillTurnKey(threadId, turnId), sessionId)
    },

    async rejectResume(threadId, turnId) {
      const key = skillTurnKey(threadId, turnId)
      const preparation = sessionPreparationsByTurn.get(key)
      if (!preparation) return undefined
      const rejected = await deps.sessionCoordinator!.rejectResume(preparation)
      sessionPreparationsByTurn.set(key, rejected)
      return rejected
    },

    loadSdk,
    // The embedded SDK launches a separate agent process. Give it the same
    // scrubbed execution environment plus explicitly inherited proxy settings;
    // buildScopedEnv adds only the selected SDK credential.
    baseEnv: (options) => ({ ...sdkProcessBaseEnv(), ...(options?.gateway ? {} :
      nativeAgentNetworkEnv(deps.harnessCatalog?.get('claude-code'))) }),
    kunSystemPrompt: () => deps.prefix.systemPrompt,
    nextId: (prefix) => deps.ids.next(prefix),
    getTurnLimits: () => deps.turnLimits,
    ...(deps.debugSink ? { debugSink: deps.debugSink } : {}),
    ...(deps.sdkStreamLimits
      ? { getSdkStreamLimits: () => deps.sdkStreamLimits }
      : {}),
    ...(deps.pathToClaudeCodeExecutable
      ? { pathToClaudeCodeExecutable: deps.pathToClaudeCodeExecutable }
      : {}),
    ...(deps.sessionCoordinator
      ? { runExclusive: (threadId, operation) =>
          deps.sessionCoordinator!.runExclusive(threadId, operation) }
      : {})
  }
}
