import type { AgentProvider } from '../agent/types'
import { bindWorkAnalyticsTurn, noteWorkSubmissionOutcome } from '../product-analytics/work'
import { confirmQueueAdmission } from './queue-admission-recovery'
import { queueAdmissionPending } from './queue-admission-fence'
import { rendererRuntimeClient } from '../agent/runtime-client'
import { describeRuntimeError, getRuntimeErrorCode } from '../lib/format-runtime-error'
import { threadHasBoundTaskWorkspace, threadWorkspaceBlocksSend } from './task-workspace-store'
import type { ChatState, ChatStoreGet, ChatStoreSet, QueuedUserMessage } from './chat-store-types'
import {
  rememberTurnModel,
  toWriteTurnContext
} from './chat-store-helpers'
import { currentCodeWorkspaceRoot } from './chat-store-current-workspace'
import { rememberPendingClawFeishuMirror } from './chat-store-runtime-notifications'
import { ensureRuntimeProviderForSend } from './chat-store-thread-action-helpers'
import { startWorkspaceCheckpointSnapshot } from './chat-store-thread-send-checkpoint'
import { learningSession } from '../term-learning/learning-preference'
import { withTermReference } from '../term-learning/term-reference'
import { runtimePromptForSurface } from './chat-store-send-prompt'
import {
  isPendingQueuedMessage,
  queuedMessagesForThread,
  reconcileQueuedMessages,
  saveQueuedMessagesForThread
} from './queued-message-persistence'
import {
  createClientTurnRequestId,
  executionSnapshotOverrides,
  failQueuedSubmission,
  hasRuntimeTurnAdmissionWaiter,
  pendingQueuedMessage,
  resetUnknownOutcomeAttempts,
  scheduleUnknownOutcomeRetry,
  settleRuntimeTurnAdmission,
  validateRuntimeTurnAdmission,
  threadActionSharedState,
  turnAdmissionOutcomeMayBeUnknown
} from './chat-store-thread-actions-support'

export type BackgroundQueueDelivery =
  | { status: 'accepted'; turnId: string }
  | { status: 'busy' | 'failed' | 'none' }

type BackgroundQueueInput = {
  threadId: string
  completedTurnId?: string
  provider: AgentProvider
  set: ChatStoreSet
  get: ChatStoreGet
  onTurnStarted?: (turnId: string) => void
}

function channelForThread(state: ChatState, threadId: string) {
  return state.clawChannels.find((channel) =>
    channel.threadId.trim() === threadId ||
    channel.conversations.some((conversation) => conversation.localThreadId.trim() === threadId)
  ) ?? null
}

function settleCompletedDelivery(
  messages: readonly QueuedUserMessage[],
  completedTurnId: string | undefined,
  detail?: Awaited<ReturnType<AgentProvider['getThreadDetail']>>
): QueuedUserMessage[] {
  const turnId = completedTurnId?.trim()
  if (turnId) {
    return messages.filter((message) =>
      message.deliveryState !== 'in_flight' || message.deliveryTurnId !== turnId
    )
  }
  if (!detail) return [...messages]
  return reconcileQueuedMessages(messages, {
    busy: false,
    turnId: detail.latestTurnId,
    blocks: detail.blocks
  })
}

function replaceQueuedMessage(
  threadId: string,
  id: string,
  update: (message: QueuedUserMessage) => QueuedUserMessage
): QueuedUserMessage[] {
  const latest = queuedMessagesForThread(threadId)
  const messages = latest.map((message) => message.id === id ? update(message) : message)
  saveQueuedMessagesForThread(threadId, messages)
  return messages
}

function syncActiveQueue(
  set: ChatStoreSet,
  threadId: string,
  id: string,
  update: (message: QueuedUserMessage) => QueuedUserMessage
): void {
  set((state) => state.activeThreadId === threadId
    ? { queuedMessages: state.queuedMessages.map((message) => message.id === id ? update(message) : message) }
    : {})
}

