import { getProvider } from '../agent/registry'
import { composerSpeedState } from './thread-composer-speed'
import { adoptBlankComposerDraft } from './composer-drafts'
import { rendererRuntimeClient } from '../agent/runtime-client'
import i18n from '../i18n'
import {
  applyChatContentMaxWidth,
  applyCursorSpotlight,
  applyCursorSpotlightColor,
  applyDarkUiColors,
  applyStreamingTextEffect,
  applyTheme,
  applyUiFontScale,
  applyWriteTypography
} from '../lib/apply-theme'
import { applyColorPalette, migrateLegacyRetromaPalette } from '../lib/color-palettes'
import { isAppQuitting, markAppQuitting } from '../lib/app-quitting'
import { formatRuntimeError } from '../lib/format-runtime-error'
import { formatWorkspacePickerError } from '../lib/format-workspace-picker-error'
import { withNativeDialog } from '../lib/native-dialog-activity'
import { readRemoteLocaleOverride } from '../lib/remote-mobile'
import {
  effectiveCodeWorkspaceRoot,
  readRemovedCodeWorkspaces
} from '../lib/removed-code-workspaces'
import { primaryAgentAvailableOnSurface } from '../lib/subagent-profile-surface'
import { readThreadWorktreeRegistry } from '../lib/thread-worktree-registry'
import {
  showWorkspaceMissingDialog,
  workspaceDirectoryExists,
  workspaceMissingError
} from '../lib/workspace-availability'
import { workspaceLabelFromPath } from '../lib/workspace-label'
import {
  isClawWorkspacePath,
  isConversationWorkspacePath,
  isInternalDeepSeekGuiWorkspace,
  normalizeWorkspaceRoot,
  workspaceRootIdentityKey
} from '../lib/workspace-path'
import { resolveProjectWorkspacePath } from '../lib/worktree-project-path'
import { persistDesignChatMetaForDoc } from '../design/design-chat-transcript'
import {
  DESIGN_ASSISTANT_THREAD_TITLE,
  activeDesignThreadForWorkspace,
  designDocKey,
  forgetDesignThread,
  markDesignThread,
  readDesignThreadRegistry,
  saveDesignThreadRegistry
} from '../design/design-thread-registry'
import { readSddThreadRegistry } from '../sdd/sdd-thread-registry'
import {
  WRITE_ASSISTANT_THREAD_TITLE,
  hydrateWriteThreadRegistry,
  markWriteThread,
  readWriteThreadRegistry,
  saveWriteThreadRegistry,
  writeThreadBelongsToWorkspace
} from '../write/write-thread-registry'
import { useWriteWorkspaceStore } from '../write/write-workspace-store'
import { beginWorkSessionTransition, currentWorkSessionId, useWorkSessionStore } from '../write/work-session-store'
import type { ChatState, ChatStoreGet, ChatStoreSet } from './chat-store-types'
import { createAdeActions } from './chat-store-ade-actions'
import {
  readCodeWorkspaceRoots,
  reconcileCodeWorkspaceRoots,
  rememberThreadComposerSelection,
  saveCodeWorkspaceRoots
} from './chat-store-helpers'
import {
  codeRootsAfterRemoval,
  createRemoveWorkspaceAction,
  rememberRootForRestore,
  removedRegistryAfterRestore,
  threadBelongsToRemovedCodeProject
} from './chat-store-navigation-workspace-removal'
import {
  isCodeSidebarThread,
  isCodeThread,
  latestThread,
  readActiveWriteWorkspace,
  readWriteWorkspaceSelection,
  runtimeErrorDetail,
  shouldOpenSettingsForError,
  syncTurnCompletionPoll,
  turnCompleteNotificationSource,
  watchTurnCompletionNotification
} from './chat-store-runtime'
import { clearedThreadSelection, threadBelongsToWorkspace } from './chat-store-runtime-helpers'
import {
  cancelOfflineRuntimeProbe,
  clearBusyWatchdog,
  resetBusyRecoveryAttempts,
  scheduleOfflineRuntimeProbe,
  scheduleStartupRuntimeProbe,
  stopTurnCompletionPoll
} from './chat-store-schedulers'
import { teardownAllSideSubscriptions } from './chat-store-side-runtime'
import { createWorkspaceFolderActions } from './chat-store-workspace-folder-actions'
import { useReviewStore } from './review-store'
import { threadWorkspacePreparing, useTaskWorkspaceStore } from './task-workspace-store'
import { loadMoreThreads as loadMoreThreadsAction } from './chat-store-thread-pagination'
import { createRefreshThreadsAction } from './chat-store-thread-refresh'
import { cacheEntriesToThreads, loadThreadListCache } from './thread-list-cache'
import { invalidateThreadSnapshot } from './thread-snapshot-cache'

type SseAbortRef = { current: AbortController | null }

type StoreActionContext = {
  set: ChatStoreSet
  get: ChatStoreGet
  sseAbortRef: SseAbortRef
}

