import type {
  PaperImportSource,
  PaperReadingStatus,
  PaperUnitMetaV2
} from './paper-meta-v2'

/**
 * Paper-mode library contracts: indexed entries, filter/sort shapes, and the
 * IPC payloads shared by main services, preload, and renderer.
 */

/** One row in the library table: unit meta merged with local reading state. */
export type PaperLibraryEntry = {
  /** Unit dir relative to the library root (forward slashes). */
  unitDir: string
  meta: PaperUnitMetaV2
  hasPdf: boolean
  hasNotes: boolean
  interpretationCount: number
  /** Subgroup inside `<papersDir>/` ('' = top level). */
  group: string
  /** Local-only state (never written into the library). */
  favorite?: boolean
  lastOpenedAt?: string
  lastPage?: number
  pageCount?: number
}

export type PaperLibraryFilter = {
  query: string
  status: '' | PaperReadingStatus
  tag: string
  group: string
  year: string
  source: '' | PaperImportSource
  /** Restrict to entries opened recently (sidebar「最近阅读」). */
  recent: boolean
  project?: string
  researchValue?: '' | PaperUnitMetaV2['researchValue']
  favoritesOnly?: boolean
  pdf?: 'ready' | 'missing' | ''
}

export type PaperLibrarySortKey =
  | 'title'
  | 'authors'
  | 'year'
  | 'venue'
  | 'status'
  | 'importedAt'
  | 'lastOpenedAt'

export type PaperLibrarySort = {
  key: PaperLibrarySortKey
  dir: 'asc' | 'desc'
}

export type PaperLibraryCounts = {
  total: number
  unread: number
  reading: number
  read: number
  missingPdf: number
}

export type PaperLibraryEntriesResult =
  | {
      ok: true
      /** Canonical workspace root resolved by main (used to collapse path aliases). */
      workspaceRoot?: string
      entries: PaperLibraryEntry[]
      counts: PaperLibraryCounts
      tags: string[]
      groups: string[]
    }
  | { ok: false; code: 'io' | 'invalid-root'; message: string }

/** A workspace root that already contains paper units. */
export type PaperLibraryCandidate = {
  workspaceRoot: string
  unitCount: number
}

export type PaperLibraryDetectResult = {
  ok: boolean
  candidates: PaperLibraryCandidate[]
}

/** Patch semantics for `paperUpdateMeta`: absent = keep, null = clear. */
export type PaperLibraryMetaPatch = {
  title?: string
  authors?: string[]
  abstract?: string | null
  year?: string | null
  venue?: string | null
  arxivId?: string | null
  doi?: string | null
  tags?: string[]
  projectChange?: { name: string; add: boolean }
  researchValue?: PaperUnitMetaV2['researchValue']
  researchNote?: string | null
  usedInWriting?: boolean
  status?: PaperReadingStatus
  rating?: number | null
  pdfFile?: string | null
  needsReview?: boolean
}

export type PaperMoveToGroupResult =
  | { ok: true; unitDir: string; previousUnitDir: string }
  | { ok: false; code: 'invalid-unit' | 'invalid-group' | 'exists' | 'io'; message: string }

export type PaperCreateGroupResult =
  | { ok: true; group: string }
  | { ok: false; code: 'invalid-group' | 'io'; message: string }

export type PaperDownloadPdfResult =
  | { ok: true; meta: PaperUnitMetaV2 }
  | { ok: false; code: string; message: string }

export type PaperLibraryTrashResult =
  | { ok: true }
  | { ok: false; code: 'invalid-unit' | 'io'; message: string }

/** `<userData>/paper-library/<sha1(libraryRoot)>.json` content. */
export type PaperLocalLibraryState = {
  version: 1
  units: Record<
    string,
    {
      /** Imported timestamp; a new paper reusing the same folder must not inherit a star. */
      favoriteFor?: string | null
      lastOpenedAt?: string
      lastPage?: number
      pageCount?: number
    }
  >
}

export type PaperLocalStateWriteResult =
  | { ok: true }
  | { ok: false; message: string }

// ---- reading activity (heat bar) ---------------------------------------------

/**
 * R3.1 per-unit mark density for the library heat bar. `pages[i]` is the mark
 * count on page `i + 1` (count only — mark content never crosses IPC).
 */
export type PaperUnitReadingActivity = {
  pages: number[]
  pageCount?: number
  lastPage?: number
}

export type PaperReadingActivityResult =
  | { ok: true; activity: Record<string, PaperUnitReadingActivity> }
  | { ok: false; code: 'io' | 'invalid-root'; message: string }

// ---- title search / DOI / URL meta / local-PDF identify ---------------------

export type PaperTitleSearchCandidate = {
  title: string
  authors: string[]
  year?: string
  venue?: string
  arxivId?: string
  doi?: string
  source: 's2' | 'arxiv'
  citationCount?: number
}

export type PaperTitleSearchResult =
  | { ok: true; candidates: PaperTitleSearchCandidate[] }
  | { ok: false; code: 'network' | 'timeout' | 'invalid-input'; message: string }

export type PaperDoiResolveResult =
  | {
      ok: true
      meta: {
        doi: string
        title: string
        authors: string[]
        year?: string
        venue?: string
        abstract?: string
        arxivId?: string
        pdfUrl?: string
        bibtex?: string
      }
    }
  | { ok: false; code: 'not-found' | 'network' | 'timeout' | 'invalid-input'; message: string }

