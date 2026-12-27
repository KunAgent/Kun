import { useEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { BookOpen, FolderGit2, GitBranch, History, Images, ListChecks, RefreshCw, Search, X } from 'lucide-react'
import { useWriteWorkspaceStore } from '../../../write/write-workspace-store'
import { useWorkViewStore } from '../../../write/work-view-store'
import { normalizeWritePath } from '../../../write/write-path-normalization'
import { openWorkLocation } from '../../../write/open-work-location'
import { useChatStore } from '../../../store/chat-store'
import { closeProject, type ProjectPage } from './project-request'
import { loadProject, withDrafts, type Project } from './project-index'
import { publishPreflight, type ProjectScans } from './publish-checks'
import { WorkAssets, WorkBook, WorkSearch, type OpenLocation } from './WorkLibrary'
import { WorkHistory } from './WorkHistory'
import { WorkPublish } from './WorkPublish'
import { WorkVersions } from './WorkVersions'
import './work-project.css'

const pages = [
  ['search', Search, '搜索', 'Search'], ['assets', Images, '图片与引用', 'Assets'],
  ['book', BookOpen, '全书', 'Book'], ['history', History, '本地历史', 'Local history'],
  ['versions', GitBranch, '版本', 'Versions'], ['publish', ListChecks, '发布检查', 'Preflight']
] as const

export default function WorkProject({ root, initialPage, onAsk }: {
  root: string; initialPage: ProjectPage; onAsk: (draft: string) => void
}): ReactElement {
  const zh = useTranslation().i18n.language?.startsWith('zh')
  const [page, setPage] = useState(initialPage)
  const [refresh, setRefresh] = useState(0)
  const [source, setSource] = useState<Project>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const dialog = useRef<HTMLDialogElement>(null)
  const path = useWriteWorkspaceStore((s) => s.activeFilePath)
  const sessions = useWriteWorkspaceStore((s) => s.documentsByPath)
  const project = useMemo(() => source && withDrafts(source, sessions), [source, sessions])
  const [scanned, setScanned] = useState<{ project: Project; report: ReturnType<typeof publishPreflight> }>()
  const report = scanned?.project === project ? scanned?.report : undefined
  const active = project?.documents.find((doc) => doc.path === normalizeWritePath(path ?? ''))
  const indexNeeded = page !== 'history' && page !== 'versions'
  useEffect(() => {
    const el = dialog.current!
    el.showModal()
    return () => el.close()
  }, [])
  useEffect(() => {
    setSource(undefined)
    setScanned(undefined)
    if (!indexNeeded) return
    const controller = new AbortController()
    setError('')
    void loadProject(root, path, controller.signal).then((result) => {
      if (!controller.signal.aborted) setSource(result)
    }, (e: unknown) => {
      if (!controller.signal.aborted) setError(String(e))
    })
    return () => controller.abort()
  }, [root, path, refresh, indexNeeded])
  useEffect(() => {
    if (!project || !indexNeeded) return
    let live = true
    const complete = (scans?: ProjectScans): void => {
      if (!live) return
      live = false
      setScanned({ project, report: publishPreflight(project, scans) })
    }
    // Parsing hundreds of chapters synchronously blocks even closing the dialog.
    if (typeof Worker === 'undefined' || project.documents.reduce((n, d) => n + d.content.length, 0) < 50_000) {
      complete()
      return
    }
    let worker: Worker | undefined
    try {
      worker = new Worker(new URL('./project-scan-worker.ts', import.meta.url), { type: 'module' })
      worker.onmessage = (e: MessageEvent<ProjectScans>) => { worker?.terminate(); complete(e.data) }
      worker.onerror = worker.onmessageerror = () => { worker?.terminate(); complete() }
      worker.postMessage(project.documents)
    } catch { worker?.terminate(); complete() }
    return () => { live = false; worker?.terminate() }
  }, [indexNeeded, project])
  const onOpen: OpenLocation = (file, line, excerpt, lineEnd) => {
    if (useWriteWorkspaceStore.getState().workspaceRoot !== root) return
    closeProject()
    useChatStore.getState().setRoute('write')
    useWorkViewStore.getState().showDocument()
    void openWorkLocation(root, file, undefined, undefined, line, excerpt, lineEnd)
  }
  const props = project && report && { project, report, active, onOpen, onAsk }
  return <dialog className="work-project" ref={dialog} aria-labelledby="wj-title" onCancel={(e) => {
    e.preventDefault()
    if (!busy) closeProject()
  }}>
    <div className="wj-frame">
      <header className="wj-bar"><FolderGit2 size={17} /><strong id="wj-title">{zh ? '写作项目' : 'Writing project'}</strong>
        <span className="wj-root" title={root}>{normalizeWritePath(root).split('/').pop() || root}</span>
        <button type="button" className="wj-button" disabled={busy} aria-label={zh ? '刷新' : 'Refresh'} onClick={() => setRefresh((n) => n + 1)}><RefreshCw size={14} /></button>
        <button type="button" className="wj-button" disabled={busy} aria-label={zh ? '关闭' : 'Close'} onClick={closeProject}><X size={15} /></button>
      </header>
      <nav>{pages.map(([id, Icon, cn, en]) => id === 'versions' && source && !source.git && !source.uncertain ? null : <button key={id} type="button" disabled={busy} aria-pressed={page === id} onClick={() => setPage(id)}>
        <Icon size={14} />{zh ? cn : en}
      </button>)}</nav>
      {indexNeeded && project?.partial && <div className="wj-warning" role="status">{zh
        ? `扫描范围不完整，已跳过 ${project.skipped} 篇，文件列表或 Git 忽略信息可能不全。请勿仅依据本次检查发布。`
        : `Partial scan: ${project.skipped} skipped. File or ignore lists may be incomplete. Verify before publishing.`}</div>}
      {page === 'history' ? <WorkHistory key={`${path}:${refresh}`} root={root} path={path} close={closeProject} />
        : page === 'versions' ? <WorkVersions root={root} active={path} refresh={refresh} busy={busy} setBusy={setBusy} onOpen={onOpen} />
        : !props ? <p className="wj-note" role="status">{error || (zh ? '正在本机读取文稿…' : 'Reading drafts locally…')}</p>
        : page === 'publish' ? <WorkPublish {...props.project} report={props.report} activeFilePath={active?.path ?? null} onOpen={onOpen} />
        : page === 'book' ? <WorkBook {...props} />
        : page === 'assets' ? <WorkAssets {...props} /> : <WorkSearch {...props} />}
    </div>
  </dialog>
}
