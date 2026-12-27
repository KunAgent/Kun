import { assertQueueEditAccount, preflightQueueEditAccount, saveQueueEditIntent } from './queue-edit-handoff'
import { queueMutationPending, withQueueMutation } from './queue-mutation-fence'
import { fetchRuntimeQueuedTurnsBestEffort } from './queued-message-persistence'
import { createClientTurnRequestId } from './chat-store-thread-actions-support'
import { awaitQueueAdmission, queueAdmissionPending } from './queue-admission-fence'
import { canSteer } from '../agent/harness-capability-ui'
import { getProvider } from '../agent/registry'
import i18n from '../i18n'
import { describeRuntimeError, formatRuntimeError } from '../lib/format-runtime-error'
import type { ChatState, QueuedUserMessage } from './chat-store-types'
import {
  queuedMessageGuidancePayload,
  queuedMessageMatchesRunningTurn
} from './queued-message-guidance'
import {
  isPendingQueuedMessage,
  queuedMessagesForThread,
  reconcileQueuedMessages,
  saveQueuedMessagesForThread
} from './queued-message-persistence'
import { queuedMessageEditBlockReason, restoreQueuedMessageFromQueue } from './queued-message-edit'
import { useGraphStore } from '../graph/graph-store'
import { invalidateThreadSnapshot } from './thread-snapshot-cache'
import {
  hasRuntimeUserBlockForGuidance,
  hasRuntimeTurnAdmissionWaiter,
  settleRuntimeTurnAdmission,
  threadActionSharedState,
  turnAdmissionOutcomeMayBeUnknown,
  type StoreActionContext,
  type ThreadActionRuntime
} from './chat-store-thread-actions-support'

import { drainTaskWorkspaceQueuedMessages } from './task-workspace-queue-delivery'
import { threadHasBoundTaskWorkspace } from './task-workspace-store'

function isResumablePausedQueuedMessage(message: QueuedUserMessage): boolean {
  return message.deliveryState === 'paused' && !message.editIntent && !message.waitForRuntimeAdmission
}