export function createNavigationModeActions(
  { set, get, sseAbortRef }: StoreActionContext
): Pick<ChatState, 'openCode' | 'openAde' | 'startAdeDraft' | 'openDesign' | 'clearActiveThreadSelection' | 'openWrite' | 'ensureWriteThreadForWorkspace' | 'createWriteThread' | 'selectWriteThread' | 'ensureDesignThreadForWorkspace' | 'createDesignThread'> {
  const clearSelection = (patch: Partial<ChatState>): void => {
    const state = get()
    if (!state.activeThreadId && state.blocks.length === 0 && !state.busy) {
      set({ ...composerSpeedState(), ...patch })
      return
    }
    const nextWatch = { ...state.watchTurnCompletion }
    if (state.activeThreadId && state.busy) {
      nextWatch[state.activeThreadId] = true
      watchTurnCompletionNotification(
        state.activeThreadId,
        Date.now(),
        turnCompleteNotificationSource(state.activeThreadId, state)
      )
    }
    sseAbortRef.current?.abort()
    sseAbortRef.current = null
    clearBusyWatchdog()
    set({
      ...clearedThreadSelection(),
      watchTurnCompletion: nextWatch,
      ...patch
    })
    syncTurnCompletionPoll(set, get)
  }
  return {
  openCode: async (options) => {
    const activationAllowed = (): boolean => options?.activationGuard?.() !== false
    if (!activationAllowed()) return
    const state = get()
    // A canvas card can create the first Code thread in the background. Do not
    // attach the blank Code composer's draft to it via the latest-thread fallback.
    if (state.route === 'canvas' && !state.activeThreadId && !state.lastCodeThreadId) {
      set({ route: 'chat' })
      return
    }
    const designRegistry = readDesignThreadRegistry()
    const writeRegistry = readWriteThreadRegistry()
    const sddRegistry = readSddThreadRegistry()
    const worktreeRegistry = readThreadWorktreeRegistry().worktrees
    const activeThread = state.activeThreadId
      ? state.threads.find((thread) => thread.id === state.activeThreadId) ?? null
      : null
    // 当前会话已经是 Code 工作台会话(含仍处于需求阶段的需求 AI 会话)时保持不动。
    if (
      activeThread &&
      activeThread.archived !== true &&
      !threadBelongsToRemovedCodeProject(
        activeThread,
        state.removedCodeWorkspaces,
        worktreeRegistry[activeThread.id]
      ) &&
      isCodeSidebarThread(activeThread, state.clawChannels, writeRegistry, designRegistry, sddRegistry)
    ) {
      if (activationAllowed()) set({ route: 'chat' })
      return
    }

    // 返回 Code 工作台时优先恢复上次选中的会话,而不是默认选择更新时间最新的会话。
    const rememberedId = state.lastCodeThreadId?.trim()
    const rememberedThread = rememberedId
      ? state.threads.find((thread) => thread.id === rememberedId) ?? null
      : null
    const rememberedIsCodeTarget = rememberedThread != null &&
      rememberedThread.archived !== true &&
      !threadBelongsToRemovedCodeProject(
        rememberedThread,
        state.removedCodeWorkspaces,
        worktreeRegistry[rememberedThread.id]
      ) &&
      isCodeSidebarThread(rememberedThread, state.clawChannels, writeRegistry, designRegistry, sddRegistry)

    if (!activationAllowed()) return
    set({ route: 'chat' })
    if (rememberedThread && rememberedIsCodeTarget && state.runtimeConnection === 'ready') {
      await get().selectThread(rememberedThread.id, {
        selectionGuard: activationAllowed
      })
      return
    }

    if (state.runtimeConnection === 'ready') {
      const codeThreads = state.threads.filter((thread) =>
        !threadBelongsToRemovedCodeProject(
          thread,
          state.removedCodeWorkspaces,
          worktreeRegistry[thread.id]
        ) &&
        isCodeThread(thread, state.clawChannels, writeRegistry, designRegistry, sddRegistry)
      )
      const selectedWorkspace = normalizeWorkspaceRoot(state.workspaceRoot)
      const target =
        latestThread(codeThreads.filter((thread) => threadBelongsToWorkspace(thread, selectedWorkspace))) ??
        latestThread(codeThreads)
      if (target) {
        await get().selectThread(target.id, { selectionGuard: activationAllowed })
        return
      }
    }

    if (!activationAllowed()) return
    sseAbortRef.current?.abort()
    sseAbortRef.current = null
    clearBusyWatchdog()
    const nextWatch = { ...state.watchTurnCompletion }
    if (state.activeThreadId && state.busy) {
      nextWatch[state.activeThreadId] = true
      watchTurnCompletionNotification(
        state.activeThreadId,
        Date.now(),
        turnCompleteNotificationSource(state.activeThreadId, state)
      )
    }
    set({
      ...clearedThreadSelection(),
      route: 'chat',
      watchTurnCompletion: nextWatch
    })
    syncTurnCompletionPoll(set, get)
  },

  openAde: async (options) => {
    if (options?.activationGuard?.() === false) return
    const state = get()
    const legacyThreads = (state.adeThreads ?? []).filter((thread) => !thread.archived)
    if (state.adeDraftOpen && !state.activeThreadId) {
      set({ route: 'chat' })
      return
    }
    const active = legacyThreads.find((thread) => thread.id === state.activeThreadId)
    const remembered = legacyThreads.find((thread) => thread.id === state.lastAdeThreadId)
    const target = active ?? remembered ?? latestThread(legacyThreads)
    if (target) {
      set((current) => ({
        route: 'chat',
        adeDraftOpen: false,
        ...(current.adeDraftOpen ? { adeDraftRevision: current.adeDraftRevision + 1 } : {}),
        threads: current.threads.some((thread) => thread.id === target.id)
          ? current.threads : [target, ...current.threads],
        lastCodeThreadId: target.id
      }))
      if (!active && state.runtimeConnection === 'ready') {
        await get().selectThread(target.id, { selectionGuard: options?.activationGuard })
      }
      return
    }
    // Old links keep their thread ids but use the ordinary Code fallback.
    await get().openCode(options)
  },

  startAdeDraft: () => {
    clearSelection({
      route: 'chat', adeDraftOpen: true, adeDraftRevision: get().adeDraftRevision + 1,
      composerCollaborationEnabled: true,
      composerProjectDefaults: null,
      composerRouteExplicitWorkspaceRoot: '',
      composerProjectCollaborationExplicitWorkspaceRoot: ''
    })
  },

  openDesign: () => {
    // Standalone Design is a legacy route. Preserve the selected conversation
    // and expose it through the shared Code workbench instead.
    set({ route: 'chat' })
  },

  clearActiveThreadSelection: () => {
    const state = get()
    clearSelection({
      adeDraftOpen: false,
      ...(state.adeDraftOpen ? { adeDraftRevision: state.adeDraftRevision + 1 } : {})
    })
  },

  openWrite: async (options) => {
    const activationAllowed = (): boolean => options?.activationGuard?.() !== false
    if (!activationAllowed()) return
    const initial = get()
    const { selectedWorkspace, writeWorkspaceRoots } = await readWriteWorkspaceSelection(initial.workspaceRoot)
    const state = get()
    // Direct route changes (such as Chats) do not use the Code/Work activation guard.
    if (!activationAllowed() || state.route !== initial.route) return
    const registry = hydrateWriteThreadRegistry(
      state.threads,
      selectedWorkspace ? [selectedWorkspace, ...writeWorkspaceRoots] : writeWorkspaceRoots
    )
    saveWriteThreadRegistry(registry)
    const activeThread = state.activeThreadId
      ? state.threads.find((thread) => thread.id === state.activeThreadId) ?? null
      : null
    // A Work session opened from elsewhere (a notification, search) becomes
    // the space's current session; otherwise the space's current session
    // comes back, and a space without one opens on a draft (the home).
    if (
      activeThread &&
      activeThread.archived !== true &&
      selectedWorkspace &&
      writeThreadBelongsToWorkspace(activeThread, selectedWorkspace, registry)
    ) {
      if (!activationAllowed()) return
      useWorkSessionStore.getState().select(selectedWorkspace, activeThread.id)
      set({ route: 'write' })
      return
    }

    const currentId = selectedWorkspace ? currentWorkSessionId(selectedWorkspace) : ''
    const target = currentId
      ? state.threads.find((thread) => thread.id === currentId && thread.archived !== true) ?? null
      : null

    if (!activationAllowed()) return
    set({ route: 'write' })
    if (target && state.runtimeConnection === 'ready') {
      await get().selectThread(target.id, { selectionGuard: activationAllowed })
      return
    }

    if (!activationAllowed()) return
    sseAbortRef.current?.abort()
    sseAbortRef.current = null
    clearBusyWatchdog()
    const nextWatch = { ...state.watchTurnCompletion }
    if (state.activeThreadId && state.busy) {
      nextWatch[state.activeThreadId] = true
      watchTurnCompletionNotification(
        state.activeThreadId,
        Date.now(),
        turnCompleteNotificationSource(state.activeThreadId, state)
      )
    }
    set({
      ...clearedThreadSelection(),
      route: 'write',
      watchTurnCompletion: nextWatch
    })
    syncTurnCompletionPoll(set, get)
  },

  ensureWriteThreadForWorkspace: async (workspaceRoot, activeFilePath) => {
    const state = get()
    const targetWorkspace = normalizeWorkspaceRoot(workspaceRoot) || (await readActiveWriteWorkspace(state.workspaceRoot))
    if (!targetWorkspace) {
      set({ error: i18n.t('common:workspaceRequiredToCreateThread') })
      return null
    }
    const writeState = useWriteWorkspaceStore.getState()
    const targetFilePath = activeFilePath !== undefined
      ? activeFilePath.trim() || undefined
      : (
          workspaceRootIdentityKey(writeState.workspaceRoot) === workspaceRootIdentityKey(targetWorkspace)
            ? writeState.activeFilePath?.trim() || undefined
            : undefined
        )
    if (state.runtimeConnection !== 'ready') {
      set({ error: i18n.t('common:runtimeActionNeedsConnection') })
      return null
    }
    // The space's current session takes the turn, whatever is open; a draft
    // (or a space without a session yet) starts one anchored to the resource.
    const currentId = currentWorkSessionId(targetWorkspace)
    if (currentId && currentId === state.activeThreadId) {
      set({ route: 'write', error: null })
      return currentId
    }
    const current = currentId
      ? state.threads.find((thread) => thread.id === currentId && thread.archived !== true) ?? null
      : null
    if (current) {
      set({ route: 'write' })
      await get().selectThread(current.id)
      return get().activeThreadId === current.id ? current.id : null
    }
    return get().createWriteThread(targetWorkspace, targetFilePath)
  },

  createWriteThread: async (workspaceRoot, activeFilePath, options = {}) => {
    const targetWorkspace = normalizeWorkspaceRoot(workspaceRoot) || (await readActiveWriteWorkspace(get().workspaceRoot))
    if (!targetWorkspace) {
      set({ error: i18n.t('common:workspaceRequiredToCreateThread') })
      return null
    }
    if (get().runtimeConnection !== 'ready') {
      set({ error: i18n.t('common:runtimeActionNeedsConnection') })
      return null
    }
    const exists = await workspaceDirectoryExists(targetWorkspace)
    if (options.activationGuard?.() === false) return null
    if (!exists) {
      set({ error: workspaceMissingError() })
      await showWorkspaceMissingDialog(targetWorkspace)
      return null
    }
    const endPinTransition = beginWorkSessionTransition()
    let activated = false
    try {
      const p = getProvider()
      const external = options.route?.harnessId && options.route.harnessId !== 'kun' ? options.route : undefined
      // A Kun persona profile only applies when Kun takes the session.
      const pickedAgentId = external ? '' : get().composerAgentId?.trim() ?? ''
      const personaProfile = pickedAgentId
        ? (await rendererRuntimeClient.getSettings()).agents?.kun?.subagents?.profiles?.find(
          (profile) => profile.id === pickedAgentId &&
            primaryAgentAvailableOnSurface(profile, 'write')
        )
        : undefined
      if (options.activationGuard?.() === false) return null
      const thread = await p.createThread({
        workspace: targetWorkspace,
        title: options.title?.trim() || WRITE_ASSISTANT_THREAD_TITLE,
        // An explicit board title locks the session name so the backend titler
        // cannot overwrite the user-visible whiteboard name; otherwise keep the
        // provisional auto-title upgrade path for ordinary file threads.
        titleAuto: options.title?.trim() ? (options.titleAuto ?? false) : true,
        mode: 'agent',
        agentSurface: 'write',
        ...(external ? {
          harnessId: external.harnessId,
          ...(external.credentialMode ? { credentialMode: external.credentialMode } : {}),
          ...(external.gatewayBinding ? { gatewayBinding: external.gatewayBinding } : {}),
          ...(external.model ? { model: external.model } : {}),
          ...(external.providerId ? { providerId: external.providerId } : {}),
          ...(external.accountId ? { accountId: external.accountId } : {})
        } : {}),
        ...(personaProfile?.providerId?.trim()
          ? { providerId: personaProfile.providerId.trim() }
          : {}),
        ...(personaProfile?.model?.trim() ? { model: personaProfile.model.trim() } : {}),
        ...(personaProfile ? {
          agentId: personaProfile.id,
          ...(personaProfile.systemPrompt ? { systemPrompt: personaProfile.systemPrompt } : {})
        } : {})
      })
      // A late result must not select itself or take a different draft with it.
      if (options.activationGuard?.() === false) return null
      activated = true
      saveWriteThreadRegistry(markWriteThread(
        targetWorkspace,
        thread.id,
        readWriteThreadRegistry(),
        activeFilePath
      ))
      // The composer's choice becomes the session's, so selecting it below
      // keeps the Agent and model the draft showed (a persona's model wins).
      const route = options.route
      if (route && (route.model || route.gatewayBinding) && !personaProfile?.model?.trim()) {
        rememberThreadComposerSelection(thread.id, route.model ?? '', route.providerId ?? '', 'user',
          route.harnessId ? { harnessId: route.harnessId, credentialMode: route.credentialMode,
            ...(route.gatewayBinding ? { gatewayBinding: route.gatewayBinding } : {}) } : undefined)
      }
      useWorkSessionStore.getState().select(targetWorkspace, thread.id)
      set((s) => ({
        route: 'write',
        ...(pickedAgentId ? { composerAgentId: '' } : {}),
        threads: s.threads.some((item) => item.id === thread.id) ? s.threads : [thread, ...s.threads],
        error: null
      }))
      // Only a composer-created session inherits the space's blank draft.
      // The first send reads it after selection, so move it before selecting.
      if (route) adoptBlankComposerDraft(get(), thread.id, targetWorkspace)
      await get().selectThread(thread.id)
      await get().refreshThreads()
      return thread.id
    } catch (e) {
      // A failed creation must not redirect a newer context to Settings either.
      if (!activated && options.activationGuard?.() === false) return null
      set({
        error: formatRuntimeError(e),
        ...(shouldOpenSettingsForError(e)
          ? { route: 'settings' as const, settingsSection: 'agents' as const }
          : {})
      })
      return null
    } finally {
      endPinTransition()
    }
  },

  selectWriteThread: async (threadId, workspaceRoot, activeFilePath) => {
    const targetId = threadId.trim()
    if (!targetId) return
    const thread = get().threads.find((item) => item.id === targetId)
    const targetWorkspace = normalizeWorkspaceRoot(workspaceRoot) ||
      normalizeWorkspaceRoot(thread?.workspace) ||
      (await readActiveWriteWorkspace(get().workspaceRoot))
    if (targetWorkspace) {
      saveWriteThreadRegistry(markWriteThread(
        targetWorkspace,
        targetId,
        readWriteThreadRegistry(),
        activeFilePath
      ))
    }
    set({ route: 'write' })
    const end = beginWorkSessionTransition()
    try {
      if (targetWorkspace) useWorkSessionStore.getState().select(targetWorkspace, targetId)
      await get().selectThread(targetId)
    } finally {
      end()
    }
  },

  ensureDesignThreadForWorkspace: async (workspaceRoot, docId) => {
    const state = get()
    const targetWorkspace =
      normalizeWorkspaceRoot(workspaceRoot) || normalizeWorkspaceRoot(state.workspaceRoot)
    if (!targetWorkspace) {
      set({ error: i18n.t('common:workspaceRequiredToCreateThread') })
      return null
    }
    if (state.runtimeConnection !== 'ready') {
      set({ error: i18n.t('common:runtimeActionNeedsConnection') })
      return null
    }
    const targetDoc = (docId ?? '').trim()
    const registry = readDesignThreadRegistry()
    const record = registry.workspaces[designDocKey(targetWorkspace, targetDoc)]
    const activeThread = state.activeThreadId
      ? state.threads.find((thread) => thread.id === state.activeThreadId) ?? null
      : null
    // Reuse the active thread only when it is THIS 设计稿's registered thread (a
    // thread id belongs to exactly one (workspace, 设计稿) scope).
    if (activeThread && record && record.threadIds.includes(activeThread.id)) {
      set({ route: 'chat', error: null })
      return activeThread.id
    }
    const existing = activeDesignThreadForWorkspace(targetWorkspace, targetDoc, state.threads, registry)
    if (existing) {
      set({ route: 'chat' })
      await get().selectThread(existing.id)
      return get().activeThreadId === existing.id ? existing.id : null
    }
    return get().createDesignThread(targetWorkspace, targetDoc)
  },

  createDesignThread: async (workspaceRoot, docId, options = {}) => {
    const activate = options.activate !== false
    const targetWorkspace =
      normalizeWorkspaceRoot(workspaceRoot) || normalizeWorkspaceRoot(get().workspaceRoot)
    if (!targetWorkspace) {
      set({ error: i18n.t('common:workspaceRequiredToCreateThread') })
      return null
    }
    if (get().runtimeConnection !== 'ready') {
      set({ error: i18n.t('common:runtimeActionNeedsConnection') })
      return null
    }
    if (!(await workspaceDirectoryExists(targetWorkspace))) {
      set({ error: workspaceMissingError() })
      if (!options.suppressSettingsRedirect) {
        await showWorkspaceMissingDialog(targetWorkspace)
      }
      return null
    }
    const targetDoc = (docId ?? '').trim()
    try {
      const provider = getProvider()
      const pickedAgentId = get().composerAgentId?.trim() ?? ''
      const personaProfile = pickedAgentId
        ? (await rendererRuntimeClient.getSettings()).agents?.kun?.subagents?.profiles?.find(
          (profile) => profile.id === pickedAgentId &&
            primaryAgentAvailableOnSurface(profile, 'design')
        )
        : undefined
      const thread = await provider.createThread({
        workspace: targetWorkspace,
        title: DESIGN_ASSISTANT_THREAD_TITLE,
        titleAuto: true,
        mode: 'agent',
        agentSurface: 'design',
        ...(personaProfile?.providerId?.trim()
          ? { providerId: personaProfile.providerId.trim() }
          : {}),
        ...(personaProfile?.model?.trim() ? { model: personaProfile.model.trim() } : {}),
        ...(personaProfile ? {
          agentId: personaProfile.id,
          ...(personaProfile.systemPrompt ? { systemPrompt: personaProfile.systemPrompt } : {})
        } : {})
      })
      const nextRegistry = markDesignThread(targetWorkspace, targetDoc, thread.id)
      saveDesignThreadRegistry(nextRegistry)
      const record = nextRegistry.workspaces[designDocKey(targetWorkspace, targetDoc)]
      const bindingPersisted = Boolean(record) && await persistDesignChatMetaForDoc({
        workspaceRoot: targetWorkspace,
        docId: targetDoc,
        stampThreadId: thread.id,
        record
      })
      if (!bindingPersisted) {
        let cleanupError: unknown = null
        try {
          await provider.deleteThread(thread.id)
          invalidateThreadSnapshot(thread.id)
          saveDesignThreadRegistry(forgetDesignThread(thread.id, readDesignThreadRegistry()))
        } catch (error) {
          cleanupError = error
          // Keep a recoverable binding so the first-submit rollback can retry
          // deletion instead of losing the new runtime thread's identity.
          saveDesignThreadRegistry(markDesignThread(
            targetWorkspace,
            targetDoc,
            thread.id,
            readDesignThreadRegistry()
          ))
        }
        const cleanupDetail = cleanupError
          ? ` Runtime cleanup also failed: ${formatRuntimeError(cleanupError)}`
          : ''
        throw new Error(`Could not persist the Design drawing conversation binding.${cleanupDetail}`)
      }
      // If another renderer registry write raced the disk operation, restore
      // the live binding before exposing the thread to the Design controller.
      saveDesignThreadRegistry(markDesignThread(
        targetWorkspace,
        targetDoc,
        thread.id,
        readDesignThreadRegistry()
      ))
      if (activate) get().clearActiveThreadSelection?.()
      set((s) => ({
        ...(activate
          ? {
              ...clearedThreadSelection(),
              route: 'chat' as const,
              activeThreadId: thread.id,
              activeThreadRelation: 'primary' as const
            }
          : {}),
        ...(pickedAgentId ? { composerAgentId: '' } : {}),
        threads: s.threads.some((item) => item.id === thread.id) ? s.threads : [thread, ...s.threads],
        ...(activate ? { error: null } : {})
      }))
      // A new thread is known to be empty and is already present in the local
      // list. Do not refresh before its first turn: an eventually-consistent
      // list response could omit the fresh id and clear the atomic selection.
      // The accepted Design turn performs background list reconciliation.
      return thread.id
    } catch (e) {
      set({
        error: formatRuntimeError(e),
        ...(!options.suppressSettingsRedirect && shouldOpenSettingsForError(e)
          ? { route: 'settings' as const, settingsSection: 'agents' as const }
          : {})
      })
      return null
    }
  },
  }
}

