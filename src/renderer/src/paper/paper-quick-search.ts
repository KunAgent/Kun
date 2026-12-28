import { paperIdsConflict, type PaperSearchResponse, type PaperSearchSource } from '@shared/paper/paper-search'
import { usePaperModeStore, type PaperResearchDraft } from './paper-mode-store'
import { usePaperImportSelection } from './paper-import-selection'
import { pushSearchHistory } from './paper-search-prefs'
import { paperIdentityKeys } from './paper-research-pool'

export const QUICK_SEARCH_SCOPE = 'quick'
export const MAX_SEARCH_LIMIT = 25
const INITIAL_LIMIT = 10

/** Preserve reading order, selected keys and known links when a source recovers. */
function mergeResults(current: PaperSearchResponse, extra: PaperSearchResponse): PaperSearchResponse {
  const hits = new Map(current.hits.map((hit) => [hit.key, hit]))
  // A second source may identify the same preprint by DOI rather than arXiv.
  // Retain the original React/selection key when enriching an existing row.
  const aliases = new Map<string, string>()
  for (const hit of current.hits) {
    for (const id of paperIdentityKeys(hit)) aliases.set(id, hit.key)
  }
  for (const hit of extra.hits) {
    const ids = paperIdentityKeys(hit)
    const strong = ids.filter((id) => !id.startsWith('title:')).map((id) => aliases.get(id)).find(Boolean)
    const title = aliases.get(ids[ids.length - 1])
    const sameTitle = title ? hits.get(title) : undefined
    const conflict = sameTitle && (paperIdsConflict(ids, paperIdentityKeys(sameTitle)) ||
      (hit.year && sameTitle.year && hit.year !== sameTitle.year))
    const key = strong ?? (conflict ? undefined : title) ?? hit.key
    const old = hits.get(key)
    for (const id of ids) aliases.set(id, key)
    hits.set(key, old ? {
      ...old,
      sources: [...new Set([...old.sources, ...hit.sources])],
      doi: old.doi ?? hit.doi, arxivId: old.arxivId ?? hit.arxivId, coolId: old.coolId ?? hit.coolId,
      pdfUrl: old.pdfUrl ?? hit.pdfUrl, url: old.url ?? hit.url,
      abstract: old.abstract || hit.abstract, citations: old.citations ?? hit.citations,
      year: old.year ?? hit.year, venue: old.venue || hit.venue, authors: old.authors.length ? old.authors : hit.authors
    } : hit)
  }
  const reports = new Map(current.sources.map((report) => [report.source, report]))
  for (const report of extra.sources) reports.set(report.source, report)
  return { ...current, hits: [...hits.values()], sources: [...reports.values()] }
}

export function clearQuickSearch(): void {
  usePaperModeStore.getState().patchDiscover({
    searchQuery: '', searchRequest: undefined, resultsView: undefined, searchScrollTop: 0, searchResult: null, searchLoading: false, searchError: null
  })
  usePaperImportSelection.getState().clear(QUICK_SEARCH_SCOPE)
}

/** The submitted request object, not the input text, owns every async completion.
 * It stays in the store across navigation, and is invalidated even on same-text searches. */
export async function runQuickSearch(draft: PaperResearchDraft, options: {
  source?: PaperSearchSource
  more?: boolean
  retry?: boolean
} = {}): Promise<void> {
  const { discover, patchDiscover } = usePaperModeStore.getState()
  const { searchRequest: last, searchResult: previous } = discover
  const extending = Boolean(options.source || options.more)
  if (extending && (!last || !previous || discover.searchLoading || draft !== last)) return
  const query = draft.query.trim()
  if (!query) return
  const limit = options.more ? MAX_SEARCH_LIMIT : extending || options.retry ? last?.limit ?? INITIAL_LIMIT : INITIAL_LIMIT
  const request = { ...draft, query, limit }
  if (!extending && !options.retry && discover.searchLoading && last?.query === query &&
    last.yearFrom === draft.yearFrom && last.yearTo === draft.yearTo && last.sources.join() === draft.sources.join()) return
  const active = (): boolean => usePaperModeStore.getState().discover.searchRequest === request
  if (!extending) usePaperImportSelection.getState().clear(QUICK_SEARCH_SCOPE)
  patchDiscover({
    searchRequest: request, searchQuery: query, searchLoading: true, searchError: null,
    ...(!extending ? { resultsView: undefined, searchScrollTop: 0 } : {}),
    searchResult: extending ? previous : null
  })
  try {
    const result = await window.kunGui.paperSearch({
      ...request, sources: options.source ? [options.source] : request.sources,
      ...(options.source || options.retry ? { retry: true } : {})
    })
    if (!active()) return
    if (!result.ok) throw new Error(result.message)
    const response = { query, hits: result.hits, sources: result.sources }
    const searchResult = extending && previous ? mergeResults(previous, response) : response
    if (!extending) pushSearchHistory({ query, sources: request.sources, yearFrom: request.yearFrom, yearTo: request.yearTo })
    patchDiscover({ searchResult, searchLoading: false })
  } catch (error) {
    if (!active()) return
    patchDiscover({ searchLoading: false, searchError: error instanceof Error ? error.message : String(error),
      searchRequest: extending ? last : request })
  }
}
