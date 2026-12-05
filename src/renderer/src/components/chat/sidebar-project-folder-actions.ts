import type { Dispatch, FormEvent, SetStateAction } from 'react'
import {
  removeSidebarFolderCollapse,
  setSidebarFolderCollapsed,
  type SidebarCollapseRegistry
} from './sidebar-collapse'
import {
  createSidebarFolder,
  deleteSidebarFolder,
  moveThreadToSidebarFolder,
  renameSidebarFolder,
  sidebarFolderNameExists,
  sidebarFoldersForWorkspace,
  type SidebarFolderRegistry,
  type SidebarVirtualFolder
} from './sidebar-folders'
import type {
  FolderContextMenuState,
  SidebarActionDialogState,
  SidebarFolderDialogState,
  WorkspaceContextMenuState
} from './SidebarProjectOverlays'

type Params = {
  t: (key: string, options?: Record<string, unknown>) => string
  sidebarFolders: SidebarFolderRegistry
  folderDialog: SidebarFolderDialogState | null
  setFolderDialog: Dispatch<SetStateAction<SidebarFolderDialogState | null>>
  setWorkspaceContextMenu: Dispatch<SetStateAction<WorkspaceContextMenuState | null>>
  setFolderContextMenu: Dispatch<SetStateAction<FolderContextMenuState | null>>
  persistSidebarFolders: (update: (current: SidebarFolderRegistry) => SidebarFolderRegistry) => void
  persistSidebarCollapse: (update: (current: SidebarCollapseRegistry) => SidebarCollapseRegistry) => void
  openActionDialog: (dialog: Omit<SidebarActionDialogState, 'submitting'>) => void
  onCreateThreadInWorkspace: (
    workspacePath: string,
    options?: { forceNew?: boolean }
  ) => Promise<string | null>
}

export function createSidebarProjectFolderActions({
  t,
  sidebarFolders,
  folderDialog,
  setFolderDialog,
  setWorkspaceContextMenu,
  setFolderContextMenu,
  persistSidebarFolders,
  persistSidebarCollapse,
  openActionDialog,
  onCreateThreadInWorkspace
}: Params) {
  const openCreateFolderDialog = (
    workspacePath: string,
    parentId: string | null = null
  ): void => {
    setFolderDialog({
      mode: 'create',
      workspacePath,
      parentId,
      value: ''
    })
    setWorkspaceContextMenu(null)
    setFolderContextMenu(null)
  }

  const openRenameFolderDialog = (
    workspacePath: string,
    folder: SidebarVirtualFolder
  ): void => {
    setFolderDialog({
      mode: 'rename',
      workspacePath,
      folder,
      value: folder.name
    })
    setFolderContextMenu(null)
  }

  const submitFolderDialog = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault()
    const dialog = folderDialog
    const name = dialog?.value.trim() ?? ''
    if (!dialog || !name) return
    const folders = sidebarFoldersForWorkspace(sidebarFolders, dialog.workspacePath)
    const parentId = dialog.mode === 'create'
      ? dialog.parentId ?? null
      : dialog.folder?.parentId ?? null
    if (sidebarFolderNameExists(folders, name, dialog.folder?.id, parentId)) {
      setFolderDialog((current) => current ? {
        ...current,
        value: name,
        error: t('sidebarFolderNameExists')
      } : current)
      return
    }
    if (dialog.mode === 'create') {
      const folderId = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `folder-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
      persistSidebarFolders((current) =>
        createSidebarFolder(current, dialog.workspacePath, {
          id: folderId,
          name,
          parentId
        })
      )
    } else if (dialog.folder) {
      persistSidebarFolders((current) =>
        renameSidebarFolder(current, dialog.workspacePath, dialog.folder?.id ?? '', name)
      )
    }
    setFolderDialog(null)
  }

  const handleCreateThreadInFolder = async (
    workspacePath: string,
    folderId: string
  ): Promise<void> => {
    persistSidebarCollapse((current) =>
      setSidebarFolderCollapsed(current, workspacePath, folderId, false)
    )
    const threadId = await onCreateThreadInWorkspace(workspacePath, { forceNew: true })
    if (!threadId) return
    persistSidebarFolders((current) =>
      moveThreadToSidebarFolder(current, workspacePath, threadId, folderId)
    )
  }

  const handleDeleteFolder = (
    workspacePath: string,
    folder: SidebarVirtualFolder
  ): void => {
    openActionDialog({
      title: t('sidebarFolderDeleteDialogTitle', { name: folder.name }),
      description: t('sidebarFolderDeleteDialogDescription'),
      detail: t('sidebarFolderDeleteDialogDetail', { count: folder.threadIds.length }),
      confirmLabel: t('sidebarFolderDeleteConfirmButton'),
      danger: true,
      onConfirm: async () => {
        persistSidebarFolders((current) =>
          deleteSidebarFolder(current, workspacePath, folder.id)
        )
        persistSidebarCollapse((current) =>
          removeSidebarFolderCollapse(current, workspacePath, folder.id)
        )
      }
    })
    setFolderContextMenu(null)
  }

  return {
    openCreateFolderDialog,
    openRenameFolderDialog,
    submitFolderDialog,
    handleCreateThreadInFolder,
    handleDeleteFolder
  }
}
