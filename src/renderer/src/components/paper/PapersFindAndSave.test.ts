/** @vitest-environment jsdom */
import { act, createElement as h, StrictMode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { parseBibtexEntries } from '@shared/paper/paper-bibtex'
import { runQuickSearch } from '../../paper/paper-quick-search'
import { usePaperModeStore } from '../../paper/paper-mode-store'
import { usePaperSpaceStore } from '../../paper/paper-space-store'
import { useWriteWorkspaceStore } from '../../write/write-workspace-store'
import { PapersLibraryView } from './PapersLibraryView'
import { PaperSearchView } from './discover/PaperSearchView'

vi.mock('../../paper/paper-space', async (original) => ({
  ...await original<typeof import('../../paper/paper-space')>(),
  ensurePaperSpace: async () => '/library',
  paperSpaceReadingSettings: () => ({ papersDir: 'papers' })
}))
vi.mock('./research/PaperResearchView', () => ({ PaperResearchView: () => 'Agent' }))
vi.mock('react-i18next', async (original) => ({
  ...await original<typeof import('react-i18next')>(),
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } })
}))

const query = 'https://doi.org/10.1234/Graph.X?from=library'
const hit = { key: 'doi:10.1234/graph.x', title: 'Graph Search', authors: ['Lee'],
  doi: '10.1234/graph.x', year: 2024, sources: ['openalex'], score: 1 }
const meta = { title: hit.title, doi: hit.doi, authors: hit.authors, year: '2024', slug: 'graph',
  version: 2, importedAt: '2025-05-01T00:00:00Z' }
const api = {
  paperSearch: vi.fn(async () => ({ ok: true, query, hits: [hit], sources: [{ source: 'openalex', count: 1, ms: 12 }] })),
  paperImport: vi.fn(async () => ({ ok: true, workspaceRoot: '/library', unitDir: 'papers/graph', meta })),
  paperDownloadPdf: vi.fn(async () => ({ ok: true, meta: { ...meta, pdfFile: 'graph.pdf' } })),
  paperLocalStateWrite: vi.fn(async () => ({ ok: true }))
}
let host: HTMLElement
let root: Root

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.clearAllMocks()
  Object.assign(window, { kunGui: api })
  window.localStorage.clear()
  usePaperSpaceStore.setState({ ...usePaperSpaceStore.getInitialState(), status: 'ready', workspaceRoot: '/library', loaded: true }, true)
  usePaperModeStore.setState(usePaperModeStore.getInitialState(), true)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  Reflect.deleteProperty(window, 'kunGui')
})

function button(label: string): HTMLButtonElement {
  const found = [...host.querySelectorAll('button')].find((node) =>
    (node.getAttribute('aria-label') || node.textContent)?.startsWith(label))
  if (!found) throw new Error(`Missing ${label}: ${host.textContent}`)
  return found
}

it('keeps batch actions and select-all scoped to the visible library rows', async () => {
  const longTag = 'Long tag '.repeat(25).trim()
  const items = ['one', 'two'].map((key, i) => ({
    key, libraryRoot: '/library', entry: {
      unitDir: `papers/${key}`, group: '', hasNotes: false, hasPdf: !i, interpretationCount: 0,
      meta: { ...meta, version: 2 as const, title: key, tags: i ? [longTag] : [] }
    }
  }))
  usePaperSpaceStore.setState({ items })
  await act(async () => root.render(h(PapersLibraryView)))
  const all = host.querySelector<HTMLInputElement>('thead input')!
  await act(async () => host.querySelector<HTMLInputElement>('tbody input')!.click())
  expect(all.indeterminate).toBe(true)
  expect(host.querySelector('[data-testid="paper-batch-bar"]')?.textContent).toContain('writePaperTrash')
  const toggle = button('mobileWorkPaperFilterSort')
  await act(async () => toggle.click())
  expect(toggle.getAttribute('aria-expanded')).toBe('true')
  const tag = host.querySelector<HTMLSelectElement>('select[aria-label="writePaperFilterTag"]')!
  await act(async () => {
    tag.value = longTag
    tag.dispatchEvent(new Event('change', { bubbles: true }))
    toggle.click()
  })
  expect(toggle.getAttribute('aria-expanded')).toBe('false')
  expect(host.querySelectorAll('tbody tr')).toHaveLength(1)
  expect(host.querySelector('[data-testid="paper-batch-bar"]')).toBeNull()
  await act(async () => all.click())
  expect(usePaperSpaceStore.getState().selection).toEqual(new Set(['one', 'two']))
  await act(async () => all.click())
  expect(usePaperSpaceStore.getState().selection).toEqual(new Set(['one']))
  await act(async () => button('paperSpaceClearFilters').click())
  await act(async () => button('writePaperClearSelection').click())
  expect(host.querySelectorAll('tbody tr')).toHaveLength(2)
  expect(all.indeterminate).toBe(false)
})

