import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { paperImportPayloadSchema } from '../../ipc/app-ipc-schemas/paper'
import { paperLocalStateWritePayloadSchema } from '../../ipc/app-ipc-schemas/paper-library'
import { readPaperLocalLibraryState, writePaperLocalUnitState } from './paper-local-state-store'
import { importPaperUnit, listPaperUnitsDeep } from './paper-unit-service'
import { scanPaperLibrary, scannedUnitToEntry } from './paper-library-service'
import { backfillPaperPdf } from './paper-pdf-backfill'
import { downloadVerifiedOaPdf } from './paper-oa-import'
import { downloadArxivPdf } from './arxiv-client'

vi.mock('./arxiv-client', () => ({ downloadArxivPdf: vi.fn() }))
vi.mock('./paper-oa-import', () => ({ downloadVerifiedOaPdf: vi.fn(), isPaperOaAbort: () => false }))
let root: string
let papers: string
beforeEach(async () => {
  vi.resetAllMocks()
  root = await mkdtemp(join(tmpdir(), 'kun-search-save-'))
  papers = join(root, 'papers')
})
afterEach(async () => { await rm(root, { recursive: true, force: true }) })

function save(doi?: string, arxivId?: string) {
  const payload = paperImportPayloadSchema.parse({
    workspaceRoot: root, input: doi ?? arxivId ?? '', metadataOnly: true,
    requestId: 'search', meta: { title: 'Finding Papers', authors: ['Lin'], doi, arxivId }
  })
  return importPaperUnit(papers, { kind: 'metadata' }, {}, { prefetched: payload.meta })
}

describe('saving a search hit independently of PDF availability', () => {
  it('saves offline, serializes duplicate clicks and does not conflate distinct DOIs with the same title', async () => {
    const results = await Promise.all([save('10.1234/a'), save('10.1234/A')])
    expect(results.filter((result) => result.reused)).toHaveLength(1)
    expect(results[0].unitDir).toBe(results[1].unitDir)
    await save('10.1234/b')
    expect(await listPaperUnitsDeep(papers)).toHaveLength(2)
    expect(downloadVerifiedOaPdf).not.toHaveBeenCalled()
    expect(downloadArxivPdf).not.toHaveBeenCalled()
  })

  it('persists a title-only favorite immediately and independently of reading progress; unstar keeps files', async () => {
    const { unitDir } = await save()
    const [unit] = await scanPaperLibrary(root, papers)
    const star = async (favoriteFor: string | null) => {
      const { patch } = paperLocalStateWritePayloadSchema.parse({ libraryRoot: root, unitRelDir: unit.unitDir, patch: { favoriteFor } })
      return writePaperLocalUnitState(root, root, unit.unitDir, patch)
    }
    await Promise.all([writePaperLocalUnitState(root, root, unit.unitDir, { lastPage: 4 }), star(unit.meta.importedAt)])
    const local = (await readPaperLocalLibraryState(root, root)).units[unit.unitDir]
    expect(scannedUnitToEntry(unit, local)).toMatchObject({ favorite: true, lastPage: 4, hasPdf: false })
    expect(scannedUnitToEntry({ ...unit, meta: { ...unit.meta, importedAt: 'replacement' } }, local).favorite).toBeFalsy()
    await star(null)
    const after = (await readPaperLocalLibraryState(root, root)).units[unit.unitDir]
    expect(scannedUnitToEntry(unit, after).favorite).toBeFalsy()
    expect(after.lastPage).toBe(4)
    expect(await readFile(join(unitDir, 'NOTES.md'), 'utf8')).toContain('Finding Papers')
  })

  it('reports a failed shared disk write to every concurrent favorite instead of showing a false success', async () => {
    await writeFile(join(root, 'paper-library'), 'not a directory')
    const outcomes = await Promise.allSettled(['a', 'b'].map((unit) =>
      writePaperLocalUnitState(root, root, unit, { favoriteFor: '2025-05-01T00:00:00Z' })))
    expect(outcomes.map((outcome) => outcome.status)).toEqual(['rejected', 'rejected'])
  })

  it('does not replace an unreadable local state file when starring a paper', async () => {
    await writePaperLocalUnitState(root, root, 'a', { favoriteFor: '2025-05-01T00:00:00Z' })
    const folder = join(root, 'paper-library')
    const file = join(folder, (await readdir(folder))[0])
    await writeFile(file, '{incomplete')
    await expect(writePaperLocalUnitState(root, root, 'b', { favoriteFor: 'later' })).rejects.toThrow()
    expect(await readFile(file, 'utf8')).toBe('{incomplete')
  })

  it('leaves metadata and notes intact when OA verification fails, then retries on the same unit', async () => {
    const { unitDir } = await save('10.1234/a')
    await writeFile(join(unitDir, 'NOTES.md'), 'keep me')
    vi.mocked(downloadVerifiedOaPdf).mockResolvedValueOnce({ status: 'rejected', tried: 1 })
      .mockResolvedValueOnce({ status: 'ok', pdf: Buffer.from('%PDF-test'), via: 'unpaywall', url: 'https://example.org/a.pdf' })
    await expect(backfillPaperPdf(unitDir)).rejects.toThrow('verify')
    expect((await readdir(unitDir)).sort()).toEqual(['NOTES.md', 'paper.json'])
    const [first, second] = await Promise.all([backfillPaperPdf(unitDir), backfillPaperPdf(unitDir)])
    expect(first.pdfFile).toBeTruthy()
    expect(second).toEqual(first)
    expect(downloadVerifiedOaPdf).toHaveBeenCalledTimes(2)
    expect(await readFile(join(unitDir, first.pdfFile!), 'utf8')).toBe('%PDF-test')
    expect(await readFile(join(unitDir, 'NOTES.md'), 'utf8')).toBe('keep me')
  })

  it('checks queued identity before fetching, and verifies updated PDF hints against the saved paper', async () => {
    const { unitDir, meta } = await save('10.1234/a')
    await expect(backfillPaperPdf(unitDir, {}, { expectedImportedAt: 'earlier' })).rejects.toThrow('changed')
    expect(downloadVerifiedOaPdf).not.toHaveBeenCalled()
    const pdfUrl = 'https://example.org/new.pdf'
    vi.mocked(downloadVerifiedOaPdf).mockResolvedValueOnce({ status: 'none' })
    await expect(backfillPaperPdf(unitDir, {}, { expectedImportedAt: meta.importedAt, pdfUrl })).rejects.toThrow('open-access')
    expect(downloadVerifiedOaPdf).toHaveBeenCalledWith(expect.objectContaining({ pdfUrl, doi: meta.doi }),
      expect.objectContaining({ title: meta.title, doi: meta.doi }), {})
    expect(await readFile(join(unitDir, 'paper.json'), 'utf8')).not.toContain(pdfUrl)
  })

  it('never replaces a file added during the network wait', async () => {
    const { unitDir, meta } = await save(undefined, '2401.12345v2')
    const file = join(unitDir, `${meta.slug}.pdf`)
    vi.mocked(downloadArxivPdf).mockImplementationOnce(async () => {
      await writeFile(file, 'private')
      return Buffer.from('%PDF-download')
    })
    await expect(backfillPaperPdf(unitDir)).rejects.toThrow()
    expect(await readFile(file, 'utf8')).toBe('private')
    expect((await readdir(unitDir)).some((name) => name.endsWith('.part'))).toBe(false)
  })
})
