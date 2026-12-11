import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { findPaperUnitByIds, importPaperUnit, listPaperUnitsDeep, resolvePaperImportSource } from './paper-unit-service'
import { importPaperBibtex } from './paper-library-service'
import { paperImportSourceForUnit } from './paper-import-sources'
import { identifyLocalPdf } from './paper-identify-service'
import { readPaperLocalLibraryState, writePaperLocalUnitState } from './paper-local-state-store'

const arxivMocks = vi.hoisted(() => ({
  fetchArxivMeta: vi.fn(),
  downloadArxivPdf: vi.fn(),
  downloadArxivPdfFromUrl: vi.fn()
}))
const coolMocks = vi.hoisted(() => ({
  fetchCoolPageMeta: vi.fn()
}))
vi.mock('./paper-identify-service', () => ({ identifyLocalPdf: vi.fn(async () => ({})) }))
vi.mock('./arxiv-client', () => arxivMocks)
vi.mock('./coolpapers-client', () => coolMocks)
let root: string
let fixed: string
let legacy: string
beforeEach(async () => {
  vi.clearAllMocks()
  root = await mkdtemp(join(tmpdir(), 'kun-single-paper-space-'))
  fixed = join(root, 'fixed')
  legacy = join(root, 'legacy')
  await Promise.all([mkdir(join(fixed, 'papers'), { recursive: true }), mkdir(join(legacy, 'papers', 'old-group'), { recursive: true })])
})
afterEach(async () => { await rm(root, { recursive: true, force: true }) })

async function oldUnit(): Promise<string> {
  const dir = join(legacy, 'papers', 'old-group', 'a')
  await mkdir(join(dir, 'marks'), { recursive: true })
  await writeFile(join(dir, 'paper.json'), JSON.stringify({ version: 2, slug: 'a', title: 'User edited title', authors: ['Author'],
    arxivId: '2401.12345', doi: '10.1234/example', year: '2025', pdfFile: 'original.pdf', importedAt: '2025-01-01T00:00:00Z', tags: ['keep'] }))
  await writeFile(join(dir, 'NOTES.md'), 'Private edited notes\n')
  await writeFile(join(dir, 'marks', 'notes.json'), '{"private":"mark"}')
  await writeFile(join(dir, 'original.pdf'), '%PDF-original-user-bytes')
  return dir
}

