import type { MemoryRecord } from '../contracts/memory.js'
import { memoryLifecycleState } from '../memory/memory-ranking.js'
import { canonicalMemoryHash } from '../memory/memory-record-normalizer.js'
import type { RoomRuntime } from '../rooms/room-runtime.js'
import { codeAccess, codeProject } from './code-memory-access.js'

/** Detect stale summaries, including indirect dependents. Never pick a winner among conflicting facts. */
export function reviewProjectMemories(records: MemoryRecord[], now: number) {
  const byId = new Map(records.map(record => [record.id, record]))
  const retired = new Set(records.flatMap(record => record.supersedes ? [record.supersedes] : []))
  const heads = new Map<string, string>()
  const conflicts = new Set<string>()
  const invalid = new Set<string>()
  let expired = 0
  for (const record of records) {
    const state = memoryLifecycleState(record, now)
    if (state === 'expired') expired++
    if (state !== 'active' || retired.has(record.id)) { invalid.add(record.id); continue }
    if (!record.factKey) continue
    const other = heads.get(record.factKey)
    if (other) {
      invalid.add(other); invalid.add(record.id)
      conflicts.add(record.factKey)
    } else heads.set(record.factKey, record.id)
  }
  const children = new Map<string, string[]>()
  for (const record of records) {
    for (const id of record.consolidation?.sourceMemoryIds ?? []) {
      const source = byId.get(id)
      const builtAt = record.consolidation?.reason === 'code_fact_summary' ? record.updatedAt : record.createdAt
      if (!source || Date.parse(source.updatedAt) > Date.parse(builtAt)) invalid.add(record.id)
      const ids = children.get(id) ?? []
      ids.push(record.id)
      children.set(id, ids)
    }
  }
  // Set iteration includes newly added descendants, and terminates even on corrupt cycles.
  for (const id of invalid) for (const child of children.get(id) ?? []) invalid.add(child)
  const stale = records.filter(record => invalid.has(record.id) && record.consolidation?.sourceMemoryIds.length &&
    !record.factKey && !record.supersedes && !retired.has(record.id) && memoryLifecycleState(record, now) === 'active')
  return { expired, conflicts: conflicts.size, stale }
}

export async function maintainProjectSummaries(rooms: RoomRuntime, agentId: string, conversationId: string,
  projectId: string, project: string, now: number, current: () => Promise<boolean>) {
  const agent = { agentId, conversationId, manage: true }
  const store = rooms.agentMemory.store()
  const records: MemoryRecord[] = []
  let before: { updatedAt: string; id: string } | undefined
  for (;;) {
    if (!await current()) return
    const page = await store.list({ agent, before, limit: 100 })
    for (const record of page) {
      const owner = record.agentContext
      if (record.scope === 'user' && owner?.agentId === agentId && owner.sourceConversationId === conversationId &&
        owner.codeProject === project && !owner.sourceHandoffId && !owner.sourceTaskId) records.push(record)
    }
    if (page.length < 100) break
    const last = page.at(-1)!
    before = { updatedAt: last.updatedAt, id: last.id }
  }
  const { expired, conflicts, stale } = reviewProjectMemories(records, now)
  const editable = stale.filter(record => !record.agentContext?.locked && record.authority === 'reference')
  for (const record of editable.slice(0, 5)) {
    await rooms.exclusive(async () => {
      if (!await current()) return
      await rooms.deps.assertOwnership()
      codeProject((await codeAccess(rooms, agentId, conversationId)).projects, projectId)
      if (!await current()) return
      await store.update(record.id, { expectedRevision: record.revision }, {
        mutationOrigin: 'inference', agent: { ...agent, expectedFingerprint: canonicalMemoryHash(record), rebuildCodeSummary: true }
      })
    })
  }
  return { expired, conflicts, protectedSummaries: stale.length - editable.length, pending: editable.length > 5 }
}
