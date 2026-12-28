import { readingPosition } from '../../write/work-reading-position'
import { useEffect, useMemo, useState, type ReactElement } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { useTranslation } from 'react-i18next'
import { ArrowRight, ChevronRight, FileText, Library, MessageSquare, type LucideIcon } from 'lucide-react'
import { useChatStore } from '../../store/chat-store'
import { formatRelativeTime } from '../../lib/format-relative-time'
import { useWriteWorkspaceStore, writeBasenameFromPath } from '../../write/write-workspace-store'
import { readWriteThreadRegistry } from '../../write/write-thread-registry'
import { workWhiteboardThreadIds } from '../../write/work-whiteboard'
import { buildWorkSessions } from '../../write/work-sessions-model'
import { openWorkReadingFile } from './work-reading-actions'
import { WorkDocumentThumbnail } from './WorkDocumentThumbnail'
import { readWorkRecentDocuments, removeWorkRecentDocument, type WorkRecentDocument } from '../../write/work-recent-documents'
import { normalizePath, writeDirnameFromPath } from '../../write/write-workspace-store-helpers'
import { openPaperImport, openPaperView, openWorkSession } from '../../write/work-session-actions'
import { usePaperModeStore } from '../../paper/paper-mode-store'

function HomeRow({ kind, label, Icon, title, meta, onClick }: {
  kind: 'continue-session' | 'papers'
  label: string
  Icon: LucideIcon
  title: string
  meta: string
  onClick: () => void
}): ReactElement {
  return (
    <button type="button" className="work-home-row" data-work-home-card={kind} onClick={onClick} title={title}>
      <Icon size={18} strokeWidth={1.75} aria-hidden />
      <span className="work-home-kind truncate">{label}</span>
      <span className="work-home-name truncate">{title}</span>
      <span className="work-home-meta truncate" title={meta}>{meta}</span>
      <ChevronRight size={15} aria-hidden />
    </button>
  )
}

function RecentDocument({ root, entry, onRemove }: {
  root: string; entry: WorkRecentDocument; onRemove: () => void
}): ReactElement {
  const { t, i18n } = useTranslation('common')
  const { path, at } = entry
  const name = writeBasenameFromPath(path)
  const previewable = /\.(pdf|md|markdown|mdx)$/i.test(path)
  const position = useMemo(() => previewable ? readingPosition(root, path) : undefined, [previewable, root, path])
  const pdf = /\.pdf$/i.test(path)
  const directory = writeDirnameFromPath(path)
  const entries = useWriteWorkspaceStore((s) => s.entriesByDir?.[directory])
  const file = useMemo(() => entries?.find((item) => normalizePath(item.path) === path), [entries, path])
  const hasDocument = useWriteWorkspaceStore((s) => Boolean(s.documentsByPath?.[path]))
  const [unavailable, setUnavailable] = useState(false)
  const [chapter, setChapter] = useState<string>()
  // A failed raster or a size limit does not mean the file is gone. An open
  // document may have unsaved edits even if its original path no longer exists.
  useEffect(() => {
    setUnavailable(false)
    if (hasDocument || !window.kunGui?.resolveWorkspaceFile) return
    let live = true
    void window.kunGui.resolveWorkspaceFile({ workspaceRoot: root, path }).then((result) => {
      if (live) setUnavailable(!result.ok)
    }).catch(() => { /* A bridge failure says nothing about file availability. */ })
    return () => { live = false }
  }, [root, path, file, hasDocument])
  const [hovered, setHovered] = useState(false)
  const [focused, setFocused] = useState(false)
  const [turned, setTurned] = useState(false)
  const preview = !!position && (hovered || focused)
  useEffect(() => {
    if (!preview) { setTurned(false); return }
    const timer = window.setTimeout(() => setTurned(true), 220)
    return () => window.clearTimeout(timer)
  }, [preview])
  if (unavailable && !hasDocument) {
    return (
      <div className="work-home-document" data-work-home-card="recent-document" data-unavailable title={path}>
        <span className="work-book-well" aria-hidden><FileText size={32} strokeWidth={1.25} /></span>
        <span className="work-home-document-name truncate">{name}</span>
        <div className="work-home-document-progress">
          <span className="truncate">{t('workHomeFileUnavailable', { defaultValue: '文件不可用' })}</span>
          <button type="button" onClick={onRemove}
            aria-label={t('workHomeRemoveRecentLabel', { defaultValue: '从最近记录中移除 {{name}}，不删除文件', name })}>
            {t('workHomeRemoveRecent', { defaultValue: '移除记录' })}
          </button>
        </div>
      </div>
    )
  }
  const thumbnail = { workspaceRoot: root, path, size: file?.size, mtimeMs: file?.mtimeMs }
  const time = new Date(at)
  const meta = position?.page ? t('workFilePeekPage', { page: position.page, total: position.pages })
    : position ? t('workReadProgress', { percent: Math.max(1, Math.round(position.ratio * 100)) })
    : Number.isFinite(time.valueOf()) ? formatRelativeTime(time.toISOString(), i18n.resolvedLanguage ?? i18n.language) : ''
  return (
    <button type="button" className="work-home-document" data-work-home-card="recent-document"
      title={path} data-turned={turned || undefined}
      onPointerEnter={(event) => { if (event.pointerType !== 'touch') setHovered(true) }}
      onPointerLeave={() => setHovered(false)} onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
      onClick={() => void openWorkReadingFile(root, path, Boolean(position))}>
      <span className="work-book-well" aria-hidden="true" inert>
        <span className="work-book-stack">
          {position && <span className="work-book-page">
            <WorkDocumentThumbnail {...thumbnail} position={position} active={!pdf || turned} onChapter={setChapter} />
          </span>}
          <span className="work-book-page work-book-front">
            {previewable ? <WorkDocumentThumbnail {...thumbnail} />
              : <FileText size={32} strokeWidth={1.25} />}
          </span>
          {position && <span className="work-book-ribbon" />}
        </span>
      </span>
      <span className="work-home-document-name truncate">{name}</span>
      <span className="work-home-document-progress">
        <span className="truncate" title={meta}>{meta}</span>
        {position && <span className="work-home-resume"><span className="truncate">{t('workFilePeekContinue')}</span><ArrowRight size={12} /></span>}
      </span>
      {position && chapter && <span className="work-home-chapter truncate" title={chapter}>{chapter}</span>}
      {position && pdf && <span className="work-home-progress-track" aria-hidden>
        <span style={{ width: `${position.ratio * 100}%` }} />
      </span>}
    </button>
  )
}

