/** Small text helpers shared by the paper-search connectors. */

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' '
}

export function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, body: string) => {
    if (body[0] === '#') {
      const code = body[1] === 'x' || body[1] === 'X'
        ? Number.parseInt(body.slice(2), 16)
        : Number.parseInt(body.slice(1), 10)
      return Number.isFinite(code) ? String.fromCodePoint(code) : whole
    }
    return NAMED_ENTITIES[body.toLowerCase()] ?? whole
  })
}

/** Strip markup (HTML/JATS), decode entities and collapse whitespace. */
export function cleanText(raw: string | undefined | null): string {
  if (!raw) return ''
  return decodeEntities(raw.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim()
}

/** `https://doi.org/10.1/x` / `doi:10.1/x` / `10.1/X` → `10.1/x`. */
export function normalizeDoi(raw: string | undefined | null): string | undefined {
  if (!raw) return undefined
  const m = raw.trim().match(/10\.\d{4,9}\/\S+/)
  return m ? m[0].replace(/[.,;]+$/, '').toLowerCase() : undefined
}

/** arXiv id without version from an id, abs/pdf URL or `arXiv:` string. */
export function normalizeArxivId(raw: string | undefined | null): string | undefined {
  if (!raw) return undefined
  const modern = raw.match(/(\d{4}\.\d{4,5})(v\d+)?/i)
  if (modern) return modern[1]
  const legacy = raw.match(/([a-z-]+(?:\.[A-Z]{2})?\/\d{7})(v\d+)?/i)
  return legacy ? legacy[1].toLowerCase() : undefined
}

/** Normalize standalone IDs and pasted links identically for remote and local search. */
export function exactPaperId(query: string): { doi: string; arxivId?: string } | undefined {
  const doi = /^(?:doi:\s*|https?:\/\/(?:dx\.)?doi\.org\/)?(10\.\d{4,9}\/[^\s?#]+)(?:[?#]\S*)?$/i.exec(query)?.[1]
    ?.replace(/[.,;]+$/, '').toLowerCase()
  if (doi && !doi.startsWith('10.48550/arxiv.')) return { doi }
  const input = doi ? doi.slice('10.48550/arxiv.'.length) : query
  const arxivId = /^(?:arxiv:\s*|https?:\/\/(?:www\.|export\.)?arxiv\.org\/(?:abs|pdf|html)\/)?(\d{4}\.\d{4,5}|[a-z-]+(?:\.[a-z]{2})?\/\d{7})(?:v\d+)?(?:\.pdf)?\/?(?:[?#]\S*)?$/i.exec(input)?.[1]
  return arxivId ? { arxivId, doi: `10.48550/arxiv.${arxivId.toLowerCase()}` } : undefined
}

/** A title alone must not join distinct papers. A shared strong identifier
 * still connects a preprint to its publication even if the DOI changed. */
export function paperIdsConflict(a: readonly string[], b: readonly string[]): boolean {
  let conflict = false
  for (const prefix of ['doi:', 'arxiv:', 'cool:']) {
    const id = a.find((key) => key.startsWith(prefix))
    if (!id) continue
    if (b.includes(id)) return false
    if (b.some((key) => key.startsWith(prefix))) conflict = true
  }
  return conflict
}

/** Title comparison key: letters and digits only, lowercased. */
export function titleKey(title: string): string {
  return [...title.toLowerCase()].filter((c) => /[\p{L}\p{N}]/u.test(c)).join('')
}

export function yearOf(raw: string | number | undefined | null): number | undefined {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : undefined
  const m = raw?.match(/\b(1[89]\d{2}|20\d{2})\b/)
  return m ? Number(m[1]) : undefined
}

export function inYearRange(year: number | undefined, from?: number, to?: number): boolean {
  if (year === undefined) return from === undefined && to === undefined
  if (from !== undefined && year < from) return false
  if (to !== undefined && year > to) return false
  return true
}

/** True when the text contains CJK characters (used for query-language hints). */
export function containsCjk(text: string): boolean {
  return /[぀-ヿ㐀-䶿一-鿿가-힯]/u.test(text)
}

const TITLE_STOPWORDS = new Set([
  'a', 'an', 'the', 'of', 'for', 'in', 'on', 'at', 'to', 'and', 'or', 'with',
  'via', 'by', 'is', 'are', 'be', 'as', 'from', 'using', 'based'
])

/**
 * Content-word token set of a title for fuzzy merging. Stopwords and tokens
 * shorter than 2 chars are dropped so "A Survey of X" ≈ "Survey of X".
 */
export function titleTokens(title: string): Set<string> {
  const tokens = new Set<string>()
  for (const raw of title.toLowerCase().split(/[^\p{L}\p{N}]+/u)) {
    if (raw.length >= 2 && !TITLE_STOPWORDS.has(raw)) tokens.add(raw)
  }
  return tokens
}

export function jaccardSimilarity(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0
  let intersection = 0
  for (const token of a) if (b.has(token)) intersection += 1
  return intersection / (a.size + b.size - intersection)
}
