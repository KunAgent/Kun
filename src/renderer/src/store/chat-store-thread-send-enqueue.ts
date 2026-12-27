import type { HarnessGatewayBinding } from '../../../../kun/src/contracts/harness-gateway-binding.js'
import { beginQueueAdmission } from './queue-admission-fence'
import { bindWorkAnalyticsTurn, noteWorkSubmissionOutcome } from '../product-analytics/work'
import { confirmQueueAdmission } from './queue-admission-recovery'
import type { AgentProvider } from '../agent/types'
import type { AttachmentReference } from '../agent/types'
import type { ChatStoreGet, ChatStoreSet, QueuedUserMessage, SendMessageOverrides } from './chat-store-types'
import { rendererRuntimeClient } from '../agent/runtime-client'
import { describeRuntimeError } from '../lib/format-runtime-error'
import { currentCodeWorkspaceRoot } from './chat-store-current-workspace'
import { withTermReference } from '../term-learning/term-reference'
import { runtimePromptForSurface } from './chat-store-send-prompt'
import { startWorkspaceCheckpointSnapshot } from './chat-store-thread-send-checkpoint'
import { rememberPendingClawFeishuMirror } from './chat-store-runtime-notifications'
import {
  activeClawChannel,
  rememberTurnModel,
  toWriteTurnContext
} from './chat-store-helpers'
import {
  ensureRuntimeProviderForSend
} from './chat-store-thread-action-helpers'
import {
  executionSnapshotOverrides,
  pendingQueuedMessage,
  turnAdmissionOutcomeMayBeUnknown,
  consumedComposerContextPatch
} from './chat-store-thread-actions-support'
import { queuedMessagesForThread, saveQueuedMessagesForThread } from './queued-message-persistence'
import { invalidateThreadSnapshot } from './thread-snapshot-cache'
import type { ComposerContextAttachment } from '@kun/extension-api'

export type RuntimeQueueSendInput = {
  provider: AgentProvider
  activeThreadId: string
  trimmedText: string
  clientRequestId: string
  mode?: string
  orchestration: QueuedUserMessage['orchestration']
  requestedAgentSurface: 'code' | 'write' | 'design' | undefined
  writeContext: SendMessageOverrides['writeContext']
  composerModel: string
  composerProviderId: string
  composerAccountId: string | undefined
  composerHarnessId: string
  composerGatewayBinding?: HarnessGatewayBinding
  composerCredentialMode: string
  userModelChip: string | undefined
  displayText: string | undefined
  reasoningEffort: string | undefined
  serviceTier: 'priority' | 'ultrafast' | undefined
  subagentResume: QueuedUserMessage['subagentResume']
  messageSource: QueuedUserMessage['messageSource']
  persona: SendMessageOverrides['persona']
  designProfile: SendMessageOverrides['designProfile']
  designDocumentTarget: SendMessageOverrides['designDocumentTarget']
  designImagePlacementTarget: SendMessageOverrides['designImagePlacementTarget']
  attachmentIds: readonly string[] | undefined
  attachments: readonly AttachmentReference[] | undefined
  fileReferences: SendMessageOverrides['fileReferences']
  composerContexts: ComposerContextAttachment[]
  ackNoticeIds: string[] | undefined
  scheduledFor?: string
  scheduleTimeZone?: string
  scheduleMissedPolicy?: 'pause' | 'send_immediately'
  queued: QueuedUserMessage | undefined
  overrides: SendMessageOverrides | undefined
  submissionGuard?: () => boolean
  set: ChatStoreSet
  get: ChatStoreGet
  persistActiveQueuedMessages: () => void
}

/**
 * Submit a busy-thread follow-up straight into the durable runtime queue
 * (enqueueIfBusy). Returns true when the runtime admitted the turn, false on
 * a deterministic rejection, and null when the attempt outcome is unknown
 * and the caller should keep its local fallback queue entry.
 */
