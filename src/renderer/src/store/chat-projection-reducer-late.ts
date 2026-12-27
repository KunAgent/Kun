import { withoutAwaitingUserInput } from './awaiting-user-input-registry'
import { hasLivePendingUserInput } from './chat-store-runtime-helpers'
import { restoredThreadContextSnapshot } from './thread-context-snapshot'
import { restoredLiveProjection } from './chat-store-live-projection'
import {
  mergePaginatedHistoryBlocks,
  mergeReconciledTurnPage
} from './chat-projection-history-merge'
import { interruptedStreamPartialOutput } from '../agent/stream-interruption'
import type { ChatBlock } from '../agent/types'
import type { RuntimeProjectionAction } from '../agent/runtime-projection-actions'
import type { ChatState } from './chat-store-types'
import { threadTodosForProjection } from './thread-todo-projection'
import type { ChatProjectionReducerContext } from './chat-projection-reducer'
import {
  finalizeTurnTimingAt,
  flushLiveProjection,
  reconcileSnapshotBlocks,
  reconcileSnapshotTurn,
  settleProjectedThreadStatus,
  updateProjectedThreadStatus,
  upsertProjectedTimelineBlock
} from './chat-projection-reducer-support'

export function reduceLateChatProjection(
  state: ChatState,
  action: RuntimeProjectionAction,
  context: ChatProjectionReducerContext
): Partial<ChatState> | undefined {
  switch (action.type) {
    case 'runtime_status_received': {
      const event = action.payload
      // Status notices can be replayed after settlement; only a notice for
      // the still-current turn may restore busy, never historical activity.
      const base: Partial<ChatState> = !state.busy && state.currentTurnId && event.turnId === state.currentTurnId
        ? { busy: true, busyUnconfirmed: false }
        : {}
      const block: ChatBlock = {
        kind: 'system',
        id: event.itemId,
        turnId: event.turnId,
        createdAt: event.createdAt ?? new Date(context.now).toISOString(),
        text: context.runtimeStatusText(event),
        ...(event.failureSummary ? { detail: event.failureSummary } : {}),
        ...(event.code ? { code: event.code } : {}),
        ...(event.kind === 'required_tool_gate' && event.phase === 'failed'
          ? { severity: 'error' as const }
          : {})
      }
      const index = state.blocks.findIndex(
        (candidate) => candidate.kind === 'system' && candidate.id === event.itemId
      )
      const blocks = index >= 0
        ? state.blocks.map((candidate, blockIndex) => blockIndex === index ? block : candidate)
        : upsertProjectedTimelineBlock(state, block)
      return {
        ...base,
        blocks,
        error: context.clearRecoveringError(state.error)
      }
    }
    case 'runtime_error_received': {
      const event = action.payload
      const view = context.runtimeErrorView(event)
      const streamPartialOutput = interruptedStreamPartialOutput(event.details)
      const block: Extract<ChatBlock, { kind: 'system' }> = {
        kind: 'system',
        id: event.itemId,
        ...(event.turnId ? { turnId: event.turnId } : {}),
        createdAt: event.createdAt ?? new Date(context.now).toISOString(),
        text: event.modelRequestFailure ? event.message : view.message,
        ...(view.code ? { code: view.code } : {}),
        ...(view.detail ? { detail: view.detail } : {}),
        ...(streamPartialOutput !== undefined ? { streamPartialOutput } : {}),
        ...(event.modelRequestFailure ? { modelRequestFailure: event.modelRequestFailure } : {}),
        severity: event.severity ?? 'error',
        runtimeError: true
      }
      return {
        blocks: context.upsertRuntimeError(state.blocks, block),
        error: context.clearRecoveringError(state.error)
      }
    }
    case 'compaction_updated': {
      const event = action.payload
      const base: Partial<ChatState> = {}
      if (!state.busy && event.status === 'running') base.busy = true
      if (state.busy && event.status !== 'running' && !state.currentTurnId) base.busy = false
      const index = state.blocks.findIndex(
        (block) => block.kind === 'compaction' && block.id === event.itemId
      )
      if (index >= 0) {
        const current = state.blocks[index]
        if (current.kind !== 'compaction') return base
        const blocks = [...state.blocks]
        blocks[index] = {
          ...current,
          turnId: event.turnId ?? current.turnId,
          summary: event.summary || current.summary,
          status: event.status,
          detail: event.detail ?? current.detail,
          auto: event.auto ?? current.auto,
          messagesBefore: event.messagesBefore ?? current.messagesBefore,
          messagesAfter: event.messagesAfter ?? current.messagesAfter,
          variant: event.variant ?? current.variant,
          createdAt: current.createdAt ?? event.createdAt
        }
        return { ...base, blocks, error: context.clearRecoveringError(state.error) }
      }
      const block: Extract<ChatBlock, { kind: 'compaction' }> = {
        kind: 'compaction',
        id: event.itemId,
        turnId: event.turnId,
        createdAt: event.createdAt ?? new Date(context.now).toISOString(),
        summary: event.summary,
        status: event.status,
        detail: event.detail,
        auto: event.auto,
        messagesBefore: event.messagesBefore,
        messagesAfter: event.messagesAfter,
        variant: event.variant
      }
      const blocks = upsertProjectedTimelineBlock(state, block)
      if (blocks === state.blocks) return base
      return {
        ...base,
        blocks,
        error: context.clearRecoveringError(state.error)
      }
    }
    case 'review_updated': {
      const event = action.payload
      const base: Partial<ChatState> = !state.busy && event.status === 'running' ? { busy: true, busyUnconfirmed: false } : {}
      const index = state.blocks.findIndex(
        (block) => block.kind === 'review' && block.id === event.itemId
      )
      if (index >= 0) {
        const current = state.blocks[index]
        if (current.kind !== 'review') return base
        const blocks = [...state.blocks]
        blocks[index] = {
          ...current,
          turnId: event.turnId ?? current.turnId,
          title: event.title || current.title,
          status: event.status,
          target: event.target ?? current.target,
          reviewText: event.reviewText ?? current.reviewText,
          output: event.output ?? current.output,
          createdAt: current.createdAt ?? event.createdAt
        }
        return { ...base, blocks, error: context.clearRecoveringError(state.error) }
      }
      const block: Extract<ChatBlock, { kind: 'review' }> = {
        kind: 'review',
        id: event.itemId,
        turnId: event.turnId,
        createdAt: event.createdAt ?? new Date(context.now).toISOString(),
        title: event.title,
        status: event.status,
        target: event.target,
        reviewText: event.reviewText,
        output: event.output
      }
      const blocks = upsertProjectedTimelineBlock(state, block)
      if (blocks === state.blocks) return base
      return {
        ...base,
        blocks,
        error: context.clearRecoveringError(state.error)
      }
    }
    case 'goal_changed': {
      const event = action.payload
      if (!event.threadId) return {}
      const currentThread = state.activeThreadId === event.threadId
      const updatedAt = event.goal?.updatedAt ?? event.createdAt ?? new Date(context.now).toISOString()
      const threads = state.threads.map((thread) =>
        thread.id === event.threadId ? { ...thread, goal: event.goal, updatedAt } : thread
      )
      if (!currentThread) return { threads }
      const block: ChatBlock = {
        kind: 'system',
        id: `goal-${event.threadId}-${updatedAt}-${event.goal?.status ?? 'cleared'}`,
        createdAt: updatedAt,
        text: context.goalTimelineText(event.goal, event.cleared)
      }
      return {
        activeThreadGoal: event.goal,
        threads,
        blocks: [...state.blocks, block],
        error: context.clearRecoveringError(state.error)
      }
    }
    case 'todos_changed': {
      const event = action.payload
      if (!event.threadId) return {}
      const previous = threadTodosForProjection(state, event.threadId)
      const todos = threadTodosForProjection(state, event.threadId, event.cleared ? null : event.todos)
      if (todos === previous) return {}
      const updatedAt = todos?.updatedAt ?? event.createdAt ?? new Date(context.now).toISOString()
      const threads = state.threads.map((thread) =>
        thread.id === event.threadId ? { ...thread, todos, updatedAt } : thread
      )
      return state.activeThreadId === event.threadId
        ? { activeThreadTodos: todos, threads, error: context.clearRecoveringError(state.error) }
        : { threads }
    }
    case 'thread_metadata_changed': {
      const event = action.payload
      const title = event.title?.trim()
      const status = event.status?.trim()
      if (
        !event.threadId ||
        (!title && !status && event.titleAuto === undefined && !event.agentSurface && !event.designProfile)
      ) return {}
      const applyMetadata = (thread: typeof state.threads[number]): typeof thread =>
        thread.id === event.threadId
          ? {
              ...thread,
              ...(title ? { title } : {}),
              ...(status ? { status } : {}),
              ...(event.titleAuto !== undefined ? { titleAuto: event.titleAuto } : {}),
              ...(event.agentSurface ? { agentSurface: event.agentSurface } : {}),
              ...(event.designProfile ? { designProfile: event.designProfile } : {})
            }
          : thread
      return {
        threads: state.threads.map(applyMetadata),
        adeThreads: (state.adeThreads ?? []).map(applyMetadata)
      }
    }
    case 'context_snapshot_received':
      return state.activeThreadId === action.payload.threadId
        ? { lastContextSnapshot: action.payload }
        : {}
    case 'handoff_received': {
      const event = action.payload
      const id = `handoff-${event.turnId ?? 'turn'}-${event.briefDigest || 'brief'}`
      const index = state.blocks.findIndex(
        (block) => block.kind === 'handoff' && block.id === id
      )
      if (index >= 0) {
        const current = state.blocks[index]
        if (current.kind !== 'handoff') return {}
        const blocks = [...state.blocks]
        blocks[index] = {
          ...current,
          turnId: event.turnId ?? current.turnId,
          reason: event.reason,
          handoffMode: event.mode,
          toHarnessName: event.toHarnessName,
          toModel: event.toModel,
          recentTurns: event.recentTurns,
          files: event.files,
          briefDigest: event.briefDigest,
          continuationFailure: event.continuationFailure
        }
        return { blocks }
      }
      const block: Extract<ChatBlock, { kind: 'handoff' }> = {
        kind: 'handoff',
        id,
        turnId: event.turnId,
        createdAt: event.createdAt ?? new Date(context.now).toISOString(),
        reason: event.reason,
        handoffMode: event.mode,
        toHarnessName: event.toHarnessName,
        toModel: event.toModel,
        recentTurns: event.recentTurns,
        files: event.files,
        briefDigest: event.briefDigest,
        continuationFailure: event.continuationFailure
      }
      const blocks = upsertProjectedTimelineBlock(state, block)
      return blocks === state.blocks ? {} : { blocks }
    }
    case 'delegated_runtime_received':
      return state.activeThreadId === action.payload.threadId
        ? { lastDelegatedRuntimeState: action.payload }
        : {}
    case 'harness_runtime_received':
      return state.activeThreadId === action.payload.threadId
        ? { lastHarnessRuntimeState: action.payload }
        : {}
    case 'usage_received': {
      const threadId = state.activeThreadId ?? ''
      const turnId = action.payload.turnId
      const turnTimingMetrics = new Map(state.turnTimingMetrics)
      if (threadId !== (state.lastTurnUsage?.threadId ?? '')) turnTimingMetrics.clear()
      if (turnId) {
        const avgTtftMs = action.payload.turnAvgTtftMs
        const avgTokensPerSecond = action.payload.turnAvgTokensPerSecond
        if (avgTtftMs != null || avgTokensPerSecond != null) {
          turnTimingMetrics.set(turnId, { avgTtftMs, avgTokensPerSecond })
        } else {
          turnTimingMetrics.delete(turnId)
        }
      }
      return {
        lastTurnUsage: { threadId, snapshot: action.payload },
        turnTimingMetrics
      }
    }
    case 'thread_snapshot_reconciled': {
      const snapshot = action.payload
      if (state.activeThreadId !== snapshot.threadId) return {}
      const busy = snapshot.activeTurn !== undefined
        ? Boolean(snapshot.activeTurn)
        : context.threadSnapshotLooksRunning(
            snapshot.blocks,
            snapshot.threadStatus,
            snapshot.latestTurnStatus
          )
      const latestTurnIsOnlyQueued =
        snapshot.activeTurn === null &&
        snapshot.latestTurnStatus?.trim().toLowerCase() === 'queued'
      // The snapshot is authoritative for the turn it describes. A terminal
      // snapshot for an older turn must never settle the sidebar projection,
      // clear live text, or settle blocks of a newer turn that is still
      // running locally.
      const projectedThread = state.threads.find(
        (thread) => thread.id === snapshot.threadId
      )
      const projectedLatestTurnId = projectedThread?.latestTurnId
      const projectedLastSeq = Number.isFinite(state.lastSeq) ? state.lastSeq : 0
      const snapshotProvesNewerThanProjection = Boolean(
        snapshot.turnId &&
        snapshot.latestTurnId === snapshot.turnId &&
        projectedThread?.status?.trim().toLowerCase() !== 'running' &&
        typeof projectedThread?.latestSeq === 'number' &&
        snapshot.latestSeq > projectedThread.latestSeq
      )
      const snapshotTurnIsCurrent = (
        (snapshot.latestSeq >= projectedLastSeq || snapshot.activeTurn === null) &&
        (
          !snapshot.turnId ||
          !snapshot.latestTurnId ||
          snapshot.turnId === snapshot.latestTurnId ||
          latestTurnIsOnlyQueued
        ) &&
        (
          !snapshot.turnId ||
          !projectedLatestTurnId ||
          snapshot.turnId === projectedLatestTurnId ||
          snapshotProvesNewerThanProjection ||
          latestTurnIsOnlyQueued
        ) &&
        (!snapshot.turnId || !state.currentTurnId || state.currentTurnId === snapshot.turnId)
      )
      const terminalIdle = !busy && snapshotTurnIsCurrent
      const reconciledStatus = snapshot.threadStatus
        ? (
            terminalIdle && snapshot.threadStatus.trim().toLowerCase() === 'running'
              ? 'idle'
              : snapshot.threadStatus
          )
        : undefined
      const reconciledLatestTurnStatus = latestTurnIsOnlyQueued
        ? null
        : snapshot.latestTurnStatus
      const canonicalTodos = threadTodosForProjection(state, snapshot.threadId, snapshot.todos)
      const statusUpdate = (
        list: ChatState['threads'],
        hasUpdate: boolean
      ): ChatState['threads'] => {
        if (!hasUpdate) return list
        const next = updateProjectedThreadStatus(
          list,
          snapshot.threadId,
          reconciledStatus ?? (busy ? 'running' : 'idle'),
          reconciledLatestTurnStatus,
          snapshot.latestTurnId
        )
        if (
          snapshot.goal === undefined && snapshot.todos === undefined
        ) return next
        let changed = false
        const canonical = next.map((thread) => {
          if (thread.id !== snapshot.threadId) return thread
          const goalMatches = snapshot.goal === undefined || thread.goal === snapshot.goal
          const todosMatch = snapshot.todos === undefined || thread.todos === canonicalTodos
          if (goalMatches && todosMatch) return thread
          changed = true
          return {
            ...thread,
            ...(snapshot.goal !== undefined ? { goal: snapshot.goal } : {}),
            ...(snapshot.todos !== undefined ? { todos: canonicalTodos } : {})
          }
        })
        return changed ? canonical : next
      }
      const hasStatusUpdate = snapshotTurnIsCurrent && Boolean(
        reconciledStatus || snapshot.latestTurnId || snapshot.latestTurnStatus
      )
      const hasCanonicalUpdate = snapshotTurnIsCurrent && (
        snapshot.goal !== undefined || snapshot.todos !== undefined
      )
      const threads = statusUpdate(state.threads, hasStatusUpdate || hasCanonicalUpdate)
      const adeThreads = statusUpdate(
        state.adeThreads ?? [],
        (hasStatusUpdate || hasCanonicalUpdate) && (state.adeThreads?.length ?? 0) > 0
      )
      const canonicalBlocks = busy || !snapshotTurnIsCurrent
        ? snapshot.blocks
        : context.settlePendingRuntimeWork(snapshot.blocks)
      const nextLiveSeqFloor = Math.max(state.liveDeltaSeqFloor ?? 0, snapshot.latestSeq)
      const reconciledLivePatch = !snapshotTurnIsCurrent
        ? {}
        : !busy
          ? {
              liveReasoning: '',
              liveAssistant: '',
              liveReasoningItemId: undefined,
              liveReasoningTurnId: undefined,
              liveReasoningCreatedAt: undefined,
              liveAssistantItemId: undefined,
              liveAssistantTurnId: undefined,
              liveAssistantCreatedAt: undefined
            }
          : snapshot.liveProjection !== undefined
            ? restoredLiveProjection(nextLiveSeqFloor, snapshot.liveProjection)
            : {
                ...(state.liveReasoningItemId && canonicalBlocks.some((block) =>
                  block.kind === 'reasoning' && block.id === state.liveReasoningItemId)
                  ? {
                      liveReasoning: '',
                      liveReasoningItemId: undefined,
                      liveReasoningTurnId: undefined,
                      liveReasoningCreatedAt: undefined
                    }
                  : {}),
                ...(state.liveAssistantItemId && canonicalBlocks.some((block) =>
                  block.kind === 'assistant' && block.id === state.liveAssistantItemId)
                  ? {
                      liveAssistant: '',
                      liveAssistantItemId: undefined,
                      liveAssistantTurnId: undefined,
                      liveAssistantCreatedAt: undefined
                    }
                  : {})
              }
      const timingUserId = snapshot.userBlockId ?? state.currentTurnUserId
      const reconciledBlocksResult = snapshot.turnId
        ? mergeReconciledTurnPage({
            current: state.blocks,
            persisted: canonicalBlocks,
            turnId: snapshot.turnId,
            userBlockId: snapshot.userBlockId,
            hasMoreHistory: snapshot.hasMoreHistory,
            historyCursor: snapshot.historyCursor,
            reconcileTurn: reconcileSnapshotTurn
          })
        : (() => {
            const stablePersisted = reconcileSnapshotBlocks(state.blocks, canonicalBlocks)
            if (snapshot.hasMoreHistory === true) {
              const merged = mergePaginatedHistoryBlocks({
                current: state.blocks,
                currentHasMore: state.threadHasMoreHistory,
                currentCursor: state.threadHistoryCursor,
                incoming: stablePersisted,
                incomingHasMore: true,
                incomingCursor: snapshot.historyCursor
              })
              return {
                blocks: merged.blocks,
                historyPatch: {
                  threadHasMoreHistory: merged.threadHasMoreHistory,
                  threadHistoryCursor: merged.threadHistoryCursor
                }
              }
            }
            return { blocks: stablePersisted, historyPatch: {} }
          })()
      return {
        ...(snapshotTurnIsCurrent ? { lastContextSnapshot: restoredThreadContextSnapshot(snapshot.threadId, snapshot.contextSnapshot, state.lastContextSnapshot) } : {}),
        blocks: reconciledBlocksResult.blocks,
        ...(snapshotTurnIsCurrent && state.awaitingUserInputThreadIds?.[snapshot.threadId] &&
          !hasLivePendingUserInput(reconciledBlocksResult.blocks)
          ? { awaitingUserInputThreadIds: withoutAwaitingUserInput(state.awaitingUserInputThreadIds, snapshot.threadId) }
          : {}),
        ...reconciledBlocksResult.historyPatch,
        // A tagged detail fetch can observe a newer stream high-water while
        // still being merged only into its older turn. Advancing the cursor in
        // that case would skip the newer turn's events on reconnect.
        lastSeq: snapshotTurnIsCurrent
          ? Math.max(projectedLastSeq, snapshot.latestSeq)
          : state.lastSeq,
        ...reconciledLivePatch,
        ...(terminalIdle && (state.busy || state.currentTurnId || state.busyUnconfirmed)
          ? {
              busy: false,
              busyUnconfirmed: false,
              turnStop: null,
              currentTurnId: null,
              currentTurnOrchestration: null,
              currentTurnUserId: null
            }
          : {}),
        currentTurnStartedAtMs: snapshotTurnIsCurrent
          ? busy
            ? snapshot.latestTurnStartedAtMs ?? state.currentTurnStartedAtMs
            : null
          : state.currentTurnStartedAtMs,
        ...(snapshotTurnIsCurrent && busy && timingUserId &&
          typeof snapshot.latestTurnStartedAtMs === 'number'
          ? {
              turnStartedAtByUserId: {
                ...state.turnStartedAtByUserId,
                [timingUserId]: snapshot.latestTurnStartedAtMs
              }
            }
          : {}),
        // Merge server-derived durations from the reconciled turn records; the
        // durable record is authoritative, but keep locally recorded durations
        // for turns the snapshot page does not cover.
        ...(snapshot.turnDurationByUserId
          ? {
              turnDurationByUserId: {
                ...state.turnDurationByUserId,
                ...snapshot.turnDurationByUserId
              }
            }
          : {}),
        ...(state.lastTurnUsage && state.lastTurnUsage.threadId !== snapshot.threadId
          ? { turnTimingMetrics: new Map() }
          : {}),
        activeThreadGoal:
          !snapshotTurnIsCurrent || snapshot.goal === undefined
            ? state.activeThreadGoal
            : snapshot.goal,
        activeThreadTodos:
          !snapshotTurnIsCurrent || snapshot.todos === undefined
            ? state.activeThreadTodos
            : canonicalTodos,
        ...(threads !== state.threads ? { threads } : {}),
        ...(adeThreads !== state.adeThreads ? { adeThreads } : {}),
        error: context.clearRecoveringError(state.error)
      }
    }
    case 'turn_completed':
    case 'turn_aborted': {
      const aborted = action.type === 'turn_aborted'
      const settledCurrentTurn = state.busy || state.currentTurnId === action.payload.turnId
      const threadId = state.activeThreadId
      const threads = threadId
        ? settleProjectedThreadStatus(
            state.threads,
            threadId,
            aborted ? 'aborted' : 'completed',
            action.payload.turnId
          )
        : state.threads
      const adeThreads = threadId
        ? settleProjectedThreadStatus(
            state.adeThreads ?? [],
            threadId,
            aborted ? 'aborted' : 'completed',
            action.payload.turnId
          )
        : state.adeThreads
      const settledId = action.payload.turnId ?? state.currentTurnId
      const patch = flushLiveProjection(state, context.now, {
        ...finalizeTurnTimingAt(state, context.now),
        error: null,
        currentTurnId: null,
        turnStop: null,
        lastSettledTurnId: settledId ? `${threadId ?? ''}:${settledId}` : state.lastSettledTurnId ?? null,
        currentTurnStartedAtMs: null,
        currentTurnOrchestration: null,
        ...(aborted ? {
          currentTurnUserId: null,
          blocks: context.settlePendingRuntimeWork(state.blocks)
        } : {}),
        ...(state.busy ? { busy: false, busyUnconfirmed: false } : {}),
        ...(settledCurrentTurn ? { usageRefreshKey: state.usageRefreshKey + 1 } : {}),
        ...(threads !== state.threads ? { threads } : {}),
        ...(adeThreads !== state.adeThreads ? { adeThreads } : {})
      })
      if (!threadId) return patch
      const watchTurnCompletion = { ...state.watchTurnCompletion }
      const unreadThreadIds = { ...state.unreadThreadIds }
      delete watchTurnCompletion[threadId]
      delete unreadThreadIds[threadId]
      return { ...patch, watchTurnCompletion, unreadThreadIds }
    }
    case 'turn_failed': {
      const { error, options, threadId, turnId } = action.payload
      // Replay paths can feed the reducer directly without the store's sink
      // guard. A failure carrying another turn's identity must never settle
      // the currently active turn.
      if (turnId && state.currentTurnId && turnId !== state.currentTurnId) return undefined
      const message = context.formatRuntimeError(error)
      const detail = context.runtimeErrorDetail(error)
      const terminal = options?.terminal === true
      const conversationScoped = options?.scope === 'conversation'
      // Transport cancellation (e.g. "request aborted") is not a turn terminal.
      // Retain the legacy explicit turn-abort signal outside a pending stop.
      const interrupted = context.isInterruptSettledError(error, message)
      const legacyAbort = !state.turnStop && /^turn (aborted|cancelled|canceled|interrupted)$/i.test(message)
      if (state.busy && !terminal && !legacyAbort) {
        return {
          busyUnconfirmed: true,
          error: conversationScoped ? null : message,
          runtimeErrorDetail: conversationScoped ? null : detail || null
        }
      }
      const settledCurrentTurn = state.busy || Boolean(state.currentTurnId)
      const patch = flushLiveProjection(state, context.now, {
        ...finalizeTurnTimingAt(state, context.now),
        error: interrupted || conversationScoped ? null : message,
        runtimeErrorDetail: interrupted || conversationScoped ? null : detail || null
      })
      patch.turnStop = null
      if (settledCurrentTurn) patch.usageRefreshKey = state.usageRefreshKey + 1
      const failedSettledId = turnId ?? state.currentTurnId
      patch.busy = false
      patch.busyUnconfirmed = false
      patch.lastSettledTurnId = failedSettledId ? `${threadId ?? state.activeThreadId ?? ''}:${failedSettledId}` : state.lastSettledTurnId ?? null
      patch.currentTurnId = null
      patch.currentTurnStartedAtMs = null
      patch.currentTurnOrchestration = null
      patch.currentTurnUserId = null
      patch.blocks = context.settlePendingRuntimeWork(patch.blocks ?? state.blocks)
      const settleThreadId = threadId ?? state.activeThreadId
      if (settleThreadId) {
        const threads = settleProjectedThreadStatus(
          state.threads,
          settleThreadId,
          interrupted ? 'aborted' : 'failed',
          turnId
        )
        if (threads !== state.threads) patch.threads = threads
        const adeThreads = settleProjectedThreadStatus(
          state.adeThreads ?? [],
          settleThreadId,
          interrupted ? 'aborted' : 'failed',
          turnId
        )
        if (adeThreads !== state.adeThreads) patch.adeThreads = adeThreads
      }
      if (terminal && settleThreadId) {
        const watchTurnCompletion = { ...state.watchTurnCompletion }
        const unreadThreadIds = { ...state.unreadThreadIds }
        delete watchTurnCompletion[settleThreadId]
        delete unreadThreadIds[settleThreadId]
        patch.watchTurnCompletion = watchTurnCompletion
        patch.unreadThreadIds = unreadThreadIds
      }
      return patch
    }
    default:
      return undefined
  }
}
