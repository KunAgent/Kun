import type { ReactElement } from 'react'
import { Quote, Send, Sparkles } from 'lucide-react'
import type { PaperSearchFilters } from '../../../paper/paper-mode-store'
import type { ImportCandidate } from '../../../paper/paper-import-plan'
import { PaperImportAction } from '../import/PaperImportAction'
import type {
  PaperSearchHit,
  PaperSearchResponse,
  PaperSearchSource
} from '@shared/paper/paper-search'

export type Translate = (key: string, opts?: Record<string, unknown>) => string

export const EMPTY_PAPER_SEARCH_FILTERS: PaperSearchFilters = {
  hasPdf: false,
  onlinePdf: false,
  venueOnly: false,
  minCitations: 0,
  sources: []
}

/** The source reports where we found the paper, not its publication type.
 * Only match explicit proceedings/conference names or established venue acronyms. */
export function isConferenceVenue(venue?: string): boolean {
  return Boolean(venue && /\b(?:conference|symposium|workshop|NeurIPS|NIPS|ICLR|ICML|AAAI|IJCAI|CVPR|ICCV|ECCV|ACL|EMNLP|NAACL|COLING|KDD|SIGIR|SIGMOD|WWW|WSDM|ICRA|IROS|Interspeech|ICASSP|OSDI|SOSP|USENIX Security|CHI|SIGGRAPH|MICCAI)\b|学术会议|国际会议/i.test(venue))
}

export function applyPaperSearchFilters(
  hits: PaperSearchHit[],
  filters: PaperSearchFilters,
  candidates: ReadonlyMap<string, ImportCandidate>
): PaperSearchHit[] {
  return hits.filter((hit) => {
    const owned = candidates.get(hit.key)?.owned?.entry
    if (filters.hasPdf && !(owned?.hasPdf && owned.meta.pdfFile)) return false
    if (filters.onlinePdf && !/^https?:\/\//i.test(hit.pdfUrl ?? '')) return false
    if (filters.venueOnly && !isConferenceVenue(hit.venue || owned?.meta.venue)) return false
    if (filters.minCitations > 0 && (hit.citations ?? 0) < filters.minCitations) return false
    if (filters.sources.length && !hit.sources.some((s) => filters.sources.includes(s))) return false
    return true
  })
}

/** Filter chips + per-source counts; a failed source's chip retries it. */
export function PaperSearchFilterBar({
  result,
  filters,
  onFilters,
  sourcesAvailable,
  onRetrySource,
  t
}: {
  result: PaperSearchResponse
  filters: PaperSearchFilters
  onFilters: (filters: PaperSearchFilters) => void
  sourcesAvailable: PaperSearchSource[]
  onRetrySource: (source: PaperSearchSource) => void
  t: Translate
}): ReactElement {
  const counts = { '10': 10, '50': 50, '100': 100 }
  const toggleSource = (source: PaperSearchSource): void => {
    const next = filters.sources.includes(source)
      ? filters.sources.filter((value) => value !== source)
      : [...filters.sources, source]
    onFilters({ ...filters, sources: next })
  }
  return (
    <div className="mt-2 flex flex-wrap items-center gap-1.5">
      <FilterChip
        active={filters.hasPdf}
        label={t('writePaperSearchFilterHasPdf')}
        onClick={() => onFilters({ ...filters, hasPdf: !filters.hasPdf })}
      />
      <FilterChip
        active={filters.onlinePdf}
        label={t('paperSearchOnlinePdf')}
        onClick={() => onFilters({ ...filters, onlinePdf: !filters.onlinePdf })}
      />
      <FilterChip
        active={filters.venueOnly}
        label={t('writePaperSearchFilterVenue')}
        onClick={() => onFilters({ ...filters, venueOnly: !filters.venueOnly })}
      />
      <label>
        <Quote className="h-2.5 w-2.5" strokeWidth={1.8} />
        {t('writePaperSearchFilterMinCitations')}
        <select
          aria-label={t('writePaperSearchFilterMinCitations')} value={filters.minCitations}
          onChange={(event) =>
            onFilters({ ...filters, minCitations: Number(event.target.value) || 0 })
          }
          className="bg-transparent text-[11px] text-ds-ink outline-none"
        >
          <option value={0}>{t('writePaperSearchFilterAnyCount')}</option>
          {Object.values(counts).map((value) => (
            <option key={value} value={value}>
              ≥{value}
            </option>
          ))}
        </select>
      </label>
      {sourcesAvailable.map((source) => {
        const report = result.sources.find((row) => row.source === source)
        const failed = Boolean(report?.error)
        return (
          <button
            key={source}
            type="button"
            title={
              failed
                ? `${t('writePaperSearchSourceFailedTitle')}: ${report?.error} — ${t('writePaperSearchSourceRetryHint')}`
                : t(`writePaperSearchSource_${source}`)
            }
            aria-pressed={failed ? undefined : filters.sources.includes(source)} data-failed={failed}
            onClick={() => (failed ? onRetrySource(source) : toggleSource(source))}
            onContextMenu={(event) => {
              event.preventDefault()
              if (failed) onRetrySource(source)
            }}
          >
            {t(`writePaperSearchSource_${source}`)}
            <span className="tabular-nums text-ds-faint">{failed ? t('writePaperSearchSourceFailed') : report?.count ?? 0}</span>
          </button>
        )
      })}
    </div>
  )
}

function FilterChip({
  active,
  label,
  onClick
}: {
  active: boolean
  label: string
  onClick: () => void
}): ReactElement {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
    >
      {label}
    </button>
  )
}

