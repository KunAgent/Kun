import type { ThreadGoal, ThreadGoalStatus, ThreadTodoStatus } from '../agent/types'
import { getProvider } from '../agent/registry'
import type { DesignDocumentTarget } from '../agent/design-task-profile'
import i18n from '../i18n'
import { formatRuntimeError, getRuntimeErrorCode } from '../lib/format-runtime-error'
import { requestCodeCanvasPanelOpen } from '../lib/code-canvas-panel-event'
import {
  type PrepareCodeCanvasResendOptions,
  type PreparedCodeCanvasResend
} from '../design/canvas/code-canvas-resend'
import {
  cloneDesignDocumentForFork,
  type CloneDesignDocumentForForkInput,
  type PreparedDesignDocumentFork
} from '../design/design-document-fork'
import {
  deleteDesignChatDirForDoc,
  deleteDesignChatTranscriptForThread,
  persistDesignChatMetaForDoc
} from '../design/design-chat-transcript'
import { flushDesignPersistenceQueue } from '../design/design-persistence-coordinator'
import {
  markThreadFork,
  readThreadForkRegistry,
  saveThreadForkRegistry
} from '../lib/thread-fork-registry'
import {
  forgetThreadWorktree,
  readThreadWorktreeRegistry,
  saveThreadWorktreeRegistry
} from '../lib/thread-worktree-registry'
import { threadTodoWriteItems } from '../plan/plan-todo-sync'
import type { ChatState, ChatStoreGet, ChatStoreSet } from './chat-store-types'
import { resolvePreparedDesignCloneAfterError } from './chat-store-design-clone-recovery'
import {
  clearedThreadSelection,
  settlePendingRuntimeWorkAfterInterrupt
} from './chat-store-runtime-helpers'
import {
  armBusyWatchdog,
  buildFollowupMessageFromUserInput,
  clearWatchedCompletionNotification,
  finalizeTurnTiming,
  flushLiveBlocks,
  forkedMessageCount,
  forkedTurnCount,
  shouldOpenSettingsForError
} from './chat-store-runtime'
import { clearBusyWatchdog, resetBusyRecoveryAttempts } from './chat-store-schedulers'
import { applyTodosSnapshot } from './execution-task-actions'
import { pauseQueuedMessagesForInterrupt, saveQueuedMessagesForThread } from './queued-message-persistence'
import { invalidateThreadSnapshot } from './thread-snapshot-cache'
import { invalidatePendingTurnStarts } from './turn-start-fence'
import { createMaintenanceRecoveryActions, createMaintenanceSessionActions } from './chat-store-maintenance-recovery-actions'

export type SseAbortRef = { current: AbortController | null }

export type StoreActionContext = {
  set: ChatStoreSet
  get: ChatStoreGet
  sseAbortRef: SseAbortRef
}

export type CloneDesignDocumentForFork = (
  input: CloneDesignDocumentForForkInput
) => Promise<PreparedDesignDocumentFork>

export type MaintenanceActionDependencies = {
  prepareCodeCanvasResend?: (
    options: PrepareCodeCanvasResendOptions
  ) => Promise<PreparedCodeCanvasResend | null>
  requestCodeCanvasPanelOpen?: () => void
  deleteDesignChatDirForDoc?: typeof deleteDesignChatDirForDoc
  deleteDesignChatTranscriptForThread?: typeof deleteDesignChatTranscriptForThread
  persistDesignChatMetaForDoc?: typeof persistDesignChatMetaForDoc
  flushDesignPersistenceQueue?: typeof flushDesignPersistenceQueue
  cloneDesignDocumentForFork?: CloneDesignDocumentForFork
  cloneDesignDocumentForResume?: CloneDesignDocumentForFork
}

export const DESIGN_HISTORICAL_FORK_UNAVAILABLE =
  'Design tasks cannot be forked from a historical turn because historical whiteboard snapshots are unavailable. Fork the current Design task instead.'

/**
 * Release the worktree pool slot owned by a thread when the task completes
 * or is interrupted. Fire-and-forget — a failure must not block the UI.
 */
export function releaseThreadWorktreeIfNeeded(threadId: string | null): void {
  if (!threadId || typeof window === 'undefined') return
  if (typeof window.kunGui?.releaseWorktree !== 'function') return
  const record = readThreadWorktreeRegistry().worktrees[threadId]
  if (!record) return
  if (record.poolIndex === undefined) return
  void window.kunGui
    .releaseWorktree({
      projectPath: record.projectPath,
      poolIndex: record.poolIndex
    })
    .catch(() => undefined)
  saveThreadWorktreeRegistry(forgetThreadWorktree(threadId))
}

