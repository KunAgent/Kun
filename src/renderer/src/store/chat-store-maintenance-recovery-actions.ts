import { captureWorkSubmissionIntent, sendExplicitWorkMessage } from '../product-analytics/work-submission'
import { getProvider } from '../agent/registry'
import i18n from '../i18n'
import { confirmDialog } from '../lib/confirm-dialog'
import { formatRuntimeError, getRuntimeErrorCode } from '../lib/format-runtime-error'
import { requestCodeCanvasPanelOpen } from '../lib/code-canvas-panel-event'
import { effectiveHarnessId } from '../lib/ade-composer-harness'
import {
  cloneDesignDocumentForFork,
  type PreparedDesignDocumentFork
} from '../design/design-document-fork'
import { forgetThreadFork, saveThreadForkRegistry } from '../lib/thread-fork-registry'
import { forgetStoredThreadRightPanelExpansion } from '../lib/thread-right-panel-expansion'
import { forgetEmptyThreadActivations } from '../lib/empty-thread-activation'
import { forgetThreadComposerSpeed } from './thread-composer-speed'
import {
  forgetThreadWorktree,
  readThreadWorktreeRegistry,
  saveThreadWorktreeRegistry
} from '../lib/thread-worktree-registry'
import { normalizeWorkspaceRoot } from '../lib/workspace-path'
import { forgetWriteThread, saveWriteThreadRegistry } from '../write/write-thread-registry'
import { useWriteWorkspaceStore } from '../write/write-workspace-store'
import { forgetDesignThread, saveDesignThreadRegistry } from '../design/design-thread-registry'
import {
  designDocKey,
  readDesignThreadRegistry,
  replaceDesignThreadsForDocument
} from '../design/design-thread-registry'
import {
  beginDesignChatHistoryMutation,
  deleteDesignChatDirForDoc,
  deleteDesignChatTranscriptForThread,
  endDesignChatHistoryMutation,
  persistDesignChatMetaForDoc
} from '../design/design-chat-transcript'
import { flushDesignPersistenceQueue } from '../design/design-persistence-coordinator'
import type { ChatState } from './chat-store-types'
import { resolvePreparedDesignCloneAfterError } from './chat-store-design-clone-recovery'
import { emptyLiveProjection } from './chat-store-live-projection'
import { forgetThreadComposerDraft } from './composer-drafts'
import { resetFilesForRewind } from './chat-store-rewind-file-reset'
import { clearWatchedCompletionNotification, shouldOpenSettingsForError } from './chat-store-runtime'
import {
  clearedThreadSelection,
  threadLooksRunning,
  threadSnapshotLooksRunning
} from './chat-store-runtime-helpers'
import { clearBusyWatchdog } from './chat-store-schedulers'
import { forgetQueuedMessagesForThread } from './queued-message-persistence'
import { invalidateThreadSnapshot } from './thread-snapshot-cache'
import {
  releaseThreadWorktreeIfNeeded,
  type MaintenanceActionDependencies,
  type StoreActionContext
} from './chat-store-maintenance-actions'

