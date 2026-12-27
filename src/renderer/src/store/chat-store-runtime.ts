import type {
  ReviewEventPayload,
  ThreadEventSink,
  ToolEventPayload,
  TurnTerminalEvent
} from '../agent/types'
import { getProvider } from '../agent/registry'
import { createTurnRoseObserver } from './turn-rose-signal'
import i18n from '../i18n'
import { describeRuntimeError, formatRuntimeError, getRuntimeErrorCode } from '../lib/format-runtime-error'
import type { ChatState } from './chat-store-types'
import { drainBackgroundQueuedMessage } from './chat-store-background-queue'
import { publishQuotaFailure, quotaExhausted } from './quota-handoff-events'
import { currentStop, mainRun } from './turn-stop'
import { isPendingQueuedMessage, pauseQueuedMessagesForInterrupt, saveQueuedMessagesForThread } from './queued-message-persistence'
import { armBusyWatchdog, createHeartbeatStaleBusyProbe, isQueueBlockingRuntimeErrorCode } from './chat-store-heartbeat-watchdog'
import {
  clearThreadAwaitingUserInput,
  markThreadAwaitingUserInput,
  withoutAwaitingUserInput
} from './awaiting-user-input-registry'
import { reconcileCompletedTurnFromThreadDetail } from './chat-store-runtime-reconcile'
import { applyThreadRuntimeState, runtimeStateMatchesThread } from './chat-store-thread-activity-reconcile'
import { createBatchedStoreAccess } from './chat-store-batch'
import {
  bindReadyTaskWorkspace,
  collectAssistantTextForTurn,
  hasLivePendingUserInput,
  isTurnMetadataUpdate,
  settlePendingRuntimeWorkAfterInterrupt,
  threadLooksRunning,
  threadSnapshotLooksRunning
} from './chat-store-runtime-helpers'
import {
  clearUnreadCompletion,
  completionOutcomeForTurnStatus,
  completionIsCurrentlyVisible,
  markUnreadCompletion,
  resolveUnreadCompletionForTurn
} from './unread-completions'
import { invalidateThreadSnapshot } from './thread-snapshot-cache'
import { receiveHarnessSessionState } from './harness-store'
import { receiveTaskWorkspaceThreadEvent } from './task-workspace-store'
import { recordCanvasTurnTerminal } from '../design/canvas/canvas-turn-terminal-registry'
import { recordComposerPredictionTurn } from './composer-prediction-turns'
import {
  findMatchingToolBlockIndex,
  mergeToolProjectionEvents,
  reduceChatProjection,
  toolEventChildProjectionKey
} from './chat-projection-reducer'
import {
  completionProjectionEffects,
  terminalFailureProjectionEffects
} from './chat-projection-effects'
import { createChatRuntimeEffectRunner } from './chat-store-runtime-effects'
import {
  receiveGraphChildRuntimeEvent,
  receiveGraphPlanningRuntimeEvent,
  receiveGraphRuntimeEvent
} from '../graph/graph-store'
import {
  clearBusyWatchdog,
  resetBusyRecoveryAttempts,
  syncTurnCompletionPoll as syncTurnCompletionPollImpl
} from './chat-store-schedulers'

import {
  BUSY_WATCHDOG_MS,
  MAX_PENDING_CHILD_TOOL_UPDATES,
  clearRuntimeStreamRecoveringError,
  clearWatchedCompletionNotification,
  completionNotificationDedupeKeyForWatchedThread,
  isInterruptSettledError,
  notifyTurnComplete,
  notifyUserInputAwaiting,
  runtimeErrorDetail,
  takePendingClawFeishuMirror,
  watchTurnCompletionNotification,
  watchCompletionNotificationKeys,
  watchCompletionNotificationSources
} from './chat-store-runtime-notifications'
import {
  goalTimelineText,
  isDetachedSubagentToolEvent,
  publishLiveOfficePreviewForToolEvent,
  runtimeErrorPayloadToError,
  runtimeStatusText,
  upsertRuntimeErrorBlock
} from './chat-store-runtime-projection-support'
import { loadThreadStates as loadProviderThreadStates } from '../agent/thread-state-loader'
import {
  replayCursorPatch,
  replayLoadingIsPending,
  replaySynchronizedPatch,
  type ThreadEventSinkBinding
} from './thread-presentation-readiness'