function isAdeListedThread(state: Pick<ChatState, 'adeThreads'>, threadId: string): boolean {
  return (state.adeThreads ?? []).some((thread) => thread.id === threadId)
}

function applyGoalSnapshot(
  set: ChatStoreSet,
  threadId: string,
  goal: ThreadGoal | null,
  updatedAt = new Date().toISOString()
): void {
  set((s) => ({
    activeThreadGoal: s.activeThreadId === threadId ? goal : s.activeThreadGoal,
    threads: s.threads.map((thread) =>
      thread.id === threadId
        ? { ...thread, goal, updatedAt: goal?.updatedAt ?? updatedAt }
        : thread
    ),
    adeThreads: (s.adeThreads ?? []).map((thread) =>
      thread.id === threadId
        ? { ...thread, goal, updatedAt: goal?.updatedAt ?? updatedAt }
        : thread
    )
  }))
}

function settleInterruptedTurn(set: ChatStoreSet, get: ChatStoreGet): void {
  resetBusyRecoveryAttempts()
  clearBusyWatchdog()
  const threadId = get().activeThreadId
  set((s) => {
    const out = flushLiveBlocks(s, {
      ...finalizeTurnTiming(s),
      busy: false,
      busyUnconfirmed: false,
      currentTurnId: null,
      currentTurnOrchestration: null,
      currentTurnUserId: null,
      error: null
    })
    const watchTurnCompletion = { ...s.watchTurnCompletion }
    const unreadThreadIds = { ...s.unreadThreadIds }
    if (threadId) {
      delete watchTurnCompletion[threadId]
      delete unreadThreadIds[threadId]
    }
    // Interrupted turns never auto-drain the runtime queue; undelivered
    // entries pause until the user resumes the queue explicitly.
    const queuedMessages = pauseQueuedMessagesForInterrupt(s.queuedMessages)
    const blocks = settlePendingRuntimeWorkAfterInterrupt(out.blocks ?? s.blocks)
    return {
      ...out,
      blocks,
      queuedMessages,
      watchTurnCompletion,
      unreadThreadIds,
      threads: threadId
        ? s.threads.map((thread) => thread.id === threadId
            ? { ...thread, status: 'idle' as const, latestTurnStatus: 'aborted' as const }
            : thread)
        : s.threads
    }
  })
  if (threadId) {
    clearWatchedCompletionNotification(threadId)
    invalidateThreadSnapshot(threadId)
    saveQueuedMessagesForThread(threadId, get().queuedMessages)
    releaseThreadWorktreeIfNeeded(threadId)
  }
}

type ForkActionContext = {
  set: ChatStoreSet
  get: ChatStoreGet
}

type ForkProviderOptions = {
  turnId?: string
  designDocumentTarget?: DesignDocumentTarget
  designCloneOperationId?: string
}

