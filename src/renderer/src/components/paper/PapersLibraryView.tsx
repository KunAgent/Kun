import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState, type DragEvent, type ReactElement } from 'react'
import { FileDown, FileWarning, Globe2, Import, Loader2, Plus, SearchX, Trash2, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { PaperLibrarySortKey } from '@shared/paper/paper-library-types'
import { emptyPaperLibraryFilter, usePaperModeStore } from '../../paper/paper-mode-store'
import { usePaperSpaceStore, type PaperSpaceItem } from '../../paper/paper-space-store'
import { ensurePaperSpace, openPaperSpaceItem, refreshPaperSpace } from '../../paper/paper-space'
import { filterPaperEntries, sortPaperEntries } from '../../paper/paper-library-filter'
import { exportPaperSpaceCitations, trashPaperSpaceItems, updatePaperSpaceItems } from '../../paper/paper-space-library-actions'
import { copyPaperEntryBibtex, downloadMissingPaperPdfs, revealPaperEntry } from '../../paper/paper-library-row-actions'
import { usePaperBatchInterpret } from '../../paper/paper-batch-interpret'
import { usePaperImportDraft } from '../../paper/paper-import-draft'
import { usePaperStore } from '../../write/paper/paper-store'
import { useWriteWorkspaceStore } from '../../write/write-workspace-store'
import { readSearchSources } from '../../paper/paper-search-prefs'
import { hasPdfSource } from '../../paper/paper-quick-actions'
import { LIST_EXIT_CLEAR_CLEANUP_MS, useListExitMotion } from '../sidebar/use-list-exit-motion'
import { PaperRowMenu, type PaperRowMenuAction } from './library/PaperRowMenu'
import { PaperMetaEditDialog } from './library/PaperMetaEditDialog'
import { PaperProjectActions, paperProjectCounts } from './library/PaperProjectActions'
import { PapersLibraryTable } from './library/PapersLibraryTable'
import { statusLabelKey } from './library/PaperLibraryTable'
import { PapersLibraryTools } from './library/PapersLibraryTools'
import { PaperStackMark } from './PaperStackMark'
import { PaperLibraryFeedsMenu } from './library/PaperLibraryFeedsMenu'
import './papers-space.css'
import './library/papers-library.css'

const Comparison = lazy(() => import('./evidence/PaperLibraryComparison').then((mod) => ({ default: mod.PaperLibraryComparison })))

export function PapersLibraryView(): ReactElement {
  const { t } = useTranslation('common')
  const state = usePaperSpaceStore()
  const { items, filter, sort, selection } = state
  const scroller = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const node = scroller.current
    if (!node) return
    node.scrollTop = usePaperSpaceStore.getState().libraryScrollTop
    return () => { usePaperSpaceStore.setState({ libraryScrollTop: node.scrollTop }) }
  }, [])
  const [menu, setMenu] = useState<{ item: PaperSpaceItem; x: number; y: number } | null>(null)
  const [editing, setEditing] = useState<PaperSpaceItem | null>(null)
  const [busy, setBusy] = useState(false)
  const [organizing, setOrganizing] = useState(false)
  const [comparison, setComparison] = useState<{ roots: string[]; selected: PaperSpaceItem[] } | null>(null)
  const [showExport, setShowExport] = useState(false)
  const [dropActive, setDropActive] = useState(false)
  const rowExits = useListExitMotion<PaperSpaceItem>((item) => item.key, LIST_EXIT_CLEAR_CLEANUP_MS)
  const clearRowExits = rowExits.clear
  useEffect(() => { clearRowExits() }, [clearRowExits, filter.query, filter.status, filter.tag, filter.project, filter.researchValue, filter.recent, filter.favoritesOnly, filter.pdf, sort.key, sort.dir])
  const visible = useMemo(() => {
    const byEntry = new Map(items.map((item) => [item.entry, item]))
    return sortPaperEntries(filterPaperEntries(items.map((item) => item.entry), { ...filter, group: '' }), sort)
      .map((entry) => byEntry.get(entry)!)
  }, [items, filter, sort])
  const renderedVisible = rowExits.merge('papers-space', visible)
  const counts = useMemo(() => ({
    '': items.length,
    favorites: items.filter((item) => item.entry.favorite).length,
    unread: items.filter((item) => (item.entry.meta.status ?? 'unread') === 'unread').length,
    reading: items.filter((item) => item.entry.meta.status === 'reading').length,
    read: items.filter((item) => item.entry.meta.status === 'read').length
  }), [items])
  const tags = useMemo(() => [...new Set(items.flatMap((item) => item.entry.meta.tags ?? []))].sort((a, b) => a.localeCompare(b)), [items])
  const selected = visible.filter((item) => selection.has(item.key))
  const projects = useMemo(() => paperProjectCounts(items), [items])
  const roots = [...new Set(items.map((item) => item.libraryRoot))]
  const mixedRoots = selected.some((item) => item.libraryRoot !== selected[0]?.libraryRoot)
  const missing = (selected.length ? selected : visible).filter((item) => !item.entry.hasPdf && hasPdfSource(item))
  const searchOnline = (): void => {
    const query = filter.query.trim()
    useWriteWorkspaceStore.getState().setPaperResearch({ agentTab: false })
    if (query) usePaperModeStore.getState().patchDiscover({ quickRun: { query, sources: readSearchSources() } })
    state.setView('discover:search')
  }
  const errors = Object.entries(state.errorsByRoot)
  const failed = state.status === 'error' || errors.length > 0
  const countKnown = items.length > 0 || (state.loaded && !failed)
  const filtered = Boolean(filter.query || filter.year || filter.source || filter.status || filter.project || filter.researchValue || filter.tag || filter.recent || filter.favoritesOnly || filter.pdf)
  const importReady = state.status === 'ready'

  const run = async (action: () => Promise<void>): Promise<void> => {
    if (busy) return
    setBusy(true)
    try { await action() } catch (error) {
      usePaperStore.getState().setNotice({ tone: 'error', message: t('writePaperErrorGeneric', { message: String(error) }) })
    } finally { setBusy(false) }
  }
  const importing = (): void => usePaperModeStore.getState().setImportDialogOpen(true)
  const interpret = (chosen: PaperSpaceItem[]): void => {
    usePaperBatchInterpret.getState().openDialog(state.workspaceRoot, chosen.map((item) => ({
      workspaceRoot: item.libraryRoot, unitDir: item.entry.unitDir, meta: item.entry.meta
    })))
  }
  const toggleSort = (key: PaperLibrarySortKey): void => state.setSort({
    key, dir: sort.key === key ? sort.dir === 'asc' ? 'desc' : 'asc' : key === 'title' ? 'asc' : 'desc'
  })
  const toggleAll = (): void => {
    const next = new Set(selection)
    const remove = visible.length > 0 && visible.every((item) => next.has(item.key))
    for (const item of visible) { if (remove) next.delete(item.key); else next.add(item.key) }
    state.setSelection(next)
  }
  const download = async (chosen: PaperSpaceItem[]): Promise<void> => {
    for (const root of new Set(chosen.map((item) => item.libraryRoot))) {
      await downloadMissingPaperPdfs(chosen.filter((item) => item.libraryRoot === root).map((item) => item.entry), t, root)
    }
    await refreshPaperSpace()
  }
  const runRemoving = async (chosen: PaperSpaceItem[], leavesList: boolean, action: () => Promise<void>): Promise<void> => {
    const keys = leavesList ? chosen.map((item) => item.key) : []
    for (const key of keys) rowExits.hold(key)
    try {
      await action()
      for (const key of keys) rowExits.commit(key)
    } catch (error) {
      for (const key of keys) rowExits.cancel(key)
      throw error
    }
  }
  const rowAction = async (item: PaperSpaceItem, action: PaperRowMenuAction): Promise<void> => {
    if (typeof action === 'object') {
      const leavesFilter = Boolean(filter.status && filter.status !== action.status)
      return runRemoving([item], leavesFilter, () => updatePaperSpaceItems([item], { status: action.status }, t))
    }
    switch (action) {
      case 'open': await openPaperSpaceItem(item); break
      case 'interpret': interpret([item]); break
      case 'edit': setEditing(item); break
      case 'copy-bibtex': await copyPaperEntryBibtex(item.entry, t, item.libraryRoot); break
      case 'download-pdf': await download([item]); break
      case 'reveal': await revealPaperEntry(item.entry, item.libraryRoot); break
      case 'trash': await runRemoving([item], true, () => trashPaperSpaceItems([item], t)); break
    }
  }
  const onDrop = (event: DragEvent<HTMLDivElement>): void => {
    event.preventDefault()
    setDropActive(false)
    const paths = Array.from(event.dataTransfer.files).map((file) => window.kunGui?.getPathForFile?.(file) ?? '')
      .filter((path) => /\.(pdf|bib)$/i.test(path))
    if (!paths.length) return
    void run(async () => {
      await ensurePaperSpace()
      usePaperImportDraft.getState().queue(paths)
      importing()
    })
  }

  return (
    <div ref={scroller} className={`papers-library ds-no-drag ${dropActive ? 'is-dragging' : ''}`}
      onDragOver={(event) => { if (event.dataTransfer.types.includes('Files')) { event.preventDefault(); setDropActive(true) } }}
      onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropActive(false) }} onDrop={onDrop}>
      <div className="papers-library-content">
        <header className="papers-library-heading">
          <h1>{t('workSidebarLibrary')}<span className="papers-library-count">{countKnown ? t('paperSpaceCount', { count: items.length }) : '—'}</span></h1>
          <div className="papers-library-actions">
            <PaperLibraryFeedsMenu />
            {roots.length > 0 && <button type="button" className="papers-button is-quiet" onClick={() => setComparison({ roots, selected: [] })}>
              {t('paperMatrixTitle')}
            </button>}
            {items.length ? <button type="button" className="papers-button is-quiet" disabled={busy}
              aria-expanded={showExport} onClick={() => setShowExport(!showExport)}>
              <FileDown size={16} />{t('paperSpaceExportCitations')}
            </button> : null}
          </div>
          {items.length || filtered || failed ? <button type="button" className="papers-button is-primary" disabled={!importReady} onClick={importing}>
            <Plus size={17} />{t('writePaperImport')}
          </button> : null}
        </header>
        {showExport && items.length > 0 ? <div role="group" aria-label={t('paperSpaceExportCitations')} className="papers-batch-bar">
          <strong>BibTeX</strong>
          {([['paperExportSelected', selected], ['paperExportVisible', visible], ['paperExportAll', items]] as const).map(([label, rows]) => (
            <button type="button" key={label} className="papers-button" disabled={busy || !rows.length || (label === 'paperExportAll' && (failed || state.loading))}
              onClick={() => { setShowExport(false); void run(() => exportPaperSpaceCitations(rows, t)) }}>
              {t(label)} ({rows.length})
            </button>
          ))}
        </div> : null}
        {items.length || filtered ? <PapersLibraryTools counts={counts} countKnown={countKnown} tags={tags} projects={projects} searchOnline={searchOnline} /> : null}
        {filtered && visible.length ? <div className="papers-filter-summary">
          <span role="status">{filter.recent ? t('paperSpaceRecentlyRead') + ' · ' : ''}{t('writePaperLibraryCount', { shown: visible.length, total: items.length })}</span>
          <button type="button" className="papers-text-button" onClick={() => state.setFilter(emptyPaperLibraryFilter())}>
            <X size={14} />{t('paperSpaceClearFilters')}
          </button>
        </div> : null}
        {selected.length > 0 ? <div className="papers-batch-bar" data-testid="paper-batch-bar"><strong>{t('writePaperSelected', { count: selected.length })}</strong>
          <button type="button" className="papers-button" aria-expanded={organizing} onClick={() => setOrganizing(!organizing)}>{t('paperProjects')}</button>
          {selected.length >= 2 && <button type="button" className="papers-button" disabled={busy || mixedRoots || selected.length > 100}
            onClick={() => setComparison({ roots, selected })}>{t('paperCompare')} ({selected.length})</button>}
          {(mixedRoots || selected.length > 100) && <span role="status">{t('paperCompareLimit')}</span>}
          <button type="button" className="papers-button" disabled={busy} onClick={() => interpret(selected)}>{t('paperBatchAction', { count: selected.length })}</button>
          {(['unread', 'reading', 'read'] as const).map((status) => <button type="button" className="papers-button" disabled={busy} key={status} onClick={() => void run(() => runRemoving(selected, Boolean(filter.status && filter.status !== status), () => updatePaperSpaceItems(selected, { status }, t)))}>{t(statusLabelKey(status))}</button>)}
          <button type="button" className="papers-button" disabled={busy} onClick={() => void run(() => exportPaperSpaceCitations(selected, t))}>{t('paperExportSelected')} ({selected.length})</button>
          <button type="button" className="papers-button is-danger" disabled={busy} onClick={() => void run(() => runRemoving(selected, true, () => trashPaperSpaceItems(selected, t)))}><Trash2 size={14} />{t('writePaperTrash')}</button>
          <button type="button" className="papers-batch-clear" onClick={state.clearSelection}>{t('writePaperClearSelection')}</button></div> : null}
        {selected.length > 0 && organizing && <PaperProjectActions key={filter.project} selected={selected} projects={projects}
          initial={filter.project} disabled={busy} onChange={(patch) => void run(() => updatePaperSpaceItems(selected, patch, t))} />}
        {failed ? <div className="papers-library-error" role="alert"><strong>{t(items.length ? 'paperSpacePartialError' : 'paperSpaceLoadError')}</strong><p>{t('paperSpaceLoadErrorHint')}</p>
          <details><summary>{t('paperSpaceErrorDetails')}</summary>{state.error ? <p>{state.error}</p> : null}{errors.map(([root, message]) => <p key={root}><b>{root}</b><br />{message}</p>)}</details>
          <button type="button" className="papers-button" disabled={state.loading} onClick={() => void refreshPaperSpace()}>{t('paperWorkspaceRetry')}</button></div> : null}
        {state.loading && !items.length ? <div className="papers-library-skeleton" role="status" aria-label={t('loading')}>
          <span className="sr-only">{t('loading')}</span>
          {[0, 1, 2].map((row) => <div key={row} className="papers-skeleton-row animate-pulse" aria-hidden><span className="papers-skeleton-thumb" /><div><span /><span /></div><Loader2 size={16} className="motion-safe:animate-spin" /></div>)}
        </div>
          : !renderedVisible.length && !failed ? <div className="papers-library-state">
            {filtered ? <SearchX size={40} strokeWidth={1.5} aria-hidden /> : <PaperStackMark />}
            <h2>{t(filtered ? 'paperSpaceNoResults' : 'paperSpaceEmpty')}</h2>
            <p>{t(filtered ? 'paperSpaceNoResultsHint' : 'paperSpaceEmptyHint')}</p>
            <div className="papers-state-actions">
              {!filtered || filter.query.trim() ? <button type="button" className="papers-button" onClick={searchOnline}>
                <Globe2 size={16} />{t('paperSearchOnline')}
              </button> : null}
              <button type="button" className="papers-button is-primary" disabled={!filtered && !importReady}
                onClick={filtered ? () => state.setFilter(emptyPaperLibraryFilter()) : importing}>
                {filtered ? <X size={16} /> : <Plus size={16} />}{t(filtered ? 'paperSpaceClearFilters' : 'writePaperImport')}
              </button>
            </div>
          </div>
            : renderedVisible.length > 0 ? <><PapersLibraryTable items={visible} itemEntries={renderedVisible} selection={selection} sort={sort} onToggle={state.toggleSelected} onToggleAll={toggleAll} onSort={toggleSort} onOpen={(item) => void openPaperSpaceItem(item)} onMenu={(item, x, y) => setMenu({ item, x, y })} />
              <div className="papers-list-end"><span>{t('writePaperLibraryCount', { shown: visible.length, total: items.length })}</span><span>{t('paperSpaceOpenHint')}</span></div></> : null}
        {missing.length ? <button type="button" disabled={busy} className="papers-download-missing" onClick={() => void run(() => download(missing))}><FileWarning size={14} />{t('writePaperDownloadMissing', { count: missing.length })}</button> : null}
        {importReady ? <button type="button" className="papers-drop-hint" onClick={importing}><Import size={16} />{t('paperSpaceDropHint')}</button> : null}
      </div>
      {comparison && <Suspense fallback={<span role="status">{t('loading')}</span>}>
        <Comparison {...comparison} onClose={() => setComparison(null)} />
      </Suspense>}
      {menu ? <PaperRowMenu entry={menu.item.entry} x={menu.x} y={menu.y} onClose={() => setMenu(null)} onAction={(action) => void run(() => rowAction(menu.item, action))} /> : null}
      {editing ? <PaperMetaEditDialog entry={editing.entry} libraryRoot={editing.libraryRoot} onClose={() => { setEditing(null); void refreshPaperSpace() }} /> : null}
    </div>
  )
}