describe('fixed-space import and legacy-source reuse', () => {
  it('reuses legacy arXiv identities without moving files or replacing notes, marks, metadata or PDFs', async () => {
    const dir = await oldUnit()
    const before = await Promise.all(['paper.json', 'NOTES.md', 'marks/notes.json', 'original.pdf'].map((file) => readFile(join(dir, file), 'utf8')))
    const result = await importPaperUnit(join(fixed, 'papers'), { kind: 'arxiv', arxivId: '2401.12345v2' }, {}, {
      dedupeRootAbs: join(fixed, 'papers'), dedupeRootsAbs: [join(legacy, 'papers')]
    })
    expect(result).toMatchObject({ unitDir: dir, reused: true, meta: { title: 'User edited title' } })
    expect(await Promise.all(['paper.json', 'NOTES.md', 'marks/notes.json', 'original.pdf'].map((file) => readFile(join(dir, file), 'utf8')))).toEqual(before)
    expect(await listPaperUnitsDeep(join(fixed, 'papers'))).toEqual([])
    expect(paperImportSourceForUnit([{ workspaceRoot: fixed, papersAbs: join(fixed, 'papers') },
      { workspaceRoot: legacy, papersAbs: join(legacy, 'papers') }], fixed, result.unitDir)).toBe(legacy)
  })

  it('returns a successful reused BibTeX result with its source root, preserving edited content', async () => {
    const dir = await oldUnit()
    const result = await importPaperBibtex(fixed, join(fixed, 'papers'), '@article{incoming,title={Different title},doi={10.1234/EXAMPLE}}',
      undefined, join(fixed, 'papers'), [{ workspaceRoot: legacy, papersAbs: join(legacy, 'papers') }])
    expect(result).toMatchObject({ imported: 0, skipped: 1, entries: [{ ok: true, reused: true, workspaceRoot: legacy, unitDir: 'papers/old-group/a' }] })
    expect(await readFile(join(dir, 'NOTES.md'), 'utf8')).toBe('Private edited notes\n')
    expect(await listPaperUnitsDeep(join(fixed, 'papers'))).toEqual([])
  })

  it('serializes concurrent BibTeX allocations and also deduplicates entries in the same file', async () => {
    const entry = '@article{same,title={Concurrent Paper},year={2026},doi={10.1234/concurrent}}'
    const [first, second] = await Promise.all([
      importPaperBibtex(fixed, join(fixed, 'papers'), `${entry}\n${entry}`),
      importPaperBibtex(fixed, join(fixed, 'papers'), entry)
    ])
    expect(first.imported + second.imported).toBe(1)
    expect(first.entries.every((item) => item.ok)).toBe(true)
    expect(await listPaperUnitsDeep(join(fixed, 'papers'))).toHaveLength(1)
  })

  it('reuses identical local PDFs imported through different file names', async () => {
    const a = join(root, 'source-a.pdf')
    const b = join(root, 'source-b.pdf')
    await Promise.all([writeFile(a, '%PDF-1.4 same bytes'), writeFile(b, '%PDF-1.4 same bytes')])
    const first = await importPaperUnit(join(fixed, 'papers'), { kind: 'local', localPdfPath: a }, {}, { dedupeRootAbs: join(fixed, 'papers') })
    await writeFile(join(first.unitDir, 'NOTES.md'), 'User notes')
    const second = await importPaperUnit(join(fixed, 'papers'), { kind: 'local', localPdfPath: b }, {}, { dedupeRootAbs: join(fixed, 'papers') })
    expect(second).toMatchObject({ reused: true, unitDir: first.unitDir })
    expect(await readFile(join(first.unitDir, 'NOTES.md'), 'utf8')).toBe('User notes')
    expect(await readdir(join(fixed, 'papers'))).toHaveLength(1)
  })

  it('deduplicates Unicode title/year identities without conflating different titles', async () => {
    const result = await importPaperBibtex(fixed, join(fixed, 'papers'), [
      '@article{a,title={中文论文甲},year={2026}}',
      '@article{b,title={中文论文甲},year={2026}}',
      '@article{c,title={中文论文乙},year={2026}}'
    ].join('\n'))
    expect(result.imported).toBe(2)
    expect(result.skipped).toBe(1)
  })

  it('does not treat a similarly prefixed directory as the source of a unit', () => {
    expect(paperImportSourceForUnit([{ workspaceRoot: fixed, papersAbs: join(fixed, 'papers') }], legacy,
      `${fixed}-other/papers/a`)).toBe(legacy)
  })

  it('deduplicates bare arXiv imports after fetching metadata when existing unit lacks arxivId', async () => {
    const dir = join(fixed, 'papers', 'existing-doi')
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, 'paper.json'), JSON.stringify({
      version: 2, slug: 'existing-doi', title: 'Representation Collapse Study', authors: ['Author'],
      year: '2026', doi: '10.1234/collapse', pdfFile: 'existing-doi.pdf', importedAt: '2026-12-07T00:00:00Z'
    }))
    arxivMocks.fetchArxivMeta.mockResolvedValueOnce({
      arxivId: '2612.00001',
      title: 'Representation Collapse Study',
      authors: ['Author'],
      year: '2026',
      doi: '10.1234/COLLAPSE',
      pdfUrl: 'https://arxiv.org/pdf/2612.00001',
      sourceUrl: 'https://arxiv.org/abs/2612.00001'
    })

    const result = await importPaperUnit(join(fixed, 'papers'), { kind: 'arxiv', arxivId: '2612.00001' }, {}, {
      dedupeRootAbs: join(fixed, 'papers')
    })
    expect(result).toMatchObject({ unitDir: dir, reused: true })
    expect(arxivMocks.downloadArxivPdf).not.toHaveBeenCalled()
    expect(await listPaperUnitsDeep(join(fixed, 'papers'))).toHaveLength(1)
  })

  it('deduplicates venue imports after fetching metadata by normalized title and year', async () => {
    const dir = join(fixed, 'papers', 'existing-arxiv')
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, 'paper.json'), JSON.stringify({
      version: 1, slug: 'existing-arxiv', title: 'Representation Collapse Study', authors: ['Author'],
      year: '2026', arxivId: '2612.00001', pdfFile: 'existing-arxiv.pdf', importedAt: '2026-12-07T00:00:00Z'
    }))
    coolMocks.fetchCoolPageMeta.mockResolvedValueOnce({
      title: 'Representation Collapse: Study!',
      authors: ['Author'],
      date: '2026-05-01',
      pdfUrl: 'https://example.org/paper.pdf'
    })

    const result = await importPaperUnit(join(fixed, 'papers'), { kind: 'venue', coolId: '1234@ICLR' }, {}, {
      dedupeRootAbs: join(fixed, 'papers')
    })
    expect(result).toMatchObject({ unitDir: dir, reused: true })
    expect(arxivMocks.downloadArxivPdfFromUrl).not.toHaveBeenCalled()
    expect(await listPaperUnitsDeep(join(fixed, 'papers'))).toHaveLength(1)
  })

  it('normalizes arXiv prefixes, version casing, and old-style casing across BibTeX and id lookup', async () => {
    await oldUnit()
    const bibResult = await importPaperBibtex(
      fixed,
      join(fixed, 'papers'),
      '@article{dup,title={Other Title},eprint={arXiv:2401.12345V3}}\n@article{fresh,title={Old Style},eprint={arXiv:hep-th/9901001v2}}',
      undefined,
      join(fixed, 'papers'),
      [{ workspaceRoot: legacy, papersAbs: join(legacy, 'papers') }]
    )
    expect(bibResult.skipped).toBe(1)
    expect(bibResult.imported).toBe(1)
    expect(bibResult.entries[0]).toMatchObject({ ok: true, reused: true, workspaceRoot: legacy })
    expect(bibResult.entries[1].meta?.arxivId).toBe('hep-th/9901001')

    const hit = await findPaperUnitByIds(join(fixed, 'papers'), { arxivId: 'arXiv:HEP-TH/9901001V5' }, true)
    expect(hit?.meta.arxivId).toBe('hep-th/9901001')
  })

  it('maps 10.48550/arXiv DOIs to arXiv across resolution, unit import, and BibTeX', async () => {
    await oldUnit()
    expect(resolvePaperImportSource({ input: 'https://doi.org/10.48550/arXiv.2401.12345v3' })).toEqual({
      kind: 'arxiv',
      arxivId: '2401.12345',
      sourceUrl: 'https://doi.org/10.48550/arXiv.2401.12345v3'
    })

    const reused = await importPaperUnit(join(fixed, 'papers'), { kind: 'doi', doi: '10.48550/ARXIV.2401.12345v2' }, {}, {
      dedupeRootAbs: join(fixed, 'papers'),
      dedupeRootsAbs: [join(legacy, 'papers')]
    })
    expect(reused.reused).toBe(true)

    const bib = await importPaperBibtex(
      fixed,
      join(fixed, 'papers'),
      [
        '@article{dup,title={Unrelated},doi={10.48550/arXiv.2401.12345}}',
        '@article{fresh,title={Preprint Only},doi={10.48550/arXiv.2501.00007v2}}'
      ].join('\n'),
      undefined,
      join(fixed, 'papers'),
      [{ workspaceRoot: legacy, papersAbs: join(legacy, 'papers') }]
    )
    expect(bib.skipped).toBe(1)
    expect(bib.imported).toBe(1)
    expect(bib.entries[1].meta?.arxivId).toBe('2501.00007')
  })

  it('deduplicates yearless sourceUrl and titles symmetrically without false-matching local PDF titleGuess', async () => {
    const existingDir = join(fixed, 'papers', 'existing-url')
    await mkdir(existingDir, { recursive: true })
    await writeFile(join(existingDir, 'paper.json'), JSON.stringify({
      version: 2, slug: 'existing-url', title: 'Introduction', authors: ['Author'],
      sourceUrl: 'https://Example.ORG/blog/paper/', pdfFile: 'p.pdf', importedAt: '2026-12-07T00:00:00Z'
    }))

    const byUrl = await importPaperUnit(join(fixed, 'papers'), { kind: 'url', url: 'https://example.org/blog/paper#sec-1' }, {}, {
      dedupeRootAbs: join(fixed, 'papers')
    })
    expect(byUrl).toMatchObject({ reused: true, unitDir: existingDir })

    const byYearlessTitle = await findPaperUnitByIds(join(fixed, 'papers'), { title: 'Introduction', year: '2026' }, true)
    expect(byYearlessTitle?.dir).toBe(existingDir)

    const localPdf = join(root, 'unrelated.pdf')
    await writeFile(localPdf, '%PDF-1.4 unique local bytes')
    vi.mocked(identifyLocalPdf).mockResolvedValueOnce({ titleGuess: 'Introduction' })
    const localImported = await importPaperUnit(join(fixed, 'papers'), { kind: 'local', localPdfPath: localPdf }, {}, {
      dedupeRootAbs: join(fixed, 'papers')
    })
    expect(localImported.reused).toBe(false)
    expect(localImported.unitDir).not.toBe(existingDir)
  })

  it('extracts explicit arXiv watermarks/DOIs while ignoring bare numbers and references tail', async () => {
    const actual = await vi.importActual<typeof import('./paper-identify-service')>('./paper-identify-service')
    expect(actual.extractIdsFromText('Table 1 reports score 2401.12345 and loss 1905.0001.\nReferences\narXiv:2301.99999')).toEqual({
      doi: undefined,
      arxivId: undefined
    })
    expect(actual.extractIdsFromText('Inspired by arXiv:2301.00001.\narXiv:2502.54321v2 [cs.CL]')).toEqual({
      doi: undefined,
      arxivId: '2502.54321'
    })
    expect(actual.extractIdsFromText('DOI: 10.48550/arXiv.2503.11111v1.')).toEqual({
      doi: '10.48550/arXiv.2503.11111v1',
      arxivId: '2503.11111'
    })
  })

  it('merges concurrent local unit state writes across flushes without clobbering fields', async () => {
    vi.useFakeTimers()
    try {
      const userData = join(root, 'userdata')
      await Promise.all([
        writePaperLocalUnitState(userData, fixed, 'papers/a', { lastOpenedAt: '2026-12-08T10:00:00Z' }),
        writePaperLocalUnitState(userData, fixed, 'papers/a', { lastPage: 7 }),
        writePaperLocalUnitState(userData, fixed, 'papers/a', { pageCount: 24 })
      ])
      await vi.advanceTimersByTimeAsync(2_100)
      await writePaperLocalUnitState(userData, fixed, 'papers/a', { lastOpenedAt: '2026-12-08T11:00:00Z' })
      await vi.advanceTimersByTimeAsync(2_100)
      const state = await readPaperLocalLibraryState(userData, fixed)
      expect(state.units['papers/a']).toEqual({
        lastOpenedAt: '2026-12-08T11:00:00Z',
        lastPage: 7,
        pageCount: 24
      })
    } finally {
      vi.useRealTimers()
    }
  })
})
