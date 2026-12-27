import { selectProjectPreview, useProjectPreview, useProjectPreviewAvailable } from '../../history-reference/project-preview-state'
import { ScrollRail } from '../ScrollRail'
import { useRecentProjectHistory } from '../../history-reference/use-recent-project-history'
import { projectRowsWithExits, SidebarProjectHistoryRow, withProjectHistory, type ProjectRow } from './SidebarProjectHistory'
import type { Dispatch, DragEvent as ReactDragEvent, FormEvent,
  MouseEvent as ReactMouseEvent, ReactElement, SetStateAction } from 'react'
import {
  KubaiFolder as Folder,
  KubaiFolderOpen as FolderOpen,
  KubaiFolderPlus as FolderPlus,
  KubaiPlus as Plus
} from '../icons/kubai-main-icons'
import type { NormalizedThread } from '../../agent/types'
import { codeWorkspaceProjectDisplayName } from '../../lib/code-workspace-folder-sets'
import { useChatStore } from '../../store/chat-store'
import { workspaceRootIdentityKey, workspaceRootScopeKey } from '../../lib/workspace-path'
import { ListExitRow } from '../sidebar/ListExitRow'
import { SidebarIconButton, SidebarSearchField, SidebarTreeRow } from '../sidebar/SidebarPrimitives'
import type { ListExitController } from '../sidebar/use-list-exit-motion'
import { SidebarProjectsHeader } from './SidebarProjectsHeader'
import { SidebarEmpty, SidebarThreadSkeleton, ThreadRow } from './SidebarProjectRows'
import { SidebarProjectFolderTree } from './SidebarProjectFolderTree'
import {
  FolderContextMenu,
  ThreadContextMenu,
  ThreadRenameDialog,
  WorkspaceContextMenu,
  type FolderContextMenuState,
  type MoveThreadDialogState,
  type RenameThreadDialogState,
  type SidebarActionDialogState,
  type SidebarFolderDialogState,
  type ThreadContextMenuState,
  type WorkspaceContextMenuState
} from './SidebarProjectOverlays'
import { SidebarProjectsDialogs } from './SidebarProjectsDialogs'
import { SidebarScheduledThreadsHint } from './SidebarScheduledThreadsHint'
import {
  resolvedScheduledActivityForThread,
  sidebarThreadActivity,
  sortSidebarThreads,
  worktreeRecordForSidebarThread,
  type SidebarThreadWorktreeRecord,
  type SidebarThreadWorktrees,
  type SidebarWorkspaceGroup
} from './sidebar-project-selectors'
import type { SidebarThreadOrderTracker } from './sidebar-thread-order-tracker'
import { reconcileSidebarThreadOrder, sidebarThreadOrderScope, type SidebarOrderRegistry } from './sidebar-order'
import {
  isSidebarWorkspaceCollapsed,
  setSidebarWorkspaceCollapsed,
  type SidebarCollapseRegistry
} from './sidebar-collapse'
import { SidebarProjectExpansionControl } from './SidebarProjectExpansionControl'
import {
  sidebarChildFolders,
  sidebarFoldersForWorkspace,
  type SidebarFolderRegistry,
  type SidebarVirtualFolder
} from './sidebar-folders'
import type {
  FolderDropTarget,
  ThreadOrderDropTarget,
  WorkspaceOrderDropTarget
} from './sidebar-project-drag-actions'
import {
  initialSidebarProjectExpansionStage,
  type SidebarProjectExpansionStage
} from './sidebar-project-expansion'
import {
  isForceVisibleSidebarThread,
  reserveLoadMoreStageFor,
  resetExpansionStageFor,
  showMoreStageFor,
  sidebarExpansionWindowFor
} from './sidebar-expansion-window'

type T = (key: string, options?: Record<string, unknown>) => string

export type SidebarThreadListStatus = 'idle' | 'loading' | 'ready' | 'refreshing' | 'error'

