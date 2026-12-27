import type { MemoryRecord } from '../contracts/memory.js'
import { normalizeMemoryScopePath } from './memory-ranking.js'
import { inferSingleFact, type SingleFact } from '../contracts/memory-patterns.js'
export { inferSingleFact, type SingleFact }

export function recordFact(record: MemoryRecord): SingleFact | undefined {
  if (record.agentContext || record.authority !== 'reference' || record.consolidation?.sourceMemoryIds.length) return
  if (!record.factKey) return inferSingleFact(record.content)
  // An edit or timeline switch invalidates the previous normalized value. Only
  // infer a replacement when the recognized statement describes this same key.
  const inferred = record.normalizedValue === undefined ? inferSingleFact(record.content) : undefined
  return { key: record.factKey, value: record.normalizedValue ??
    (inferred?.key === record.factKey ? inferred.value : record.content.trim()) }
}

/** Scope identity must match sameRelationScope, including legacy exact-project paths. */
export function factGroup(record: MemoryRecord, fact = recordFact(record)): string | undefined {
  if (!fact) return
  const location = record.scope === 'user' ? undefined : record.scope === 'workspace' ? record.workspace
    : record.projectIdentity ?? record.project ?? record.workspace
  return JSON.stringify([record.scope, record.scope === 'project' && !!record.projectIdentity,
    normalizeMemoryScopePath(location), fact.key])
}

export function compareFact(candidate: SingleFact | undefined, other: MemoryRecord) {
  if (!candidate) return
  const fact = recordFact(other)
  if (fact?.key === candidate.key) return fact.value === candidate.value ? 'duplicate' : 'conflict'
}
