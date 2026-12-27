import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import { paperViewOwnsKeyEvent } from './paper-view-keys'
import { BookOpenText, FileText, GripVertical, Quote, RotateCw, SearchX, SlidersHorizontal } from 'lucide-react'
import type {
  PaperSearchHit,
  PaperSearchResponse,
  PaperSearchSource
} from '@shared/paper/paper-search'
import type { PaperUnitMetaV2 } from '@shared/paper/paper-meta-v2'
import { generatePaperBibtex } from '@shared/paper/paper-bibtex'
import { usePaperModeStore, type PaperResultsView, type PaperSearchFilters } from '../../../paper/paper-mode-store'
import { QUICK_SEARCH_SCOPE } from '../../../paper/paper-quick-search'
import { candidateFromSearchHit, useLibraryIndex } from '../../../paper/paper-import-candidates'
import { startPaperImportDrag, usePaperImportDrag } from '../../../paper/paper-import-drag'
import { findImportItem, usePaperImportJobs } from '../../../paper/paper-import-job'
import type { ImportCandidate } from '../../../paper/paper-import-plan'
import { selectionHas, usePaperImportSelection, usePaperSelectionRecords } from '../../../paper/paper-import-selection'
import { useChatStore } from '../../../store/chat-store'
import { ExpandableAbstract } from './PaperDiscoverParts'
import { PaperSearchDetailPane } from './PaperSearchDetailPane'
import {
  applyPaperSearchFilters,
  EMPTY_PAPER_SEARCH_FILTERS,
  PaperSearchFilterBar,
  PaperSearchSelectionBar
} from './PaperSearchFilters'
import { PaperImportStatus } from '../import/PaperImportStatus'
import { PaperQuickActions } from '../PaperQuickActions'
import layout from './PaperSearchLayout.module.css'
import styles from './PaperSearchResults.module.css'
import { PaperTitleText } from '../PaperTitleText'
import { PaperCheck } from '../import/PaperPickRow'

type Translate = (key: string, opts?: Record<string, unknown>) => string
type SortKey = PaperResultsView['sort']
const DEFAULT_VIEW: PaperResultsView = {
  sort: 'relevance', filters: EMPTY_PAPER_SEARCH_FILTERS, showFilters: false, detailKey: null, abstracts: false
}

function updateView(patch: Partial<PaperResultsView>): void {
  const { discover, patchDiscover } = usePaperModeStore.getState()
  patchDiscover({ resultsView: { ...(discover.resultsView ?? DEFAULT_VIEW), ...patch } })
}

const SORTS: SortKey[] = ['relevance', 'citations', 'year']

function sortHits(hits: PaperSearchHit[], key: SortKey): PaperSearchHit[] {
  if (key === 'relevance') return hits
  const value = (hit: PaperSearchHit): number => (key === 'citations' ? hit.citations ?? -1 : hit.year ?? 0)
  return [...hits].sort((a, b) => value(b) - value(a) || b.score - a.score)
}

/** Loose BibTeX projection of a merged hit (plan P5 export). */
function hitToBibtexMeta(hit: PaperSearchHit): PaperUnitMetaV2 {
  return {
    version: 2,
    slug: hit.key,
    title: hit.title,
    authors: hit.authors,
    abstract: hit.abstract,
    year: hit.year !== undefined ? String(hit.year) : undefined,
    venue: hit.venue,
    doi: hit.doi,
    arxivId: hit.arxivId,
    pdfUrl: hit.pdfUrl,
    sourceUrl: hit.url,
    importedAt: ''
  }
}

/** Line the assistant composer gets for a picked hit (plan P5 send). */
function hitSendText(hit: PaperSearchHit): string {
  const ids = [
    hit.arxivId ? `arXiv:${hit.arxivId}` : '',
    hit.doi ? `doi:${hit.doi}` : '',
    !hit.arxivId && !hit.doi && hit.url ? `url:${hit.url}` : ''
  ].filter(Boolean).join(' ')
  return `- ${hit.title}${ids ? ` (${ids})` : ''}${hit.year ? `, ${hit.year}` : ''}`
}

function openExternal(url: string): void {
  void window.kunGui?.openExternal?.(url)
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  return Boolean(target.closest('input, textarea, select, [contenteditable="true"]'))
}

