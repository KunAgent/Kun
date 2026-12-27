import { createPaperTurnContext } from '@shared/paper/paper-turn-context'
import { codeDefaultRouteError } from './chat-store-code-default-route'
import { designSubmissionMatchesCodeThread, kunWorkflowSendBlocked } from './chat-store-kun-capability-guard'
import { learningSession } from '../term-learning/learning-preference'
import { getProvider } from '../agent/registry'
import { adeWorkerNoticeSendExtras } from '../agent/ade-notices'
import { rendererRuntimeClient } from '../agent/runtime-client'
import { prepareAssistantMarkdownRenderer } from '../lib/assistant-markdown-loader'
import {
  showWorkspaceMissingDialog,
  workspaceDirectoryExists,
  workspaceMissingError
} from '../lib/workspace-availability'
import i18n from '../i18n'
import { deriveThreadTitleFromPrompt, shouldAutoTitleThread } from '../lib/thread-title'
import { writeConversationResourcePath } from '../paper/paper-mode-actions'
import { normalizeWorkspaceRoot } from '../lib/workspace-path'
import type { ChatState } from './chat-store-types'
import { threadWorkspaceBlocksSend, useTaskWorkspaceStore } from './task-workspace-store'
import { queuedTaskWorkspaceRequirement } from './task-workspace-queue-identity'
import { optimisticUserModelLabel } from './chat-store-helpers'
import { threadHasPendingRuntimeWork } from './chat-store-runtime-helpers'
import { resolveSendWorkspaceRoot } from './chat-store-runtime-notifications'
import {
  mergeTurnComposerContexts,
  routeComposerContexts
} from './chat-store-composer-context-routing'
import {
  activeWriteMessageContextMatches,
  createClientTurnRequestId,
  pendingComposerContexts,
  pendingQueuedMessage,
  upsertQueuedSubmission,
  waitForRuntimeTurnAdmission,
  settleRuntimeTurnAdmission,
  consumedComposerContextPatch,
  type StoreActionContext,
  type ThreadActionRuntime
} from './chat-store-thread-actions-support'
import { performPreparedThreadSend } from './chat-store-thread-send-direct'
import {
  adeDraftStillCurrent,
  captureAdeDraftSendSnapshot,
  captureCodeDraftComposer,
  captureCodeProjectRouteSnapshot
} from './chat-store-ade-send-snapshot'
import { composerSelectionNeedsProvider, resolveDirectSendComposerSelection, sendFollowsComposerAgent } from './chat-store-send-composer-selection'
import { submitToRuntimeQueue } from './chat-store-thread-send-enqueue'
import { applyPromptTagSkillPrefix } from '../lib/prompt-tag-attachment'

export const routeComposerContextsForTests = routeComposerContexts

