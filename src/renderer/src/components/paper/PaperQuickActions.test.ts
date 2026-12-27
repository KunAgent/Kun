/** @vitest-environment jsdom */
import { act, createElement as h, Fragment } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PaperSearchHit } from '@shared/paper/paper-search'
import { buildLibraryIndex, candidateFromSearchHit, useLibraryIndex } from '../../paper/paper-import-candidates'
import { filterPaperEntries } from '../../paper/paper-library-filter'
import { emptyPaperLibraryFilter } from '../../paper/paper-mode-store'
import { runPaperAction, usePaperQuickActions } from '../../paper/paper-quick-actions'
import { usePaperSpaceStore, type PaperSpaceItem } from '../../paper/paper-space-store'
import { PaperQuickActions } from './PaperQuickActions'

const open = vi.hoisted(() => vi.fn())
vi.mock('../../paper/paper-space', () => ({
  ensurePaperSpace: async () => '/library', paperSpaceReadingSettings: () => ({ papersDir: 'papers' }),
  openPaperSpaceItem: open, refreshPaperSpace: vi.fn(async () => undefined)
}))
vi.mock('../../i18n', () => ({ default: { t: (key: string) => key, language: 'en' } }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))

const paperImport = vi.fn()
const paperDownloadPdf = vi.fn()
const paperLocalStateWrite = vi.fn()
const hit: PaperSearchHit = { key: 'doi:10.1234/x', title: 'Graph Search', authors: ['Lee'],
  doi: '10.1234/x', arxivId: '2401.12345', year: 2024, score: 1, sources: ['openalex'] }
const meta = { version: 2 as const, slug: 'graph', title: hit.title, authors: hit.authors, doi: hit.doi,
  arxivId: hit.arxivId, year: '2024', importedAt: '2025-05-01T00:00:00Z' }
const pdf = { ok: true, meta: { ...meta, pdfFile: 'graph.pdf' } }
const items = () => usePaperSpaceStore.getState().items
const candidate = () => candidateFromSearchHit(hit, new Map())
let root: Root
let host: HTMLElement
function Views() {
  const index = useLibraryIndex()
  const item = usePaperSpaceStore((s) => s.items[0])
  return h(Fragment, null,
    h(PaperQuickActions, { target: candidateFromSearchHit(hit, index) }),
    item && h(PaperQuickActions, { target: item, placement: 'library' }),
    item && h(PaperQuickActions, { target: item, placement: 'reader' }))
}
function button(where: string, label: string): HTMLButtonElement {
  const elements = host.querySelectorAll<HTMLButtonElement>(`[data-paper-quick-actions="${where}"] button`)
  const found = [...elements].find((el) => (el.ariaLabel ?? el.getAttribute('aria-label') ?? el.textContent)?.startsWith(label))
  if (!found) throw new Error(`Missing ${where}: ${label}; ${host.textContent}`)
  return found
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.resetAllMocks()
  host = document.createElement('div')
  root = createRoot(host)
  usePaperSpaceStore.setState(usePaperSpaceStore.getInitialState(), true)
  usePaperQuickActions.setState({ jobs: {} })
  Object.assign(window, { kunGui: { paperImport, paperDownloadPdf, paperLocalStateWrite } })
  paperImport.mockResolvedValue({ ok: true, unitDir: 'papers/graph', workspaceRoot: '/library', meta })
  paperLocalStateWrite.mockResolvedValue({ ok: true })
  paperDownloadPdf.mockResolvedValue(pdf)
})
afterEach(() => {
  act(() => root.unmount())
  vi.unstubAllGlobals()
  Reflect.deleteProperty(window, 'kunGui')
})

