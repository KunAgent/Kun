import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEventHandler, type ReactElement } from 'react'
import { ChevronDown, ChevronRight } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { useChatStore } from '../../store/chat-store'
import { formatWorkspacePickerError } from '../../lib/format-workspace-picker-error'
import { WorkspaceModeTabs } from '../chat/WorkspaceModeTabs'
import { SidebarFrame, SidebarSectionHeader, SidebarTreeRow } from '../sidebar/SidebarPrimitives'
import { workbenchDividerClassName } from '../workbench/workbench-divider'
import { CanvasWorkspace } from './CanvasWorkspace'
import { CanvasSpaces } from './CanvasSpaces'
import { defaultSpace, loadSpaces, updateSpaces, type SpaceAction } from './canvas-spaces'
import { leaf, rootKey } from './canvas-model'
import { loadBoard, loadCatalog, mergeFolders, saveBoard, saveCatalog, type Summary } from './canvas-storage'
import { KubaiFolder as Folder, KubaiFolderOpen as FolderOpen, KubaiFolderPlus, KubaiPlus as Plus, KubaiCircleHelp } from '../icons/kubai-main-icons'
import './infinite-canvas.css'

type Props = {
  active: boolean
  collapsed: boolean
  width: number
  fused: boolean
  toggleSidebar: () => void
  beginResize: PointerEventHandler<HTMLDivElement>
  onCodeOpen: () => void
  onWriteOpen: () => void
  onOpenThread: (id: string) => Promise<void>
}

/** A route change is not a workspace change. Never call selectWorkspaceRoot or
 * touch the selected thread/composer to browse another canvas directory. */
