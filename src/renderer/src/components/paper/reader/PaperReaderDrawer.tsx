import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react'
import { X, BookMarked, Link2, Loader2, Plus, Trash2 } from 'lucide-react'
import type { TFunction } from 'i18next'
import type { PDFDocumentProxy, PDFOutlineItem } from 'pdfjs-dist/build/pdf.mjs'
import type { PaperReferenceItem } from '@shared/paper/paper-library-types'
import { usePaperMarksStore } from '../../../paper/paper-marks-store'
import { findPaperReferenceEntry, usePaperReferenceLibrary } from './use-paper-reference-library'
import { paperCitationMarkdown } from '../../../paper/paper-citation-copy'
import { newPaperRequestId, usePaperStore } from '../../../write/paper/paper-store'
import { PaperFiguresPane } from './PaperFiguresPane'
import { PaperCitationGraph } from './PaperCitationGraph'
import { ensurePaperSpace, paperSpaceReadingSettings } from '../../../paper/paper-space'
import { paperImportParentDir } from '../../../paper/paper-import-target'
import { promotePaperEvidence } from '../../../paper/paper-evidence-actions'
import { PaperEvidencePane } from '../evidence/PaperEvidencePane'
import { ListExitRow } from '../../sidebar/ListExitRow'
import { useListExitMotion } from '../../sidebar/use-list-exit-motion'

export type DrawerTab = 'outline' | 'figures' | 'annotations' | 'references' | 'citations' | 'evidence'

/**
 * Reader side drawer: table of contents, annotation list, and
 * the references panel (local bbl/bib → S2 → Crossref via the main service).
 */
export function PaperReaderDrawer({
  tab, setTab, onClose,
  workspaceRoot,
  unitDir,
  paperTitle = '',
  pdfFile,
  pdfDocument,
  pdfSha256,
  onJumpToPage,
  onDeleteMark,
  t
}: {
  tab: DrawerTab
  setTab: (tab: DrawerTab) => void
  onClose: () => void
  workspaceRoot: string
  unitDir: string
  paperTitle?: string
  pdfFile?: string
  pdfDocument: PDFDocumentProxy | null
  pdfSha256?: string
  onJumpToPage: (page: number) => void
  onDeleteMark: (id: string) => void
  t: TFunction
}): ReactElement {
  const drawer = useRef<HTMLElement>(null)
  useEffect(() => { drawer.current?.focus({ preventScroll: true }) }, [])
  const [evidenceBusy, setEvidenceBusy] = useState(false)
  const [evidenceError, setEvidenceError] = useState('')
  const saveEvidence = async (id: string): Promise<void> => {
    if (evidenceBusy) return
    setEvidenceBusy(true)
    setEvidenceError('')
    try { await promotePaperEvidence(workspaceRoot, unitDir, id); setTab('evidence') }
    catch (cause) { setEvidenceError(cause instanceof Error ? cause.message : String(cause)) }
    finally { setEvidenceBusy(false) }
  }
  return (
    <aside ref={drawer} tabIndex={-1} aria-label={t('writePaperReaderDrawer')}
      onKeyDown={(event) => { if (event.key === 'Escape') { event.stopPropagation(); onClose() } }}
      className="paper-reader-drawer flex shrink-0 flex-col border-r border-ds-border-muted bg-ds-card outline-none">
      <div className="flex shrink-0 flex-wrap gap-1 border-b border-ds-border-muted p-1.5">
        {(['outline', 'figures', 'annotations', 'evidence', 'references', 'citations'] as const).map((key) => (
          <button
            key={key}
            type="button"
            aria-pressed={tab === key}
            className={`flex-1 rounded-md px-2 py-1 text-[11.5px] ${
              tab === key ? 'bg-accent-tint/15 font-medium text-accent' : 'text-ds-muted hover:bg-ds-hover'
            }`}
            onClick={() => setTab(key)}
          >
            {key === 'evidence' ? t('paperEvidenceTitle') : t(`writePaperReaderTab_${key}`)}
          </button>
        ))}
        <button type="button" className="rounded-md p-1 text-ds-muted hover:bg-ds-hover" aria-label={t('close')} onClick={onClose}><X size={15} /></button>
      </div>
      {evidenceError ? <p role="alert" className="p-2 text-xs text-red-500">{evidenceError}</p> : null}
      <div className="min-h-0 flex-1 overflow-auto p-2">
        {tab === 'evidence' ? <PaperEvidencePane workspaceRoot={workspaceRoot} unitDir={unitDir}
          onSource={async (item) => {
            const source = await window.kunGui.paperEvidenceSource({ workspaceRoot, evidenceId: item.id })
            if (!source.ok || source.status !== 'current') throw new Error(source.message)
            if (source.unitDir !== unitDir || !pdfSha256 || source.expectedSha256 !== pdfSha256) throw new Error(t('paperEvidencePdfChanged'))
            if (drawer.current) onJumpToPage(source.page)
          }} /> : tab === 'outline' ? (
          <OutlinePane pdfDocument={pdfDocument} onJumpToPage={onJumpToPage} t={t} />
        ) : tab === 'figures' ? (
          <PaperFiguresPane
            workspaceRoot={workspaceRoot}
            unitDir={unitDir}
            onJumpToPage={onJumpToPage}
            t={t}
          />
        ) : tab === 'annotations' ? (
          <AnnotationsPane
            unitDir={unitDir}
            paperTitle={paperTitle}
            pdfFile={pdfFile}
            onJumpToPage={onJumpToPage}
            onDelete={onDeleteMark}
            onSaveEvidence={(id) => void saveEvidence(id)}
            evidenceBusy={evidenceBusy}
            pdfSha256={pdfSha256}
            t={t}
          />
        ) : (
          <ReferencesPane
            workspaceRoot={workspaceRoot}
            unitDir={unitDir}
            paperTitle={paperTitle}
            kind={tab === 'citations' ? 'citations' : 'references'}
            t={t}
          />
        )}
      </div>
    </aside>
  )
}