export type PaperUrlMetaResult =
  | {
      ok: true
      meta: {
        title: string
        authors: string[]
        year?: string
        venue?: string
        doi?: string
        arxivId?: string
        pdfUrl?: string
        abstract?: string
      }
    }
  | { ok: false; code: 'network' | 'timeout' | 'invalid-input' | 'not-found'; message: string }

export type PaperLocalPdfIdentifyResult =
  | {
      ok: true
      doi?: string
      arxivId?: string
      titleGuess?: string
    }
  | { ok: false; code: 'invalid-input' | 'io'; message: string }

export type PaperBibtexImportEntryResult = {
  citeKey: string
  ok: boolean
  unitDir?: string
  workspaceRoot?: string
  meta?: PaperUnitMetaV2
  reused?: boolean
  message?: string
}

export type PaperBibtexImportResult =
  | { ok: true; imported: number; skipped: number; entries: PaperBibtexImportEntryResult[] }
  | { ok: false; code: 'invalid-input' | 'io' | 'canceled'; message: string }

// ---- feeds / arXiv today / venue --------------------------------------------

export type PaperFeedItem = {
  title: string
  url: string
  publishedAt?: string
  summary?: string
  arxivId?: string
  doi?: string
  /** Saved-search subscriptions (plan P5): first seen after last check. */
  isNew?: boolean
}

export type PaperFeedFetchResult =
  | {
      ok: true
      title: string
      items: PaperFeedItem[]
    }
  | { ok: false; code: 'network' | 'timeout' | 'invalid-feed' | 'invalid-input'; message: string }

export type PaperArxivTodayItem = {
  arxivId: string
  title: string
  authors: string[]
  abstract?: string
  categories: string[]
  publishedAt?: string
  /** Local lexical relevance vs the library corpus (0 when ranking is off). */
  relevance: number
}

export type PaperArxivTodayResult =
  | {
      ok: true
      date: string
      items: PaperArxivTodayItem[]
      /** True when the list came from the per-day disk cache. */
      fromCache: boolean
    }
  | { ok: false; code: 'network' | 'timeout' | 'invalid-input'; message: string }

export type PaperVenueItem = {
  /** papers.cool venue row id (e.g. `GMwRl2e9Y1@OpenReview`, `38818@AAAI`). */
  coolId: string
  title: string
  authors: string[]
  abstract?: string
  pdfUrl?: string
  /** Publisher/forum page (OpenReview, ACL Anthology, ...). */
  sourceUrl?: string
  /** Track within the venue, e.g. `Oral` or `Poster`. */
  group?: string
  /** papers.cool PDF reading count. */
  stars?: number
}

export type PaperVenueListResult =
  | { ok: true; venue: string; group: string; skip: number; total: number; items: PaperVenueItem[] }
  | { ok: false; code: 'network' | 'timeout' | 'invalid-input'; message: string }

/** One conference edition in the papers.cool catalog, e.g. `ICLR.2025`. */
export type PaperVenueCatalogEntry = {
  id: string
  series: string
  year: string
  /** `?group=` tracks listed for this edition (may be empty). */
  groups: string[]
}

export type PaperVenueCatalogResult =
  | { ok: true; venues: PaperVenueCatalogEntry[] }
  | { ok: false; code: 'network' | 'timeout' | 'invalid-input'; message: string }

// ---- references ---------------------------------------------------------------

export type PaperReferenceItem = {
  /** 1-based order in the bibliography. */
  n: number
  title?: string
  authors?: string[]
  year?: string
  venue?: string
  doi?: string
  arxivId?: string
  /** Raw citation text when structured fields could not be extracted. */
  raw?: string
}

export type PaperReferencesResult =
  | {
      ok: true
      source: 'bbl' | 'bib' | 's2' | 'crossref'
      items: PaperReferenceItem[]
      fromCache: boolean
    }
  | { ok: false; code: 'invalid-unit' | 'network' | 'timeout' | 'io' | 'not-found'; message: string }

// ---- translation --------------------------------------------------------------

export type PaperTranslateTextResult =
  | { ok: true; translation: string; model: string; providerId: string }
  | { ok: false; code: 'network' | 'timeout' | 'config' | 'io' | 'invalid-input'; message: string }

export type PaperTranslateDocumentResult =
  | {
      ok: true
      /** Unit-relative output markdown path (`<slug>-译文.md`). */
      outputPath: string
      cachedChunks: number
      translatedChunks: number
    }
  | { ok: false; code: 'network' | 'timeout' | 'config' | 'io' | 'canceled' | 'invalid-unit' | 'invalid-input'; message: string }

/**
 * R2.2 overlay translation: renderer-extracted page text blocks translate in
 * ≤4500-char batches under `[[n]]` markers; results cache per block under
 * `.cache/translate-blocks-<lang>-<modelHash>.json`.
 */
export type PaperTranslateBlocksResult =
  | {
      ok: true
      translations: Record<string, string>
      cachedBlocks: number
      translatedBlocks: number
    }
  | { ok: false; code: 'network' | 'timeout' | 'config' | 'io' | 'invalid-unit' | 'invalid-input'; message: string }

// ---- marks --------------------------------------------------------------------

export type PaperMarksResult =
  | { ok: true; items: unknown[] }
  | { ok: false; code: 'invalid-unit' | 'io'; message: string }
