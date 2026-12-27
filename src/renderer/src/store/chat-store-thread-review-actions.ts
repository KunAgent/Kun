import type { ReviewTarget } from '../agent/types'
import { getProvider } from '../agent/registry'
import { rendererRuntimeClient } from '../agent/runtime-client'
import i18n from '../i18n'
import { formatRuntimeError } from '../lib/format-runtime-error'
import { currentCodeWorkspaceRoot } from './chat-store-current-workspace'
import type { ChatState } from './chat-store-types'
import { bindDraftComposerSpeed } from './thread-composer-speed'
import {
  accountIdForComposerSelection,
  composerReasoningEffortForSelection,
  optimisticUserModelLabel,
  rememberCodeWorkspaceRoots,
  rememberTurnModel
} from './chat-store-helpers'
import {
  findReusableEmptyThreadId,
  threadHasPendingRuntimeWork
} from './chat-store-runtime-helpers'
import { emptyLiveProjection } from './chat-store-live-projection'
import { clearBusyWatchdog, resetBusyRecoveryAttempts } from './chat-store-schedulers'
import {
  armBusyWatchdog,
  buildThreadEventSink,
  isCodeThread,
  shouldOpenSettingsForError
} from './chat-store-runtime'
import {
  ensureRuntimeProviderForSend,
  subscribeThreadEventsWithRecovery
} from './chat-store-thread-action-helpers'
import {
  type StoreActionContext,
  type ThreadActionRuntime
} from './chat-store-thread-actions-support'

export function createThreadReviewActions(
  context: StoreActionContext,
  runtime: ThreadActionRuntime
): Pick<ChatState, 'reviewActiveThread'> {
  const { set, get, sseAbortRef } = context
  return {
  reviewActiveThread: async (target: ReviewTarget) => {
    if (get().runtimeConnection !== 'ready') {
      set({ error: i18n.t('common:runtimeActionNeedsConnection') })
      return false
    }
    const p = getProvider()
    if (typeof p.reviewThread !== 'function') {
      set({ error: i18n.t('common:reviewUnavailable') })
      return false
    }
    if (get().busy || threadHasPendingRuntimeWork(get().blocks)) {
      set({ error: i18n.t('common:composerQueuePlaceholder') })
      return false
    }
    const composerModel = get().composerModel.trim()
    const composerProviderId = get().composerProviderId.trim()
    const composerAccountId = accountIdForComposerSelection(
      get().composerModelGroups,
      composerProviderId,
      composerModel
    )
    const composerReasoningEffort = composerReasoningEffortForSelection(
      get().composerModelGroups,
      composerModel,
      composerProviderId
    )
    let activeThreadId = get().activeThreadId
    try {
      if (!activeThreadId) {
        const settings = await rendererRuntimeClient.getSettings()
        const workspaceRoot = currentCodeWorkspaceRoot(get(), settings)
        if (!workspaceRoot) {
          set({ error: i18n.t('common:workspaceRequiredToCreateThread') })
          return false
        }
        const codeWorkspaceRoots = rememberCodeWorkspaceRoots(get().codeWorkspaceRoots, [workspaceRoot])
        set({ codeWorkspaceRoots })
        const reusableThreadId = await findReusableEmptyThreadId(
          get(),
          p,
          workspaceRoot,
          (thread) => isCodeThread(thread, get().clawChannels)
        )
        const createdThread =
          reusableThreadId == null
            ? await p.createThread({
                workspace: workspaceRoot,
                title: i18n.t('common:slashCommandReviewTitle'),
                ...(composerModel ? { model: composerModel } : {}),
                ...(composerProviderId ? { providerId: composerProviderId } : {}),
                ...(composerAccountId ? { accountId: composerAccountId } : {}),
                mode: 'agent'
              })
            : null
        activeThreadId = reusableThreadId ?? createdThread?.id ?? null
        if (!activeThreadId) throw new Error('Failed to resolve target thread id.')
        const speed = bindDraftComposerSpeed(activeThreadId, get())
        set((s) => ({
          activeThreadId,
          ...speed,
          codeWorkspaceRoots: rememberCodeWorkspaceRoots(s.codeWorkspaceRoots, [workspaceRoot, createdThread?.workspace]),
          lastSeq: 0,
          inspectorSelectedId: null,
          threads:
            createdThread && !s.threads.some((thread) => thread.id === createdThread.id)
              ? [createdThread, ...s.threads]
              : s.threads
        }))
      }
      const threadSnap = get().threads.find((thread) => thread.id === activeThreadId)
      const userModelChip = optimisticUserModelLabel(composerModel, threadSnap?.model)
      const seqAtSend = get().lastSeq
      resetBusyRecoveryAttempts()
      sseAbortRef.current?.abort()
      sseAbortRef.current = null
      clearBusyWatchdog()
      set({
        busy: true,
        busyUnconfirmed: false,
        ...emptyLiveProjection(seqAtSend),
        error: null,
        currentTurnId: null,
        currentTurnOrchestration: 'direct',
        currentTurnUserId: null,
        currentTurnStartedAtMs: null
      })
      await ensureRuntimeProviderForSend({
        providerId: composerProviderId,
        model: composerModel
      })
      const { turnId, userMessageItemId } = await p.reviewThread(activeThreadId, target, {
        ...(composerModel ? { model: composerModel } : {}),
        ...(composerProviderId ? { providerId: composerProviderId } : {}),
        ...(composerAccountId ? { accountId: composerAccountId } : {}),
        reasoningEffort: composerReasoningEffort
      })
      if (userMessageItemId && userModelChip) {
        rememberTurnModel(activeThreadId, userMessageItemId, userModelChip)
      }
      // Re-baseline the shared delta floor to this send's since_seq right
      // before the sink opens, so a replayed backlog can't re-append text.
      // Project the accepted review turn so a stale previous-turn summary
      // cannot make this thread look idle/completed while it streams.
      set((s) => ({
        currentTurnId: turnId,
        threads: s.threads.map((thread) => thread.id === activeThreadId
          ? {
              ...thread,
              status: thread.archived ? thread.status : 'running',
              latestTurnId: turnId,
              latestTurnStatus: 'running'
            }
          : thread)
      }))
      const ac = new AbortController()
      sseAbortRef.current = ac
      const sink = buildThreadEventSink(set, get, { threadId: activeThreadId, signal: ac.signal, sinceSeq: seqAtSend })
      subscribeThreadEventsWithRecovery(p, activeThreadId, seqAtSend, sink, ac.signal, get)
      armBusyWatchdog(set, get)
      await get().refreshThreads()
      return true
    } catch (e) {
      clearBusyWatchdog()
      set({
        error: formatRuntimeError(e),
        busy: false,
        busyUnconfirmed: false,
        currentTurnId: null,
        currentTurnOrchestration: null,
        currentTurnUserId: null,
        currentTurnStartedAtMs: null,
        ...(shouldOpenSettingsForError(e)
          ? { route: 'settings' as const, settingsSection: 'agents' as const }
          : {})
      })
      await get().refreshThreads()
      return false
    }
  },
  }
}