function OutlinePane({
  pdfDocument,
  onJumpToPage,
  t
}: {
  pdfDocument: PDFDocumentProxy | null
  onJumpToPage: (page: number) => void
  t: TFunction
}): ReactElement {
  const [items, setItems] = useState<PDFOutlineItem[] | null>(null)
  useEffect(() => {
    let cancelled = false
    setItems(null)
    if (!pdfDocument) return
    void pdfDocument.getOutline().then((outline) => {
      if (!cancelled) setItems(outline ?? [])
    }).catch(() => {
      if (!cancelled) setItems([])
    })
    return () => {
      cancelled = true
    }
  }, [pdfDocument])
  if (items === null) {
    return <div className="flex items-center gap-2 p-2 text-[12px] text-ds-muted"><Loader2 className="h-3.5 w-3.5 animate-spin" /></div>
  }
  if (items.length === 0) {
    return <p className="p-2 text-[12px] text-ds-faint">{t('writePaperReaderNoOutline')}</p>
  }
  return (
    <ul className="space-y-0.5">
      {items.map((item, index) => (
        <OutlineRow key={index} item={item} depth={0} pdfDocument={pdfDocument} onJumpToPage={onJumpToPage} />
      ))}
    </ul>
  )
}

function OutlineRow({
  item,
  depth,
  pdfDocument,
  onJumpToPage
}: {
  item: PDFOutlineItem
  depth: number
  pdfDocument: PDFDocumentProxy | null
  onJumpToPage: (page: number) => void
}): ReactElement {
  const jump = async (): Promise<void> => {
    if (!pdfDocument || !item.dest) return
    try {
      const dest: unknown[] | null =
        typeof item.dest === 'string' ? await pdfDocument.getDestination(item.dest) : item.dest
      const ref = dest?.[0]
      if (ref) {
        const pageIndex = await pdfDocument.getPageIndex(ref)
        onJumpToPage(pageIndex + 1)
      }
    } catch {
      // Unresolvable outline dest — ignore.
    }
  }
  return (
    <li>
      <button
        type="button"
        className="w-full truncate rounded px-1.5 py-1 text-left text-[12px] text-ds-ink hover:bg-ds-hover"
        style={{ paddingLeft: `${6 + depth * 12}px` }}
        onClick={() => void jump()}
      >
        {item.title}
      </button>
      {item.items?.length ? (
        <ul>
          {item.items.map((child, index) => (
            <OutlineRow key={index} item={child} depth={depth + 1} pdfDocument={pdfDocument} onJumpToPage={onJumpToPage} />
          ))}
        </ul>
      ) : null}
    </li>
  )
}