function createForkActiveThreadWithOptions(
  { set, get }: ForkActionContext,
  cloneDesignDocument: CloneDesignDocumentForFork = cloneDesignDocumentForFork
): (options?: { turnId?: string }) => Promise<void> {
  return async (options = {}) => {
    const { activeThreadId, busy, blocks } = get()
    if (!activeThreadId) return
    if (busy) {
      set({ error: i18n.t('common:threadActionBusy') })
      return
    }
    if (get().runtimeConnection !== 'ready') {
      set({ error: i18n.t('common:runtimeActionNeedsConnection') })
      return
    }
    const provider = getProvider()
    if (typeof provider.forkThread !== 'function') {
      set({ error: i18n.t('common:runtimeFeatureUnsupported') })
      return
    }

    const turnId = options.turnId?.trim()
    let preparedDesignFork: PreparedDesignDocumentFork | null = null
    let forkCommitted = false
    const parentRecord = get().threads.find((thread) => thread.id === activeThreadId) ??
      (get().adeThreads ?? []).find((thread) => thread.id === activeThreadId)
    const isAdeParent = parentRecord?.workspaceMode === 'ade'
    const parentThread = parentRecord ?? {
      id: activeThreadId,
      title: activeThreadId.slice(0, 8)
    }
    const finishFork = async (forked: Awaited<ReturnType<NonNullable<typeof provider.forkThread>>>): Promise<void> => {
      forkCommitted = true
      await preparedDesignFork?.commit?.()
      saveThreadForkRegistry(
        markThreadFork(
          forked.id,
          parentThread,
          {
            createdAt: forked.forkedAt ?? new Date().toISOString(),
            forkedFromMessageCount: forked.forkedFromMessageCount ?? forkedMessageCount(blocks),
            forkedFromTurnCount: forked.forkedFromTurnCount ?? forkedTurnCount(blocks)
          },
          readThreadForkRegistry()
        )
      )
      // ADE forks refresh the ADE inventory; the Code list never sees them.
      await (isAdeParent ? get().refreshAdeThreads() : get().refreshThreads())
      await get().selectThread(forked.id)
    }
    try {
      if (turnId && parentRecord?.designProfile) {
        set({ error: DESIGN_HISTORICAL_FORK_UNAVAILABLE })
        return
      }
      if (parentRecord?.designProfile) {
        preparedDesignFork = await cloneDesignDocument({
          workspaceRoot: parentRecord.workspace ?? get().workspaceRoot,
          sourceTarget: parentRecord.designProfile.documentTarget,
          operation: { kind: 'fork', sourceId: activeThreadId, relation: 'fork' }
        })
      }
      const providerOptions: ForkProviderOptions = {
        ...(turnId ? { turnId } : {}),
        ...(preparedDesignFork
          ? {
              designDocumentTarget: preparedDesignFork.designDocumentTarget,
              designCloneOperationId: preparedDesignFork.operationId
            }
          : {})
      }
      await preparedDesignFork?.markRuntimeRequestStarted?.()
      const forked = await provider.forkThread(
        activeThreadId,
        Object.keys(providerOptions).length > 0 ? providerOptions : undefined
      )
      await finishFork(forked)
    } catch (error) {
      if (!forkCommitted && preparedDesignFork) {
        const outcome = await resolvePreparedDesignCloneAfterError(
          provider, preparedDesignFork, error
        )
        if (outcome.kind === 'committed') {
          await finishFork(outcome.thread)
          return
        }
      }
      set({
        error: formatRuntimeError(error),
        ...(shouldOpenSettingsForError(error)
          ? { route: 'settings' as const, settingsSection: 'agents' as const }
          : {})
      })
    }
  }
}

