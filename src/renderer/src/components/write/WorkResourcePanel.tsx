import { useEffect, useMemo, useReducer, useRef, useState, type ReactElement, type ReactNode } from 'react'
import { ArrowUpRight, BookOpen, FolderPlus, RefreshCw, Search, Shapes, X, ZoomOut } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { ARTIFACT_KIND_ICONS } from '../../artifacts/ArtifactCard'
import { openWhiteboard } from '../../artifacts/artifact-actions'
import { scanArtifactLibrary } from '../../artifacts/artifact-index'
import { openArtifactsPage, useArtifactLibraryStore } from '../../artifacts/artifact-library-store'
import { LIBRARY_ARTIFACT_KIND_STYLE, type LibraryArtifact } from '../../artifacts/artifact-types'
import { ARTIFACT_KIND_LABEL_KEYS, filterArtifacts, formatArtifactTime } from '../../artifacts/artifact-view-model'
import { selectTabByKey } from '../../lib/tab-list-navigation'
import { filterPaperEntries, sortPaperEntries } from '../../paper/paper-library-filter'
import { emptyPaperLibraryFilter, PAPER_DEFAULT_SORT } from '../../paper/paper-mode-store'
import { buildResearchPool } from '../../paper/paper-research-pool'
import { openPaperSpaceItem, refreshPaperSpace } from '../../paper/paper-space'
import { usePaperSpaceStore } from '../../paper/paper-space-store'
import { useChatStore } from '../../store/chat-store'
import { openPaperView } from '../../write/work-session-actions'
import { useWriteWorkspaceStore } from '../../write/write-workspace-store'
import { useWorkDirectoryActions } from './use-work-directory-actions'
import { WorkFileName } from './WorkFileName'
import { PaperEmptyState, WorkPaperActions, WorkSessionPapersPanel } from './WorkSessionPapersPanel'

const actionClass = 'inline-flex min-h-7 min-w-0 items-center justify-center gap-1.5 rounded-lg px-2 text-[12px] font-medium text-ds-muted hover:bg-ds-hover hover:text-ds-ink'
const rowClass = 'flex w-full items-start gap-2.5 rounded-lg px-2 py-2 text-left hover:bg-ds-hover'
const tileClass = 'grid h-8 w-8 shrink-0 place-items-center rounded-lg'
const messageClass = 'px-4 py-8 text-center text-[12.5px] leading-6 text-ds-muted'

