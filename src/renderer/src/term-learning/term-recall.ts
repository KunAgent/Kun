import { normalizePhrase, type BookEntry } from './term-book'

/** Local, project-scoped BM25. Han bigrams work even without a word segmenter. */
function tokens(text: string): string[] {
  return (normalizePhrase(text).match(/\p{Script=Han}+|(?:(?!\p{Script=Han})[\p{L}\p{M}\p{N}])+/gu) ?? []).flatMap(part => {
    if (!/^\p{Script=Han}/u.test(part)) return [part]
    const chars = Array.from(part)
    return chars.length < 2 ? chars : chars.slice(1).map((char, i) => chars[i] + char)
  })
}

export function buildTermIndex(book: BookEntry[]) {
  const postings = new Map<string, Map<BookEntry, number>>()
  const lengths = new Map<BookEntry, number>()
  let total = 0
  for (const entry of book) {
    const words = [entry.term, ...entry.aliases, ...entry.contexts].flatMap(tokens)
    lengths.set(entry, words.length)
    total += words.length
    for (const word of words) {
      const hits = postings.get(word) ?? new Map<BookEntry, number>()
      hits.set(entry, (hits.get(entry) ?? 0) + 1)
      postings.set(word, hits)
    }
  }
  const avg = total / book.length || 1
  return (text: string): TermMatch | null => {
    const q = normalizePhrase(text)
    if (!q || q.length > 1000 || /^(?:\/|!)|```|https?:\/\//.test(q) || negated(q)) return null
    const sentences = text.split(/[。！？!?；;\r\n]|\.(?:\s|$)/).map(normalizePhrase).filter(Boolean)
    const words = new Set(tokens(q))
    const scores = new Map<BookEntry, number>()
    for (const word of words) {
      const hits = postings.get(word)
      if (!hits) continue
      const idf = Math.log(1 + (book.length - hits.size + 0.5) / (hits.size + 0.5))
      for (const [entry, tf] of hits) {
        const norm = 1.2 * (0.25 + 0.75 * (lengths.get(entry) ?? 0) / avg)
        scores.set(entry, (scores.get(entry) ?? 0) + idf * tf * 2.2 / (tf + norm))
      }
    }
    // Rank is not confidence. Require a separate context word near the phrase.
    let candidate: TermMatch | null = null
    for (const [entry] of [...scores].sort((a, b) => b[1] - a[1])) {
      if (contains(q, entry.term)) continue
      const match = matchInContext(entry, sentences)
      if (!match) continue
      if (candidate) return null // Two plausible meanings: don't guess, even if one ranks first.
      candidate = match
    }
    return candidate
  }
}

export type TermMatch = { entry: BookEntry; alias?: string; strong: boolean }

function matchInContext(entry: BookEntry, sentences: string[]): TermMatch | null {
  for (const sentence of sentences) {
    const contexts = entry.contexts.filter(word => contains(sentence, word))
    if (!contexts.length) continue
    const alias = entry.aliases.find(phrase => contains(sentence, phrase))
    if (alias) {
      const separate = contexts.filter(word => !contains(normalizePhrase(alias), word))
      if (!separate.length) continue
      const strong = sentence.split(',').some(clause =>
        contains(clause, alias) && separate.some(word => contains(clause, word)))
      return { entry, alias, strong }
    }
    const words = new Set(tokens(sentence))
    if (entry.aliases.some(phrase => {
      const parts = new Set(tokens(phrase))
      return parts.size >= 3 && [...parts].filter(word => words.has(word)).length / parts.size >= 0.7
    })) return { entry, strong: false }
  }
  return null
}

export function contains(query: string, phrase: string): boolean {
  const value = normalizePhrase(phrase)
  if (!value) return false
  for (let i = query.indexOf(value); i >= 0; i = query.indexOf(value, i + 1)) {
    if (/^[a-z0-9]/.test(value) && /[a-z0-9]/.test(query[i - 1] ?? '')) continue
    if (/[a-z0-9]$/.test(value) && /[a-z0-9]/.test(query[i + value.length] ?? '')) continue
    return true
  }
  return false
}

export function negated(text: string): boolean {
  return /不要|别再|别把|别让|别改|别用|别做|别调|别加|不想|不用|不需要|不必|不该|不许|不能|不可|不希望|不允许|不是|不再|无需|取消修改|保持原样|别.{0,6}一点|\b(?:not|never|without|avoid|no|don['’]t|can['’]t)\b/i.test(text)
}