export function createThreadQueueActions(
  context: StoreActionContext,
  runtime: ThreadActionRuntime
): Pick<ChatState, 'drainQueuedMessages' | 'removeQueuedMessage' | 'restoreQueuedMessage' | 'reorderQueuedMessage' | 'guideQueuedMessage' | 'sendScheduledMessageNow' | 'rescheduleQueuedMessage' | 'resumeQueuedTurns' | 'resumePausedQueuedMessages'> {
  const { set, get, sseAbortRef } = context
  const cancelRuntimeQueuedTurn = async (threadId: string, message: QueuedUserMessage): Promise<boolean> => {
    const provider = getProvider()
    const turnId = message.deliveryTurnId
    if (!turnId || !provider.cancelQueuedTurn) {
      if (get().activeThreadId === threadId) set({ error: i18n.t('common:queuedMessageCancelUnavailable') })
      return false
    }
    try {
      await provider.cancelQueuedTurn(threadId, turnId)
      return true
    } catch (error) {
      // Promotion or a lost cancellation reply can race the click. Neither an
      // error string nor absence from the queue proves the draft is safe to edit.
      const snapshot = await fetchRuntimeQueuedTurnsBestEffort(provider, threadId)
      const receipt = snapshot?.find((turn) => turn.turnId === turnId &&
        (!message.clientRequestId || !turn.clientRequestId || turn.clientRequestId === message.clientRequestId))
      if (receipt?.status === 'failed' ||
        (receipt?.status === 'aborted' && receipt.terminalCode === 'queue_cancelled')) return true
      const active = get().activeThreadId === threadId
      if (receipt?.status === 'running' || receipt?.status === 'completed' || receipt?.status === 'aborted') {
        // Only retire this stale mirror. The turn belongs to the timeline now.
        const rows = active ? get().queuedMessages : queuedMessagesForThread(threadId)
        const queuedMessages = rows.filter((row) => row.id !== message.id || row.deliveryTurnId !== turnId)
        const saved = saveQueuedMessagesForThread(threadId, queuedMessages)
        if (active) {
          set({
            queuedMessages,
            error: saved ? i18n.t('common:queuedMessageNoLongerQueued') : i18n.t('common:queuedMessagesPersistenceFailed')
          })
        } else invalidateThreadSnapshot(threadId)
        return false
      }
      if (active) {
        const view = describeRuntimeError(error)
        const unconfirmed = view.code === 'conflict' || view.message.startsWith('turn is not queued:') ||
          (!snapshot && typeof provider.getQueuedTurns === 'function')
        set({ error: unconfirmed ? i18n.t('common:queuedMessageCancelUnconfirmed') : view.message })
      }
      return false
    }
  }
  return {
  drainQueuedMessages: async (targetThreadId) => {
    const threadId = targetThreadId?.trim() || get().activeThreadId?.trim()
    if (!threadId) return
    if (get().activeThreadId !== threadId) {
      await drainTaskWorkspaceQueuedMessages(threadId, set, get)
      return
    }
    if (threadActionSharedState.drainingQueuedMessageThreadIds.has(threadId)) return
    threadActionSharedState.drainingQueuedMessageThreadIds.add(threadId)
    try {
      while (true) {
        let state = get()
        if (state.activeThreadId !== threadId || queueMutationPending(threadId)) return
        const uncertain = state.queuedMessages.find((row) => row.steeringRequest)
        if (uncertain) {
          if (threadActionSharedState.guidingQueuedMessageIds.has(uncertain.id)) return
          await get().guideQueuedMessage(uncertain.id)
          if (get().queuedMessages.some((row) => row.id === uncertain.id)) return
          continue
        }
        const queuedMessages = reconcileQueuedMessages(state.queuedMessages, {
          busy: state.busy,
          turnId: state.currentTurnId,
          blocks: state.blocks
        })
        const queueChanged =
          queuedMessages.length !== state.queuedMessages.length ||
          queuedMessages.some((message, index) => message !== state.queuedMessages[index])
        if (queueChanged) {
          set({ queuedMessages })
          runtime.persistActiveQueuedMessages()
          state = get()
        }
        const next = queuedMessages.find((message) => isPendingQueuedMessage(message) ||
          (message.deliveryState === 'starting' && message.clientRequestId && !queueAdmissionPending(message.id)))
        if (!next || (state.busy && (!next.clientRequestId || next.waitForRuntimeAdmission)) ||
          ((next.taskWorkspace || next.planBuild) && !threadHasBoundTaskWorkspace(threadId, state, next.taskWorkspace)) ||
          (next.expectedThreadId && next.expectedThreadId !== threadId) ||
          queueAdmissionPending(next.id) || threadActionSharedState.guidingQueuedMessageIds.has(next.id)) return
        if (
          next.waitForRuntimeAdmission &&
          !hasRuntimeTurnAdmissionWaiter(next.clientRequestId)
        ) {
          set({ queuedMessages: queuedMessages.filter((message) => message.id !== next.id) })
          runtime.persistActiveQueuedMessages()
          continue
        }
        const started = await get().sendMessage(next.text, next.mode, { queued: next })
        // The user may have removed/restored this row while the send was in
        // flight; the submission path upserts by id and re-adds it. Cancel the
        // just-admitted server turn and drop the resurrected row instead of
        // executing a message the user already deleted.
        if (threadActionSharedState.removedQueuedMessageIds.has(next.id)) {
          const active = get().activeThreadId === threadId
          const rows = active ? get().queuedMessages : queuedMessagesForThread(threadId)
          const resurrected = rows.find((message) => message.id === next.id)
          if (resurrected) {
            if (!await cancelRuntimeQueuedTurn(threadId, resurrected)) return
            const latest = get().activeThreadId === threadId ? get().queuedMessages : queuedMessagesForThread(threadId)
            const remaining = latest.filter((message) => message.id !== next.id)
            if (!saveQueuedMessagesForThread(threadId, remaining)) return
            if (get().activeThreadId === threadId) set({ queuedMessages: remaining })
          }
          threadActionSharedState.removedQueuedMessageIds.delete(next.id)
          continue
        }
        if (!started) {
          if (next.waitForRuntimeAdmission) {
            set((current) => ({
              queuedMessages: current.queuedMessages.filter((message) => message.id !== next.id)
            }))
            runtime.persistActiveQueuedMessages()
          }
          settleRuntimeTurnAdmission(next.clientRequestId, false)
          return
        }
      }
    } finally {
      threadActionSharedState.drainingQueuedMessageThreadIds.delete(threadId)
    }
  },

  removeQueuedMessage: async (id) => withQueueMutation(get().activeThreadId, undefined, async () => {
    if (threadActionSharedState.guidingQueuedMessageIds.has(id)) return
    let removed = get().queuedMessages.find((message) => message.id === id)
    const threadId = get().activeThreadId
    if (removed?.deliveryState === 'starting' && queueAdmissionPending(id)) {
      await awaitQueueAdmission(removed)
      if (get().activeThreadId !== threadId) return
      removed = get().queuedMessages.find((row) => row.id === id)
    }
    if (removed?.steeringRequest || removed?.deliveryState === 'starting') {
      set({ error: i18n.t('common:queuedMessageConfirming') })
      return
    }
    if (removed?.deliveryState === 'in_flight' && !removed.deliveryTurnId) {
      set({ error: i18n.t('common:queuedMessageConfirming') })
      return
    }
    if (removed?.deliveryTurnId && removed.editIntent !== 'restoring') {
      if (!threadId) {
        set({ error: i18n.t('common:queuedMessageCancelUnavailable') })
        return
      }
      if (!await cancelRuntimeQueuedTurn(threadId, removed)) return
      if (get().activeThreadId !== threadId) {
        saveQueuedMessagesForThread(threadId, queuedMessagesForThread(threadId).filter((row) => row.id !== id))
        invalidateThreadSnapshot(threadId)
        return
      }
    }
    // Tombstone before the local removal so a concurrent drain loop sees it.
    threadActionSharedState.removedQueuedMessageIds.add(id)
    set((s) => ({
      queuedMessages: s.queuedMessages.filter((message) => message.id !== id)
    }))
    runtime.persistActiveQueuedMessages()
    if (removed?.scheduledFor) void get().refreshThreads()
    if (removed?.waitForRuntimeAdmission) {
      settleRuntimeTurnAdmission(removed.clientRequestId, false)
    }
  }),

  restoreQueuedMessage: async (id, accept) => withQueueMutation(get().activeThreadId, null, async () => {
    if (threadActionSharedState.guidingQueuedMessageIds.has(id)) return null
    const threadId = get().activeThreadId
    const pending = get().queuedMessages.find((row) => row.id === id)
    if (pending?.deliveryState === 'starting' && queueAdmissionPending(id)) {
      await awaitQueueAdmission(pending)
      if (get().activeThreadId !== threadId) return null
    }
    const candidate = get().queuedMessages.find((row) => row.id === id)
    const reason = candidate && queuedMessageEditBlockReason(candidate)
    if (reason) { set({ error: i18n.t(`common:${reason}`) }); return null }
    const restored = restoreQueuedMessageFromQueue(get().queuedMessages, id)
    if (!restored.restored || restored.restored.steeringRequest || restored.restored.deliveryState === 'starting') return null
    let message = restored.restored
    try {
      if (!threadId) throw new Error('No thread is available for queue editing.')
      if (!await preflightQueueEditAccount(threadId, message, get)) return null
      const latest = get().queuedMessages.find((row) => row.id === id)
      if (!latest || queuedMessageEditBlockReason(latest)) return null
      message = latest
      if (message.deliveryState === 'in_flight' && !message.deliveryTurnId) {
        throw new Error(i18n.t('common:queuedMessageConfirming'))
      }
      if (message.editIntent !== 'restoring') {
        if (message.deliveryTurnId) {
          message = { ...message, editIntent: 'cancelling', deliveryState: 'paused' }
          saveQueueEditIntent(threadId, message, get, set)
          if (!await cancelRuntimeQueuedTurn(threadId, message)) return null
        }
        message = { ...message, editIntent: 'restoring', deliveryState: 'paused' }
        saveQueueEditIntent(threadId, message, get, set)
      }
      if (get().activeThreadId !== threadId || !accept) return null
      assertQueueEditAccount(message, get)
      if (!await accept(message)) return null
      if (get().activeThreadId !== threadId) return null
      const next = get().queuedMessages.filter((row) => row.id !== id)
      if (!saveQueuedMessagesForThread(threadId, next)) {
        throw new Error(i18n.t('common:queuedMessageStorageFailed'))
      }
      threadActionSharedState.removedQueuedMessageIds.add(id)
      set({ queuedMessages: next })
      if (message.scheduledFor) void get().refreshThreads()
      return message
    } catch (error) {
      if (get().activeThreadId === threadId) set({ error: describeRuntimeError(error).message })
      return null
    }
  }),

  reorderQueuedMessage: async (id, targetId, position) => withQueueMutation(get().activeThreadId, undefined, async () => {
    const moving = get().queuedMessages.find((message) => message.id === id)
    const anchor = get().queuedMessages.find((message) => message.id === targetId)
    if (moving?.editIntent || anchor?.editIntent) return
    if (moving?.scheduledFor || anchor?.scheduledFor) return
    const anchorTurnId = anchor?.deliveryTurnId
    const threadId = get().activeThreadId
    if (moving?.deliveryTurnId || anchorTurnId) {
      const provider = getProvider()
      if (!threadId || !moving?.deliveryTurnId || !anchorTurnId || !provider.moveQueuedTurn) return
      try {
        await provider.moveQueuedTurn(threadId, moving.deliveryTurnId, {
          [position === 'before' ? 'beforeTurnId' : 'afterTurnId']: anchorTurnId
        })
      } catch (error) {
        if (get().activeThreadId === threadId) set({ error: describeRuntimeError(error).message })
        return
      }
      if (get().activeThreadId !== threadId) { invalidateThreadSnapshot(threadId); return }
    }
    set((state) => {
      if (id === targetId) return {}
      const sourceIndex = state.queuedMessages.findIndex((message) => message.id === id)
      const targetIndex = state.queuedMessages.findIndex((message) => message.id === targetId)
      if (sourceIndex < 0 || targetIndex < 0) return {}

      const queuedMessages = [...state.queuedMessages]
      const [message] = queuedMessages.splice(sourceIndex, 1)
      if (!message) return {}
      const remainingTargetIndex = queuedMessages.findIndex((candidate) => candidate.id === targetId)
      const insertionIndex = remainingTargetIndex + (position === 'after' ? 1 : 0)
      queuedMessages.splice(insertionIndex, 0, message)
      if (queuedMessages.every((candidate, index) => candidate === state.queuedMessages[index])) {
        return {}
      }
      return { queuedMessages }
    })
    runtime.persistActiveQueuedMessages()
  }),

  resumeQueuedTurns: async () => {
    const state = get()
    const threadId = state.activeThreadId
    if (!threadId || state.busy) return false
    const provider = getProvider()
    if (typeof provider.resumeQueuedTurns !== 'function') return false
    const result = await provider.resumeQueuedTurns(threadId)
    if (!result.started) return false
    if (get().activeThreadId !== threadId) { invalidateThreadSnapshot(threadId); return true }
    // The interrupt paused locally parked entries; the runtime queue kept
    // them queued, so resume them locally too. Paused entries that never
    // reached the runtime stay local and keep their paused state.
    set((current) => ({
      queuedMessages: current.queuedMessages.map((message) =>
        message.deliveryState === 'paused' && message.clientRequestId && !message.editIntent
          ? { ...message, deliveryState: 'in_flight' as const }
          : message
      )
    }))
    runtime.persistActiveQueuedMessages()
    await get().recoverActiveTurn()
    return true
  },

  resumePausedQueuedMessages: async () => {
    const state = get()
    const threadId = state.activeThreadId
    if (!threadId || state.busy || queueMutationPending(threadId)) return false
    const paused = state.queuedMessages.filter(isResumablePausedQueuedMessage)
    if (paused.length === 0) return false
    // Runtime-owned rows resume the durable server queue in order; the head
    // goes through the retry path so a missing receipt still re-submits.
    const runtimeHead = paused.find((message) => message.clientRequestId)
    try {
      if (runtimeHead && !await get().guideQueuedMessage(runtimeHead.id)) return false
    } catch (error) {
      if (get().activeThreadId === threadId) set({ error: describeRuntimeError(error).message })
      return false
    }
    if (get().activeThreadId !== threadId) return true
    // Local-only rows rejoin the pending queue and drain after the resumed turn.
    set((current) => ({
      queuedMessages: current.queuedMessages.map((message) =>
        isResumablePausedQueuedMessage(message) && !message.clientRequestId
          ? { ...message, deliveryState: 'pending' as const }
          : message)
    }))
    runtime.persistActiveQueuedMessages()
    await get().drainQueuedMessages()
    return true
  },

  guideQueuedMessage: async (id) => {
    if (queueMutationPending(get().activeThreadId) || threadActionSharedState.guidingQueuedMessageIds.has(id)) return false
    const state = get()
    const message = state.queuedMessages.find((candidate) => candidate.id === id)
    if (!message || message.editIntent || message.deliveryState === 'starting') return false
    if (message.scheduledFor) return false
    if (message.deliveryState === 'paused' || message.deliveryState === 'failed') {
      if (message.waitForRuntimeAdmission) {
        set({ error: i18n.t('common:queuedMessageRetryUnavailable') })
        return false
      }
      if (state.busy) return false
      // Runtime-parked entries (admitted, then paused by an interrupt) resume
      // the server-side queue instead of re-submitting a new turn.
      // A runtime that no longer holds the turn falls through to the receipt
      // check below, which re-submits under the same client request id.
      if (message.deliveryState === 'paused' && message.clientRequestId &&
        await get().resumeQueuedTurns()) return true
      const receipts = message.clientRequestId
        ? await fetchRuntimeQueuedTurnsBestEffort(getProvider(), state.activeThreadId!) : undefined
      const receipt = receipts?.find((row) => row.clientRequestId === message.clientRequestId)
      if (get().activeThreadId !== state.activeThreadId) return false
      if (receipt && (!receipt.status || receipt.status === 'queued')) return get().resumeQueuedTurns()
      if (receipt?.status === 'running' || receipt?.status === 'completed' || receipt?.status === 'aborted') {
        await get().recoverActiveTurn({ forceTimeline: true })
        return true
      }
      const retryId = receipt?.status === 'failed' ? createClientTurnRequestId() : message.clientRequestId
      set((current) => ({
        queuedMessages: current.queuedMessages.map((candidate) => candidate.id === id
          ? {
              ...candidate,
              deliveryState: 'pending' as const,
              clientRequestId: retryId,
              deliveryTurnId: undefined,
              deliveryUserMessageItemId: undefined,
              errorCode: undefined,
              errorMessage: undefined
            }
          : candidate)
      }))
      runtime.persistActiveQueuedMessages()
      await get().drainQueuedMessages()
      return true
    }
    const guidance = queuedMessageGuidancePayload(message)
    if (!guidance) {
      set({ error: i18n.t('common:guideQueuedMessageTextOnly') })
      return false
    }
    if (!state.activeThreadId || (!message.steeringRequest && (!state.busy || !state.currentTurnId))) {
      set({ error: i18n.t('common:guideQueuedMessageNoActiveTurn') })
      if (!state.busy) void get().drainQueuedMessages()
      return false
    }
    const runningUser = state.blocks.find((block) => block.kind === 'user' && (
      block.id === state.currentTurnUserId || block.turnId === state.currentTurnId
    ))
    const runningRouting = runningUser?.kind === 'user' && runningUser.meta
      ? runningUser.meta
      : (() => {
          // The running turn's durable meta is unavailable (e.g. a legacy or
          // test fixture state). The queued message's own frozen per-turn
          // snapshot is the only routing identity left for the same thread.
          const surface: 'write' | 'design' | 'code' =
            message.agentSurface === 'write' || message.agentSurface === 'design'
              ? message.agentSurface
              : message.guiDesignCanvas || message.guiExcalidrawCanvas || message.guiDesignMode
                ? 'design'
                : 'code'
          return {
            agentSurface: surface,
            designProfile: message.designProfile,
            designDocumentTarget: message.designDocumentTarget
          }
        })()
    if (!message.steeringRequest && !queuedMessageMatchesRunningTurn(
      message,
      runningRouting
    )) {
      set({ error: i18n.t('common:guideQueuedMessageUnsupported') })
      return false
    }
    const guidanceThreadId = state.activeThreadId
    const guidanceTurnId = message.steeringRequest?.turnId ?? state.currentTurnId!
    const guidingGraphTurn = state.currentTurnOrchestration === 'graph'
    const delegated = state.lastDelegatedRuntimeState
    if (
      !guidingGraphTurn &&
      delegated?.threadId === guidanceThreadId &&
      delegated.turnId === guidanceTurnId &&
      !canSteer(delegated)
    ) {
      set({ error: i18n.t('common:guideQueuedMessageUnsupported') })
      return false
    }
    if (guidingGraphTurn && message.deliveryTurnId) {
      set({ error: i18n.t('common:guideQueuedMessageUnsupported') })
      return false
    }
    const provider = getProvider()
    const requiresNativeSteering = !guidingGraphTurn || Boolean(guidance.attachmentIds?.length)
    if (requiresNativeSteering && typeof provider.steerUserMessage !== 'function') {
      set({ error: i18n.t('common:guideQueuedMessageUnsupported') })
      return false
    }

    threadActionSharedState.guidingQueuedMessageIds.add(id)
    const requestStartedAt = Date.now()
    try {
      const graphSteered = guidingGraphTurn && !guidance.attachmentIds?.length
        ? await useGraphStore.getState().steerSourceTurn(
            guidanceThreadId,
            guidanceTurnId,
            guidance.text
          )
        : false
      if (!graphSteered) {
        if (typeof provider.steerUserMessage !== 'function') {
          set({ error: i18n.t('common:guideQueuedMessageUnsupported') })
          return false
        }
        const steeringRequest = message.steeringRequest ?? { operationId: `guide-${message.id}`, turnId: guidanceTurnId }
        set((current) => ({ queuedMessages: current.queuedMessages.map((row) => row.id === id ? { ...row, steeringRequest } : row) }))
        runtime.persistActiveQueuedMessages()
        const steerOptions = {
          operationId: steeringRequest.operationId,
          ...(message.deliveryTurnId ? { sourceTurnId: message.deliveryTurnId } : {}),
          ...(guidance.displayText ? { displayText: guidance.displayText } : {}),
          ...(guidance.attachmentIds?.length ? { attachmentIds: guidance.attachmentIds } : {})
        }
        await provider.steerUserMessage(
          guidanceThreadId,
          guidanceTurnId,
          guidance.text,
          Object.keys(steerOptions).length > 0 ? steerOptions : undefined
        )
      }
      const requestCompletedAt = Date.now()
      if (get().activeThreadId !== guidanceThreadId) {
        const durableQueuedMessages = queuedMessagesForThread(guidanceThreadId)
        saveQueuedMessagesForThread(
          guidanceThreadId,
          (durableQueuedMessages.length > 0
            ? durableQueuedMessages
            : state.queuedMessages
          ).filter((candidate) => candidate.id !== id)
        )
        // The parked snapshot still carries the guided message; without this
        // invalidation a later cache hit could resurrect it (selection actions
        // now read the durable queue on restore, but the stale snapshot must
        // not be reused at all).
        invalidateThreadSnapshot(guidanceThreadId)
        return true
      }
      set((current) => {
        const stillQueued = current.queuedMessages.some((candidate) => candidate.id === id)
        if (!stillQueued) return { error: null }
        const runtimeMessageAlreadyVisible = hasRuntimeUserBlockForGuidance(
          current.blocks,
          guidance,
          guidanceTurnId,
          requestStartedAt,
          requestCompletedAt
        )
        const displayText = guidance.displayText ?? guidance.text
        const optimisticMeta = {
          ...(guidance.displayText && guidance.displayText !== guidance.text
            ? { displayText: guidance.displayText }
            : {}),
          ...(guidance.attachmentIds?.length ? { attachmentIds: guidance.attachmentIds } : {}),
          ...(message.attachments?.length ? { attachments: message.attachments } : {})
        }
        return {
          queuedMessages: current.queuedMessages.filter((candidate) => candidate.id !== id),
          blocks: runtimeMessageAlreadyVisible
            ? current.blocks
            : [
                ...current.blocks,
                {
                  kind: 'user' as const,
                  id: message.id,
                  turnId: guidanceTurnId,
                  createdAt: new Date(requestCompletedAt).toISOString(),
                  text: displayText,
                  ...(message.modelLabel ? { modelLabel: message.modelLabel } : {}),
                  ...(Object.keys(optimisticMeta).length > 0 ? { meta: optimisticMeta } : {})
                }
              ],
          error: null
        }
      })
      runtime.persistActiveQueuedMessages()
      return true
    } catch (error) {
      if (get().activeThreadId !== guidanceThreadId) return false
      const messageText = formatRuntimeError(error)
      if (!turnAdmissionOutcomeMayBeUnknown(error) || /^(steering_|turn is not active|turn is no longer accepting steering)/.test(messageText)) {
        set((current) => ({ queuedMessages: current.queuedMessages.map((row) => row.id === id ? { ...row, steeringRequest: undefined } : row) }))
        runtime.persistActiveQueuedMessages()
      }
      if (/steering_target_(inactive|closed|missing)|steering_source_not_queued|turn is not active|turn is no longer accepting steering/.test(messageText)) {
        threadActionSharedState.guidingQueuedMessageIds.delete(id)
        await get().recoverActiveTurn({ forceTimeline: true })
        // Still running yet closed to guidance: say so instead of failing silently.
        const after = get()
        if (/steering_target_closed|no longer accepting steering/.test(messageText) && after.activeThreadId === guidanceThreadId &&
          after.busy && after.currentTurnId === guidanceTurnId) set({ error: i18n.t('common:guideQueuedMessageNotAccepting') })
        return false
      }
      set({
        error: i18n.t('common:guideQueuedMessageFailed', { message: messageText })
      })
      return false
    } finally {
      threadActionSharedState.guidingQueuedMessageIds.delete(id)
      if (get().activeThreadId === guidanceThreadId && !get().busy &&
        !get().queuedMessages.some((row) => row.steeringRequest)) void get().drainQueuedMessages?.()
    }
  },

  sendScheduledMessageNow: async (id) => withQueueMutation(get().activeThreadId, false, async () => {
    const state = get()
    const threadId = state.activeThreadId
    const message = state.queuedMessages.find((candidate) => candidate.id === id)
    if (!threadId || !message || !message.scheduledFor || !message.deliveryTurnId) return false
    const provider = getProvider()
    if (typeof provider.updateQueuedTurnSchedule !== 'function') return false
    try {
      const updated = await provider.updateQueuedTurnSchedule(threadId, message.deliveryTurnId, { sendNow: true })
      if (get().activeThreadId !== threadId) {
        const stored = queuedMessagesForThread(threadId)
        const nextStored = updated.status === 'running'
          ? stored.filter((row) => row.id !== id)
          : stored.map((row) => {
              if (row.id !== id) return row
              const next = { ...row, deliveryState: 'in_flight' as const }
              delete next.scheduledFor
              delete next.scheduleTimeZone
              delete next.scheduleMissedPolicy
              delete next.scheduleMissedAt
              return next
            })
        saveQueuedMessagesForThread(threadId, nextStored)
        invalidateThreadSnapshot(threadId)
        void get().refreshThreads()
        return true
      }
      set((current) => ({
        queuedMessages: updated.status === 'running'
          ? current.queuedMessages.filter((row) => row.id !== id)
          : current.queuedMessages.map((row) => {
              if (row.id !== id) return row
              const next = { ...row, deliveryState: 'in_flight' as const }
              delete next.scheduledFor
              delete next.scheduleTimeZone
              delete next.scheduleMissedPolicy
              delete next.scheduleMissedAt
              return next
            }),
        error: null
      }))
      runtime.persistActiveQueuedMessages()
      if (updated.status === 'running') {
        await get().recoverActiveTurn({ forceTimeline: true })
      }
      void get().refreshThreads()
      return true
    } catch (error) {
      if (get().activeThreadId === threadId) set({ error: describeRuntimeError(error).message })
      return false
    }
  }),

  rescheduleQueuedMessage: async (id, input) => withQueueMutation(get().activeThreadId, false, async () => {
    const state = get()
    const threadId = state.activeThreadId
    const message = state.queuedMessages.find((candidate) => candidate.id === id)
    if (!threadId || !message || !message.deliveryTurnId) return false
    const provider = getProvider()
    if (typeof provider.updateQueuedTurnSchedule !== 'function') return false
    try {
      const updated = await provider.updateQueuedTurnSchedule(threadId, message.deliveryTurnId, {
        scheduledFor: input.scheduledFor,
        ...(input.scheduleTimeZone ? { scheduleTimeZone: input.scheduleTimeZone } : {}),
        ...(input.scheduleMissedPolicy ? { scheduleMissedPolicy: input.scheduleMissedPolicy } : {})
      })
      const patchRow = (row: QueuedUserMessage): QueuedUserMessage => {
        if (row.id !== id) return row
        const next: QueuedUserMessage = {
          ...row,
          deliveryState: 'in_flight',
          scheduledFor: updated.scheduledFor ?? input.scheduledFor,
          ...(updated.scheduleTimeZone ?? input.scheduleTimeZone
            ? { scheduleTimeZone: updated.scheduleTimeZone ?? input.scheduleTimeZone }
            : {}),
          ...(updated.scheduleMissedPolicy ?? input.scheduleMissedPolicy
            ? { scheduleMissedPolicy: updated.scheduleMissedPolicy ?? input.scheduleMissedPolicy }
            : {})
        }
        delete next.scheduleMissedAt
        return next
      }
      if (get().activeThreadId !== threadId) {
        saveQueuedMessagesForThread(threadId, queuedMessagesForThread(threadId).map(patchRow))
        invalidateThreadSnapshot(threadId)
        void get().refreshThreads()
        return true
      }
      set((current) => ({
        queuedMessages: current.queuedMessages.map(patchRow),
        error: null
      }))
      runtime.persistActiveQueuedMessages()
      void get().refreshThreads()
      return true
    } catch (error) {
      if (get().activeThreadId === threadId) set({ error: describeRuntimeError(error).message })
      return false
    }
  }),
  }
}
