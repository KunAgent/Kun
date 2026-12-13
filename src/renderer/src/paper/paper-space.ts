import type { PaperLibraryEntry } from '@shared/paper/paper-library-types'
import { normalizeWorkspaceRoot, workspaceRootScopeKey } from '../lib/workspace-path'
import { rendererRuntimeClient } from '../agent/runtime-client'
import { useWriteWorkspaceStore } from '../write/write-workspace-store'
import { usePaperModeStore } from './paper-mode-store'
import {
  dedupePaperSpaceRoots,
  paperSpaceItemKey,
  paperSpaceItems,
  paperSpaceRootKey,
  patchPaperSpaceItem,
  resolvePaperSpaceRoot,
  usePaperSpaceStore,
  type PaperSpaceItem,
  type PaperSpaceView
} from './paper-space-store'

let ensuring: Promise<string> | undefined
let refreshGeneration = 0

function rootDedupeKey(root: string): string {
  return paperSpaceRootKey(root) || workspaceRootScopeKey(root)
}

async function readPaperSpaceRegistration(workspaceRoot: string) {
  const { write } = await rendererRuntimeClient.getSettings({ forceRefresh: true })
  const libraryRoots = dedupePaperSpaceRoots(write.paperMode.libraries)
  const sourceRoots = dedupePaperSpaceRoots([workspaceRoot, ...libraryRoots, ...write.workspaces])
  return { libraryRoots, sourceRoots, paperReading: write.paperReading, autoMarkReading: write.paperMode.autoMarkReading }
}

/** Reading configuration is app-owned, even before a Work folder has ever been mounted. */
export function paperSpaceReadingSettings() {
  return usePaperSpaceStore.getState().paperReading ?? useWriteWorkspaceStore.getState().paperReading
}

/** Resolve the trusted, persisted paper space. Work navigation never chooses this root. */
export async function ensurePaperSpace(): Promise<string> {
  const current = usePaperSpaceStore.getState()
  if (current.status === 'ready' && current.workspaceRoot) return current.workspaceRoot
  if (ensuring) return ensuring
  usePaperSpaceStore.setState({ status: 'loading', error: null })
  ensuring = Promise.resolve().then(async () => {
    try {
      if (typeof window.kunGui?.paperWorkspaceEnsure !== 'function') {
        throw new Error('The paper workspace is unavailable. Restart Kun and try again.')
      }
      const result = await window.kunGui.paperWorkspaceEnsure()
      if (!result.ok) throw new Error(result.message)
      const workspaceRoot = normalizeWorkspaceRoot(result.workspaceRoot)
      const registration = await readPaperSpaceRegistration(workspaceRoot)
      usePaperSpaceStore.setState({ workspaceRoot, ...registration, status: 'ready', error: null })
      return workspaceRoot
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      // Do not clear the index, pick another root, or recreate a missing library.
      usePaperSpaceStore.setState({ status: 'error', error: message })
      throw error
    } finally {
      ensuring = undefined
    }
  })
  return ensuring
}