function AnnotationsPane({
  unitDir,
  paperTitle,
  pdfFile,
  onJumpToPage,
  onDelete,
  onSaveEvidence,
  evidenceBusy,
  pdfSha256,
  t
}: {
  unitDir: string
  paperTitle: string
  pdfFile?: string
  onJumpToPage: (page: number) => void
  onDelete: (id: string) => void
  onSaveEvidence: (id: string) => void
  evidenceBusy: boolean
  pdfSha256?: string
  t: TFunction
}): ReactElement {
  const items = usePaperMarksStore((s) => s.items)
  const cards = usePaperMarksStore((s) => s.cards)
  const cardList = Object.values(cards) as {
    id: string
    page: number
    kind?: string
    quote?: string
    comment?: string
    translation?: string
    pdfSha256?: string
  }[]
  const markExits = useListExitMotion<(typeof items)[number]>((mark) => mark.id)
  const cardExits = useListExitMotion<(typeof cardList)[number]>((card) => card.id)
  const clearMarkExits = markExits.clear
  const clearCardExits = cardExits.clear
  useEffect(() => {
    clearMarkExits()
    clearCardExits()
  }, [clearCardExits, clearMarkExits, unitDir])
  const renderedMarks = markExits.merge('marks', items)
  const renderedCards = cardExits.merge('cards', cardList)
  const copyCitation = (quote: string, page: number, comment?: string): void => {
    void navigator.clipboard
      .writeText(
        paperCitationMarkdown({ quote, title: paperTitle, page, unitDir, pdfFile, comment })
      )
      .catch(() => undefined)
  }
  if (renderedMarks.length === 0 && renderedCards.length === 0) {
    return <p className="p-2 text-[12px] text-ds-faint">{t('writePaperReaderNoAnnotations')}</p>
  }
  return (
    <ul className="flex flex-col gap-1.5">
      {renderedMarks.map(({ item: mark, exiting }) => (
        <ListExitRow key={mark.id} as="li" exiting={exiting} gap={6}>
          <div className="group rounded-lg border border-ds-border-muted p-2">
            <button
              type="button"
              className="block w-full text-left"
              disabled={!pdfSha256 || mark.pdfSha256 !== pdfSha256}
              onClick={() => onJumpToPage(mark.page)}
            >
              {!mark.pdfSha256 || mark.pdfSha256 !== pdfSha256 ? <p className="text-[11px] text-amber-700 dark:text-amber-300">{t('paperEvidenceHiddenMarks')}</p> : null}
              <span className="text-[10.5px] text-ds-faint">{t('writePdfPageLabel', { page: mark.page })}</span>
              <p className="line-clamp-2 text-[12px] leading-4 text-ds-ink">{mark.quote}</p>
              {mark.comment ? (
                <p className="mt-0.5 line-clamp-2 text-[11.5px] leading-4 text-ds-muted">{mark.comment}</p>
              ) : null}
            </button>
            <button type="button" className="mt-2 text-xs text-accent disabled:opacity-40" disabled={evidenceBusy} onClick={() => onSaveEvidence(mark.id)}>{t('paperEvidenceSave')}</button>
            <span className="mt-1 flex flex-wrap items-center gap-2">
              <button
                type="button"
                className="inline-flex items-center text-[11px] text-ds-muted hover:text-accent"
                onClick={() => copyCitation(mark.quote, mark.page, mark.comment)}
              >
                <Link2 className="mr-1 inline h-3 w-3" />
                {t('writePaperReaderCopyCitation')}
              </button>
              <button
                type="button"
                className="inline-flex items-center text-[11px] text-red-500"
                onClick={() => {
                  markExits.begin(mark.id)
                  onDelete(mark.id)
                }}
              >
                <Trash2 className="mr-1 inline h-3 w-3" />
                {t('writePaperReaderDelete')}
              </button>
            </span>
          </div>
        </ListExitRow>
      ))}
      {renderedCards.map(({ item: card, exiting }) => {
        const visual = card.kind === 'visual'
        const quote = visual ? '' : (card.quote ?? '')
        const label = visual ? (card.comment ?? '') : quote
        return (
          <ListExitRow key={card.id} as="li" exiting={exiting} gap={6}>
            <div
              className={`group rounded-lg border p-2 ${
                visual ? 'border-dashed border-[#3b82f6]/50' : 'border-accent-tint/30 bg-accent-tint/5'
              }`}
            >
              <button
                type="button"
                className="block w-full text-left"
                disabled={visual && (!pdfSha256 || card.pdfSha256 !== pdfSha256)}
                onClick={() => onJumpToPage(card.page)}
              >
                <span className="text-[10.5px] text-ds-faint">
                  {t('writePdfPageLabel', { page: card.page })}
                  {visual ? ` · ${t('writePaperReaderRegionMark')}` : ''}
                </span>
                {label ? (
                  <p className="line-clamp-2 text-[12px] leading-4 text-ds-ink">{label}</p>
                ) : null}
                {card.translation ? (
                  <p className="mt-0.5 line-clamp-3 text-[11.5px] leading-4 text-ds-muted">{card.translation}</p>
                ) : null}
              </button>
              {visual ? <button type="button" className="mt-2 text-xs text-accent disabled:opacity-40" disabled={evidenceBusy} onClick={() => onSaveEvidence(card.id)}>{t('paperEvidenceSave')}</button> : null}
              {visual ? (
                <span className="mt-1 hidden items-center gap-2 group-hover:flex">
                  <button
                    type="button"
                    className="inline-flex items-center text-[11px] text-ds-muted hover:text-accent"
                    onClick={() => copyCitation(label, card.page, card.comment)}
                  >
                    <Link2 className="mr-1 inline h-3 w-3" />
                    {t('writePaperReaderCopyCitation')}
                  </button>
                  <button
                    type="button"
                    className="inline-flex items-center text-[11px] text-red-500"
                    onClick={() => {
                      cardExits.begin(card.id)
                      onDelete(card.id)
                    }}
                  >
                    <Trash2 className="mr-1 inline h-3 w-3" />
                    {t('writePaperReaderDelete')}
                  </button>
                </span>
              ) : null}
            </div>
          </ListExitRow>
        )
      })}
    </ul>
  )
}

