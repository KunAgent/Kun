import {
  mergeComposerPickList,
  readStoredComposerFastMode,
  readStoredComposerSpeedTier,
  readStoredComposerPersonaId,
  readStoredComposerMode
} from './chat-store-helpers'
import { defaultConversationWorkspaceRoot } from '../lib/workspace-path'
import { readCodeWorkspaceFolderSets } from '../lib/code-workspace-folder-sets'
import { readRemovedCodeWorkspaces } from '../lib/removed-code-workspaces'
import {
  clearProtectedSurfaceRestore,
  readProtectedSurfaceRestore
} from '../extensions/protected-surface-session'

import { readUnreadCompletions } from './unread-completions'

/**
 * Remote web never needs the protected-surface reload restore (there are no
 * extension content scripts in a browser), and restoring into the desktop
 * settings route there used to trap the page on a permanent loading state.
 */
function readInitialProtectedSurfaceRestore(): ReturnType<typeof readProtectedSurfaceRestore> {
  if (typeof window !== 'undefined' && window.kunGui?.isRemoteWeb === true) {
    clearProtectedSurfaceRestore('settings')
    clearProtectedSurfaceRestore('initial-setup')
    return undefined
  }
  return readProtectedSurfaceRestore()
}

export function createInitialChatStoreState(workingDirectoryLabel: string) {
  const protectedSurfaceRestore = readInitialProtectedSurfaceRestore()
  return {
    route: (protectedSurfaceRestore === 'settings' ? 'settings' : 'chat') as 'settings' | 'chat',
    settingsReturnRoute: 'chat' as const,
    pluginHostRoute: 'chat' as const,
    settingsSection: 'general' as const,
    initialSetupOpen: protectedSurfaceRestore === 'initial-setup',
    initialSetupMode: 'required' as const,
    workspaceRoot: '',
    workspaceRootLocal: false,
    conversationWorkspaceRoot: defaultConversationWorkspaceRoot(),
    workspaceLabel: workingDirectoryLabel,
    runtimeConnection: 'idle' as const,
    runtimeStatus: null,
    codeWorkspaceRoots: [],
    codeWorkspaceFolderSets: readCodeWorkspaceFolderSets(),
    // Hydrate hidden projects at store creation so the first sidebar render
    // already excludes them (no flash from the local thread cache).
    removedCodeWorkspaces: readRemovedCodeWorkspaces(),
    threads: [],
    threadListStatus: 'idle' as const,
    threadListError: null,
    threadListCursorByWorkspace: {},
    knowledgeBaseStatuses: {},
    threadSearch: '',
    showArchivedThreads: false,
    activeThreadId: null,
    threadLoadingId: null,
    threadRefreshingId: null,
    threadHistoryCursor: null,
    threadHasMoreHistory: false,
    threadHistoryLoading: false,
    lastCodeThreadId: null,
    lastAdeThreadId: null,
    adeDraftOpen: false,
    adeDraftRevision: 0,
    adeThreads: [],
    activeThreadRelation: null,
    activeThreadParentId: null,
    activeThreadGoal: null,
    activeThreadTodos: null,
    blocks: [],
    liveReasoning: '',
    liveAssistant: '',
    lastSeq: 0,
    usageRefreshKey: 0,
    lastContextSnapshot: null,
    lastDelegatedRuntimeState: null,
    lastHarnessRuntimeState: null,
    lastTurnUsage: null,
    turnTimingMetrics: new Map(),
    busy: false,
    busyUnconfirmed: false,
    error: null,
    runtimeErrorDetail: null,
    currentTurnId: null,
    currentTurnOrchestration: null,
    currentTurnUserId: null,
    currentTurnStartedAtMs: null,
    turnStartedAtByUserId: {},
    turnDurationByUserId: {},
    turnReasoningFirstAtByUserId: {},
    turnReasoningLastAtByUserId: {},
    inspectorSelectedId: null,
    composerMode: readStoredComposerMode(),
    // The workbench execution-settings hook mirrors runtime settings here
    // once loaded; null keeps sends on the runtime defaults until then.
    composerExecutionSettings: null,
    composerOrchestration: 'direct' as const,
    graphEnabled: false,
    composerModel: '',
    composerProviderId: '',
    composerProjectDefaults: null,
    composerRouteExplicitWorkspaceRoot: '',
    composerProjectCollaborationExplicitWorkspaceRoot: '',
    composerHarnessId: '',
    composerCollaborationEnabled: true,
    composerCredentialMode: '',
    composerIsolation: 'local' as const,
    composerIsolationExplicitWorkspaceRoot: '',
    composerWorktreeStartFrom: undefined,
    composerReasoningEffort: 'max' as const,
    composerFastMode: readStoredComposerFastMode(),
    composerSpeedTier: readStoredComposerSpeedTier(),
    composerAgentId: '',
    composerPersonaId: readStoredComposerPersonaId(),
    composerPersonaEnabled: true,
    composerPickList: mergeComposerPickList(false, []),
    composerModelGroups: [],
    composerDefaultModel: null,
    composerModelCatalogStatus: 'idle' as const,
    disabledSkillIds: [],
    codeAgentPresets: [],
    queuedMessages: [],
    extensionComposerContexts: [],
    watchTurnCompletion: {},
    awaitingUserInputThreadIds: {},
    unreadThreadIds: readUnreadCompletions(),
    writeAssistantVisibleThreadId: null,
    scheduledThreadActivities: {},
    sideConversations: {},
    sidePanel: { open: false, activeSideId: null },
    clawChannels: [],
    activeClawChannelId: ''
  }
}