export function createMaintenanceSessionActions(
  { set, get, sseAbortRef }: StoreActionContext,
  dependencies: MaintenanceActionDependencies = {}
): Pick<ChatState, 'resumeSessionIntoThread' | 'clearDesignHistory'> {
    const deleteDesignChatDir =
      dependencies.deleteDesignChatDirForDoc ?? deleteDesignChatDirForDoc
    const deleteDesignChatTranscript =
      dependencies.deleteDesignChatTranscriptForThread ?? deleteDesignChatTranscriptForThread
    const persistDesignChatMeta =
      dependencies.persistDesignChatMetaForDoc ?? persistDesignChatMetaForDoc
    const flushDesignPersistence =
      dependencies.flushDesignPersistenceQueue ?? flushDesignPersistenceQueue
  return {
  resumeSessionIntoThread: async (sessionId, options) => {
    const id = sessionId.trim()
    if (!id) return null
    if (get().runtimeConnection !== 'ready') {
      set({ error: i18n.t('common:runtimeActionNeedsConnection') })
      return null
    }
    const p = getProvider()
    if (typeof p.resumeSession !== 'function') {
      set({ error: i18n.t('common:runtimeFeatureUnsupported') })
      return null
    }
    let preparedDesignResume: PreparedDesignDocumentFork | null = null
    let resumeCommitted = false
    try {
      const state = get()
      let sourceThread = state.threads.find((thread) => thread.id === id)
      if (!sourceThread) {
        sourceThread = (await p.listThreads({
          includeArchived: true,
          includeSide: true,
          search: id,
          limit: 50
        })).find((thread) => thread.id === id)
      }
      const resumeMetadata = !sourceThread && typeof p.getResumeSessionMetadata === 'function'
        ? await p.getResumeSessionMetadata(id)
        : null
      const sourceTarget = sourceThread?.designProfile?.documentTarget ??
        resumeMetadata?.sourceDesignDocumentTarget ??
        resumeMetadata?.sourceDesignProfile?.documentTarget
      const sourceWorkspace = sourceThread?.workspace || resumeMetadata?.workspace
      if (sourceTarget) {
        if (!sourceWorkspace) {
          throw new Error('Design session source workspace is unavailable; resume was not attempted')
        }
        preparedDesignResume = await (
          dependencies.cloneDesignDocumentForResume ?? cloneDesignDocumentForFork
        )({
          workspaceRoot: sourceWorkspace,
          sourceTarget,
          operation: { kind: 'resume', sourceId: id, relation: 'resume' }
        })
      }
      await preparedDesignResume?.markRuntimeRequestStarted?.()
      const result = await p.resumeSession(id, {
        ...options,
        ...(sourceWorkspace || state.workspaceRoot
          ? { workspace: sourceWorkspace || state.workspaceRoot }
          : {}),
        ...(preparedDesignResume
          ? {
              designDocumentTarget: preparedDesignResume.designDocumentTarget,
              designCloneOperationId: preparedDesignResume.operationId
            }
          : {})
      })
      resumeCommitted = true
      await preparedDesignResume?.commit?.()
      await get().refreshThreads()
      await get().selectThread(result.threadId)
      return result.threadId
    } catch (e) {
      if (!resumeCommitted && preparedDesignResume) {
        const outcome = await resolvePreparedDesignCloneAfterError(
          getProvider(), preparedDesignResume, e
        )
        if (outcome.kind === 'committed') {
          resumeCommitted = true
          await preparedDesignResume.commit?.()
          await get().refreshThreads()
          await get().selectThread(outcome.thread.id)
          return outcome.thread.id
        }
      }
      set({
        error: formatRuntimeError(e),
        ...(shouldOpenSettingsForError(e)
          ? { route: 'settings' as const, settingsSection: 'agents' as const }
          : {})
      })
      return null
    }
  },

  clearDesignHistory: async (workspaceRoot, docId, options = {}) => {
    const targetWorkspace = normalizeWorkspaceRoot(workspaceRoot)
    const targetDoc = docId.trim()
    const emptyResult = {
      cleared: false,
      deletedThreadIds: [] as string[],
      retainedThreadIds: [] as string[],
      recreatedThreadId: null as string | null
    }
    if (!targetWorkspace || !targetDoc) {
      set({ error: i18n.t('common:workspaceRequiredToCreateThread') })
      return emptyResult
    }
    const registry = readDesignThreadRegistry()
    const originalRecord = registry.workspaces[designDocKey(targetWorkspace, targetDoc)]
    const originalThreadIds = [...new Set([
      ...(originalRecord?.threadIds ?? []),
      ...(options.includeThreadIds ?? []).map((threadId) => threadId.trim()).filter(Boolean)
    ])]
    const replaceRememberedThreads = (
      threadIds: readonly string[],
      preferredActiveThreadId?: string | null
    ): void => {
      saveDesignThreadRegistry(replaceDesignThreadsForDocument(
        targetWorkspace,
        targetDoc,
        threadIds,
        preferredActiveThreadId,
        readDesignThreadRegistry()
      ))
    }
    const restoreOriginalRecord = (): void => {
      replaceRememberedThreads(originalThreadIds, originalRecord?.activeThreadId)
    }
    const fail = (
      message: string,
      retainedThreadIds: string[],
      deletedThreadIds = originalThreadIds.filter((id) => !retainedThreadIds.includes(id))
    ) => {
      set({ error: message })
      return {
        ...emptyResult,
        deletedThreadIds,
        retainedThreadIds
      }
    }

    const historyMutationToken = beginDesignChatHistoryMutation(targetWorkspace, targetDoc)
    if (!historyMutationToken) {
      return fail(i18n.t('common:designAgentBusy'), originalThreadIds, [])
    }
    let historyMutationReleased = false
    const releaseHistoryMutation = (): void => {
      if (historyMutationReleased) return
      historyMutationReleased = true
      endDesignChatHistoryMutation(historyMutationToken)
    }

    try {
      // An empty registry can still have a stale local mirror after an earlier
      // interrupted cleanup. Make the operation idempotently finish that work,
      // but do not create a brand-new conversation when there was no history.
      if (originalThreadIds.length === 0) {
        await flushDesignPersistence(targetWorkspace)
        const mirrorDeleted = await deleteDesignChatDir({
          workspaceRoot: targetWorkspace,
          docId: targetDoc
        })
        if (!mirrorDeleted) {
          return fail('Failed to delete the local design conversation history.', [])
        }
        set({ error: null })
        return { ...emptyResult, cleared: true }
      }

      if (get().runtimeConnection !== 'ready') {
        return fail(
          i18n.t('common:runtimeActionNeedsConnection'),
          originalThreadIds,
          []
        )
      }

    const provider = getProvider()
    // A registered thread can be absent from the renderer's paged snapshot.
    // Ask Kun before deleting so an unloaded/racing active turn is treated as
    // busy instead of being destroyed underneath the agent.
    for (const threadId of originalThreadIds) {
      const localThread = get().threads.find((thread) => thread.id === threadId)
      if (
        localThread && threadLooksRunning(localThread)
      ) {
        return fail(i18n.t('common:designAgentBusy'), originalThreadIds, [])
      }
      try {
        const detail = await provider.getThreadDetail(threadId)
        if (threadSnapshotLooksRunning(
          detail.blocks,
          detail.threadStatus,
          detail.latestTurnStatus
        )) {
          return fail(i18n.t('common:designAgentBusy'), originalThreadIds, [])
        }
      } catch (error) {
        if (getRuntimeErrorCode(error) !== 'not_found') {
          return fail(formatRuntimeError(error), originalThreadIds, [])
        }
      }
    }
    const runtimeDeletedIds: string[] = []
    const runtimeFailedIds: string[] = []
    const failureMessages: string[] = []
    await Promise.all(originalThreadIds.map(async (threadId) => {
      try {
        await provider.deleteThread(threadId)
        invalidateThreadSnapshot(threadId)
        runtimeDeletedIds.push(threadId)
      } catch (error) {
        // A retry after an interrupted local cleanup commonly reaches a thread
        // already removed from Kun. That is success for this idempotent action.
        if (getRuntimeErrorCode(error) === 'not_found') {
          invalidateThreadSnapshot(threadId)
          runtimeDeletedIds.push(threadId)
          return
        }
        runtimeFailedIds.push(threadId)
        failureMessages.push(`${threadId}: ${formatRuntimeError(error)}`)
      }
    }))

    const runtimeDeletedSet = new Set(runtimeDeletedIds)
    const orderedRuntimeDeletedIds = originalThreadIds.filter((id) => runtimeDeletedSet.has(id))
    const orderedRuntimeFailedIds = originalThreadIds.filter((id) => runtimeFailedIds.includes(id))
    const preferredRetainedActive = originalRecord?.activeThreadId &&
      orderedRuntimeFailedIds.includes(originalRecord.activeThreadId)
      ? originalRecord.activeThreadId
      : orderedRuntimeFailedIds[0]
    // Removing successful ids before flushing prevents an in-flight transcript
    // refresh from enqueueing a new mirror after cleanup begins.
    replaceRememberedThreads(orderedRuntimeFailedIds, preferredRetainedActive)

    for (const threadId of orderedRuntimeDeletedIds) {
      forgetQueuedMessagesForThread(threadId)
      forgetThreadComposerDraft(threadId)
      forgetThreadComposerSpeed(threadId)
      saveWriteThreadRegistry(forgetWriteThread(threadId))
      saveThreadForkRegistry(forgetThreadFork(threadId))
      releaseThreadWorktreeIfNeeded(threadId)
    }

    const deletingActive = Boolean(get().activeThreadId && runtimeDeletedSet.has(get().activeThreadId!))
    if (deletingActive) {
      sseAbortRef.current?.abort()
      sseAbortRef.current = null
      clearBusyWatchdog()
    }
    set((state) => {
      const watchTurnCompletion = { ...state.watchTurnCompletion }
      const unreadThreadIds = { ...state.unreadThreadIds }
      for (const threadId of orderedRuntimeDeletedIds) {
        delete watchTurnCompletion[threadId]
        delete unreadThreadIds[threadId]
        clearWatchedCompletionNotification(threadId)
      }
      return {
        threads: state.threads.filter((thread) => !runtimeDeletedSet.has(thread.id)),
        watchTurnCompletion,
        unreadThreadIds,
        ...(deletingActive ? clearedThreadSelection() : {}),
        error: null
      }
    })

    await flushDesignPersistence(targetWorkspace)

    if (orderedRuntimeFailedIds.length === 0) {
      const mirrorDeleted = await deleteDesignChatDir({
        workspaceRoot: targetWorkspace,
        docId: targetDoc
      })
      if (!mirrorDeleted) {
        // Keep the old ids as a durable retry journal. The next attempt treats
        // Kun's not_found response as success and retries only local cleanup.
        restoreOriginalRecord()
        return fail(
          'The conversations were deleted from Kun, but the local design history could not be removed.',
          originalThreadIds,
          orderedRuntimeDeletedIds
        )
      }

      if (options.recreate === false) {
        await get().refreshThreads()
        set({ error: null })
        return {
          cleared: true,
          deletedThreadIds: originalThreadIds,
          retainedThreadIds: [],
          recreatedThreadId: null
        }
      }

      set({ error: null })
      // The mirror directory is now gone and every older hydrate/persist read
      // carries a stale epoch, so replacement-thread persistence can resume.
      releaseHistoryMutation()
      const recreatedThreadId = await get().createDesignThread(
        targetWorkspace,
        targetDoc,
        { activate: false, suppressSettingsRedirect: true }
      )
      if (!recreatedThreadId && !get().error) {
        set({ error: 'Design history was cleared, but a new conversation could not be created.' })
      }
      return {
        cleared: true,
        deletedThreadIds: originalThreadIds,
        retainedThreadIds: [],
        recreatedThreadId
      }
    }

    // Runtime partial failure: preserve failed threads and their mirrors, while
    // permanently removing mirrors belonging to successfully deleted threads.
    if (orderedRuntimeDeletedIds.length === 0) {
      await get().refreshThreads()
      return fail(
        `Design history could not be cleared: ${failureMessages.join('; ')}`,
        originalThreadIds,
        []
      )
    }
    const mirrorDeleteResults = await Promise.all(orderedRuntimeDeletedIds.map(async (threadId) => ({
      threadId,
      deleted: await deleteDesignChatTranscript({
        workspaceRoot: targetWorkspace,
        docId: targetDoc,
        threadId
      })
    })))
    const mirrorFailedIds = mirrorDeleteResults
      .filter((result) => !result.deleted)
      .map((result) => result.threadId)
    for (const threadId of mirrorFailedIds) {
      failureMessages.push(`${threadId}: failed to delete the local transcript`)
    }
    const retainedSet = new Set([...orderedRuntimeFailedIds, ...mirrorFailedIds])
    const retainedThreadIds = originalThreadIds.filter((id) => retainedSet.has(id))
    const preferredActive = originalRecord?.activeThreadId && retainedSet.has(originalRecord.activeThreadId)
      ? originalRecord.activeThreadId
      : retainedThreadIds[0]
    replaceRememberedThreads(retainedThreadIds, preferredActive)

    const metaPersisted = await persistDesignChatMeta({
      workspaceRoot: targetWorkspace,
      docId: targetDoc,
      mutationToken: historyMutationToken
    })
    if (!metaPersisted) {
      restoreOriginalRecord()
      failureMessages.push('failed to update the local design conversation index')
      await get().refreshThreads()
      return fail(
        `Design history was only partially cleared: ${failureMessages.join('; ')}`,
        originalThreadIds,
        orderedRuntimeDeletedIds
      )
    }

    await get().refreshThreads()
    return fail(
      `Design history was only partially cleared: ${failureMessages.join('; ')}`,
      retainedThreadIds,
      orderedRuntimeDeletedIds
    )
    } finally {
      releaseHistoryMutation()
    }
  },
  }
}