export function PaperSearchResults({
  result,
  topic,
  onRetrySource,
  onSeedAgent,
  t
}: {
  result: PaperSearchResponse
  /** Search text; names the default import folder. */
  topic: string
  /** Re-run just one failed source and merge its hits back (plan P5 errors). */
  onRetrySource: (source: PaperSearchSource) => void
  /** Hand the selected hits to a new Agent research as seed papers. */
  onSeedAgent: (hits: PaperSearchHit[]) => void
  t: Translate
}): ReactElement {
  const composer = usePaperModeStore((s) => s.composerBridge)
  const index = useLibraryIndex()
  const records = usePaperSelectionRecords(QUICK_SEARCH_SCOPE)
  const job = usePaperImportJobs((s) => s.jobs[QUICK_SEARCH_SCOPE])
  const { filters, sort, detailKey, showFilters, abstracts } = usePaperModeStore((s) => s.discover.resultsView ?? DEFAULT_VIEW)
  const setFilters = (next: PaperSearchFilters): void => updateView({ filters: next, detailKey: null, focusKey: undefined })
  const filterId = useId()
  const activeFilters = Number(filters.hasPdf) + Number(filters.onlinePdf) + Number(filters.venueOnly) + Number(filters.minCitations > 0) + filters.sources.length
  const [copied, setCopied] = useState(false)
  const returnFocus = useRef<HTMLButtonElement | null>(null)
  const listRef = useRef<HTMLDivElement | null>(null)
  const [focusPanel, setFocusPanel] = useState(false)
  const candidates = useMemo(
    () => new Map(result.hits.map((hit) => [hit.key, candidateFromSearchHit(hit, index)])),
    [result.hits, index]
  )
  const hits = useMemo(
    () => sortHits(applyPaperSearchFilters(result.hits, filters, candidates), sort),
    [result.hits, filters, sort, candidates]
  )
  const sourcesAvailable = useMemo(
    () => [...new Set(result.sources.map((report) => report.source))],
    [result.sources]
  )
  const allFailed = result.sources.length > 0 && result.sources.every((report) => report.error)
  const failedSources = result.sources.filter((report) => report.error)

  // Restore a row, not a transient DOM node, when the reader or research tab closes.
  useLayoutEffect(() => {
    const focusKey = usePaperModeStore.getState().discover.resultsView?.focusKey
    if (!focusKey) return
    const row = Array.from(listRef.current?.querySelectorAll<HTMLElement>('[data-hit-key]') ?? [])
      .find((node) => node.dataset.hitKey === focusKey)
    row?.querySelector<HTMLButtonElement>('[data-paper-detail]')?.focus({ preventScroll: true })
  }, [])

  const detailHit = hits.find((hit) => hit.key === detailKey) ?? null
  const candidateOf = (hit: PaperSearchHit): ImportCandidate => candidates.get(hit.key) ?? candidateFromSearchHit(hit, index)
  const selectedHits = hits.filter((hit) => selectionHas(records, candidateOf(hit).keys))
  const selectedCandidates = selectedHits.map(candidateOf)
  const locked = job?.running === true

  const closeDetail = useCallback((): void => {
    returnFocus.current = listRef.current?.querySelector('[data-paper-detail][aria-expanded="true"]') ?? null
    updateView({ detailKey: null })
  }, [])

  // The detail pane is above the list on narrow surfaces. Wait for its removal
  // before scrolling, otherwise the returning title can end up off screen.
  useLayoutEffect(() => {
    if (detailKey || !returnFocus.current) return
    returnFocus.current.focus({ preventScroll: true })
    returnFocus.current.scrollIntoView?.({ block: 'nearest' })
    returnFocus.current = null
  }, [detailKey])

  const toggle = useCallback((hit: PaperSearchHit): void => {
    const candidate = candidates.get(hit.key)
    if (candidate && !locked) usePaperImportSelection.getState().toggle(QUICK_SEARCH_SCOPE, candidate.keys)
  }, [candidates, locked])

  const allState = selectedHits.length === 0 ? 'off' : selectedHits.length === hits.length ? 'on' : 'some'
  const toggleAll = (): void =>
    usePaperImportSelection.getState().setMany(
      QUICK_SEARCH_SCOPE,
      hits.map((hit) => candidateOf(hit).keys),
      allState !== 'on'
    )

  const copyBibtex = useCallback(async (): Promise<void> => {
    const text = generatePaperBibtex(selectedHits.map(hitToBibtexMeta))
    if (!text) return
    await navigator.clipboard.writeText(text)
    setCopied(true)
    setTimeout(() => setCopied(false), 1600)
  }, [selectedHits])

  const sendToAssistant = useCallback((): void => {
    if (!composer?.setInput || !selectedHits.length) return
    composer.setInput(
      [t('writePaperReportTitle'), '', ...selectedHits.map(hitSendText)].join('\n')
    )
  }, [composer, selectedHits, t])

  // Move real focus so native Enter/Space still activate the intended button.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || event.isComposing || isEditableTarget(event.target) || !hits.length) return
      if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
      if (!paperViewOwnsKeyEvent(listRef.current, event)) return
      if (event.key === 'Escape' && detailKey) {
        event.preventDefault()
        closeDetail()
        return
      }
      const target = event.target instanceof Element ? event.target : null
      const inDetail = Boolean(target?.closest('aside'))
      if (inDetail && event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
      const row = target?.closest<HTMLElement>('[data-hit-index]')
      const index = inDetail ? hits.findIndex((hit) => hit.key === detailKey) : Number(row?.dataset.hitIndex ?? -1)
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault()
        const next = Math.max(0, Math.min(index + (event.key === 'ArrowDown' ? 1 : -1), hits.length - 1))
        const title = listRef.current?.querySelector<HTMLButtonElement>(`[data-hit-index="${next}"] [data-paper-detail]`)
        if (detailKey && hits[next]) {
          setFocusPanel(false)
          updateView({ detailKey: hits[next].key, focusKey: hits[next].key })
        }
        title?.focus({ preventScroll: true })
        title?.scrollIntoView?.({ block: 'nearest' })
      } else if (event.key === 'x' && hits[index]) {
        event.preventDefault()
        if (!event.repeat) toggle(hits[index])
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [hits, detailKey, toggle, closeDetail])

  return (
    <div className={styles.root} ref={listRef} onFocusCapture={(event) => {
      const key = event.target.closest<HTMLElement>('[data-hit-key]')?.dataset.hitKey
      if (key && key !== usePaperModeStore.getState().discover.resultsView?.focusKey) updateView({ focusKey: key })
    }}>
      <div className={styles.toolbar}>
        {hits.length ? (
          <PaperCheck state={allState} disabled={locked} onToggle={toggleAll} label={t('writePaperSearchSelectAll')} />
        ) : null}
        <span className={styles.total} role="status">
          {t('writePaperSearchResultCount', { count: hits.length })}
          {hits.length !== result.hits.length
            ? ` ${t('writePaperSearchResultFiltered', { count: result.hits.length })}`
            : ''}
        </span>
        <button type="button" className={styles.density} aria-pressed={abstracts} onClick={() => updateView({ abstracts: !abstracts })}>
          {t(abstracts ? 'paperSearchCompact' : 'paperSearchAbstracts')}
        </button>
        <button type="button" className={styles.refine} aria-controls={filterId} aria-expanded={showFilters}
          onClick={() => updateView({ showFilters: !showFilters })}>
          <SlidersHorizontal size={15} />{t('mobileWorkPaperFilterSort')}
          {activeFilters ? <span>{activeFilters}</span> : null}
        </button>
      </div>
      <div id={filterId} className={styles.filters} hidden={!showFilters}>
        <div className={styles.sorts} role="group" aria-label={t('paperSpaceSort')}>
          {SORTS.map((key) => (
            <button key={key} type="button" aria-pressed={sort === key} onClick={() => updateView({ sort: key })}>
              {t(`writePaperSearchSort_${key}`)}
            </button>
          ))}
        </div>
        <PaperSearchFilterBar result={result} filters={filters} onFilters={setFilters}
          sourcesAvailable={sourcesAvailable} onRetrySource={onRetrySource} t={t} />
      </div>
      {(activeFilters || sort !== 'relevance') && !showFilters ? <div className={styles.applied}>
        {sort !== 'relevance' ? <span>{t(`writePaperSearchSort_${sort}`)}</span> : null}
        {filters.onlinePdf ? <span>{t('paperSearchOnlinePdf')}</span> : null}
        {filters.hasPdf ? <span>{t('writePaperSearchFilterHasPdf')}</span> : null}
        {filters.venueOnly ? <span>{t('writePaperSearchFilterVenue')}</span> : null}
        {filters.minCitations ? <span>{t('writePaperSearchFilterMinCitations')} ≥{filters.minCitations}</span> : null}
        {filters.sources.map((source) => <span key={source}>{t(`writePaperSearchSource_${source}`)}</span>)}
        {activeFilters ? <button type="button" onClick={() => setFilters(EMPTY_PAPER_SEARCH_FILTERS)}>{t('paperSpaceClearFilters')}</button> : null}
      </div> : null}

      {allFailed ? (
        <p className="mb-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[12px] text-amber-800 dark:border-amber-900/50 dark:bg-amber-950/40 dark:text-amber-200">
          {t('writePaperSearchAllFailed')}{' '}
          <button
            type="button"
            onClick={() => useChatStore.getState().openSettings('general')}
            className="font-medium underline underline-offset-2 hover:text-amber-900"
          >
            {t('writePaperSearchProxyHintLink')}
          </button>
        </p>
      ) : null}

      {!showFilters && failedSources.length ? <div className={styles.failed}>
        {failedSources.map(({ source, error }) => (
          <button type="button" key={source} onClick={() => onRetrySource(source)} title={error}>
            <RotateCw size={14} />{t(`writePaperSearchSource_${source}`)} · {t('paperWorkspaceRetry')}
          </button>
        ))}
      </div> : null}

      <div className={layout.results}>
        {hits.length ? (
          <ul className={styles.list} data-density={abstracts ? 'abstract' : 'compact'}>
            {hits.map((hit, position) => (
              <SearchHitRow
                key={hit.key}
                hit={hit}
                index={position}
                abstracts={abstracts}
                candidate={candidateOf(hit)}
                importState={findImportItem(job, candidateOf(hit).keys)}
                checked={selectionHas(records, candidateOf(hit).keys)}
                locked={locked}
                detailOpen={detailKey === hit.key}
                onToggle={() => toggle(hit)}
                onOpenDetail={() => {
                  if (detailKey === hit.key) { closeDetail(); return }
                  setFocusPanel(true)
                  updateView({ detailKey: hit.key, focusKey: hit.key })
                }}
                dragCandidates={() => (selectedHits.some((chosen) => chosen.key === hit.key) ? selectedCandidates : [candidateOf(hit)])}
                t={t}
              />
            ))}
          </ul>
        ) : !allFailed ? (
          <div className={styles.empty} role="status">
            <SearchX size={32} strokeWidth={1.5} />
            <p>{t('writePaperSearchNoResults')}</p>
            {activeFilters ? <button type="button" className="papers-button" onClick={() => setFilters(EMPTY_PAPER_SEARCH_FILTERS)}>
              {t('paperSpaceClearFilters')}
            </button> : null}
          </div>
        ) : null}
        {detailHit ? <PaperSearchDetailPane key={detailHit.key} hit={detailHit} focusPanel={focusPanel} onClose={closeDetail} /> : null}
      </div>

      {hits.length ? <p className={styles.hint}>{t('writePaperSearchKeyboardHint')}</p> : null}

      {selectedHits.length ? (
        <PaperSearchSelectionBar
          scope={QUICK_SEARCH_SCOPE}
          candidates={selectedCandidates}
          topic={topic}
          copied={copied}
          onClear={() => usePaperImportSelection.getState().clear(QUICK_SEARCH_SCOPE)}
          onCopyBibtex={() => void copyBibtex()}
          onSend={sendToAssistant}
          canSend={Boolean(composer?.setInput)}
          onSeedAgent={() => onSeedAgent(selectedHits)}
          t={t}
        />
      ) : null}
    </div>
  )
}

