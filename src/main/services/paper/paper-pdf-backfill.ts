import { randomUUID } from 'node:crypto'
import { basename, join } from 'node:path'
import { link, lstat, unlink, writeFile } from 'node:fs/promises'
import type { PaperUnitMetaV2 } from '../../../shared/paper/paper-meta-v2'
import { arxivIdFromDoi } from '../../../shared/paper/paper-ids'
import { downloadArxivPdf } from './arxiv-client'
import { withPaperImportLock } from './paper-import-lock'
import { downloadVerifiedOaPdf, isPaperOaAbort, type PaperOaFetchContext } from './paper-oa-import'
import { readPaperUnitMetaV2, updatePaperUnitMetaV2 } from './paper-library-service'
import { PaperUnitError } from './paper-unit-service'

type DownloadHints = { expectedImportedAt?: string; pdfUrl?: string; doi?: string }

async function fetchMissingPdf(meta: PaperUnitMetaV2, context: PaperOaFetchContext, hints: DownloadHints): Promise<Buffer> {
  const arxivId = meta.arxivId || arxivIdFromDoi(meta.doi)
  const doi = meta.doi || hints.doi
  const pdfUrl = hints.pdfUrl || meta.pdfUrl
  if (arxivId) {
    try {
      return await downloadArxivPdf(arxivId, context)
    } catch (error) {
      if (isPaperOaAbort(error, context.signal) || (!pdfUrl && !doi)) throw error
    }
  }
  // A search or detail lookup may have found a better URL since import. Only
  // the saved identifiers/title, never the new hints, can verify a candidate.
  const outcome = await downloadVerifiedOaPdf({ doi, pdfUrl, pmid: meta.ids?.pmid }, meta, context)
  if (outcome.status === 'ok') return outcome.pdf
  if (outcome.status === 'none') throw new PaperUnitError('not-found', 'No open-access PDF was found.')
  throw new PaperUnitError('io', 'Could not download and verify the PDF for this paper.')
}

/** Publish a complete file without replacing a local PDF added during download. */
export function backfillPaperPdf(
  unitDirAbs: string,
  context: PaperOaFetchContext = {},
  hints: DownloadHints = {}
): Promise<PaperUnitMetaV2> {
  return withPaperImportLock(unitDirAbs, async () => {
    const meta = await readPaperUnitMetaV2(unitDirAbs)
    if (!meta) throw new PaperUnitError('invalid-unit', 'paper.json is missing or invalid.')
    if (hints.expectedImportedAt !== undefined && hints.expectedImportedAt !== meta.importedAt) {
      throw new PaperUnitError('invalid-unit', 'This paper changed while queued. Refresh the library.')
    }
    const pdfFile = meta.pdfFile ?? `${basename(unitDirAbs)}.pdf`
    if (/[\\/:]/.test(pdfFile) || !/\.pdf$/i.test(pdfFile)) {
      throw new PaperUnitError('invalid-unit', 'Invalid PDF filename.')
    }
    const destination = join(unitDirAbs, pdfFile)
    const existing = await lstat(destination).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null
      throw error
    })
    if (existing) {
      if (meta.pdfFile && existing.isFile()) return meta
      throw new PaperUnitError('io', 'An existing file already uses this name.')
    }
    const pdf = await fetchMissingPdf(meta, context, hints)
    const current = await readPaperUnitMetaV2(unitDirAbs)
    if (!current || current.importedAt !== meta.importedAt || current.pdfFile !== meta.pdfFile ||
      current.doi !== meta.doi || current.arxivId !== meta.arxivId || current.title !== meta.title) {
      throw new PaperUnitError('invalid-unit', 'The paper changed during download. Please retry.')
    }
    const tmp = join(unitDirAbs, `.${randomUUID()}.part`)
    try {
      await writeFile(tmp, pdf, { flag: 'wx' })
      const staged = await lstat(tmp)
      await link(tmp, destination)
      if (current.pdfFile) return current
      try {
        return await updatePaperUnitMetaV2(unitDirAbs, { pdfFile })
      } catch (error) {
        // Roll back only our still-unmodified link so a failed metadata write
        // doesn't strand an unregistered file and block all future retries.
        const file = await lstat(destination).catch(() => null)
        if (file && file.ino === staged.ino && file.dev === staged.dev && file.mtimeMs === staged.mtimeMs && file.size === staged.size) {
          await unlink(destination).catch(() => undefined)
        }
        throw error
      }
    } finally {
      await unlink(tmp).catch(() => undefined)
    }
  })
}
