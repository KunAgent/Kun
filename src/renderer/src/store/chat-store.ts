import { create } from 'zustand'
import { getProvider } from '../agent/registry'
import i18n from '../i18n'
import {
  applyChatContentMaxWidth,
  applyCursorSpotlight,
  applyCursorSpotlightColor,
  applyDarkUiColors,
  applyDocumentLocale,
  applyStreamingTextEffect,
  applyTheme,
  applyUiFontScale,
  applyWriteTypography
} from '../lib/apply-theme'
import { formatRuntimeError } from '../lib/format-runtime-error'
import { workspaceLabelFromPath } from '../lib/workspace-label'
import { normalizeWorkspaceRoot } from '../lib/workspace-path'
import type { ChatState } from './chat-store-types'
import { createAppActions } from './chat-store-app-actions'
import { createClawActions } from './chat-store-claw-actions'
import { createSideActions } from './chat-store-side-actions'
import {
  activeClawChannel,
  fallbackComposerModel,
  mergeComposerPickList,
  newClawChannel,
  normalizeClawComposerModel,
  persistComposerMode,
  persistComposerModel,
  persistComposerFastMode,
  persistComposerReasoningEffort,
  rememberThreadComposerMode,
  readStoredComposerModel
} from './chat-store-helpers'
import { clearedThreadSelection } from './chat-store-runtime-helpers'
import { clearBusyWatchdog } from './chat-store-schedulers'
import { shouldOpenSettingsForError } from './chat-store-runtime'
import { createNavigationActions } from './chat-store-navigation-actions'
import { activeThreadMayHaveUsage } from './active-thread-usage-gate'
import { createThreadActions } from './chat-store-thread-actions'
import { createMaintenanceActions } from './chat-store-maintenance-actions'
import { createInitialChatStoreState } from './chat-store-initial-state'
import { createComposerContextActions } from './chat-store-composer-context-actions'
import { createKnowledgeBaseActions } from './chat-store-knowledge-base-actions'
import { createSidebarActivityActions } from './chat-store-sidebar-activity'
import {
  CODE_WORKSPACE_FOLDER_SETS_STORAGE_KEY,
  readCodeWorkspaceFolderSets
} from '../lib/code-workspace-folder-sets'
import {
  REMOVED_CODE_WORKSPACES_STORAGE_KEY,
  readRemovedCodeWorkspaces
} from '../lib/removed-code-workspaces'
import {
  SHARED_BUSINESS_STORAGE_CHANGED_EVENT,
  type SharedBusinessStorageChangedDetail
} from '../lib/shared-business-storage'
import {
  removedWorkspaceVisibilityForState,
  saveCodeWorkspaceRoots
} from './chat-store-navigation-workspace-removal'

export type { AppRoute, SettingsRouteSection } from './chat-store-types'
export { CLAW_COMPOSER_MODEL_IDS } from './chat-store-helpers'

let sseAbort: AbortController | null = null
const sseAbortRef = {
  get current(): AbortController | null {
    return sseAbort
  },
  set current(value: AbortController | null) {
    sseAbort = value
  }
}
let composerModelLoadPromise: Promise<void> | null = null

export const useChatStore = create<ChatState>((set, get) => ({
  ...createInitialChatStoreState(i18n.t('common:workingDirectory')),
  // Shared high-water mark de-duplicating delta replays across concurrent SSE
  // sinks on long turns (design-rail duplicate-text fix). Not part of develop's
  // split initial-state helper, so it's appended here.
  liveDeltaSeqFloor: 0,
  setWriteAssistantVisibleThreadId: (threadId) => set({
    writeAssistantVisibleThreadId: threadId?.trim() || null
  }),

  ...createClawActions({
    set,
    get,
    i18n,
    getProvider,
    newClawChannel,
    normalizeClawComposerModel,
    activeClawChannel,
    normalizeWorkspaceRoot: (workspaceRoot) => normalizeWorkspaceRoot(workspaceRoot ?? undefined),
    formatRuntimeError,
    shouldOpenSettingsForError,
    clearedThreadSelection,
    sseAbortRef,
    clearBusyWatchdog
  }),

  ...createAppActions({
    set,
    get,
    i18n,
    persistComposerModel,
    persistComposerMode,
    persistComposerFastMode,
    persistComposerReasoningEffort,
    rememberThreadComposerMode,
    readStoredComposerModel,
    mergeComposerPickList,
    fallbackComposerModel,
    getComposerModelLoadPromise: () => composerModelLoadPromise,
    setComposerModelLoadPromise: (promise) => {
      composerModelLoadPromise = promise
    },
    applyTheme,
    applyUiFontScale,
    applyChatContentMaxWidth,
    applyCursorSpotlight,
    applyCursorSpotlightColor,
    applyStreamingTextEffect,
    applyDarkUiColors,
    applyWriteTypography,
    applyDocumentLocale,
    workspaceLabelFromPath,
    normalizeWorkspaceRoot: (workspaceRoot) => normalizeWorkspaceRoot(workspaceRoot ?? undefined)
  }),

  ...createSideActions({
    set,
    get,
    getProvider,
    t: (key) => i18n.t(key),
    formatRuntimeError,
    shouldOpenSettingsForError
  }),

  ...createNavigationActions({ set, get, sseAbortRef }),

  ...createComposerContextActions({ set, get }),

  ...createKnowledgeBaseActions({ set, get, getProvider }),

  ...createSidebarActivityActions(set, get),

  ...createThreadActions({ set, get, sseAbortRef }),

  ...createMaintenanceActions({ set, get, sseAbortRef })
}))

let sharedRemovalListenerInstalled = false

export function installRemovedWorkspaceSharedStateListener(): void {
  if (sharedRemovalListenerInstalled || typeof window === 'undefined') return
  sharedRemovalListenerInstalled = true
  window.addEventListener(SHARED_BUSINESS_STORAGE_CHANGED_EVENT, (event) => {
    const detail = (event as CustomEvent<SharedBusinessStorageChangedDetail>).detail
    if (detail?.keys.includes(CODE_WORKSPACE_FOLDER_SETS_STORAGE_KEY)) {
      useChatStore.setState({ codeWorkspaceFolderSets: readCodeWorkspaceFolderSets() })
    }
    if (!detail?.keys.includes(REMOVED_CODE_WORKSPACES_STORAGE_KEY)) return
    const registry = readRemovedCodeWorkspaces()
    const state = useChatStore.getState()
    const visibility = removedWorkspaceVisibilityForState(state, registry)
    if (visibility.activeThreadRemoved) {
      sseAbortRef.current?.abort()
      sseAbortRef.current = null
      clearBusyWatchdog()
    }
    const roots = visibility.patch.codeWorkspaceRoots ?? state.codeWorkspaceRoots
    saveCodeWorkspaceRoots(roots)
    useChatStore.setState(visibility.patch)
    if (useChatStore.getState().runtimeConnection === 'ready') {
      void useChatStore.getState().refreshThreads()
    }
  })
}

installRemovedWorkspaceSharedStateListener()

/** False for an active thread that never accepted a turn; usage panels skip their requests then. */
export function useActiveThreadMayHaveUsage(): boolean {
  return useChatStore(activeThreadMayHaveUsage)
}