export type SidebarProjectsContentProps = {
  t: T
  runtimeReady: boolean; workspaceRoot: string; searchQuery: string; showArchived: boolean
  allGroupsCollapsed: boolean; searchVisible: boolean; busy: boolean
  threadListStatus: SidebarThreadListStatus; threadListError: string | null
  onRetryThreads: () => void
  onLoadMoreThreads: (workspacePath: string) => void
  threadListCursorByWorkspace: Record<string, import('../../store/chat-store-thread-pagination').WorkspaceThreadPageMeta>
  activeView: 'chat' | 'write' | 'claw'; activeThreadId: string | null; locale: string
  displayGroups: SidebarWorkspaceGroup[]
  sidebarCollapse: SidebarCollapseRegistry; sidebarOrder: SidebarOrderRegistry; sidebarFolders: SidebarFolderRegistry
  orderTracker: SidebarThreadOrderTracker
  expandedWorkspaces: Record<string, SidebarProjectExpansionStage>; deletingThreadIds: Record<string, boolean>
  threadExits: ListExitController<NormalizedThread>
  draggingWorkspacePath: string | null; draggingThreadId: string | null
  workspaceOrderDropTarget: WorkspaceOrderDropTarget | null
  threadOrderDropTarget: ThreadOrderDropTarget | null; dragOverWorkspace: string | null
  folderDropTarget: FolderDropTarget | null; threadWorktrees: SidebarThreadWorktrees
  sidebarThreadActivityContext: Parameters<typeof sidebarThreadActivity>[1]
  threadContextMenu: ThreadContextMenuState | null; workspaceContextMenu: WorkspaceContextMenuState | null
  folderContextMenu: FolderContextMenuState | null; actionDialog: SidebarActionDialogState | null
  renameThreadDialog: RenameThreadDialogState | null; moveThreadDialog: MoveThreadDialogState | null
  folderDialog: SidebarFolderDialogState | null
  setSearchOpen: Dispatch<SetStateAction<boolean>>
  setExpandedWorkspaces: Dispatch<SetStateAction<Record<string, SidebarProjectExpansionStage>>>
  setThreadContextMenu: Dispatch<SetStateAction<ThreadContextMenuState | null>>
  setWorkspaceContextMenu: Dispatch<SetStateAction<WorkspaceContextMenuState | null>>
  setFolderContextMenu: Dispatch<SetStateAction<FolderContextMenuState | null>>
  setRenameThreadDialog: Dispatch<SetStateAction<RenameThreadDialogState | null>>
  setFolderDialog: Dispatch<SetStateAction<SidebarFolderDialogState | null>>
  onPickWorkspace: () => void; onSearchQueryChange: (query: string) => void
  onCreateThreadInWorkspace: (workspacePath: string, options?: { forceNew?: boolean }) => Promise<string | null>
  onSelectThread: (threadId: string) => void
  toggleAllGroups: () => void
  persistSidebarCollapse: (update: (current: SidebarCollapseRegistry) => SidebarCollapseRegistry) => void
  openCreateFolderDialog: (workspacePath: string, parentId?: string | null) => void
  openRenameFolderDialog: (workspacePath: string, folder: SidebarVirtualFolder) => void
  submitFolderDialog: (event: FormEvent<HTMLFormElement>) => void
  handleCreateThreadInFolder: (workspacePath: string, folderId: string) => Promise<void>
  handleDeleteFolder: (workspacePath: string, folder: SidebarVirtualFolder) => void
  openThreadContextMenu: (event: ReactMouseEvent<HTMLDivElement>, thread: NormalizedThread) => void
  openWorkspaceContextMenu: (event: ReactMouseEvent<HTMLDivElement>, workspacePath: string) => void
  openFolderContextMenu: (event: ReactMouseEvent<HTMLDivElement>, workspacePath: string, folder: SidebarVirtualFolder) => void
  openThreadPreview: () => void; closeThreadPreview: () => void
  handleWorkspaceDragStart: (event: ReactDragEvent<HTMLDivElement>, workspacePath: string) => void
  handleWorkspaceDragEnd: () => void
  handleWorkspaceDragOver: (event: ReactDragEvent<HTMLDivElement>, workspacePath: string) => void
  handleWorkspaceDragLeave: (event: ReactDragEvent<HTMLDivElement>, workspacePath: string) => void
  handleWorkspaceDrop: (event: ReactDragEvent<HTMLDivElement>, workspacePath: string) => void
  handleThreadDragStart: (event: ReactDragEvent<HTMLDivElement>, thread: NormalizedThread) => void
  handleThreadDragEnd: () => void
  handleThreadDragOver: (event: ReactDragEvent<HTMLDivElement>, thread: NormalizedThread, workspacePath: string, folderId: string | null) => void
  handleThreadDragLeave: (event: ReactDragEvent<HTMLDivElement>, threadId: string) => void
  handleThreadDrop: (event: ReactDragEvent<HTMLDivElement>, thread: NormalizedThread, workspacePath: string, folderId: string | null) => void
  handleFolderDragOver: (event: ReactDragEvent<HTMLDivElement>, workspacePath: string, folderId: string) => void
  handleFolderDragLeave: (event: ReactDragEvent<HTMLDivElement>, workspacePath: string, folderId: string) => void
  handleFolderDrop: (event: ReactDragEvent<HTMLDivElement>, workspacePath: string, folderId: string) => void
  threadMoveDisabledReason: (thread: NormalizedThread, record?: SidebarThreadWorktreeRecord) => string
  openMoveThreadDialog: (thread: NormalizedThread, record?: SidebarThreadWorktreeRecord) => void
  handlePinThread: (thread: NormalizedThread, pinned: boolean) => Promise<void>
  openRenameThreadDialog: (thread: NormalizedThread) => void
  handleSummarizeThread: (thread: NormalizedThread) => Promise<void>; handlePruneThread: (thread: NormalizedThread) => Promise<void>
  handleCopyThreadId: (thread: NormalizedThread) => Promise<void>
  handleArchiveThread: (thread: NormalizedThread) => Promise<void>
  handleDeleteThread: (thread: NormalizedThread) => Promise<void>
  handleRestoreThread: (thread: NormalizedThread) => Promise<void>
  openWorkspaceInSystem: (workspacePath: string) => Promise<void>
  handleArchiveWorkspaceThreads: (workspacePath: string) => Promise<void>
  handleRemoveWorkspace: (workspacePath: string) => Promise<void>
  archivableWorkspaceThreads: (workspacePath: string) => NormalizedThread[]
  closeRenameThreadDialog: () => void; submitRenameThreadDialog: (event: FormEvent<HTMLFormElement>) => Promise<void>
  closeMoveThreadDialog: () => void
  confirmThreadWorkspaceMove: (thread: NormalizedThread, workspacePath: string, record?: SidebarThreadWorktreeRecord) => void
  submitMoveThreadDialog: () => Promise<void>; closeActionDialog: () => void; submitActionDialog: () => Promise<void>
  /** Scheduled-run sessions live in Automation; this points the user there. */
  scheduledThreadCount: number
  onOpenSchedule: () => void
}

