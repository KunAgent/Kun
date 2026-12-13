import type { WorkspaceEntry } from '@shared/workspace-file'
import { ArrowDownUp, ChevronRight, ChevronsDownUp, X } from 'lucide-react'
import {
  KubaiFilePlus as FilePlus,
  KubaiFolderPlus as FolderPlus,
  KubaiGitBranch as GitBranch,
  KubaiRefresh as RefreshCw,
  KubaiSearch as Search
} from '../icons/kubai-main-icons'
import { ChatFileTreeCreateRow, fileTreeCreateNameError, type FileTreeCreateKind, type FileTreeCreateTarget } from './ChatFileTreeCreateRow'
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent as ReactDragEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactElement
} from 'react'
import type { TFunction } from 'i18next'
import {
  COMPOSER_FILE_REFERENCE_DRAG_MIME,
  formatComposerFileMentionToken,
  owningComposerWorkspaceRoot,
  relativeWorkspacePath
} from '../../lib/composer-file-references'
import { readBrowserStorageItem, writeBrowserStorageItem } from '../../lib/browser-storage'
import { openWorkspacePathInEditor } from '../../lib/open-workspace-path'
import { SidebarIconButton } from '../sidebar/SidebarPrimitives'
import {
  chatFileTreeDisplayName,
  chatFileTreeEntryReference,
  chatFileTreePathKey,
  chatFileTreeUniqueRoots,
  isChatFileTreeDimmedDirectory,
  normalizeChatFileTreePath,
  owningChatFileTreeRoot,
  scanChatFileTreeRecentFilesInRoots,
  type ChatFileTreeReference,
  type FileTreeSortMode
} from './chat-file-tree-helpers'
import {
  buildChangedFileTreeRows,
  buildChatFileTreeRows,
  type ChatFileTreeDirectoryState,
  type ChatFileTreeRow
} from './chat-file-tree-rows'
import {
  ChatFileTreeContextMenu,
  ChatFileTreeEntryRow,
  ChatFileTreeSearchRow,
  ChatFileTreeStateRow,
  type ChatFileTreeMenuItem
} from './ChatFileTreeRowViews'
import { useWorkspaceFileSearch } from './use-workspace-file-search'
import { useWorkspaceGitStatus } from './use-workspace-git-status'

export type { ChatFileTreeReference } from './chat-file-tree-helpers'
export {
  chatFileTreeEntryMatchesQuery,
  compareChatFileTreeEntriesByModified,
  compareChatFileTreeEntriesByName,
  isChatFileTreeIgnoredDirectory,
  isChatFileTreePreviewableEntry,
  scanChatFileTreeRecentFiles,
  sortChatFileTreeEntries
} from './chat-file-tree-helpers'

type Props = {
  workspaceRoot: string
  extraRoots?: readonly string[]
  selectedPath?: string | null
  onPreviewFile: (path: string, workspaceRoot?: string, edit?: boolean) => void
  onAddReference: (reference: ChatFileTreeReference) => void
  t: TFunction
  fill?: boolean
}

type MenuTarget = { x: number; y: number; entry?: WorkspaceEntry; root?: string; path?: string; createKind?: FileTreeCreateKind; trigger: HTMLElement }
type CreateDraft = { target: FileTreeCreateTarget; kind: FileTreeCreateKind; name: string; error?: string; busy: boolean }
type RecentScanState = { entries: WorkspaceEntry[]; loading: boolean; error: string | null }

const RECENT_OPEN_KEY = 'kun.fileTree.recentOpen'
/** Expanded folders per set of roots, kept across remounts (the explorer overlay remounts the tree). */
const expansionMemory = new Map<string, string[]>()

function rememberedExpansion(rootsKey: string, multiRoot: boolean): Set<string> {
  return new Set(expansionMemory.get(rootsKey) ?? (multiRoot ? rootsKey.split('\n') : []))
}
const FOCUS_REFRESH_INTERVAL_MS = 5_000

export function formatChatFileTreeAge(mtimeMs: number | undefined, now: number, t: TFunction): string {
  if (!mtimeMs) return ''
  const minutes = Math.floor(Math.max(0, now - mtimeMs) / 60_000)
  if (minutes < 1) return t('fileTreeJustNow')
  if (minutes < 60) return t('fileTreeMinutesAgo', { count: minutes })
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return t('fileTreeHoursAgo', { count: hours })
  return t('fileTreeDaysAgo', { count: Math.floor(hours / 24) })
}