/**
 * Checkpoint create/restore identity must follow the thread workspace, not the
 * currently selected global workspace picker. Multi-project sidebars can keep
 * one thread open under DeepSeek-GUI while `workspaceRoot` still points at
 * another project (e.g. KunUIExtend).
 */
function resolveCheckpointExpectedWorkspaceRoot(state: {
  activeThreadId: string | null
  threads: Array<{ id: string; workspace?: string | null }>
  workspaceRoot: string
}): string {
  const threadWorkspace = state.threads.find((thread) => thread.id === state.activeThreadId)?.workspace
  return normalizeWorkspaceRoot(threadWorkspace) || normalizeWorkspaceRoot(state.workspaceRoot)
}

export function createMaintenanceRecoveryActions(
  { set, get, sseAbortRef }: StoreActionContext,
  dependencies: MaintenanceActionDependencies = {}
): Pick<ChatState, 'deleteThread' | 'rewindAndResend' | 'rollbackWorkspaceToCheckpoint'> {
  const rewindAndResendInFlight = new Set<string>()
  // The whiteboard runtime imports chat-store. Load it only on resend, not
  // while registering the actions that delete threads and their drafts.
  const prepareCanvasResend: NonNullable<MaintenanceActionDependencies['prepareCodeCanvasResend']> =
    dependencies.prepareCodeCanvasResend ?? (async (options) => {
      const { prepareCodeCanvasResend } = await import('../design/canvas/code-canvas-resend')
      return prepareCodeCanvasResend(options)
    })
  const openCodeCanvasPanel = dependencies.requestCodeCanvasPanelOpen ?? requestCodeCanvasPanelOpen
  return {
  deleteThread: async (threadId) => {
    const targetId = threadId.trim()
    if (!targetId) return
    if (get().runtimeConnection !== 'ready') {
      set({ error: i18n.t('common:runtimeActionNeedsConnection') })
      return
    }
    const p = getProvider()
    const wtRecord = readThreadWorktreeRegistry().worktrees[targetId]
    try {
      await p.deleteThread(targetId)
      invalidateThreadSnapshot(targetId)
      forgetQueuedMessagesForThread(targetId)
      forgetThreadComposerDraft(targetId)
      forgetThreadComposerSpeed(targetId)
      saveWriteThreadRegistry(forgetWriteThread(targetId))
      void useWriteWorkspaceStore.getState().forgetWhiteboardThread(targetId).catch(() => undefined)
      saveDesignThreadRegistry(forgetDesignThread(targetId))
      saveThreadForkRegistry(forgetThreadFork(targetId))
      forgetEmptyThreadActivations(targetId)
      forgetStoredThreadRightPanelExpansion(targetId)
      if (wtRecord) {
        saveThreadWorktreeRegistry(forgetThreadWorktree(targetId))
        // Release the worktree pool slot in the background after deletion succeeds.
        // Best-effort: git reset/clean must not keep the delete dialog spinning.
        if (wtRecord.poolIndex !== undefined && typeof window.kunGui?.releaseWorktree === 'function') {
          void window.kunGui.releaseWorktree({
            projectPath: wtRecord.projectPath,
            poolIndex: wtRecord.poolIndex
          }).catch(() => undefined)
        }
      }
      const stillActive = get().activeThreadId === targetId
      if (stillActive) {
        sseAbortRef.current?.abort()
        sseAbortRef.current = null
        clearBusyWatchdog()
      }
      set((s) => {
        const w = { ...s.watchTurnCompletion }
        delete w[targetId]
        clearWatchedCompletionNotification(targetId)
        const u = { ...s.unreadThreadIds }
        delete u[targetId]
        return {
          threads: s.threads.filter((thread) => thread.id !== targetId),
          adeThreads: (s.adeThreads ?? []).filter((thread) => thread.id !== targetId),
          ...(s.lastAdeThreadId === targetId ? { lastAdeThreadId: null } : {}),
          watchTurnCompletion: w,
          unreadThreadIds: u,
          ...(s.activeThreadId === targetId ? clearedThreadSelection() : {}),
          error: null
        }
      })
      void get().refreshThreads()
      if (get().route === 'ade' || (get().adeThreads?.length ?? 0) > 0) {
        void get().refreshAdeThreads?.()
      }
    } catch (e) {
      set({
        error: formatRuntimeError(e),
        ...(shouldOpenSettingsForError(e)
          ? { route: 'settings' as const, settingsSection: 'agents' as const }
          : {})
      })
    }
  },

  rewindAndResend: async (userBlockId, newText, options) => {
    const trimmed = newText.trim()
    if (!trimmed) return
    const analyticsIntent = captureWorkSubmissionIntent()
    const state = get()
    if (state.busy) {
      set({ error: i18n.t('common:rewindBusyError') })
      return
    }
    const idx = state.blocks.findIndex((b) => b.id === userBlockId && b.kind === 'user')
    if (idx < 0) return
    const targetBlock = state.blocks[idx]
    if (targetBlock?.kind !== 'user') return
    const turnId = targetBlock.meta?.turnId
    if (!state.activeThreadId || !turnId) {
      set({ error: i18n.t('common:runtimeFeatureUnsupported') })
      return
    }
    const p = getProvider()
    if (typeof p.rewindThread !== 'function') {
      set({ error: i18n.t('common:runtimeFeatureUnsupported') })
      return
    }
    const threadId = state.activeThreadId
    const operationKey = JSON.stringify([threadId, targetBlock.id])
    if (rewindAndResendInFlight.has(operationKey)) return
    rewindAndResendInFlight.add(operationKey)
    try {
      // Files are reset per file, never with a workspace-wide git reset; an
      // unsafe file falls back to resetting the conversation alone.
      let fileResetNotice: string | null = null
      if (options?.resetFiles && targetBlock.meta?.workspaceCheckpointId) {
        const reset = await resetFilesForRewind(state, targetBlock.id)
        if (get().activeThreadId !== threadId) return
        if (reset.kind === 'failed') {
          set({ error: reset.message })
          return
        }
        if (reset.kind === 'fell_back') fileResetNotice = i18n.t('common:rewindResetFellBack')
      }

      const trimmedBlocks = state.blocks.slice(0, idx)
      const attachmentIds = [...new Set([
        ...(targetBlock.meta?.attachmentIds ?? []),
        ...(targetBlock.meta?.attachments ?? []).map((attachment) => attachment.id)
      ].map((id) => id.trim()).filter(Boolean))]
      const attachments = (targetBlock.meta?.attachments ?? []).filter((attachment) =>
        attachment.id.trim().length > 0
      )
      const composerContexts = targetBlock.meta?.composerContexts ?? []
      // The editor passes the file mentions still present in the edited text;
      // without it the original message's references carry over unchanged.
      const fileReferences = options?.fileReferences ?? targetBlock.meta?.fileReferences ?? []
      const attachmentOverrides = {
        ...(attachmentIds.length ? { attachmentIds } : {}),
        ...(attachments.length ? { attachments } : {}),
        ...(composerContexts.length ? { composerContexts } : {}),
        ...(fileReferences.length ? { fileReferences } : {})
      }

      const droppedUserIds = state.blocks
        .slice(idx)
        .filter((b) => b.kind === 'user')
        .map((b) => b.id)
      const turnStartedAtByUserId = { ...state.turnStartedAtByUserId }
      const turnDurationByUserId = { ...state.turnDurationByUserId }
      const turnReasoningFirstAtByUserId = { ...state.turnReasoningFirstAtByUserId }
      const turnReasoningLastAtByUserId = { ...state.turnReasoningLastAtByUserId }
      for (const id of droppedUserIds) {
        delete turnStartedAtByUserId[id]
        delete turnDurationByUserId[id]
        delete turnReasoningFirstAtByUserId[id]
        delete turnReasoningLastAtByUserId[id]
      }

      const activeThread = state.threads.find(
        (thread) => thread.id === state.activeThreadId
      )
      const composerProviderKind = (state.composerModelGroups ?? []).find(
        (group) => group.providerId === state.composerProviderId
      )?.kind
      const resendHarnessId = effectiveHarnessId(
        state.composerHarnessId ?? '',
        activeThread?.harnessId,
        composerProviderKind
      )
      const canvasResend = resendHarnessId === 'kun'
        ? await prepareCanvasResend({
            route: state.route,
            text: trimmed,
            previousCanvasTurn: targetBlock.meta?.guiDesignCanvas === true ||
              targetBlock.meta?.guiExcalidrawCanvas === true,
            fallbackWorkspaceRoot: state.workspaceRoot,
            threadWorkspaceRoot: activeThread?.workspace,
            threadId
          })
        : null
      if (get().activeThreadId !== threadId) return
      sseAbortRef.current?.abort()
      sseAbortRef.current = null
      clearBusyWatchdog()
      if (canvasResend) openCodeCanvasPanel()
      await p.rewindThread(threadId, turnId)
      invalidateThreadSnapshot(threadId)
      if (get().activeThreadId !== threadId) return
      set({
        blocks: trimmedBlocks,
        ...emptyLiveProjection(state.lastSeq),
        currentTurnId: null,
        currentTurnOrchestration: null,
        currentTurnUserId: null,
        currentTurnStartedAtMs: null,
        turnStartedAtByUserId,
        turnDurationByUserId,
        turnReasoningFirstAtByUserId,
        turnReasoningLastAtByUserId,
        error: null
      })
      const resend = (clientRequestId?: string): Promise<boolean> => {
        const overrides = {
          expectedThreadId: threadId,
          ...attachmentOverrides,
          ...(clientRequestId ? { clientRequestId } : {})
        }
        if (canvasResend) {
          return get().sendMessage(canvasResend.text, 'agent', {
            displayText: canvasResend.displayText,
            ...(canvasResend.guiDesignCanvas ? { guiDesignCanvas: true } : {}),
            ...(canvasResend.guiExcalidrawCanvas ? { guiExcalidrawCanvas: true } : {}),
            ...overrides
          })
        }
        return get().sendMessage(trimmed, undefined, overrides)
      }
      if (state.route === 'write') await sendExplicitWorkMessage(resend, analyticsIntent)
      else await resend()
      if (fileResetNotice && get().activeThreadId === threadId) set({ error: fileResetNotice })
    } catch (e) {
      const message = formatRuntimeError(e)
      // Rewind can lose a race with a server-started continuation. The SSE
      // stream was stopped before the mutation, so rehydrate the authoritative
      // turn and resubscribe before surfacing the localized conflict.
      if (get().activeThreadId === threadId) {
        await get().recoverActiveTurn().catch(() => false)
        if (get().activeThreadId === threadId) set({ error: message })
      }
    } finally {
      rewindAndResendInFlight.delete(operationKey)
    }
  },

  rollbackWorkspaceToCheckpoint: async (checkpointId) => {
    const targetCheckpointId = checkpointId.trim()
    if (!targetCheckpointId) {
      set({ error: i18n.t('common:rollbackWorkspaceMissingCheckpoint') })
      return
    }
    if (get().busy) {
      set({ error: i18n.t('common:rollbackWorkspaceBusyError') })
      return
    }
    const confirmed = await confirmDialog(
      i18n.t('common:rollbackWorkspaceConfirm'),
      i18n.t('common:rollbackWorkspaceConfirmDetail')
    )
    if (!confirmed) return
    // Re-check busy: the user may have typed and sent a new turn while the
    // confirm dialog was open. Running `git reset --hard` mid-turn would
    // wipe files the running agent is actively editing.
    if (get().busy) {
      set({ error: i18n.t('common:rollbackWorkspaceBusyError') })
      return
    }
    const state = get()
    const { activeThreadId } = state
    const expectedWorkspaceRoot = resolveCheckpointExpectedWorkspaceRoot(state)
    let restored = await window.kunGui.restoreGitCheckpoint({
      checkpointId: targetCheckpointId,
      ...(activeThreadId ? { expectedThreadId: activeThreadId } : {}),
      ...(expectedWorkspaceRoot ? { expectedWorkspaceRoot } : {})
    }).catch((error) => ({
      ok: false as const,
      reason: 'error' as const,
      message: error instanceof Error ? error.message : String(error)
    }))
    // A partial checkpoint skipped some untracked files (too large to capture).
    // Restoring would delete them, so the main process refuses unless the user
    // opts in. Surface the at-risk files and, on confirmation, retry with the
    // opt-in (the main process then takes a full rescue checkpoint first).
    if (!restored.ok && restored.reason === 'partial') {
      const skipped = 'skippedUntracked' in restored && Array.isArray(restored.skippedUntracked)
        ? restored.skippedUntracked
        : []
      const preview = skipped.slice(0, 10).join(', ') + (skipped.length > 10 ? ` … (+${skipped.length - 10})` : '')
      const proceed = await confirmDialog(
        i18n.t('common:rollbackWorkspacePartialConfirm'),
        i18n.t('common:rollbackWorkspacePartialConfirmDetail', { files: preview })
      )
      if (!proceed) {
        set({ error: null })
        return
      }
      if (get().busy) {
        set({ error: i18n.t('common:rollbackWorkspaceBusyError') })
        return
      }
      restored = await window.kunGui
        .restoreGitCheckpoint({
          checkpointId: targetCheckpointId,
          allowPartialRestore: true,
          ...(activeThreadId ? { expectedThreadId: activeThreadId } : {}),
          ...(expectedWorkspaceRoot ? { expectedWorkspaceRoot } : {})
        })
        .catch((error) => ({
          ok: false as const,
          reason: 'error' as const,
          message: error instanceof Error ? error.message : String(error)
        }))
    }
    if (!restored.ok) {
      // The checkpoint was evicted by the hard retention cap / disk quota
      // (issue #1156). The message keeps its reference; surface the dedicated
      // expired-rollback message instead of a raw error.
      if (restored.reason === 'not_found') {
        set({ error: i18n.t('common:rollbackWorkspaceExpired') })
        return
      }
      set({ error: restored.message })
      return
    }
    // Surface the rescue checkpoint id so the user can `git stash apply` it
    // (or hand-copy from the data dir) if the rollback turns out to have
    // been a mistake. The destructive ops above already happened.
    const rescueId =
      'rescueCheckpointId' in restored && typeof restored.rescueCheckpointId === 'string'
        ? restored.rescueCheckpointId
        : null
    console.info(
      '[rollback] rescue checkpoint:',
      rescueId,
      'workspace:',
      expectedWorkspaceRoot,
      'thread:',
      activeThreadId
    )
    set({ error: null })
  },
  }
}
