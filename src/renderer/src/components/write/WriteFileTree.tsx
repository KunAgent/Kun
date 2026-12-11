import { copyTextWithFeedback } from '../../lib/copy-text-with-feedback'
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type DragEvent as ReactDragEvent, type MouseEvent as ReactMouseEvent, type ReactElement, type ReactNode } from 'react'
import { ChevronDown, ChevronRight, Columns2, Copy, FileText, FilePlus2, Folder, FolderOpen, FolderPlus, FolderSearch, GraduationCap, Pencil, RefreshCw, Trash2 } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { WorkspaceEntry } from '@shared/workspace-file'
import { ListExitRow } from '../sidebar/ListExitRow'
import { useListExitMotion } from '../sidebar/use-list-exit-motion'
import { SidebarActivityIndicator, type SidebarActivity } from '../sidebar/SidebarActivityIndicator'
import {
  isWriteCodeFileName,
  isWriteImageFileExtension,
  isWritePdfFileExtension,
  isWriteWorkspaceEntry
} from '@shared/write-text-file'
import {
  SidebarIconButton,
  SidebarSectionHeader,
  SidebarTreeRow
} from '../sidebar/SidebarPrimitives'
import { WorkFileTypeIcon, workFileKindForName } from './WorkFileTypeIcon'
import { chatFileTreeEntryReference } from '../chat/chat-file-tree-helpers'
import { COMPOSER_FILE_REFERENCE_DRAG_MIME, formatComposerFileMentionToken } from '../../lib/composer-file-references'
import { contextMenuPoint, KunContextMenu, type KunContextMenuEntry, type KunContextMenuPoint } from '../context-menu/KunContextMenu'

type Props = {
  rootDirectory: string
  entriesByDir: Record<string, WorkspaceEntry[]>
  expandedDirs: Set<string>
  loadingDirs: Record<string, boolean>
  selectedFilePath: string | null
  error: string | null
  rootLoading?: boolean
  onToggleDir: (path: string) => void
  onSelectFile: (path: string) => void
  /** Optional so read-only trees (paper library) can hide file mutations. */
  onCreateFile?: (directoryPath?: string) => void
  onCreateDirectory?: (directoryPath?: string) => void
  onRenameEntry?: (entry: WorkspaceEntry) => void
  onDeleteEntry?: (entry: WorkspaceEntry) => void
  onRevealEntry: (entry: WorkspaceEntry) => void
  /** Show the paper action on PDF rows (docs: 「加入论文库」, papers: 「作为论文打开」). */
  onOpenPdfAsPaper?: (entry: WorkspaceEntry) => void
  /** Open a file in the side slot, leaving the main slot alone. */
  onOpenBeside?: (path: string) => void
  /** Tooltip/title override for the PDF paper action (surface-aware label). */
  openPdfAsPaperTitle?: string
  onRefresh: () => void
  showHeader?: boolean
  showRootLabel?: boolean
  activityForPath?: (path: string, isDirectory: boolean) => SidebarActivity
  inlineCreate?: { parent: string; render: (depth: number) => ReactElement }
  selectedDirectory?: string
  onSelectDirectory?: (path: string) => void
  /** Inside a scrolling sidebar body: no own height or scroll container. */
  embedded?: boolean
  /** Rows drag into the assistant composer as references relative to this space root. */
  dragReferenceRoot?: string
}

function normalizePath(value: string): string {
  return value.replaceAll('\\', '/').replace(/\/+$/, '')
}

function basenameFromPath(value: string): string {
  const normalized = normalizePath(value)
  const segments = normalized.split('/').filter(Boolean)
  return segments[segments.length - 1] || normalized
}

function relativeDisplayPath(root: string, target: string): string {
  const normalizedRoot = normalizePath(root)
  const normalizedTarget = normalizePath(target)
  if (normalizedTarget === normalizedRoot) return basenameFromPath(normalizedTarget)
  const prefix = `${normalizedRoot}/`
  if (normalizedTarget.startsWith(prefix)) {
    return normalizedTarget.slice(prefix.length)
  }
  return basenameFromPath(normalizedTarget)
}

function isAssistantInternalDirectory(entry: WorkspaceEntry): boolean {
  return entry.type === 'directory' && entry.name === '.deepseek'
}

function isWriteDocument(entry: WorkspaceEntry): boolean {
  return !isAssistantInternalDirectory(entry) && isWriteWorkspaceEntry(entry)
}