export function createMaintenanceMetadataActions(
  { set, get, sseAbortRef }: StoreActionContext,
  dependencies: MaintenanceActionDependencies = {}
): Pick<ChatState, 'renameActiveThread' | 'renameThread' | 'pinThread' | 'archiveThread' | 'compactActiveThread' | 'archiveActiveThreadToTurn' | 'forkActiveThread' | 'forkThreadFromTurn' | 'setActiveThreadGoal' | 'setActiveThreadGoalStatus' | 'clearActiveThreadGoal' | 'setActiveThreadTodoStatus' | 'clearActiveThreadTodos' | 'syncPlanTodosFromMarkdown'> {
    const forkActiveThreadWithOptions = createForkActiveThreadWithOptions(
      { set, get },
      dependencies.cloneDesignDocumentForFork
    )
  return {
  renameActiveThread: async (title) => {
    const { activeThreadId } = get()
    if (!activeThreadId) return
    await get().renameThread(activeThreadId, title)
  },

  renameThread: async (threadId, title) => {
    const targetId = threadId.trim()
    const nextTitle = title.trim()
    if (!targetId || !nextTitle) return
    if (get().runtimeConnection !== 'ready') {
      set({ error: i18n.t('common:runtimeActionNeedsConnection') })
      return
    }
    const p = getProvider()
    try {
      // Manual rename → lock the title so the backend LLM titler won't overwrite it.
      await p.renameThread(targetId, nextTitle, false)
      set((s) => ({
        threads: s.threads.map((thread) =>
          thread.id === targetId ? { ...thread, title: nextTitle, titleAuto: false } : thread
        ),
        adeThreads: (s.adeThreads ?? []).map((thread) =>
          thread.id === targetId ? { ...thread, title: nextTitle, titleAuto: false } : thread
        ),
        error: null
      }))
      await get().refreshThreads()
      if (isAdeListedThread(get(), targetId)) void get().refreshAdeThreads()
    } catch (e) {
      set({
        error: formatRuntimeError(e),
        ...(shouldOpenSettingsForError(e)
          ? { route: 'settings' as const, settingsSection: 'agents' as const }
          : {})
      })
    }
  },

  pinThread: async (threadId, pinned) => {
    const targetId = threadId.trim()
    if (!targetId) return
    if (get().runtimeConnection !== 'ready') {
      set({ error: i18n.t('common:runtimeActionNeedsConnection') })
      return
    }
    const p = getProvider()
    if (typeof p.updateThreadPinned !== 'function') {
      set({ error: i18n.t('common:runtimeFeatureUnsupported') })
      return
    }
    try {
      await p.updateThreadPinned(targetId, pinned)
      set((s) => ({
        threads: s.threads.map((thread) =>
          thread.id === targetId ? { ...thread, pinned } : thread
        ),
        adeThreads: (s.adeThreads ?? []).map((thread) =>
          thread.id === targetId ? { ...thread, pinned } : thread
        ),
        error: null
      }))
      await get().refreshThreads()
      if (isAdeListedThread(get(), targetId)) void get().refreshAdeThreads()
    } catch (e) {
      set({
        error: formatRuntimeError(e),
        ...(shouldOpenSettingsForError(e)
          ? { route: 'settings' as const, settingsSection: 'agents' as const }
          : {})
      })
    }
  },

  archiveThread: async (threadId, archived) => {
    const targetId = threadId.trim()
    if (!targetId) return
    if (get().runtimeConnection !== 'ready') {
      set({ error: i18n.t('common:runtimeActionNeedsConnection') })
      return
    }
    const { activeThreadId } = get()
    const p = getProvider()
    const archivingActive = archived && activeThreadId === targetId
    try {
      if (typeof p.archiveThread === 'function') {
        await p.archiveThread(targetId, archived)
      } else if (archived) {
        await p.deleteThread(targetId)
      } else {
        throw new Error(i18n.t('common:runtimeFeatureUnsupported'))
      }
      // An archived/unarchived projection can differ from the one currently
      // parked in memory; force a fresh durable snapshot next time.
      invalidateThreadSnapshot(targetId)
      if (archivingActive) {
        sseAbortRef.current?.abort()
        sseAbortRef.current = null
        clearBusyWatchdog()
      }
      set((s) => {
        const w = { ...s.watchTurnCompletion }
        const u = { ...s.unreadThreadIds }
        if (archived) {
          delete w[targetId]
          delete u[targetId]
          clearWatchedCompletionNotification(targetId)
        }
        return {
          threads: s.threads.map((thread) =>
            thread.id === targetId ? { ...thread, archived } : thread
          ),
          adeThreads: (s.adeThreads ?? []).map((thread) =>
            thread.id === targetId ? { ...thread, archived } : thread
          ),
          watchTurnCompletion: w,
          unreadThreadIds: u,
          ...(archivingActive ? clearedThreadSelection() : {}),
          error: null
        }
      })
      await get().refreshThreads()
      if (isAdeListedThread(get(), targetId)) void get().refreshAdeThreads()
    } catch (e) {
      set({
        error: formatRuntimeError(e),
        ...(shouldOpenSettingsForError(e)
          ? { route: 'settings' as const, settingsSection: 'agents' as const }
          : {})
      })
    }
  },

  compactActiveThread: async (reason) => {
    const { activeThreadId, busy } = get()
    if (!activeThreadId) return
    if (busy) {
      set({ error: i18n.t('common:threadActionBusy') })
      return
    }
    if (get().runtimeConnection !== 'ready') {
      set({ error: i18n.t('common:runtimeActionNeedsConnection') })
      return
    }
    const p = getProvider()
    if (typeof p.compactThread !== 'function') {
      set({ error: i18n.t('common:runtimeFeatureUnsupported') })
      return
    }
    try {
      const result = await p.compactThread(activeThreadId, reason)
      await get().refreshThreads()
      await get().selectThread(activeThreadId)
      const replacedTokens = result && typeof result.replacedTokens === 'number' ? result.replacedTokens : 0
      if (replacedTokens <= 0) {
        // Nothing was folded (e.g. a near-empty thread). The compaction emits no
        // timeline row in that case, so surface a transient notice instead of
        // leaving the command silently doing nothing.
        set({ error: i18n.t('common:compactionNothingToCompact') })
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

  archiveActiveThreadToTurn: async (turnId) => {
    const targetTurnId = turnId.trim()
    const { activeThreadId, busy } = get()
    if (!activeThreadId || !targetTurnId) return
    if (busy) {
      set({ error: i18n.t('common:threadActionBusy') })
      return
    }
    if (get().runtimeConnection !== 'ready') {
      set({ error: i18n.t('common:runtimeActionNeedsConnection') })
      return
    }
    const p = getProvider()
    if (typeof p.archiveThreadHistory !== 'function') {
      set({ error: i18n.t('common:runtimeFeatureUnsupported') })
      return
    }
    try {
      const result = await p.archiveThreadHistory(activeThreadId, targetTurnId)
      await get().refreshThreads()
      await get().selectThread(activeThreadId)
      set({ error: i18n.t('common:archiveHistorySuccess', {
        count: result.archivedItems,
        tokens: result.replacedTokens,
        path: result.archivePath
      }) })
    } catch (e) {
      set({ error: formatRuntimeError(e) })
    }
  },

  forkActiveThread: async () => {
    await forkActiveThreadWithOptions()
  },

  forkThreadFromTurn: async (turnId) => {
    const targetTurnId = turnId.trim()
    if (!targetTurnId) return
    await forkActiveThreadWithOptions({ turnId: targetTurnId })
  },

  setActiveThreadGoal: async (objective) => {
    const trimmed = objective.trim()
    if (!trimmed) return false
    if (get().runtimeConnection !== 'ready') {
      set({ error: i18n.t('common:runtimeActionNeedsConnection') })
      return false
    }
    let { activeThreadId } = get()
    if (!activeThreadId) {
      await get().createThread()
      activeThreadId = get().activeThreadId
    }
    if (!activeThreadId) return false
    const p = getProvider()
    if (typeof p.setThreadGoal !== 'function') {
      set({ error: i18n.t('common:runtimeFeatureUnsupported') })
      return false
    }
    try {
      const goal = await p.setThreadGoal(activeThreadId, {
        objective: trimmed,
        status: 'active'
      })
      applyGoalSnapshot(set, activeThreadId, goal)
      await get().refreshThreads()
      return get().sendMessage(goal.objective, 'agent', {
        displayText: i18n.t('common:goalUserMessage', { objective: goal.objective })
      })
    } catch (e) {
      set({
        error: formatRuntimeError(e),
        ...(shouldOpenSettingsForError(e)
          ? { route: 'settings' as const, settingsSection: 'agents' as const }
          : {})
      })
      return false
    }
  },

  setActiveThreadGoalStatus: async (status: ThreadGoalStatus) => {
    const { activeThreadId } = get()
    if (!activeThreadId) return false
    if (get().runtimeConnection !== 'ready') {
      set({ error: i18n.t('common:runtimeActionNeedsConnection') })
      return false
    }
    const p = getProvider()
    if (typeof p.setThreadGoal !== 'function') {
      set({ error: i18n.t('common:runtimeFeatureUnsupported') })
      return false
    }
    try {
      const goal = await p.setThreadGoal(activeThreadId, { status })
      applyGoalSnapshot(set, activeThreadId, goal)
      await get().refreshThreads()
      return true
    } catch (e) {
      set({
        error: formatRuntimeError(e),
        ...(shouldOpenSettingsForError(e)
          ? { route: 'settings' as const, settingsSection: 'agents' as const }
          : {})
      })
      return false
    }
  },

  clearActiveThreadGoal: async () => {
    const { activeThreadId } = get()
    if (!activeThreadId) return false
    if (get().runtimeConnection !== 'ready') {
      set({ error: i18n.t('common:runtimeActionNeedsConnection') })
      return false
    }
    const p = getProvider()
    if (typeof p.clearThreadGoal !== 'function') {
      set({ error: i18n.t('common:runtimeFeatureUnsupported') })
      return false
    }
    try {
      const cleared = await p.clearThreadGoal(activeThreadId)
      if (cleared) {
        applyGoalSnapshot(set, activeThreadId, null)
      }
      await get().refreshThreads()
      return cleared
    } catch (e) {
      set({
        error: formatRuntimeError(e),
        ...(shouldOpenSettingsForError(e)
          ? { route: 'settings' as const, settingsSection: 'agents' as const }
          : {})
      })
      return false
    }
  },

  setActiveThreadTodoStatus: async (todoId: string, status: ThreadTodoStatus) => {
    const { activeThreadId, activeThreadTodos } = get()
    if (!activeThreadId || !activeThreadTodos) return false
    if (get().runtimeConnection !== 'ready') {
      set({ error: i18n.t('common:runtimeActionNeedsConnection') })
      return false
    }
    const p = getProvider()
    if (activeThreadTodos.revision !== undefined) {
      const task = activeThreadTodos.items.find((item) => item.id === todoId)
      if (!task || task.taskRevision === undefined || !p.updateThreadExecutionTask) {
        set({ error: i18n.t('common:runtimeFeatureUnsupported') })
        return false
      }
      try {
        const todos = await p.updateThreadExecutionTask(activeThreadId, todoId, {
          expectedRevision: task.taskRevision, clientRequestId: `ui:${todoId}:${task.taskRevision}:${status}`, status
        })
        applyTodosSnapshot(set, activeThreadId, todos)
        return true
      } catch (error) {
        // Reload current state on CAS conflict; never retry by replacing the list.
        try {
          const latest = await p.getThreadTodos?.(activeThreadId)
          if (latest) applyTodosSnapshot(set, activeThreadId, latest)
        } catch { /* Preserve the original actionable error. */ }
        set({ error: formatRuntimeError(error) })
        return false
      }
    }
    if (typeof p.setThreadTodos !== 'function') {
      set({ error: i18n.t('common:runtimeFeatureUnsupported') })
      return false
    }
    try {
      const nextItems = activeThreadTodos.items.map((item) => {
        if (item.id === todoId) return { ...item, status }
        if (status === 'in_progress' && item.status === 'in_progress') {
          return { ...item, status: 'pending' as const }
        }
        return item
      })
      const todos = await p.setThreadTodos(activeThreadId, threadTodoWriteItems({
        ...activeThreadTodos,
        items: nextItems
      }))
      applyTodosSnapshot(set, activeThreadId, todos)
      return true
    } catch (e) {
      set({
        error: formatRuntimeError(e),
        ...(shouldOpenSettingsForError(e)
          ? { route: 'settings' as const, settingsSection: 'agents' as const }
          : {})
      })
      return false
    }
  },

  clearActiveThreadTodos: async () => {
    const { activeThreadId } = get()
    if (!activeThreadId) return false
    if (get().runtimeConnection !== 'ready') {
      set({ error: i18n.t('common:runtimeActionNeedsConnection') })
      return false
    }
    const p = getProvider()
    if (typeof p.clearThreadTodos !== 'function') {
      set({ error: i18n.t('common:runtimeFeatureUnsupported') })
      return false
    }
    try {
      const cleared = await p.clearThreadTodos(activeThreadId)
      if (cleared) applyTodosSnapshot(set, activeThreadId, null)
      return cleared
    } catch (e) {
      set({
        error: formatRuntimeError(e),
        ...(shouldOpenSettingsForError(e)
          ? { route: 'settings' as const, settingsSection: 'agents' as const }
          : {})
      })
      return false
    }
  },

  syncPlanTodosFromMarkdown: async (threadId, plan, markdown) => {
    if (!threadId || get().activeThreadId !== threadId) return false
    if (get().runtimeConnection !== 'ready') return false
    const p = getProvider()
    if (typeof p.syncThreadTodosFromPlan !== 'function') return false
    try {
      const todos = await p.syncThreadTodosFromPlan(threadId, {
        planId: plan.id,
        relativePath: plan.relativePath,
        markdown
      })
      if (get().activeThreadId !== threadId) return false
      applyTodosSnapshot(set, threadId, todos)
      return true
    } catch (e) {
      if (get().activeThreadId === threadId) {
        set({
          error: formatRuntimeError(e),
          ...(shouldOpenSettingsForError(e)
            ? { route: 'settings' as const, settingsSection: 'agents' as const }
            : {})
        })
      }
      return false
    }
  },
  }
}

export function createMaintenanceInteractionActions(
  { set, get, sseAbortRef }: StoreActionContext,
  dependencies: MaintenanceActionDependencies = {}
): Pick<ChatState, 'resolveApproval' | 'resolveUserInput' | 'interrupt' | 'cancelToolCall'> {
  return {
  resolveApproval: async (blockId, decision, choice) => {
    const { blocks } = get()
    const block = blocks.find((b) => b.id === blockId)
    if (!block || block.kind !== 'approval' || block.status !== 'pending') return
    const p = getProvider()
    if (typeof p.submitApprovalDecision !== 'function') {
      set({ error: i18n.t('common:runtimeFeatureUnsupported') })
      return
    }
    set((s) => ({
      blocks: s.blocks.map((b) =>
        b.id === blockId && b.kind === 'approval' && b.status === 'pending'
          ? { ...b, status: 'submitting' as const, errorMessage: undefined }
          : b
      )
    }))
    try {
      const outcome = await p.submitApprovalDecision(
        block.approvalId,
        decision === 'allow' ? 'allow' : 'deny',
        true,
        ...(choice ? [choice] as const : [])
      )
      if (outcome === 'cancelled') {
        set((s) => ({
          blocks: s.blocks.map((b) =>
            b.id === blockId && b.kind === 'approval' && b.status === 'submitting'
              ? {
                  ...b,
                  status: 'pending' as const,
                  errorMessage: i18n.t('common:approvalNativeConfirmationCancelled')
                }
              : b
          )
        }))
        return
      }
      set((s) => ({
        blocks: s.blocks.map((b) =>
          b.id === blockId && b.kind === 'approval' && b.status === 'submitting'
            ? { ...b, status: decision === 'allow' ? ('allowed' as const) : ('denied' as const) }
            : b
        )
      }))
    } catch (e) {
      const stillSubmitting = get().blocks.some((b) =>
        b.id === blockId && b.kind === 'approval' && b.status === 'submitting'
      )
      if (!stillSubmitting) return
      const msg = formatRuntimeError(e)
      void window.kunGui.logError('approval', 'Failed to submit approval decision', {
        message: msg,
        blockId
      }).catch(() => undefined)
      set((s) => ({
        error: msg,
        ...(shouldOpenSettingsForError(e)
          ? { route: 'settings' as const, settingsSection: 'agents' as const }
          : {}),
        blocks: s.blocks.map((b) =>
          b.id === blockId && b.kind === 'approval' && b.status === 'submitting'
            ? { ...b, status: 'error' as const, errorMessage: msg }
            : b
        )
      }))
    }
  },

  resolveUserInput: async (blockId, action) => {
    const { blocks } = get()
    const block = blocks.find((b) => b.id === blockId)
    if (!block || block.kind !== 'user_input' || block.status !== 'pending') return
    const p = getProvider()
    try {
      if (action.kind === 'submit') {
        const state = get()
        if (typeof p.submitUserInputResponse !== 'function') {
          throw new Error(i18n.t('common:runtimeUserInputUnsupported'))
        }
        try {
          await p.submitUserInputResponse(block.requestId, action.answers)
        } catch (fallbackErr) {
          const activeThreadId = state.activeThreadId
          const currentTurnId = state.currentTurnId
          if (
            getRuntimeErrorCode(fallbackErr) === 'runtime_request_user_input_unsupported' &&
            typeof p.interruptTurn === 'function' &&
            activeThreadId &&
            currentTurnId
          ) {
            const followupText = buildFollowupMessageFromUserInput(block.questions, action.answers)
            set((s) => ({
              queuedMessages: [
                ...s.queuedMessages,
                {
                  id: `q-${Date.now()}-${s.queuedMessages.length}`,
                  text: followupText,
                  deliveryState: 'pending' as const
                }
              ],
              blocks: s.blocks.map((b) =>
                b.id === blockId && b.kind === 'user_input'
                  ? { ...b, status: 'submitted' as const, answers: action.answers }
                  : b
              )
            }))
            saveQueuedMessagesForThread(activeThreadId, get().queuedMessages)
            await p.interruptTurn(activeThreadId, currentTurnId)
            settleInterruptedTurn(set, get)
            void get().refreshThreads()
            void get().drainQueuedMessages()
            return
          }
          throw fallbackErr
        }
        if (get().busy) armBusyWatchdog(set, get)
        set((s) => ({
          blocks: s.blocks.map((b) =>
            b.id === blockId && b.kind === 'user_input'
              ? { ...b, status: 'submitted' as const, answers: action.answers }
              : b
          )
        }))
        return
      }

      if (typeof p.cancelUserInput !== 'function') {
        throw new Error(i18n.t('common:runtimeUserInputUnsupported'))
      }
      await p.cancelUserInput(block.requestId)
      set((s) => ({
        blocks: s.blocks.map((b) =>
          b.id === blockId && b.kind === 'user_input'
            ? { ...b, status: 'cancelled' as const }
            : b
        )
      }))
    } catch (e) {
      const msg = formatRuntimeError(e)
      void window.kunGui.logError('user-input', 'Failed to resolve user input', {
        message: msg,
        blockId
      }).catch(() => undefined)
      set((s) => ({
        error: msg,
        ...(shouldOpenSettingsForError(e)
          ? { route: 'settings' as const, settingsSection: 'agents' as const }
          : {}),
        blocks: s.blocks.map((b) =>
          b.id === blockId && b.kind === 'user_input'
            ? {
                ...b,
                // Live requests can be retried after a transport failure. History stays read-only.
                status: b.live === true && b.status === 'pending' ? 'pending' as const : 'error' as const,
                errorMessage: msg,
                // Keep the chosen answers on the record so the read-only bubble
                // still echoes what the user picked when a submit RPC fails,
                // mirroring the success / interrupt-fallback paths above.
                ...(action.kind === 'submit' ? { answers: action.answers } : {})
              }
            : b
        )
      }))
      throw e
    }
  },

  interrupt: async (options) => {
    const { activeThreadId, currentTurnId, busy } = get()
    if (!activeThreadId || (!currentTurnId && !busy)) return
    invalidatePendingTurnStarts()
    const p = getProvider()
    // Settle the UI before notifying the runtime: a slow or hung
    // interruptTurn must not keep the stop button unresponsive. The event
    // stream is aborted first because onDeltas/onTool flip `busy` back on
    // while the backend turn is still streaming.
    sseAbortRef.current?.abort()
    sseAbortRef.current = null
    settleInterruptedTurn(set, get)
    try {
      if (currentTurnId) {
        await p.interruptTurn(activeThreadId, currentTurnId, { discard: options?.discard === true })
      }
    } catch (e) {
      const msg = formatRuntimeError(e)
      void window.kunGui.logError('interrupt', 'Failed to interrupt turn', { message: msg }).catch(() => undefined)
      set({
        error: msg,
        ...(shouldOpenSettingsForError(e)
          ? { route: 'settings' as const, settingsSection: 'agents' as const }
          : {})
      })
    }
    void get().refreshThreads()
    // Re-sync from the runtime snapshot and re-subscribe the event stream
    // aborted above; recoverActiveTurn also drains queued messages once the
    // thread is idle. Skip when the user already moved on to another thread
    // or a newer stream owns the subscription.
    if (get().activeThreadId === activeThreadId && sseAbortRef.current === null) {
      await get().recoverActiveTurn()
    }
  },

  cancelToolCall: async (threadId, turnId, callId) => {
    const normalizedThreadId = threadId.trim()
    const normalizedTurnId = turnId.trim()
    const normalizedCallId = callId.trim()
    if (!normalizedThreadId || !normalizedTurnId || !normalizedCallId) return false
    const p = getProvider()
    if (typeof p.cancelToolCall !== 'function') {
      set({ error: i18n.t('common:runtimeFeatureUnsupported') })
      return false
    }
    try {
      await p.cancelToolCall(normalizedThreadId, normalizedTurnId, normalizedCallId)
      return true
    } catch (e) {
      const msg = formatRuntimeError(e)
      void window.kunGui.logError('tool-cancel', 'Failed to cancel tool call', {
        message: msg,
        threadId: normalizedThreadId,
        turnId: normalizedTurnId,
        callId: normalizedCallId
      }).catch(() => undefined)
      set({
        error: msg,
        ...(shouldOpenSettingsForError(e)
          ? { route: 'settings' as const, settingsSection: 'agents' as const }
          : {})
      })
      return false
    }
  }
  }
}

export function createMaintenanceActions(
  context: StoreActionContext,
  dependencies: MaintenanceActionDependencies = {}
): Pick<ChatState, 'renameActiveThread' | 'renameThread' | 'pinThread' | 'archiveThread' | 'compactActiveThread' | 'archiveActiveThreadToTurn' | 'forkActiveThread' | 'forkThreadFromTurn' | 'setActiveThreadGoal' | 'setActiveThreadGoalStatus' | 'clearActiveThreadGoal' | 'setActiveThreadTodoStatus' | 'clearActiveThreadTodos' | 'syncPlanTodosFromMarkdown' | 'resumeSessionIntoThread' | 'clearDesignHistory' | 'deleteThread' | 'rewindAndResend' | 'rollbackWorkspaceToCheckpoint' | 'resolveApproval' | 'resolveUserInput' | 'interrupt' | 'cancelToolCall'> {
  return {
    ...createMaintenanceMetadataActions(context, dependencies),
    ...createMaintenanceSessionActions(context, dependencies),
    ...createMaintenanceRecoveryActions(context, dependencies),
    ...createMaintenanceInteractionActions(context, dependencies)
  }
}
