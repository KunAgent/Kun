import {
  DEFAULT_PAPER_SEARCH_SOURCES,
  PAPER_SEARCH_SOURCES,
  PAPER_SEARCH_SOURCE_LABELS,
  type PaperSearchCardHit,
  type PaperSearchCredentials,
  type PaperSearchFetch,
  type PaperSearchHit,
  type PaperSearchRequest,
  type PaperSearchResponse,
  type PaperSearchResultMeta,
  type PaperSearchSource,
  type PaperSearchSourceReport,
  type PaperSourceConnector,
  type PaperSourceHit,
  type PaperSourceQuery
} from './paper-search-types.js'
import {
  PaperSourceHttpError,
  searchArxiv,
  searchBiorxiv,
  searchCrossref,
  searchEuropePmc,
  searchOpenAlex,
  searchSemanticScholar
} from './paper-search-api-sources.js'
import { searchCoolArxiv, searchCoolVenues } from './paper-search-cool-sources.js'
import { searchCore } from './paper-search-core.js'
import { searchDblp } from './paper-search-dblp.js'
import { searchHal } from './paper-search-hal.js'
import { searchOpenReview } from './paper-search-openreview.js'
import { searchPubMed } from './paper-search-pubmed.js'
import { searchZenodo } from './paper-search-zenodo.js'
import { PaperSearchCache, paperSourceCacheKey } from './paper-search-cache.js'
import { PaperRateLimiter, PaperRateLimitError } from './paper-search-rate-limit.js'
import { exactPaperId, jaccardSimilarity, normalizeArxivId, paperIdsConflict, titleKey, titleTokens } from './paper-search-text.js'

export * from './paper-search-types.js'
export { PaperSearchCache, PaperRateLimiter, PaperRateLimitError }

const CONNECTORS: Record<PaperSearchSource, PaperSourceConnector> = {
  arxiv: searchArxiv,
  openalex: searchOpenAlex,
  semantic_scholar: searchSemanticScholar,
  venues: searchCoolVenues,
  paperscool: searchCoolArxiv,
  crossref: searchCrossref,
  europepmc: searchEuropePmc,
  openreview: searchOpenReview,
  pubmed: searchPubMed,
  hal: searchHal,
  zenodo: searchZenodo,
  core: searchCore,
  biorxiv: searchBiorxiv,
  dblp: searchDblp
}

const DEFAULT_LIMIT = 10
const MAX_LIMIT = 25
const SOURCE_TIMEOUT_MS = 20_000
const RATE_LIMIT_RETRY_MS = 1_500
// Reciprocal rank fusion constant; 60 is the usual choice from the RRF paper.
const RRF_K = 60

export type PaperSearchOptions = {
  fetch?: PaperSearchFetch
  signal?: AbortSignal
  credentials?: PaperSearchCredentials
  userAgent?: string
  timeoutMs?: number
  /** Test seam for the retry delay and rate-limit pacing. */
  sleep?: (ms: number) => Promise<void>
  /** Shared per-source result cache; omit to disable caching. */
  cache?: PaperSearchCache<PaperSourceHit[]>
  /** Shared per-source pacing + degradation tracker; omit to disable. */
  rateLimiter?: PaperRateLimiter
  /** Explicit user retry: query sources even while they are auto-skipped. */
  bypassDegraded?: boolean
}

export function normalizePaperSearchSources(raw: readonly string[] | undefined): PaperSearchSource[] {
  const valid = (raw ?? []).filter((value): value is PaperSearchSource =>
    (PAPER_SEARCH_SOURCES as readonly string[]).includes(value)
  )
  return valid.length ? [...new Set(valid)] : [...DEFAULT_PAPER_SEARCH_SOURCES]
}

function normalizeYear(value: number | undefined): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value > 1800 && value < 2200 ? value : undefined
}

function withUserAgent(fetchImpl: PaperSearchFetch, userAgent: string): PaperSearchFetch {
  return (url, init) => fetchImpl(url, { ...init, headers: { 'user-agent': userAgent, ...init?.headers } })
}

