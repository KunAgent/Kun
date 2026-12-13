import { useContext, useMemo } from 'react'
import { arxivIdFromDoi, stripArxivVersion } from '@shared/paper/paper-ids'
import type { PaperLibraryEntry } from '@shared/paper/paper-library-types'
import type { PaperReferenceItem } from '@shared/paper/paper-references-types'
import { usePaperModeStore } from '../../../paper/paper-mode-store'
import { usePaperSpaceStore } from '../../../paper/paper-space-store'
import { openPaperSpaceItem, refreshPaperSpace } from '../../../paper/paper-space'
import { openLibraryEntry } from '../../../paper/paper-library-actions'
import { PaperReaderHostContext } from './paper-reader-host'

export function findPaperReferenceEntry(entries: readonly PaperLibraryEntry[], ref: PaperReferenceItem): PaperLibraryEntry | undefined {
  const arxiv = (id: string | undefined, doi: string | undefined): string =>
    id ? stripArxivVersion(id).toLowerCase() : (arxivIdFromDoi(doi)?.toLowerCase() ?? '')
  const wantArxiv = arxiv(ref.arxivId, ref.doi)
  const wantDoi = ref.doi?.toLowerCase()
  return entries.find((entry) => {
    const entryArxiv = arxiv(entry.meta.arxivId, entry.meta.doi)
    return (Boolean(wantArxiv) && entryArxiv === wantArxiv)
      || (Boolean(wantDoi) && entry.meta.doi?.toLowerCase() === wantDoi)
  })
}

/** A reference opens its real source, preferring the current reader's source when copies exist. */
export function usePaperReferenceLibrary(workspaceRoot: string): {
  entries: readonly PaperLibraryEntry[]
  openEntry: (entry: PaperLibraryEntry) => Promise<void>
  refresh: () => Promise<void>
} {
  const host = useContext(PaperReaderHostContext)
  const workEntries = usePaperModeStore((state) => state.entries)
  const items = usePaperSpaceStore((state) => state.items)
  const entries = useMemo(() => host
    ? [...items.filter((item) => item.libraryRoot === workspaceRoot), ...items.filter((item) => item.libraryRoot !== workspaceRoot)].map((item) => item.entry)
    : workEntries, [host, items, workspaceRoot, workEntries])
  return {
    entries,
    openEntry: async (entry) => {
      if (host) {
        const item = items.find((item) => item.entry === entry)
        if (item) await openPaperSpaceItem(item)
      } else await openLibraryEntry(entry, workspaceRoot)
    },
    refresh: async () => {
      if (host) await refreshPaperSpace()
      else usePaperModeStore.getState().refreshEntries()
    }
  }
}
