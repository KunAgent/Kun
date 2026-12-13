import { usePaperSpaceStore } from '../../../paper/paper-space-store'
import { useRef, useState, type ReactElement } from 'react'
import { ChevronDown, ChevronUp, Loader2, Plus } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { arxivIdFromDoi, stripArxivVersion } from '@shared/paper/paper-ids'
import { titleKey as normalizedTitleKey } from '@shared/paper/paper-search'
import type { PaperImportHintMeta } from '@shared/paper/paper-types'
import { paperImportParentDir } from '../../../paper/paper-import-target'
import { newPaperRequestId, usePaperStore } from '../../../write/paper/paper-store'
import { ensurePaperSpace, paperSpaceReadingSettings, refreshPaperSpace } from '../../../paper/paper-space'

function arxivKey(value: string | undefined, doi?: string): string {
  if (value) {
    const fromDoi = arxivIdFromDoi(value)
    return (fromDoi ?? stripArxivVersion(value)).toLowerCase()
  }
  return arxivIdFromDoi(doi)?.toLowerCase() ?? ''
}

function titleKey(title: string | undefined): string {
  return title ? normalizedTitleKey(title) : ''
}

/**
 * Import a discover hit into the library, or show that it is already there.
 * `meta` (plan P3.2) carries the search-card fields so DOI imports skip the
 * Crossref round-trip and the in-library badge dedupes 4 ways.
 */
export function ImportButton({
  input,
  meta,
  workspaceRoot: _workspaceRoot,
  t
}: {
  input: string
  meta?: PaperImportHintMeta
  workspaceRoot: string
  t: (key: string, options?: Record<string, unknown>) => string
}): ReactElement | null {
  const items = usePaperSpaceStore((s) => s.items)
  const entries = items.map((item) => item.entry)
  const folder = ''
  const [busy, setBusy] = useState(false)
  const busyRef = useRef(false)
  const wantInputArxiv = arxivKey(input)
  const wantMetaArxiv = arxivKey(meta?.arxivId, meta?.doi)
  const wantTitle = titleKey(meta?.title)
  const inLibrary = entries.some((e) => {
    const entryArxiv = arxivKey(e.meta.arxivId, e.meta.doi)
    return (
      (entryArxiv !== '' && (entryArxiv === wantInputArxiv || (wantMetaArxiv !== '' && entryArxiv === wantMetaArxiv))) ||
      e.meta.coolPapers?.id === input ||
      e.meta.doi?.toLowerCase() === input.toLowerCase() ||
      (meta?.doi ? e.meta.doi?.toLowerCase() === meta.doi.toLowerCase() : false) ||
      (meta?.coolId ? e.meta.coolPapers?.id === meta.coolId : false) ||
      (wantTitle
        ? titleKey(e.meta.title) === wantTitle && (!meta?.year || !e.meta.year || e.meta.year === meta.year)
        : false)
    )
  })
  if (inLibrary) {
    return (
      <span className="shrink-0 rounded-full bg-emerald-500/10 px-2 py-0.5 text-[10.5px] font-medium text-emerald-700 dark:text-emerald-300">
        {t('writePaperRefInLibrary')}
      </span>
    )
  }
  const run = async (): Promise<void> => {
    if (busyRef.current || busy || typeof window.kunGui?.paperImport !== 'function') return
    busyRef.current = true
    setBusy(true)
    try {
      const targetRoot = await ensurePaperSpace()
      const result = await window.kunGui.paperImport({
        workspaceRoot: targetRoot,
        input,
        meta,
        parentDir: paperImportParentDir(paperSpaceReadingSettings().papersDir, ''),
        requestId: newPaperRequestId()
      })
      if (result.ok) {
        await refreshPaperSpace()
        if (!result.reused) {
          usePaperStore.getState().setNotice({
            tone: 'success',
            message: t('paperImportedToFolder', { folder: folder || t('paperImportFolderRoot') })
          })
        }
      } else {
        usePaperStore.getState().setNotice({ tone: 'error', message: result.message })
      }
    } catch (error) {
      usePaperStore.getState().setNotice({ tone: 'error', message: error instanceof Error ? error.message : String(error) })
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }
  return (
    <button
      type="button"
      disabled={busy}
      title={t('paperImportFolderTooltip', { folder: folder || t('paperImportFolderRoot') })}
      onClick={() => void run()}
      className="inline-flex shrink-0 items-center gap-1 rounded-full border border-ds-border px-2 py-1 text-[11.5px] font-medium text-ds-muted transition hover:border-accent-tint/40 hover:bg-accent-tint/[0.06] hover:text-accent disabled:opacity-60"
    >
      {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : <Plus className="h-3 w-3" />}
      {t('writePaperImport')}
    </button>
  )
}

/** Abstract with an expand/collapse affordance (site-like card body). */
export function ExpandableAbstract({ text }: { text: string }): ReactElement {
  const { t } = useTranslation('common')
  const [open, setOpen] = useState(false)
  return (
    <div className="mt-1.5">
      <p
        className={`text-[11.5px] leading-[1.45] text-ds-muted ${open ? '' : 'line-clamp-3'}`}
      >
        {text}
      </p>
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        className="mt-0.5 inline-flex items-center gap-0.5 text-[10.5px] font-medium text-accent transition hover:brightness-110"
      >
        {open ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
        {open ? t('writePaperDiscoverShowLess') : t('writePaperDiscoverShowMore')}
      </button>
    </div>
  )
}