export function InfiniteCanvas(props: Props): ReactElement {
  const { t, i18n } = useTranslation('common')
  const zh = i18n.language.startsWith('zh')
  const workspace = useChatStore(s => s.workspaceRoot)
  const roots = useChatStore(s => s.codeWorkspaceRoots)
  const [catalog, setCatalog] = useState(() => loadCatalog([workspace, ...roots]))
  const [visited, setVisited] = useState(() => catalog.current ? [catalog.current] : [])
  const [error, setError] = useState('')
  const [saveError, setSaveError] = useState(false)
  const { current, folders } = catalog

  useEffect(() => {
    if (!props.active) return
    setCatalog(prev => {
      const next = mergeFolders(prev.folders, [workspace, ...roots])
      return next.length === prev.folders.length ? prev : { ...prev, folders: next }
    })
  }, [props.active, workspace, roots])
  useEffect(() => {
    try { saveCatalog(catalog); setSaveError(false) } catch { setSaveError(true) }
  }, [catalog])
  const showFolder = useCallback((root: string) => {
    const actual = folders.find(f => rootKey(f.root) === rootKey(root))?.root || root
    setError('')
    setVisited(prev => prev.includes(actual) ? prev : [...prev, actual])
    setCatalog(prev => ({ folders: mergeFolders(prev.folders, [actual]), current: actual }))
  }, [folders])
  const pick = useCallback(async () => {
    try {
      const picked = await window.kunGui.pickWorkspaceDirectory(current || workspace || undefined)
      if (!picked.canceled && picked.path) showFolder(picked.path)
    } catch (cause) { setError(formatWorkspacePickerError(cause)) }
  }, [current, workspace, showFolder])
  const onSummary = useCallback((info: Summary) => {
    setCatalog(prev => {
      const match = prev.folders.find(f => f.root === info.root)
      return !match || (match.name === info.name && match.count === info.count) ? prev : {
        ...prev, folders: prev.folders.map(f => f === match ? info : f)
      }
    })
  }, [])
  const open = zh ? '打开目录' : 'Open folder'
  const rail = () => !props.collapsed && props.active && <>
    <div data-workbench-left-sidebar className="ic-rail min-h-0 shrink-0" style={{ width: props.width }}>
      <SidebarFrame title={t('sidebarCollapse')} hideTitlebarSpacer={props.fused} onCollapse={props.toggleSidebar}>
        {!props.fused && <div className="workspace-mode-controls ds-no-drag flex flex-col px-1">
          <WorkspaceModeTabs activeView="chat" onCodeOpen={props.onCodeOpen} onWriteOpen={props.onWriteOpen} />
        </div>}
        <div className="ic-directory ds-no-drag">
          <div className="ic-section-heading"><SidebarSectionHeader compact label={zh ? '目录' : 'Folders'}
            actions={<button className="text-ds-faint hover:text-ds-ink" onClick={() => void pick()}><KubaiFolderPlus size={16} />{open}</button>} /></div>
          <FolderTree folders={folders} current={current} select={showFolder} zh={zh} />
        </div>
        <details className="ic-tips ds-no-drag text-ds-muted"><summary className="hover:text-ds-ink"><KubaiCircleHelp className="text-ds-faint" size={16} />{zh ? '快捷键' : 'Shortcuts'}</summary>
          <p>{zh ? '选择 V · 平移 H · 画笔 P · 引用 L' : 'Select V · Pan H · Draw P · Link L'}</p>
          <p>{zh ? '查找 F · 全览 0 · 原始大小 1' : 'Find F · Fit 0 · Actual size 1'}</p>
          <p>{zh ? '双指平移 · 捏合或 Ctrl + 滚轮缩放 · 空格拖动' : 'Scroll to pan · Pinch or Ctrl+wheel to zoom · Space to drag'}</p>
        <p>{zh ? '双击标题聚焦 · ← → 切换窗口' : 'Double-click a title to focus · ← → to switch'}</p>
        <p>{zh ? 'Esc 逐级退出聚焦和全屏' : 'Esc to leave focus, then full screen'}</p>
        </details>
      </SidebarFrame>
    </div>
    <div role="separator" aria-orientation="vertical" className={workbenchDividerClassName('canvas')} onPointerDown={props.beginResize} />
  </>
  return <>
    {!current && <>
      {rail()}
      <main className="ic-shell ds-workbench-card">
        {!props.fused && props.collapsed && <button className="ic-expand" aria-label={t('sidebarExpand')} onClick={props.toggleSidebar}><ChevronRight /></button>}
        <div className="ic-welcome"><FolderOpen />
          <h2>{t('workspaceModeCanvasLabel')}</h2>
          <p>{zh ? '打开一个目录，在同一张画布上使用浏览器、终端、会话和文件。' : 'Open a folder to work with browsers, terminals, sessions and files on one canvas.'}</p>
          <button className="ic-primary" onClick={() => void pick()}><Plus />{open}</button>
        </div>
      </main>
    </>}
    {visited.map(root => <Directory key={root} root={root} active={props.active && current === root}
      left={props.collapsed ? 0 : props.width} rail={rail} onSummary={onSummary} onOpenThread={props.onOpenThread}
      expand={props.collapsed && !props.fused ? props.toggleSidebar : undefined} catalogError={saveError} />)}
    {error && <button className="ic-pick-error" role="alert" onClick={() => setError('')}>{error} ×</button>}
  </>
}

