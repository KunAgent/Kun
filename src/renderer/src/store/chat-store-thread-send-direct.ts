import { quotaAdmission } from './quota-handoff-events'
import { rememberSubmittedComposerRoute } from './chat-store-submitted-route'
import { bindWorkAnalyticsTurn, noteWorkSubmissionOutcome } from '../product-analytics/work'
import { rendererRuntimeClient } from '../agent/runtime-client'
import i18n from '../i18n'
import { describeRuntimeError, formatRuntimeError, getRuntimeErrorCode } from '../lib/format-runtime-error'
import { currentCodeWorkspaceRoot } from './chat-store-current-workspace'
import { queuedMessagesForThread, saveQueuedMessagesForThread } from './queued-message-persistence'
import { withTermReference } from '../term-learning/term-reference'
import { runtimePromptForSurface } from './chat-store-send-prompt'
import { currentTurnStartGeneration } from './turn-start-fence'
import {
  activeClawChannel,
  readThreadComposerSelection,
  rememberCodeWorkspaceRoots,
  rememberTurnModel
} from './chat-store-helpers'
import { reconcileOptimisticUserBlock } from './chat-store-runtime-helpers'
import { prepareAdeThreadWorktree } from './chat-store-thread-send-worktree'
import { clearBusyWatchdog, resetBusyRecoveryAttempts } from './chat-store-schedulers'
import {
  armBusyWatchdog,
  buildThreadEventSink,
  looksLikeActiveTurnError,
  rememberPendingClawFeishuMirror,
  runtimeStreamRecoveringMessage,
  shouldOpenSettingsForError
} from './chat-store-runtime'
import { ensureRuntimeProviderForSend, subscribeThreadEventsWithRecovery } from './chat-store-thread-action-helpers'
import { settleAcceptedTurnAfterNavigation } from './chat-store-thread-send-navigation'
import { invalidateThreadSnapshot } from './thread-snapshot-cache'
import { useTopicBriefStore } from '../topic-brief/topic-brief-store'
import { startWorkspaceCheckpointSnapshot } from './chat-store-thread-send-checkpoint'
import { mergeThreadDesignProfile } from '../design/design-locked-profile'
import {
  executionSnapshotOverrides,
  capturePreSendSnapshot,
  failQueuedSubmission,
  localConversationErrorBlock,
  preSendSnapshotPatch,
  resetQueuedSubmission,
  resetUnknownOutcomeAttempts,
  scheduleUnknownOutcomeRetry,
  startingQueuedSubmission,
  settleRuntimeTurnAdmission,
  validateRuntimeTurnAdmission,
  turnAdmissionOutcomeMayBeUnknown,
  upsertQueuedSubmission,
  consumedComposerContextPatch
} from './chat-store-thread-actions-support'
import type { PreparedThreadSend } from './chat-store-thread-send-direct-types'
import { emptyLiveProjection } from './chat-store-live-projection'
import { adeDraftStillCurrent, cancelStaleAdeDraftSend, validateAdeDraftWorkspace } from './chat-store-ade-send-snapshot'
import { createNewSendThread, reusableThreadForSend, shouldRenameReusedSendThread } from './chat-store-thread-send-create'
import { adoptBlankComposerDraft } from './composer-drafts'
import { bindDraftComposerSpeed } from './thread-composer-speed'
import {
  isAdeProjectDefaultsStaleError,
  requestAdeProjectDefaultsRefresh
} from '../lib/ade-project-defaults-refresh'
/**
 * A queued message freezes the model captured when it was enqueued. Draining
 * that queue after the user already switched models must not write the stale
 * capture back over the newer explicit user selection; only the user's own
 * picker actions (or a non-queued send of the current selection) update it.
 */
function queuedModelWouldOverwriteUserSelection(
  queued: PreparedThreadSend['queued'],
  threadId: string,
  sendingModel: string
): boolean {
  if (!queued?.model?.trim()) return false
  const stored = readThreadComposerSelection(threadId)
  return stored?.source === 'user' &&
    stored.model.trim().toLowerCase() !== sendingModel.trim().toLowerCase()
}