export * from './chat-store-runtime-reexports'
export { armBusyWatchdog } from './chat-store-heartbeat-watchdog'
export type { ThreadEventSinkBinding } from './thread-presentation-readiness'

export function syncTurnCompletionPoll(
  set: (partial: Partial<ChatState> | ((state: ChatState) => Partial<ChatState>)) => void,
  get: () => ChatState
): void {
  syncTurnCompletionPollImpl(set, get, {
    loadThreadState: async (state, threadId) => {
      const provider = getProvider()
      const completionWatchKey = watchCompletionNotificationKeys.get(threadId)
      return {
        ...(await provider.getThreadState(threadId)),
        ...(completionWatchKey ? { completionWatchKey } : {})
      }
    },
    loadThreadStates: async (_state, threadIds) => {
      const provider = getProvider()
      const watchKeys = new Map(threadIds.map((id) => [id, watchCompletionNotificationKeys.get(id)]))
      const results = await loadProviderThreadStates(provider, threadIds)
      return results.map((result) => result.ok
        ? {
            id: result.id,
            ok: true as const,
            state: {
              ...result.state,
              completionWatchKey: watchKeys.get(result.id)
            }
          }
        : {
            id: result.id,
            ok: false as const,
            missing: result.error.code === 'not_found'
          })
    },
    threadLooksRunning,
    onCompletedThreads: async (done, _state, setState, getState) => {
      // Claim watches atomically inside the functional update. Between the
      // poll response and this commit the user may have switched away and
      // re-created a watch for a newer turn on the same thread; only the watch
      // token captured at request start may be cleared, and only when it is
      // still the current one. Notifications/cache invalidation run after the
      // claim so they never fire for a watch that was not actually removed.
      let claimed: typeof done = []
      setState((snapshot) => {
        const currentById = new Map(snapshot.threads.map((thread) => [thread.id, thread]))
        const accepted = done.filter((completion) => {
          const { id, completionWatchKey, latestTurnId } = completion
          if (!snapshot.watchTurnCompletion[id] || watchCompletionNotificationKeys.get(id) !== completionWatchKey) return false
          const current = currentById.get(id)
          if (current && !runtimeStateMatchesThread(completion, current)) return false
          // A slow poll can answer for an already-replaced turn. Never claim
          // the newer watch with terminal evidence whose turn identity no
          // longer matches the thread's current turn.
          if (
            latestTurnId &&
            snapshot.activeThreadId === id &&
            snapshot.currentTurnId &&
            latestTurnId !== snapshot.currentTurnId
          ) return false
          return true
        })
        if (accepted.length === 0) return snapshot
        claimed = accepted
        const watchTurnCompletion = { ...snapshot.watchTurnCompletion }
        let unreadThreadIds = snapshot.unreadThreadIds
        const completedById = new Map(accepted.map((item) => [item.id, item]))
        for (const { id } of accepted) {
          delete watchTurnCompletion[id]
          const outcome = completionOutcomeForTurnStatus(completedById.get(id)?.latestTurnStatus)
          unreadThreadIds = resolveUnreadCompletionForTurn(unreadThreadIds, snapshot, id, completedById.get(id)?.latestTurnId, outcome)
        }
        return {
          watchTurnCompletion,
          unreadThreadIds,
          threads: snapshot.threads.map((thread) => {
            const completion = completedById.get(thread.id)
            return completion ? applyThreadRuntimeState(thread, completion) : thread
          }),
          adeThreads: (snapshot.adeThreads ?? []).map((thread) => {
            const completion = completedById.get(thread.id)
            return completion ? applyThreadRuntimeState(thread, completion) : thread
          })
        }
      })
      if (claimed.length === 0) return
      const notificationState = getState()
      for (const { id, completionWatchKey, latestTurnId, latestTurnStatus } of claimed) {
        const notificationSource = watchCompletionNotificationSources.get(id)
        notifyTurnComplete(
          id,
          notificationState,
          completionWatchKey ?? completionNotificationDedupeKeyForWatchedThread(id),
          notificationSource,
          latestTurnId
        )
        clearWatchedCompletionNotification(id)
        invalidateThreadSnapshot(id)
        if (latestTurnStatus !== 'failed' && latestTurnStatus !== 'aborted') {
          await drainBackgroundQueuedMessage({
          threadId: id,
          completedTurnId: latestTurnId,
          provider: getProvider(),
          set: setState,
          get: getState,
          onTurnStarted: () => {
            setState((snapshot) => ({
              watchTurnCompletion: { ...snapshot.watchTurnCompletion, [id]: true }
            }))
            watchTurnCompletionNotification(id, Date.now(), notificationSource)
            syncTurnCompletionPoll(setState, getState)
            if (getState().activeThreadId === id) {
              void getState().recoverActiveTurn()
            }
          }
          })
        }
      }
      void getState().refreshThreads()
    },
    isMissingThreadError: (error) => getRuntimeErrorCode(error) === 'not_found',
    onMissingThreads: async (ids, _state, setState) => {
      let cleared: string[] = []
      setState((snapshot) => {
        const removed = ids.filter((id) => snapshot.watchTurnCompletion[id])
        if (removed.length === 0) return snapshot
        cleared = removed
        const watchTurnCompletion = { ...snapshot.watchTurnCompletion }
        const unreadThreadIds = { ...snapshot.unreadThreadIds }
        for (const id of removed) {
          delete watchTurnCompletion[id]
          delete unreadThreadIds[id]
        }
        return { watchTurnCompletion, unreadThreadIds }
      })
      for (const id of cleared) {
        clearWatchedCompletionNotification(id)
        invalidateThreadSnapshot(id)
      }
    }
  })
}