describe('paper quick actions across search, library and reader', () => {
  it('saves offline, toggles across all views and keeps the metadata and PDF when unstarring', async () => {
    await act(async () => root.render(h(Views)))
    await act(async () => button('result', 'paperFavorite').click())
    expect(paperImport).toHaveBeenCalledWith(expect.objectContaining({ metadataOnly: true, parentDir: 'papers', workspaceRoot: '/library' }))
    expect(paperDownloadPdf).not.toHaveBeenCalled()
    // A fresh import has only the generated NOTES.md template, not personal notes.
    expect(items()[0].entry.hasNotes).toBe(false)
    expect(paperLocalStateWrite).toHaveBeenCalledWith({ libraryRoot: '/library', unitRelDir: 'papers/graph', patch: { favoriteFor: meta.importedAt } })
    expect(host.querySelectorAll('[aria-pressed=true]')).toHaveLength(3)
    await act(async () => button('library', 'writePaperDownloadPdf').click())
    await act(async () => button('result', 'paperReadPdf').click())
    expect(open).toHaveBeenCalledWith(expect.objectContaining({ libraryRoot: '/library', entry: expect.objectContaining({ hasPdf: true }) }))
    await act(async () => button('reader', 'paperUnfavorite').click())
    expect(host.querySelectorAll('[aria-pressed=true]')).toHaveLength(0)
    expect(items()[0].entry).toMatchObject({ favorite: false, hasNotes: false, hasPdf: true, meta: { pdfFile: 'graph.pdf' } })
    expect(paperImport).toHaveBeenCalledTimes(1)
  })

  it('shares in-flight downloads, allows starring meanwhile, and retries a failed PDF in place', async () => {
    let finish!: (value: unknown) => void
    paperDownloadPdf.mockReturnValueOnce(new Promise((resolve) => { finish = resolve }))
    await act(async () => root.render(h(Views)))
    await act(async () => button('result', 'writePaperDownloadPdf').click())
    expect(button('reader', 'paperPdfDownloading').disabled).toBe(true)
    const other = runPaperAction(items()[0], 'download')
    await act(async () => button('reader', 'paperFavorite').click())
    expect(items()[0].entry.favorite).toBe(true)
    expect(paperDownloadPdf).toHaveBeenCalledTimes(1)
    await act(async () => { finish({ ok: false, code: 'not-found', message: 'not available' }); await other })
    expect(host.textContent).toContain('paperNoPdfSource')
    await act(async () => button('result', 'paperPdfRetry').click())
    expect(host.textContent).not.toContain('paperPdfRetry')
    expect(paperDownloadPdf).toHaveBeenCalledTimes(2)
    expect(paperImport).toHaveBeenCalledTimes(1)
    expect(items()[0].entry).toMatchObject({ hasPdf: true, favorite: true })
  })

  it('never displays a successful star if persistence failed; retry reuses the saved record', async () => {
    paperLocalStateWrite.mockResolvedValueOnce({ ok: false, message: 'disk full' })
    await act(async () => root.render(h(Views)))
    await act(async () => button('result', 'paperFavorite').click())
    expect(items()[0].entry.favorite).toBeFalsy()
    expect(host.querySelector('[role=alert]')).not.toBeNull()
    await act(async () => button('result', 'paperFavorite').click())
    expect(items()[0].entry.favorite).toBe(true)
    expect(paperImport).toHaveBeenCalledTimes(1)
    expect(host.querySelector('[role=alert]')).toBeNull()
  })

  it('coalesces repeated clicks before saving and scopes matching and filters to the correct work', async () => {
    const initial = runPaperAction(candidate(), 'favorite')
    expect(runPaperAction(candidate(), 'favorite')).toBe(initial)
    await initial
    expect(paperImport).toHaveBeenCalledTimes(1)
    const entries = items().map((item) => item.entry)
    const index = buildLibraryIndex(entries)
    expect(candidateFromSearchHit({ ...hit, arxivId: undefined, doi: '10.1234/y' }, index).owned).toBeUndefined()
    for (const query of ['lee 2024 graph', 'https://doi.org/10.1234/X', 'https://arxiv.org/pdf/2401.12345v2.pdf']) {
      const filters = { ...emptyPaperLibraryFilter(), query, favoritesOnly: true }
      expect(filterPaperEntries(entries, { ...filters, pdf: 'missing' })).toHaveLength(1)
      expect(filterPaperEntries(entries, { ...filters, pdf: 'ready' })).toHaveLength(0)
    }
  })

  it('does not apply a delayed result to another paper that reused the folder', async () => {
    await runPaperAction(candidate(), 'favorite')
    const original = items()[0]
    const replacement: PaperSpaceItem = { ...original, entry: { ...original.entry, favorite: false,
      meta: { ...meta, title: 'Replacement', importedAt: '2026-01-01T00:00:00Z' } } }
    paperDownloadPdf.mockImplementationOnce(async () => {
      usePaperSpaceStore.setState({ items: [replacement], entriesByRoot: { '/library': [replacement.entry] } })
      return pdf
    })
    await runPaperAction(original, 'download')
    expect(items()[0].entry).toEqual(replacement.entry)
  })
})
