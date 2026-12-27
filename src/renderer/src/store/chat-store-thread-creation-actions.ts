import { currentStop, mainRun } from './turn-stop'
import { markThreadWorkspacePreparing } from './task-workspace-store'
import { mergePaginatedHistoryBlocks } from './chat-projection-history-merge'
import { startNewTaskTiming } from './new-task-timing'
import { seedEmptyThreadSnapshot } from './new-thread-snapshot'
import { codeThreadWorkspaceIntent } from './code-thread-workspace-intent'
import { getProvider } from '../agent/registry'
import { rendererRuntimeClient } from '../agent/runtime-client'
import {
  showWorkspaceMissingDialog,
  workspaceDirectoryExists,
  workspaceMissingError
} from '../lib/workspace-availability'
import i18n from '../i18n'
import { formatRuntimeError } from '../lib/format-runtime-error'
import { getDefaultThreadTitle } from '../lib/thread-title'
import { currentCodeWorkspaceRoot } from './chat-store-current-workspace'
import { additionalWorkspacesForThread, extraRootsForPrimary, isMultiRootWorktreeBlocked } from '../lib/code-workspace-folder-sets'
import { folderSetPrimaryForWorkspace } from '../lib/code-workspace-folder-lookup'
import { isInternalTemporaryWorkspace, normalizeWorkspaceRoot } from '../lib/workspace-path'
import { getKunRuntimeSettings } from '@shared/app-settings-kun-defaults'
import type { ChatState } from './chat-store-types'
import {
  fetchRuntimeQueuedTurnsBestEffort,
  pauseQueuedMessagesForInterrupt,
  reconcileQueuedMessages,
  saveQueuedMessagesForThread
} from './queued-message-persistence'
import {
  hydrateBlockModelLabels,
  rememberCodeWorkspaceRoots,
  rememberThreadComposerSelection
} from './chat-store-helpers'
import {
  codeRootsAfterRemoval,
  rememberRootForRestore,
  removedRegistryAfterRestore
} from './chat-store-navigation-workspace-removal'
import {
  findLatestUserBlockId,
  settlePendingRuntimeWorkAfterInterrupt,
  threadSnapshotLooksRunning
} from './chat-store-runtime-helpers'
import {
  adoptThreadCreationGuard,
  pendingThreadCreation,
  releaseThreadCreation,
  threadCreationIntentKey,
  trackThreadCreation
} from './thread-creation-intent'
import { reuseEmptySessionForNewTask } from './chat-store-new-session-reuse'
import { adoptBlankComposerDraft } from './composer-drafts'
import { bindDraftComposerSpeed, composerSpeedState } from './thread-composer-speed'
import { restoredLiveProjection } from './chat-store-live-projection'
import { recordComposerPredictionTurn } from './composer-prediction-turns'
import { clearBusyWatchdog, resetBusyRecoveryAttempts } from './chat-store-schedulers'
import {
  armBusyWatchdog,
  buildThreadEventSink,
  clearWatchedCompletionNotification,
  runtimeStreamRecoveringMessage,
  shouldOpenSettingsForError
} from './chat-store-runtime'
import { invalidateThreadSnapshot } from './thread-snapshot-cache'
import { subscribeThreadEventsWithRecovery } from './chat-store-thread-action-helpers'
import {
  consumeThreadTimelineHydration,
  runThreadRecovery
} from './thread-recovery-coordinator'
import { primaryAgentAvailableOnSurface } from '../lib/subagent-profile-surface'
import {
  type StoreActionContext,
  type ThreadActionRuntime
} from './chat-store-thread-actions-support'

