import { create } from 'zustand'
import type { AppSettingsV1 } from '@shared/app-settings'
import type { PaperLibraryEntry, PaperLibraryFilter, PaperLibrarySort } from '@shared/paper/paper-library-types'
import { emptyPaperLibraryFilter, PAPER_DEFAULT_SORT } from './paper-mode-store'
import { expandHomeForMatch, normalizeWorkspaceRoot, workspaceRootScopeKey } from '../lib/workspace-path'

export type PaperSpaceView = 'library' | 'discover:search' | 'discover:arxiv' | 'discover:venue' | 'discover:feeds'

/** The path of a legacy unit is relative to its own source, not to the import space. */
export type PaperSpaceItem = {
  key: string
  libraryRoot: string
  entry: PaperLibraryEntry
}

function isWindowsStyleRoot(scoped: string): boolean {
  const platform = typeof window !== 'undefined' ? window.kunGui?.platform : undefined
  return platform === 'win32' || /^[A-Za-z]:(?:\/|$)/.test(scoped)
}

function normalizeUnitDirKey(unitDir: string): string {
  return unitDir.replace(/\\/g, '/').replace(/\/+$/, '')
}

/**
 * Canonical renderer key for deduplicating registered library roots. Collapses
 * separator spelling, trailing slashes, `~` expansion, and Windows casing while
 * preserving POSIX case sensitivity (symlinks and APFS aliases are collapsed via
 * the canonical `workspaceRoot` returned by `paper-library:list`).
 */
export function paperSpaceRootKey(libraryRoot: string): string {
  const normalized = normalizeWorkspaceRoot(libraryRoot)
  if (!normalized) return ''
  const scoped = workspaceRootScopeKey(expandHomeForMatch(normalized))
  return isWindowsStyleRoot(scoped) ? scoped.toLowerCase() : scoped
}

/** Keep first-seen root spelling while dropping aliases that point to the same path. */
export function dedupePaperSpaceRoots(roots: readonly string[]): string[] {
  const seen = new Set<string>()
  const unique: string[] = []
  for (const raw of roots) {
    const normalized = normalizeWorkspaceRoot(raw)
    if (!normalized) continue
    const key = paperSpaceRootKey(normalized)
    if (!key || seen.has(key)) continue
    seen.add(key)
    unique.push(normalized)
  }
  return unique
}

export function paperSpaceItemKey(libraryRoot: string, unitDir: string): string {
  return `${workspaceRootScopeKey(normalizeWorkspaceRoot(libraryRoot))}\0${normalizeUnitDirKey(unitDir)}`
}

type PaperSpaceRootLookup = Pick<PaperSpaceState, 'entriesByRoot' | 'canonicalKeyByRoot'>

function lexicalRootKey(libraryRoot: string): string {
  return paperSpaceRootKey(libraryRoot) || workspaceRootScopeKey(libraryRoot)
}

function knownCanonicalKey(
  canonicalKeyByRoot: Readonly<Record<string, string>>,
  libraryRoot: string,
  targetKey: string
): string | undefined {
  if (canonicalKeyByRoot[libraryRoot]) return canonicalKeyByRoot[libraryRoot]
  return Object.entries(canonicalKeyByRoot).find(([root]) => lexicalRootKey(root) === targetKey)?.[1]
}

/**
 * Resolve `libraryRoot` (configured path, Windows alias, or main's canonical
 * `realpath`) to an existing `entriesByRoot` bucket key when one represents the
 * same physical directory.
 */
export function resolvePaperSpaceRoot(
  state: PaperSpaceRootLookup,
  libraryRoot: string
): string | undefined {
  const roots = Object.keys(state.entriesByRoot)
  if (roots.includes(libraryRoot)) return libraryRoot
  const targetKey = lexicalRootKey(libraryRoot)
  if (!targetKey) return undefined
  const mappedTarget = knownCanonicalKey(state.canonicalKeyByRoot, libraryRoot, targetKey)
  return roots.find((candidate) => {
    const candidateKey = lexicalRootKey(candidate)
    if (candidateKey === targetKey) return true
    const candidateCanonical = state.canonicalKeyByRoot[candidate]
    if (candidateCanonical && (candidateCanonical === targetKey || candidateCanonical === mappedTarget)) return true
    return Boolean(mappedTarget && candidateKey === mappedTarget)
  })
}

export function findPaperSpaceItem(
  state: Pick<PaperSpaceState, 'items' | 'entriesByRoot' | 'canonicalKeyByRoot'>,
  libraryRoot: string,
  unitDir: string
): PaperSpaceItem | undefined {
  const targetUnit = normalizeUnitDirKey(unitDir)
  const resolvedRoot = resolvePaperSpaceRoot(state, libraryRoot)
  if (resolvedRoot) {
    const direct = state.items.find(
      (item) => item.libraryRoot === resolvedRoot && normalizeUnitDirKey(item.entry.unitDir) === targetUnit
    )
    if (direct) return direct
  }
  const targetKey = lexicalRootKey(libraryRoot)
  return state.items.find(
    (item) => lexicalRootKey(item.libraryRoot) === targetKey && normalizeUnitDirKey(item.entry.unitDir) === targetUnit
  )
}