it('moves actual keyboard focus to the next hit and returns to that hit after inspecting details', async () => {
  useWriteWorkspaceStore.getState().setPaperResearch({ agentTab: false })
  usePaperModeStore.getState().patchDiscover({ quickRun: { query, sources: ['openalex'] } })
  api.paperSearch.mockResolvedValueOnce({ ok: true, query, sources: [{ source: 'openalex', count: 2, ms: 12 }],
    hits: [hit, { ...hit, key: 'doi:10.1234/next', doi: '10.1234/next', title: 'Next paper' }] })
  await act(async () => root.render(h(PaperSearchView)))
  const [first, second] = host.querySelectorAll<HTMLButtonElement>('[data-paper-detail]')
  vi.spyOn(HTMLElement.prototype, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList)
  const key = (value: string): void => {
    document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true }))
  }
  await act(async () => { first.focus(); first.click() })
  await act(async () => key('Escape'))
  expect(document.activeElement).toBe(first)
  await act(async () => key('ArrowDown'))
  expect(document.activeElement).toBe(second)
  // jsdom doesn't synthesize the native click for Enter on a focused button.
  await act(async () => (document.activeElement as HTMLButtonElement).click())
  expect(host.querySelector('aside')?.textContent).toContain('Next paper')
  await act(async () => key('Escape'))
  expect(document.activeElement).toBe(second)
  await act(async () => key('ArrowUp'))
  expect(document.activeElement).toBe(first)
  await act(async () => key('/'))
  expect(document.activeElement).toBe(host.querySelector('[role="search"] input'))
  await act(async () => key('ArrowDown'))
  expect(document.activeElement).toBe(first)
})

it('runs the library query once, saves without a PDF and finds the same paper under favorites after returning', async () => {
  useWriteWorkspaceStore.getState().setPaperResearch({ agentTab: true })
  usePaperSpaceStore.getState().setFilter({ query })
  await act(async () => root.render(h(PapersLibraryView)))
  await act(async () => button('paperSearchOnline').click())
  expect(usePaperSpaceStore.getState().view).toBe('discover:search')
  await act(async () => root.render(h(StrictMode, null, h(PaperSearchView))))
  expect(api.paperSearch).toHaveBeenCalledOnce()
  expect(api.paperSearch).toHaveBeenCalledWith(expect.objectContaining({ query }))
  expect(host.textContent).toContain(hit.title)
  await act(async () => button('paperFavorite').click())
  expect(api.paperImport).toHaveBeenCalledWith(expect.objectContaining({ metadataOnly: true }))
  expect(api.paperDownloadPdf).not.toHaveBeenCalled()
  expect(button('paperUnfavorite').getAttribute('aria-pressed')).toBe('true')
  await act(async () => {
    usePaperSpaceStore.getState().setView('library')
    root.render(h(PapersLibraryView))
  })
  await act(async () => button('paperFavorites').click())
  expect(host.textContent).toContain(hit.title)
  await act(async () => button('writePaperDownloadPdf').click())
  expect(host.querySelector('.papers-paper-meta')?.textContent).toContain('paperSpacePdfReady')
  await act(async () => button('paperUnfavorite').click())
  expect(host.textContent).toContain('paperSpaceNoResults')
  await act(async () => button('paperFavorites').click())
  expect(host.textContent).toContain(hit.title)
  expect(api.paperImport).toHaveBeenCalledOnce()
  expect(api.paperDownloadPdf).toHaveBeenCalledOnce()
})

function sampleLibrary() {
  return Array.from({ length: 8 }, (_, i) => ({
    key: `k${i}`, libraryRoot: i === 1 ? '/legacy' : '/library', entry: {
      unitDir: `papers/p${i}`, group: '', hasNotes: false, hasPdf: i < 5, favorite: i < 2, interpretationCount: 0,
      meta: { ...meta, version: 2 as const, title: `Retrieval ${i}`, doi: `10.1234/test.${i}`, year: '2025',
        pdfFile: i < 5 ? 'paper.pdf' : undefined, venue: i === 0 ? 'NeurIPS' : i === 4 ? 'ICLR' : 'Journal' }
    }
  }))
}

it('exports exactly two visible favorites across roots, reserves all keys, and never defaults empty results to the library', async () => {
  const items = sampleLibrary()
  const create = vi.fn(async (_input: { content: string }) => ({ ok: true }))
  const read = vi.fn(async ({ unitDir }: { unitDir: string }) => ({ ok: true, meta: items.find((x) => x.entry.unitDir === unitDir)!.entry.meta }))
  Object.assign(window, { kunGui: { ...api, createWorkspaceFile: create, paperExportBibtex: read } })
  usePaperSpaceStore.setState({ items, selection: new Set(['k5']) })
  usePaperSpaceStore.getState().setFilter({ favoritesOnly: true })
  await act(async () => root.render(h(PapersLibraryView)))
  await act(async () => button('paperSpaceExportCitations').click())
  expect(button('paperExportSelected (0)').disabled).toBe(true)
  expect(button('paperExportAll (8)').disabled).toBe(false)
  expect(create).not.toHaveBeenCalled()
  await act(async () => button('paperExportVisible (2)').click())
  expect(read).toHaveBeenCalledTimes(2)
  expect(read).toHaveBeenCalledWith({ workspaceRoot: '/legacy', unitDir: 'papers/p1' })
  expect(create).toHaveBeenCalledTimes(1)
  const entries = parseBibtexEntries(create.mock.calls[0][0].content)
  expect(entries.map((x) => x.fields.doi).sort()).toEqual(['10.1234/test.0', '10.1234/test.1'])
  expect(entries.map((x) => x.citeKey)).toEqual(['lee2025retrieval', 'lee2025retrieval-b'])
  await act(async () => { usePaperSpaceStore.getState().setFilter({ query: 'none' }) })
  await act(async () => button('paperSpaceExportCitations').click())
  expect(button('paperExportVisible (0)').disabled).toBe(true)
  expect(create).toHaveBeenCalledTimes(1)
})

