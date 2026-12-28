/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PaperSearchHit, PaperSearchSource } from '@shared/paper/paper-search'
import { usePaperImportSelection } from './paper-import-selection'
import { usePaperModeStore, type PaperResearchDraft } from './paper-mode-store'
import { clearQuickSearch, MAX_SEARCH_LIMIT, QUICK_SEARCH_SCOPE, runQuickSearch } from './paper-quick-search'
import { readSearchHistory } from './paper-search-prefs'

const search = vi.fn()
const current = () => usePaperModeStore.getState().discover
const draft: PaperResearchDraft = { query: 'graphs', sources: ['arxiv', 'openalex'], yearFrom: 2020 }
const hit: PaperSearchHit = {
  key: 'arxiv:2401.12345', title: 'Searching graphs', authors: ['Lee'], year: 2024,
  arxivId: '2401.12345', score: 1, sources: ['arxiv']
}
function response(hits: PaperSearchHit[], source: PaperSearchSource = 'arxiv') {
  return { ok: true as const, query: draft.query, hits, sources: [{ source, count: hits.length, ms: 20 }] }
}

beforeEach(() => {
  search.mockReset()
  Object.assign(window, { kunGui: { paperSearch: search } })
  usePaperModeStore.setState(usePaperModeStore.getInitialState(), true)
  usePaperImportSelection.setState(usePaperImportSelection.getInitialState(), true)
  window.localStorage.clear()
})
afterEach(() => { Reflect.deleteProperty(window, 'kunGui') })

describe('quick paper search', () => {
  it('only the newest search owns results, errors and history, even for the same text', async () => {
    let finish!: (value: unknown) => void
    search.mockReturnValueOnce(new Promise((resolve) => { finish = resolve }))
      .mockResolvedValueOnce(response([hit]))
    const first = runQuickSearch(draft)
    await runQuickSearch(draft)
    expect(search).toHaveBeenCalledTimes(1)
    await runQuickSearch({ ...draft, yearFrom: 2024 })
    finish({ ok: false, message: 'obsolete' })
    await first
    expect(current()).toMatchObject({ searchError: null, searchLoading: false, searchResult: { hits: [hit] } })
    expect(readSearchHistory()).toMatchObject([{ query: 'graphs', yearFrom: 2024 }])
  })

  it('clearing invalidates a pending query without adding it to history', async () => {
    search.mockResolvedValueOnce(response([hit]))
    const pending = runQuickSearch(draft)
    clearQuickSearch()
    await pending
    expect(current()).toMatchObject({ searchResult: null, searchLoading: false, searchQuery: '' })
    expect(readSearchHistory()).toEqual([])
  })

  it('retries only a failed source, enriching a selected preprint when the DOI becomes available', async () => {
    const first = response([hit])
    search.mockResolvedValueOnce({ ...first, sources: [...first.sources, { source: 'openalex', count: 0, ms: 4, error: 'timeout' }] })
      .mockResolvedValueOnce(response([{ ...hit, key: 'doi:10.1234/x', doi: '10.1234/x', sources: ['openalex'], pdfUrl: 'https://example.org/oa.pdf' }], 'openalex'))
    await runQuickSearch(draft)
    usePaperImportSelection.getState().toggle(QUICK_SEARCH_SCOPE, [hit.key])
    await runQuickSearch(current().searchRequest!, { source: 'openalex' })
    expect(search).toHaveBeenLastCalledWith(expect.objectContaining({ sources: ['openalex'], retry: true, yearFrom: 2020 }))
    expect(current().searchResult?.hits).toMatchObject([
      { key: hit.key, sources: ['arxiv', 'openalex'], doi: '10.1234/x', pdfUrl: 'https://example.org/oa.pdf' }
    ])
    expect(current().searchResult?.sources.some((report) => report.error)).toBe(false)
    expect(usePaperImportSelection.getState().byScope[QUICK_SEARCH_SCOPE]).toEqual([[hit.key]])
  })

  it('retains results after a failed expansion and lets the user try again', async () => {
    search.mockResolvedValueOnce(response([hit])).mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(response([hit, { ...hit, key: 'arxiv:2401.12346', arxivId: '2401.12346', title: 'Other' }]))
    await runQuickSearch(draft)
    const request = current().searchRequest!
    await runQuickSearch(request, { more: true })
    expect(current().searchResult?.hits).toEqual([hit])
    expect(current().searchError).toBe('offline')
    await runQuickSearch(current().searchRequest!, { more: true })
    expect(search).toHaveBeenLastCalledWith({ ...draft, limit: MAX_SEARCH_LIMIT })
    expect(current().searchResult?.hits).toHaveLength(2)
    expect(current().searchError).toBeNull()
  })
})