function LinkChip({ label, url, icon }: { label: string; url: string; icon?: ReactElement }): ReactElement {
  return (
    <a
      href="#"
      onClick={(event) => {
        event.preventDefault()
        openExternal(url)
      }}
      className={styles.link}
    >
      {icon}
      {label}
    </a>
  )
}

function SearchHitRow({
  hit,
  index,
  abstracts,
  candidate,
  importState,
  checked,
  locked,
  detailOpen,
  onToggle,
  onOpenDetail,
  dragCandidates,
  t
}: {
  hit: PaperSearchHit
  index: number
  abstracts: boolean
  candidate: ImportCandidate
  importState: ReturnType<typeof findImportItem>
  checked: boolean
  locked: boolean
  detailOpen: boolean
  onToggle: () => void
  onOpenDetail: () => void
  /** What a drag from this row carries: the selection, or just this paper. */
  dragCandidates: () => readonly ImportCandidate[]
  t: Translate
}): ReactElement {
  const rowRef = useRef<HTMLLIElement | null>(null)
  const authors = hit.authors.slice(0, 6).join(', ')
  const extraAuthors = hit.authors.length - 6
  const meta = [hit.year ? String(hit.year) : '', hit.venue ?? ''].filter(Boolean).join(' · ')
  return (
    <li
      ref={rowRef}
      data-hit-key={hit.key}
      data-hit-index={index}
      data-checked={checked} data-detail={detailOpen}
      className={styles.row}
    >
      <div className={styles.hit}>
        <span
          draggable
          role="presentation"
          title={t('paperSearchDragHint')}
          onDragStart={(event) => {
            if (rowRef.current) event.dataTransfer.setDragImage(rowRef.current, 12, 12)
            startPaperImportDrag(event, dragCandidates(), QUICK_SEARCH_SCOPE)
          }}
          onDragEnd={() => usePaperImportDrag.getState().end()}
          className={styles.grip}
        >
          <GripVertical className="h-3.5 w-3.5" strokeWidth={1.8} />
        </span>
        <span className={styles.check}>
          <PaperCheck
            state={checked ? 'on' : 'off'}
            disabled={locked}
            onToggle={onToggle}
            label={`${t('writePaperSearchSelectHit')}: ${hit.title}`}
          />
        </span>
        <div className="min-w-0 flex-1">
          <button type="button" data-paper-detail aria-expanded={detailOpen} onClick={onOpenDetail} className={styles.title}>
            <PaperTitleText title={hit.title} />
          </button>
          {authors ? <p className={styles.authors} title={hit.authors.join(', ')}>
            {authors}{extraAuthors > 0 ? ` +${extraAuthors}` : ''}
          </p> : null}
          <div className={styles.metadata}>
            {meta ? <span>{meta}</span> : null}
            {typeof hit.citations === 'number' ? <span title={t('writePaperSearchCitations')}><Quote size={12} />{hit.citations}</span> : null}
            {hit.sources.map((source) => <span key={source} className={styles.source}>{t(`writePaperSearchSource_${source}`)}</span>)}
            <PaperImportStatus scope={QUICK_SEARCH_SCOPE} item={importState} owned={candidate.owned} />
          </div>
          {abstracts && hit.abstract ? <ExpandableAbstract text={hit.abstract} /> : null}
          <div className={styles.actions}>
            {abstracts && <div className={styles.links}>
              <button type="button" aria-expanded={detailOpen} onClick={onOpenDetail} className={styles.link}>
                {detailOpen ? t('writePaperDetailClose') : t('writePaperDetailOpen')}
              </button>
              {hit.arxivId ? (
                <LinkChip
                  label={`arXiv ${hit.arxivId}`}
                  url={`https://arxiv.org/abs/${hit.arxivId}`}
                  icon={<BookOpenText className="h-3 w-3" strokeWidth={1.8} />}
                />
              ) : hit.url ? (
                <LinkChip
                  label={t('writePaperVenuePaperPage')}
                  url={hit.url}
                  icon={<BookOpenText className="h-3 w-3" strokeWidth={1.8} />}
                />
              ) : null}
              {hit.doi ? <LinkChip label="DOI" url={`https://doi.org/${hit.doi}`} /> : null}
              {hit.pdfUrl ? (
                <LinkChip label="PDF ↗" url={hit.pdfUrl} icon={<FileText className="h-3 w-3" strokeWidth={1.8} />} />
              ) : null}
            </div>}
            <PaperQuickActions target={candidate} disabled={locked} />
          </div>
        </div>
      </div>
    </li>
  )
}
