import { useEffect, useLayoutEffect, useRef, useState, type ReactElement } from 'react'
import { ArrowUpRight, BellPlus, History, Loader2, Sparkles } from 'lucide-react'
import { PaperStackMark } from '../PaperStackMark'
import { useTranslation } from 'react-i18next'
import type { PaperSearchHit } from '@shared/paper/paper-search'
import { paperViewOwnsKeyEvent } from './paper-view-keys'
import { usePaperModeStore, type PaperResearchDraft } from '../../../paper/paper-mode-store'
import {
  encodePaperSearchFeed, parseSearchYear, readSearchHistory, readSearchSources, writeSearchSources
} from '../../../paper/paper-search-prefs'
import { clearQuickSearch, MAX_SEARCH_LIMIT, runQuickSearch } from '../../../paper/paper-quick-search'
import { PaperSearchTabs } from './PaperSearchScope'
import { PaperQuickSearchBar } from './PaperQuickSearchBar'
import { PaperHeaderIconButton, PaperViewHeader } from '../PaperViewHeader'
import { PaperScopePill, type PaperResearchScope } from '../research/PaperResearchScopeChips'
import { PaperResearchView } from '../research/PaperResearchView'
import { usePaperStore } from '../../../write/paper/paper-store'
import { useWriteWorkspaceStore } from '../../../write/write-workspace-store'
import { rendererRuntimeClient } from '../../../agent/runtime-client'
import { PaperSearchResults } from './PaperSearchResults'
import layout from './PaperSearchLayout.module.css'

const EXAMPLE_QUERIES = [
  'repository-level code agent',
  'long-context retrieval augmented generation',
  'diffusion model video generation'
]

function scopeFrom(request?: PaperResearchDraft): PaperResearchScope {
  return {
    depth: 'standard', sources: request?.sources ?? readSearchSources(),
    yearFrom: String(request?.yearFrom ?? ''), yearTo: String(request?.yearTo ?? '')
  }
}