export async function sendThreadMessage(
  context: StoreActionContext,
  runtime: ThreadActionRuntime,
  text: Parameters<ChatState['sendMessage']>[0],
  mode: Parameters<ChatState['sendMessage']>[1],
  overrides: Parameters<ChatState['sendMessage']>[2]
): Promise<boolean> {
  const { set, get } = context
  const routeError = codeDefaultRouteError(get())
  if (routeError) {
    set({ error: routeError })
    return false
  }
  const adeDraft = captureAdeDraftSendSnapshot(get())
  const codeDraftComposer = captureCodeDraftComposer(get())
  const composerExecutionSettings = { ...(adeDraft?.composer.composerExecutionSettings ?? get().composerExecutionSettings) }
  const codeProjectRoute = captureCodeProjectRouteSnapshot(get())
  const composerCollaborationEnabled = !get().activeThreadId && get().route === 'chat' &&
    get().composerCollaborationEnabled === true
  const composerCollaborationExplicit = !get().activeThreadId && get().route === 'chat' &&
    Boolean(get().composerProjectCollaborationExplicitWorkspaceRoot) &&
    normalizeWorkspaceRoot(get().composerProjectCollaborationExplicitWorkspaceRoot) === normalizeWorkspaceRoot(get().workspaceRoot)
  if (get().route === 'ade' && !get().activeThreadId && !adeDraft) return false
    const trimmedText = text.trim()
    if (!trimmedText) return false
    // The first streaming token usually lands before the lazy Streamdown
    // chunk finishes loading on a cold start. Warm it as soon as the user
    // commits a turn so the fallback plain-text frame is as short as possible.
    void prepareAssistantMarkdownRenderer().catch(() => undefined)
    let queued = overrides?.queued
    const termReference = queued?.termReference ?? overrides?.termReference
    // Keep the execution policy selected at submission for busy and idle sends.
    const snapshotApprovalPolicy = queued?.approvalPolicy ?? overrides?.approvalPolicy ?? composerExecutionSettings.approvalPolicy
    const snapshotSandboxMode = queued?.sandboxMode ?? overrides?.sandboxMode ?? composerExecutionSettings.sandboxMode
    const snapshotApprovalReviewer = queued?.approvalReviewer ?? overrides?.approvalReviewer ?? composerExecutionSettings.approvalReviewer
    const executionSnapshot = {
      guiCodeLearning: queued?.guiCodeLearning ?? overrides?.guiCodeLearning ?? Boolean(learningSession()),
      approvalPolicy: snapshotApprovalPolicy, sandboxMode: snapshotSandboxMode, approvalReviewer: snapshotApprovalReviewer
    }
    let paperContext = queued?.paperContext ?? overrides?.paperContext
    if (paperContext) {
      try {
        paperContext = createPaperTurnContext(paperContext)
        overrides = { ...overrides, paperContext }
        if (queued) queued = { ...queued, paperContext }
      } catch (error) {
        set({ error: error instanceof Error ? error.message : 'Invalid paper context' }); return false
      }
    }
    const clientRequestId = queued?.clientRequestId?.trim() ||
      overrides?.clientRequestId?.trim() ||
      createClientTurnRequestId()
    const shouldWaitForRuntimeAdmission =
      (queued?.waitForRuntimeAdmission ?? overrides?.waitForRuntimeAdmission) === true
    const expectedThreadId = (queued?.expectedThreadId ?? overrides?.expectedThreadId ?? '').trim()
    const requestedAgentSurface = queued?.agentSurface ?? overrides?.agentSurface
    const designProfile = requestedAgentSurface === 'code'
      ? undefined
      : queued?.designProfile ?? overrides?.designProfile
    const designDocumentTarget = requestedAgentSurface === 'code'
      ? undefined
      : queued?.designDocumentTarget ?? overrides?.designDocumentTarget
    const designImagePlacementTarget = queued?.designImagePlacementTarget ?? overrides?.designImagePlacementTarget
    const messageSource = queued?.messageSource ?? overrides?.messageSource
    const persona = paperContext ? '' : resolveTurnPersona(
      get().composerPersonaEnabled,
      queued?.persona,
      overrides?.persona,
      requestedAgentSurface === 'write' || Boolean(queued?.writeContext ?? overrides?.writeContext)
    )
    const expectedThreadStillActive = (): boolean => Boolean(
      (!overrides?.submissionGuard || overrides.submissionGuard()) &&
      (!expectedThreadId ||
        (get().activeThreadId === expectedThreadId &&
          (requestedAgentSurface !== 'design' ||
            (get().route === 'chat' && designSubmissionMatchesCodeThread(
              get().threads.find((thread) => thread.id === expectedThreadId) ?? null,
              designProfile,
              designDocumentTarget
            )))))
    )
    let writeContext = queued?.writeContext ?? overrides?.writeContext
    const scopedWriteThread = !writeContext && requestedAgentSurface === 'write' && expectedThreadId
      ? get().threads.find((thread) => thread.id === expectedThreadId && thread.agentSurface === 'write') ?? null : null
    const requireActiveWriteContext = Boolean(writeContext && !queued)
    const activeWriteContextIsValid = (): boolean => Boolean(
      !writeContext ||
      !requireActiveWriteContext ||
      (get().route === 'write' && activeWriteMessageContextMatches(writeContext))
    )
    if (!activeWriteContextIsValid()) return false
    if (get().runtimeConnection !== 'ready') {
      set({ error: i18n.t('common:runtimeActionNeedsConnection') })
      return false
    }
    if (!expectedThreadStillActive()) {
      if (!queued) set({
        error: i18n.t('common:designThreadChangedBeforeSend')
      })
      return false
    }
    if (get().route !== 'claw') {
      const state = get()
      const activeThread = state.threads.find((thread) => thread.id === state.activeThreadId) ?? null
      let workspaceRoot = adeDraft?.workspaceRoot ?? await resolveSendWorkspaceRoot(state, activeThread, writeContext, scopedWriteThread)
      if (!activeWriteContextIsValid()) return false
      if (!workspaceRoot && !adeDraft) {
        workspaceRoot = normalizeWorkspaceRoot((await rendererRuntimeClient.getSettings()).workspaceRoot)
        if (!activeWriteContextIsValid()) return false
      }
      if (workspaceRoot && !(await workspaceDirectoryExists(workspaceRoot))) {
        if (!expectedThreadStillActive() || (adeDraft && !adeDraftStillCurrent(get(), adeDraft))) return false
        set({ error: workspaceMissingError() })
        if (!adeDraft) await showWorkspaceMissingDialog(workspaceRoot)
        return false
      }
      if (!activeWriteContextIsValid()) return false
    }
    if (!expectedThreadStillActive()) return false
    const p = getProvider()
    if (writeContext || get().route === 'write') {
      const boardThreadId = writeContext?.whiteboardId
        ? writeContext.threadId?.trim() || null
        : null
      const boardThread = boardThreadId
        ? get().threads.find((thread) => thread.id === boardThreadId) ?? null
        : null
      const boardWorkspace = normalizeWorkspaceRoot(writeContext?.workspaceRoot)
      const writeThreadId = boardThreadId
        ? boardThread && normalizeWorkspaceRoot(boardThread.workspace) === boardWorkspace
          ? boardThreadId
          : null
        : scopedWriteThread && get().activeThreadId === scopedWriteThread.id
          ? scopedWriteThread.id
          : await get().ensureWriteThreadForWorkspace(
              writeContext?.workspaceRoot,
              writeContext ? writeConversationResourcePath(
                writeContext.workspaceRoot, writeContext.activeFilePath) : undefined
            )
      if (!writeThreadId) return false
      if (writeContext?.threadId && writeThreadId !== writeContext.threadId) return false
      // ensureWriteThreadForWorkspace may await selectThread. If the user
      // selects another conversation before it resolves, never fall through to
      // the provider with that newer activeThreadId.
      if (get().activeThreadId !== writeThreadId) return false
      if (writeContext && !writeContext.threadId) {
        writeContext = { ...writeContext, threadId: writeThreadId }
      }
      if (!activeWriteContextIsValid()) return false
    }
    const selectedRoute = resolveDirectSendComposerSelection({
      state: get(), queued, overrides, adeDraft, codeDraftComposer,
      adeEligible: sendFollowsComposerAgent(get().route, overrides)
    })
    const orchestration = queued ? queued.orchestration ?? 'direct' : overrides?.orchestration ??
      (mode === 'agent' && get().route === 'chat' && get().graphEnabled ? get().composerOrchestration : 'direct')
    if (kunWorkflowSendBlocked({ state: get(), selection: selectedRoute, mode, orchestration, overrides })) {
      set({ error: i18n.t('common:kunAgentRequiredForWorkflow', {
        defaultValue: 'Design, Graph and plan workflows require Kun Agent. Select Kun to continue.'
      }) })
      return false
    }
    if (composerSelectionNeedsProvider(selectedRoute)) {
      set({ error: i18n.t('common:adeProviderSelectionRequired') })
      return false
    }
    const admissionPromise = !queued && shouldWaitForRuntimeAdmission
      ? waitForRuntimeTurnAdmission(clientRequestId, overrides?.beforeRuntimeAdmission)
      : null
    // ADE manager sends fold pending worker notices into the turn.
    const isolated = overrides?.isolatedComposerContexts || overrides?.quotaContinuation
    const adeExtras = isolated ? { contexts: [], ackNoticeIds: undefined }
      : await adeWorkerNoticeSendExtras(get(), queued?.ackNoticeIds, i18n.language)
    // Preparation may yield while the user selects another conversation.
    // Leave the owner's durable queue intact for target-thread recovery.
    if (!expectedThreadStillActive()) {
      settleRuntimeTurnAdmission(clientRequestId, false)
      return false
    }
    const ackNoticeIds = adeExtras.ackNoticeIds
    const scheduledFor = (queued?.scheduledFor ?? overrides?.scheduledFor ?? '').trim() || undefined
    const scheduleTimeZone = (queued?.scheduleTimeZone ?? overrides?.scheduleTimeZone ?? '').trim() || undefined
    const scheduleMissedPolicy = queued?.scheduleMissedPolicy ?? overrides?.scheduleMissedPolicy
    const hasPendingActiveTurn = threadHasPendingRuntimeWork(get().blocks)
    const hasPausedRuntimeQueue = get().queuedMessages.some(
      (row) => row.deliveryState === 'paused' && !row.scheduledFor && Boolean(row.clientRequestId || row.deliveryTurnId)
    )
    // Task-worktree prep queues locally: the runtime cannot admit
    // a turn until the thread is bound to the ready workspace path.
    const workspacePreparing = threadWorkspaceBlocksSend(get().activeThreadId, get())
    // A continuation must not overtake a new turn or enqueue itself after navigation.
    if (overrides?.quotaContinuation && (queued || !expectedThreadId || scheduledFor || get().busy ||
      get().currentTurnId || get().queuedMessages.length || hasPendingActiveTurn || workspacePreparing)) {
      settleRuntimeTurnAdmission(clientRequestId, false)
      return false
    }
    if (Boolean(scheduledFor) || get().busy || hasPendingActiveTurn || hasPausedRuntimeQueue || workspacePreparing || (queued && !shouldWaitForRuntimeAdmission)) {
      let state = get()
      let activeThreadId = state.activeThreadId
      if (scheduledFor && !activeThreadId && !workspacePreparing && !shouldWaitForRuntimeAdmission) {
        const createdThreadId = await get().createThread({
          workspaceRoot: adeDraft?.workspaceRoot ?? (state.workspaceRoot || undefined),
          agentSurface: requestedAgentSurface === 'design' ? 'design' : 'code',
          ...(selectedRoute.composerModel ? { model: selectedRoute.composerModel } : {}),
          ...(selectedRoute.composerProviderId ? { providerId: selectedRoute.composerProviderId } : {}),
          ...(selectedRoute.composerHarnessId ? { harnessId: selectedRoute.composerHarnessId } : {}),
          ...(selectedRoute.composerCredentialMode
            ? { credentialMode: selectedRoute.composerCredentialMode as 'native-login' | 'provider' | 'kun-gateway' }
            : {}),
          ...(selectedRoute.composerGatewayBinding ? { gatewayBinding: selectedRoute.composerGatewayBinding } : {})
        })
        if (!createdThreadId) {
          settleRuntimeTurnAdmission(clientRequestId, false)
          return false
        }
        state = get()
        activeThreadId = createdThreadId
        const provisionalTitle = deriveThreadTitleFromPrompt(queued?.displayText ?? overrides?.displayText?.trim() ?? trimmedText)
        if (provisionalTitle) {
          void p.renameThread(createdThreadId, provisionalTitle, true).catch(() => undefined)
        }
      }
      const threadSnap = activeThreadId
        ? state.threads.find((thread) => thread.id === activeThreadId)
        : undefined
      const { composerModel, composerProviderId, composerAccountId, composerHarnessId, composerCredentialMode, composerGatewayBinding } = selectedRoute
      const userModelChip =
        queued?.modelLabel ?? overrides?.modelLabel ?? optimisticUserModelLabel(composerModel, threadSnap?.model)
      const rawDisplayText = queued?.displayText ?? overrides?.displayText?.trim()
      const reasoningEffort = queued?.reasoningEffort ?? overrides?.reasoningEffort?.trim()
      const requestedServiceTier = queued?.serviceTier ?? overrides?.serviceTier
      const serviceTier = requestedServiceTier === 'priority' || requestedServiceTier === 'ultrafast'
        ? requestedServiceTier
        : undefined
      const subagentResume = queued?.subagentResume ?? overrides?.subagentResume
      const attachmentIds = queued?.attachmentIds ?? overrides?.attachmentIds?.filter((id) => id.trim().length > 0)
      const attachments = queued?.attachments ?? overrides?.attachments?.filter((attachment) => attachment.id.trim().length > 0)
      const fileReferences = queued?.fileReferences ?? overrides?.fileReferences?.filter((reference) =>
        reference.path.trim().length > 0 &&
        reference.relativePath.trim().length > 0 &&
        reference.name.trim().length > 0
      )
      const composerContexts = mergeTurnComposerContexts(
        routeComposerContexts(
          state.route,
          queued?.composerContexts ?? overrides?.composerContexts ?? [],
          queued || isolated ? [] : pendingComposerContexts(state)
        ),
        adeExtras.contexts
      )
      const taggedPrompt = applyPromptTagSkillPrefix(trimmedText, rawDisplayText, composerContexts)
      const effectivePromptText = taggedPrompt.prompt
      const displayText = taggedPrompt.displayText ?? (termReference ? trimmedText : undefined)
      // Runtime-owned queue: submit the follow-up directly with
      // enqueueIfBusy so it executes even when this conversation is never
      // opened again. Write sends now carry a durable `writeContext` reference
      // so they can join the runtime queue too.
      if (activeThreadId && !shouldWaitForRuntimeAdmission && !workspacePreparing) {
        const submitted = await submitToRuntimeQueue({
          provider: p,
          activeThreadId,
          trimmedText: effectivePromptText,
          clientRequestId,
          mode,
          orchestration,
          requestedAgentSurface,
          writeContext,
          composerModel,
          composerProviderId,
          composerAccountId,
          composerHarnessId,
          composerCredentialMode,
          composerGatewayBinding,
          userModelChip,
          displayText,
          reasoningEffort,
          serviceTier,
          subagentResume,
          messageSource,
          persona,
          designProfile,
          designDocumentTarget,
          designImagePlacementTarget,
          attachmentIds,
          attachments,
          fileReferences,
          composerContexts,
          ackNoticeIds,
          scheduledFor,
          scheduleTimeZone,
          scheduleMissedPolicy,
          queued,
          overrides: { ...overrides, ...executionSnapshot },
          submissionGuard: () => expectedThreadStillActive() && activeWriteContextIsValid(),
          set,
          get,
          persistActiveQueuedMessages: runtime.persistActiveQueuedMessages
        })
        if (submitted !== null) {
          if (submitted && scheduledFor) void get().refreshThreads()
          return submitted
        }
      }
      if (!expectedThreadStillActive()) {
        settleRuntimeTurnAdmission(clientRequestId, false)
        return false
      }
      const prep = activeThreadId ? useTaskWorkspaceStore.getState().prepByThread[activeThreadId] : undefined
      const waiting = activeThreadId ? queuedTaskWorkspaceRequirement(activeThreadId) : undefined
      const taskWorkspace = queued?.taskWorkspace ?? waiting?.taskWorkspace ?? (workspacePreparing ? {
        sourceRoot: prep?.sourceRoot ?? threadSnap?.workspace ?? state.workspaceRoot,
        ...(prep?.workspaceId ? { workspaceId: prep.workspaceId } : {})
      } : undefined)
      set((s) => ({
        queuedMessages: upsertQueuedSubmission(s.queuedMessages, {
          ...queued,
          ...executionSnapshot,
          ...(taskWorkspace && activeThreadId ? { taskWorkspace, expectedThreadId: activeThreadId } : {}),
          id: queued?.id ?? `q-${clientRequestId}`,
          text: effectivePromptText,
          ...(termReference ? { termReference } : {}),
          clientRequestId,
          ...(shouldWaitForRuntimeAdmission ? { waitForRuntimeAdmission: true } : {}),
          deliveryState: 'pending' as const,
          ...(displayText ? { displayText } : {}),
          ...(mode ? { mode } : {}),
          orchestration,
          ...(composerModel ? { model: composerModel } : {}),
          ...(composerProviderId ? { providerId: composerProviderId } : {}),
          ...(composerAccountId ? { accountId: composerAccountId } : {}),
          ...(composerHarnessId ? { harnessId: composerHarnessId } : {}),
          ...(composerCredentialMode ? { credentialMode: composerCredentialMode } : {}),
          ...(composerGatewayBinding ? { gatewayBinding: structuredClone(composerGatewayBinding) } : {}),
          ...(userModelChip ? { modelLabel: userModelChip } : {}),
          ...(reasoningEffort ? { reasoningEffort } : {}),
          ...(serviceTier ? { serviceTier } : {}),
          ...(subagentResume ? { subagentResume } : {}),
          ...(messageSource ? { messageSource } : {}),
          ...(expectedThreadId ? { expectedThreadId } : {}),
          ...((queued?.guiPlan ?? overrides?.guiPlan) ? { guiPlan: queued?.guiPlan ?? overrides?.guiPlan } : {}),
          ...((queued?.guiDesignCanvas ?? overrides?.guiDesignCanvas) ? { guiDesignCanvas: true } : {}),
          ...((queued?.guiExcalidrawCanvas ?? overrides?.guiExcalidrawCanvas) ? { guiExcalidrawCanvas: true } : {}),
          ...((queued?.guiDesignMode ?? overrides?.guiDesignMode) ? { guiDesignMode: true } : {}),
          ...(persona ? { persona } : {}),
          ...(requestedAgentSurface ? { agentSurface: requestedAgentSurface } : {}),
          ...(designProfile ? { designProfile } : {}),
          ...(designDocumentTarget ? { designDocumentTarget } : {}),
          ...(designImagePlacementTarget ? { designImagePlacementTarget } : {}),
          ...((queued?.guiDesignArtifact ?? overrides?.guiDesignArtifact)
            ? { guiDesignArtifact: queued?.guiDesignArtifact ?? overrides?.guiDesignArtifact }
            : {}),
          ...(writeContext ? { writeContext } : {}),
          ...(paperContext ? { paperContext: createPaperTurnContext(paperContext) } : {}),
          ...(attachmentIds?.length ? { attachmentIds } : {}),
          ...(attachments?.length ? { attachments } : {}),
          ...(fileReferences?.length ? { fileReferences } : {}),
          ...(composerContexts.length ? { composerContexts } : {}),
          ...(ackNoticeIds?.length ? { ackNoticeIds } : {}),
          ...(scheduledFor ? { scheduledFor } : {}),
          ...(scheduledFor && scheduleTimeZone ? { scheduleTimeZone } : {}),
          ...(scheduledFor && scheduleMissedPolicy ? { scheduleMissedPolicy } : {})
        }),
        ...consumedComposerContextPatch(s, composerContexts, overrides),
        error: null
      }))
      runtime.persistActiveQueuedMessages()
      // UI/runtime can briefly drift (busy=false while runtime still has an active turn).
      // Kick recovery so queued input drains as soon as the in-flight turn settles.
      if (!get().busy && hasPendingActiveTurn) {
        void get().recoverActiveTurn()
      }
      return admissionPromise ?? true
    }
    const now = Date.now()
    const userBlockId = queued?.id ?? `u-${now}`
    const attachmentIds =
      queued?.attachmentIds ??
      overrides?.attachmentIds?.filter((id) => id.trim().length > 0) ??
      []
    const attachments =
      queued?.attachments ??
      overrides?.attachments?.filter((attachment) => attachment.id.trim().length > 0) ??
      []
    const fileReferences =
      queued?.fileReferences ??
      overrides?.fileReferences?.filter((reference) =>
        reference.path.trim().length > 0 &&
        reference.relativePath.trim().length > 0 &&
        reference.name.trim().length > 0
      ) ??
      []
    const composerContexts = mergeTurnComposerContexts(
      routeComposerContexts(
        get().route,
        queued?.composerContexts ?? overrides?.composerContexts ?? [],
        queued || isolated ? [] : pendingComposerContexts(get())
      ),
      adeExtras.contexts
    )
    let activeThreadId = get().activeThreadId
    if (!expectedThreadStillActive()) {
      set({
        error: i18n.t('common:designThreadChangedBeforeSend')
      })
      settleRuntimeTurnAdmission(clientRequestId, false)
      return false
    }
    const taggedDirectPrompt = applyPromptTagSkillPrefix(
      trimmedText,
      queued?.displayText ?? overrides?.displayText?.trim(),
      composerContexts
    )
    const effectiveDirectText = taggedDirectPrompt.prompt
    const displayText = taggedDirectPrompt.displayText ?? trimmedText
    const userDisplayText = displayText !== effectiveDirectText ? displayText : undefined
    const generatedTitle = deriveThreadTitleFromPrompt(displayText)
    const shouldAutoRenameForRoute = get().route === 'chat' || get().route === 'artifacts'
    const activeThread = activeThreadId
      ? get().threads.find((thread) => thread.id === activeThreadId) ?? null
      : null
    let shouldRenameThreadAfterSend =
      shouldAutoRenameForRoute &&
      !!activeThreadId &&
      get().blocks.every((block) => block.kind !== 'user') &&
      shouldAutoTitleThread(activeThread)
    const threadSnap = get().threads.find((thread) => thread.id === activeThreadId)
    const { composerModel, composerProviderId, composerAccountId, composerHarnessId, composerCredentialMode, composerGatewayBinding } = selectedRoute
    const reasoningEffort = queued?.reasoningEffort ?? overrides?.reasoningEffort?.trim()
    const requestedServiceTier = queued?.serviceTier ?? overrides?.serviceTier
    const serviceTier = requestedServiceTier === 'priority' || requestedServiceTier === 'ultrafast'
      ? requestedServiceTier
      : undefined
    const subagentResume = queued?.subagentResume ?? overrides?.subagentResume
    const guiDesignCanvas = (queued?.guiDesignCanvas ?? overrides?.guiDesignCanvas) === true
    const guiExcalidrawCanvas = (queued?.guiExcalidrawCanvas ?? overrides?.guiExcalidrawCanvas) === true
    const guiDesignMode = (queued?.guiDesignMode ?? overrides?.guiDesignMode) === true
    const userModelChip =
      queued?.modelLabel ?? overrides?.modelLabel ?? optimisticUserModelLabel(composerModel, threadSnap?.model)
    const submittedMessageForQueue = pendingQueuedMessage({
      ...queued,
      id: queued?.id ?? `q-${clientRequestId}`,
      text: effectiveDirectText,
      ...(termReference ? { termReference } : {}),
      clientRequestId,
      ...(shouldWaitForRuntimeAdmission ? { waitForRuntimeAdmission: true } : {}),
      ...(displayText ? { displayText } : {}),
      ...(mode ? { mode } : {}),
      orchestration,
      ...(composerModel ? { model: composerModel } : {}),
      ...(composerProviderId ? { providerId: composerProviderId } : {}),
      ...(composerAccountId ? { accountId: composerAccountId } : {}),
      ...(composerHarnessId ? { harnessId: composerHarnessId } : {}),
      ...(composerCredentialMode ? { credentialMode: composerCredentialMode } : {}),
          ...(composerGatewayBinding ? { gatewayBinding: structuredClone(composerGatewayBinding) } : {}),
      ...(userModelChip ? { modelLabel: userModelChip } : {}),
      ...(reasoningEffort ? { reasoningEffort } : {}),
      ...(serviceTier ? { serviceTier } : {}),
      ...(subagentResume ? { subagentResume } : {}),
      ...(messageSource ? { messageSource } : {}),
      ...(expectedThreadId ? { expectedThreadId } : {}),
      ...((queued?.guiPlan ?? overrides?.guiPlan) ? { guiPlan: queued?.guiPlan ?? overrides?.guiPlan } : {}),
      ...(guiDesignCanvas ? { guiDesignCanvas: true } : {}),
      ...(guiExcalidrawCanvas ? { guiExcalidrawCanvas: true } : {}),
      ...(guiDesignMode ? { guiDesignMode: true } : {}),
      ...(persona ? { persona } : {}),
      ...(requestedAgentSurface ? { agentSurface: requestedAgentSurface } : {}),
      ...(designProfile ? { designProfile } : {}),
      ...(designDocumentTarget ? { designDocumentTarget } : {}),
      ...(designImagePlacementTarget ? { designImagePlacementTarget } : {}),
      ...((queued?.guiDesignArtifact ?? overrides?.guiDesignArtifact)
        ? { guiDesignArtifact: queued?.guiDesignArtifact ?? overrides?.guiDesignArtifact }
        : {}),
      ...(writeContext ? { writeContext } : {}),
          ...(paperContext ? { paperContext: createPaperTurnContext(paperContext) } : {}),
      ...executionSnapshot,
      ...(attachmentIds.length ? { attachmentIds } : {}),
      ...(attachments.length ? { attachments } : {}),
      ...(fileReferences.length ? { fileReferences } : {}),
      ...(composerContexts.length ? { composerContexts } : {}),
      ...(ackNoticeIds?.length ? { ackNoticeIds } : {})
    })
    const sent = await performPreparedThreadSend({
      context,
      runtime,
      provider: p,
      adeDraft,
      trimmedText: effectiveDirectText,
      mode,
      overrides,
      queued,
      clientRequestId,
      expectedThreadId,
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
      activeThreadId,
      displayText,
      userDisplayText,
      generatedTitle,
      composerCollaborationEnabled,
      composerCollaborationExplicit,
      codeProjectRoute,
      shouldAutoRenameForRoute,
      shouldRenameThreadAfterSend,
      composerModel,
      composerProviderId,
      composerAccountId,
      composerHarnessId,
      composerCredentialMode,
      composerGatewayBinding,
      reasoningEffort,
      serviceTier,
      guiDesignCanvas,
      guiExcalidrawCanvas,
      guiDesignMode,
      persona,
      orchestration,
      userModelChip,
      submittedMessageForQueue
    })
    if (!queued && admissionPromise) {
      if (!sent) settleRuntimeTurnAdmission(clientRequestId, false)
      return admissionPromise
    }
    return sent
}

export function resolveTurnPersona(
  enabled: boolean,
  queuedPersona: string | undefined,
  overridePersona: string | undefined,
  workTurn = false
): string {
  return enabled || workTurn
    ? ((queuedPersona ?? overridePersona)?.trim() ?? '').slice(0, 2_000)
    : ''
}