async function runSource(
  source: PaperSearchSource,
  query: PaperSourceQuery,
  options: Required<Pick<PaperSearchOptions, 'fetch' | 'timeoutMs' | 'sleep'>> & PaperSearchOptions
): Promise<{ report: PaperSearchSourceReport; hits: PaperSourceHit[] }> {
  const started = Date.now()
  const limiter = options.rateLimiter
  if (!options.bypassDegraded && limiter?.isDegraded(source)) {
    return {
      report: { source, count: 0, ms: 0, error: 'rate limited (auto-skipped)', degraded: true },
      hits: []
    }
  }
  const cacheKey = options.cache ? paperSourceCacheKey(source, query) : undefined
  const cached = cacheKey ? options.cache!.get(cacheKey) : undefined
  if (cached) {
    return { report: { source, count: cached.length, ms: Date.now() - started, cached: true }, hits: cached }
  }
  const controller = new AbortController()
  const abort = (): void => controller.abort()
  options.signal?.addEventListener('abort', abort, { once: true })
  const timer = setTimeout(abort, options.timeoutMs)
  const context = {
    fetch: options.fetch,
    signal: controller.signal,
    credentials: options.credentials
  }
  try {
    let hits: PaperSourceHit[]
    let firstRateLimit: unknown
    try {
      await limiter?.acquire(source, { credentials: options.credentials, signal: controller.signal })
      hits = await CONNECTORS[source](query, context)
    } catch (error) {
      // Keyless Semantic Scholar shares a global rate limit; one late retry
      // recovers most bursts without stalling the other sources.
      if (!(error instanceof PaperSourceHttpError && error.status === 429) || controller.signal.aborted) throw error
      firstRateLimit = error
      await options.sleep(RATE_LIMIT_RETRY_MS)
      hits = await CONNECTORS[source](query, context)
    }
    // A 429-then-success still counts once toward the degradation streak.
    limiter?.recordOutcome(source, firstRateLimit)
    if (cacheKey && hits.length) options.cache!.set(cacheKey, hits)
    return { report: { source, count: hits.length, ms: Date.now() - started }, hits }
  } catch (error) {
    limiter?.recordOutcome(source, error)
    const message = controller.signal.aborted && !options.signal?.aborted && !(error instanceof PaperRateLimitError)
      ? `timed out after ${Math.round(options.timeoutMs / 1000)}s`
      : error instanceof Error ? error.message : String(error)
    return { report: { source, count: 0, ms: Date.now() - started, error: message }, hits: [] }
  } finally {
    clearTimeout(timer)
    options.signal?.removeEventListener('abort', abort)
  }
}

function canonicalArxivKey(hit: Pick<PaperSearchHit, 'arxivId' | 'doi'>): string | undefined {
  if (hit.arxivId) return normalizeArxivId(hit.arxivId) ?? hit.arxivId.trim().toLowerCase()
  const doi = hit.doi?.trim().toLowerCase()
  return doi?.startsWith('10.48550/arxiv.') ? normalizeArxivId(doi) : undefined
}

function lookupKeys(hit: PaperSourceHit): string[] {
  const arxiv = canonicalArxivKey(hit)
  return [
    ...(hit.doi ? [`doi:${hit.doi.toLowerCase()}`] : []),
    ...(arxiv ? [`arxiv:${arxiv}`] : []),
    ...(hit.coolId ? [`cool:${hit.coolId}`] : []),
    `title:${titleKey(hit.title)}`
  ]
}

function mergeInto(target: PaperSearchHit, hit: PaperSourceHit): void {
  target.doi ??= hit.doi
  target.arxivId ??= hit.arxivId
  target.coolId ??= hit.coolId
  target.year ??= hit.year
  target.venue ??= hit.venue
  target.url ??= hit.url
  target.pdfUrl ??= hit.pdfUrl
  if (!target.authors.length) target.authors = hit.authors
  if ((hit.abstract?.length ?? 0) > (target.abstract?.length ?? 0)) target.abstract = hit.abstract
  if (hit.citations !== undefined) target.citations = Math.max(target.citations ?? 0, hit.citations)
}

