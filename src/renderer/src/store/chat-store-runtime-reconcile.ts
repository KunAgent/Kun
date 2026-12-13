import type { AgentProvider } from '../agent/provider-types'
import type { ChatState } from './chat-store-types'
import { reduceChatProjection } from './chat-projection-reducer'
import { hydrateBlockModelLabels } from './chat-store-helpers'
import { recordComposerPredictionTurn } from './composer-prediction-turns'
import { settlePendingRuntimeWorkAfterInterrupt, threadSnapshotLooksRunning } from './chat-store-runtime-helpers'
import {
  clearRuntimeStreamRecoveringError,
  isInterruptSettledError,
  runtimeErrorDetail
} from './chat-store-runtime-notifications'
import { describeRuntimeError, formatRuntimeError } from '../lib/format-runtime-error'
import {
  goalTimelineText,
  runtimeErrorPayloadToError,
  runtimeStatusText,
  upsertRuntimeErrorBlock
} from './chat-store-runtime-projection-support'

/**
 * Re-fetch the settled thread detail after a terminal stream event so the
 * projection matches the runtime's durable record (blocks, statuses, goal,
 * todos) even when SSE delivery of the tail was interrupted.
 */
export async function reconcileCompletedTurnFromThreadDetail(input: {
  threadId: string | null | undefined
  turnId: string | null | undefined
  userBlockId: string | null | undefined
  loadThreadDetail: AgentProvider['getThreadDetail']
  set: (partial: Partial<ChatState> | ((state: ChatState) => Partial<ChatState>)) => void
  get: () => ChatState
}): Promise<void> {
  const threadId = input.threadId?.trim()
  if (!threadId) return

  try {
    const {
      activeTurn,
      contextSnapshot,
      blocks: rawBlocks,
      latestSeq,
      liveProjection,
      threadStatus,
      latestTurnId,
      latestTurnStatus,
      latestTurnStartedAtMs,
      turnDurationByUserId,
      goal,
      todos,
      historyCursor,
      hasMoreHistory
    } = await input.loadThreadDetail(threadId)
    const loaded = hydrateBlockModelLabels(threadId, rawBlocks)
    const before = input.get()

    input.set((state) => reduceChatProjection(state, {
      type: 'thread_snapshot_reconciled',
      payload: {
        threadId,
        ...(activeTurn !== undefined ? { activeTurn } : {}),
        blocks: loaded,
        contextSnapshot,
        latestSeq,
        ...(liveProjection !== undefined ? { liveProjection } : {}),
        threadStatus,
        latestTurnId,
        latestTurnStatus,
        latestTurnStartedAtMs,
        turnDurationByUserId,
        goal,
        todos,
        ...(historyCursor !== undefined ? { historyCursor } : {}),
        ...(hasMoreHistory !== undefined ? { hasMoreHistory } : {}),
        turnId: input.turnId,
        userBlockId: input.userBlockId
      }
    }, {
      now: Date.now(),
      clearRecoveringError: clearRuntimeStreamRecoveringError,
      goalTimelineText,
      runtimeStatusText,
      runtimeErrorView: (event) => describeRuntimeError(runtimeErrorPayloadToError(event)),
      upsertRuntimeError: upsertRuntimeErrorBlock,
      formatRuntimeError,
      runtimeErrorDetail,
      isInterruptSettledError,
      settlePendingRuntimeWork: settlePendingRuntimeWorkAfterInterrupt,
      threadSnapshotLooksRunning
    }))
    const after = input.get()
    if (latestTurnStatus === 'completed' && latestTurnId &&
        before.activeThreadId === threadId && before.busy && before.currentTurnId === latestTurnId &&
        after.activeThreadId === threadId && !after.busy) {
      recordComposerPredictionTurn(threadId, latestTurnId)
    }
  } catch (error) {
    if (typeof window === 'undefined') return
    void window.kunGui?.logError?.('turn-completion-reconcile', 'Failed to reconcile completed turn', {
      message: error instanceof Error ? error.message : String(error),
      threadId
    }).catch(() => undefined)
  }
}