export function WorkHomeCards(): ReactElement | null {
  const { t, i18n } = useTranslation('common')
  const { workspaceRoot, whiteboards } = useWriteWorkspaceStore(useShallow((s) => ({
    workspaceRoot: s.workspaceRoot,
    whiteboards: s.whiteboards
  })))
  const threads = useChatStore((s) => s.threads)
  const counts = usePaperModeStore((s) => s.counts)
  const language = i18n.resolvedLanguage ?? i18n.language

  const lastSession = useMemo(() => {
    if (!workspaceRoot) return null
    const boards = Object.values(whiteboards).map((board) => ({
      id: board.id, workspaceRoot: board.workspaceRoot, threadIds: workWhiteboardThreadIds(board)
    }))
    return buildWorkSessions({ root: workspaceRoot, threads, registry: readWriteThreadRegistry(), boards })[0] ?? null
  }, [threads, whiteboards, workspaceRoot])
  const [, refreshRecent] = useState(0)
  const recent = workspaceRoot ? readWorkRecentDocuments(workspaceRoot).slice(0, 4) : []

  if (!workspaceRoot) return null
  const anchor = lastSession?.anchor
  const anchorLabel = anchor?.kind === 'file' || anchor?.kind === 'paper'
    ? writeBasenameFromPath(anchor.path)
    : anchor?.kind === 'whiteboard' ? whiteboards[anchor.boardId]?.title : ''
  const hasPapers = counts.total > 0
  return (
    <nav className="work-home-recent" aria-label={t('workHomeCardsLabel')} data-work-home-cards>
      <h2>{t('workHomeCardsLabel')}</h2>
      {recent.length > 0 && <div className="work-home-documents">
        {recent.map((entry) => <RecentDocument key={JSON.stringify([workspaceRoot, entry.path])}
          root={workspaceRoot} entry={entry} onRemove={() => {
            removeWorkRecentDocument(workspaceRoot, entry.path)
            refreshRecent((revision) => revision + 1)
          }} />)}
      </div>}
      {lastSession ? (
        <HomeRow kind="continue-session" label={t('workHomeContinue')} Icon={MessageSquare}
          title={lastSession.title || anchorLabel || t('workSessionNew')}
          meta={lastSession.updatedAt ? formatRelativeTime(lastSession.updatedAt, language) : ''}
          onClick={() => void openWorkSession(lastSession)} />
      ) : null}
      <HomeRow kind="papers" label={t('workSidebarPapersNav')} Icon={Library}
        title={hasPapers ? t('workHomePapersOpen') : t('workHomePapersFirst')}
        meta={hasPapers ? t('workHomePapersUnread', { count: counts.unread, total: counts.total }) : t('workHomePapersFirstHint')}
        onClick={() => hasPapers ? void openPaperView('library') : void openPaperImport()} />
    </nav>
  )
}
