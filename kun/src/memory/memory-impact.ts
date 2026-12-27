import { AsyncLocalStorage } from 'node:async_hooks'
import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { MemoryRecord } from '../contracts/memory.js'
import type { AgentMemoryAccess } from './agent-memory-scope.js'
import type { MemoryStore } from './memory-store.js'
import { readMemoryImpactRecords } from './memory-canonical-files.js'
import { sameAgentFactScope } from './memory-facts.js'
import { sameRelationScope } from './memory-relations.js'
import { MemoryNotFoundError } from './memory-not-found-error.js'
import { canonicalMemoryHash } from './memory-record-normalizer.js'
import { MemoryRevisionConflictError } from './memory-revisions.js'

export const ImpactExtent = z.enum(['record_and_descendants', 'fact_chain'])
export const ImpactSnapshot = z.object({
  affectedIds: z.array(z.string()).min(1), fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
  revision: z.number().int().positive(), targetFingerprint: z.string().regex(/^[a-f0-9]{64}$/)
}).strict()
export type ImpactSnapshot = z.infer<typeof ImpactSnapshot>
type ImpactGuard = NonNullable<AgentMemoryAccess['expectedImpact']>
export type ImpactQuery = { id: string; agent: AgentMemoryAccess; extent: z.infer<typeof ImpactExtent> }

/** A scoped list would omit unauthorized descendants and could falsely approve a partial cascade. */
export async function previewMemoryImpact(store: MemoryStore & { previewImpact?(query: ImpactQuery): Promise<ImpactSnapshot> }, query: ImpactQuery) {
  if (store.previewImpact) return store.previewImpact(query)
  if (!store.getById || !query.agent.manage) throw new MemoryNotFoundError()
  await store.getById(query.id, { agent: query.agent })
  const { rootDir } = await store.diagnostics()
  const records = await readMemoryImpactRecords(rootDir)
  return memoryImpact(records, query.id, query.extent, query.agent).snapshot
}

export function memoryParents(record: MemoryRecord): Set<string> {
  const parents = new Set(record.consolidation?.sourceMemoryIds)
  if (record.supersedes) parents.add(record.supersedes)
  return parents
}

/** Follow replacement ancestors only, never the other inputs of a mixed summary. */
export function affectedMemories(records: readonly MemoryRecord[], id: string, extent: z.infer<typeof ImpactExtent>,
  previous: Iterable<string> = []) {
  const byId = new Map(records.map((record) => [record.id, record]))
  const children = new Map<string, string[]>()
  for (const record of records) {
    for (const parent of memoryParents(record)) {
      const list = children.get(parent) ?? []
      list.push(record.id)
      children.set(parent, list)
    }
  }
  const ids = new Set([id, ...previous])
  if (extent === 'fact_chain') {
    let current = byId.get(id)
    while (current?.supersedes && !ids.has(current.supersedes)) {
      current = byId.get(current.supersedes)
      if (!current) throw new MemoryNotFoundError()
      ids.add(current.id)
    }
  }
  for (const parent of ids) for (const child of children.get(parent) ?? []) ids.add(child)
  return records.filter((record) => ids.has(record.id))
}

export function memoryImpact(records: readonly MemoryRecord[], id: string, extent: z.infer<typeof ImpactExtent>, agent: AgentMemoryAccess) {
  const target = records.find((record) => record.id === id)
  const owner = target?.agentContext
  if (!target || !owner || !agent.manage || owner.agentId !== agent.agentId ||
    agent.conversationId !== undefined && owner.sourceConversationId !== agent.conversationId) throw new MemoryNotFoundError()
  const affected = affectedMemories(records, id, extent)
  if (affected.some((record) => !sameAgentFactScope(record, owner))) throw new MemoryNotFoundError()
  const hashes = affected.map((record) => [record.id, canonicalMemoryHash(record)] as const)
    .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
  const snapshot: ImpactSnapshot = { affectedIds: hashes.map(([key]) => key),
    fingerprint: createHash('sha256').update(JSON.stringify(hashes)).digest('hex'),
    revision: target.revision, targetFingerprint: canonicalMemoryHash(target) }
  return { affected, snapshot }
}

// Carry the guard through the existing lifecycle transaction, including its nested deleteNow.
// The canonical owner installs it again after the Manager RPC boundary.
export const confirmedImpact = new AsyncLocalStorage<{ guard: ImpactGuard; agent: AgentMemoryAccess }>()
export function checkedDescendants(records: readonly MemoryRecord[], id: string): MemoryRecord[] {
  const expected = confirmedImpact.getStore()
  if (!expected) {
    const affected = affectedMemories(records, id, 'record_and_descendants')
    const target = affected.find(record => record.id === id)
    if (!target || affected.some(record => target.agentContext
      ? !sameAgentFactScope(record, target.agentContext) : !sameRelationScope(target, record))) {
      throw new MemoryRevisionConflictError('memory impact extends beyond the confirmed scope')
    }
    return affected
  }
  const { guard, agent } = expected
  let result: ReturnType<typeof memoryImpact>
  try { result = memoryImpact(records, id, guard.extent, agent) }
  catch (error) {
    if (error instanceof MemoryNotFoundError) throw new MemoryRevisionConflictError('memory impact changed; preview again')
    throw error
  }
  const { affected, snapshot } = result
  if (guard.id !== id || snapshot.fingerprint !== guard.fingerprint) {
    throw new MemoryRevisionConflictError('memory impact changed; preview again')
  }
  return affected
}