/**
 * Floating action bar for the selected hits: one import control (the shared
 * import sheet), BibTeX, send to the assistant and "hand these to the Agent
 * as seeds". Sticks to the bottom of the results while anything is selected.
 */
export function PaperSearchSelectionBar({
  scope,
  candidates,
  topic,
  copied,
  onClear,
  onCopyBibtex,
  onSend,
  canSend,
  onSeedAgent,
  t
}: {
  scope: string
  candidates: readonly ImportCandidate[]
  topic: string
  copied: boolean
  onClear: () => void
  onCopyBibtex: () => void
  onSend: () => void
  canSend: boolean
  onSeedAgent: () => void
  t: Translate
}): ReactElement {
  const ghost = 'inline-flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-[12.5px] text-white/85 transition hover:bg-white/10 hover:text-white'
  return (
    <div
      role="toolbar"
      aria-label={t('writePaperSearchSelected', { count: candidates.length })}
      className="sticky bottom-4 z-20 mx-auto mt-4 flex w-fit max-w-full flex-wrap items-center gap-1.5 rounded-2xl bg-[#20242d] py-2 pl-4 pr-2 text-white shadow-[0_16px_40px_rgba(15,23,42,0.28)]"
    >
      <button type="button" onClick={onClear} title={t('paperSearchClearSelection')} className="text-[12.5px] tabular-nums text-white/90 hover:text-white">
        {t('writePaperSearchSelected', { count: candidates.length })}
      </button>
      <span aria-hidden="true" className="mx-1 h-[18px] w-px bg-white/20" />
      <PaperImportAction scope={scope} candidates={candidates} topic={topic} onDark />
      <button type="button" onClick={onCopyBibtex} className={ghost}>
        <Quote className="h-3.5 w-3.5" strokeWidth={1.8} />
        {copied ? t('writePaperReportCopied') : 'BibTeX'}
      </button>
      {canSend ? (
        <button type="button" onClick={onSend} title={t('writePaperReportSendHint')} className={ghost}>
          <Send className="h-3.5 w-3.5" strokeWidth={1.8} />
          {t('writePaperReportSend')}
        </button>
      ) : null}
      <button type="button" onClick={onSeedAgent} title={t('paperSearchSeedAgentHint')} className={`${ghost} text-[#c7d0ff] hover:text-white`}>
        <Sparkles className="h-3.5 w-3.5" strokeWidth={1.8} />
        {t('paperSearchSeedAgent')}
      </button>
    </div>
  )
}