function ReferencesPane({
  workspaceRoot,
  unitDir,
  paperTitle,
  kind,
  t
}: {
  workspaceRoot: string
  unitDir: string
  paperTitle?: string
  kind: 'references' | 'citations'
  t: TFunction
}): ReactElement {
  const { entries, openEntry, refresh } = usePaperReferenceLibrary(workspaceRoot)
  const [importing, setImporting] = useState<number | null>(null)
  const importingRef = useRef(false)
  const [state, setState] = useState<
    | { phase: 'idle' }
    | { phase: 'loading' }
    | { phase: 'done'; items: PaperReferenceItem[]; fromCache: boolean }
    | { phase: 'error'; message: string }
  >({ phase: 'idle' })

  const request = useRef(0)
  const load = useCallback((force: boolean): void => {
    const current = ++request.current
    if (typeof window.kunGui?.paperFetchReferences !== 'function') {
      setState({ phase: 'error', message: t('paperReferencesUnavailable') })
      return
    }
    setState({ phase: 'loading' })
    void window.kunGui.paperFetchReferences({ workspaceRoot, unitDir, force, kind }).then((result) => {
      if (request.current !== current) return
      if (result.ok) setState({ phase: 'done', items: result.items, fromCache: result.fromCache })
      else setState({ phase: 'error', message: result.message })
    }).catch((error: unknown) => {
      if (request.current !== current) return
      setState({ phase: 'error', message: error instanceof Error ? error.message : String(error) })
    })
  }, [workspaceRoot, unitDir, kind, t])

  useEffect(() => {
    load(false)
    return () => { request.current += 1 }
  }, [load])

  // "已在库中" is computed at render time against the library entries.
  const findInLibrary = (ref: PaperReferenceItem) => findPaperReferenceEntry(entries, ref)

  const importRef = async (ref: PaperReferenceItem): Promise<void> => {
    const input = ref.arxivId ?? ref.doi
    if (!input || importingRef.current || importing !== null || typeof window.kunGui?.paperImport !== 'function') return
    importingRef.current = true
    setImporting(ref.n)
    try {
      const targetRoot = await ensurePaperSpace()
      const targetPapersDir = paperSpaceReadingSettings().papersDir
      const result = await window.kunGui.paperImport({
        workspaceRoot: targetRoot,
        input,
        meta: {
          title: ref.title,
          authors: ref.authors,
          year: ref.year,
          venue: ref.venue,
          doi: ref.doi,
          arxivId: ref.arxivId
        },
        parentDir: paperImportParentDir(targetPapersDir, ''),
        requestId: newPaperRequestId()
      })
      if (result.ok) await refresh()
      else {
        usePaperStore.getState().setNotice({ tone: 'error', message: result.message })
      }
    } catch (error) {
      usePaperStore.getState().setNotice({ tone: 'error', message: String(error) })
    } finally {
      importingRef.current = false
      setImporting(null)
    }
  }

  if (state.phase === 'loading' || state.phase === 'idle') {
    return <div role="status" className="flex items-center gap-2 p-2 text-[13px] text-ds-muted"><Loader2 aria-hidden className="h-3.5 w-3.5 motion-safe:animate-spin" />{t('loading')}</div>
  }
  if (state.phase === 'error') {
    return (
      <div className="p-2">
        <p role="alert" className="text-[13px] leading-5 text-ds-status-danger [overflow-wrap:anywhere]">{state.message}</p>
        <button type="button" className="mt-1 py-1 text-[13px] text-accent underline" onClick={() => load(true)}>
          {t('workbenchRetryLoad')}
        </button>
      </div>
    )
  }
  if (state.items.length === 0) {
    return <p className="p-2 text-[12px] text-ds-faint">{t('writePaperReaderNoReferences')}</p>
  }
  return (
    <div>
      <ul className="space-y-1.5">
      {state.items.map((ref) => {
        const inLibrary = findInLibrary(ref)
        return (
          <li key={ref.n} className="rounded-lg border border-ds-border-muted p-2 text-[12px] leading-4">
            <p className="text-ds-ink">{ref.title ?? ref.raw ?? '—'}</p>
            <p className="mt-0.5 text-[11px] text-ds-faint">
              {[ref.authors?.slice(0, 3).join(', '), ref.year, ref.venue].filter(Boolean).join(' · ')}
            </p>
            <div className="mt-1 flex items-center gap-1.5">
              {ref.doi || ref.arxivId ? (
                <span className="min-w-0 flex-1 truncate text-[10.5px] text-accent">
                  {ref.doi ?? `arXiv:${ref.arxivId}`}
                </span>
              ) : (
                <span className="flex-1" />
              )}
              {inLibrary ? (
                <button
                  type="button"
                  onClick={() => void openEntry(inLibrary)}
                  className="inline-flex shrink-0 items-center gap-1 rounded-full bg-emerald-500/10 px-1.5 py-px text-[10px] font-medium text-emerald-700 transition hover:bg-emerald-500/20 dark:text-emerald-300"
                >
                  <BookMarked className="h-2.5 w-2.5" strokeWidth={2} />
                  {t('writePaperRefInLibrary')}
                </button>
              ) : ref.arxivId || ref.doi ? (
                <button
                  type="button"
                  disabled={importing !== null}
                  onClick={() => void importRef(ref)}
                  className="inline-flex shrink-0 items-center gap-0.5 rounded-full border border-ds-border px-1.5 py-px text-[10px] font-medium text-ds-muted transition hover:bg-ds-hover hover:text-ds-ink disabled:opacity-60"
                >
                  {importing === ref.n ? (
                    <Loader2 className="h-2.5 w-2.5 animate-spin" strokeWidth={2} />
                  ) : (
                    <Plus className="h-2.5 w-2.5" strokeWidth={2} />
                  )}
                  {t('writePaperImport')}
                </button>
              ) : null}
            </div>
          </li>
        )
      })}
      </ul>
      {kind === 'references' ? (
        <PaperCitationGraph
          centerTitle={paperTitle ?? ''}
          items={state.items}
          entries={entries}
          onOpenEntry={openEntry}
          t={t}
        />
      ) : null}
    </div>
  )
}