function queuedSendOptions(message: QueuedUserMessage, input: {
  displayText: string
  checkpointRequestId?: string
  claw: boolean
}) {
  return {
    clientRequestId: message.clientRequestId,
    mode: message.mode,
    orchestration: message.orchestration,
    agentSurface: message.agentSurface ?? (
      message.writeContext ? 'write' as const : message.guiDesignMode ? 'design' as const : 'code' as const
    ),
    ...(message.model ? { model: message.model } : {}),
    ...(!input.claw && message.providerId ? { providerId: message.providerId } : {}),
    ...(!input.claw && message.accountId ? { accountId: message.accountId } : {}),
    ...(message.harnessId ? { harnessId: message.harnessId } : {}),
    ...(message.credentialMode
      ? { credentialMode: message.credentialMode as 'native-login' | 'provider' | 'kun-gateway' }
      : {}),
    ...(message.gatewayBinding ? { gatewayBinding: message.gatewayBinding } : {}),
    ...(message.planBuild ? { planBuild: true } : {}),
    ...(message.reasoningEffort ? { reasoningEffort: message.reasoningEffort } : {}),
    ...(!input.claw && message.serviceTier ? { serviceTier: message.serviceTier } : {}),
    ...(message.subagentResume ? { subagentResume: message.subagentResume } : {}),
    ...(message.messageSource ? { messageSource: message.messageSource } : {}),
    displayText: input.displayText,
    ...(message.guiPlan ? { guiPlan: message.guiPlan } : {}),
    ...(message.guiDesignCanvas ? { guiDesignCanvas: true } : {}),
    ...(message.guiExcalidrawCanvas ? { guiExcalidrawCanvas: true } : {}),
    ...(message.guiDesignMode ? { guiDesignMode: true } : {}),
    ...(message.persona ? { persona: message.persona } : {}),
    ...executionSnapshotOverrides(message),
    ...(message.designProfile ? { designProfile: message.designProfile } : {}),
    ...(message.designDocumentTarget ? { designDocumentTarget: message.designDocumentTarget } : {}),
    ...(message.writeContext ? { writeContext: toWriteTurnContext(message.writeContext) } : {}),
    ...(message.paperContext ? { paperContext: message.paperContext } : {}),
    ...(message.designImagePlacementTarget
      ? { designImagePlacementTarget: message.designImagePlacementTarget }
      : {}),
    ...(message.guiDesignArtifact ? { guiDesignArtifact: message.guiDesignArtifact } : {}),
    ...(message.attachmentIds?.length ? { attachmentIds: message.attachmentIds } : {}),
    ...(input.checkpointRequestId ? { workspaceCheckpointRequestId: input.checkpointRequestId } : {}),
    ...(message.fileReferences?.length ? { fileReferences: message.fileReferences } : {}),
    ...(message.composerContexts?.length ? { composerContexts: message.composerContexts } : {}),
    ...(message.ackNoticeIds?.length ? { ackNoticeIds: message.ackNoticeIds } : {})
  }
}

function scheduleRetry(input: BackgroundQueueInput, message: QueuedUserMessage): boolean {
  const retryKey = message.clientRequestId ?? message.id
  const retry = scheduleUnknownOutcomeRetry(retryKey)
  if (!retry.retryable) return false
  const pending = replaceQueuedMessage(input.threadId, message.id, pendingQueuedMessage)
  syncActiveQueue(input.set, input.threadId, message.id, pendingQueuedMessage)
  globalThis.setTimeout(() => { void drainBackgroundQueuedMessage(input) }, retry.delayMs)
  return pending.some((candidate) => candidate.id === message.id)
}

