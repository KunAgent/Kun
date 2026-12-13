import { useMemo, type ReactElement } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { useTranslation } from 'react-i18next'
import { ChevronRight, FileText, Library, MessageSquare, type LucideIcon } from 'lucide-react'
import { useChatStore } from '../../store/chat-store'
import { formatRelativeTime } from '../../lib/format-relative-time'
import { useWriteWorkspaceStore, writeBasenameFromPath } from '../../write/write-workspace-store'
import { readWriteThreadRegistry } from '../../write/write-thread-registry'
import { workWhiteboardThreadIds } from '../../write/work-whiteboard'
import { buildWorkSessions } from '../../write/work-sessions-model'
import { readWorkRecentDocuments } from '../../write/work-recent-documents'
import { openPaperImport, openPaperView, openWorkSession } from '../../write/work-session-actions'
import { usePaperModeStore } from '../../paper/paper-mode-store'

function HomeRow({ kind, label, Icon, title, meta, onClick }: {
  kind: 'continue-session' | 'recent-document' | 'papers'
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
  const lastDocument = useMemo(() => (workspaceRoot ? readWorkRecentDocuments(workspaceRoot)[0] ?? null : null),
    // The list only changes while documents are open, never on the home.
    [workspaceRoot])

  if (!workspaceRoot) return null
  const anchor = lastSession?.anchor
  const anchorLabel = anchor?.kind === 'file' || anchor?.kind === 'paper'
    ? writeBasenameFromPath(anchor.path)
    : anchor?.kind === 'whiteboard' ? whiteboards[anchor.boardId]?.title : ''
  const hasPapers = counts.total > 0
  return (
    <nav className="work-home-recent" aria-label={t('workHomeCardsLabel')} data-work-home-cards>
      <h2>{t('workHomeCardsLabel')}</h2>
      {lastSession ? (
        <HomeRow kind="continue-session" label={t('workHomeContinue')} Icon={MessageSquare}
          title={lastSession.title || anchorLabel || t('workSessionNew')}
          meta={lastSession.updatedAt ? formatRelativeTime(lastSession.updatedAt, language) : ''}
          onClick={() => void openWorkSession(lastSession)} />
      ) : null}
      {lastDocument ? (
        <HomeRow kind="recent-document" label={t('workHomeRecentDocument')} Icon={FileText}
          title={writeBasenameFromPath(lastDocument.path)}
          meta={formatRelativeTime(new Date(lastDocument.at).toISOString(), language)}
          onClick={() => void useWriteWorkspaceStore.getState().openFile(workspaceRoot, lastDocument.path)} />
      ) : null}
      <HomeRow kind="papers" label={t('workSidebarPapersNav')} Icon={Library}
        title={hasPapers ? t('workHomePapersOpen') : t('workHomePapersFirst')}
        meta={hasPapers ? t('workHomePapersUnread', { count: counts.unread, total: counts.total }) : t('workHomePapersFirstHint')}
        onClick={() => hasPapers ? void openPaperView('library') : void openPaperImport()} />
    </nav>
  )
}