/** Only explicitly registered libraries/Work spaces are indexed; files stay in place. */
export async function refreshPaperSpace(): Promise<void> {
  const request = ++refreshGeneration
  usePaperSpaceStore.setState({ loading: true })
  try {
    const workspaceRoot = await ensurePaperSpace()
    const registration = await readPaperSpaceRegistration(workspaceRoot)
    if (request !== refreshGeneration) return
    const { sourceRoots, paperReading } = registration
    const results = await Promise.all(sourceRoots.map(async (root) => {
      try {
        const result = await window.kunGui.paperLibraryList({ workspaceRoot: root, papersDir: paperReading.papersDir })
        return { root, result }
      } catch (error) {
        return { root, result: { ok: false as const, message: error instanceof Error ? error.message : String(error) } }
      }
    }))
    if (request !== refreshGeneration) return
    usePaperSpaceStore.setState((state) => {
      const priorByKey = new Map<string, PaperLibraryEntry[]>()
      for (const [cachedRoot, cachedEntries] of Object.entries(state.entriesByRoot)) {
        const key = rootDedupeKey(cachedRoot)
        if (!priorByKey.has(key)) priorByKey.set(key, cachedEntries)
      }
      const priorCanonicalByKey = new Map<string, string>()
      for (const [cachedRoot, canonical] of Object.entries(state.canonicalKeyByRoot)) {
        const key = rootDedupeKey(cachedRoot)
        if (!priorCanonicalByKey.has(key)) priorCanonicalByKey.set(key, canonical)
      }
      const entriesByRoot: Record<string, PaperLibraryEntry[]> = {}
      const canonicalKeyByRoot: Record<string, string> = {}
      for (const root of sourceRoots) {
        const key = rootDedupeKey(root)
        const cached = state.entriesByRoot[root] ?? priorByKey.get(key)
        if (cached) entriesByRoot[root] = cached
        const canonical = state.canonicalKeyByRoot[root] ?? priorCanonicalByKey.get(key)
        if (canonical) canonicalKeyByRoot[root] = canonical
      }
      const errorsByRoot: Record<string, string> = {}
      const seenCanonical = new Set<string>()
      for (const { root, result } of results) {
        if (result.ok) {
          const canonicalKey = rootDedupeKey(result.workspaceRoot ?? root)
          canonicalKeyByRoot[root] = canonicalKey
          if (seenCanonical.has(canonicalKey)) {
            delete entriesByRoot[root]
            continue
          }
          seenCanonical.add(canonicalKey)
          for (const existingRoot of Object.keys(entriesByRoot)) {
            if (
              existingRoot !== root &&
              (rootDedupeKey(existingRoot) === canonicalKey || canonicalKeyByRoot[existingRoot] === canonicalKey)
            ) {
              delete entriesByRoot[existingRoot]
            }
          }
          entriesByRoot[root] = result.entries
        } else {
          errorsByRoot[root] = result.message
        }
      }
      const items = paperSpaceItems(entriesByRoot, canonicalKeyByRoot)
      const keys = new Set(items.map((item) => item.key))
      return {
        ...registration, status: 'ready', error: null, entriesByRoot, canonicalKeyByRoot, errorsByRoot, items, loading: false, loaded: true,
        openReaderKeys: state.openReaderKeys.filter((key) => keys.has(key)),
        readerKey: state.readerKey && keys.has(state.readerKey) ? state.readerKey : null,
        selection: new Set([...state.selection].filter((key) => keys.has(key)))
      }
    })
  } catch (error) {
    if (request === refreshGeneration) usePaperSpaceStore.setState({ loading: false, status: 'error', error: error instanceof Error ? error.message : String(error) })
  }
}

export async function openPaperSpace(view: PaperSpaceView = 'library', importing = false): Promise<boolean> {
  const { preparePaperNotesForNavigation } = await import('./paper-notes-draft')
  if (!(await preparePaperNotesForNavigation())) return false
  usePaperSpaceStore.getState().setView(view)
  const { useChatStore } = await import('../store/chat-store')
  useChatStore.setState({ route: 'papers' })
  if (importing) {
    try {
      await ensurePaperSpace()
      usePaperModeStore.getState().setImportDialogOpen(true)
    } catch {
      // The route presents the bootstrap error and an explicit retry.
    }
  }
  return true
}

export async function openPaperSpaceItem(item: PaperSpaceItem): Promise<void> {
  const { preparePaperNotesForNavigation } = await import('./paper-notes-draft')
  if (!(await preparePaperNotesForNavigation())) return
  let resolvedRoot = item.libraryRoot
  usePaperSpaceStore.setState((state) => {
    const existingRoot = resolvePaperSpaceRoot(state, item.libraryRoot) ?? item.libraryRoot
    resolvedRoot = existingRoot
    const resolvedKey = paperSpaceItemKey(existingRoot, item.entry.unitDir)
    const targetUnit = item.entry.unitDir.replace(/\\/g, '/').replace(/\/+$/, '')
    const entries = state.entriesByRoot[existingRoot] ?? []
    const entriesByRoot = entries.some((entry) => entry.unitDir.replace(/\\/g, '/').replace(/\/+$/, '') === targetUnit)
      ? state.entriesByRoot
      : { ...state.entriesByRoot, [existingRoot]: [...entries, item.entry] }
    return {
      readerKey: resolvedKey,
      openReaderKeys: state.openReaderKeys.includes(resolvedKey) ? state.openReaderKeys : [...state.openReaderKeys, resolvedKey],
      entriesByRoot,
      items: paperSpaceItems(entriesByRoot, state.canonicalKeyByRoot)
    }
  })
  const { useChatStore } = await import('../store/chat-store')
  useChatStore.setState({ route: 'papers' })
  const now = new Date().toISOString()
  void window.kunGui.paperLocalStateWrite?.({
    libraryRoot: resolvedRoot, unitRelDir: item.entry.unitDir, patch: { lastOpenedAt: now }
  }).catch(() => undefined)
  const autoMarkReading = usePaperSpaceStore.getState().autoMarkReading ?? useWriteWorkspaceStore.getState().paperMode.autoMarkReading
  if (autoMarkReading && (item.entry.meta.status ?? 'unread') === 'unread') {
    const result = await window.kunGui.paperUpdateMeta({
      workspaceRoot: resolvedRoot, unitDir: item.entry.unitDir, patch: { status: 'reading' }
    }).catch(() => null)
    if (result?.ok) patchPaperSpaceItem(resolvedRoot, item.entry.unitDir, { meta: result.meta })
  }
}