export function buildThreadEventSink(
  set: (partial: Partial<ChatState> | ((state: ChatState) => Partial<ChatState>)) => void,
  get: () => ChatState,
  binding: ThreadEventSinkBinding = {}
): ThreadEventSink {
  const rawSet = set
  const rawGet = get
  const boundThreadId = binding.threadId?.trim() ?? ''
  const isCurrentStream = (): boolean => {
    if (binding.signal?.aborted) return false
    return !boundThreadId || rawGet().activeThreadId === boundThreadId
  }
  const batch = createBatchedStoreAccess<ChatState>(rawSet, rawGet, isCurrentStream)
  set = batch.set
  get = batch.get
  const rose = createTurnRoseObserver(binding, get, batch.afterCommit)
  let appliedDeltaSeqFloor = binding.sinceSeq ?? 0
  // Hydrated threads subscribe exactly at their snapshot's high-water mark, so
  // the first accepted event on a stream is live runtime evidence: any pending
  // unconfirmed busy flag from snapshot hydration is resolved as soon as one
  // arrives. Heartbeats alone do not confirm a running turn.
  const confirmBusyOnce = (): void => {
    if (get().busyUnconfirmed) set({ busyUnconfirmed: false })
  }
  // Update-only child lifecycle events can race their parent tool card. Keep
  // that short-lived repair state inside this one stream so reconnects and
  // other threads cannot consume each other's child ids.
  const pendingChildToolUpdates = new Map<string, ToolEventPayload>()
  const loadThreadDetail = binding.getThreadDetail ?? ((threadId: string) => getProvider().getThreadDetail(threadId))
  const reduce = (state: ChatState, action: Parameters<typeof reduceChatProjection>[1]): Partial<ChatState> =>
    reduceChatProjection(state, action, {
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
    })
  const runEffects = createChatRuntimeEffectRunner({
    set,
    get,
    afterCommit: batch.afterCommit,
    armBusyWatchdog,
    syncTurnCompletionPoll,
    loadThreadDetail
  })
  const heartbeatProbe = createHeartbeatStaleBusyProbe({
    threadId: boundThreadId,
    timeoutMs: BUSY_WATCHDOG_MS,
    get,
    isCurrentStream,
    reconcileIdle: () => {
      const s = get()
      void reconcileCompletedTurnFromThreadDetail({
        threadId: boundThreadId || s.activeThreadId, turnId: s.currentTurnId,
        userBlockId: s.currentTurnUserId, loadThreadDetail, set, get
      })
    }
  })

  return {
    runEventBatch: (work) => batch.run(work),
    onTurnActivity: (event) => {
      if (isCurrentStream()) rose.observe(event)
    },
    onSeq: (seq) => {
      if (!isCurrentStream()) return
      heartbeatProbe.noteRealActivity()
      resetBusyRecoveryAttempts()
      // Every event/heartbeat postpones recovery; only stream inactivity
      // should trip the busy watchdog during a long-running tool call.
      if (get().busy) armBusyWatchdog(set, get)
      set((s) => ({
        ...replayCursorPatch(s, seq),
        error: clearRuntimeStreamRecoveringError(s.error)
      }))
    },
    onHeartbeat: (seq) => {
      if (!isCurrentStream()) return
      resetBusyRecoveryAttempts()
      if (get().busy) { armBusyWatchdog(set, get); heartbeatProbe.onHeartbeat() }
      set((s) => ({ ...replayCursorPatch(s, seq), error: clearRuntimeStreamRecoveringError(s.error) }))
    },
    onReplaySynchronized: (cursor) => {
      if (!isCurrentStream()) return
      rose.synchronized()
      resetBusyRecoveryAttempts()
      set((state) => ({
        ...replaySynchronizedPatch(state, boundThreadId, binding.awaitReplaySynchronization, cursor),
        error: clearRuntimeStreamRecoveringError(state.error)
      }))
    },
    onUserMessage: (event, seq) => {
      if (!isCurrentStream()) return
      resetBusyRecoveryAttempts()
      if (!isTurnMetadataUpdate(event)) {
        armBusyWatchdog(set, get)
        confirmBusyOnce()
      }
      const previousScheduledCount = get().queuedMessages.filter((message) => Boolean(message.scheduledFor)).length
      set((state) => reduce(state, {
        type: 'user_message_received',
        payload: event,
        ...(typeof seq === 'number' ? { seq } : {})
      }))
      const threadId = boundThreadId || get().activeThreadId
      if (threadId) saveQueuedMessagesForThread(threadId, get().queuedMessages)
      const remainingScheduledCount = get().queuedMessages.filter((message) => Boolean(message.scheduledFor)).length
      if (remainingScheduledCount !== previousScheduledCount) {
        void get().refreshThreads()
      }
    },
    onDeltas: (rawDeltas) => {
      if (!isCurrentStream()) return
      const deltas: typeof rawDeltas = []
      for (const delta of rawDeltas) {
        if (typeof delta.seq === 'number') {
          if (delta.seq <= appliedDeltaSeqFloor) continue
          appliedDeltaSeqFloor = delta.seq
        }
        deltas.push(delta)
      }
      if (deltas.length === 0) return
      rose.deltas(deltas)
      resetBusyRecoveryAttempts()
      if (!get().busy) armBusyWatchdog(set, get)
      confirmBusyOnce()
      set((state) => reduce(state, { type: 'deltas_received', deltas }))
    },
    onAssistantItem: (item) => {
      if (!isCurrentStream()) return
      resetBusyRecoveryAttempts()
      set((state) => reduce(state, { type: 'assistant_item_upserted', payload: item }))
    },
    onTool: (event) => {
      if (!isCurrentStream()) return
      publishLiveOfficePreviewForToolEvent(get(), event, boundThreadId || undefined)
      runEffects([{ type: 'refresh_write_workspace', event }])
      resetBusyRecoveryAttempts()
      confirmBusyOnce()
      if (!get().busy && !event.updateOnly && !isDetachedSubagentToolEvent(event)) {
        armBusyWatchdog(set, get)
      }
      // Consume stream-local repair state once. The batched store can replay
      // the pure projection below against a newer shared store snapshot.
      const eventChildKey = toolEventChildProjectionKey(event)
      const existing = findMatchingToolBlockIndex(get().blocks, event) >= 0
      let projectedEvent = event
      if (!existing && event.updateOnly) {
        if (eventChildKey) {
          pendingChildToolUpdates.delete(eventChildKey)
          pendingChildToolUpdates.set(eventChildKey, event)
          while (pendingChildToolUpdates.size > MAX_PENDING_CHILD_TOOL_UPDATES) {
            const oldestChildKey = pendingChildToolUpdates.keys().next().value
            if (!oldestChildKey) break
            pendingChildToolUpdates.delete(oldestChildKey)
          }
        }
      } else if (eventChildKey) {
        const pending = pendingChildToolUpdates.get(eventChildKey)
        if (pending) {
          pendingChildToolUpdates.delete(eventChildKey)
          projectedEvent = mergeToolProjectionEvents(event, pending)
        }
      }
      // Still queue update-only projections: another sink may commit the
      // wrapper while this batch is open. The reducer ignores missing cards.
      set((state) => reduce(state, { type: 'tool_updated', payload: projectedEvent }))
    },
    onCompaction: (event) => {
      if (!isCurrentStream()) return
      resetBusyRecoveryAttempts()
      confirmBusyOnce()
      if (!get().busy && event.status === 'running') armBusyWatchdog(set, get)
      if (get().busy && event.status !== 'running' && !get().currentTurnId) clearBusyWatchdog()
      set((state) => reduce(state, { type: 'compaction_updated', payload: event }))
    },
    onReview: (event: ReviewEventPayload) => {
      if (!isCurrentStream()) return
      resetBusyRecoveryAttempts()
      if (!get().busy && event.status === 'running') armBusyWatchdog(set, get)
      set((state) => reduce(state, { type: 'review_updated', payload: event }))
    },
    onApproval: (request) => {
      if (!isCurrentStream()) return
      resetBusyRecoveryAttempts()
      set((state) => reduce(state, { type: 'approval_received', payload: request }))
    },
    onApprovalStatus: (event) => {
      if (!isCurrentStream()) return
      resetBusyRecoveryAttempts()
      set((state) => reduce(state, { type: 'approval_status_changed', payload: event }))
    },
    onApprovalReview: (event) => {
      if (!isCurrentStream()) return
      resetBusyRecoveryAttempts()
      if (!get().busy && event.status === 'in-progress') armBusyWatchdog(set, get)
      set((state) => reduce(state, { type: 'approval_review_updated', payload: event }))
    },
    onUserInput: (request) => {
      if (!isCurrentStream()) return
      resetBusyRecoveryAttempts()
      const previous = get().blocks
      set((state) => reduce(state, { type: 'user_input_requested', payload: request }))
      if (get().blocks === previous) return
      clearBusyWatchdog()
      const awaitingThreadId = boundThreadId || get().activeThreadId
      markThreadAwaitingUserInput(set, get, awaitingThreadId)
      // Only notify when the asking thread is not on screen; the visible thread
      // already shows the composer panel, awaiting progress row, and badge.
      if (awaitingThreadId && awaitingThreadId !== get().activeThreadId) {
        notifyUserInputAwaiting(awaitingThreadId, get(), `user-input:${request.requestId}`)
      }
    },
    onUserInputStatus: (event) => {
      if (!isCurrentStream()) return
      const before = get().blocks
      set((state) => reduce(state, { type: 'user_input_status_changed', payload: event }))
      if (get().blocks === before) return
      resetBusyRecoveryAttempts()
      if (hasLivePendingUserInput(get().blocks)) return
      clearThreadAwaitingUserInput(set, get, boundThreadId || get().activeThreadId)
      if (event.status === 'submitted' && get().busy) armBusyWatchdog(set, get)
    },
    onRuntimeStatus: (event) => {
      if (!isCurrentStream()) return
      resetBusyRecoveryAttempts()
      set((state) => reduce(state, { type: 'runtime_status_received', payload: event }))
      if (get().busy) armBusyWatchdog(set, get)
    },
    onRuntimeError: (event) => {
      if (!isCurrentStream()) return
      resetBusyRecoveryAttempts()
      set((state) => reduce(state, { type: 'runtime_error_received', payload: event }))
    },
    onGoal: (event) => {
      if (!isCurrentStream()) return
      resetBusyRecoveryAttempts()
      set((state) => reduce(state, { type: 'goal_changed', payload: event }))
    },
    onTodos: (event) => {
      if (!isCurrentStream()) return
      resetBusyRecoveryAttempts()
      set((state) => reduce(state, { type: 'todos_changed', payload: event }))
    },
    onThreadUpdated: (event) => {
      if (!isCurrentStream()) return
      set((state) => reduce(state, { type: 'thread_metadata_changed', payload: event }))
    },
    onTurnScheduleEvent: (event) => {
      if (!isCurrentStream()) return
      const threadId = boundThreadId || get().activeThreadId
      if (event.threadId && threadId && event.threadId !== threadId) return
      set((state) => {
        let changed = false
        const queuedMessages = state.queuedMessages.map((message) => {
          if (message.deliveryTurnId !== event.turnId) return message
          changed = true
          if (event.kind === 'turn_schedule_missed') {
            return {
              ...message,
              scheduleMissedAt: event.scheduleMissedAt ?? new Date().toISOString()
            }
          }
          const updated = { ...message }
          if (event.scheduledFor) {
            updated.scheduledFor = event.scheduledFor
            if (event.scheduleTimeZone) updated.scheduleTimeZone = event.scheduleTimeZone
            if (event.scheduleMissedPolicy) updated.scheduleMissedPolicy = event.scheduleMissedPolicy
            delete updated.scheduleMissedAt
          } else {
            delete updated.scheduledFor
            delete updated.scheduleTimeZone
            delete updated.scheduleMissedPolicy
            delete updated.scheduleMissedAt
          }
          return updated
        })
        return changed ? { queuedMessages } : {}
      })
      if (threadId) saveQueuedMessagesForThread(threadId, get().queuedMessages)
      void get().refreshThreads()
    },
    onTurnComplete: (event: TurnTerminalEvent = { status: 'completed' }) => {
      if (!isCurrentStream()) return
      // The mapper now preserves terminal identity. A child lifecycle event or
      // a replay for an older turn must never settle this stream's active turn.
      if (event.child) return
      if (event.turnId) recordCanvasTurnTerminal(event.turnId, event.status, event.threadId)
      const activeState = get()
      if (event.threadId && event.threadId !== (boundThreadId || activeState.activeThreadId)) return
      if (!event.turnId) {
        // Older producers dropped terminal identity. Do not settle the active
        // turn from that weak signal; wake the state poll so the durable
        // thread state can confirm it instead.
        syncTurnCompletionPoll(set, get)
        return
      }
      if (event.turnId !== activeState.currentTurnId) return
      // Reconnect/replay can deliver the same terminal event after the first
      // projection already cleared the active turn. Treat it as a no-op so
      // notifications, mirrors, workspace refreshes and queue drains remain
      // once-only for one completion identity.
      if (!activeState.busy && !activeState.currentTurnId) return
      const status = event.status
      resetBusyRecoveryAttempts()
      clearBusyWatchdog()
      const completedState = get()
      const completedThreadId = completedState.activeThreadId
      const explicitStop = status === 'aborted' && Boolean(currentStop(mainRun(completedState)))
      const completedTurnId = event.turnId ?? completedState.currentTurnId
      const completedUserBlockId = completedState.currentTurnUserId
      const completedKey = completedState.currentTurnId
        ? `turn:${completedState.currentTurnId}`
        : `active:${completedThreadId ?? 'unknown'}:${event.seq ?? completedState.lastSeq}`
      const pendingMirror = takePendingClawFeishuMirror(completedTurnId)
      const assistantMirrorText =
        pendingMirror
          ? collectAssistantTextForTurn(
              completedState.blocks,
              pendingMirror.userBlockId,
              completedState.liveAssistant
            )
          : ''
      set((state) => {
        const patch = reduce(state, {
          type: status === 'aborted' ? 'turn_aborted' : 'turn_completed',
          payload: {
            status,
            ...(event.threadId ? { threadId: event.threadId } : {}),
            ...(event.turnId ? { turnId: event.turnId } : {}),
            ...(typeof event.seq === 'number' ? { seq: event.seq } : {})
          }
        })
        if (!completedThreadId) return patch
        return {
          ...patch,
          ...(explicitStop && state.queuedMessages?.length
            ? { queuedMessages: pauseQueuedMessagesForInterrupt(state.queuedMessages) } : {}),
          awaitingUserInputThreadIds: withoutAwaitingUserInput(
            state.awaitingUserInputThreadIds,
            completedThreadId
          ),
          unreadThreadIds: status === 'aborted'
            ? clearUnreadCompletion(state.unreadThreadIds, completedThreadId)
            : resolveUnreadCompletionForTurn(state.unreadThreadIds, state, completedThreadId, completedTurnId, 'completed')
        }
      })
      if (explicitStop && completedThreadId && get().queuedMessages?.length) {
        batch.afterCommit(() => {
          if (rawGet().activeThreadId === completedThreadId) saveQueuedMessagesForThread(completedThreadId, rawGet().queuedMessages)
        })
      }
      if (status === 'completed' && completedThreadId && completedTurnId) {
        batch.afterCommit(() => recordComposerPredictionTurn(completedThreadId, completedTurnId))
      }
      if (completedThreadId) clearWatchedCompletionNotification(completedThreadId)
      runEffects(completionProjectionEffects({
        state: completedState,
        threadId: completedThreadId,
        turnId: completedTurnId,
        userBlockId: completedUserBlockId,
        dedupeKey: completedKey,
        mirrorText: pendingMirror && assistantMirrorText ? assistantMirrorText : undefined,
        mirrorThreadId: pendingMirror?.threadId,
        reconcile: true,
        releaseWorktree: !get().queuedMessages.some(isPendingQueuedMessage)
      }))
    },
    onError: (err, options) => {
      if (!isCurrentStream()) return
      // Stale-terminal guard mirroring onTurnComplete: a replayed or out-of-order
      // failure for another thread/turn must never clear the newer active turn.
      const active = get()
      if (options?.threadId && options.threadId !== (boundThreadId || active.activeThreadId)) return
      if (options?.turnId && active.currentTurnId && options.turnId !== active.currentTurnId) return
      if (options?.terminal && currentStop(mainRun(active)) && (!options.turnId || !active.currentTurnId)) {
        syncTurnCompletionPoll(set, get)
        return
      }
      if (options?.terminal === true && options?.turnId) recordCanvasTurnTerminal(options.turnId, 'failed', options.threadId)
      resetBusyRecoveryAttempts()
      clearBusyWatchdog()
      const state = get()
      const terminal = options?.terminal === true
      takePendingClawFeishuMirror(state.currentTurnId)
      const payload = {
        ...(options?.threadId ? { threadId: options.threadId } : {}),
        ...(options?.turnId ? { turnId: options.turnId } : {}),
        ...(typeof options?.seq === 'number' ? { seq: options.seq } : {}),
        error: err, options
      }
      set((current) => reduce(current, { type: 'turn_failed', payload }))
      if (replayLoadingIsPending(get(), boundThreadId, binding.awaitReplaySynchronization)) {
        // Do not leave the conversation permanently covered when replay must
        // recover. The cached projection and recovery error remain usable.
        set({ threadLoadingId: null })
      }
      if (terminal && state.activeThreadId) {
        set((current) => ({
          unreadThreadIds: completionIsCurrentlyVisible(current, state.activeThreadId!)
            ? clearUnreadCompletion(current.unreadThreadIds, state.activeThreadId!)
            : markUnreadCompletion(current.unreadThreadIds, state.activeThreadId!, 'failed')
        }))
        clearWatchedCompletionNotification(state.activeThreadId)
        void reconcileCompletedTurnFromThreadDetail({
          threadId: state.activeThreadId,
          turnId: state.currentTurnId,
          userBlockId: state.currentTurnUserId,
          loadThreadDetail,
          set,
          get
        })
      }
      const queueBlockedByInterrupt = terminal && isQueueBlockingRuntimeErrorCode(getRuntimeErrorCode(err))
      if (queueBlockedByInterrupt && state.activeThreadId && get().queuedMessages.length > 0) {
        const paused = pauseQueuedMessagesForInterrupt(get().queuedMessages)
        set({ queuedMessages: paused })
        saveQueuedMessagesForThread(state.activeThreadId, paused)
      }
      if (terminal) {
        const turn = binding.quotaTurn
        if (turn && quotaExhausted(turn, state, options?.turnId, err)) {
          batch.afterCommit(() => {
            if (isCurrentStream() && rawGet().lastSettledTurnId === `${turn.threadId}:${turn.turnId}`) publishQuotaFailure(turn)
          })
        }
        runEffects(terminalFailureProjectionEffects(
          state.activeThreadId,
          !get().queuedMessages.some(isPendingQueuedMessage),
          !queueBlockedByInterrupt
        ))
        return
      }
      // Re-arm the watchdog so a stuck SSE stream doesn't leave the UI
      // permanently in the busy state.
      if (get().busy) runEffects([{ type: 'arm_stream_watchdog' }])
    },
    onUsage: (usage) => {
      if (!isCurrentStream()) return
      set((state) => reduce(state, { type: 'usage_received', payload: usage }))
    },
    onContextSnapshot: (snapshot) => {
      if (!isCurrentStream()) return
      set((state) => reduce(state, { type: 'context_snapshot_received', payload: snapshot }))
    },
    onDelegatedRuntimeState: (runtimeState) => {
      if (!isCurrentStream()) return
      set((state) => reduce(state, {
        type: 'delegated_runtime_received',
        payload: runtimeState
      }))
    },
    onHarnessRuntimeState: (runtimeState) => {
      if (!isCurrentStream()) return
      set((state) => reduce(state, {
        type: 'harness_runtime_received',
        payload: runtimeState
      }))
    },
    onHarnessSessionState: (state) => {
      // Per-thread session surface is not stream-scoped: a harness may report
      // its command list while the composer views that thread.
      receiveHarnessSessionState(state)
    },
    onTaskWorkspace: (event) => {
      if (event.unitId) return // Worker workspaces are bound by the Manager, not the parent composer.
      // Workspace prep is owner-thread-scoped, not stream-scoped: a worktree
      // may finish preparing while the user already navigated away.
      receiveTaskWorkspaceThreadEvent(event)
      if (event.state === 'ready') void bindReadyTaskWorkspace(event, rawSet, rawGet)
    },
    onHandoff: (event) => {
      if (!isCurrentStream()) return
      set((state) => reduce(state, {
        type: 'handoff_received',
        payload: event
      }))
    },
    onChildRuntimeEvent: (event) => {
      if (!isCurrentStream()) return
      receiveGraphChildRuntimeEvent(event)
    },
    onGraphEvent: (event) => {
      if (!isCurrentStream()) return
      receiveGraphRuntimeEvent(event)
    },
    onGraphPlanningEvent: (event) => {
      if (!isCurrentStream()) return
      receiveGraphPlanningRuntimeEvent(event)
    }
  }
}