function FolderTree({ folders, current, select, zh }: {
  folders: Summary[]; current: string; select: (root: string) => void; zh: boolean
}): ReactElement {
  const groups = useMemo(() => {
    const byParent = new Map<string, Summary[]>()
    for (const folder of folders) {
      const path = rootKey(folder.root)
      const parent = path.slice(0, path.lastIndexOf('/')) || '/'
      const siblings = byParent.get(parent) ?? []
      siblings.push(folder)
      byParent.set(parent, siblings)
    }
    return [...byParent]
  }, [folders])
  const [folded, fold] = useState<string[]>([])
  useEffect(() => { fold([]) }, [current])
  return <nav aria-label={zh ? '画布目录' : 'Canvas folders'}>
    {groups.map(([parent, children]) => {
      const closed = folded.includes(parent)
      return <div key={parent}>
        <SidebarTreeRow buttonClassName="ic-folder-parent" title={parent} ariaExpanded={!closed}
          onClick={() => fold(prev => closed ? prev.filter(p => p !== parent) : [...prev, parent])}>
          <Folder className="text-ds-muted" />
          <span className="text-[14px] font-medium leading-5 text-ds-ink">{leaf(parent)}</span>
          {closed ? <ChevronRight /> : <ChevronDown />}
        </SidebarTreeRow>
        {!closed && <div className="ic-folders">{children.map(({ root, name, count }) => (
          <SidebarTreeRow key={root} buttonClassName="ic-folder" title={name ? `${name} · ${root}` : root}
            active={root === current} onClick={() => select(root)}>
            <span aria-current={root === current ? 'page' : undefined}
              className={`text-[14px] leading-5 ${root === current ? 'font-medium text-ds-ink' : 'text-ds-muted'}`}>{leaf(root)}</span>
            {!!count && <small className="text-ds-faint">{count}</small>}
          </SidebarTreeRow>
        ))}</div>}
      </div>
    })}
  </nav>
}

type DirectoryProps = Pick<Props, 'active' | 'onOpenThread'> & {
  root: string
  left: number; rail: () => React.ReactNode
  onSummary: (summary: Summary) => void
  expand?: () => void
  catalogError: boolean
}

function Directory(props: DirectoryProps): ReactElement {
  const zh = useTranslation('common').i18n.language.startsWith('zh')
  const [index, setIndex] = useState(() => loadSpaces(props.root))
  const [visited, setVisited] = useState(() => [index.current])
  function update(action: SpaceAction): 'duplicate' | 'failed' | undefined {
    const next = updateSpaces(props.root, action)
    if (typeof next === 'string') return next
    setIndex(next)
    setVisited(prev => prev.includes(next.current) ? prev : [...prev, next.current])
  }
  // Mount lazily, then only change visibility. Each board owns its component
  // tree (including live terminals), debounce timer and pagehide flush.
  return <>{visited.map(id => {
    const active = props.active && id === index.current
    return <SpaceBoard key={id} {...props} active={active} space={id === defaultSpace ? undefined : id}
      spaces={active && <CanvasSpaces index={index} update={update} zh={zh} />} />
  })}</>
}

function SpaceBoard({ root, space, spaces, active, rail, onSummary, catalogError, ...rest }: DirectoryProps & {
  space?: string; spaces: React.ReactNode
}): ReactElement {
  const [board, change] = useState(() => loadBoard(root, space))
  const [status, setStatus] = useState<'saving' | 'saved' | 'failed'>('saved')
  const saved = useRef(board)
  const latest = useRef(board)
  useEffect(() => {
    // The folder catalog describes the legacy board, never a named space.
    if (space === undefined) onSummary({ root, name: board.name, count: board.cards.length })
  }, [onSummary, root, space, board.name, board.cards.length])
  const flush = useCallback(() => {
    if (saved.current === latest.current) return
    try {
      saveBoard(latest.current, space)
      saved.current = latest.current
      setStatus('saved')
    } catch { setStatus('failed') }
  }, [space])
  useLayoutEffect(() => {
    latest.current = board
    if (saved.current === board) return
    if (!active) { flush(); return }
    setStatus('saving')
    const timer = setTimeout(flush, 240)
    return () => clearTimeout(timer)
  }, [active, board, flush])
  useEffect(() => {
    window.addEventListener('pagehide', flush)
    return () => { window.removeEventListener('pagehide', flush); flush() }
  }, [flush])
  return <CanvasWorkspace {...rest} active={active} spaceId={space} spaces={spaces} board={board} change={change}
    rail={active ? rail : undefined} status={catalogError ? 'failed' : status} />
}