function ResourceList({ kind, query, onChange, loading, refresh, onOpen, resultCount, sortControl, children }: {
  kind: 'papers' | 'artifacts'
  query: string
  onChange: (value: string) => void
  loading: boolean
  refresh: () => void
  onOpen: () => void
  resultCount: number | null
  sortControl?: ReactNode
  children: ReactNode
}): ReactElement {
  const { t } = useTranslation('common')
  const input = useRef<HTMLInputElement>(null)
  const papers = kind === 'papers'
  const label = t(papers ? 'paperWorkspaceSearchPapers' : 'artifactsSearch')
  const refreshLabel = t(papers ? 'writePaperRefreshUnits' : 'artifactsRefresh')
  const count = query.trim() ? resultCount : null
  const clear = (): void => {
    onChange('')
    input.current?.focus()
  }
  return (
    <>
      <div className="shrink-0 px-3 pt-2.5">
        <div className="flex h-8 items-center gap-2 rounded-lg bg-ds-subtle px-2.5 focus-within:ring-2 focus-within:ring-accent-tint/30">
          <Search size={15} className="shrink-0 text-ds-muted" aria-hidden />
          <input ref={input} className="min-w-0 flex-1 bg-transparent text-[12.5px] text-ds-ink outline-none placeholder:text-ds-faint"
            aria-label={label} placeholder={label} value={query} onChange={(event) => onChange(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== 'Escape' || event.defaultPrevented || event.repeat) return
              if (event.nativeEvent.isComposing || event.keyCode === 229) {
                // Let the IME cancel composition without sending Escape to the rail.
                event.stopPropagation()
                return
              }
              if (!query) return
              event.preventDefault()
              clear()
            }} />
          {query ? <button type="button" aria-label={t('workClearSearch')} onClick={clear} className="-mr-1 rounded p-1 text-ds-muted hover:text-ds-ink">
            <X size={15} aria-hidden />
          </button> : null}
        </div>
      </div>
      <div className="flex h-9 shrink-0 items-center gap-0.5 pl-3 pr-2 text-[12px] text-ds-muted">
        {count === null && sortControl ? sortControl : <span role="status" className="min-w-0 flex-1 truncate tabular-nums">{count === null
          ? t(papers ? 'paperSpaceRecentlyImported' : 'artifactsSortRecent')
          : t('workSearchResults', { count })}</span>}
        <button type="button" className={actionClass} onClick={onOpen}>
          {t(papers ? 'paperNextLibrary' : 'whatsNewArtifactsOpen')} <ArrowUpRight size={14} className="shrink-0" aria-hidden />
        </button>
        <button type="button" className={`${actionClass} w-7 !px-0`} disabled={loading} title={refreshLabel} aria-label={refreshLabel} onClick={refresh}>
          <RefreshCw size={14} className={loading ? 'animate-spin' : ''} aria-hidden />
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-1 pb-3" aria-busy={loading}>
        {count === 0 ? (
          <div className="px-2 pt-[clamp(24px,10vh,85px)] text-center">
            <ZoomOut size={38} strokeWidth={1.3} className="mx-auto text-ds-faint" aria-hidden />
            <h3 className="mt-3.5 text-sm font-semibold text-ds-ink">{t(papers ? 'paperSpaceNoResults' : 'workArtifactNoMatch')}</h3>
            <p className="mt-2 text-[12.5px] text-ds-muted">{t('workSearchNoMatchHint')}</p>
            <button type="button" onClick={clear} className="mt-4 inline-flex min-h-[31px] items-center gap-2 rounded-lg bg-accent-soft px-3 text-[12px] font-medium text-accent hover:bg-accent-tint/20">
              {t('workClearSearch')}
              <kbd aria-hidden className="rounded border border-ds-border-muted bg-ds-main px-1 font-sans text-[11px] text-ds-muted">Esc</kbd>
            </button>
          </div>
        ) : children}
      </div>
    </>
  )
}

function PaperLibrary({ active, query, onChange }: { active: boolean; query: string; onChange: (value: string) => void }): ReactElement {
  const { t } = useTranslation('common')
  const [recent, setRecent] = useState(false)
  const items = usePaperSpaceStore((state) => state.items)
  const loading = usePaperSpaceStore((state) => state.loading)
  const failed = usePaperSpaceStore((state) => state.status === 'error' || Object.keys(state.errorsByRoot).length > 0)
  useEffect(() => {
    if (active && !usePaperSpaceStore.getState().loading) void refreshPaperSpace()
  }, [active])

  const visible = useMemo(() => {
    const byEntry = new Map(items.map((item) => [item.entry, item]))
    const matches = filterPaperEntries([...byEntry.keys()], { ...emptyPaperLibraryFilter(), query })
    return sortPaperEntries(matches, recent ? { key: 'lastOpenedAt', dir: 'desc' } : PAPER_DEFAULT_SORT).map((entry) => byEntry.get(entry)!)
  }, [items, query, recent])

  const empty = !items.length && !loading && !failed
  return (
    <>
      <ResourceList kind="papers" query={query} onChange={onChange} loading={loading}
        sortControl={items.length > 0 && <select className="min-w-0 flex-1 cursor-pointer truncate bg-transparent text-xs text-ds-muted"
          aria-label={t('paperResearchPoolSort')} value={recent ? 'read' : 'import'} onChange={(event) => setRecent(event.target.value === 'read')}>
          <option value="import">{t('paperSpaceRecentlyImported')}</option>
          <option value="read">{t('paperSpaceRecentlyRead')}</option>
        </select>}
        resultCount={!loading && !failed && items.length ? visible.length : null}
        refresh={() => void refreshPaperSpace()} onOpen={() => void openPaperView('library')}>
        {failed && items.length ? <p role="status" className="px-2 py-2 text-[12px] text-ds-muted">{t('paperSpacePartialError')}</p> : null}
        {failed && !items.length ? <LoadFailed message={t('paperSpaceLoadError')} onRetry={() => void refreshPaperSpace()} /> : null}
        {empty ? <PaperEmptyState title={t('writePaperLibraryEmpty')} /> : null}
        {visible.map((item) => {
          const { meta, lastPage, pageCount } = item.entry
          const details = [meta.authors[0], meta.year, meta.venue].filter(Boolean).join(' · ')
          return (
            <button type="button" key={item.key} title={meta.title} className={rowClass} onClick={() => void openPaperSpaceItem(item)}>
              <span className={`${tileClass} bg-ds-subtle text-ds-muted`}><BookOpen size={16} aria-hidden /></span>
              <span className="min-w-0 flex-1">
                <span className="line-clamp-2 break-words text-[13px] font-medium text-ds-ink">{meta.title}</span>
                {details ? <span className="mt-0.5 block truncate text-[11.5px] text-ds-muted">{details}</span> : null}
                {lastPage && lastPage > 0 ? <span className="mt-1 flex flex-wrap items-center gap-2 text-[11px] tabular-nums text-accent">
                  {pageCount ? t('writePaperInfoProgress', { page: lastPage, total: pageCount }) : t('writePdfPageLabel', { page: lastPage })}
                  {pageCount && pageCount >= lastPage ? <span className="h-1 w-16 overflow-hidden rounded-full bg-ds-subtle" aria-hidden>
                    <span className="block h-full rounded-full bg-accent" style={{ width: `${lastPage / pageCount * 100}%` }} />
                  </span> : null}
                </span> : null}
              </span>
            </button>
          )
        })}
      </ResourceList>
      {empty ? null : <WorkPaperActions />}
    </>
  )
}

