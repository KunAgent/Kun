import type { MemoryRecord } from '../contracts/memory.js'
import { memoryEvidenceStatus } from '../memory/memory-consolidation.js'
import { canonicalMemoryHash } from '../memory/memory-record-normalizer.js'
import { agentStableId } from './agent-identity-service.js'
import type { AgentMemoryService } from './agent-memory-service.js'

/** Scan current support, not candidate.memoryId: a canonical write may have
 * succeeded before the approval receipt, and reinforcement modifies an old id. */
export async function detachCodeEvidence(service: AgentMemoryService, agentId: string, conversationId: string,
  projectId: string, sourceIds: string[]) {
  if (!sourceIds.length) return
  const store = service.store(), agent = { agentId, conversationId, manage: true }
  const revoked = new Set(sourceIds), records: MemoryRecord[] = []
  let before: { updatedAt: string; id: string } | undefined
  for (;;) {
    const page = await store.list({ agent, before, limit: 100 })
    for (const record of page) {
      const owner = record.agentContext
      if (owner?.sourceConversationId === conversationId && owner.agentId === agentId && owner.codeProject &&
        agentStableId('code-project', owner.codeProject) === projectId) records.push(record)
    }
    const last = page.at(-1)
    if (!last || page.length < 100) break
    before = { updatedAt: last.updatedAt, id: last.id }
  }
  const affected = new Set(records.filter((record) => record.sources.some((source) => revoked.has(source.id)) ||
    record.history.some((entry) => entry.snapshot.sources.some((source) => revoked.has(source.id)))).map((record) => record.id))
  // A generated summary cannot be trusted after any ancestor changed. Do not
  // traverse supersedes: a genuinely independent replacement is not a summary.
  const summaries = new Set<string>()
  for (;;) {
    const size = summaries.size
    for (const record of records) {
      if (record.consolidation?.sourceMemoryIds.some((id) => affected.has(id))) {
        summaries.add(record.id)
        affected.add(record.id)
      }
    }
    if (size === summaries.size) break
  }
  for (const record of records) {
    const sources = record.sources.filter((source) => !revoked.has(source.id))
    const changed = sources.length !== record.sources.length
    const disable = summaries.has(record.id) || changed && !sources.length
    if (!changed && (!disable || record.disabledAt)) continue
    const consolidation = record.consolidation && { ...record.consolidation,
      sourceSessionIds: [...new Set(sources.flatMap((source) => source.threadId ? [source.threadId] : []))],
      evidenceStatus: memoryEvidenceStatus(sources) }
    await store.update(record.id, { expectedRevision: record.revision, sources, consolidation,
      ...(disable ? { disabled: true } : {}) }, { agent: { ...agent, expectedFingerprint: canonicalMemoryHash(record) } })
  }
}