export async function performPreparedThreadSend(input: PreparedThreadSend): Promise<boolean> {
  let {
    activeThreadId,
    shouldRenameThreadAfterSend
  } = input
  const {
    context, adeDraft,
    runtime,
    provider: p,
    trimmedText,
    mode,
    overrides,
    queued,
    clientRequestId,
    requestedAgentSurface,
    designProfile,
    designDocumentTarget,
    designImagePlacementTarget,
    messageSource,
    expectedThreadStillActive,
    writeContext,
    now,
    userBlockId,
    attachmentIds,
    attachments,
    fileReferences,
    composerContexts,
    ackNoticeIds,
    displayText,
    userDisplayText,
    generatedTitle,
    shouldAutoRenameForRoute,
    composerModel,
    composerProviderId,
    composerAccountId,
    composerHarnessId,
    composerCredentialMode,
    composerGatewayBinding,
    reasoningEffort,
    serviceTier,
    guiDesignCanvas, guiExcalidrawCanvas,
    guiDesignMode,
    persona,
    orchestration,
    userModelChip,
    submittedMessageForQueue
  } = input
  const { set, get, sseAbortRef } = context
  if (!activeThreadId && get().route === 'ade' && !adeDraft) return false
    const previous = capturePreSendSnapshot(get())
    resetBusyRecoveryAttempts()
    // Fence stale detail hydration before publishing the optimistic turn.
    runtime.fenceThreadMutation(previous.activeThreadId ?? undefined)
    set((s) => ({
      busy: true,
      busyUnconfirmed: false,
      blocks: [
        ...s.blocks,
        {
          kind: 'user' as const,
          id: userBlockId,
          createdAt: new Date(now).toISOString(),
          text: displayText,
          ...(userModelChip ? { modelLabel: userModelChip } : {}),
          ...((requestedAgentSurface || writeContext || guiDesignMode) || mode || userDisplayText || messageSource || guiDesignCanvas || guiExcalidrawCanvas || designProfile || designDocumentTarget || designImagePlacementTarget || attachmentIds.length || attachments.length || fileReferences.length || composerContexts.length
            ? {
                meta: {
                  agentSurface: requestedAgentSurface ??
                    (writeContext ? 'write' : guiDesignMode ? 'design' : 'code'),
                  ...(mode === 'agent' || mode === 'plan' ? { mode } : {}),
                  ...(userDisplayText ? { displayText: userDisplayText } : {}),
                  ...(messageSource ? { messageSource } : {}),
                  ...(guiDesignCanvas ? { guiDesignCanvas: true } : guiExcalidrawCanvas ? { guiExcalidrawCanvas: true } : {}),
                  ...(guiDesignMode ? { guiDesignMode: true } : {}),
                  ...(designProfile ? { designProfile } : {}),
                  ...(designDocumentTarget ? { designDocumentTarget } : {}),
                  ...(designImagePlacementTarget ? { designImagePlacementTarget } : {}),
                  ...(attachmentIds.length ? { attachmentIds } : {}),
                  ...(attachments.length ? { attachments } : {}),
                  ...(fileReferences.length ? { fileReferences } : {}),
                  ...(composerContexts.length ? { composerContexts } : {})
                }
              }
            : {})
        }
      ],
      ...emptyLiveProjection(s.lastSeq),
      error: null,
      currentTurnOrchestration: orchestration,
      currentTurnUserId: userBlockId,
      turnStartedAtByUserId: { ...s.turnStartedAtByUserId, [userBlockId]: now },
      queuedMessages: queued
        ? s.queuedMessages.map((message) => message.id === queued.id
            ? { ...message, deliveryState: 'starting' as const }
            : message)
        : s.queuedMessages
    }))
    if (queued) runtime.persistActiveQueuedMessages()
    if (!activeThreadId) {
      try {
        const settings = await rendererRuntimeClient.getSettings()
        const workspaceRoot = adeDraft ? adeDraft.workspaceRoot : currentCodeWorkspaceRoot(get(), settings)
        if (adeDraft && !adeDraftStillCurrent(get(), adeDraft)) {
          return cancelStaleAdeDraftSend(context, previous, userBlockId, runtime.persistActiveQueuedMessages)
        }
        if (!workspaceRoot) {
          if (get().activeThreadId === previous.activeThreadId && get().currentTurnUserId === userBlockId) {
            set({
              ...preSendSnapshotPatch(previous),
              error: i18n.t('common:workspaceRequiredToCreateThread')
            })
            runtime.persistActiveQueuedMessages()
          }
          return false
        }
        if (adeDraft && !(await validateAdeDraftWorkspace(
          workspaceRoot, adeDraft, Boolean(p.createTaskWorkspace), () => adeDraftStillCurrent(get(), adeDraft)
        ))) {
          return cancelStaleAdeDraftSend(context, previous, userBlockId, runtime.persistActiveQueuedMessages)
        }
        const reusableThreadId = await reusableThreadForSend(input, workspaceRoot)
        shouldRenameThreadAfterSend = shouldRenameReusedSendThread(
          get().threads, reusableThreadId, shouldAutoRenameForRoute
        )
        const adeSend = Boolean(adeDraft)
        const createdThread = reusableThreadId == null
          ? await createNewSendThread(p, input, workspaceRoot, adeSend)
          : null
        if (adeDraft && !adeDraftStillCurrent(get(), adeDraft)) {
          if (createdThread) void get().refreshAdeThreads()
          return cancelStaleAdeDraftSend(context, previous, userBlockId, runtime.persistActiveQueuedMessages)
        }
        const threadId = reusableThreadId ?? createdThread?.id ?? null
        if (!threadId) {
          throw new Error('Failed to resolve target thread id.')
        }
        activeThreadId = threadId
        await useTopicBriefStore.getState().applyDraftAutopilotToCreatedThread(threadId, displayText)
        if (composerModel && !queuedModelWouldOverwriteUserSelection(queued, threadId, composerModel)) {
          rememberSubmittedComposerRoute(threadId, input)
        }
        if (get().activeThreadId !== previous.activeThreadId || get().currentTurnUserId !== userBlockId) {
          if (createdThread) {
            set((s) => ({
              threads: !s.threads.some((thread) => thread.id === createdThread.id)
                ? [createdThread, ...s.threads]
                : s.threads,
              adeThreads: adeSend && !(s.adeThreads ?? []).some((thread) => thread.id === createdThread.id)
                ? [createdThread, ...(s.adeThreads ?? [])]
                : (s.adeThreads ?? [])
            }))
            void get().refreshThreads()
            if (adeSend) void get().refreshAdeThreads?.()
          }
          return false
        }
        // Keep follow-up text and pending uploads typed during first-turn creation.
        const speed = bindDraftComposerSpeed(threadId, get())
        adoptBlankComposerDraft(get(), threadId)
        set((s) => ({
          activeThreadId: threadId,
          ...speed,
          composerCollaborationEnabled: false,
          ...(adeSend ? { adeDraftOpen: false } : {}),
          // Freshly created threads are always primary — clear any side-session
          // relation carried over from the previously active thread.
          activeThreadRelation: 'primary',
          activeThreadParentId: null,
          codeWorkspaceRoots: rememberCodeWorkspaceRoots(s.codeWorkspaceRoots, [workspaceRoot, createdThread?.workspace]),
          lastSeq: 0,
          inspectorSelectedId: null,
          threads:
            createdThread && !s.threads.some((thread) => thread.id === createdThread.id)
              ? [createdThread, ...s.threads]
              : s.threads,
          adeThreads:
            createdThread && adeSend && !(s.adeThreads ?? []).some((thread) => thread.id === createdThread.id)
              ? [createdThread, ...(s.adeThreads ?? [])]
              : (s.adeThreads ?? [])
        }))
        void get().refreshThreads()
        // New-session worktree isolation: start async prep, subscribe for the
        // ready event, and park this submission in the local queue.
        if (adeDraft?.isolation === 'worktree' && createdThread) {
          await prepareAdeThreadWorktree({
            provider: p,
            threadId,
            workspaceRoot,
            startFrom: adeDraft.startFrom,
            context,
            submittedMessageForQueue,
            persistActiveQueuedMessages: runtime.persistActiveQueuedMessages
          })
          return true
        }
      } catch (e) {
        if (input.codeProjectRoute && isAdeProjectDefaultsStaleError(e)) {
          requestAdeProjectDefaultsRefresh(input.codeProjectRoute.workspaceRoot)
        }
        if (adeDraft && !adeDraftStillCurrent(get(), adeDraft)) {
          return cancelStaleAdeDraftSend(context, previous, userBlockId, runtime.persistActiveQueuedMessages)
        }
        void window.kunGui.logError('create-thread', 'Failed to create thread', {
          message: e instanceof Error ? e.message : String(e)
        }).catch(() => undefined)
        if (get().activeThreadId === previous.activeThreadId && get().currentTurnUserId === userBlockId) {
          set({
            ...preSendSnapshotPatch(previous),
            error: formatRuntimeError(e),
            ...(shouldOpenSettingsForError(e)
              ? { route: 'settings' as const, settingsSection: 'agents' as const }
              : {})
          })
          runtime.persistActiveQueuedMessages()
        }
        return false
      }
    }
    let acceptedUserMessageItemId: string | null = null
    const ownsActiveTurn = (): boolean => {
      const state = get()
      return state.activeThreadId === activeThreadId && (
        state.currentTurnUserId === userBlockId ||
        (acceptedUserMessageItemId !== null && state.currentTurnUserId === acceptedUserMessageItemId)
      )
    }
    const latestQueuedMessages = (): typeof previous.queuedMessages => {
      const state = get()
      return state.activeThreadId === activeThreadId
        ? state.queuedMessages
        : queuedMessagesForThread(activeThreadId)
    }
    const persistQueueForThread = (
      transform: (current: typeof previous.queuedMessages) => typeof previous.queuedMessages
    ): void => {
      if (get().activeThreadId === activeThreadId) {
        set((state) => ({ queuedMessages: transform(state.queuedMessages) }))
        runtime.persistActiveQueuedMessages()
      } else {
        saveQueuedMessagesForThread(activeThreadId, transform(queuedMessagesForThread(activeThreadId)))
      }
    }
    if (ownsActiveTurn()) {
      sseAbortRef.current?.abort()
      sseAbortRef.current = null
      clearBusyWatchdog()
    }
    let quotaPosted = false
    let runtimeTurnAccepted = false
    let acceptedTurnId: string | null = null
    let seqAtSend = 0
    let sendGeneration = currentTurnStartGeneration()
    try {
      seqAtSend = get().activeThreadId === activeThreadId
        ? get().lastSeq
        : previous.liveProjection.liveDeltaSeqFloor
      const channel = get().route === 'claw' ? activeClawChannel(get()) : null
      if (
        !channel &&
        composerModel &&
        !queuedModelWouldOverwriteUserSelection(queued, activeThreadId, composerModel)
      ) {
        rememberSubmittedComposerRoute(activeThreadId, input)
      }
      await ensureRuntimeProviderForSend({
        providerId: channel ? undefined : composerProviderId,
        model: composerModel
      })
      const settings = await rendererRuntimeClient.getSettings()
      const paperContext = queued?.paperContext ?? overrides?.paperContext
      const workspaceCheckpointRequestId = paperContext ? undefined : startWorkspaceCheckpointSnapshot({
        settings,
        threads: get().threads,
        activeThreadId,
        fallbackWorkspaceRoot: currentCodeWorkspaceRoot(get(), settings)
      })
      const termReference = queued?.termReference ?? overrides?.termReference
      const runtimeText = overrides?.quotaContinuation?.summaryOnly ? trimmedText : runtimePromptForSurface({
        channel,
        requestedAgentSurface,
        writeContext,
        settings,
        prompt: trimmedText
      })
      const runtimeDisplayText = channel ? displayText : (userDisplayText ?? trimmedText)
      if (submittedMessageForQueue.waitForRuntimeAdmission) {
        await validateRuntimeTurnAdmission(clientRequestId, submittedMessageForQueue,
          get().threads.find(thread => thread.id === activeThreadId)?.workspace)
      }
      if (!expectedThreadStillActive() || (overrides?.quotaContinuation && !ownsActiveTurn())) {
        if (ownsActiveTurn()) {
          set({
            ...preSendSnapshotPatch(previous),
            queuedMessages: get().queuedMessages,
            error: overrides?.quotaContinuation ? null : i18n.t('common:designThreadChangedBeforeSend')
          })
          runtime.persistActiveQueuedMessages()
        } else if (!overrides?.quotaContinuation) {
          set({ error: i18n.t('common:designThreadChangedBeforeSend') })
        }
        return false
      }
      // Persist the idempotency key before the POST. If the runtime accepts the
      // turn but the response is lost (or the app exits), recovery retries the
      // exact same admission instead of creating a duplicate turn. A quota
      // continuation is deliberately live-only: never replay after navigation.
      if (!overrides?.quotaContinuation) saveQueuedMessagesForThread(
        activeThreadId,
        startingQueuedSubmission(
          latestQueuedMessages(),
          submittedMessageForQueue
        )
      )
      sendGeneration = currentTurnStartGeneration()
      const termRoot = termReference && !channel && !writeContext && !messageSource && requestedAgentSurface !== 'write'
        ? get().threads.find(thread => thread.id === activeThreadId)?.workspace || get().workspaceRoot
        : ''
      const outboundText = withTermReference(runtimeText, termReference, termRoot, displayText ?? trimmedText)
      quotaPosted = Boolean(overrides?.quotaContinuation)
      const {
        turnId,
        userMessageItemId,
        threadAgentSurface: acceptedThreadAgentSurface,
        designProfile: acceptedDesignProfile
      } = await p.sendUserMessage(activeThreadId, outboundText, {
        clientRequestId,
        ...(overrides?.quotaContinuation ? {
          expectedLatestTurnId: overrides.quotaContinuation.expectedLatestTurnId,
          ...(overrides.quotaContinuation.lease ? { quotaLease: overrides.quotaContinuation.lease } : {}),
          submissionGuard: () => currentTurnStartGeneration() === sendGeneration && ownsActiveTurn() && expectedThreadStillActive(),
          ...(overrides.quotaContinuation.summaryOnly ? { inheritHarnessPreferences: false } : {})
        } : {}),
        ...(paperContext ? { paperContext } : {}),
        mode,
        orchestration,
        agentSurface: requestedAgentSurface ??
          (writeContext || get().route === 'write' ? 'write' : guiDesignMode || get().route === 'design' ? 'design' : 'code'),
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
        ...((queued?.subagentResume ?? overrides?.subagentResume) ? { subagentResume: queued?.subagentResume ?? overrides?.subagentResume } : {}),
        ...(messageSource ? { messageSource } : {}),
        ...(runtimeDisplayText ? { displayText: runtimeDisplayText } : {}),
        ...((queued?.guiPlan ?? overrides?.guiPlan) ? { guiPlan: queued?.guiPlan ?? overrides?.guiPlan } : {}),
        ...(guiDesignCanvas ? { guiDesignCanvas: true } : guiExcalidrawCanvas ? { guiExcalidrawCanvas: true } : {}),
        ...(guiDesignMode ? { guiDesignMode: true } : {}),
        ...(designProfile ? { designProfile } : {}),
        ...(designDocumentTarget ? { designDocumentTarget } : {}),
        ...(designImagePlacementTarget ? { designImagePlacementTarget } : {}),
        ...(persona ? { persona } : {}),
        ...executionSnapshotOverrides(submittedMessageForQueue),
        ...((queued?.guiDesignArtifact ?? overrides?.guiDesignArtifact)
          ? { guiDesignArtifact: queued?.guiDesignArtifact ?? overrides?.guiDesignArtifact }
          : {}),
        ...(attachmentIds.length ? { attachmentIds } : {}),
        ...(workspaceCheckpointRequestId ? { workspaceCheckpointRequestId } : {}),
        ...(fileReferences.length ? { fileReferences } : {}),
        ...(composerContexts.length ? { composerContexts } : {}),
        ...(ackNoticeIds?.length ? { ackNoticeIds } : {}),
        ...((queued?.planBuild ?? overrides?.planBuild) ? { planBuild: true } : {})
      })
      runtimeTurnAccepted = true
      acceptedTurnId = turnId
      if (userMessageItemId) acceptedUserMessageItemId = userMessageItemId
      noteWorkSubmissionOutcome(clientRequestId, 'accepted')
      bindWorkAnalyticsTurn(clientRequestId, activeThreadId, turnId)
      if (submittedMessageForQueue.waitForRuntimeAdmission) settleRuntimeTurnAdmission(clientRequestId, true)
      if (currentTurnStartGeneration() !== sendGeneration) {
        // A stop can race with admission; do not revive its projection.
        try { await p.interruptTurn(activeThreadId, turnId, { discard: false }) } catch (error) {
          console.warn('[kun-gui] failed to interrupt a turn accepted after stop:', error)
        } finally {
          set((state) => state.activeThreadId === activeThreadId && (
            state.currentTurnUserId === userBlockId ||
            (acceptedUserMessageItemId !== null && state.currentTurnUserId === acceptedUserMessageItemId) ||
            state.currentTurnUserId === null
          ) ? { busy: false, busyUnconfirmed: false } : {})
          void get().refreshThreads()
        }
        return true
      }
      set((state) => ({
        threads: state.threads.map((thread) => thread.id === activeThreadId
          ? {
              ...thread,
              latestTurnId: turnId,
              latestTurnStatus: 'running',
              ...(acceptedThreadAgentSurface
                ? { agentSurface: acceptedThreadAgentSurface }
                : {}),
              ...(acceptedDesignProfile ? { designProfile: acceptedDesignProfile } : {})
            }
          : thread)
      }))
      if (!ownsActiveTurn()) {
        const currentQueued = latestQueuedMessages()
        const baseQueued = queued
          ? currentQueued
          : currentQueued.filter((message) => message.id !== submittedMessageForQueue.id)
        settleAcceptedTurnAfterNavigation({
          threadId: activeThreadId,
          turnId,
          ...(userMessageItemId ? { userMessageItemId } : {}),
          ...(userModelChip ? { modelLabel: userModelChip } : {}),
          queued,
          previousQueuedMessages: baseQueued
        })
        if (get().activeThreadId === activeThreadId) {
          set({ queuedMessages: queuedMessagesForThread(activeThreadId) })
        }
        void get().refreshThreads()
        return true
      }
      if (!queued) saveQueuedMessagesForThread(activeThreadId, get().queuedMessages)
      if (queued) {
        set((state) => ({
          queuedMessages: state.queuedMessages.map((message) => message.id === queued.id
            ? {
                ...message,
                deliveryState: 'in_flight' as const,
                deliveryTurnId: turnId,
                deliveryUserMessageItemId: userMessageItemId ?? userBlockId
              }
            : message)
        }))
        runtime.persistActiveQueuedMessages()
      }
      if (!queued && composerContexts.length > 0) {
        set((state) => consumedComposerContextPatch(state, composerContexts, overrides))
      }
      // Mirror the composer model selection against the runtime's stable
      // user_message item id so the badge survives page refresh / thread
      // re-selection. The runtime itself doesn't persist per-turn metadata.
      if (userMessageItemId && userModelChip) {
        rememberTurnModel(activeThreadId, userMessageItemId, userModelChip)
      }
      if (userMessageItemId && userMessageItemId !== userBlockId) {
        set((s) => ({
          blocks: reconcileOptimisticUserBlock(
            s.blocks,
            userBlockId,
            userMessageItemId,
            displayText,
            userModelChip
          ).map((block) =>
            block.kind === 'user' && block.id === userMessageItemId
              ? {
                  ...block,
                  turnId
                }
              : block
          ),
          currentTurnUserId: s.currentTurnUserId === userBlockId ? userMessageItemId : s.currentTurnUserId,
          turnStartedAtByUserId: (() => {
            if (s.turnStartedAtByUserId[userBlockId] === undefined) return s.turnStartedAtByUserId
            const next = { ...s.turnStartedAtByUserId, [userMessageItemId]: s.turnStartedAtByUserId[userBlockId] }
            delete next[userBlockId]
            return next
          })(),
          turnDurationByUserId: (() => {
            if (s.turnDurationByUserId[userBlockId] === undefined) return s.turnDurationByUserId
            const next = { ...s.turnDurationByUserId, [userMessageItemId]: s.turnDurationByUserId[userBlockId] }
            delete next[userBlockId]
            return next
          })(),
          turnReasoningFirstAtByUserId: (() => {
            if (s.turnReasoningFirstAtByUserId[userBlockId] === undefined) return s.turnReasoningFirstAtByUserId
            const next = {
              ...s.turnReasoningFirstAtByUserId,
              [userMessageItemId]: s.turnReasoningFirstAtByUserId[userBlockId]
            }
            delete next[userBlockId]
            return next
          })(),
          turnReasoningLastAtByUserId: (() => {
            if (s.turnReasoningLastAtByUserId[userBlockId] === undefined) return s.turnReasoningLastAtByUserId
            const next = {
              ...s.turnReasoningLastAtByUserId,
              [userMessageItemId]: s.turnReasoningLastAtByUserId[userBlockId]
            }
            delete next[userBlockId]
            return next
          })()
        }))
      } else {
        set((s) => ({
          blocks: s.blocks.map((block) =>
            block.kind === 'user' && block.id === userBlockId
              ? { ...block, turnId }
              : block
          )
        }))
      }
      if (channel && typeof window.kunGui?.mirrorClawChannelMessage === 'function') {
        const userMirror = await window.kunGui.mirrorClawChannelMessage(
          activeThreadId,
          trimmedText,
          'user'
        )
        if (userMirror.ok) {
          rememberPendingClawFeishuMirror(turnId, {
            threadId: activeThreadId,
            userBlockId: userMessageItemId ?? userBlockId,
            userText: trimmedText
          })
        }
      }
      if (!ownsActiveTurn()) {
        set((s) => ({
          threads: s.threads.map((thread) => thread.id === activeThreadId
            ? {
                ...thread,
                status: thread.archived ? thread.status : 'running',
                latestTurnId: turnId,
                latestTurnStatus: 'running'
              }
            : thread)
        }))
        invalidateThreadSnapshot(activeThreadId)
        void get().refreshThreads()
        return true
      }
      // Re-baseline the shared delta floor to this send's since_seq right before
      // the sink opens, so a replayed backlog can't re-append text. Subscribe to the
      // turn's event stream BEFORE the cosmetic title rename so a slow/blocked title
      // write never delays the conversation. Project the accepted turn onto the
      // sidebar immediately so a stale summary for the previous turn cannot make
      // this thread look idle or completed while the new turn streams.
      set((s) => ({
        currentTurnId: turnId,
        liveDeltaSeqFloor: seqAtSend,
        threads: s.threads.map((thread) => thread.id === activeThreadId
          ? {
              ...thread,
              status: thread.archived ? thread.status : 'running',
              latestTurnId: turnId,
              latestTurnStatus: 'running'
            }
          : thread)
      }))
      sseAbortRef.current?.abort()
      const ac = new AbortController()
      sseAbortRef.current = ac
      const sink = buildThreadEventSink(set, get, {
        threadId: activeThreadId, signal: ac.signal, sinceSeq: seqAtSend,
        quotaTurn: quotaAdmission(input, activeThreadId, turnId)
      })
      subscribeThreadEventsWithRecovery(p, activeThreadId, seqAtSend, sink, ac.signal, get)
      armBusyWatchdog(set, get)
      if (shouldRenameThreadAfterSend) {
        // Provisional first-message title; the backend LLM titler upgrades it
        // later (fire-and-forget on the runtime). Awaited here only to land the
        // title before refreshThreads re-reads the list — never blocks the stream.
        const renamed = await p.renameThread(activeThreadId, generatedTitle, true).then(() => true).catch(() => {
          /* keep message delivery successful even if auto-title update fails */
          return false
        })
        if (renamed) {
          set((s) => ({
            threads: s.threads.map((thread) =>
              thread.id === activeThreadId ? { ...thread, title: generatedTitle, titleAuto: true } : thread
            )
          }))
        }
      }
      if ((queued?.agentSurface ?? overrides?.agentSurface) === 'design') {
        void get().refreshThreads()
      } else {
        await get().refreshThreads()
      }
      return true
    } catch (e) {
      if (!runtimeTurnAccepted && ownsActiveTurn()) {
        clearBusyWatchdog()
      }
      void window.kunGui.logError('send-message', 'Failed to send message', {
        message: e instanceof Error ? e.message : String(e),
        threadId: activeThreadId
      }).catch(() => undefined)
      if (runtimeTurnAccepted) {
        if (ownsActiveTurn()) {
          const view = describeRuntimeError(e)
          const canAttachStream =
            currentTurnStartGeneration() === sendGeneration &&
            get().busy
          set((state) => ({
            error: view.summary,
            ...(acceptedTurnId && !state.currentTurnId && canAttachStream
              ? { currentTurnId: acceptedTurnId }
              : {}),
            ...(canAttachStream && !sseAbortRef.current
              ? {
                  liveDeltaSeqFloor: seqAtSend,
                  threads: state.threads.map((thread) => thread.id === activeThreadId
                    ? {
                        ...thread,
                        status: thread.archived ? thread.status : 'running',
                        ...(acceptedTurnId ? { latestTurnId: acceptedTurnId } : {}),
                        latestTurnStatus: 'running'
                      }
                    : thread)
                }
              : {})
          }))
          if (canAttachStream && !sseAbortRef.current) {
            const ac = new AbortController()
            sseAbortRef.current = ac
            const sink = buildThreadEventSink(set, get, { threadId: activeThreadId, signal: ac.signal, sinceSeq: seqAtSend })
            subscribeThreadEventsWithRecovery(p, activeThreadId, seqAtSend, sink, ac.signal, get)
            armBusyWatchdog(set, get)
          }
        } else {
          invalidateThreadSnapshot(activeThreadId)
        }
        return false
      }
      const runtimeErrorCode = getRuntimeErrorCode(e)
      const threadBusy = runtimeErrorCode === 'thread_busy' || looksLikeActiveTurnError(e)
      if (overrides?.quotaContinuation) {
        // Local preparation and deterministic rejections never committed. Only
        // an ambiguous POST can have been admitted despite a failed response.
        const unknown = quotaPosted && !threadBusy && turnAdmissionOutcomeMayBeUnknown(e)
        if (unknown) overrides.onQuotaAdmissionUnknown?.()
        noteWorkSubmissionOutcome(clientRequestId, unknown ? 'unknown' : 'failed')
        if (submittedMessageForQueue.waitForRuntimeAdmission) settleRuntimeTurnAdmission(clientRequestId, false)
        if (ownsActiveTurn()) {
          set({ ...preSendSnapshotPatch(previous), queuedMessages: get().queuedMessages })
          if (unknown || threadBusy) await get().recoverActiveTurn()
        } else invalidateThreadSnapshot(activeThreadId)
        return false
      }
      if (threadBusy) {
        if (ownsActiveTurn()) {
          set((state) => ({
            blocks: previous.blocks,
            busy: true,
            busyUnconfirmed: false,
            ...previous.liveProjection,
            currentTurnId: previous.currentTurnId,
            currentTurnOrchestration: previous.currentTurnOrchestration,
            currentTurnUserId: previous.currentTurnUserId,
            turnStartedAtByUserId: previous.turnStartedAtByUserId,
            turnDurationByUserId: previous.turnDurationByUserId,
            turnReasoningFirstAtByUserId: previous.turnReasoningFirstAtByUserId,
            turnReasoningLastAtByUserId: previous.turnReasoningLastAtByUserId,
            queuedMessages: upsertQueuedSubmission(state.queuedMessages, submittedMessageForQueue),
            ...consumedComposerContextPatch(state, composerContexts, overrides),
            threads: state.threads.map((thread) => thread.id === activeThreadId
              ? {
                  ...thread,
                  status: thread.archived ? thread.status : 'running'
                }
              : thread),
            error: i18n.t('common:runtimeThreadBusyQueued'),
            runtimeErrorDetail: null
          }))
          runtime.persistActiveQueuedMessages()
          await get().recoverActiveTurn()
          if (
            get().activeThreadId === activeThreadId &&
            get().busy &&
            (
              get().error === null ||
              get().error === runtimeStreamRecoveringMessage() ||
              get().error === i18n.t('common:runtimeThreadBusyQueued')
            )
          ) {
            set({ error: i18n.t('common:runtimeThreadBusyQueued') })
          }
        } else {
          set((state) => ({
            threads: state.threads.map((thread) => thread.id === activeThreadId
              ? {
                  ...thread,
                  status: thread.archived ? thread.status : 'running'
                }
              : thread)
          }))
          persistQueueForThread((current) => upsertQueuedSubmission(current, submittedMessageForQueue))
          invalidateThreadSnapshot(activeThreadId)
        }
        await get().refreshThreads()
        return true
      }
      if (turnAdmissionOutcomeMayBeUnknown(e)) {
        noteWorkSubmissionOutcome(clientRequestId, 'unknown')
        const view = describeRuntimeError(e)
        if (ownsActiveTurn()) {
          set((state) => ({
            blocks: previous.blocks,
            busy: false,
            busyUnconfirmed: false,
            ...previous.liveProjection,
            currentTurnId: previous.currentTurnId,
            currentTurnOrchestration: previous.currentTurnOrchestration,
            currentTurnUserId: previous.currentTurnUserId,
            queuedMessages: startingQueuedSubmission(state.queuedMessages, submittedMessageForQueue),
            ...consumedComposerContextPatch(state, composerContexts, overrides),
            error: view.summary,
            runtimeErrorDetail: null
          }))
          runtime.persistActiveQueuedMessages()
          const recovered = await get().recoverActiveTurn()
          if (recovered && submittedMessageForQueue.waitForRuntimeAdmission) {
            settleRuntimeTurnAdmission(clientRequestId, true)
          }
          const retryKey = clientRequestId ?? submittedMessageForQueue.id
          if (!recovered && get().activeThreadId === activeThreadId) {
            const scheduled = scheduleUnknownOutcomeRetry(retryKey)
            if (scheduled.retryable) {
              set((state) => ({
                queuedMessages: resetQueuedSubmission(state.queuedMessages, submittedMessageForQueue.id),
                error: view.summary
              }))
              runtime.persistActiveQueuedMessages()
              // Backoff before the next attempt so the drain loop cannot re-drive
              // the identical unknown failure immediately.
              globalThis.setTimeout(() => {
                if (get().activeThreadId === activeThreadId && !get().busy) {
                  void get().drainQueuedMessages()
                }
              }, scheduled.delayMs)
              await get().refreshThreads()
              return false
            }
            set((state) => ({
              queuedMessages: failQueuedSubmission(
                state.queuedMessages,
                submittedMessageForQueue.id,
                view
              ),
              error: view.summary
            }))
            runtime.persistActiveQueuedMessages()
          } else if (!recovered) {
            invalidateThreadSnapshot(activeThreadId)
          } else {
            resetUnknownOutcomeAttempts(retryKey)
          }
        } else {
          persistQueueForThread((current) => startingQueuedSubmission(current, submittedMessageForQueue))
          invalidateThreadSnapshot(activeThreadId)
        }
        await get().refreshThreads()
        return true
      }
      noteWorkSubmissionOutcome(clientRequestId, 'failed')
      const view = describeRuntimeError(e)
      if (submittedMessageForQueue.waitForRuntimeAdmission) settleRuntimeTurnAdmission(clientRequestId, false)
      const failOrDropQueued = (
        current: typeof previous.queuedMessages
      ): typeof previous.queuedMessages => (
        queued
          ? failQueuedSubmission(current, submittedMessageForQueue.id, view)
          : current.filter((message) => message.id !== submittedMessageForQueue.id)
      )
      if (ownsActiveTurn()) {
        set((state) => ({
          blocks: [...state.blocks, localConversationErrorBlock(e, `local_error_${userBlockId}`)],
          error: view.summary,
          busy: false,
          busyUnconfirmed: false,
          ...emptyLiveProjection(state.lastSeq),
          currentTurnId: null,
          currentTurnStartedAtMs: null,
          currentTurnOrchestration: null,
          queuedMessages: failOrDropQueued(state.queuedMessages),
          ...(shouldOpenSettingsForError(e)
            ? { route: 'settings' as const, settingsSection: 'agents' as const }
            : {})
        }))
        runtime.persistActiveQueuedMessages()
      } else {
        persistQueueForThread(failOrDropQueued)
        invalidateThreadSnapshot(activeThreadId)
      }
      if (runtimeErrorCode === 'design_profile_locked' && activeThreadId) {
        try {
          const detail = await p.getThreadDetail(activeThreadId)
          if (detail.designProfile) {
            set((state) => ({
              threads: mergeThreadDesignProfile(state.threads, activeThreadId, detail.designProfile!)
            }))
          }
        } catch {
          // The next Design send still refreshes the lock from Runtime.
        }
      }
      await get().refreshThreads()
      return false
    }
}