function LoadFailed({ message, onRetry }: { message: string; onRetry: () => void }): ReactElement {
  const { t } = useTranslation('common')
  return (
    <div role="status" className={messageClass}>
      <p>{message}</p>
      <button type="button" className={`${actionClass} mt-1 !text-accent`} onClick={onRetry}>{t('workSessionRetry')}</button>
    </div>
  )
}

function ChooseSpace(): ReactElement {
  const { t } = useTranslation('common')
  const { pickWriteWorkspace } = useWorkDirectoryActions()
  return (
    <div className={messageClass}>
      <p>{t('artifactsWorkNoSpace')}</p>
      <button type="button" className={actionClass} onClick={() => void pickWriteWorkspace()}>
        <FolderPlus size={14} aria-hidden />{t('workSpaceAdd')}
      </button>
    </div>
  )
}

function RecentArtifacts({ active, workspaceRoot, query, onChange }: {
  active: boolean
  workspaceRoot: string
  query: string
  onChange: (value: string) => void
}): ReactElement {
  const { t, i18n } = useTranslation('common')
  const [items, setItems] = useState<LibraryArtifact[]>([])
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  const [revision, refresh] = useReducer((value: number) => value + 1, 0)

  // Keep the full library's Code/Work scope untouched until the user navigates there.
  useEffect(() => {
    if (!active) return
    const api = window.kunGui
    if (!api?.listWorkspaceDirectory || !api?.readWorkspaceFile) {
      setStatus('error')
      return
    }
    let cancelled = false
    setStatus('loading')
    void scanArtifactLibrary(api, [workspaceRoot]).then((result) => {
      if (cancelled) return
      setItems(result)
      setStatus('ready')
    }, () => { if (!cancelled) setStatus('error') })
    return () => { cancelled = true }
  }, [active, workspaceRoot, revision])
  useEffect(() => {
    if (!active) return
    return useChatStore.subscribe((state, previous) => {
      if (previous.busy && !state.busy) refresh()
    })
  }, [active])

  const visible = useMemo(() => {
    const matches = filterArtifacts(items, { kind: 'all', project: workspaceRoot, query, sort: 'recent' })
    return query.trim() ? matches : matches.slice(0, 20)
  }, [items, query, workspaceRoot])
  const open = (item?: LibraryArtifact): void => {
    if (item?.kind === 'board') {
      void openWhiteboard(item)
      return
    }
    openArtifactsPage({ from: 'work', workRoot: workspaceRoot })
    if (item) useArtifactLibraryStore.getState().openArtifact(item.id)
  }

  return (
    <ResourceList kind="artifacts" query={query} onChange={onChange} loading={status === 'loading'}
      resultCount={status === 'ready' && items.length ? visible.length : null} refresh={refresh} onOpen={() => open()}>
      {status === 'error' ? <LoadFailed message={t('artifactsError')} onRetry={refresh} /> : null}
      {status === 'ready' && !items.length ? (
        <div className="px-5 pt-[clamp(24px,10vh,73px)] text-center">
          <Shapes size={34} strokeWidth={1.3} className="mx-auto text-ds-faint" aria-hidden />
          <h3 className="mt-3 text-[14px] font-semibold text-ds-ink">{t('artifactsWorkEmptyTitle')}</h3>
          <p className="mx-auto mt-1.5 max-w-[18rem] text-balance text-[12.5px] leading-[1.75] text-ds-muted">{t('artifactsWorkEmptyBody')}</p>
        </div>
      ) : null}
      {visible.map((item) => {
        const Icon = ARTIFACT_KIND_ICONS[item.kind]
        const time = formatArtifactTime(item.updatedAt, i18n.resolvedLanguage ?? i18n.language)
        return (
          <button type="button" key={item.id} title={item.path} className={rowClass} onClick={() => open(item)}>
            <span className={`${tileClass} ${LIBRARY_ARTIFACT_KIND_STYLE[item.kind].tile}`}>
              <Icon size={16} aria-hidden />
            </span>
            <span className="min-w-0 flex-1">
              <span className="flex text-[13px] font-medium text-ds-ink"><WorkFileName name={item.title} /></span>
              <span className="mt-0.5 block truncate text-[11.5px] text-ds-muted">{[t(ARTIFACT_KIND_LABEL_KEYS[item.kind]), time].filter(Boolean).join(' · ')}</span>
            </span>
          </button>
        )
      })}
    </ResourceList>
  )
}