let bootPromise: Promise<void> | null = null
let clawChannelActivityUnsubscribe: (() => void) | null = null
let runtimeStatusUnsubscribe: (() => void) | null = null
let trayActionUnsubscribe: (() => void) | null = null
let appQuittingUnsubscribe: (() => void) | null = null

export function createNavigationRuntimeActions(
  { set, get, sseAbortRef }: StoreActionContext
): Pick<ChatState, 'probeRuntime' | 'boot'> {
  return {
  probeRuntime: async (mode = 'user', options) => {
    if (isAppQuitting()) return
    const prev = get().runtimeConnection
    if (mode === 'user') {
      set((s) => ({
        runtimeConnection: 'checking',
        // While the runtime probe is in flight the thread inventory is
        // unknown; mark it loading so the sidebar never flashes the empty
        // state during the startup window.
        ...(s.threads.length === 0 ? { threadListStatus: 'loading' as const } : {})
      }))
    }
    let kunAutoStart: boolean | undefined
    try {
      if (typeof window.kunGui === 'undefined') {
        throw new Error(
          'Preload bridge missing (window.kunGui). Restart the app or check BrowserWindow preload path.'
        )
      }
      const settings = await rendererRuntimeClient.getSettings({ forceRefresh: true })
      kunAutoStart = settings.agents.kun.autoStart === true
      const p = getProvider()
      try {
        // Prefer the cheap path first: `runtimeRequest` already runs
        // ensureRuntime for a missing or hung serve, so a plain reconnect
        // recovers a crashed runtime without paying restartRuntime's
        // turn-idle wait. Escalate to the heavyweight restart only when the
        // runtime still refuses a connection.
        await p.connect()
      } catch (error) {
        if (!options?.restart) throw error
        await rendererRuntimeClient.restartRuntime()
        await p.connect()
      }
      if (isAppQuitting()) return
      set({ runtimeConnection: 'ready', error: null, runtimeErrorDetail: null })
      cancelOfflineRuntimeProbe()
      void get().loadComposerModels()
      if (prev !== 'ready' || mode === 'user') {
        try {
          await get().refreshThreads()
        } catch {
          /* refreshThreads sets state */
        }
      }
    } catch (e) {
      if (isAppQuitting()) return
      const msg = formatRuntimeError(e, { kunAutoStart })
      const detail = runtimeErrorDetail(e)
      const needsSettings = shouldOpenSettingsForError(e)
      if (mode === 'user') {
        stopTurnCompletionPoll()
        set({
          runtimeConnection: 'offline',
          error: msg,
          runtimeErrorDetail: detail,
          threadListStatus: 'error',
          threadListError: msg,
          ...(needsSettings
            ? { route: 'settings' as const, settingsSection: 'agents' as const }
            : {})
        })
      } else if (prev === 'ready') {
        stopTurnCompletionPoll()
        set({
          runtimeConnection: 'offline',
          error: msg,
          runtimeErrorDetail: detail,
          threadListStatus: 'error',
          threadListError: msg,
          ...(needsSettings
            ? { route: 'settings' as const, settingsSection: 'agents' as const }
            : {})
        })
      }
      // Offline is not a terminal state: keep a slow background re-probe
      // alive so the GUI reconnects on its own once the runtime recovers
      // (crash restart, transient manager outage, missed status event).
      if (get().runtimeConnection === 'offline') {
        scheduleOfflineRuntimeProbe(get)
      }
    }
  },

  boot: async () => {
    if (bootPromise) return bootPromise
    bootPromise = (async () => {
      try {
        if (typeof window.kunGui === 'undefined') {
          set({
            error: formatRuntimeError(
              'Preload bridge missing (window.kunGui). Restart the app or check BrowserWindow preload path.'
            ),
            runtimeConnection: 'offline',
            runtimeErrorDetail: 'Preload bridge missing (window.kunGui). Restart the app or check BrowserWindow preload path.',
            initialSetupOpen: false,
            initialSetupMode: 'required'
          })
          scheduleOfflineRuntimeProbe(get)
          return
        }
        const settings = await rendererRuntimeClient.getSettings({ forceRefresh: true })
        const removedRegistry = readRemovedCodeWorkspaces()
        const workspaceRoot = effectiveCodeWorkspaceRoot(settings.workspaceRoot, removedRegistry)
        if (settings.workspaceRoot && !workspaceRoot && typeof window.kunGui.setSettings === 'function') {
          void rendererRuntimeClient.setSettings({ workspaceRoot: '' }).catch(() => undefined)
        }
        const writeWorkspaceRoots = [
          settings.write.defaultWorkspaceRoot,
          settings.write.activeWorkspaceRoot,
          ...settings.write.workspaces
        ]
        // Load hidden projects before reconciling remembered roots: a removed
        // project must neither re-enter `codeWorkspaceRoots` nor keep its
        // persisted root through the preserved-root path.
        const codeWorkspaceRoots = codeRootsAfterRemoval(
          reconcileCodeWorkspaceRoots({
            currentRoots: readCodeWorkspaceRoots(),
            codeThreadWorkspaceRoots: [workspaceRoot],
            writeWorkspaceRoots,
            preservedWorkspaceRoots: workspaceRoot ? [workspaceRoot] : []
          }),
          removedRegistry
        )
        saveCodeWorkspaceRoots(codeWorkspaceRoots)
        const needsInitialSetup = settings.initialSetupCompleted !== true
        applyTheme(settings.theme)
        applyUiFontScale(settings.uiFontScale)
        applyChatContentMaxWidth(settings.chatContentMaxWidthPx)
        applyCursorSpotlight(settings.cursorSpotlight !== false)
        applyCursorSpotlightColor(settings.cursorSpotlightColor)
        applyStreamingTextEffect(settings.streamingTextEffect)
        applyDarkUiColors(settings.darkUiColors)
        applyColorPalette(
          migrateLegacyRetromaPalette(settings.colorPalette, (patch) => rendererRuntimeClient.setSettings(patch)),
          settings.darkUiColors
        )
        if (settings.write?.typography) applyWriteTypography(settings.write.typography)
        await get().applyI18nFromSettings(readRemoteLocaleOverride() ?? settings.locale)
        if (!appQuittingUnsubscribe && typeof window.kunGui.onAppQuitting === 'function') {
          appQuittingUnsubscribe = window.kunGui.onAppQuitting(() => {
            markAppQuitting()
            sseAbortRef.current?.abort()
            sseAbortRef.current = null
            cancelOfflineRuntimeProbe()
            teardownAllSideSubscriptions()
            stopTurnCompletionPoll()
            set({ error: null, runtimeErrorDetail: null })
          })
        }
        if (!runtimeStatusUnsubscribe && typeof window.kunGui.onRuntimeStatus === 'function') {
          runtimeStatusUnsubscribe = window.kunGui.onRuntimeStatus((status) => {
            if (isAppQuitting()) return
            set({ runtimeStatus: status })
            if (status.state === 'restarting' || status.state === 'crashed') {
              set({ error: null, runtimeErrorDetail: null })
              return
            }
            if (status.state === 'failed' || status.state === 'stopped') {
              // Terminal states reuse the main error banner, which carries
              // the full diagnostics UI (details, log path, settings).
              set({ error: status.message ?? i18n.t('common:runtimeStatusFailed') })
              void get().probeRuntime('background')
              return
            }
            if (status.state === 'running') {
              void get().probeRuntime('background')
              if (status.rolledBack) {
                // On-disk settings were restored by the rollback; refresh the cache.
                void rendererRuntimeClient.getSettings({ forceRefresh: true }).catch(() => null)
              }
            }
          })
        }
        if (!trayActionUnsubscribe && typeof window.kunGui.onTrayAction === 'function') {
          trayActionUnsubscribe = window.kunGui.onTrayAction((action) => {
            set({ route: 'chat' })
            if (action.type === 'open-thread') {
              void get().selectThread(action.threadId)
            } else {
              void get().createThread({ forceNew: true })
            }
          })
        }
        if (!clawChannelActivityUnsubscribe && typeof window.kunGui.onClawChannelActivity === 'function') {
          clawChannelActivityUnsubscribe = window.kunGui.onClawChannelActivity(({ channelId, threadId }) => {
            void (async () => {
              const state = get()
              if (typeof window.kunGui === 'undefined') return
              const settings = await rendererRuntimeClient.getSettings({ forceRefresh: true })
              const channels = settings.claw.channels
              const activeChannelId = channels.some(
                (channel) => channel.id === state.activeClawChannelId && channel.enabled
              )
                ? state.activeClawChannelId
                : channels.find((channel) => channel.enabled)?.id ?? ''
              set({
                disabledSkillIds: settings.disabledSkillIds,
                codeAgentPresets: settings.codeAgentPresets,
                clawChannels: channels,
                activeClawChannelId: activeChannelId
              })
              void get().refreshThreads()
              if (state.route === 'claw' && state.activeClawChannelId === channelId) {
                if (state.activeThreadId !== threadId) {
                  // Live-only SSE: skip the HTTP getThreadDetail fetch so the
                  // chat view sees the Feishu bot's deltas as they arrive.
                  // The first explicit click on this thread will fall through
                  // to selectThread and pull the persisted blocks.
                  await get().subscribeThreadEventsLive(threadId)
                } else {
                  await get().recoverActiveTurn()
                }
              }
            })()
          })
        }
        const stateBeforeBootCommit = get()
        set({
          route: stateBeforeBootCommit.route === 'settings' ? 'settings' : 'chat',
          initialSetupOpen: needsInitialSetup || stateBeforeBootCommit.initialSetupOpen,
          initialSetupMode: 'required',
          workspaceRoot,
          codeWorkspaceRoots,
          removedCodeWorkspaces: removedRegistry,
          workspaceLabel: workspaceLabelFromPath(workspaceRoot),
          conversationWorkspaceRoot: settings.conversationWorkspaceRoot || '',
          disabledSkillIds: settings.disabledSkillIds,
          codeAgentPresets: settings.codeAgentPresets,
          graphEnabled: settings.agents.kun.graph?.enabled === true,
          composerOrchestration:
            settings.agents.kun.graph?.enabled === true &&
            settings.agents.kun.graph.defaultStrategy === 'graph'
              ? 'graph'
              : 'direct',
          clawChannels: settings.claw.channels,
          activeClawChannelId: settings.claw.channels.find((channel) => channel.enabled)?.id ?? '',
          runtimeConnection: needsInitialSetup ? 'idle' : get().runtimeConnection,
          error: needsInitialSetup ? null : get().error,
          runtimeErrorDetail: needsInitialSetup ? null : get().runtimeErrorDetail
        })
        if (needsInitialSetup) return
        // First-paint placeholder: hydrate the sidebar from the local summary
        // cache immediately so it never shows an empty state while the runtime
        // probe + first inventory refresh are still in flight. The status stays
        // `refreshing` (never `ready`) until the authoritative refresh commits.
        if (get().threads.length === 0) {
          const cached = loadThreadListCache()
          if (cached.length > 0) {
            set((s) => ({
              ...(s.threads.length === 0 ? { threads: cacheEntriesToThreads(cached) } : {}),
              threadListStatus: s.threads.length === 0 ? 'refreshing' : s.threadListStatus
            }))
          }
        }
        scheduleStartupRuntimeProbe(get)
      } catch (e) {
        set({
          error: formatRuntimeError(e),
          runtimeErrorDetail: runtimeErrorDetail(e),
          runtimeConnection: 'offline',
          initialSetupOpen: false,
          initialSetupMode: 'required',
          ...(shouldOpenSettingsForError(e)
            ? { route: 'settings' as const, settingsSection: 'agents' as const }
            : {})
        })
        scheduleOfflineRuntimeProbe(get)
      }
    })().finally(() => {
      bootPromise = null
    })
    return bootPromise
  },
  }
}

