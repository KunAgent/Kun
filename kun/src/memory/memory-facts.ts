import type { MemoryRecord, MemoryUpdateRequest } from '../contracts/memory.js'
import { memoryLifecycleState } from './memory-ranking.js'

type Owner = NonNullable<MemoryRecord['agentContext']>

/** The logical predicate is local to an owner and an exact origin, never a recall grant. */
export function sameAgentFactScope(record: MemoryRecord, scope: Pick<Owner,
  'agentId' | 'sourceConversationId' | 'sourceTaskId' | 'sourceHandoffId' | 'codeProject'>): boolean {
  const owner = record.agentContext
  return record.scope === 'user' && owner?.agentId === scope.agentId &&
    owner.sourceConversationId === scope.sourceConversationId && owner.sourceTaskId === scope.sourceTaskId &&
    owner.sourceHandoffId === scope.sourceHandoffId && owner.codeProject === scope.codeProject
}

/** Reconstruct from cited, approved Code facts only. Never split or reuse stale summary prose. */
export function rebuildCodeSummary(summary: MemoryRecord, records: MemoryRecord[], now: number): MemoryUpdateRequest {
  const owner = summary.agentContext!
  const scoped = records.filter(record => sameAgentFactScope(record, owner))
  const retired = new Set(scoped.map(record => record.supersedes))
  const active = scoped.filter(record => record.factKey && !retired.has(record.id) && memoryLifecycleState(record, now) === 'active')
  const cited = new Set(summary.consolidation!.sourceMemoryIds)
  const facts = active.filter(record => cited.has(record.id) && record.normalizedValue && record.authority === 'reference' &&
    !record.consolidation?.sourceMemoryIds.length && record.provenance?.origin?.startsWith('agent-memory-candidate:') &&
    record.sources.length && record.sources.every(source => source.kind === 'imported' && source.trust === 'imported') &&
    !active.some(other => other.id !== record.id && other.factKey === record.factKey))
    .sort((a, b) => a.id.localeCompare(b.id))
  if (!facts.length) return { disabled: true }
  const deadlines = [summary, ...facts].flatMap(record => [record.validTo, record.expiresAt]).filter((v): v is string => !!v)
  return {
    content: facts.map(record => `• ${record.content}`).join('\n'), sources: [],
    expiresAt: deadlines.length ? new Date(Math.min(...deadlines.map(Date.parse))).toISOString() : undefined,
    confidence: Math.min(summary.confidence, ...facts.map(record => record.confidence)),
    consolidation: { sourceMemoryIds: facts.map(record => record.id), sourceSessionIds: [],
      reason: 'code_fact_summary', evidenceStatus: 'unverified' }
  }
}