export function ChatFileTreePanel({
  workspaceRoot,
  extraRoots = [],
  selectedPath,
  onPreviewFile,
  onAddReference,
  t,
  fill = false
}: Props): ReactElement | null {
  const roots = useMemo(() => chatFileTreeUniqueRoots(workspaceRoot, extraRoots), [workspaceRoot, extraRoots])
  const root = roots[0] ?? ''
  const multiRoot = roots.length > 1
  const rootsKey = roots.join('\n')
  const [expanded, setExpandedState] = useState<Set<string>>(() => rememberedExpansion(rootsKey, multiRoot))
  const [directories, setDirectories] = useState<Record<string, ChatFileTreeDirectoryState>>({})
  const [menu, setMenu] = useState<MenuTarget | null>(null)
  const [sortMode, setSortMode] = useState<FileTreeSortMode>('name')
  const [query, setQuery] = useState('')
  const [changedOnly, setChangedOnly] = useState(false)
  const [refreshNonce, setRefreshNonce] = useState(0)
  const [recentOpen, setRecentOpen] = useState(() => readBrowserStorageItem(RECENT_OPEN_KEY) !== 'false')
  const [recentScan, setRecentScan] = useState<RecentScanState>({ entries: [], loading: false, error: null })
  const [focusKey, setFocusKey] = useState<string | null>(null)
  const [directorySelection, setDirectorySelection] = useState<FileTreeCreateTarget | null>(null)
  const [createdFolder, setCreatedFolder] = useState<FileTreeCreateTarget | null>(null)
  const [draft, setDraft] = useState<CreateDraft | null>(null)
  const createTrigger = useRef<HTMLElement | null>(null)
  const createRequest = useRef<object | null>(null)
  const focusCreated = useRef<string | null>(null)
  const treeRef = useRef<HTMLDivElement>(null)
  const directoryRequests = useRef(new Map<string, object>())
  const canCreate = typeof window.kunGui?.createWorkspaceFile === 'function' &&
    typeof window.kunGui?.createWorkspaceDirectory === 'function'

  useLayoutEffect(() => () => {
    createRequest.current = null
    directoryRequests.current.clear()
    focusCreated.current = null
  }, [rootsKey])
  const menuRef = useRef<HTMLDivElement | null>(null)
  const directoriesRef = useRef(directories)
  directoriesRef.current = directories
  const lastFocusRefreshRef = useRef(0)
  const git = useWorkspaceGitStatus(roots, refreshNonce)
  const search = useWorkspaceFileSearch(roots, query, refreshNonce)
  const owningRoot = useCallback((path: string): string => owningChatFileTreeRoot(path, roots), [roots])

  useEffect(() => {
    setExpandedState(rememberedExpansion(rootsKey, multiRoot))
    setDirectories({})
    setMenu(null)
    setDraft(null)
    setDirectorySelection(null)
    setCreatedFolder(null)
    setFocusKey(null)
    setQuery('')
    setChangedOnly(false)
    setRecentScan({ entries: [], loading: false, error: null })
  }, [rootsKey, multiRoot])

  const loadDirectory = useCallback((directoryPath: string, keepEntries = false): void => {
    if (typeof window.kunGui?.listWorkspaceDirectory !== 'function') return
    const request = {}
    directoryRequests.current.set(directoryPath, request)
    const isLatest = (): boolean => {
      if (directoryRequests.current.get(directoryPath) !== request) return false
      directoryRequests.current.delete(directoryPath)
      return true
    }
    setDirectories((current) => ({
      ...current,
      [directoryPath]: {
        entries: keepEntries ? current[directoryPath]?.entries ?? [] : [],
        loading: true,
        error: null
      }
    }))
    void window.kunGui
      .listWorkspaceDirectory({ workspaceRoot: owningChatFileTreeRoot(directoryPath, roots) || root, path: directoryPath })
      .then((result) => {
        if (!isLatest()) return
        setDirectories((current) => ({
          ...current,
          [directoryPath]: result.ok
            ? { entries: result.entries, loading: false, error: null }
            : { entries: [], loading: false, error: result.message }
        }))
      })
      .catch((error) => {
        if (!isLatest()) return
        setDirectories((current) => ({
          ...current,
          [directoryPath]: { entries: [], loading: false, error: error instanceof Error ? error.message : String(error) }
        }))
      })
  }, [root, roots])

  const { rows, missing } = useMemo(
    () => buildChatFileTreeRows({ roots, directories, expanded, sortMode, createParent: draft?.target.path, revealPath: createdFolder?.path }),
    [directories, expanded, roots, sortMode, draft?.target.path, createdFolder?.path]
  )

  useLayoutEffect(() => {
    if (!focusCreated.current) return
    const path = focusCreated.current
    const item = Array.from(treeRef.current?.querySelectorAll<HTMLButtonElement>('[data-tree-dir]') ?? [])
      .find((node) => chatFileTreePathKey(node.dataset.treeRow ?? '') === path)
    if (!item) return
    focusCreated.current = null
    item.focus()
    item.scrollIntoView?.({ block: 'nearest' })
  }, [rows, createdFolder])

  useEffect(() => {
    for (const path of missing) {
      if (!directoriesRef.current[path]) loadDirectory(path)
    }
  }, [loadDirectory, missing])

  useEffect(() => {
    if (typeof window.addEventListener !== 'function') return
    const onFocus = (): void => {
      const now = Date.now()
      if (now - lastFocusRefreshRef.current < FOCUS_REFRESH_INTERVAL_MS) return
      lastFocusRefreshRef.current = now
      for (const path of Object.keys(directoriesRef.current)) loadDirectory(path, true)
    }
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [loadDirectory])

  useEffect(() => {
    const list = window.kunGui?.listWorkspaceDirectory?.bind(window.kunGui)
    if (!rootsKey || !recentOpen || typeof list !== 'function') return
    let cancelled = false
    setRecentScan((current) => ({ ...current, loading: true, error: null }))
    void scanChatFileTreeRecentFilesInRoots(rootsKey.split('\n'), list, { isCancelled: () => cancelled })
      .then((entries) => {
        if (!cancelled) setRecentScan({ entries, loading: false, error: null })
      })
      .catch((error) => {
        if (!cancelled) setRecentScan({ entries: [], loading: false, error: error instanceof Error ? error.message : String(error) })
      })
    return () => {
      cancelled = true
    }
  }, [recentOpen, refreshNonce, rootsKey])

  useEffect(() => {
    if (!menu) return
    menuRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus()
    const onPointerDown = (event: PointerEvent): void => {
      if (event.target instanceof Node && menuRef.current?.contains(event.target)) return
      setMenu(null)
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' || event.key === 'Tab') {
        setMenu(null)
        if (event.key === 'Escape') menu.trigger.focus?.()
      }
    }
    window.addEventListener('pointerdown', onPointerDown)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [menu])

  const changedRows = useMemo(
    () => (changedOnly ? buildChangedFileTreeRows(git.changed, roots) : []),
    [changedOnly, git.changed, roots]
  )

  if (!root) return null

  const selectedKey = chatFileTreePathKey(directorySelection?.path ?? selectedPath ?? '')
  const searching = query.trim().length > 0
  const visibleRows: ChatFileTreeRow[] = changedOnly ? changedRows : rows
  const rowKeys = searching
    ? search.hits.map((hit) => hit.path)
    : visibleRows.flatMap((row) => (row.kind === 'entry' ? [row.key] : []))
  const focusableKey = rowKeys.find((key) => key === focusKey) ??
    rowKeys.find((key) => chatFileTreePathKey(key) === selectedKey) ?? rowKeys[0]

  const setExpanded = (update: (current: Set<string>) => Set<string>): void => {
    setExpandedState((current) => {
      const next = update(current)
      expansionMemory.set(rootsKey, [...next])
      return next
    })
  }

  const toggleDirectory = (path: string): void => {
    setExpanded((current) => {
      const next = new Set(current)
      if (next.has(path)) next.delete(path)
      else next.add(path)
      return next
    })
  }

  /** Leaves the changed-files view with the folder and its parents expanded. */
  const revealInTree = (path: string, entryRoot: string): void => {
    const rootPath = normalizeChatFileTreePath(entryRoot)
    const segments = normalizeChatFileTreePath(path).slice(rootPath.length).split('/').filter(Boolean)
    const separator = entryRoot.includes('\\') && !entryRoot.includes('/') ? '\\' : '/'
    setExpanded((current) => {
      const next = new Set(current)
      let cursor = entryRoot.replace(/[\\/]+$/, '')
      for (const segment of segments) {
        cursor = `${cursor}${separator}${segment}`
        next.add(cursor)
      }
      return next
    })
    setChangedOnly(false)
  }

  const refresh = (): void => {
    directoryRequests.current.clear()
    setDirectories({})
    setRefreshNonce((value) => value + 1)
  }

  const setRecent = (open: boolean): void => {
    setRecentOpen(open)
    writeBrowserStorageItem(RECENT_OPEN_KEY, open ? 'true' : 'false')
  }

  const dragData = (event: ReactDragEvent<HTMLElement>, entry: WorkspaceEntry, entryRoot: string): void => {
    const reference = chatFileTreeEntryReference(entry, entryRoot)
    event.dataTransfer.effectAllowed = 'copy'
    event.dataTransfer.setData('text/plain', `${formatComposerFileMentionToken(reference.relativePath, reference.type === 'directory')} `)
    event.dataTransfer.setData(COMPOSER_FILE_REFERENCE_DRAG_MIME, JSON.stringify(reference))
  }

  const rootTarget = (path: string): FileTreeCreateTarget => ({ path, root: path })
  const toolbarTarget = (): FileTreeCreateTarget | undefined => {
    if (directorySelection) return directorySelection
    if (selectedPath) {
      const matchedRoot = owningComposerWorkspaceRoot(selectedPath, roots)
      const entryRoot = roots.find((candidate) => chatFileTreePathKey(candidate) === chatFileTreePathKey(matchedRoot))
      if (entryRoot) {
        const relative = relativeWorkspacePath(selectedPath, entryRoot)
        const parent = relative.replaceAll('\\', '/').split('/').slice(0, -1).join('/')
        if (parent) {
          const separator = entryRoot.includes('\\') && !entryRoot.includes('/') ? '\\' : '/'
          return { path: `${entryRoot.replace(/[\\/]+$/, '')}${separator}${parent.replaceAll('/', separator)}`, root: entryRoot }
        }
        return rootTarget(entryRoot)
      }
    }
    return multiRoot ? undefined : rootTarget(root)
  }

  const beginCreate = (kind: FileTreeCreateKind, target: FileTreeCreateTarget, trigger: HTMLElement): void => {
    if (draft || !canCreate) return
    createTrigger.current = trigger
    setMenu(null)
    setQuery('')
    revealInTree(target.path, target.root)
    if (multiRoot) setExpanded((current) => new Set([...current, target.root]))
    setDraft({ target, kind, name: '', busy: false })
  }

  const cancelCreate = (): void => {
    if (createRequest.current) return
    setDraft(null)
    const trigger = createTrigger.current
    if (trigger?.isConnected) trigger.focus()
    else treeRef.current?.focus()
  }

  const submitCreate = async (): Promise<void> => {
    if (!draft || createRequest.current) return
    const { kind, name, target } = draft
    const error = fileTreeCreateNameError(name)
    if (error) {
      setDraft({ ...draft, error: t(error) })
      return
    }
    const request = {}
    createRequest.current = request
    setDraft({ ...draft, busy: true, error: undefined })
    const relativeParent = relativeWorkspacePath(target.path, target.root)
    const path = relativeParent ? `${relativeParent}/${name}` : name
    try {
      const payload = { workspaceRoot: target.root, path }
      const result = kind === 'file'
        ? await window.kunGui.createWorkspaceFile({ ...payload, requireExistingParent: true })
        : await window.kunGui.createWorkspaceDirectory(payload)
      if (createRequest.current !== request) return
      if (!result.ok) {
        setDraft({ ...draft, busy: false, error: t(result.code === 'already_exists' ? 'fileTreeCreateExists' : 'fileTreeCreateFailed') })
        return
      }
      setDraft(null)
      loadDirectory(target.path, true)
      setRefreshNonce((value) => value + 1)
      if (kind === 'directory') {
        const folder = result.path
        focusCreated.current = chatFileTreePathKey(folder)
        setFocusKey(folder)
        setCreatedFolder({ path: folder, root: target.root })
        setDirectorySelection({ path: folder, root: target.root })
        setExpanded((current) => new Set([...current, folder]))
      } else {
        setDirectorySelection(null)
        setCreatedFolder(null)
        onPreviewFile(result.path, target.root, true)
      }
    } catch {
      if (createRequest.current === request) setDraft({ ...draft, busy: false, error: t('fileTreeCreateFailed') })
    } finally {
      if (createRequest.current === request) createRequest.current = null
    }
  }

  const createItems = (target: FileTreeCreateTarget | undefined, trigger: HTMLElement, onlyKind?: FileTreeCreateKind): ChatFileTreeMenuItem[] => {
    if (!canCreate || draft) return []
    const kinds: FileTreeCreateKind[] = onlyKind ? [onlyKind] : ['file', 'directory']
    if (!target && onlyKind) return roots.map((path) => ({
      kind: 'item', label: chatFileTreeDisplayName(path) || path, detail: path,
      onSelect: () => beginCreate(onlyKind, rootTarget(path), trigger)
    }))
    return kinds.map((kind) => ({
      kind: 'item', label: t(kind === 'file' ? 'fileTreeNewFile' : 'fileTreeNewDirectory'),
      icon: kind === 'file' ? FilePlus : FolderPlus,
      onSelect: () => {
        if (target) beginCreate(kind, target, trigger)
        else setMenu((current) => current && { ...current, createKind: kind })
      }
    }))
  }

  const openMenu = (event: ReactMouseEvent<HTMLElement>, entry?: WorkspaceEntry, entryRoot?: string, path = entry?.path): void => {
    event.preventDefault()
    event.stopPropagation()
    if (draft) return
    const rect = event.currentTarget.getBoundingClientRect?.()
    setMenu({ x: event.clientX || rect?.left || 0, y: event.clientY || rect?.bottom || 0,
      entry, root: entryRoot, path, trigger: event.currentTarget })
  }

  const startFromToolbar = (kind: FileTreeCreateKind, trigger: HTMLElement): void => {
    const target = toolbarTarget()
    if (target) beginCreate(kind, target, trigger)
    else {
      const rect = trigger.getBoundingClientRect()
      setMenu({ x: rect.left, y: rect.bottom, createKind: kind, trigger })
    }
  }

  const menuItems = (target: MenuTarget): ChatFileTreeMenuItem[] => {
    const { entry, root: entryRoot } = target
    if (!entry || !entryRoot) return createItems(multiRoot ? undefined : rootTarget(root), target.trigger, target.createKind)
    const isFile = entry.type === 'file'
    const run = (action: () => unknown) => () => {
      setMenu(null)
      void Promise.resolve(action()).catch(() => undefined)
    }
    const copy = (value: string) => run(() => navigator.clipboard?.writeText?.(value))
    const items = !isFile ? createItems({ path: target.path ?? entry.path, root: entryRoot }, target.trigger) : []
    if (items.length) items.push({ kind: 'separator' })
    if (isFile) items.push({ kind: 'item', label: t('fileTreeOpenFile'), shortcut: '↵', onSelect: run(() => onPreviewFile(entry.path, entryRoot)) })
    items.push(
      {
        kind: 'item',
        label: isFile ? t('fileTreeAddFileReference') : t('fileTreeAddFolderReference'),
        shortcut: '⌘↵',
        onSelect: run(() => onAddReference(chatFileTreeEntryReference(entry, entryRoot)))
      },
      { kind: 'separator' },
      { kind: 'item', label: t('filePreviewOpenEditor'), onSelect: run(() => openWorkspacePathInEditor({ path: entry.path }, entryRoot)) }
    )
    if (isFile) {
      items.push({
        kind: 'item',
        label: t('filePreviewOpenSystem'),
        onSelect: run(() => window.kunGui?.openWorkspaceFileInSystem?.({ path: entry.path, workspaceRoot: entryRoot }))
      })
    }
    items.push(
      {
        kind: 'item',
        label: window.kunGui?.platform === 'darwin' ? t('fileTreeRevealInFinder') : t('fileTreeRevealInFileManager'),
        onSelect: run(() => window.kunGui?.openEditorPath?.({ path: entry.path, workspaceRoot: entryRoot, editorId: 'file-manager' }))
      },
      { kind: 'separator' },
      { kind: 'item', label: t('fileTreeCopyAbsolutePath'), onSelect: copy(entry.path) },
      { kind: 'item', label: t('fileTreeCopyRelativePath'), onSelect: copy(relativeWorkspacePath(entry.path, entryRoot)) }
    )
    return items
  }

  const onTreeKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    const items = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[data-tree-row]')]
    const current = event.target instanceof HTMLElement ? event.target.closest<HTMLButtonElement>('[data-tree-row]') : null
    const index = current ? items.indexOf(current) : -1
    if ((event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) && canCreate && !draft) {
      event.preventDefault()
      if (current) {
        const row = visibleRows.find((item) => item.kind === 'entry' && item.key === current.dataset.treeRow)
        if (row?.kind === 'entry') {
          const rect = current.getBoundingClientRect()
          setMenu({ x: rect.left, y: rect.bottom, entry: row.entry, root: row.root, path: row.contentPath, trigger: current })
          return
        }
      }
      if (event.target === event.currentTarget) {
        const rect = event.currentTarget.getBoundingClientRect()
        setMenu({ x: rect.left, y: rect.top, trigger: event.currentTarget })
      }
      return
    }
    if (index < 0) return
    const focusAt = (next: number): void => {
      const item = items[Math.max(0, Math.min(items.length - 1, next))]
      if (!item) return
      event.preventDefault()
      item.focus()
      setFocusKey(item.dataset.treeRow ?? null)
    }
    const isDirectory = current?.dataset.treeDir === 'true'
    const isOpen = current?.getAttribute('aria-expanded') === 'true'
    if (event.key === 'ArrowDown') focusAt(index + 1)
    else if (event.key === 'ArrowUp') focusAt(index - 1)
    else if (event.key === 'Home') focusAt(0)
    else if (event.key === 'End') focusAt(items.length - 1)
    else if (event.key === 'ArrowRight' && isDirectory) {
      event.preventDefault()
      if (isOpen) focusAt(index + 1)
      else current?.click()
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault()
      if (isDirectory && isOpen) current?.click()
      else {
        const parent = items.findIndex((item) => item.dataset.treeRow === current?.dataset.treeParent)
        if (parent >= 0) focusAt(parent)
      }
    } else if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && current?.dataset.treeRow) {
      event.preventDefault()
      const path = current.dataset.treeRow
      const entryRoot = owningRoot(path) || root
      onAddReference(chatFileTreeEntryReference({
        name: chatFileTreeDisplayName(path), path, type: isDirectory ? 'directory' : 'file', ext: ''
      }, entryRoot))
    }
  }

  const renderRow = (row: ChatFileTreeRow): ReactElement | null => {
    if (row.kind === 'create') {
      if (!draft) return null
      const destination = draft.target.path.replaceAll('\\', '/')
      return <ChatFileTreeCreateRow key={row.key} {...draft} depth={row.depth} destination={destination.endsWith('/') ? destination : `${destination}/`}
        t={t} onChange={(name) => setDraft((current) => current && { ...current, name, error: undefined })}
        onCancel={cancelCreate} onSubmit={() => { void submitCreate() }} />
    }
    if (row.kind !== 'entry') {
      return (
        <ChatFileTreeStateRow
          key={row.key}
          kind={row.kind}
          depth={row.depth}
          message={row.kind === 'error' ? row.message : undefined}
          onRetry={row.kind === 'error' ? () => loadDirectory(row.retryPath) : undefined}
          t={t}
        />
      )
    }
    const isDirectory = row.entry.type === 'directory'
    return (
      <ChatFileTreeEntryRow
        key={row.key}
        path={row.entry.path}
        labels={row.labels}
        depth={row.depth}
        isDirectory={isDirectory}
        open={row.open}
        selected={chatFileTreePathKey(isDirectory ? row.contentPath : row.entry.path) === selectedKey}
        createTarget={isDirectory && (row.contentPath === draft?.target.path || row.contentPath === menu?.path)}
        focusable={row.key === focusableKey}
        dimmed={isDirectory && isChatFileTreeDimmedDirectory(row.entry.name)}
        gitStatus={git.statusFor(row.entry.path)}
        containsChanges={isDirectory && git.hasChangesUnder(row.contentPath)}
        parentKey={row.parentKey}
        onActivate={() => {
          if (draft) return
          setFocusKey(row.key)
          if (!isDirectory) {
            setDirectorySelection(null)
            setCreatedFolder(null)
            onPreviewFile(row.entry.path, row.root)
          } else {
            setDirectorySelection({ path: row.contentPath, root: row.root })
            if (row.contentPath !== createdFolder?.path) setCreatedFolder(null)
            if (!changedOnly) toggleDirectory(row.togglePath)
            else if (!row.open) revealInTree(row.entry.path, row.root)
          }
        }}
        onContextMenu={(event) => openMenu(event, row.entry, row.root, row.contentPath)}
        onDragStart={(event) => dragData(event, row.entry, row.root)}
      />
    )
  }

  const changedCount = git.changed.length
  const recentNow = Date.now()
  const currentMenuItems = menu ? menuItems(menu) : []

  return (
    <div className={`ds-file-tree-panel ds-no-drag flex min-h-0 flex-col ${fill ? 'h-full' : ''}`}>
      <div className="ds-file-tree-toolbar flex h-10 shrink-0 items-center gap-1 pl-3 pr-1.5">
        <span className="min-w-0 truncate text-[13px] font-semibold text-ds-ink" title={roots.join('\n')}>
          {multiRoot ? t('fileTreeTitle') : chatFileTreeDisplayName(root)}
        </span>
        {git.branch ? (
          <span className="ds-file-tree-branch inline-flex min-w-0 items-center gap-1 text-[11.5px] text-ds-muted" title={git.branch}>
            <GitBranch className="h-3 w-3 shrink-0" strokeWidth={1.8} />
            <span className="truncate">{git.branch}</span>
          </span>
        ) : null}
        <span className="flex-1" />
        {git.available ? (
          <button
            type="button"
            aria-pressed={changedOnly}
            disabled={Boolean(draft)}
            onClick={() => setChangedOnly((value) => !value)}
            title={t('fileTreeChangedOnly')}
            className={`ds-file-tree-changes inline-flex h-6 shrink-0 items-center gap-1.5 rounded-[7px] border px-2 text-[11.5px] font-semibold transition ${
              changedOnly
                ? 'border-[color:var(--ds-git-modified)] bg-[var(--ds-file-preview-warning-bg)] text-[color:var(--ds-file-preview-warning-ink)]'
                : 'border-ds-border bg-ds-card text-ds-muted hover:text-ds-ink'
            }`}
          >
            <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-[var(--ds-git-modified)]" />
            {t('fileTreeChangedCount', { count: changedCount })}
          </button>
        ) : null}
        {canCreate ? <div className="ds-file-tree-create-tools">
          {(['file', 'directory'] as const).map((kind) => {
            const Icon = kind === 'file' ? FilePlus : FolderPlus
            const label = t(kind === 'file' ? 'fileTreeNewFile' : 'fileTreeNewDirectory')
            return <button key={kind} type="button" className="ds-file-tree-create-tool" title={label} aria-label={label}
              aria-disabled={Boolean(draft)} onClick={(event) => { if (!draft) startFromToolbar(kind, event.currentTarget) }}>
              <Icon size={14} strokeWidth={1.8} aria-hidden="true" />
            </button>
          })}
        </div> : null}
        <SidebarIconButton
          title={sortMode === 'modified' ? t('fileTreeSortByName') : t('fileTreeSortByModifiedTime')}
          ariaLabel={sortMode === 'modified' ? t('fileTreeSortByName') : t('fileTreeSortByModifiedTime')}
          active={sortMode === 'modified'}
          onClick={() => setSortMode((mode) => (mode === 'modified' ? 'name' : 'modified'))}
        >
          <ArrowDownUp className="h-3.5 w-3.5" strokeWidth={1.8} />
        </SidebarIconButton>
        <SidebarIconButton title={t('fileTreeCollapseAll')} ariaLabel={t('fileTreeCollapseAll')} disabled={Boolean(draft)} onClick={() => setExpanded(() => new Set())}>
          <ChevronsDownUp className="h-3.5 w-3.5" strokeWidth={1.8} />
        </SidebarIconButton>
        <SidebarIconButton title={t('fileTreeRefresh')} ariaLabel={t('fileTreeRefresh')} disabled={Boolean(draft)} onClick={refresh}>
          <RefreshCw className="h-3.5 w-3.5" strokeWidth={1.8} />
        </SidebarIconButton>
      </div>
      <div className="shrink-0 px-2 pb-2">
        <label className="flex h-[30px] items-center gap-2 rounded-lg border border-ds-border-muted bg-ds-card px-2.5 transition focus-within:border-accent/45">
          <Search className="h-3.5 w-3.5 shrink-0 text-ds-faint" strokeWidth={1.8} />
          <input
            value={query}
            readOnly={Boolean(draft)}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t('fileTreeSearchWorkspace')}
            aria-label={t('fileTreeSearchWorkspace')}
            className="min-w-0 flex-1 bg-transparent text-[12.5px] text-ds-ink outline-none placeholder:text-ds-faint"
          />
          {query ? (
            <button
              type="button"
              onClick={() => setQuery('')}
              className="rounded p-0.5 text-ds-faint transition hover:bg-ds-hover hover:text-ds-ink"
              aria-label={t('fileTreeClearSearch')}
            >
              <X className="h-3 w-3" strokeWidth={2} />
            </button>
          ) : null}
        </label>
      </div>
      <div
        ref={treeRef}
        tabIndex={-1}
        role="tree"
        onContextMenu={(event) => {
          if (canCreate && !draft && !(event.target as HTMLElement).closest('button, input, form')) openMenu(event)
        }}
        aria-label={multiRoot ? t('fileTreeTitle') : chatFileTreeDisplayName(root)}
        onKeyDown={onTreeKeyDown}
        className={`${fill ? 'min-h-0 flex-1' : 'max-h-[34vh] min-h-[96px]'} flex flex-col gap-px overflow-y-auto overflow-x-hidden px-1.5 pb-3`}
      >
        {searching ? (
          <>
            <div className="px-2 pb-1 text-[11.5px] text-ds-muted">
              {search.loading && !search.hits.length ? t('fileTreeSearching') : t('fileTreeSearchResults', { count: search.hits.length })}
            </div>
            {search.hits.map((hit) => (
              <ChatFileTreeSearchRow
                key={hit.path}
                hit={hit}
                selected={chatFileTreePathKey(hit.path) === selectedKey}
                focusable={hit.path === focusableKey}
                rootLabel={t('fileTreeWorkspaceRoot')}
                onActivate={() => {
                  setFocusKey(hit.path)
                  setDirectorySelection(null)
                  setCreatedFolder(null)
                  onPreviewFile(hit.path, hit.root || owningRoot(hit.path) || root)
                }}
                onContextMenu={(event) => openMenu(event, { name: hit.name, path: hit.path, type: 'file', ext: '' }, hit.root || root)}
                onDragStart={(event) => dragData(event, { name: hit.name, path: hit.path, type: 'file', ext: '' }, hit.root || root)}
              />
            ))}
            {!search.loading && !search.hits.length ? (
              <div className="px-2 py-3 text-[12.5px] text-ds-muted">{t('fileTreeNoResults')}</div>
            ) : null}
          </>
        ) : changedOnly ? (
          changedRows.length ? changedRows.map(renderRow) : (
            <div className="px-2 py-3 text-[12.5px] text-ds-muted">{t('fileTreeNoChanges')}</div>
          )
        ) : (
          <>
            <button
              type="button"
              aria-expanded={recentOpen}
              onClick={() => setRecent(!recentOpen)}
              className="flex h-6 shrink-0 items-center gap-1 rounded-md px-1.5 text-left text-[11.5px] font-semibold text-ds-muted transition hover:bg-ds-hover"
            >
              <ChevronRight className={`h-3 w-3 transition-transform ${recentOpen ? 'rotate-90' : ''}`} strokeWidth={2} />
              {t('fileTreeRecentModifiedFiles')}
            </button>
            {recentOpen ? (
              recentScan.loading && !recentScan.entries.length ? (
                <ChatFileTreeStateRow kind="loading" depth={1} t={t} />
              ) : recentScan.entries.map((entry) => {
                const entryRoot = owningRoot(entry.path) || root
                return (
                  <ChatFileTreeEntryRow
                    key={`recent-${entry.path}`}
                    path={entry.path}
                    labels={[entry.name]}
                    depth={1}
                    isDirectory={false}
                    open={false}
                    selected={false}
                    focusable={false}
                    dimmed={false}
                    gitStatus={git.statusFor(entry.path)}
                    containsChanges={false}
                    meta={formatChatFileTreeAge(entry.mtimeMs, recentNow, t)}
                    parentKey={null}
                    onActivate={() => {
                      if (draft) return
                      setDirectorySelection(null)
                      setCreatedFolder(null)
                      onPreviewFile(entry.path, entryRoot)
                    }}
                    onContextMenu={(event) => openMenu(event, entry, entryRoot)}
                    onDragStart={(event) => dragData(event, entry, entryRoot)}
                  />
                )
              })
            ) : null}
            <div aria-hidden="true" className="mx-2 my-1.5 h-px shrink-0 bg-ds-border-muted" />
            {rows.map(renderRow)}
          </>
        )}
      </div>
      {menu && currentMenuItems.length ? (
        <ChatFileTreeContextMenu
          x={menu.x}
          y={menu.y}
          label={menu.createKind ? t('fileTreeCreateChooseRoot') : menu.entry?.name ?? t('fileTreeWorkspaceRoot')}
          heading={menu.createKind ? t('fileTreeCreateChooseRoot') : menu.entry?.type === 'directory' && canCreate ? t('fileTreeCreateDestination') : !menu.entry ? t('fileTreeWorkspaceRoot') : undefined}
          detail={menu.createKind ? undefined : menu.entry ? menu.path : multiRoot ? undefined : root}
          items={currentMenuItems}
          menuRef={menuRef}
        />
      ) : null}
    </div>
  )
}
