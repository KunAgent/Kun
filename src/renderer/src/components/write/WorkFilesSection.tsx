import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactElement } from 'react'
import type { WorkspaceFileCreateResult } from '@shared/workspace-file'
import { useShallow } from 'zustand/react/shallow'
import { useWorkspaceGitStatus } from '../chat/use-workspace-git-status'
import { openProject, useProjectRequest } from './project/project-request'
import { FilePlus2, FolderPlus, RefreshCw, Search, GitBranch } from 'lucide-react'
import { isWriteCodeFilePath, isWriteTextFilePath } from '@shared/write-text-file'
import { ChatFileTreeCreateRow, fileTreeCreateNameError, type FileTreeCreateKind } from '../chat/ChatFileTreeCreateRow'
import { useTranslation } from 'react-i18next'
import { useChatStore } from '../../store/chat-store'
import { useWriteWorkspaceStore } from '../../write/write-workspace-store'
import { readWriteThreadRegistry, writeWorkspaceKey } from '../../write/write-thread-registry'
import {
  writeDirectoryActivity,
  writeFileActivity,
  type WriteResourceActivityContext
} from '../../write/write-resource-activity'
import { addPdfToPaperLibrary } from '../../paper/paper-library-actions'
import { SidebarIconButton } from '../sidebar/SidebarPrimitives'
import { WriteFileTree } from './WriteFileTree'
import { WorkSidebarSection } from './WorkSidebarSection'
import type { WorkDirectoryActions } from './use-work-directory-actions'
import { useWorkViewStore } from '../../write/work-view-store'
import { useFilesPaneResize } from './work-sidebar-layout'
import { latexSessionKey, useLatexProjectStore } from '../../write/latex/latex-project-store'

/**
 * 文件: the current space's file tree, last in the sidebar so it can take the rest of
 * the sidebar's height and scroll on its own; its top edge resizes it. Opening anything here adds it as context
 * to the current session; it never switches the session. Whiteboards moved to
 * the 产物 row so a long board list no longer pushes the tree down.
 */