/** Years within this delta may be the same paper (preprint vs published). */
const FUZZY_YEAR_DELTA = 1
/** Token-Jaccard threshold for treating two titles as the same work. */
const FUZZY_TITLE_JACCARD = 0.9

function fuzzyMatch(
  merged: PaperSearchHit[],
  mergedTokens: Array<Set<string>>,
  hit: PaperSourceHit
): PaperSearchHit | undefined {
  const tokens = titleTokens(hit.title)
  if (tokens.size === 0) return undefined
  for (let i = 0; i < merged.length; i += 1) {
    const target = merged[i]
    if (
      hit.year !== undefined &&
      target.year !== undefined &&
      Math.abs(hit.year - target.year) > FUZZY_YEAR_DELTA
    ) {
      continue
    }
    if (jaccardSimilarity(tokens, mergedTokens[i]) >= FUZZY_TITLE_JACCARD &&
        !paperIdsConflict(lookupKeys(hit), lookupKeys(target))) return target
  }
  return undefined
}

/**
 * Merge per-source ranked lists: duplicates collapse on DOI, arXiv id,
 * papers.cool id or normalized title, plus a fuzzy pass that treats titles
 * with token Jaccard >= 0.9 and a publication year within 1 as the same
 * work (catches preprint vs proceedings versions). The fused score rewards
 * papers that several sources rank highly.
 */
export function mergePaperSearchResults(
  lists: Array<{ source: PaperSearchSource; hits: PaperSourceHit[] }>
): PaperSearchHit[] {
  const merged: PaperSearchHit[] = []
  const mergedTokens: Array<Set<string>> = []
  const index = new Map<string, PaperSearchHit>()
  for (const { source, hits } of lists) {
    hits.forEach((hit, rank) => {
      const keys = lookupKeys(hit)
      let target = keys.map((key) => index.get(key)).find((entry) => entry && !paperIdsConflict(keys, lookupKeys(entry)))
        ?? fuzzyMatch(merged, mergedTokens, hit)
      if (!target) {
        target = { ...hit, authors: [...hit.authors], key: '', sources: [], score: 0 }
        merged.push(target)
        mergedTokens.push(titleTokens(hit.title))
      } else {
        mergeInto(target, hit)
      }
      if (!target.sources.includes(source)) {
        target.sources.push(source)
        target.score += 1 / (RRF_K + rank + 1)
      }
      for (const key of lookupKeys(target)) index.set(key, target)
    })
  }
  for (const hit of merged) hit.key = lookupKeys(hit)[0]
  return merged.sort((a, b) => b.score - a.score || (b.citations ?? 0) - (a.citations ?? 0))
}

export async function runPaperSearch(
  request: PaperSearchRequest,
  options: PaperSearchOptions = {}
): Promise<PaperSearchResponse> {
  const query = request.query.replace(/\s+/g, ' ').trim()
  const selected = normalizePaperSearchSources(request.sources)
  if (!query) return { query, hits: [], sources: [] }
  const exact = exactPaperId(query)
  // Stay inside the selected sources. If none support direct lookup, retain
  // the usual full-text behavior rather than enabling a different provider.
  const direct = exact ? selected.filter((source) => source === 'semantic_scholar' || source === 'openalex' ||
    (exact.arxivId ? source === 'arxiv' : source === 'crossref')) : []
  const sources = direct.length ? direct : selected
  const limit = Math.min(MAX_LIMIT, Math.max(1, Math.floor(request.limit ?? DEFAULT_LIMIT)))
  let yearFrom = normalizeYear(request.yearFrom)
  let yearTo = normalizeYear(request.yearTo)
  if (yearFrom !== undefined && yearTo !== undefined && yearFrom > yearTo) [yearFrom, yearTo] = [yearTo, yearFrom]
  const baseFetch = options.fetch ?? ((url, init) => fetch(url, init))
  const runOptions = {
    ...options,
    fetch: options.userAgent ? withUserAgent(baseFetch, options.userAgent) : baseFetch,
    timeoutMs: options.timeoutMs ?? SOURCE_TIMEOUT_MS,
    sleep: options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
  }
  const results = await Promise.all(
    sources.map((source) => runSource(source, { query, exact, limit, yearFrom, yearTo }, runOptions))
  )
  return {
    query,
    hits: mergePaperSearchResults(results.map((result, i) => ({ source: sources[i], hits: result.hits }))),
    sources: results.map((result) => result.report)
  }
}