function isImageEntry(entry: WorkspaceEntry): boolean {
  return entry.type === 'file' && isWriteImageFileExtension(entry.ext)
}

function isCodeEntry(entry: WorkspaceEntry): boolean {
  return entry.type === 'file' && isWriteCodeFileName(entry.name)
}

function isPdfEntry(entry: WorkspaceEntry): boolean {
  return entry.type === 'file' && isWritePdfFileExtension(entry.ext)
}

type TreeActionButtonProps = {
  title: string
  children: ReactNode
  onClick: () => void
  tone?: 'default' | 'accent' | 'danger'
}

function TreeActionButton({
  title,
  children,
  onClick,
  tone = 'default'
}: TreeActionButtonProps): ReactElement {
  return (
    <SidebarIconButton
      onClick={onClick}
      title={title}
      tone={tone}
      stopPropagation
    >
      {children}
    </SidebarIconButton>
  )
}

export function WriteFileTree({
  rootDirectory,
  entriesByDir,
  expandedDirs,
  loadingDirs,
  selectedFilePath,
  error,
  rootLoading = false,
  onToggleDir,
  onSelectFile,
  onCreateFile,
  onCreateDirectory,
  onRenameEntry,
  onDeleteEntry,
  onRevealEntry,
  onOpenPdfAsPaper,
  onOpenBeside,
  openPdfAsPaperTitle,
  onRefresh,
  showHeader = true,
  showRootLabel = true,
  activityForPath = () => 'idle',
  inlineCreate,
  selectedDirectory,
  onSelectDirectory,
  embedded = false,
  dragReferenceRoot
}: Props): ReactElement {
  const { t } = useTranslation('common')
  const startReferenceDrag = (event: ReactDragEvent<HTMLElement>, entry: WorkspaceEntry): void => {
    if (!dragReferenceRoot) return
    const reference = chatFileTreeEntryReference(entry, dragReferenceRoot)
    event.dataTransfer.effectAllowed = 'copy'
    event.dataTransfer.setData('text/plain', `${formatComposerFileMentionToken(reference.relativePath, reference.type === 'directory')} `)
    event.dataTransfer.setData(COMPOSER_FILE_REFERENCE_DRAG_MIME, JSON.stringify(reference))
  }
  const [rowMenu, setRowMenu] = useState<{ entry: WorkspaceEntry; point: KunContextMenuPoint } | null>(null)
  const dismissRowMenu = useCallback(() => setRowMenu(null), [])
  const entryExits = useListExitMotion<WorkspaceEntry>((entry) => entry.path)
  const clearEntryExits = entryExits.clear
  const pendingDeletePathRef = useRef<string | null>(null)
  useEffect(() => {
    pendingDeletePathRef.current = null
    clearEntryExits()
  }, [clearEntryExits, rootDirectory])
  useLayoutEffect(() => {
    const pendingPath = pendingDeletePathRef.current
    if (!pendingPath) return
    const stillPresent = Object.values(entriesByDir).some((list) =>
      list.some((item) => item.path === pendingPath)
    )
    if (!stillPresent) {
      pendingDeletePathRef.current = null
      entryExits.commit(pendingPath)
    }
  }, [entriesByDir, entryExits])
  const requestDeleteEntry = (entry: WorkspaceEntry): void => {
    if (!onDeleteEntry) return
    if (pendingDeletePathRef.current && pendingDeletePathRef.current !== entry.path) {
      entryExits.cancel(pendingDeletePathRef.current)
    }
    pendingDeletePathRef.current = entry.path
    entryExits.hold(entry.path)
    onDeleteEntry(entry)
  }
  const openRowMenu = (event: ReactMouseEvent<HTMLElement>, entry: WorkspaceEntry): void => {
    event.preventDefault()
    event.stopPropagation()
    if (inlineCreate) return
    setRowMenu({ entry, point: contextMenuPoint(event) })
  }
  const copyText = (value: string): void => {
    if (value) void copyTextWithFeedback(value, t)
  }
  const rowMenuEntries = (entry: WorkspaceEntry): KunContextMenuEntry[] => {
    const isDirectory = entry.type === 'directory'
    const entries: KunContextMenuEntry[] = isDirectory
      ? [
          ...(onCreateFile ? [{ id: 'newFile', label: t('fileTreeNewFile'), icon: <FilePlus2 aria-hidden />, onSelect: () => onCreateFile(entry.path) }] : []),
          ...(onCreateDirectory ? [{ id: 'newFolder', label: t('fileTreeNewDirectory'), icon: <FolderPlus aria-hidden />, onSelect: () => onCreateDirectory(entry.path) }] : [])
        ]
      : [
          { id: 'open', label: t('workMenuOpen'), icon: <FileText aria-hidden />, onSelect: () => onSelectFile(entry.path) },
          ...(onOpenBeside ? [{ id: 'openBeside', label: t('workTabMenuOpenBeside'), icon: <Columns2 aria-hidden />, onSelect: () => onOpenBeside(entry.path) }] : []),
          ...(onOpenPdfAsPaper && isPdfEntry(entry)
            ? [{ id: 'paper', label: openPdfAsPaperTitle ?? t('writePaperOpenAsPaper'), icon: <GraduationCap aria-hidden />, onSelect: () => onOpenPdfAsPaper(entry) }]
            : [])
        ]
    if (entry.path === rootDirectory) return entries
    return [
      ...entries,
      'separator',
      { id: 'copyPath', label: t('fileTreeCopyAbsolutePath'), icon: <Copy aria-hidden />, onSelect: () => copyText(entry.path) },
      { id: 'copyRelativePath', label: t('fileTreeCopyRelativePath'), onSelect: () => copyText(relativeDisplayPath(rootDirectory, entry.path)) },
      {
        id: 'reveal',
        label: window.kunGui?.platform === 'darwin' ? t('fileTreeRevealInFinder') : t('fileTreeRevealInFileManager'),
        icon: <FolderSearch aria-hidden />,
        onSelect: () => onRevealEntry(entry)
      },
      'separator',
      ...(onRenameEntry ? [{ id: 'rename', label: t('writeRenameEntry'), icon: <Pencil aria-hidden />, onSelect: () => onRenameEntry(entry) }] : []),
      ...(onDeleteEntry
        ? [{ id: 'delete', label: isDirectory ? t('writeDeleteFolder') : t('writeDeleteFile'), icon: <Trash2 aria-hidden />, danger: true, onSelect: () => requestDeleteEntry(entry) }]
        : [])
    ]
  }
  const hasRootSnapshot = Object.prototype.hasOwnProperty.call(entriesByDir, rootDirectory)
  const rootEntries = (entriesByDir[rootDirectory] ?? []).filter(isWriteDocument)
  const hasRootOrExiting = rootEntries.length > 0 || entryExits.hasScope(`dir:${rootDirectory}`)

  /**
   * A row here stands for a file or folder, never for a turn that is running, so a
   * spinning "running" glyph reads as "this file is loading". Keep only the passive
   * attention states (unread, failed, awaiting input) on rows.
   */
  const rowActivity = (activity: SidebarActivity): SidebarActivity =>
    activity === 'running' ? 'idle' : activity

  const renderEntries = (dirPath: string, depth: number): ReactElement[] => {
    const entries = (entriesByDir[dirPath] ?? []).filter(isWriteDocument)
    const rendered = entryExits.merge(`dir:${dirPath}`, entries)
    return rendered.flatMap(({ item: entry, exiting }) => {
      const isDirectory = entry.type === 'directory'
      const expanded = isDirectory && expandedDirs.has(entry.path)
      const loading = !exiting && isDirectory && loadingDirs[entry.path]
      const selected = !exiting && (isDirectory ? selectedDirectory === entry.path : !selectedDirectory && selectedFilePath === entry.path)
      const imageEntry = isImageEntry(entry)
      const codeEntry = isCodeEntry(entry)
      const activity = rowActivity(activityForPath(entry.path, isDirectory))
      const row = (
        <ListExitRow key={entry.path} exiting={exiting}>
          <div data-work-tree-path={entry.path}>
            <SidebarTreeRow
              active={selected}
              draggable={!exiting && Boolean(dragReferenceRoot)}
              onDragStart={(event) => startReferenceDrag(event, entry)}
              onClick={(event) => {
                if (inlineCreate) return
                if (isDirectory) {
                  onSelectDirectory?.(entry.path)
                  onToggleDir(entry.path)
                }
                // Alt-click opens the side slot without adding another row action.
                else if (event?.altKey && onOpenBeside) onOpenBeside(entry.path)
                else onSelectFile(entry.path)
              }}
              onContextMenu={(event) => openRowMenu(event, entry)}
              className={`min-h-[30px]${!exiting && rowMenu?.entry.path === entry.path ? ' kun-context-menu-target' : ''}`}
              buttonClassName="items-center gap-1.5 py-1.5 pr-2"
              buttonStyle={{ paddingLeft: 8 + depth * 14 }}
              actionsVisibility="hidden"
              actionsLayout="swap"
              title={isDirectory || !onOpenBeside
                ? relativeDisplayPath(rootDirectory, entry.path)
                : `${relativeDisplayPath(rootDirectory, entry.path)} · ${t('workOpenBeside')}: ⌥`}
              trailing={(
                <SidebarActivityIndicator
                  activity={activity}
                  runningLabel={t('sidebarThreadRunning')}
                  failedLabel={t('sidebarThreadFailed')}
                  unreadLabel={t('sidebarThreadUnread')}
                  awaitingInputLabel={t('sidebarThreadAwaitingInput')}
                />
              )}
              actions={
                <>
                  {isDirectory && (onCreateFile || onCreateDirectory) ? (
                    <>
                      {onCreateFile ? (
                        <TreeActionButton
                          title={t('writeCreateFileInFolder')}
                          onClick={() => onCreateFile(entry.path)}
                          tone="accent"
                        >
                          <FilePlus2 className="h-3.5 w-3.5" strokeWidth={1.8} />
                        </TreeActionButton>
                      ) : null}
                      {onCreateDirectory ? (
                        <TreeActionButton
                          title={t('writeCreateFolderInFolder')}
                          onClick={() => onCreateDirectory(entry.path)}
                        >
                          <FolderPlus className="h-3.5 w-3.5" strokeWidth={1.8} />
                        </TreeActionButton>
                      ) : null}
                    </>
                  ) : null}
                  {!isDirectory && onOpenPdfAsPaper && isPdfEntry(entry) ? (
                    <TreeActionButton
                      title={openPdfAsPaperTitle ?? t('writePaperOpenAsPaper')}
                      onClick={() => onOpenPdfAsPaper(entry)}
                      tone="accent"
                    >
                      <GraduationCap className="h-3.5 w-3.5" strokeWidth={1.85} />
                    </TreeActionButton>
                  ) : null}
                  <TreeActionButton
                    title={window.kunGui?.platform === 'darwin'
                      ? t('fileTreeRevealInFinder')
                      : t('fileTreeRevealInFileManager')}
                    onClick={() => onRevealEntry(entry)}
                  >
                    <FolderSearch className="h-3.5 w-3.5" strokeWidth={1.85} />
                  </TreeActionButton>
                  {onRenameEntry ? (
                    <TreeActionButton
                      title={t('writeRenameEntry')}
                      onClick={() => onRenameEntry(entry)}
                    >
                      <Pencil className="h-3.5 w-3.5" strokeWidth={1.85} />
                    </TreeActionButton>
                  ) : null}
                  {onDeleteEntry ? (
                    <TreeActionButton
                      title={isDirectory ? t('writeDeleteFolder') : t('writeDeleteFile')}
                      onClick={() => requestDeleteEntry(entry)}
                      tone="danger"
                    >
                      <Trash2 className="h-3.5 w-3.5" strokeWidth={1.85} />
                    </TreeActionButton>
                  ) : null}
                </>
              }
            >
              {isDirectory ? (
                expanded ? (
                  <ChevronDown className="h-3 w-3 shrink-0 text-ds-faint" strokeWidth={2} />
                ) : (
                  <ChevronRight className="h-3 w-3 shrink-0 text-ds-faint" strokeWidth={2} />
                )
              ) : (
                <span className="h-3 w-3 shrink-0" aria-hidden />
              )}
              {isDirectory ? (
                expanded
                  ? <FolderOpen className="h-3.5 w-3.5 shrink-0 text-ds-muted" strokeWidth={1.75} />
                  : <Folder className="h-3.5 w-3.5 shrink-0 text-ds-muted" strokeWidth={1.75} />
              ) : (
                <WorkFileTypeIcon
                  kind={imageEntry ? 'image' : codeEntry ? 'code' : workFileKindForName(entry.name)}
                  size={15}
                />
              )}
              <span className="min-w-0 flex-1 truncate">{entry.name}</span>
              {loading ? (
                <span className="shrink-0 text-[11px] text-ds-faint">{t('writeLoadingShort')}</span>
              ) : null}
            </SidebarTreeRow>
            {isDirectory && expanded ? <div>
              {inlineCreate?.parent === entry.path ? inlineCreate.render(depth + 1) : null}
              {renderEntries(entry.path, depth + 1)}
            </div> : null}
          </div>
        </ListExitRow>
      )
      return row
    })
  }

  return (
    <div className={embedded ? 'flex w-full flex-1 flex-col' : 'flex h-full min-h-0 w-full flex-col'}>
      {showHeader ? (
        <SidebarSectionHeader
          label={t('writeWorkspaceFiles')}
          actions={
            <>
              {onCreateFile ? (
                <TreeActionButton
                  title={t('writeCreateFile')}
                  onClick={() => onCreateFile()}
                  tone="accent"
                >
                  <FilePlus2 className="h-3.5 w-3.5" strokeWidth={1.75} />
                </TreeActionButton>
              ) : null}
              {onCreateDirectory ? (
                <TreeActionButton
                  title={t('writeCreateFolder')}
                  onClick={() => onCreateDirectory()}
                >
                  <FolderPlus className="h-3.5 w-3.5" strokeWidth={1.75} />
                </TreeActionButton>
              ) : null}
              <TreeActionButton
                title={t('writeRefreshWorkspace')}
                onClick={onRefresh}
              >
                <RefreshCw className="h-3.5 w-3.5" strokeWidth={1.75} />
              </TreeActionButton>
            </>
          }
        />
      ) : null}

      {showRootLabel ? (
        <div className="px-2 pb-1 text-[11.5px] text-ds-faint">
          <span className="block truncate" title={rootDirectory}>
            {basenameFromPath(rootDirectory)}
          </span>
        </div>
      ) : null}

      <div className={embedded ? 'min-h-12 flex-1 pb-1' : 'min-h-0 flex-1 overflow-y-auto px-1 pb-2'}
        onContextMenu={(event) => {
          if (inlineCreate || (!onCreateFile && !onCreateDirectory) || (event.target as HTMLElement).closest('button, input, form')) return
          openRowMenu(event, { path: rootDirectory, name: t('fileTreeWorkspaceRoot'), type: 'directory', ext: '' })
        }}>
        {inlineCreate?.parent === rootDirectory ? inlineCreate.render(0) : null}
        {error ? (
          <div className="mx-2 mt-2 rounded-lg border border-red-200/70 bg-red-50/80 px-2.5 py-2 text-[12px] leading-5 text-red-700 dark:border-red-900/50 dark:bg-red-950/30 dark:text-red-200">
            {error}
          </div>
        ) : rootLoading || !hasRootSnapshot ? (
          <div className="space-y-1.5 px-2 py-2" aria-label={t('writeLoadingWorkspace')}>
            {[0, 1, 2, 3, 4].map((item) => (
              <div
                key={item}
                className="h-8 animate-pulse rounded-lg bg-ds-hover/70"
                style={{ width: `${92 - item * 8}%` }}
              />
            ))}
          </div>
        ) : !hasRootOrExiting && !inlineCreate ? (
          <div className="mx-2 mt-2 rounded-2xl border border-dashed border-ds-border-muted bg-ds-main/35 px-3 py-4">
            <p className="text-[14px] font-medium text-ds-muted">
              {t('writeWorkspaceEmpty')}
            </p>
            <p className="mt-1 text-[13px] leading-5 text-ds-faint">
              {t('writeWorkspaceEmptySub')}
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              {onCreateFile ? (
                <button
                  type="button"
                  onClick={() => onCreateFile()}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-ds-border bg-ds-card px-2.5 py-1.5 text-[12.5px] font-medium text-ds-ink transition hover:bg-ds-hover"
                >
                  <FilePlus2 className="h-3.5 w-3.5 text-accent" strokeWidth={1.9} />
                  {t('writeCreateFirstFile')}
                </button>
              ) : null}
              {onCreateDirectory ? (
                <button
                  type="button"
                  onClick={() => onCreateDirectory()}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-ds-border bg-ds-card px-2.5 py-1.5 text-[12.5px] font-medium text-ds-ink transition hover:bg-ds-hover"
                >
                  <FolderPlus className="h-3.5 w-3.5 text-ds-faint" strokeWidth={1.9} />
                  {t('writeCreateFirstFolder')}
                </button>
              ) : null}
            </div>
          </div>
        ) : (
          <div>{renderEntries(rootDirectory, 0)}</div>
        )}
      </div>
      {rowMenu ? (
        <KunContextMenu point={rowMenu.point} label={rowMenu.entry.name} entries={rowMenuEntries(rowMenu.entry)} onDismiss={dismissRowMenu} />
      ) : null}
    </div>
  )
}