type PaperSpaceState = {
  workspaceRoot: string
  sourceRoots: string[]
  libraryRoots: string[]
  paperReading: AppSettingsV1['write']['paperReading'] | null
  autoMarkReading: boolean | null
  status: 'idle' | 'loading' | 'ready' | 'error'
  error: string | null
  entriesByRoot: Record<string, PaperLibraryEntry[]>
  /** Last canonical root key reported by `paper-library:list` for each configured root. */
  canonicalKeyByRoot: Record<string, string>
  errorsByRoot: Record<string, string>
  items: PaperSpaceItem[]
  loading: boolean
  loaded: boolean
  view: PaperSpaceView
  readerKey: string | null
  openReaderKeys: string[]
  libraryScrollTop: number
  filter: PaperLibraryFilter
  sort: PaperLibrarySort
  selection: ReadonlySet<string>
  setView: (view: PaperSpaceView) => void
  setFilter: (patch: Partial<PaperLibraryFilter>) => void
  setSort: (sort: PaperLibrarySort) => void
  setSelection: (selection: ReadonlySet<string>) => void
  toggleSelected: (key: string) => void
  clearSelection: () => void
}

export const usePaperSpaceStore = create<PaperSpaceState>((set) => ({
  workspaceRoot: '',
  sourceRoots: [],
  libraryRoots: [],
  paperReading: null,
  autoMarkReading: null,
  status: 'idle',
  error: null,
  entriesByRoot: {},
  canonicalKeyByRoot: {},
  errorsByRoot: {},
  items: [],
  loading: false,
  loaded: false,
  view: 'library',
  readerKey: null,
  openReaderKeys: [],
  libraryScrollTop: 0,
  filter: emptyPaperLibraryFilter(),
  sort: PAPER_DEFAULT_SORT,
  selection: new Set(),
  setView: (view) => set({ view, readerKey: null }),
  setFilter: (patch) => set((state) => ({ filter: { ...state.filter, ...patch } })),
  setSort: (sort) => set({ sort }),
  setSelection: (selection) => set({ selection: new Set(selection) }),
  toggleSelected: (key) => set((state) => {
    const selection = new Set(state.selection)
    if (selection.has(key)) selection.delete(key)
    else selection.add(key)
    return { selection }
  }),
  clearSelection: () => set({ selection: new Set() })
}))

export function paperSpaceItems(
  entriesByRoot: Record<string, PaperLibraryEntry[]>,
  canonicalKeyByRoot: Readonly<Record<string, string>> = {}
): PaperSpaceItem[] {
  const seen = new Set<string>()
  const items: PaperSpaceItem[] = []
  for (const [libraryRoot, entries] of Object.entries(entriesByRoot)) {
    const rootKey = canonicalKeyByRoot[libraryRoot] || lexicalRootKey(libraryRoot)
    for (const entry of entries) {
      const dedupeKey = `${rootKey}\0${normalizeUnitDirKey(entry.unitDir)}`
      if (seen.has(dedupeKey)) continue
      seen.add(dedupeKey)
      items.push({ key: paperSpaceItemKey(libraryRoot, entry.unitDir), libraryRoot, entry })
    }
  }
  return items
}

export function patchPaperSpaceItem(
  libraryRoot: string,
  unitDir: string,
  patch: Partial<PaperLibraryEntry>
): void {
  const root = normalizeWorkspaceRoot(libraryRoot)
  const targetKey = lexicalRootKey(root || libraryRoot)
  const targetUnit = normalizeUnitDirKey(unitDir)
  usePaperSpaceStore.setState((state) => {
    const mappedTarget = targetKey ? knownCanonicalKey(state.canonicalKeyByRoot, libraryRoot, targetKey) : undefined
    const matchedRoots = Object.keys(state.entriesByRoot).filter((candidate) => {
      if (candidate === libraryRoot || candidate === root) return true
      if (!targetKey) return false
      const candidateKey = lexicalRootKey(candidate)
      if (candidateKey === targetKey) return true
      const candidateCanonical = state.canonicalKeyByRoot[candidate]
      if (candidateCanonical && (candidateCanonical === targetKey || candidateCanonical === mappedTarget)) return true
      return Boolean(mappedTarget && candidateKey === mappedTarget)
    })
    if (!matchedRoots.length) return state
    const entriesByRoot = { ...state.entriesByRoot }
    for (const matched of matchedRoots) {
      entriesByRoot[matched] = state.entriesByRoot[matched].map((entry) =>
        normalizeUnitDirKey(entry.unitDir) === targetUnit ? { ...entry, ...patch } : entry
      )
    }
    return { entriesByRoot, items: paperSpaceItems(entriesByRoot, state.canonicalKeyByRoot) }
  })
}