function PapersPanel({ active }: { active: boolean }): ReactElement {
  const { t } = useTranslation('common')
  const [tab, setTab] = useState<'session' | 'library'>('session')
  const [query, setQuery] = useState('')
  const blocks = useChatStore((state) => state.blocks)
  const busy = useChatStore((state) => state.busy)
  const pool = useMemo(() => buildResearchPool(blocks), [blocks])
  const libraryCount = usePaperSpaceStore((state) => state.items.length)
  const tabs = [
    ['session', t('conversationBoardCurrent'), pool.entries.length],
    ['library', t('writePaperModeLibraryView'), libraryCount]
  ] as const
  return (
    <>
      <div role="tablist" aria-label={t('workRailPapers')} onKeyDown={selectTabByKey} className="mx-3 mt-3 flex shrink-0 rounded-[9px] bg-ds-subtle p-0.5">
        {tabs.map(([id, label, count]) => (
          <button type="button" key={id} role="tab" aria-selected={tab === id} tabIndex={tab === id ? 0 : -1}
            onClick={() => setTab(id)} className={`flex min-h-7 min-w-0 flex-1 items-center justify-center gap-1.5 rounded-[7px] px-2 text-[12px] ${
              tab === id ? 'bg-ds-main font-medium text-ds-ink shadow-sm dark:bg-white/[0.12]' : 'text-ds-muted hover:text-ds-ink'
            }`}>
            {id === 'session' && busy && count > 0
              ? <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent" title={t('paperResearchPoolLive')} aria-hidden /> : null}
            <span className="truncate">{label}</span>
            {count > 0 ? <span className="font-normal tabular-nums text-ds-faint">{count}</span> : null}
          </button>
        ))}
      </div>
      <WorkSessionPapersPanel pool={pool} hidden={tab !== 'session'} />
      {tab === 'library' ? <PaperLibrary active={active} query={query} onChange={setQuery} /> : null}
    </>
  )
}

export function WorkResourcePanel({ kind, active }: { kind: 'papers' | 'artifacts'; active: boolean }): ReactElement {
  const workspaceRoot = useWriteWorkspaceStore((state) => state.workspaceRoot.trim())
  const [artifactQuery, setArtifactQuery] = useState('')

  return (
    <div data-work-resource-panel={kind} hidden={!active} className="ds-no-drag h-full min-h-0 min-w-0 overflow-y-auto">
      <div className="flex h-full min-h-[280px] flex-col">
        {kind === 'papers' ? <PapersPanel active={active} /> : workspaceRoot ? (
          <RecentArtifacts key={workspaceRoot} workspaceRoot={workspaceRoot} active={active} query={artifactQuery} onChange={setArtifactQuery} />
        ) : <ChooseSpace />}
      </div>
    </div>
  )
}