/** The query being edited is independent from the scope of the displayed results. */
export function PaperSearchView({ leading }: { leading?: ReactElement }): ReactElement {
  const { t } = useTranslation('common')
  const discover = usePaperModeStore((s) => s.discover)
  const patchDiscover = usePaperModeStore((s) => s.patchDiscover)
  const agentTab = useWriteWorkspaceStore((s) => s.paperResearch.agentTab)
  const setPaperResearch = useWriteWorkspaceStore((s) => s.setPaperResearch)
  const { searchRequest: request, searchResult: result, searchLoading: busy, quickRun } = discover
  const [input, setInput] = useState(discover.searchQuery)
  const [scope, setScope] = useState(() => scopeFrom(request))
  const [invalid, setInvalid] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const stageRef = useRef<HTMLDivElement>(null)
  const from = parseSearchYear(scope.yearFrom)
  const to = parseSearchYear(scope.yearTo)
  const invalidYears = Boolean((scope.yearFrom && !from) || (scope.yearTo && !to) || (from && to && from > to))
  const editing = input.trim() !== request?.query || from !== request?.yearFrom || to !== request?.yearTo ||
    scope.sources.join() !== request?.sources.join() || invalidYears

  useLayoutEffect(() => {
    const stage = stageRef.current
    if (!stage) return
    stage.scrollTop = usePaperModeStore.getState().discover.searchScrollTop ?? 0
    return () => { patchDiscover({ searchScrollTop: stage.scrollTop }) }
  }, [agentTab, patchDiscover])

  useEffect(() => {
    if (agentTab) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || event.isComposing || event.metaKey || event.ctrlKey || event.altKey) return
      if (event.key === 'ArrowDown' && !event.shiftKey && event.target === inputRef.current) {
        const first = stageRef.current?.querySelector<HTMLButtonElement>('[data-paper-detail]')
        if (first) { event.preventDefault(); first.focus() }
        return
      }
      if (event.key !== '/' || !paperViewOwnsKeyEvent(rootRef.current, event)) return
      if (event.target instanceof HTMLElement && event.target.closest('input, textarea, select, [contenteditable="true"]')) return
      event.preventDefault()
      inputRef.current?.focus()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [agentTab])

  // A past search or a library query runs once, including in StrictMode.
  useEffect(() => {
    if (!quickRun || agentTab || usePaperModeStore.getState().discover.quickRun !== quickRun) return
    patchDiscover({ quickRun: null })
    setInput(quickRun.query)
    setScope(scopeFrom(quickRun))
    setInvalid(false)
    writeSearchSources(quickRun.sources)
    if (stageRef.current) stageRef.current.scrollTop = 0
    void runQuickSearch(quickRun)
  }, [quickRun, agentTab, patchDiscover])

  const runSearch = (raw = input): void => {
    const query = raw.trim()
    if (!query || (busy && !editing)) return
    if (invalidYears) { setInvalid(true); return }
    setInput(query)
    setInvalid(false)
    if (stageRef.current) stageRef.current.scrollTop = 0
    void runQuickSearch({ query, sources: scope.sources, yearFrom: from, yearTo: to })
  }

  const changeInput = (value: string): void => {
    setInput(value)
    if (!value) {
      setInvalid(false)
      clearQuickSearch()
      if (stageRef.current) stageRef.current.scrollTop = 0
    }
  }

  const handOffToAgent = (seeds: readonly PaperSearchHit[] = []): void => {
    const draft = seeds.length && request ? request : { query: input.trim(), sources: scope.sources, yearFrom: from, yearTo: to }
    const seedLines = seeds.map((hit) => `- ${hit.title}${hit.arxivId ? ` (arXiv:${hit.arxivId})` : hit.doi ? ` (doi:${hit.doi})` : ''}`)
    const query = [draft.query, seedLines.length ? `\n${t('paperSearchSeedPrompt')}\n${seedLines.join('\n')}` : '']
      .filter(Boolean).join('\n')
    patchDiscover({ researchDraft: { query, sources: draft.sources, yearFrom: draft.yearFrom, yearTo: draft.yearTo } })
    setPaperResearch({ agentTab: true, sessionId: null })
  }

  const subscribeSearch = (): void => {
    if (!request) return
    const { query, sources, yearFrom, yearTo } = request
    const feeds = useWriteWorkspaceStore.getState().paperMode.discover.feeds
    const url = encodePaperSearchFeed({ query, sources, yearFrom, yearTo })
    if (feeds.some((feed) => feed.url === url)) {
      usePaperStore.getState().setNotice({ tone: 'info', message: t('writePaperSearchSubscribedAlready') })
      return
    }
    const next = [...feeds, { id: `feed-${Date.now().toString(36)}`, url, title: query }]
    useWriteWorkspaceStore.setState((s) => ({
      paperMode: { ...s.paperMode, discover: { ...s.paperMode.discover, feeds: next } }
    }))
    void rendererRuntimeClient.setSettings({ write: { paperMode: { discover: { feeds: next } } } })
      .then(() => usePaperStore.getState().setNotice({ tone: 'info', message: t('writePaperSearchSubscribed') }))
      .catch((error: unknown) => {
        useWriteWorkspaceStore.setState((s) => ({ paperMode: { ...s.paperMode, discover: {
          ...s.paperMode.discover, feeds: s.paperMode.discover.feeds.filter((feed) => feed.id !== next.at(-1)?.id)
        } } }))
        usePaperStore.getState().setNotice({ tone: 'error', message: t('writePaperErrorGeneric', { message: String(error) }) })
      })
  }

  const setTab = (next: 'direct' | 'agent'): void => {
    if (next === 'agent' && input.trim() && !discover.researchDraft) { handOffToAgent(); return }
    setPaperResearch({ agentTab: next === 'agent' })
  }
  if (agentTab) return <PaperResearchView leading={leading} onShowDirect={() => setTab('direct')} />

  const history = request ? [] : readSearchHistory().slice(0, 5)
  const allFailed = result?.sources.length && result.sources.every((source) => source.error)
  const canExpand = request && request.limit < MAX_SEARCH_LIMIT && result?.sources.some((source) => source.count >= request.limit)
  const headerActions = result && request ? (
    <>
      <PaperHeaderIconButton label={t('writePaperSearchSubscribe')} onClick={subscribeSearch}>
        <BellPlus className="h-4 w-4" strokeWidth={1.8} />
      </PaperHeaderIconButton>
      <button type="button" onClick={() => handOffToAgent()} title={t('writePaperSearchAgentHint')}
        className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-[12px] text-ds-muted transition hover:bg-ds-hover hover:text-ds-ink">
        <Sparkles className="h-3.5 w-3.5 text-[var(--ds-accent)]" strokeWidth={1.9} />
        {t('paperResearchHandOff')}
      </button>
    </>
  ) : null

  return (
    <div ref={rootRef} className={layout.surface} data-paper-search="direct">
      <PaperViewHeader leading={leading} title={t('workSidebarDiscover')} actions={headerActions} />
      <div className={layout.body} data-rail="closed">
        <div className={layout.stage} ref={stageRef}>
          <div className={layout.page} data-start={!request}>
            {!request ? <div className={layout.intro}>
              <PaperStackMark search />
              <h1>{t('paperQuickSearchTitle')}</h1>
              <p>{t('paperQuickSearchSub')}</p>
            </div> : null}
            <PaperSearchTabs tab="direct" onChange={setTab} />
            <div className="mt-1.5">
              <PaperQuickSearchBar value={input} onChange={changeInput} onSubmit={() => runSearch()}
                busy={busy && !editing} size={request ? 'compact' : 'hero'} inputRef={inputRef}
                scope={<PaperScopePill scope={scope} showDepth={false} onChange={(next) => {
                  setScope(next)
                  setInvalid(false)
                  if (scope.sources !== next.sources) writeSearchSources(next.sources)
                }} />} />
            </div>
            {invalid ? <p role="alert" className="mt-2 text-[12px] text-amber-700 dark:text-amber-300">{t('paperInvalidYears')}</p> : null}
            {request && editing ? <p className="mt-2 break-words text-[12px] text-ds-muted">{t('paperSubmittedSearch', { query: request.query })}</p> : null}
            {discover.searchError ? <p role="alert" className="mt-4 break-words rounded-md bg-red-50 px-3 py-2 text-[12px] text-red-700 dark:bg-red-950 dark:text-red-200">
              {discover.searchError}
            </p> : null}
            {!busy && request && (discover.searchError || allFailed) ? (
              <button type="button" className="papers-button mt-2" onClick={() => void runQuickSearch(request, { retry: true })}>{t('paperWorkspaceRetry')}</button>
            ) : null}
            {busy && request ? <div role="status" className="flex items-center justify-center gap-2 py-4 text-[12.5px] text-ds-faint">
              <Loader2 className="h-4 w-4 motion-safe:animate-spin" />
              {t('writePaperSearchSearching', { count: request.sources.length })}
            </div> : null}
            {result && request ? <>
              <PaperSearchResults result={result} topic={request.query} onSeedAgent={handOffToAgent}
                onRetrySource={(source) => void runQuickSearch(request, { source })} t={t} />
              {canExpand ? <div className="mt-4 text-center">
                <button type="button" className="papers-button" disabled={busy} onClick={() => void runQuickSearch(request, { more: true })}>
                  {t('paperSearchMore', { count: MAX_SEARCH_LIMIT })}
                </button>
              </div> : null}
            </> : null}
            {!request ? <>
              <div className={layout.examples}>
                {EXAMPLE_QUERIES.map((example) => (
                  <button key={example} type="button" onClick={() => runSearch(example)}>
                    {example}<ArrowUpRight size={14} />
                  </button>
                ))}
              </div>
              {history.length ? <div className={layout.history}>
                <h2 className="mb-1 flex items-center gap-1.5 px-2 text-[12px] font-medium text-ds-muted"><History size={13} />{t('writePaperSearchHistory')}</h2>
                {history.map((entry) => <button type="button" key={entry.query} className="flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-left text-[13px] text-ds-ink hover:bg-ds-hover"
                  onClick={() => patchDiscover({ quickRun: { query: entry.query, sources: entry.sources?.length ? entry.sources : readSearchSources(), yearFrom: entry.yearFrom, yearTo: entry.yearTo } })}>
                  <span className="min-w-0 flex-1 truncate" title={entry.query}>{entry.query}</span>
                  <span className="text-[12px] text-ds-muted">{entry.sources?.length ? t('paperResearchSourcesCount', { count: entry.sources.length }) : ''}</span>
                  <span className="text-[11px] text-ds-faint">{entry.yearFrom || entry.yearTo ? `${entry.yearFrom ?? '…'}–${entry.yearTo ?? '…'}` : ''}</span>
                </button>)}
              </div> : null}
            </> : null}
          </div>
        </div>
      </div>
    </div>
  )
}
