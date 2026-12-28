import { create } from 'zustand'
import type { PaperImportHintMeta } from '@shared/paper/paper-types'
import { parseArxivId } from '@shared/paper/paper-ids'
import { upgradePaperMeta } from '@shared/paper/paper-meta-v2'
import { newPaperRequestId } from '../write/paper/paper-store'
import { ensurePaperSpace, paperSpaceReadingSettings, refreshPaperSpace } from './paper-space'
import {
  findPaperSpaceItem, paperSpaceItemKey, paperSpaceItems, patchPaperSpaceItem,
  resolvePaperSpaceRoot, usePaperSpaceStore, type PaperSpaceItem
} from './paper-space-store'
import type { ImportCandidate } from './paper-import-plan'

type Target = PaperSpaceItem | ImportCandidate
export type PaperAction = 'favorite' | 'download'
type Progress = { phase: 'saving' | 'queued' | 'downloading' | 'failed'; message?: string; noPdf?: boolean }
export const usePaperQuickActions = create<{ jobs: Record<string, Progress> }>(() => ({ jobs: {} }))

function update(key: string, progress?: Progress): void {
  usePaperQuickActions.setState(({ jobs }) => {
    const next = { ...jobs }
    if (progress) next[key] = progress
    else delete next[key]
    return { jobs: next }
  })
}

export function candidateItem(candidate: ImportCandidate): PaperSpaceItem | undefined {
  const owned = candidate.owned
  if (!owned?.workspaceRoot || !owned.entry) return undefined
  return { key: paperSpaceItemKey(owned.workspaceRoot, owned.unitDir), libraryRoot: owned.workspaceRoot, entry: owned.entry }
}

export function paperActionKey(target: Target): string {
  if ('entry' in target) return `${target.key}\0${target.entry.meta.importedAt}`
  const id = target.keys.find((key) => /^(doi|arxiv|cool):/.test(key))
  return `search:${id ?? `${target.title}\0${target.meta?.year ?? ''}`}`
}

/** Limit display fields to the IPC bounds; never truncate identifiers or URLs. */
function searchMetadata(candidate: ImportCandidate): PaperImportHintMeta {
  const meta = candidate.meta ?? {}
  const identifier = (prefix: string): string | undefined => candidate.keys.find((key) => key.startsWith(prefix))?.slice(prefix.length)
  const doi = (meta.doi || identifier('doi:'))?.trim().replace(/^(?:doi:\s*|https?:\/\/(?:dx\.)?doi\.org\/)/i, '')
  const arxivId = parseArxivId(meta.arxivId || identifier('arxiv:') || '')
  return {
    title: (meta.title || candidate.title).trim().slice(0, 400),
    authors: meta.authors?.slice(0, 40).map((author) => author.slice(0, 200)),
    abstract: meta.abstract?.slice(0, 8000), year: meta.year?.slice(0, 10), venue: meta.venue?.slice(0, 300),
    arxivId: arxivId && arxivId.length <= 64 ? arxivId : undefined,
    doi: doi && doi.length <= 300 && /^10\.\d{4,9}\/\S+$/.test(doi) ? doi : undefined,
    coolId: meta.coolId && meta.coolId.length <= 200 ? meta.coolId : undefined,
    pdfUrl: meta.pdfUrl && meta.pdfUrl.length <= 2000 && /^https:\/\/\S+$/i.test(meta.pdfUrl) ? meta.pdfUrl : undefined,
    sourceUrl: meta.sourceUrl && meta.sourceUrl.length <= 2000 ? meta.sourceUrl : undefined
  }
}

export function hasPdfSource(target: Target): boolean {
  if ('entry' in target) {
    const { arxivId, doi, pdfUrl, ids } = target.entry.meta
    return Boolean(arxivId || doi || pdfUrl || ids?.pmid)
  }
  const { arxivId, doi, pdfUrl } = searchMetadata(target)
  return Boolean(arxivId || doi || pdfUrl)
}

async function saveSearchHit(candidate: ImportCandidate): Promise<PaperSpaceItem> {
  const workspaceRoot = await ensurePaperSpace()
  const result = await window.kunGui.paperImport({
    workspaceRoot, input: candidate.input, metadataOnly: true, meta: searchMetadata(candidate),
    parentDir: paperSpaceReadingSettings().papersDir, requestId: newPaperRequestId()
  })
  if (!result.ok) throw new Error(result.message)
  const root = result.workspaceRoot ?? workspaceRoot
  // A reused unit may live in a different registered source. Do not guess its
  // actual PDF availability from the presence of a filename in paper.json.
  if (result.reused) await refreshPaperSpace()
  const state = usePaperSpaceStore.getState()
  const found = findPaperSpaceItem(state, root, result.unitDir)
  if (found?.entry.meta.importedAt === result.meta.importedAt) return found
  if (found) throw new Error('The library changed while saving. Refresh and try again.')
  const libraryRoot = resolvePaperSpaceRoot(state, root) ?? root
  const entry = {
    unitDir: result.unitDir, meta: upgradePaperMeta(result.meta), group: '',
    hasPdf: false, hasNotes: false, interpretationCount: 0
  }
  const entriesByRoot = { ...state.entriesByRoot, [libraryRoot]: [...(state.entriesByRoot[libraryRoot] ?? []), entry] }
  usePaperSpaceStore.setState({ entriesByRoot, items: paperSpaceItems(entriesByRoot, state.canonicalKeyByRoot) })
  return { key: paperSpaceItemKey(libraryRoot, entry.unitDir), libraryRoot, entry }
}