function truncate(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`
}

/** Preferred stable identifier for imports and `paper_report` ids. */
export function paperHitId(hit: Pick<PaperSearchHit, 'arxivId' | 'coolId' | 'doi' | 'title'>): string {
  return hit.arxivId ?? hit.coolId ?? hit.doi ?? `t:${titleKey(hit.title).slice(0, 48)}`
}

const CARD_ABSTRACT_CHARS = 600
export const PAPER_SEARCH_CARD_LIMIT = 40

/** Project a merged hit into the compact card shape used by `meta.paperSearch`. */
export function paperHitToCard(hit: PaperSearchHit): PaperSearchCardHit {
  const card: PaperSearchCardHit = {
    id: paperHitId(hit),
    title: hit.title,
    authors: hit.authors,
    sources: [...hit.sources]
  }
  if (hit.abstract) card.abstract = truncate(hit.abstract, CARD_ABSTRACT_CHARS)
  if (hit.year !== undefined) card.year = hit.year
  if (hit.venue) card.venue = hit.venue
  if (hit.doi) card.doi = hit.doi
  if (hit.arxivId) card.arxivId = hit.arxivId
  if (hit.coolId) card.coolId = hit.coolId
  if (hit.url) card.url = hit.url
  if (hit.pdfUrl) card.pdfUrl = hit.pdfUrl
  if (hit.citations !== undefined) card.citations = hit.citations
  return card
}

/** Structured renderer payload for `paper_search` tool results. */
export function buildPaperSearchMeta(response: PaperSearchResponse): PaperSearchResultMeta {
  return {
    version: 1,
    query: response.query,
    total: response.hits.length,
    papers: response.hits.slice(0, PAPER_SEARCH_CARD_LIMIT).map(paperHitToCard),
    sources: response.sources
  }
}

/** Compact, citation-friendly listing for model context. */
export function formatPaperSearchForModel(
  response: PaperSearchResponse,
  options: { maxHits?: number; abstractChars?: number } = {}
): string {
  const maxHits = options.maxHits ?? 30
  const abstractChars = options.abstractChars ?? 360
  const lines: string[] = [`Query: ${response.query}`]
  const status = response.sources
    .map((report) => `${PAPER_SEARCH_SOURCE_LABELS[report.source]} ${report.error ? `failed (${report.error})` : report.count}`)
    .join('; ')
  lines.push(`Sources: ${status}`)
  const hits = response.hits.slice(0, maxHits)
  if (!hits.length) {
    lines.push('No papers found. Try broader or alternative English keywords, fewer terms, or other sources.')
    return lines.join('\n')
  }
  lines.push(`Showing ${hits.length} of ${response.hits.length} merged results (best first).`, '')
  hits.forEach((hit, i) => {
    const ids = [
      hit.arxivId ? `arXiv:${hit.arxivId}` : '',
      hit.doi ? `doi:${hit.doi}` : '',
      hit.coolId && !hit.arxivId && !hit.doi ? `cool:${hit.coolId}` : ''
    ].filter(Boolean).join(' ')
    const authors = hit.authors.length > 4 ? `${hit.authors.slice(0, 3).join(', ')} et al.` : hit.authors.join(', ')
    const meta = [
      hit.year ? String(hit.year) : '',
      hit.venue ?? '',
      hit.citations !== undefined ? `${hit.citations} citations` : '',
      `via ${hit.sources.map((s) => PAPER_SEARCH_SOURCE_LABELS[s]).join(', ')}`
    ].filter(Boolean).join(' | ')
    lines.push(`[${i + 1}] ${hit.title}`)
    if (authors) lines.push(`    ${authors}`)
    lines.push(`    ${meta}${ids ? ` | ${ids}` : ''}`)
    if (hit.abstract) lines.push(`    ${truncate(hit.abstract, abstractChars)}`)
  })
  return lines.join('\n')
}