export function SidebarProjectsContent(props: SidebarProjectsContentProps): ReactElement {
  const {
    t, runtimeReady, workspaceRoot, searchQuery, showArchived, allGroupsCollapsed, searchVisible,
    busy, activeView, activeThreadId, locale, displayGroups, sidebarCollapse, sidebarOrder, orderTracker,
    threadListStatus, threadListError, onRetryThreads, onLoadMoreThreads,
    threadListCursorByWorkspace,
    sidebarFolders, expandedWorkspaces, deletingThreadIds, threadExits, draggingWorkspacePath, draggingThreadId,
    workspaceOrderDropTarget, threadOrderDropTarget, dragOverWorkspace, folderDropTarget,
    threadWorktrees, sidebarThreadActivityContext, threadContextMenu, workspaceContextMenu,
    folderContextMenu, actionDialog, renameThreadDialog, moveThreadDialog, folderDialog,
    setSearchOpen, setExpandedWorkspaces, setThreadContextMenu, setWorkspaceContextMenu,
    setFolderContextMenu, setRenameThreadDialog, setFolderDialog, onPickWorkspace,
    onSearchQueryChange, onCreateThreadInWorkspace, onSelectThread, toggleAllGroups,
    persistSidebarCollapse, openCreateFolderDialog, openRenameFolderDialog, submitFolderDialog,
    handleCreateThreadInFolder, handleDeleteFolder, openThreadContextMenu,
    openWorkspaceContextMenu, openFolderContextMenu, openThreadPreview, closeThreadPreview,
    handleWorkspaceDragStart, handleWorkspaceDragEnd, handleWorkspaceDragOver,
    handleWorkspaceDragLeave, handleWorkspaceDrop, handleThreadDragStart, handleThreadDragEnd,
    handleThreadDragOver, handleThreadDragLeave, handleThreadDrop, handleFolderDragOver,
    handleFolderDragLeave, handleFolderDrop, threadMoveDisabledReason, openMoveThreadDialog,
    handlePinThread, openRenameThreadDialog, handleSummarizeThread, handlePruneThread, handleCopyThreadId,
    handleArchiveThread,
    handleDeleteThread, handleRestoreThread, openWorkspaceInSystem, handleArchiveWorkspaceThreads,
    handleRemoveWorkspace, archivableWorkspaceThreads, closeRenameThreadDialog,
    submitRenameThreadDialog, closeMoveThreadDialog, confirmThreadWorkspaceMove,
    submitMoveThreadDialog, closeActionDialog, submitActionDialog,
    scheduledThreadCount, onOpenSchedule
  } = props
  const folderSets = useChatStore((state) => state.codeWorkspaceFolderSets)
  const runningLabel = t('sidebarThreadRunning')
  const codeChat = useProjectPreviewAvailable()
  const historyProject = runtimeReady && codeChat && activeView === 'chat' && !showArchived && workspaceRoot
    ? displayGroups.find(([path]) => workspaceRootScopeKey(path) === workspaceRootScopeKey(workspaceRoot)
      && !isSidebarWorkspaceCollapsed(sidebarCollapse, path))?.[0] : undefined
  const preview = useProjectPreview()
  const history = useRecentProjectHistory(historyProject ? workspaceRoot : '', searchQuery)

  const renderThreadRow = (
    thread: NormalizedThread,
    workspacePath: string,
    folderId: string | null,
    exiting = false
  ): ReactElement => {
    const activity = sidebarThreadActivity(thread, sidebarThreadActivityContext)
    return (
      <ListExitRow key={thread.id} exiting={exiting} gap={folderId ? 3 : 2}>
        <ThreadRow
          layout={folderId ? 'folder' : 'project'}
          thread={thread}
          worktreeRecord={worktreeRecordForSidebarThread(thread, threadWorktrees)}
          active={!preview && !exiting && (activeView === 'chat' || activeView === 'write') && activeThreadId === thread.id}
          deleting={!exiting && deletingThreadIds[thread.id] === true}
          locale={locale}
          showRunning={activity === 'running'}
          showFailed={activity === 'failed'}
          showUnread={activity === 'unread'}
          showAwaitingInput={activity === 'awaiting-input'}
          scheduledActivity={activity === 'scheduled'
            ? resolvedScheduledActivityForThread(thread, sidebarThreadActivityContext.scheduledThreadActivities)
            : undefined}
          onSelect={() => onSelectThread(thread.id)}
          onContextMenu={(event) => openThreadContextMenu(event, thread)}
          onPreviewOpen={openThreadPreview}
          onPreviewClose={closeThreadPreview}
          draggable={!exiting && deletingThreadIds[thread.id] !== true}
          dragging={!exiting && draggingThreadId === thread.id}
          dropPosition={
            !exiting
            && threadOrderDropTarget?.threadId === thread.id
            && threadOrderDropTarget.folderId === folderId
            && workspaceRootIdentityKey(threadOrderDropTarget.workspacePath) === workspaceRootIdentityKey(workspacePath)
              ? threadOrderDropTarget.position
              : null
          }
          onDragStart={(event) => handleThreadDragStart(event, thread)}
          onDragEnd={handleThreadDragEnd}
          onDragOver={(event) => handleThreadDragOver(event, thread, workspacePath, folderId)}
          onDragLeave={(event) => handleThreadDragLeave(event, thread.id)}
          onDrop={(event) => handleThreadDrop(event, thread, workspacePath, folderId)}
          onPin={() => void handlePinThread(thread, thread.pinned !== true)}
          onRename={() => openRenameThreadDialog(thread)}
          onArchive={() => void handleArchiveThread(thread)}
          onDelete={() => void handleDeleteThread(thread)}
          onRestore={() => void handleRestoreThread(thread)}
        />
      </ListExitRow>
    )
  }
  return (
    <div className="ds-no-drag flex min-h-0 flex-1 flex-col" data-sidebar-section="projects">
      <SidebarProjectsHeader
        allGroupsCollapsed={allGroupsCollapsed}
        searchVisible={searchVisible}
        onToggle={toggleAllGroups}
        onToggleSearch={() => setSearchOpen((open) => !open)}
        onPickWorkspace={onPickWorkspace}
        t={t}
      />

      {searchVisible ? (
        <div className="mb-2 flex items-center gap-1 px-2">
          <SidebarSearchField
            value={searchQuery}
            onChange={onSearchQueryChange}
            placeholder={t('sidebarSearchThreads')}
            clearLabel={t('clear')}
          />
        </div>
      ) : null}

      <div data-kun-drag-scroll className="sidebar-projects-list min-h-0 flex-1 overflow-x-hidden overflow-y-auto pb-2 pr-1 pt-0.5">
        <ScrollRail compact />
        {displayGroups.length === 0 ? (
          threadListStatus === 'error' ? (
            <div className="mx-2 mt-2 rounded-lg px-2 py-2">
              <p className="text-[13px] leading-5 text-ds-faint">{t('sidebarWorkspaceLoadError')}</p>
              {threadListError ? (
                <p className="mt-0.5 text-[12px] leading-4 text-ds-faint/80">{threadListError}</p>
              ) : null}
              <button
                type="button"
                data-cursor-spotlight-target
                onClick={onRetryThreads}
                className="mt-2 rounded-md px-2 py-1 text-[12px] font-medium text-ds-muted transition hover:bg-[var(--ds-sidebar-row-hover)] hover:text-ds-ink"
              >
                {t('retryConnection')}
              </button>
            </div>
          ) : threadListStatus === 'loading' || threadListStatus === 'idle' ? (
            <SidebarThreadSkeleton />
          ) : (
            <SidebarEmpty
              runtimeReady={runtimeReady}
              hasWorkspace={!!workspaceRoot}
              onPickWorkspace={onPickWorkspace}
              t={t}
            />
          )
        ) : null}

        {displayGroups.map(([workspacePath, list]) => {
          const folderName = codeWorkspaceProjectDisplayName(folderSets, workspacePath)
          const isCollapsed = isSidebarWorkspaceCollapsed(sidebarCollapse, workspacePath)
          const isDragOver =
            dragOverWorkspace !== null
            && workspaceRootIdentityKey(dragOverWorkspace) === workspaceRootIdentityKey(workspacePath)
          const workspaceDropPosition =
            workspaceOrderDropTarget
            && workspaceRootIdentityKey(workspaceOrderDropTarget.workspacePath) === workspaceRootIdentityKey(workspacePath)
              ? workspaceOrderDropTarget.position
              : null
          const threadOrderScope = sidebarThreadOrderScope(workspacePath)
          const savedThreadOrder = sidebarOrder.threadIdsByScope[threadOrderScope] ?? []
          const sortedThreads = reconcileSidebarThreadOrder(
            sortSidebarThreads(list),
            savedThreadOrder
          )
          const workspaceFolders = sidebarFoldersForWorkspace(sidebarFolders, workspacePath)
          const assignedThreadIds = new Set(
            workspaceFolders.flatMap((folder) => folder.threadIds)
          )
          const threadsById = new Map(sortedThreads.map((thread) => [thread.id, thread] as const))
          const rootThreads = orderTracker.reconcile({
            baselineKey: savedThreadOrder.join('\n'),
            containerKey: `${threadOrderScope}:root`,
            context: sidebarThreadActivityContext,
            threads: sortedThreads.filter((thread) => !assignedThreadIds.has(thread.id))
          })
          const exitScopePrefix = `${threadOrderScope}:${showArchived ? 'archived' : 'active'}:${searchQuery.trim()}`
          const visibleFolder = (folder: SidebarVirtualFolder): boolean => {
            if (!searchQuery.trim() && !showArchived) return true
            if (folder.threadIds.some((threadId) => threadsById.has(threadId))) return true
            if (threadExits.hasScope(`${exitScopePrefix}:folder:${folder.id}`)) return true
            return sidebarChildFolders(workspaceFolders, folder.id).some(visibleFolder)
          }
          const rootFolders = sidebarChildFolders(workspaceFolders, null).filter(visibleFolder)
          const rootRows = workspacePath === historyProject
            ? withProjectHistory(rootThreads, history.rows, sidebarThreadActivityContext) : rootThreads
          const forceVisibleThread = (row: ProjectRow): boolean =>
            'session' in row ? row.key === preview?.row.key : isForceVisibleSidebarThread(row, activeThreadId, sidebarThreadActivityContext)
          const expansionWindow = sidebarExpansionWindowFor(
            rootRows,
            expandedWorkspaces,
            workspacePath,
            forceVisibleThread
          )
          const { stage: expansionStage, visibleThreads, hiddenCount: hiddenThreadCount, nextBatchCount } = expansionWindow
          const renderedRootThreads = projectRowsWithExits(visibleThreads, threadExits, `${exitScopePrefix}:root`)
          const workspaceCursor = threadListCursorByWorkspace[workspaceRootIdentityKey(workspacePath)]
          const workspacePageLoading = workspaceCursor?.status === 'loading'
          const canLoadWorkspacePage = workspaceCursor?.status === 'unknown'
            || (workspaceCursor?.status === 'ready' && workspaceCursor.hasMore)
          const showExpansionControl = hiddenThreadCount > 0
            || canLoadWorkspacePage
            || workspacePageLoading
            || expansionStage > initialSidebarProjectExpansionStage()
          const collapseExpansion = (): void => {
            setExpandedWorkspaces((current) => resetExpansionStageFor(current, workspacePath))
          }
          return (
            <div
              key={workspacePath}
              className={`relative ${isCollapsed ? 'mb-0.5' : 'mb-3'} ${
                workspaceDropPosition === 'before'
                  ? "before:absolute before:inset-x-2 before:top-0 before:z-10 before:h-0.5 before:rounded-full before:bg-accent before:content-['']"
                  : workspaceDropPosition === 'after'
                    ? "after:absolute after:bottom-0 after:inset-x-2 after:z-10 after:h-0.5 after:rounded-full after:bg-accent after:content-['']"
                    : ''
              }`}
            >
              <SidebarTreeRow
                title={workspacePath}
                ariaLabel={workspacePath}
                onClick={() => {
                  if (!isCollapsed) collapseExpansion()
                  persistSidebarCollapse((current) =>
                    setSidebarWorkspaceCollapsed(current, workspacePath, !isCollapsed)
                  )
                }}
                onContextMenu={(event) => openWorkspaceContextMenu(event, workspacePath)}
                draggable
                onDragStart={(event) => handleWorkspaceDragStart(event, workspacePath)}
                onDragEnd={handleWorkspaceDragEnd}
                onDragOver={(event) => handleWorkspaceDragOver(event, workspacePath)}
                onDragLeave={(event) => handleWorkspaceDragLeave(event, workspacePath)}
                onDrop={(event) => handleWorkspaceDrop(event, workspacePath)}
                className={`min-h-[34px] ${
                  isDragOver
                    ? 'bg-accent/10 shadow-[inset_0_0_0_1px_rgba(79,124,255,0.32)]'
                    : ''
                } ${
                  draggingWorkspacePath !== null
                  && workspaceRootIdentityKey(draggingWorkspacePath) === workspaceRootIdentityKey(workspacePath)
                    ? 'opacity-55'
                    : ''
                }`}
                buttonClassName="sidebar-project-header items-center gap-2.5 px-2.5 py-1.5"
                actionsVisibility="hidden"
                actionsLayout="swap"
                actions={
                  <>
                    <SidebarIconButton
                      onClick={() => openCreateFolderDialog(workspacePath)}
                      title={t('sidebarFolderCreate')}
                      ariaLabel={t('sidebarFolderCreate')}
                      className="!h-[26px] !w-[26px]"
                      stopPropagation
                    >
                      <FolderPlus className="h-3.5 w-3.5" strokeWidth={1.8} />
                    </SidebarIconButton>
                    <SidebarIconButton
                      onClick={() => onCreateThreadInWorkspace(workspacePath)}
                      title={t('sidebarWorkspaceNewThread')}
                      ariaLabel={t('sidebarWorkspaceNewThread')}
                      className="!h-[26px] !w-[26px]"
                      stopPropagation
                    >
                      <Plus className="h-3.5 w-3.5" strokeWidth={1.9} />
                    </SidebarIconButton>
                  </>
                }
              >
                {isCollapsed ? (
                  <Folder className="h-[17px] w-[17px] shrink-0 text-ds-muted" strokeWidth={1.75} />
                ) : (
                  <FolderOpen className="h-[17px] w-[17px] shrink-0 text-ds-muted" strokeWidth={1.75} />
                )}
                <span className="ds-type-ui min-w-0 flex-1 truncate font-[550] text-ds-ink">{folderName}</span>
              </SidebarTreeRow>

              {!isCollapsed ? (
                <div className="mt-0.5 flex flex-col gap-0.5">
                  <SidebarProjectFolderTree
                    t={t}
                    workspacePath={workspacePath}
                    threadOrderScope={threadOrderScope}
                    workspaceFolders={workspaceFolders}
                    rootFolders={rootFolders}
                    threadsById={threadsById}
                    sidebarCollapse={sidebarCollapse}
                    orderTracker={orderTracker}
                    sidebarThreadActivityContext={sidebarThreadActivityContext}
                    folderDropTarget={folderDropTarget}
                    runningLabel={runningLabel}
                    threadExits={threadExits}
                    exitScopePrefix={exitScopePrefix}
                    visibleFolder={visibleFolder}
                    persistSidebarCollapse={persistSidebarCollapse}
                    openCreateFolderDialog={openCreateFolderDialog}
                    openFolderContextMenu={openFolderContextMenu}
                    handleCreateThreadInFolder={handleCreateThreadInFolder}
                    handleFolderDragOver={handleFolderDragOver}
                    handleFolderDragLeave={handleFolderDragLeave}
                    handleFolderDrop={handleFolderDrop}
                    renderThreadRow={renderThreadRow}
                  />
                  {renderedRootThreads.length === 0 && rootFolders.length === 0 ? (
                    threadListStatus === 'ready' || threadListStatus === 'refreshing' ? (
                      <div className="sidebar-project-empty flex items-center justify-between gap-2 py-1.5 pl-[38px] pr-2.5">
                        <div className="text-[12.5px] leading-5 text-ds-faint">
                          {searchQuery.trim()
                            ? t('sidebarSearchEmpty')
                            : showArchived
                              ? t('sidebarArchiveEmpty')
                              : t('sidebarWorkspaceEmpty')}
                        </div>
                        {!showArchived && !searchQuery.trim() ? (
                          <button
                            type="button"
                            data-cursor-spotlight-target
                            onClick={() => onCreateThreadInWorkspace(workspacePath)}
                            className="shrink-0 rounded-md px-2 py-1 text-[12px] font-medium text-ds-faint transition hover:bg-[var(--ds-sidebar-row-hover)] hover:text-ds-ink"
                          >
                            {t('sidebarWorkspaceNewThread')}
                          </button>
                        ) : null}
                      </div>
                    ) : threadListStatus === 'error' ? (
                      <div className="sidebar-project-empty py-1.5 pl-[38px] pr-2.5">
                        <p className="text-[12.5px] leading-5 text-ds-faint">{t('sidebarWorkspaceLoadError')}</p>
                        <button
                          type="button"
                          data-cursor-spotlight-target
                          onClick={onRetryThreads}
                          className="mt-1 rounded-md px-2 py-1 text-[12px] font-medium text-ds-faint transition hover:bg-[var(--ds-sidebar-row-hover)] hover:text-ds-ink"
                        >
                          {t('retryConnection')}
                        </button>
                      </div>
                    ) : (
                      <SidebarThreadSkeleton />
                    )
                  ) : renderedRootThreads.map(({ item, exiting }) => 'session' in item
                    ? <SidebarProjectHistoryRow key={item.key} row={item} readOnlyLabel={t('codexHistoryReadOnly')}
                        active={preview?.row.key === item.key} onOpen={() => selectProjectPreview(item)} />
                    : renderThreadRow(item, workspacePath, null, exiting)
                  )}
                  {showExpansionControl ? (
                    <SidebarProjectExpansionControl
                      nextThreadCount={nextBatchCount}
                      canLoadMore={canLoadWorkspacePage}
                      loading={workspacePageLoading}
                      canCollapse={expansionStage > initialSidebarProjectExpansionStage()}
                      onShowMore={() => {
                        setExpandedWorkspaces((current) => ({
                          ...current,
                          [workspacePath]: showMoreStageFor(
                            current,
                            workspacePath,
                            rootRows.length
                          )
                        }))
                      }}
                      onLoadMore={() => {
                        setExpandedWorkspaces((current) =>
                          reserveLoadMoreStageFor(current, workspacePath, rootRows.length)
                        )
                        onLoadMoreThreads(workspacePath)
                      }}
                      onCollapse={collapseExpansion}
                      t={t}
                    />
                  ) : null}
                </div>
              ) : null}
            </div>
          )
        })}
      </div>

      {threadContextMenu ? (
        <ThreadContextMenu
          state={threadContextMenu}
          busy={deletingThreadIds[threadContextMenu.thread.id] === true}
          moveDisabled={busy || Boolean(threadMoveDisabledReason(threadContextMenu.thread, threadContextMenu.worktreeRecord))}
          moveDisabledTitle={threadMoveDisabledReason(threadContextMenu.thread, threadContextMenu.worktreeRecord) || undefined}
          onClose={() => setThreadContextMenu(null)}
          onMove={() => openMoveThreadDialog(threadContextMenu.thread, threadContextMenu.worktreeRecord)}
          onPin={() => void handlePinThread(threadContextMenu.thread, threadContextMenu.thread.pinned !== true)}
          onRename={() => openRenameThreadDialog(threadContextMenu.thread)}
          onSummarize={() => void handleSummarizeThread(threadContextMenu.thread)} onPrune={() => void handlePruneThread(threadContextMenu.thread)}
          onCopyId={() => void handleCopyThreadId(threadContextMenu.thread)}
          onArchive={() => void handleArchiveThread(threadContextMenu.thread)}
          onDelete={() => void handleDeleteThread(threadContextMenu.thread)}
          onRestore={() => void handleRestoreThread(threadContextMenu.thread)}
          t={t}
        />
      ) : null}

      {workspaceContextMenu ? (
        <WorkspaceContextMenu
          state={workspaceContextMenu}
          onClose={() => setWorkspaceContextMenu(null)}
          onNewThread={() => onCreateThreadInWorkspace(workspaceContextMenu.workspacePath)}
          onNewFolder={() => openCreateFolderDialog(workspaceContextMenu.workspacePath)}
          onOpenInSystem={() => void openWorkspaceInSystem(workspaceContextMenu.workspacePath)}
          onArchiveThreads={() => void handleArchiveWorkspaceThreads(workspaceContextMenu.workspacePath)}
          onRemove={() => void handleRemoveWorkspace(workspaceContextMenu.workspacePath)}
          archiveDisabled={archivableWorkspaceThreads(workspaceContextMenu.workspacePath).length === 0}
          t={t}
        />
      ) : null}

      {folderContextMenu ? (
        <FolderContextMenu
          state={folderContextMenu}
          onClose={() => setFolderContextMenu(null)}
          onNewThread={() =>
            void handleCreateThreadInFolder(
              folderContextMenu.workspacePath,
              folderContextMenu.folder.id
            )
          }
          onNewFolder={() =>
            openCreateFolderDialog(
              folderContextMenu.workspacePath,
              folderContextMenu.folder.id
            )
          }
          onRename={() =>
            openRenameFolderDialog(folderContextMenu.workspacePath, folderContextMenu.folder)
          }
          onDelete={() =>
            handleDeleteFolder(folderContextMenu.workspacePath, folderContextMenu.folder)
          }
          t={t}
        />
      ) : null}

      {renameThreadDialog ? (
        <ThreadRenameDialog
          state={renameThreadDialog}
          onClose={closeRenameThreadDialog}
          onValueChange={(value) =>
            setRenameThreadDialog((current) => current ? { ...current, value } : current)
          }
          onSubmit={(event) => void submitRenameThreadDialog(event)}
          t={t}
        />
      ) : null}

      <SidebarScheduledThreadsHint
        count={scheduledThreadCount}
        label={t('sidebarScheduledSessionsHint', { count: scheduledThreadCount })}
        onOpen={onOpenSchedule}
      />

      <SidebarProjectsDialogs
        folderDialog={folderDialog}
        setFolderDialog={setFolderDialog}
        submitFolderDialog={submitFolderDialog}
        moveThreadDialog={moveThreadDialog}
        closeMoveThreadDialog={closeMoveThreadDialog}
        confirmThreadWorkspaceMove={confirmThreadWorkspaceMove}
        submitMoveThreadDialog={submitMoveThreadDialog}
        actionDialog={actionDialog}
        closeActionDialog={closeActionDialog}
        submitActionDialog={submitActionDialog}
        threadWorktrees={threadWorktrees}
        t={t}
      />
    </div>
  )
}