export function createNavigationWorkspaceActions(
  { set, get, sseAbortRef }: StoreActionContext
): Pick<ChatState, 'chooseWorkspace' | 'selectWorkspaceRoot' | 'chooseAdeWorkspace' | 'selectAdeWorkspaceRoot' | 'setComposerIsolationForWorkspace' | 'clearWorkspace' | 'removeWorkspace' | 'refreshThreads' | 'loadMoreThreads' | 'setThreadSearch' | 'setShowArchivedThreads'> {
  let adeSelectionPending = false

  const isManagedContext = (state: ChatState): boolean => {
    if (state.route === 'ade') return true
    if (state.route !== 'chat') return false
    const thread = [...state.threads, ...state.adeThreads].find((entry) => entry.id === state.activeThreadId)
    return state.adeDraftOpen || Boolean(thread?.taskWorkspaceId) || thread?.workspaceMode === 'ade'
  }


  const adeSelectionBlocked = (state: ChatState): boolean =>
    state.busy || state.queuedMessages.length > 0 ||
    Boolean(state.threadLoadingId) || threadWorkspacePreparing(state.activeThreadId)

  const currentAdeProjectRoot = (state: ChatState): string => {
    if (!state.activeThreadId) return normalizeWorkspaceRoot(state.workspaceRoot)
    const thread = [...state.threads, ...state.adeThreads].find((item) => item.id === state.activeThreadId)
    if (!thread) return normalizeWorkspaceRoot(state.workspaceRoot)
    if (!thread.taskWorkspaceId) return normalizeWorkspaceRoot(thread.workspace)
    const preparedSource = useTaskWorkspaceStore.getState().prepByThread[thread.id]?.sourceRoot
    if (preparedSource) return normalizeWorkspaceRoot(preparedSource)
    const boundSource = useReviewStore.getState().bindings[thread.id]?.sourceRoot
    if (boundSource) return normalizeWorkspaceRoot(boundSource)
    const worktrees = readThreadWorktreeRegistry().worktrees
    return resolveProjectWorkspacePath(thread.workspace ?? '', {
      threadWorktrees: worktrees,
      candidateProjectPaths: state.codeWorkspaceRoots
    })
  }

  const adeSelectionContext = () => {
    const state = get()
    return { route: state.route, activeThreadId: state.activeThreadId, workspaceRoot: state.workspaceRoot }
  }

  const contextIsCurrent = (context: ReturnType<typeof adeSelectionContext>): boolean => {
    const state = get()
    return isManagedContext(state) && state.route === context.route &&
      state.activeThreadId === context.activeThreadId &&
      state.workspaceRoot === context.workspaceRoot && !adeSelectionBlocked(state)
  }

  const applyAdeWorkspaceSelection = async (
    workspacePath: string,
    context: ReturnType<typeof adeSelectionContext>
  ): Promise<string | null> => {
    const normalized = normalizeWorkspaceRoot(workspacePath)
    if (!contextIsCurrent(context)) return null
    if (
      !normalized ||
      isConversationWorkspacePath(normalized, get().conversationWorkspaceRoot) ||
      isInternalDeepSeekGuiWorkspace(normalized) || isClawWorkspacePath(normalized)
    ) {
      set({ error: i18n.t('common:adeWorkspaceInvalidProject', {
        defaultValue: 'Choose a regular project folder outside Kun-managed directories.'
      }) })
      return null
    }
    // Re-selecting the current project must leave the draft's isolation,
    // branch starting point, and any composer-local text untouched.
    const state = get()
    const sameSelectedProject = workspaceRootIdentityKey(state.workspaceRoot) ===
      workspaceRootIdentityKey(normalized)
    const sameActiveProject = workspaceRootIdentityKey(currentAdeProjectRoot(state)) ===
      workspaceRootIdentityKey(normalized)
    if (sameSelectedProject && sameActiveProject && !state.workspaceRootLocal) {
      set({
        error: null,
        ...(state.activeThreadId ? {} : {
          adeDraftOpen: true,
          ...(!state.adeDraftOpen ? { adeDraftRevision: state.adeDraftRevision + 1 } : {})
        })
      })
      return normalized
    }
    try {
      const persistedSettings = await rendererRuntimeClient.setSettings({ workspaceRoot: normalized })
      if (!contextIsCurrent(context)) return null
      const persisted = normalizeWorkspaceRoot(persistedSettings.workspaceRoot) || normalized
      const projectChanged = workspaceRootIdentityKey(currentAdeProjectRoot(state)) !==
        workspaceRootIdentityKey(persisted)
      const removedCodeWorkspaces = removedRegistryAfterRestore(persisted, get().removedCodeWorkspaces)
      if (projectChanged) {
        sseAbortRef.current?.abort()
        sseAbortRef.current = null
        clearBusyWatchdog()
        resetBusyRecoveryAttempts()
      }
      set((current) => ({
        ...(projectChanged ? clearedThreadSelection() : {}),
        route: 'chat',
        adeDraftOpen: projectChanged || !current.activeThreadId ? true : current.adeDraftOpen,
        adeDraftRevision: projectChanged || (!current.activeThreadId && !current.adeDraftOpen)
          ? current.adeDraftRevision + 1
          : current.adeDraftRevision,
        workspaceRoot: persisted,
        workspaceRootLocal: false,
        workspaceLabel: workspaceLabelFromPath(persisted),
        codeWorkspaceRoots: rememberRootForRestore(
          codeRootsAfterRemoval(current.codeWorkspaceRoots, removedCodeWorkspaces),
          persisted
        ),
        removedCodeWorkspaces,
        ...(projectChanged ? { extensionComposerContexts: [] } : {}),
        ...(projectChanged ? { composerWorktreeStartFrom: undefined } : {}),
        ...(projectChanged ? {
          composerProjectDefaults: null,
          composerRouteExplicitWorkspaceRoot: '',
          composerProjectCollaborationExplicitWorkspaceRoot: ''
        } : {}),
        error: null
      }))
      void get().refreshThreads().catch(() => undefined)
      return persisted
    } catch (error) {
      if (contextIsCurrent(context)) set({ error: formatRuntimeError(error) })
      return null
    }
  }

  return {
  loadMoreThreads: (workspacePath) => loadMoreThreadsAction(workspacePath, set, get),
  chooseWorkspace: async ({ createThreadAfter = false, selectThreadAfter = true, persist = true } = {}) => {
    try {
      const wasWriteRoute = get().route === 'write'
      if (typeof window.kunGui === 'undefined' || typeof window.kunGui.pickWorkspaceDirectory !== 'function') {
        throw new Error(i18n.t('common:workspacePickerUnavailable'))
      }
      const pickWorkspaceDirectory = window.kunGui.pickWorkspaceDirectory
      const picked = await withNativeDialog(() =>
        pickWorkspaceDirectory(get().workspaceRoot || undefined))
      if (picked.canceled || !picked.path) {
        if (createThreadAfter) {
          set({ error: i18n.t('common:workspaceRequiredToCreateThread') })
        }
        return null
      }
      // 拒绝把对话工作目录下的文件夹当作项目加入:对话文件夹会被持续自动管理,
      // 建议用户先拷贝到其他位置再加入。
      const conversationRoot = get().conversationWorkspaceRoot
      if (isConversationWorkspacePath(picked.path, conversationRoot)) {
        set({ error: i18n.t('common:workspaceInsideConversationDir') })
        return null
      }
      // Remote/mobile callers pass persist: false so browsing a project on a
      // phone never rewrites the host's current workspaceRoot setting.
      const next = persist
        ? await rendererRuntimeClient.setSettings({ workspaceRoot: picked.path })
        : null
      const workspaceRoot = normalizeWorkspaceRoot(next?.workspaceRoot ?? picked.path)
      // Re-picking a previously removed directory is an explicit re-add: clear
      // the hidden marker so the retained history reappears with this project.
      const removedCodeWorkspaces = removedRegistryAfterRestore(workspaceRoot, get().removedCodeWorkspaces)
      const codeWorkspaceRoots = rememberRootForRestore(
        codeRootsAfterRemoval(get().codeWorkspaceRoots, removedCodeWorkspaces),
        workspaceRoot
      )

      set({
        workspaceRoot,
        workspaceRootLocal: !persist,
        codeWorkspaceRoots,
        removedCodeWorkspaces,
        workspaceLabel: workspaceLabelFromPath(workspaceRoot),
        error: null
      })
      await get().refreshThreads()
      if (workspaceRoot) {
        if (!selectThreadAfter) return workspaceRoot
        if (wasWriteRoute) {
          await get().openWrite()
          return workspaceRoot
        }
        const workspaceThreads = get().threads
          .filter((thread) => isCodeThread(thread, get().clawChannels))
          .filter((thread) => threadBelongsToWorkspace(thread, workspaceRoot))
          .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))

        if (createThreadAfter || workspaceThreads.length === 0) {
          await get().createThread({ workspaceRoot })
        } else {
          const targetThreadId = workspaceThreads[0]?.id
          if (targetThreadId && get().activeThreadId !== targetThreadId) {
            await get().selectThread(targetThreadId)
          }
        }
      }
      return workspaceRoot
    } catch (e) {
      set({
        error: formatWorkspacePickerError(e)
      })
      return null
    }
  },

  // Switch the active working directory to an already-known workspace (no native
  // picker). Persists the choice and lands on a clean new-conversation state for
  // that directory — typing then starts a fresh thread there. This backs the
  // workspace picker shown beneath the composer.
  selectWorkspaceRoot: async (workspaceRoot, options) => {
    const normalized = normalizeWorkspaceRoot(workspaceRoot)
    if (!normalized) return null
    if (get().runtimeConnection !== 'ready') {
      set({ error: i18n.t('common:runtimeActionNeedsConnection') })
      return null
    }
    // 拒绝把对话工作目录下的文件夹切换为当前项目目录(同 chooseWorkspace 守卫)。
    if (isConversationWorkspacePath(normalized, get().conversationWorkspaceRoot)) {
      set({ error: i18n.t('common:workspaceInsideConversationDir') })
      return null
    }
    // Already on this directory with an empty composer — nothing to switch.
    // A persisted pick of the root that is only held renderer-locally must
    // still reach the host settings, so it takes the full path below.
    const persistRequested = options?.persist !== false
    if (
      normalizeWorkspaceRoot(get().workspaceRoot) === normalized &&
      !get().activeThreadId &&
      !(persistRequested && get().workspaceRootLocal)
    ) {
      set({ route: 'chat', error: null })
      return normalized
    }
    try {
      // persist: false keeps the switch renderer-local; Remote mobile browsing
      // must not move the desktop host's current project.
      const next = options?.persist === false
        ? null
        : await rendererRuntimeClient.setSettings({ workspaceRoot: normalized })
      const persisted = normalizeWorkspaceRoot(next?.workspaceRoot ?? '') || normalized
      sseAbortRef.current?.abort()
      sseAbortRef.current = null
      clearBusyWatchdog()
      resetBusyRecoveryAttempts()
      // Selecting a removed project from the picker is an explicit re-add.
      const restoredRegistry = removedRegistryAfterRestore(persisted, get().removedCodeWorkspaces)
      set((s) => ({
        ...clearedThreadSelection(),
        route: 'chat',
        workspaceRoot: persisted,
        workspaceRootLocal: options?.persist === false,
        workspaceLabel: workspaceLabelFromPath(persisted),
        removedCodeWorkspaces: restoredRegistry,
        codeWorkspaceRoots: rememberRootForRestore(
          codeRootsAfterRemoval(s.codeWorkspaceRoots, restoredRegistry),
          persisted
        ),
        error: null
      }))
      await get().refreshThreads()
      return persisted
    } catch (e) {
      set({ error: formatRuntimeError(e) })
      return null
    }
  },

  chooseAdeWorkspace: async () => {
    if (adeSelectionPending) return null
    adeSelectionPending = true
    const context = adeSelectionContext()
    try {
      if (!isManagedContext(get())) return null
      if (get().runtimeConnection !== 'ready') {
        set({ error: i18n.t('common:runtimeActionNeedsConnection') })
        return null
      }
      if (adeSelectionBlocked(get())) {
        set({ error: i18n.t('common:adeWorkspaceSwitchBusy', {
          defaultValue: 'Wait for the current run, queued messages, or worktree preparation before changing projects.'
        }) })
        return null
      }
      if (typeof window.kunGui?.pickWorkspaceDirectory !== 'function') {
        throw new Error(i18n.t('common:workspacePickerUnavailable'))
      }
      const picked = await withNativeDialog(() =>
        window.kunGui.pickWorkspaceDirectory(context.workspaceRoot || undefined))
      if (picked.canceled || !picked.path) return null
      return await applyAdeWorkspaceSelection(picked.path, context)
    } catch (error) {
      if (contextIsCurrent(context)) set({ error: formatWorkspacePickerError(error) })
      return null
    } finally {
      adeSelectionPending = false
    }
  },

  selectAdeWorkspaceRoot: async (workspaceRoot) => {
    if (adeSelectionPending) return null
    adeSelectionPending = true
    const context = adeSelectionContext()
    try {
      if (!isManagedContext(get())) return null
      if (get().runtimeConnection !== 'ready') {
        set({ error: i18n.t('common:runtimeActionNeedsConnection') })
        return null
      }
      if (adeSelectionBlocked(get())) {
        set({ error: i18n.t('common:adeWorkspaceSwitchBusy', {
          defaultValue: 'Wait for the current run, queued messages, or worktree preparation before changing projects.'
        }) })
        return null
      }
      return await applyAdeWorkspaceSelection(workspaceRoot, context)
    } finally {
      adeSelectionPending = false
    }
  },

  setComposerIsolationForWorkspace: () => {
    if (!isManagedContext(get()) || get().activeThreadId) return
    set({ composerIsolation: 'local', composerWorktreeStartFrom: undefined })
  },

  clearWorkspace: async () => {
    try {
      if (typeof window.kunGui === 'undefined' || typeof window.kunGui.setSettings !== 'function') {
        return
      }
      const next = await rendererRuntimeClient.setSettings({ workspaceRoot: '' })
      set({
        workspaceRoot: normalizeWorkspaceRoot(next.workspaceRoot),
        workspaceRootLocal: false,
        codeWorkspaceRoots: get().codeWorkspaceRoots,
        workspaceLabel: workspaceLabelFromPath(''),
        error: null
      })
      await get().refreshThreads()
    } catch {
      // silently ignore — the workspace will remain set
    }
  },

  removeWorkspace: createRemoveWorkspaceAction({ set, get, sseAbortRef, clearBusyWatchdog }),

  refreshThreads: createRefreshThreadsAction({ set, get, sseAbortRef }),
  setThreadSearch: (query) => {
    set({ threadSearch: query })
  },

  setShowArchivedThreads: (show) => {
    set({ showArchivedThreads: show, threadListCursorByWorkspace: {} })
    if (get().runtimeConnection === 'ready') {
      void get().refreshThreads()
    }
  },
  }
}

export function createNavigationActions(
  context: StoreActionContext
): Pick<ChatState, 'openCode' | 'openAde' | 'startAdeDraft' | 'openDesign' | 'clearActiveThreadSelection' | 'openWrite' | 'ensureWriteThreadForWorkspace' | 'createWriteThread' | 'selectWriteThread' | 'ensureDesignThreadForWorkspace' | 'createDesignThread' | 'probeRuntime' | 'boot' | 'chooseWorkspace' | 'selectWorkspaceRoot' | 'chooseAdeWorkspace' | 'selectAdeWorkspaceRoot' | 'setComposerIsolationForWorkspace' | 'clearWorkspace' | 'removeWorkspace' | 'addWorkspaceFolder' | 'removeWorkspaceFolder' | 'refreshThreads' | 'refreshAdeThreads' | 'loadMoreThreads' | 'setThreadSearch' | 'setShowArchivedThreads'> {
  return {
    ...createNavigationModeActions(context),
    ...createAdeActions(context),
    ...createNavigationRuntimeActions(context),
    ...createNavigationWorkspaceActions(context),
    ...createWorkspaceFolderActions(context)
  }
}
