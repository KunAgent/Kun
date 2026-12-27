import { memoryConcepts, queryConcepts } from './memory-concepts.js'
import type { RankedMemory } from './memory-ranking.js'
import { applyMemoryContextBudget, type MemoryContextBudgetResult } from './memory-retrieval-trace.js'

/** A bounded, local sparse-vector experiment. No model calls, retained query, or independent access path. */
function topicalVector(text: string, query = false) {
  // Expand before queryConcepts so its private-query guard still applies.
  const expanded = text.slice(0, 4096)
    .replace(/审美|界面偏好|visual preferences?/giu, ' theme ')
    .replace(/踩坑|教训|lessons learned/giu, ' postmortem ')
  return new Set(query ? queryConcepts(expanded) : memoryConcepts(expanded))
}

/** Extra FTS topic IDs only, never raw text. Keep this lane out of the live candidate set. */
export function shadowTopics(query: string) {
  if (query.length > 4096 || !/审美|界面偏好|visual preferences?|踩坑|教训|lessons learned/iu.test(query)) return []
  const existing = new Set(queryConcepts(query))
  return [...topicalVector(query, true)].filter(topic => !existing.has(topic))
}

function cosine(query: Set<string>, text: string) {
  if (!query.size) return 0
  const terms = topicalVector(text)
  if (!terms.size) return 0
  let common = 0
  for (const term of query) if (terms.has(term)) common++
  return common / Math.sqrt(query.size * terms.size)
}

/** Input must already be restricted to the visible, current, non-conflicting reference pool. */
export function shadowOrder(query: string, pool: readonly RankedMemory[]) {
  const terms = topicalVector(query, true)
  const normalized = query.toLowerCase()
  const rows = pool.map((item, index) => ({
    item, index, score: 0,
    semantic: cosine(terms, item.record.content),
    entity: item.record.tags.slice(0, 16).some(tag => {
      const name = tag.replace(/^(?:person|project|event):/iu, '').trim().toLowerCase()
      return name.length >= 2 && normalized.includes(name)
    }) ? 1 : 0
  }))
  type Row = typeof rows[number]
  function fuse(weight: number, feature: (row: Row) => number) {
    const lane = rows.filter(row => feature(row) > 0).sort((a, b) => feature(b) - feature(a) || a.index - b.index)
    let rank = 1
    for (const [index, row] of lane.entries()) {
      if (index && feature(row) !== feature(lane[index - 1])) rank = index + 1
      row.score += weight / (20 + rank)
    }
  }
  fuse(1, row => row.item.features.lexical)
  fuse(0.9, row => row.semantic)
  fuse(0.7, row => row.entity)
  fuse(0.3, row => row.item.features.scopeAffinity)
  fuse(0.2, row => row.item.features.freshness)
  fuse(0.25, row => row.item.features.importance)
  return rows.sort((a, b) => b.score - a.score || a.index - b.index).map(row => row.item)
}

export function compareShadow(query: string, eligible: readonly RankedMemory[], baseline: MemoryContextBudgetResult,
  limit: number, budget: number, now: number, extra: readonly RankedMemory[] = [], started = performance.now()) {
  if ((!extra.length && eligible.length < 2) || !limit || !budget || query.length > 4096) return
  const novel = new Set(extra.slice(0, 16).map(row => row.record.id))
  const pool = [...eligible.slice(0, 64 - novel.size), ...extra.slice(0, 16)]
  const ranked = shadowOrder(query, pool)
  const candidate = applyMemoryContextBudget(ranked, limit, budget, now, true)
  const original = new Set(baseline.records.map(record => record.id))
  return {
    compared: pool.length,
    selected: candidate.records.length,
    overlap: candidate.records.filter(record => original.has(record.id)).length,
    additional: candidate.records.filter(record => novel.has(record.id)).length,
    topChanged: candidate.records[0]?.id !== baseline.records[0]?.id,
    characters: candidate.selectedCharacters,
    elapsedMs: Math.max(0, Math.round((performance.now() - started) * 100) / 100)
  }
}
