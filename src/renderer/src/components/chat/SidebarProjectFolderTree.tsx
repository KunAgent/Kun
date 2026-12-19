import type { DragEvent as ReactDragEvent, MouseEvent as ReactMouseEvent, ReactElement } from 'react'
import { ChevronDown, ChevronRight } from 'lucide-react'
import {
  KubaiFolder as Folder,
  KubaiFolderOpen as FolderOpen,
  KubaiFolderPlus as FolderPlus,
  KubaiPlus as Plus
} from '../icons/kubai-main-icons'
import type { NormalizedThread } from '../../agent/types'
import { workspaceRootIdentityKey } from '../../lib/workspace-path'
import { SidebarIconButton, SidebarTreeRow } from '../sidebar/SidebarPrimitives'
import type { ListExitController } from '../sidebar/use-list-exit-motion'
import { ThreadRunningIndicator } from './SidebarProjectRows'
import { sidebarThreadActivity } from './sidebar-project-selectors'
import type { SidebarThreadOrderTracker } from './sidebar-thread-order-tracker'
import {
  isSidebarFolderCollapsed,
  setSidebarFolderCollapsed,
  type SidebarCollapseRegistry
} from './sidebar-collapse'
import {
  sidebarChildFolders,
  sidebarFolderDescendantThreadIds,
  sidebarFolderThreadCount,
  type SidebarVirtualFolder
} from './sidebar-folders'
import type { FolderDropTarget } from './sidebar-project-drag-actions'

type Props = {
  t: (key: string, options?: Record<string, unknown>) => string
  workspacePath: string
  threadOrderScope: string
  workspaceFolders: SidebarVirtualFolder[]
  rootFolders: SidebarVirtualFolder[]
  threadsById: Map<string, NormalizedThread>
  sidebarCollapse: SidebarCollapseRegistry
  orderTracker: SidebarThreadOrderTracker
  sidebarThreadActivityContext: Parameters<typeof sidebarThreadActivity>[1]
  folderDropTarget: FolderDropTarget | null
  runningLabel: string
  threadExits: ListExitController<NormalizedThread>
  exitScopePrefix: string
  visibleFolder: (folder: SidebarVirtualFolder) => boolean
  persistSidebarCollapse: (update: (current: SidebarCollapseRegistry) => SidebarCollapseRegistry) => void
  openCreateFolderDialog: (workspacePath: string, parentId?: string | null) => void
  openFolderContextMenu: (event: ReactMouseEvent<HTMLDivElement>, workspacePath: string, folder: SidebarVirtualFolder) => void
  handleCreateThreadInFolder: (workspacePath: string, folderId: string) => Promise<void>
  handleFolderDragOver: (event: ReactDragEvent<HTMLDivElement>, workspacePath: string, folderId: string) => void
  handleFolderDragLeave: (event: ReactDragEvent<HTMLDivElement>, workspacePath: string, folderId: string) => void
  handleFolderDrop: (event: ReactDragEvent<HTMLDivElement>, workspacePath: string, folderId: string) => void
  renderThreadRow: (
    thread: NormalizedThread,
    workspacePath: string,
    folderId: string | null,
    exiting: boolean
  ) => ReactElement
}