export async function drainBackgroundQueuedMessage(
  input: BackgroundQueueInput
): Promise<BackgroundQueueDelivery> {
  const { threadId, provider, set, get } = input
  if (threadActionSharedState.drainingQueuedMessageThreadIds.has(threadId)) return { status: 'none' }
  threadActionSharedState.drainingQueuedMessageThreadIds.add(threadId)
  try {
    let messages = queuedMessagesForThread(threadId)
    if (!input.completedTurnId && messages.some((message) => message.deliveryState === 'in_flight')) {
      const detail = await provider.getThreadDetail(threadId)
      messages = settleCompletedDelivery(queuedMessagesForThread(threadId), undefined, detail)
    } else {
      messages = settleCompletedDelivery(messages, input.completedTurnId)
    }
    if (messages.some((message) => message.deliveryState === 'paused')) {
      saveQueuedMessagesForThread(threadId, messages)
      return { status: 'none' }
    }
    const sendable = (message: QueuedUserMessage): boolean => isPendingQueuedMessage(message) ||
      Boolean(message.deliveryState === 'starting' && message.clientRequestId && !queueAdmissionPending(message.id))
    let next = messages.find(sendable)
    while (next?.waitForRuntimeAdmission && !hasRuntimeTurnAdmissionWaiter(next.clientRequestId)) {
      messages = messages.filter((message) => message.id !== next?.id)
      settleRuntimeTurnAdmission(next.clientRequestId, false)
      next = messages.find(sendable)
    }
    saveQueuedMessagesForThread(threadId, messages)
    if (!next) return { status: 'none' }
    if (threadWorkspaceBlocksSend(threadId, get())) return { status: 'none' }
    if ((next.taskWorkspace || next.planBuild) && !threadHasBoundTaskWorkspace(threadId, get(), next.taskWorkspace)) return { status: 'none' }
    if (next.expectedThreadId && next.expectedThreadId !== threadId) return { status: 'none' }

    const clientRequestId = next.clientRequestId?.trim() || createClientTurnRequestId()
    const guiCodeLearning = next.guiCodeLearning ?? Boolean(learningSession())
    next = { ...next, clientRequestId, guiCodeLearning }
    replaceQueuedMessage(threadId, next.id, (message) => ({
      ...message,
      clientRequestId, guiCodeLearning,
      deliveryState: 'starting'
    }))
    syncActiveQueue(set, threadId, next.id, (message) => ({
      ...message,
      clientRequestId, guiCodeLearning,
      deliveryState: 'starting'
    }))

    try {
      const state = get()
      const channel = channelForThread(state, threadId)
      await ensureRuntimeProviderForSend({ providerId: channel ? undefined : next.providerId, model: next.model })
      const settings = await rendererRuntimeClient.getSettings()
      const runtimeText = next.backgroundRuntimeText ?? runtimePromptForSurface({
        channel,
        requestedAgentSurface: next.agentSurface,
        writeContext: next.writeContext,
        settings,
        prompt: next.text
      })
      const checkpointRequestId = next.paperContext ? undefined : next.backgroundCheckpointRequestId ?? startWorkspaceCheckpointSnapshot({
        settings,
        threads: state.threads,
        activeThreadId: threadId,
        fallbackWorkspaceRoot: currentCodeWorkspaceRoot(state, settings)
      })
      next = {
        ...next,
        backgroundRuntimeText: runtimeText,
        ...(checkpointRequestId ? { backgroundCheckpointRequestId: checkpointRequestId } : {})
      }
      replaceQueuedMessage(threadId, next.id, (message) => ({ ...message, ...next }))
      syncActiveQueue(set, threadId, next.id, (message) => ({ ...message, ...next }))

      const submission = next
      // Freeze only the base prompt. Never use the currently visible project's
      // book for an inactive thread, or replay an already revoked reference.
      const termRoot = submission.termReference && !channel && !submission.writeContext &&
        !submission.messageSource && submission.agentSurface !== 'write'
        ? state.threads.find(thread => thread.id === threadId)?.workspace ?? ''
        : ''
      const displayText = submission.displayText ?? submission.text
      if (submission.waitForRuntimeAdmission) {
        await validateRuntimeTurnAdmission(clientRequestId, submission,
          get().threads.find(thread => thread.id === threadId)?.workspace)
      }
      const accepted = await confirmQueueAdmission({ provider, threadId, clientRequestId,
        send: () => provider.sendUserMessage(
          threadId,
          withTermReference(runtimeText, submission.termReference, termRoot, displayText),
          { ...queuedSendOptions(submission, { displayText, checkpointRequestId, claw: Boolean(channel) }), ...(!submission.waitForRuntimeAdmission ? { enqueueIfBusy: true } : {}) }
        )
      })
      noteWorkSubmissionOutcome(clientRequestId, 'accepted')
      bindWorkAnalyticsTurn(clientRequestId, threadId, accepted.turnId)
      settleRuntimeTurnAdmission(clientRequestId, true)
      if (accepted.retired) {
        saveQueuedMessagesForThread(threadId, queuedMessagesForThread(threadId).filter((row) => row.id !== submission.id))
        set((current) => current.activeThreadId === threadId
          ? { queuedMessages: current.queuedMessages.filter((row) => row.id !== submission.id) } : {})
        return { status: 'none' }
      }
      resetUnknownOutcomeAttempts(clientRequestId)
      const acceptedUpdate = (message: QueuedUserMessage): QueuedUserMessage => ({
        ...message,
        deliveryState: 'in_flight',
        deliveryTurnId: accepted.turnId,
        deliveryUserMessageItemId: accepted.userMessageItemId ?? message.id
      })
      replaceQueuedMessage(threadId, next.id, acceptedUpdate)
      syncActiveQueue(set, threadId, next.id, acceptedUpdate)
      if (accepted.userMessageItemId && next.modelLabel) {
        rememberTurnModel(threadId, accepted.userMessageItemId, next.modelLabel)
      }
      if (channel && typeof window.kunGui?.mirrorClawChannelMessage === 'function') {
        const mirrored = await window.kunGui.mirrorClawChannelMessage(threadId, next.text, 'user')
          .catch(() => ({ ok: false as const }))
        if (mirrored.ok) {
          rememberPendingClawFeishuMirror(accepted.turnId, {
            threadId,
            userBlockId: accepted.userMessageItemId ?? next.id,
            userText: next.text
          })
        }
      }
      set((current) => ({
        threads: current.threads.map((thread) => thread.id === threadId
          ? {
              ...thread,
              status: thread.archived ? thread.status : 'running',
              latestTurnId: accepted.turnId,
              latestTurnStatus: accepted.status === 'queued' ? 'queued' : 'running'
            }
          : thread)
      }))
      if (accepted.status !== 'queued') input.onTurnStarted?.(accepted.turnId)
      return { status: 'accepted', turnId: accepted.turnId }
    } catch (error) {
      const code = getRuntimeErrorCode(error)
      if (code === 'thread_busy' || code === 'turn_in_progress') {
        replaceQueuedMessage(threadId, next.id, pendingQueuedMessage)
        syncActiveQueue(set, threadId, next.id, pendingQueuedMessage)
        const runtimeState = await provider.getThreadState(threadId).catch(() => null)
        if (runtimeState?.latestTurnId) {
          input.onTurnStarted?.(runtimeState.latestTurnId)
        } else {
          scheduleRetry(input, next)
        }
        return { status: 'busy' }
      }
      noteWorkSubmissionOutcome(clientRequestId, turnAdmissionOutcomeMayBeUnknown(error) ? 'unknown' : 'failed')
      if (turnAdmissionOutcomeMayBeUnknown(error) && scheduleRetry(input, next)) {
        return { status: 'none' }
      }
      if (next.waitForRuntimeAdmission) {
        // No retry after the reservation has been rolled back.
        const id = next.id
        saveQueuedMessagesForThread(threadId, queuedMessagesForThread(threadId).filter(row => row.id !== id))
        set(state => state.activeThreadId === threadId
          ? { queuedMessages: state.queuedMessages.filter(row => row.id !== id) } : {})
        settleRuntimeTurnAdmission(clientRequestId, false)
        return { status: 'failed' }
      }
      const view = describeRuntimeError(error)
      const failedUpdate = (message: QueuedUserMessage): QueuedUserMessage =>
        failQueuedSubmission([message], message.id, view)[0]!
      replaceQueuedMessage(threadId, next.id, failedUpdate)
      syncActiveQueue(set, threadId, next.id, failedUpdate)
      settleRuntimeTurnAdmission(clientRequestId, false)
      return { status: 'failed' }
    }
  } finally {
    threadActionSharedState.drainingQueuedMessageThreadIds.delete(threadId)
  }
}