// Star and download may start together from a result before it exists on disk.
const saves = new Map<string, Promise<PaperSpaceItem>>()
function ensureSaved(target: Target): Promise<PaperSpaceItem> {
  if ('entry' in target) return Promise.resolve(target)
  const id = paperActionKey(target)
  const existing = saves.get(id)
  if (existing) return existing
  const save = saveSearchHit(target).finally(() => saves.delete(id))
  saves.set(id, save)
  return save
}

// The queue survives switching between a result, the library, and the reader.
// Serialize network requests, not favorites, and reserve each row before the first await.
let downloadTail = Promise.resolve()
const pending = new Map<string, Promise<boolean>>()

function latest(item: PaperSpaceItem): PaperSpaceItem {
  const current = findPaperSpaceItem(usePaperSpaceStore.getState(), item.libraryRoot, item.entry.unitDir)
  if (current && current.entry.meta.importedAt !== item.entry.meta.importedAt) {
    throw new Error('The library changed. Refresh and try again.')
  }
  return current ?? item
}

async function perform(target: Target, action: PaperAction, startKey: string, hint?: PaperImportHintMeta): Promise<boolean> {
  let key = startKey
  try {
    const item = latest(await ensureSaved(target))
    key = `${action}:${paperActionKey(item)}`
    const { libraryRoot, entry } = item
    const { unitDir, meta } = entry
    if (key !== startKey) {
      const running = pending.get(key)
      if (running) return await running
      pending.set(key, pending.get(startKey)!)
    }
    if (action === 'favorite') {
      update(key, { phase: 'saving' })
      const favorite = !('entry' in target && target.entry.favorite)
      const result = await window.kunGui.paperLocalStateWrite({
        libraryRoot, unitRelDir: unitDir, patch: { favoriteFor: favorite ? meta.importedAt : null }
      })
      if (!result.ok) throw new Error(result.message)
      latest(item)
      patchPaperSpaceItem(libraryRoot, unitDir, { favorite })
    } else if (!entry.hasPdf) {
      update(key, { phase: 'queued' })
      const task = downloadTail.then(async () => {
        if (latest(item).entry.hasPdf) return null
        update(key, { phase: 'downloading' })
        const pdfUrl = hint?.pdfUrl || (hint?.arxivId && !meta.arxivId ? `https://arxiv.org/pdf/${hint.arxivId}` : undefined)
        return window.kunGui.paperDownloadPdf({
          workspaceRoot: libraryRoot, unitDir, expectedImportedAt: meta.importedAt,
          ...(pdfUrl && pdfUrl !== meta.pdfUrl ? { pdfUrl } : {}),
          ...(hint?.doi && !meta.doi ? { doi: hint.doi } : {})
        })
      })
      downloadTail = task.then(() => undefined, () => undefined)
      const result = await task
      if (result && !result.ok) {
        update(key, { phase: 'failed', message: result.message, noPdf: result.code === 'not-found' })
        return false
      }
      if (result) {
        const current = latest(item).entry.meta
        patchPaperSpaceItem(libraryRoot, unitDir, { hasPdf: true, meta: { ...current, pdfFile: result.meta.pdfFile } })
      }
    }
    update(key)
    return true
  } catch (error) {
    update(key, { phase: 'failed', message: error instanceof Error ? error.message : String(error) })
    return false
  } finally {
    if (key !== startKey) {
      if (pending.get(key) === pending.get(startKey)) pending.delete(key)
      update(startKey)
    }
    pending.delete(startKey)
    if (usePaperSpaceStore.getState().loading) void refreshPaperSpace()
  }
}

export function runPaperAction(target: Target, action: PaperAction): Promise<boolean> {
  const resolved = 'entry' in target ? target : candidateItem(target) ?? target
  const key = `${action}:${paperActionKey(resolved)}`
  const running = pending.get(key)
  if (running) return running
  if (action === 'download' && 'entry' in resolved && resolved.entry.hasPdf) return Promise.resolve(true)
  const hint = action === 'download' && !('entry' in target) ? searchMetadata(target) : undefined
  const task = Promise.resolve().then(() => perform(resolved, action, key, hint))
  pending.set(key, task)
  update(key, { phase: action === 'favorite' ? 'saving' : 'queued' })
  return task
}