export function createThreadCreationActions(
  context: StoreActionContext,
  runtime: ThreadActionRuntime
): Pick<ChatState, 'createThread' | 'createConversation' | 'recoverActiveTurn'> {
  const { set, get, sseAbortRef } = context
  const runCreateThread = async (
    options: NonNullable<Parameters<ChatState['createThread']>[0]> = {},
    stillWanted: () => boolean = () => options.activationGuard?.() !== false
  ): Promise<string | null> => {
    const creationState = { ...get() }
    const activationAllowed = (): boolean => stillWanted()
    if (get().runtimeConnection !== 'ready') {
      set({ error: i18n.t('common:runtimeActionNeedsConnection') })
      return null
    }
    const timing = startNewTaskTiming('createThread')
    try {
      const p = getProvider()
      const settings = await rendererRuntimeClient.getSettings()
      timing.step('settings')
      const runtime = getKunRuntimeSettings(settings)
      const activeThread = creationState.activeThreadId
        ? creationState.threads.find((thread) => thread.id === creationState.activeThreadId) ??
          (creationState.adeThreads ?? []).find((thread) => thread.id === creationState.activeThreadId)
        : null
      const isAdeThread = options.workspaceMode === 'ade'
      const requestedAgentSurface = options.conversation ? 'code' : options.agentSurface ?? 'code'
      // The history picker names its target explicitly. Do not silently attach a
      // different agent's persona, model or instructions from the blank composer.
      const pickedAgentId = options.agentId?.trim() || (!options.historySelection && get().composerAgentId?.trim()) || ''
      const nativeHistory = options.historySelection && options.credentialMode === 'native-login'
      const personaProfile = pickedAgentId
        ? settings.agents?.kun?.subagents?.profiles?.find(
          (profile) => profile.id === pickedAgentId &&
            primaryAgentAvailableOnSurface(profile, requestedAgentSurface)
        )
        : undefined
      // explicit pins (harness defaults via the one-to-one pickers)
      // outrank the persona/global defaults for the new thread's route.
      const initialModel = options.model?.trim() ||
        personaProfile?.model?.trim() || (nativeHistory ? '' : runtime.model.trim())
      const initialProviderId = options.providerId?.trim() ||
        personaProfile?.providerId?.trim() ||
        ((nativeHistory || personaProfile?.model?.trim() || options.model?.trim())
          ? '' : runtime.providerId.trim())
      const initialSelectionSource =
        personaProfile || options.model?.trim() ? 'user' as const : 'default' as const
      // 对话会话:不绑定项目文件夹,在 conversationWorkspaceRoot 下自动创建
      // 一个时间戳子目录作为工作目录(主进程负责实际建目录)。
      if (options.conversation) {
        if (!activationAllowed()) return null
        if (typeof window.kunGui === 'undefined' || typeof window.kunGui.createConversationWorkspace !== 'function') {
          set({ error: i18n.t('common:workspacePickerUnavailable') })
          return null
        }
        const created = await window.kunGui.createConversationWorkspace(
          settings.conversationWorkspaceRoot || undefined
        )
        if (!created.ok || !created.path) {
          set({ error: created.error || i18n.t('common:worktreeAcquireFailed') })
          return null
        }
        const t = await p.createThread({
          workspace: created.path,
          title: getDefaultThreadTitle(),
          mode: 'agent',
          agentSurface: 'code',
          ...(initialProviderId ? { providerId: initialProviderId } : {}),
          ...(initialModel ? { model: initialModel } : {}),
          ...(personaProfile ? {
            agentId: personaProfile.id,
            ...(personaProfile.systemPrompt ? { systemPrompt: personaProfile.systemPrompt } : {})
          } : {})
        })
        if (initialModel) {
          rememberThreadComposerSelection(
            t.id,
            initialModel,
            initialProviderId,
            initialSelectionSource
          )
        }
        const activate = activationAllowed()
        set((s) => ({
          ...(activate ? { activeThreadId: t.id, ...composerSpeedState() } : {}),
          ...(pickedAgentId && !options.agentId ? { composerAgentId: '' } : {}),
          threads: s.threads.some((thread) => thread.id === t.id) ? s.threads : [t, ...s.threads]
        }))
        if (activate) {
          seedEmptyThreadSnapshot(t)
          await get().selectThread(t.id)
          void get().refreshThreads()
        }
        return t.id
      }

      let workspaceRoot =
        normalizeWorkspaceRoot(options.workspaceRoot) ||
        (activeThread && !isInternalTemporaryWorkspace(activeThread.workspace)
          ? normalizeWorkspaceRoot(activeThread.workspace)
          : '') ||
        currentCodeWorkspaceRoot(creationState, settings)
      if (!workspaceRoot) {
        await get().chooseWorkspace({ createThreadAfter: true })
        return null
      }
      const workspaceExists = await workspaceDirectoryExists(workspaceRoot)
      timing.step('workspace')
      if (!workspaceExists) {
        set({ error: workspaceMissingError() })
        await showWorkspaceMissingDialog(workspaceRoot)
        return null
      }
      if (!activationAllowed()) return null
      // Creating a thread here is an explicit re-add for a removed project.
      // ADE threads do not enter Code's project/workspace bookkeeping.
      if (!isAdeThread) {
        const restoredRegistry = removedRegistryAfterRestore(workspaceRoot, get().removedCodeWorkspaces)
        const codeWorkspaceRoots = rememberRootForRestore(
          codeRootsAfterRemoval(get().codeWorkspaceRoots, restoredRegistry),
          workspaceRoot
        )
        set({ codeWorkspaceRoots, removedCodeWorkspaces: restoredRegistry })
      }
      const workspaceIntent = !isAdeThread && requestedAgentSurface === 'code'
        ? await codeThreadWorkspaceIntent({ state: creationState, workspaceRoot, provider: p,
          useWorktreePool: options.useWorktreePool === false &&
            creationState.composerIsolationExplicitWorkspaceRoot !== workspaceRoot
              ? undefined : options.useWorktreePool, worktreeBranch: options.worktreeBranch,
          stillCurrent: activationAllowed }) : undefined
      timing.step('project-defaults')
      if (workspaceIntent === null) return null
      const projectPrimary = folderSetPrimaryForWorkspace(workspaceRoot)
      const projectExtraRoots = projectPrimary
        ? extraRootsForPrimary(projectPrimary, creationState.codeWorkspaceFolderSets)
        : []
      if ((options.handoffId || options.resumeNativeHistory) &&
          (!activationAllowed() || projectExtraRoots.length || workspaceIntent?.isolation === 'worktree')) return null
      // A worktree only isolates the main repository. Never hand a worktree
      // conversation write access to extra source repositories implicitly:
      // the user must explicitly choose local folders or a single repository.
      if (isMultiRootWorktreeBlocked(projectExtraRoots.length,
        workspaceIntent?.isolation ?? (isAdeThread ? creationState.composerIsolation : undefined))) {
        set({ error: i18n.t('common:codeProjectWorktreeMultiRootBlocked') })
        return null
      }
      // Reuse is decided by what the thread actually is, not by whether the
      // project has defaults: an empty, untouched thread of this project and
      // surface is the right landing page for another New click.
      const reuseTargetId = await reuseEmptySessionForNewTask({
        get,
        set,
        provider: p,
        workspaceRoot,
        isAdeThread,
        requestedAgentSurface,
        worktreeIntent: workspaceIntent?.isolation === 'worktree',
        forceNew: options.forceNew === true,
        conversation: options.conversation,
        agentId: options.agentId,
        harnessId: options.harnessId,
        personaProfileId: personaProfile?.id,
        initialModel,
        initialProviderId,
        explicitSelection: Boolean(options.model?.trim() || personaProfile?.model?.trim()),
        activationAllowed,
        step: (name) => timing.step(name)
      })
      if (reuseTargetId) {
        timing.finish('reused a thread')
        return reuseTargetId
      }
      // Primary-agent persona snapshot: bind this thread to the picked
      // subagent profile and freeze its providerId / model / systemPrompt
      // at create time so later agent edits don't drift the thread.
      const t = await p.createThread({
        workspace: workspaceRoot,
        ...workspaceIntent?.createFields,
        ...(options.historySelection || options.handoffId ? { routeIntent: 'explicit' as const } : {}),
        // Prevent a late change in saved folder sets from expanding a reviewed handoff.
        ...(options.handoffId ? { additionalWorkspaces: [] } : {}),
        ...(projectExtraRoots.length > 0
          ? { additionalWorkspaces: additionalWorkspacesForThread(workspaceRoot, projectExtraRoots) }
          : {}),
        title: getDefaultThreadTitle(),
        mode: 'agent',
        agentSurface: requestedAgentSurface,
        ...(isAdeThread ? { workspaceMode: 'ade' as const } : {}),
        ...(options.harnessId?.trim() ? { harnessId: options.harnessId.trim() } : {}),
        ...(options.credentialMode ? { credentialMode: options.credentialMode } : {}),
        ...(options.accountId ? { accountId: options.accountId } : {}),
        ...(options.gatewayBinding ? { gatewayBinding: options.gatewayBinding } : {}),
        ...(initialProviderId ? { providerId: initialProviderId } : {}),
        ...(initialModel ? { model: initialModel } : {}),
        ...(personaProfile ? {
          agentId: personaProfile.id,
          ...(personaProfile.systemPrompt ? { systemPrompt: personaProfile.systemPrompt } : {})
        } : {})
      })
      timing.step('create')
      if (initialModel) {
        rememberThreadComposerSelection(
          t.id,
          initialModel,
          initialProviderId,
          initialSelectionSource,
          (options.handoffId || options.historySelection) && options.harnessId ? { harnessId: options.harnessId, credentialMode: options.credentialMode ?? '',
            gatewayBinding: options.gatewayBinding } : undefined
        )
      }
      // Register + activate optimistically before refreshing. A freshly created
      // Kun thread may not be listed until the first message is written.
      // Setting it active first lets refreshThreads preserve it in the sidebar.
      const activate = activationAllowed()
      const separateDraft = Boolean(options.separateDraft || options.historySelection || options.handoffId)
      const speed = activate && !separateDraft ? bindDraftComposerSpeed(t.id, get()) : undefined
      if (activate && !separateDraft) adoptBlankComposerDraft(get(), t.id)
      set((s) => ({
        // For handoffs, let selectThread park the original projection before committing the new ID.
        ...(activate && !separateDraft ? { activeThreadId: t.id, ...speed } : {}),
        ...(pickedAgentId && !options.agentId ? { composerAgentId: '' } : {}),
        ...(isAdeThread
          ? {
              adeThreads: (s.adeThreads ?? []).some((thread) => thread.id === t.id)
                ? s.adeThreads
                : [t, ...(s.adeThreads ?? [])]
            }
          : {
              codeWorkspaceRoots: rememberCodeWorkspaceRoots(
                s.codeWorkspaceRoots,
                [workspaceRoot]
              ),
              threads: s.threads.some((thread) => thread.id === t.id) ? s.threads : [t, ...s.threads]
            })
      }))
      if (workspaceIntent?.isolation === 'worktree') markThreadWorkspacePreparing(t.id, '')
      // The thread has no history yet: an empty seeded page lets selectThread
      // skip its timeline round trips and enable the composer at once.
      if (activate) seedEmptyThreadSnapshot(t)
      if (activate && separateDraft) {
        await get().selectThread(t.id, { selectionGuard: () => get().activeThreadId === t.id || activationAllowed() })
      } else if (activate) await get().selectThread(t.id)
      timing.step('select')
      if (workspaceIntent?.isolation === 'worktree') {
        await get().requestAdeThreadWorkspace(t.id, workspaceIntent.startFrom)
      }
      // The sidebar already lists the thread optimistically; the inventory
      // refresh must not hold the new conversation or callers awaiting its id.
      if (activate) void (isAdeThread ? get().refreshAdeThreads() : get().refreshThreads())
      timing.finish('created a thread')
      return t.id
    } catch (e) {
      set({
        error: formatRuntimeError(e),
        ...(shouldOpenSettingsForError(e)
          ? { route: 'settings' as const, settingsSection: 'agents' as const }
          : {})
      })
      return null
    }
  }

  return {
  createThread: async (options = {}) => {
    const intentKey = threadCreationIntentKey(options, get())
    const guard = (): boolean => options.activationGuard?.() !== false
    const shared = pendingThreadCreation(intentKey)
    if (shared) {
      // This click is now the newest owner of the shared creation, so its guard
      // decides whether the result still takes over the view.
      adoptThreadCreationGuard(intentKey, guard)
      const threadId = await shared.promise
      if (threadId && guard() && get().activeThreadId !== threadId) {
        const thread = get().threads.find((item) => item.id === threadId)
        if (thread) seedEmptyThreadSnapshot(thread)
        await get().selectThread(threadId)
      }
      return threadId
    }
    const creation = runCreateThread(options, () =>
      (pendingThreadCreation(intentKey)?.guard ?? guard)()
    )
    trackThreadCreation(intentKey, creation, guard)
    try {
      return await creation
    } finally {
      releaseThreadCreation(intentKey, creation)
    }
  },

  createConversation: async (options) => {
    await get().createThread({
      conversation: true,
      agentSurface: 'code',
      ...(options?.activationGuard ? { activationGuard: options.activationGuard } : {})
    })
  },

  recoverActiveTurn: async (options) => {
    const state = get()
    if (!state.activeThreadId) return false
    const stop = currentStop(mainRun(state))
    // A pre-admission idle snapshot cannot prove a pending start was cancelled.
    if (stop && !state.currentTurnId) return true
    const { activeThreadId } = state
    return runThreadRecovery(
      activeThreadId,
      options?.reason ?? 'runtime_restart',
      async (recoverySignal) => {
    // Recovery results are bound to the thread selected when the request
    // started. If the user switches to another thread or starts a newer turn
    // while the detail is in flight, never commit this stale projection.
    const recoveryGeneration = ++runtime.threadSelectionGeneration
    const recoveryStillCurrent = (): boolean =>
      recoveryGeneration === runtime.threadSelectionGeneration &&
      get().activeThreadId === activeThreadId && get().currentTurnId === state.currentTurnId &&
      get().busy === state.busy
    const p = getProvider()
    sseAbortRef.current?.abort()
    sseAbortRef.current = null
    clearBusyWatchdog()
    set({ error: runtimeStreamRecoveringMessage(), ...(state.busy ? { busyUnconfirmed: true } : {}) })
    try {
      const forceTimeline = Boolean(stop) || options?.forceTimeline === true ||
        consumeThreadTimelineHydration(activeThreadId)
      if (!forceTimeline && state.blocks.length > 0 && state.lastSeq >= 0) {
        try {
          const runtimeState = await p.getThreadState(activeThreadId, { signal: recoverySignal })
          recoverySignal.throwIfAborted()
          if (!recoveryStillCurrent()) return state.busy
          const executionTurnId = runtimeState.activeTurn !== undefined
            ? runtimeState.activeTurn?.id ?? null : runtimeState.latestTurnId
          const latestTurnMatches = !state.currentTurnId || !executionTurnId ||
            executionTurnId === state.currentTurnId
          const cursorRetained = (runtimeState.replayFloorSeq ?? 0) <= state.lastSeq + 1
          if (runtimeState.latestSeq >= state.lastSeq && latestTurnMatches && cursorRetained) {
            const runtimeBusy = runtimeState.activeTurn !== undefined ? Boolean(runtimeState.activeTurn) : runtimeState.status === 'running' ||
              runtimeState.latestTurnStatus === 'queued' ||
              runtimeState.latestTurnStatus === 'running'
            const replayPending = runtimeState.latestSeq > state.lastSeq
            const busy = runtimeBusy || (state.busy && replayPending)
            const before = get()
            set((snapshot) => ({
              busy,
              busyUnconfirmed: busy,
              ...(busy
                ? {
                    currentTurnId: runtimeState.activeTurn !== undefined
                      ? runtimeState.activeTurn?.id ?? snapshot.currentTurnId
                      : runtimeState.latestTurnId ?? snapshot.currentTurnId,
                    currentTurnOrchestration: runtimeState.activeTurn !== undefined
                      ? runtimeState.activeTurn?.orchestration ?? snapshot.currentTurnOrchestration ?? null
                      : runtimeState.latestTurnOrchestration ?? snapshot.currentTurnOrchestration ?? 'direct'
                  }
                : {
                    error: snapshot.error === runtimeStreamRecoveringMessage() ? null : snapshot.error,
                    blocks: settlePendingRuntimeWorkAfterInterrupt(snapshot.blocks),
                    threadLoadingId: snapshot.threadLoadingId === activeThreadId ? null : snapshot.threadLoadingId,
                    currentTurnId: null, currentTurnOrchestration: null, currentTurnUserId: null, currentTurnStartedAtMs: null,
                    threads: snapshot.threads.map((t) => t.id === activeThreadId ? { ...t, status: t.archived ? t.status : 'idle' } : t),
                    adeThreads: (snapshot.adeThreads ?? []).map((t) => t.id === activeThreadId ? { ...t, status: t.archived ? t.status : 'idle' } : t)
                  })
            }))
            if (!busy && before.busy && runtimeState.latestTurnStatus === 'completed' &&
                runtimeState.latestTurnId && runtimeState.latestTurnId === before.currentTurnId) {
              recordComposerPredictionTurn(activeThreadId, runtimeState.latestTurnId)
            }
            const ac = new AbortController()
            recoverySignal.addEventListener('abort', () => ac.abort(), { once: true })
            sseAbortRef.current = ac
            const sink = buildThreadEventSink(set, get, {
              threadId: activeThreadId,
              signal: ac.signal,
              sinceSeq: state.lastSeq,
              awaitReplaySynchronization: busy
            })
            subscribeThreadEventsWithRecovery(p, activeThreadId, state.lastSeq, sink, ac.signal, get)
            if (busy) armBusyWatchdog(set, get)
            else {
              resetBusyRecoveryAttempts()
              void get().drainQueuedMessages?.()
            }
            return busy
          }
        } catch (error) {
          if (recoverySignal.aborted) return get().busy
          // A lightweight state probe is an optimization. Fall through to one
          // coordinated timeline hydration when it is unavailable or stale.
        }
      }
      const {
        activeTurn,
        blocks: rawBlocks,
        latestSeq,
        threadStatus,
        latestTurnId,
        latestTurnStatus,
        latestTurnOrchestration,
        latestUserMessageId,
        latestTurnStartedAtMs,
        turnDurationByUserId = {},
        goal,
        todos,
        historyCursor,
        hasMoreHistory = false,
        liveProjection
      } = await p.getThreadDetail(activeThreadId, {
        signal: recoverySignal,
        priority: 'foreground'
      })
      if (!recoveryStillCurrent()) return state.busy
      const loaded = hydrateBlockModelLabels(activeThreadId, rawBlocks)
      const busy = activeTurn !== undefined ? Boolean(activeTurn)
        : threadSnapshotLooksRunning(loaded, threadStatus, latestTurnStatus)
      // The server has settled but a tool/approval/user_input block may still be
      // open (e.g. a delegate_task interrupted by a runtime restart). Settle it,
      // otherwise threadHasPendingRuntimeWork stays true and the queued message
      // we are recovering re-queues forever instead of draining (KunAgent/Kun#621).
      const blocks = busy ? loaded : settlePendingRuntimeWorkAfterInterrupt(loaded)
      const currentTurnUserId = busy
        ? state.currentTurnUserId ?? latestUserMessageId ?? findLatestUserBlockId(blocks)
        : null
      // The detail response is authoritative for the running turn; a stale local
      // currentTurnId from a previous recovery attempt must not win over it.
      const currentTurnId = activeTurn !== undefined
        ? activeTurn?.id ?? null : busy ? latestTurnId ?? state.currentTurnId ?? null : null
      if (stop && !busy && activeTurn !== null && !(latestTurnId === state.currentTurnId &&
        ['completed', 'failed', 'aborted'].includes(latestTurnStatus ?? ''))) {
        throw new Error('Runtime did not confirm the turn status')
      }
      const runtimeQueue = await fetchRuntimeQueuedTurnsBestEffort(p, activeThreadId)
      if (!recoveryStillCurrent()) return get().busy
      const reconciled = reconcileQueuedMessages(
        get().queuedMessages,
        { busy, turnId: currentTurnId, blocks }, runtimeQueue
      )
      const completedNaturally = latestTurnId === state.currentTurnId && latestTurnStatus === 'completed'
      const queuedMessages = stop && !busy && !completedNaturally
        ? pauseQueuedMessagesForInterrupt(reconciled) : reconciled

      const before = get()
      set((snapshot) => {
        const mergedHistory = mergePaginatedHistoryBlocks({
          current: snapshot.activeThreadId === activeThreadId ? snapshot.blocks : [],
          currentHasMore: snapshot.threadHasMoreHistory,
          currentCursor: snapshot.threadHistoryCursor,
          incoming: blocks,
          incomingHasMore: hasMoreHistory,
          incomingCursor: historyCursor
        })
        const watchTurnCompletion = { ...(snapshot.watchTurnCompletion ?? {}) }
        if (!busy) {
          delete watchTurnCompletion[activeThreadId]
          clearWatchedCompletionNotification(activeThreadId)
          invalidateThreadSnapshot(activeThreadId)
        }
        return {
          activeThreadId,
          threadLoadingId: !busy && snapshot.threadLoadingId === activeThreadId
            ? null : snapshot.threadLoadingId,
          activeThreadGoal: goal ?? null,
          activeThreadTodos: todos ?? null,
          threadHistoryCursor: mergedHistory.threadHistoryCursor,
          threadHasMoreHistory: mergedHistory.threadHasMoreHistory,
          threadHistoryLoading: false,
          blocks: mergedHistory.blocks,
          lastSeq: latestSeq,
          ...restoredLiveProjection(latestSeq, busy ? liveProjection : undefined),
          error: busy ? runtimeStreamRecoveringMessage() : null,
          busy,
          ...(!busy || currentTurnId !== state.currentTurnId ||
            (stop?.phase === 'unconfirmed' && stop === snapshot.turnStop) ? { turnStop: null } : {}),
          ...(stop && !busy && state.currentTurnId
            ? { lastSettledTurnId: `${activeThreadId}:${state.currentTurnId}` } : {}),
          // Recovery re-read a persisted snapshot; its running claim stays
          // unconfirmed until the live stream proves the turn is alive.
          busyUnconfirmed: busy,
          currentTurnId,
          currentTurnOrchestration: activeTurn !== undefined
            ? activeTurn?.orchestration ?? null : busy ? latestTurnOrchestration ?? 'direct' : null,
          currentTurnUserId,
          currentTurnStartedAtMs: busy ? latestTurnStartedAtMs ?? null : null,
          turnDurationByUserId,
          queuedMessages,
          watchTurnCompletion,
          threads: snapshot.threads.map((thread) => thread.id === activeThreadId
            ? {
                ...thread,
                status: thread.archived ? thread.status : busy ? 'running' : 'idle',
                ...(latestTurnId ? { latestTurnId } : {}),
                ...(latestTurnStatus && (busy || latestTurnStatus !== 'queued')
                  ? { latestTurnStatus }
                  : latestTurnStatus === 'queued' && !busy
                    ? { latestTurnStatus: undefined }
                    : {})
              }
            : thread),
          adeThreads: (snapshot.adeThreads ?? []).map((thread) => thread.id === activeThreadId
            ? {
                ...thread,
                status: thread.archived ? thread.status : busy ? 'running' : 'idle',
                ...(latestTurnId ? { latestTurnId } : {}),
                ...(latestTurnStatus && (busy || latestTurnStatus !== 'queued')
                  ? { latestTurnStatus }
                  : latestTurnStatus === 'queued' && !busy
                    ? { latestTurnStatus: undefined }
                    : {})
              }
            : thread)
        }
      })
      if (!busy && before.busy && latestTurnStatus === 'completed' &&
          latestTurnId && latestTurnId === before.currentTurnId) {
        recordComposerPredictionTurn(activeThreadId, latestTurnId)
      }
      saveQueuedMessagesForThread(activeThreadId, queuedMessages)

      const ac = new AbortController()
      sseAbortRef.current = ac
      const sink = buildThreadEventSink(set, get, {
        threadId: activeThreadId,
        signal: ac.signal,
        sinceSeq: latestSeq,
        awaitReplaySynchronization: busy
      })
      subscribeThreadEventsWithRecovery(p, activeThreadId, latestSeq, sink, ac.signal, get)
      if (busy) {
        armBusyWatchdog(set, get)
      } else {
        resetBusyRecoveryAttempts()
      }
      if (get().queuedMessages.length > 0) void get().drainQueuedMessages()
      return busy
    } catch (e) {
      if (recoverySignal.aborted) return get().busy
      if (!recoveryStillCurrent()) return state.busy
      set({
        error: formatRuntimeError(e),
        ...(shouldOpenSettingsForError(e)
          ? { route: 'settings' as const, settingsSection: 'agents' as const }
          : {})
      })
      if (state.busy) armBusyWatchdog(set, get)
      return state.busy
    }
      }
    )
  },
  }
}