export function WorkFilesSection({ actions }: { actions: WorkDirectoryActions }): ReactElement {
  const { t, i18n } = useTranslation('common')
  const activityContext = useChatStore(useShallow((s): WriteResourceActivityContext => ({
    threads: s.threads,
    activeThreadId: s.activeThreadId,
    busy: s.busy,
    watchTurnCompletion: s.watchTurnCompletion,
    awaitingUserInputThreadIds: s.awaitingUserInputThreadIds,
    unreadThreadIds: s.unreadThreadIds
  })))
  const {
    workspaceRoot, entriesByDir, expandedDirs, loadingDirs, treeError, activeFilePath,
    papersDir, toggleDirectory, openFile, refreshWorkspace
  } = useWriteWorkspaceStore(useShallow((s) => ({
    workspaceRoot: s.workspaceRoot,
    entriesByDir: s.entriesByDir,
    expandedDirs: s.expandedDirs,
    loadingDirs: s.loadingDirs,
    treeError: s.treeError,
    activeFilePath: s.activeFilePath,
    papersDir: s.paperReading.papersDir,
    toggleDirectory: s.toggleDirectory,
    openFile: s.openFile,
    refreshWorkspace: s.refreshWorkspace
  })))
  const latexSourcePath = useLatexProjectStore((state) => {
    const session = activeFilePath ? state.sessions[latexSessionKey(workspaceRoot, activeFilePath)] : undefined
    return session ? `${session.project.rootPath}/${session.activeFile}` : null
  })
  const { root } = actions
  const [draft, setDraft] = useState<{ root: string; parent: string; kind: FileTreeCreateKind; name: string; busy: boolean; error?: string } | null>(null)
  const [selection, setSelection] = useState<{ root: string; path: string } | null>(null)
  const request = useRef<object | null>(null)
  useLayoutEffect(() => () => { request.current = null }, [root, workspaceRoot])
  const pane = useRef<HTMLDivElement>(null)
  const origin = useRef<HTMLElement | null>(null)
  const activeDraft = draft?.root === root ? draft : null
  useLayoutEffect(() => { setDraft(null); setSelection(null) }, [root, workspaceRoot])
  const selectedDirectory = selection?.root === root ? selection.path : undefined
  const canCreate = Boolean(root && workspaceRoot) &&
    typeof window.kunGui?.createWorkspaceFile === 'function' && typeof window.kunGui?.createWorkspaceDirectory === 'function'
  const toolbarParent = selectedDirectory ?? (activeFilePath
    ? Object.entries(entriesByDir).find(([, entries]) => entries.some(({ path }) => path === activeFilePath))?.[0]
    : undefined) ?? root
  const selectFile = (path: string): void => {
    setSelection(null)
    useChatStore.getState().setRoute('write')
    useWorkViewStore.getState().showDocument()
    void openFile(workspaceRoot, path)
  }
  const startCreate = (kind: FileTreeCreateKind, parent: string): void => {
    if (!canCreate || activeDraft) return
    const store = useWriteWorkspaceStore.getState()
    origin.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    if (parent !== root) {
      const expanded = new Set(store.expandedDirs)
      const normalizedParent = parent.replaceAll('\\', '/')
      for (const path of Object.keys(entriesByDir)) {
        if (normalizedParent.startsWith(`${path.replaceAll('\\', '/').replace(/\/$/, '')}/`)) expanded.add(path)
      }
      expanded.add(parent)
      useWriteWorkspaceStore.setState({ expandedDirs: expanded })
      if (!store.entriesByDir[parent]) void store.loadDirectory(workspaceRoot, parent)
    }
    setDraft({ root, parent, kind, name: '', busy: false })
  }
  const submitCreate = async (): Promise<void> => {
    if (!activeDraft || request.current) return
    const { parent, name, kind } = activeDraft
    const validation = fileTreeCreateNameError(name)
    if (validation || (kind === 'file' && !isWriteTextFilePath(name) && !isWriteCodeFilePath(name))) {
      setDraft({ ...activeDraft, error: t(validation ?? 'fileTreeCreateWorkTextOnly') })
      return
    }
    const path = `${parent.replace(/[\\/]+$/, '')}/${name}`
    const operation = {}
    request.current = operation
    setDraft({ ...activeDraft, busy: true, error: undefined })
    let result: WorkspaceFileCreateResult
    try {
      result = kind === 'file'
        ? await window.kunGui.createWorkspaceFile({ workspaceRoot, path, requireExistingParent: true })
        : await window.kunGui.createWorkspaceDirectory({ workspaceRoot, path })
    } catch {
      result = { ok: false, message: '' }
    }
    if (request.current !== operation) return
    request.current = null
    const store = useWriteWorkspaceStore.getState()
    if (store.workspaceRoot !== workspaceRoot || (store.rootDirectory || store.workspaceRoot) !== root || !pane.current) return
    if (!result.ok) {
      setDraft({ ...activeDraft, error: t(result.code === 'already_exists' ? 'fileTreeCreateExists' : 'fileTreeCreateFailed') })
      return
    }
    setDraft(null)
    if (kind === 'directory') {
      useWriteWorkspaceStore.setState({ expandedDirs: new Set([...store.expandedDirs, result.path]) })
      setSelection({ root, path: result.path })
    }
    await store.refreshWorkspace(workspaceRoot)
    if (useWriteWorkspaceStore.getState().workspaceRoot !== workspaceRoot || !pane.current) return
    if (kind === 'file') selectFile(result.path)
    else window.requestAnimationFrame(() => {
      const row = Array.from(pane.current?.querySelectorAll<HTMLElement>('[data-work-tree-path]') ?? [])
        .find((node) => node.dataset.workTreePath === result.path)
      const button = row?.querySelector('button')
      button?.focus()
      button?.scrollIntoView?.({ block: 'nearest' })
    })
  }
  const { height, handleProps } = useFilesPaneResize(writeWorkspaceKey(workspaceRoot))
  const writeRegistry = readWriteThreadRegistry()
  const rootLoading = Boolean(loadingDirs.__root__ || loadingDirs[root] || (workspaceRoot.trim() && !entriesByDir[root]))
  const papersFolder = (papersDir || 'papers').replace(/^\/+|\/+$/g, '')
  const [treeFilter, setTreeFilter] = useState<'writing' | 'markdown' | 'all'>('writing')

  const zh = i18n.language?.startsWith('zh')
  const projectOpen = useProjectRequest((s) => !!s)
  const saved = useWriteWorkspaceStore((s) => s.saveStatus === 'saved')
  const git = useWorkspaceGitStatus([workspaceRoot], Number(saved) + 2 * Number(projectOpen) + 4 * Number(rootLoading))
  const visibleEntries = useMemo(() => Object.fromEntries(Object.entries(entriesByDir).map(([dir, items]) => {
    const visible = items.filter((entry) => {
      if (entry.type === 'directory' && dir === root && entry.name === papersFolder) return false
      if (treeFilter === 'all') return true
      if (entry.name === '.git' || entry.name === 'node_modules' || git.statusFor(entry.path) === 'ignored') return false
      return treeFilter !== 'markdown' || entry.type === 'directory' || /\.(md|markdown|mdx)$/i.test(entry.name)
    })
    const rank = (name: string): number => /^readme\.md$/i.test(name) ? 0 : /^summary\.md$/i.test(name) ? 1 : 2
    if (dir === root && treeFilter !== 'all') visible.sort((a, b) => rank(a.name) - rank(b.name))
    return [dir, visible]
  })), [entriesByDir, git, papersFolder, root, treeFilter])
  const sectionActions = (
    <>
      <SidebarIconButton disabled={Boolean(activeDraft)} onClick={() => void refreshWorkspace(workspaceRoot)} title={t('writeRefreshWorkspace')}
        ariaLabel={t('writeRefreshWorkspace')} className="h-6 w-6">
        <RefreshCw className="h-3.5 w-3.5" strokeWidth={1.75} />
      </SidebarIconButton>
      {/* The last action rests visible, so creating a file comes last. */}
      {(['directory', 'file'] as const).map((kind) => {
        const Icon = kind === 'file' ? FilePlus2 : FolderPlus
        const label = t(kind === 'file' ? 'fileTreeNewFile' : 'fileTreeNewDirectory')
        return <button key={kind} type="button" className="ds-file-tree-create-tool" title={label} aria-label={label}
          aria-disabled={!canCreate || Boolean(activeDraft)} onClick={(event) => {
            if (!canCreate || activeDraft) return
            event.currentTarget.focus()
            startCreate(kind, toolbarParent)
          }}><Icon size={14} strokeWidth={1.8} aria-hidden="true" /></button>
      })}
    </>
  )

  return (
    <div ref={pane} className="work-files-pane" data-work-files-pane style={{ '--work-files-basis': `${height}px` } as CSSProperties}>
    <div className="work-files-grip" role="separator" aria-orientation="horizontal" tabIndex={0}
      aria-label={t('workFilesResize')} title={t('workFilesResize')} aria-valuenow={height} {...handleProps}>
      <span aria-hidden />
    </div>
    <WorkSidebarSection id="files" label={t('workSidebarViewFiles')} actions={sectionActions}>
      <div className="work-directory flex flex-col" data-work-directory>
        {workspaceRoot && <div className="mx-2 mb-1 flex min-w-0 items-center gap-1 text-[12px] text-ds-muted">
          <button type="button" className="flex min-w-0 flex-1 items-center gap-1.5 rounded px-1.5 py-1 hover:bg-ds-hover" title="Ctrl/⌘ + Shift + F"
            onClick={() => openProject(workspaceRoot)}><Search size={13} /><span className="truncate">{zh ? '写作项目' : 'Writing project'}</span></button>
          <select className="min-w-0 max-w-[32%] truncate bg-transparent" disabled={!!activeDraft}
            aria-label={zh ? '筛选文件树' : 'Filter files'} value={treeFilter}
            onChange={(e) => { setTreeFilter(e.target.value as typeof treeFilter); setSelection(null) }}>
            <option value="writing">{zh ? '常用' : 'Default'}</option>
            <option value="markdown">Markdown</option>
            <option value="all">{zh ? '含忽略项' : 'Include ignored'}</option>
          </select>
          {git.available && <button type="button" className="flex min-w-0 max-w-[48%] items-center gap-1 rounded px-1.5 py-1 hover:bg-ds-hover"
            title={zh ? '查看 Git 版本' : 'View Git versions'} onClick={() => openProject(workspaceRoot, 'versions')}>
            <GitBranch size={12} className="shrink-0" /><span className="truncate">{git.branch || 'HEAD'}</span>{git.changed.length > 0 && <span>{git.changed.length}</span>}
          </button>}
        </div>}
        {actions.revealError ? (
          <div className="mx-1 mb-1 rounded-lg border border-red-200/70 bg-red-50/80 px-2.5 py-2 text-[12px] leading-5 text-red-700 dark:border-red-900/50 dark:bg-red-950/30 dark:text-red-200">
            {actions.revealError}
          </div>
        ) : null}
        <WriteFileTree
          git={git}
          rootDirectory={root}
          dragReferenceRoot={workspaceRoot}
          readingRoot={workspaceRoot}
          entriesByDir={visibleEntries}
          expandedDirs={expandedDirs}
          loadingDirs={loadingDirs}
          selectedFilePath={latexSourcePath ?? activeFilePath}
          error={treeError}
          rootLoading={rootLoading}
          onToggleDir={(path) => void toggleDirectory(workspaceRoot, path)}
          onSelectFile={selectFile}
          selectedDirectory={selectedDirectory}
          onSelectDirectory={(path) => setSelection({ root, path })}
          inlineCreate={activeDraft ? { parent: activeDraft.parent, render: (depth) => (
            <ChatFileTreeCreateRow {...activeDraft} depth={depth} destination={`${activeDraft.parent.replace(/[\\/]+$/, '')}/`} t={t}
              onChange={(name) => setDraft({ ...activeDraft, name, error: undefined })}
              onSubmit={() => { void submitCreate() }} onCancel={() => {
                setDraft(null)
                if (origin.current?.isConnected) origin.current.focus()
                else pane.current?.querySelector<HTMLButtonElement>('.ds-file-tree-create-tool')?.focus()
              }} />
          ) } : undefined}
          onOpenBeside={(path) => {
            setSelection(null)
            // Beside: the session keeps the stage and the file joins it in the split.
            useChatStore.getState().setRoute('write')
            const view = useWorkViewStore.getState()
            view.showSession()
            if (!view.split) view.toggleSplit()
            void openFile(workspaceRoot, path)
          }}
          onCreateFile={canCreate ? (directoryPath) => startCreate('file', directoryPath ?? root) : undefined}
          onCreateDirectory={canCreate ? (directoryPath) => startCreate('directory', directoryPath ?? root) : undefined}
          onRenameEntry={activeDraft ? undefined : actions.openRenameEntryDialog}
          onDeleteEntry={activeDraft ? undefined : actions.openDeleteEntryDialog}
          onRevealEntry={(entry) => void actions.revealWritePath(entry.path, workspaceRoot)}
          onOpenPdfAsPaper={(entry) => void addPdfToPaperLibrary({ pdfPath: entry.path, t })}
          openPdfAsPaperTitle={t('writePaperAddToLibrary')}
          onRefresh={() => void refreshWorkspace(workspaceRoot)}
          showHeader={false}
          showRootLabel={false}
          embedded
          activityForPath={(path, isDirectory) => (
            isDirectory
              ? writeDirectoryActivity(workspaceRoot, path, activityContext, writeRegistry).activity
              : writeFileActivity(workspaceRoot, path, activityContext, writeRegistry).activity
          )}
        />
      </div>
    </WorkSidebarSection>
    </div>
  )
}