it('round-trips a sorted, filtered 8→4 list with just one visible selection for both citations and deep research', async () => {
  const items = sampleLibrary()
  const hits = items.map(({ entry, key }, i) => ({ ...hit, key, title: entry.meta.title, doi: entry.meta.doi,
    sources: i === 1 ? ['venues'] : ['openalex'], venue: entry.meta.venue, year: 2010 + i,
    pdfUrl: i % 2 === 0 ? `https://example.test/${i}.pdf` : undefined }))
  const copy = vi.fn(async (_value: string) => undefined)
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: copy } })
  usePaperSpaceStore.setState({ items, entriesByRoot: { '/library': items.filter((x) => x.libraryRoot === '/library').map((x) => x.entry), '/legacy': [items[1].entry] } })
  useWriteWorkspaceStore.getState().setPaperResearch({ agentTab: false })
  usePaperModeStore.getState().patchDiscover({ quickRun: { query: 'topic', sources: ['openalex'] } })
  api.paperSearch.mockResolvedValueOnce({ ok: true, query: 'topic', sources: [{ source: 'openalex', count: 8, ms: 1 }], hits })
  await act(async () => root.render(h(PaperSearchView)))
  const keys = () => Array.from(host.querySelectorAll<HTMLElement>('[data-hit-key]'), (el) => el.dataset.hitKey)
  const click = async (label: string) => act(async () => button(label).click())
  expect(keys()).toHaveLength(8)
  for (const i of [1, 4]) await act(async () => host.querySelector<HTMLButtonElement>(`[data-hit-key="k${i}"] [role="checkbox"]`)!.click())
  await click('mobileWorkPaperFilterSort')
  await click('writePaperSearchFilterHasPdf')
  expect(keys()).toEqual(['k0', 'k1', 'k2', 'k3', 'k4'])
  await click('writePaperSearchFilterHasPdf')
  await click('writePaperSearchFilterVenue')
  expect(keys()).toEqual(['k0', 'k4'])
  await click('writePaperSearchFilterVenue')
  await click('paperSearchOnlinePdf')
  await click('writePaperSearchSort_year')
  expect(keys()).toEqual(['k6', 'k4', 'k2', 'k0'])
  const row = () => host.querySelector<HTMLButtonElement>('[data-hit-key="k4"] [data-paper-detail]')!
  await act(async () => row().click())
  const view = usePaperModeStore.getState().discover.resultsView
  await act(async () => {
    button('paperReadPdf: Retrieval 4').click()
    await vi.waitFor(() => expect(usePaperSpaceStore.getState().readerKey).toContain('papers/p4'))
  })
  await act(async () => root.render(null))
  await act(async () => root.render(h(PaperSearchView)))
  expect(usePaperModeStore.getState().discover.resultsView).toEqual(view)
  expect(document.activeElement).toBe(row())
  expect(host.querySelector('aside')?.textContent).toContain('Retrieval 4')
  expect(keys()).toEqual(['k6', 'k4', 'k2', 'k0'])
  expect(host.querySelectorAll('[data-checked="true"]')).toHaveLength(1)
  await click('BibTeX')
  expect(parseBibtexEntries(copy.mock.calls[0][0]).map((x) => x.fields.doi)).toEqual(['10.1234/test.4'])
  await click('paperSearchSeedAgent')
  const draft = usePaperModeStore.getState().discover.researchDraft
  expect(draft?.query).toContain('Retrieval 4')
  expect(draft?.query).not.toContain('Retrieval 1')
  await act(async () => { useWriteWorkspaceStore.getState().setPaperResearch({ agentTab: false }) })
  expect(keys()).toEqual(['k6', 'k4', 'k2', 'k0'])
  await act(async () => runQuickSearch(usePaperModeStore.getState().discover.searchRequest!, { source: 'openalex' }))
  expect(usePaperModeStore.getState().discover.resultsView).toEqual(view)
  await act(async () => runQuickSearch({ query: 'other', sources: ['openalex'] }))
  expect(usePaperModeStore.getState().discover.resultsView).toBeUndefined()
  expect(host.querySelector('[data-checked="true"]')).toBeNull()
  Reflect.deleteProperty(navigator, 'clipboard')
})