export function SidebarProjectFolderTree(props: Props): ReactElement {
  const {
    t,
    workspacePath,
    threadOrderScope,
    workspaceFolders,
    rootFolders,
    threadsById,
    sidebarCollapse,
    orderTracker,
    sidebarThreadActivityContext,
    folderDropTarget,
    runningLabel,
    threadExits,
    exitScopePrefix,
    visibleFolder,
    persistSidebarCollapse,
    openCreateFolderDialog,
    openFolderContextMenu,
    handleCreateThreadInFolder,
    handleFolderDragOver,
    handleFolderDragLeave,
    handleFolderDrop,
    renderThreadRow
  } = props

  const renderFolder = (item: SidebarVirtualFolder): ReactElement => {
    const folderCollapsed = isSidebarFolderCollapsed(
      sidebarCollapse,
      workspacePath,
      item.id
    )
    const folderThreadIds = sidebarFolderDescendantThreadIds(workspaceFolders, item.id)
    const folderHasRunning = folderThreadIds.some((threadId) => {
      const thread = threadsById.get(threadId)
      return thread && sidebarThreadActivity(thread, sidebarThreadActivityContext) === 'running'
    })
    const folderThreads = orderTracker.reconcile({
      baselineKey: item.threadIds.join('\n'),
      containerKey: `${threadOrderScope}:folder:${item.id}`,
      context: sidebarThreadActivityContext,
      threads: item.threadIds.flatMap((threadId) => {
        const thread = threadsById.get(threadId)
        return thread ? [thread] : []
      })
    })
    const renderedFolderThreads = threadExits.merge(`${exitScopePrefix}:folder:${item.id}`, folderThreads)
    const childFolders = sidebarChildFolders(workspaceFolders, item.id).filter(visibleFolder)
    const isFolderDragOver =
      folderDropTarget?.folderId === item.id
      && workspaceRootIdentityKey(folderDropTarget.workspacePath) === workspaceRootIdentityKey(workspacePath)
    return (
      <div key={item.id}>
        <SidebarTreeRow
          title={item.name}
          ariaLabel={[
            t('sidebarFolderAriaLabel', {
              name: item.name,
              count: sidebarFolderThreadCount(workspaceFolders, item.id)
            }),
            folderHasRunning ? runningLabel : ''
          ].filter(Boolean).join(' - ')}
          onClick={() =>
            persistSidebarCollapse((current) =>
              setSidebarFolderCollapsed(
                current,
                workspacePath,
                item.id,
                !folderCollapsed
              )
            )
          }
          onContextMenu={(event) => openFolderContextMenu(event, workspacePath, item)}
          onDragOver={(event) => handleFolderDragOver(event, workspacePath, item.id)}
          onDragLeave={(event) => handleFolderDragLeave(event, workspacePath, item.id)}
          onDrop={(event) => handleFolderDrop(event, workspacePath, item.id)}
          className={`min-h-[32px] ${
            isFolderDragOver
              ? 'bg-accent/10 shadow-[inset_0_0_0_1px_rgba(79,124,255,0.32)]'
              : ''
          }`}
          buttonClassName="items-center gap-1.5 px-2 py-1.5"
          actionsVisibility="hidden"
          actionsLayout="overlay"
          actions={
            <>
              <SidebarIconButton
                onClick={() => openCreateFolderDialog(workspacePath, item.id)}
                title={t('sidebarFolderCreateChild')}
                ariaLabel={t('sidebarFolderCreateChild')}
                className="h-6 w-6"
                stopPropagation
              >
                <FolderPlus className="h-3.5 w-3.5" strokeWidth={1.8} />
              </SidebarIconButton>
              <SidebarIconButton
                onClick={() => void handleCreateThreadInFolder(workspacePath, item.id)}
                title={t('sidebarWorkspaceNewThread')}
                ariaLabel={t('sidebarWorkspaceNewThread')}
                className="h-6 w-6"
                stopPropagation
              >
                <Plus className="h-3.5 w-3.5" strokeWidth={1.9} />
              </SidebarIconButton>
            </>
          }
        >
          {folderCollapsed
            ? <ChevronRight className="h-3 w-3 shrink-0 text-ds-faint" strokeWidth={2} />
            : <ChevronDown className="h-3 w-3 shrink-0 text-ds-faint" strokeWidth={2} />}
          {folderCollapsed
            ? <Folder className="h-3.5 w-3.5 shrink-0 text-ds-muted" strokeWidth={1.8} />
            : <FolderOpen className="h-3.5 w-3.5 shrink-0 text-ds-muted" strokeWidth={1.8} />}
          <span className="min-w-0 flex-1 truncate text-[13px] text-ds-ink">
            {item.name}
          </span>
          {folderHasRunning ? <ThreadRunningIndicator label={runningLabel} /> : null}
          <span className="shrink-0 rounded-md bg-ds-card/70 px-1.5 py-0.5 text-[10.5px] text-ds-faint tabular-nums transition group-hover:opacity-0 group-focus-within:opacity-0">
            {sidebarFolderThreadCount(workspaceFolders, item.id)}
          </span>
        </SidebarTreeRow>
        {!folderCollapsed ? (
          <div className="flex flex-col gap-[3px] pl-4 pt-[3px]">
            {childFolders.map(renderFolder)}
            {renderedFolderThreads.map(({ item: thread, exiting }) =>
              renderThreadRow(thread, workspacePath, item.id, exiting)
            )}
            {renderedFolderThreads.length === 0 && childFolders.length === 0 ? (
              <div className="px-2.5 py-1.5 text-[12px] leading-5 text-ds-faint">
                {t('sidebarFolderEmpty')}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    )
  }

  return rootFolders.length ? <div className="pl-4">{rootFolders.map(renderFolder)}</div> : <></>
}