export async function submitToRuntimeQueue(input: RuntimeQueueSendInput): Promise<boolean | null> {
  const {
    provider: p, activeThreadId, trimmedText, clientRequestId, mode, orchestration,
    requestedAgentSurface, writeContext, composerModel, composerProviderId,
    composerAccountId, composerHarnessId, composerCredentialMode, composerGatewayBinding,
    userModelChip, displayText, reasoningEffort, serviceTier,
    subagentResume, messageSource, persona, designProfile, designDocumentTarget,
    designImagePlacementTarget, attachmentIds, attachments, fileReferences, composerContexts,
    ackNoticeIds, scheduledFor, scheduleTimeZone, scheduleMissedPolicy, queued, overrides, set: setStore, get
  } = input
  const initialState = { ...get() }
  const set: ChatStoreSet = (partial) => {
    if (get().activeThreadId === activeThreadId) {
      setStore(partial)
      return
    }
    const parked = { ...initialState, queuedMessages: queuedMessagesForThread(activeThreadId) }
    const patch = typeof partial === 'function' ? partial(parked) : partial
    if (patch.queuedMessages) saveQueuedMessagesForThread(activeThreadId, patch.queuedMessages)
    invalidateThreadSnapshot(activeThreadId)
  }
  const queuedId = queued?.id ?? `q-${clientRequestId}`
  const finishAdmission = beginQueueAdmission(queuedId)
  try {
    const channel = initialState.route === 'claw' ? activeClawChannel(initialState) : null
    await ensureRuntimeProviderForSend({
      providerId: channel ? undefined : composerProviderId,
      model: composerModel
    })
    const settings = await rendererRuntimeClient.getSettings()
    // Preparation may outlive the pet/paper target. No request has been sent yet.
    if (input.submissionGuard?.() === false) return false
    const termReference = queued?.termReference ?? overrides?.termReference
    const runtimeText = runtimePromptForSurface({
      channel,
      requestedAgentSurface,
      writeContext,
      settings,
      prompt: trimmedText
    })
    const checkpointRequestId = (queued?.paperContext ?? overrides?.paperContext) ? undefined : startWorkspaceCheckpointSnapshot({
      settings,
      threads: initialState.threads,
      activeThreadId,
      fallbackWorkspaceRoot: currentCodeWorkspaceRoot(get(), settings)
    })
    const sendOptions = {
      clientRequestId,
      ...executionSnapshotOverrides({
        guiCodeLearning: queued?.guiCodeLearning ?? overrides?.guiCodeLearning,
        approvalPolicy: queued?.approvalPolicy ?? overrides?.approvalPolicy,
        sandboxMode: queued?.sandboxMode ?? overrides?.sandboxMode,
        approvalReviewer: queued?.approvalReviewer ?? overrides?.approvalReviewer
      }),
      ...(mode ? { mode } : {}),
      orchestration,
      agentSurface: requestedAgentSurface ??
        (writeContext || initialState.route === 'write'
          ? 'write' as const
          : queued?.guiDesignMode || initialState.route === 'design' ? 'design' as const : 'code' as const),
      ...(composerModel ? { model: composerModel } : {}),
      ...(!channel && composerProviderId ? { providerId: composerProviderId } : {}),
      ...(!channel && composerAccountId ? { accountId: composerAccountId } : {}),
      ...(composerHarnessId ? { harnessId: composerHarnessId } : {}),
      ...(composerCredentialMode
        ? { credentialMode: composerCredentialMode as 'native-login' | 'provider' | 'kun-gateway' }
        : {}),
      ...(composerGatewayBinding ? { gatewayBinding: composerGatewayBinding } : {}),
      ...(reasoningEffort ? { reasoningEffort } : {}),
      ...(!channel && serviceTier ? { serviceTier } : {}),
      ...(subagentResume ? { subagentResume } : {}),
      ...(messageSource ? { messageSource } : {}),
      ...(displayText ? { displayText } : {}),
      ...((queued?.guiPlan ?? overrides?.guiPlan) ? { guiPlan: queued?.guiPlan ?? overrides?.guiPlan } : {}),
      ...(designProfile ? { designProfile } : {}),
      ...(designDocumentTarget ? { designDocumentTarget } : {}),
      ...(designImagePlacementTarget ? { designImagePlacementTarget } : {}),
      ...(writeContext ? { writeContext: toWriteTurnContext(writeContext) } : {}),
      ...((queued?.paperContext ?? overrides?.paperContext) ? { paperContext: queued?.paperContext ?? overrides?.paperContext } : {}),
      ...(persona ? { persona } : {}),
      ...((queued?.guiDesignArtifact ?? overrides?.guiDesignArtifact)
        ? { guiDesignArtifact: queued?.guiDesignArtifact ?? overrides?.guiDesignArtifact }
        : {}),
      ...(attachmentIds?.length ? { attachmentIds: [...attachmentIds] } : {}),
      ...(checkpointRequestId ? { workspaceCheckpointRequestId: checkpointRequestId } : {}),
      ...(fileReferences?.length ? { fileReferences } : {}),
      ...(composerContexts.length ? { composerContexts } : {}),
      ...(ackNoticeIds?.length ? { ackNoticeIds } : {}),
      ...((queued?.planBuild ?? overrides?.planBuild) ? { planBuild: true } : {}),
      ...(scheduledFor ? { scheduledFor } : {}),
      ...(scheduledFor && scheduleTimeZone ? { scheduleTimeZone } : {}),
      ...(scheduledFor && scheduleMissedPolicy ? { scheduleMissedPolicy } : {})
    }
    const queuedRow = pendingQueuedMessage({
      ...queued,
      ...executionSnapshotOverrides(sendOptions),
      id: queuedId,
      text: trimmedText,
      ...(termReference ? { termReference } : {}),
      clientRequestId,
      ...(composerContexts.length ? { composerContexts } : {}),
      ...(ackNoticeIds?.length ? { ackNoticeIds } : {}),
      ...(fileReferences?.length ? { fileReferences } : {}),
      ...(attachmentIds?.length ? { attachmentIds: [...attachmentIds] } : {}),
      ...(attachments?.length ? { attachments: [...attachments] } : {}),
      ...(designProfile ? { designProfile } : {}),
      ...(designDocumentTarget ? { designDocumentTarget } : {}),
      ...(designImagePlacementTarget ? { designImagePlacementTarget } : {}),
      ...(writeContext ? { writeContext } : {}),
      ...((queued?.paperContext ?? overrides?.paperContext) ? { paperContext: queued?.paperContext ?? overrides?.paperContext } : {}),
      ...((queued?.guiPlan ?? overrides?.guiPlan) ? { guiPlan: queued?.guiPlan ?? overrides?.guiPlan } : {}),
      ...(displayText ? { displayText } : {}),
      ...(mode ? { mode } : {}),
      orchestration,
      agentSurface: sendOptions.agentSurface,
      ...(composerProviderId ? { providerId: composerProviderId } : {}),
      ...(composerAccountId ? { accountId: composerAccountId } : {}),
      ...(composerHarnessId ? { harnessId: composerHarnessId } : {}),
      ...(composerCredentialMode ? { credentialMode: composerCredentialMode } : {}),
      ...(composerGatewayBinding ? { gatewayBinding: structuredClone(composerGatewayBinding) } : {}),
      ...(reasoningEffort ? { reasoningEffort } : {}),
      ...(serviceTier ? { serviceTier } : {}),
      ...(subagentResume ? { subagentResume } : {}),
      ...(messageSource ? { messageSource } : {}),
      ...(persona ? { persona } : {}),
      ...(composerModel ? { model: composerModel } : {}),
      ...(userModelChip ? { modelLabel: userModelChip } : {}),
      ...((queued?.planBuild ?? overrides?.planBuild) ? { planBuild: true } : {}),
      ...(scheduledFor ? { scheduledFor } : {}),
      ...(scheduledFor && scheduleTimeZone ? { scheduleTimeZone } : {}),
      ...(scheduledFor && scheduleMissedPolicy ? { scheduleMissedPolicy } : {})
    })
    // Persist a `starting` row before admission so a crash between the runtime
    // accepting the turn and the local state update cannot silently drop a
    // queued turn. The idempotent clientRequestId keeps any later retry safe.
    if (input.submissionGuard?.() === false) return false
    const startingRow = { ...queuedRow, deliveryState: 'starting' as const }
    set((s) => {
      const existingIndex = s.queuedMessages.findIndex((message) =>
        message.id === startingRow.id ||
        Boolean(startingRow.clientRequestId && message.clientRequestId === startingRow.clientRequestId)
      )
      const queuedMessages = existingIndex < 0
        ? [...s.queuedMessages, startingRow]
        : s.queuedMessages.map((message, index) => index === existingIndex
            ? { ...message, ...startingRow, id: message.id }
            : message)
      return {
        queuedMessages,
        ...consumedComposerContextPatch(s, composerContexts, overrides),
        error: null
      }
    })
    if (get().activeThreadId === activeThreadId) input.persistActiveQueuedMessages()

    // Admission may retry after the user has disabled learning or edited this term.
    const termRoot = termReference && !channel && !writeContext && !messageSource && sendOptions.agentSurface !== 'write'
      ? initialState.threads.find(thread => thread.id === activeThreadId)?.workspace || initialState.workspaceRoot
      : ''
    const accepted = await confirmQueueAdmission({
      provider: p, threadId: activeThreadId, clientRequestId,
      send: () => p.sendUserMessage(activeThreadId, withTermReference(runtimeText, termReference, termRoot, displayText ?? trimmedText), {
        ...sendOptions,
        enqueueIfBusy: true
      })
    })
    // Update the already-persisted starting row to in_flight with the
    // runtime-admitted turn identity.
    noteWorkSubmissionOutcome(clientRequestId, 'accepted')
    bindWorkAnalyticsTurn(clientRequestId, activeThreadId, accepted.turnId)
    set((s) => {
      const existingIndex = s.queuedMessages.findIndex((message) =>
        message.id === queuedRow.id ||
        Boolean(queuedRow.clientRequestId && message.clientRequestId === queuedRow.clientRequestId)
      )
      const queueIsPaused = !scheduledFor && !s.busy && s.queuedMessages.some((message, index) =>
        index !== existingIndex &&
        !message.scheduledFor &&
        message.deliveryState === 'paused' &&
        Boolean(message.clientRequestId || message.deliveryTurnId)
      )
      const admittedScheduledFor = accepted.scheduledFor ?? scheduledFor
      const admittedRow = {
        ...queuedRow,
        deliveryState: (accepted.status === 'queued' && queueIsPaused ? 'paused' : 'in_flight') as 'paused' | 'in_flight',
        deliveryTurnId: accepted.turnId,
        deliveryUserMessageItemId: accepted.userMessageItemId ?? queuedRow.id,
        ...(admittedScheduledFor ? { scheduledFor: admittedScheduledFor } : {}),
        ...(admittedScheduledFor && (accepted.scheduleTimeZone ?? scheduleTimeZone)
          ? { scheduleTimeZone: accepted.scheduleTimeZone ?? scheduleTimeZone }
          : {}),
        ...(admittedScheduledFor && (accepted.scheduleMissedPolicy ?? scheduleMissedPolicy)
          ? { scheduleMissedPolicy: accepted.scheduleMissedPolicy ?? scheduleMissedPolicy }
          : {})
      }
      const queuedMessages = accepted.retired || (accepted.status !== 'queued' &&
        (s.currentTurnId === accepted.turnId ||
        s.blocks.some((block) => block.kind === 'user' && block.id === accepted.userMessageItemId)))
        ? s.queuedMessages.filter((row) => row.id !== queuedRow.id)
        : existingIndex < 0
        ? [...s.queuedMessages, admittedRow]
        : s.queuedMessages.map((message, index) => index === existingIndex
            ? { ...message, ...admittedRow, id: message.id }
            : message)
      return {
        queuedMessages,
        ...consumedComposerContextPatch(s, composerContexts, overrides),
        error: null
      }
    })
    if (get().activeThreadId === activeThreadId) input.persistActiveQueuedMessages()
    if (accepted.userMessageItemId && userModelChip) {
      rememberTurnModel(activeThreadId, accepted.userMessageItemId, userModelChip)
    }
    if (channel && typeof window.kunGui?.mirrorClawChannelMessage === 'function') {
      const mirrored = await window.kunGui
        .mirrorClawChannelMessage(activeThreadId, trimmedText, 'user')
        .catch(() => ({ ok: false as const }))
      if (mirrored.ok) {
        rememberPendingClawFeishuMirror(accepted.turnId, {
          threadId: activeThreadId,
          userBlockId: accepted.userMessageItemId ?? queuedRow.id,
          userText: trimmedText
        })
      }
    }
    if (accepted.status !== 'queued' && get().activeThreadId === activeThreadId) {
      await get().recoverActiveTurn?.({ forceTimeline: true })
    }
    return true
  } catch (error) {
    noteWorkSubmissionOutcome(clientRequestId, turnAdmissionOutcomeMayBeUnknown(error) ? 'unknown' : 'failed')
    const view = describeRuntimeError(error)
    // Do not fall back to a normal send or use another active turn as an
    // acknowledgement. Retain the exact request for an explicit retry.
    set((s) => ({
      queuedMessages: s.queuedMessages.map((row) => row.id === queuedId || row.clientRequestId === clientRequestId
        ? { ...row, deliveryState: 'failed' as const, errorCode: view.code, errorMessage: view.message } : row),
      error: view.message
    }))
    if (get().activeThreadId === activeThreadId) input.persistActiveQueuedMessages()
    return false
  } finally { finishAdmission() }
}
