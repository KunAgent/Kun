import { useEffect, useMemo, useReducer, useRef, useState, type ReactElement, type ReactNode } from 'react'
import { ArrowUpRight, BookOpen, FolderPlus, RefreshCw, Search, X, ZoomOut } from 'lucide-react'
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
import { openPaperSpaceItem, refreshPaperSpace } from '../../paper/paper-space'
import { usePaperSpaceStore } from '../../paper/paper-space-store'
import { useChatStore } from '../../store/chat-store'
import { openPaperView } from '../../write/work-session-actions'
import { useWriteWorkspaceStore } from '../../write/write-workspace-store'
import { useWorkDirectoryActions } from './use-work-directory-actions'
import { WorkPaperActions, WorkSessionPapersPanel } from './WorkSessionPapersPanel'

const actionClass = 'inline-flex min-h-7 min-w-0 items-center justify-center gap-1.5 rounded-lg px-2 text-[12px] font-medium text-ds-muted hover:bg-ds-hover hover:text-ds-ink'
const rowClass = 'flex w-full items-center gap-2.5 rounded-lg px-2 py-2 text-left hover:bg-ds-hover'
const messageClass = 'px-4 py-8 text-center text-[12.5px] leading-6 text-ds-muted'

function ResourceList({ kind, query, onChange, loading, refresh, onOpen, resultCount, children }: {
  kind: 'papers' | 'artifacts'
  query: string
  onChange: (value: string) => void
  loading: boolean
  refresh: () => void
  onOpen: () => void
  resultCount: number | null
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
      <div className="flex shrink-0 items-center gap-1.5 px-3 pb-2 pt-3">
        <div className="flex h-[34px] min-w-0 flex-1 items-center gap-2 rounded-lg border border-ds-border-muted bg-ds-main px-2.5 focus-within:border-accent focus-within:ring-[3px] focus-within:ring-accent-tint/10">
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
        <button type="button" className={actionClass} disabled={loading} title={refreshLabel} aria-label={refreshLabel} onClick={refresh}>
          <RefreshCw size={15} className={loading ? 'animate-spin' : ''} aria-hidden />
        </button>
      </div>
      <div className="flex shrink-0 items-center justify-between gap-1 border-b border-ds-border-muted px-3 pb-1.5 text-[12px] text-ds-muted">
        <span role="status" className="tabular-nums">{count === null
          ? t(papers ? 'paperSpaceRecentlyImported' : 'artifactsSortRecent')
          : t('workSearchResults', { count })}</span>
        <button type="button" className={actionClass} onClick={onOpen}>
          {t(papers ? 'paperNextLibrary' : 'whatsNewArtifactsOpen')}<ArrowUpRight size={14} className="shrink-0" aria-hidden />
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pb-3" aria-busy={loading}>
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
  const items = usePaperSpaceStore((state) => state.items)
  const loading = usePaperSpaceStore((state) => state.loading)
  const failed = usePaperSpaceStore((state) => state.status === 'error' || Object.keys(state.errorsByRoot).length > 0)
  useEffect(() => {
    if (active && !usePaperSpaceStore.getState().loading) void refreshPaperSpace()
  }, [active])

  const visible = useMemo(() => {
    const byEntry = new Map(items.map((item) => [item.entry, item]))
    const matches = filterPaperEntries([...byEntry.keys()], { ...emptyPaperLibraryFilter(), query })
    return sortPaperEntries(matches, PAPER_DEFAULT_SORT).map((entry) => byEntry.get(entry)!)
  }, [items, query])

  return (
    <>
      <ResourceList kind="papers" query={query} onChange={onChange} loading={loading}
        resultCount={!loading && !failed && items.length ? visible.length : null}
        refresh={() => void refreshPaperSpace()} onOpen={() => void openPaperView('library')}>
        {failed ? <p role="status" className="px-2 py-2 text-[12px] text-ds-muted">{t(items.length ? 'paperSpacePartialError' : 'paperSpaceLoadError')}</p> : null}
        {!items.length && !loading && !failed ? <p className={messageClass}>{t('writePaperLibraryEmpty')}</p> : null}
        {visible.map((item) => {
          const { meta } = item.entry
          const details = [meta.authors[0], meta.year, meta.venue].filter(Boolean).join(' · ')
          return (
            <button type="button" key={item.key} title={meta.title} className={rowClass} onClick={() => void openPaperSpaceItem(item)}>
              <BookOpen size={16} className="shrink-0 text-ds-muted" aria-hidden />
              <span className="min-w-0">
                <span className="line-clamp-2 break-words text-[13px] font-medium text-ds-ink">{meta.title}</span>
                {details ? <span className="mt-0.5 block truncate text-[11.5px] text-ds-muted">{details}</span> : null}
              </span>
            </button>
          )
        })}
      </ResourceList>
      <WorkPaperActions />
    </>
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
      {status === 'error' ? <p role="status" className={messageClass}>{t('artifactsError')}</p> : null}
      {status === 'ready' && !items.length ? (
        <div className={messageClass}>
          <p>{t('artifactsWorkEmptyTitle')}</p><p>{t('artifactsWorkEmptyBody')}</p>
        </div>
      ) : null}
      {visible.map((item) => {
        const Icon = ARTIFACT_KIND_ICONS[item.kind]
        const time = formatArtifactTime(item.updatedAt, i18n.resolvedLanguage ?? i18n.language)
        return (
          <button type="button" key={item.id} title={item.path} className={rowClass} onClick={() => open(item)}>
            <span className={`grid h-8 w-8 shrink-0 place-items-center rounded-lg ${LIBRARY_ARTIFACT_KIND_STYLE[item.kind].tile}`}>
              <Icon size={16} aria-hidden />
            </span>
            <span className="min-w-0">
              <span className="block truncate text-[13px] font-medium text-ds-ink">{item.title}</span>
              <span className="mt-0.5 block truncate text-[11.5px] text-ds-muted">{[t(ARTIFACT_KIND_LABEL_KEYS[item.kind]), time].filter(Boolean).join(' · ')}</span>
            </span>
          </button>
        )
      })}
    </ResourceList>
  )
}

export function WorkResourcePanel({ kind, active }: { kind: 'papers' | 'artifacts'; active: boolean }): ReactElement {
  const { t } = useTranslation('common')
  const workspaceRoot = useWriteWorkspaceStore((state) => state.workspaceRoot.trim())
  const [tab, setTab] = useState<'session' | 'library'>('session')
  const [paperQuery, setPaperQuery] = useState('')
  const [artifactQuery, setArtifactQuery] = useState('')
  const tabs = [['session', t('conversationBoardCurrent')], ['library', t('writePaperModeLibraryView')]] as const

  return (
    <div data-work-resource-panel={kind} hidden={!active} className="ds-no-drag h-full min-h-0 min-w-0 overflow-y-auto">
      <div className="flex h-full min-h-[280px] flex-col">
        {kind === 'papers' ? (
          <>
            <div role="tablist" aria-label={t('workRailPapers')} onKeyDown={selectTabByKey} className="mx-3 mt-3 flex shrink-0 rounded-lg bg-ds-subtle p-0.5">
              {tabs.map(([id, label]) => (
                <button type="button" key={id} role="tab" aria-selected={tab === id} tabIndex={tab === id ? 0 : -1}
                  onClick={() => setTab(id)} className={`min-h-7 min-w-0 flex-1 truncate rounded-md px-2 text-[12px] ${
                    tab === id ? 'bg-ds-main font-medium text-ds-ink shadow-sm' : 'text-ds-muted hover:text-ds-ink'
                  }`}>{label}</button>
              ))}
            </div>
            <WorkSessionPapersPanel hidden={tab !== 'session'} />
            {tab === 'library' ? <PaperLibrary active={active} query={paperQuery} onChange={setPaperQuery} /> : null}
          </>
        ) : workspaceRoot ? (
          <RecentArtifacts key={workspaceRoot} workspaceRoot={workspaceRoot} active={active} query={artifactQuery} onChange={setArtifactQuery} />
        ) : <ChooseSpace />}
      </div>
    </div>
  )
}
