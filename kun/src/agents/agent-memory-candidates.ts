import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { MemoryRecord } from '../contracts/memory.js'
import { canonicalMemoryHash } from '../memory/memory-record-normalizer.js'
import { RoomStoreConflictError, type RoomStoredDocument } from '../rooms/room-store.js'
import type { AgentMemoryService } from './agent-memory-service.js'
import type { AgentMemoryCandidate } from './agent-memory-capture-types.js'
import { agentStableId } from './agent-identity-service.js'
import { factScope } from './agent-memory-facts.js'
import { approveAgentFact } from './agent-memory-fact-approval.js'
import { sameAgentFactScope } from '../memory/memory-facts.js'
import { memoryLifecycleState } from '../memory/memory-ranking.js'
import { MemoryRevisionConflictError } from '../memory/memory-revisions.js'
import { assertCodeMemorySource } from './code-memory-import.js'

export const AgentMemoryCandidateDecision = z.object({
  clientRequestId: z.string().min(1).max(128), expectedRevision: z.number().int().nonnegative(),
  decision: z.enum(['allow', 'skip']), expectedTargetFingerprint: z.string().regex(/^[a-f0-9]{64}$/).optional()
}).strict()

export const AgentMemoryCandidateBatchDecision = z.object({
  clientRequestId: z.string().min(1).max(128),
  decision: z.enum(['allow', 'skip']),
  items: z.array(z.object({
    candidateId: z.string().min(1).max(128),
    expectedRevision: z.number().int().nonnegative(),
    expectedTargetFingerprint: z.string().regex(/^[a-f0-9]{64}$/).optional()
  }).strict()).min(1).max(100)
}).strict()
export async function listAgentMemoryCandidates(service: AgentMemoryService, agentId: string, cursor?: number) {
  await service.agents.get(agentId)
  await service.scrubForgotten({ force: true })
  const rows: RoomStoredDocument<AgentMemoryCandidate>[] = []
  let beforeSeq = cursor
  while (rows.length < 21) {
    const page = await service.agents.store.list<AgentMemoryCandidate>('agent_memory_job', {
      participantAgentId: agentId, phase: 'candidate', status: ['pending', 'conflicted'], limit: 21, beforeSeq })
    for (const row of page) {
      if (row.value.codeImport) {
        try { await assertCodeMemorySource(service, row.value) } catch { continue }
      }
      rows.push(row)
      if (rows.length === 21) break
    }
    if (page.length < 21) break
    beforeSeq = page[20].seq
  }
  const candidates = []
  for (const row of rows.slice(0, 20)) {
    let target: MemoryRecord | undefined
    if (row.value.targetId) {
      try { target = await service.find(agentId, row.value.targetId) } catch { /* Report a missing source instead of inventing a replacement. */ }
    }
    if (target && !sameAgentFactScope(target, factScope(row.value))) target = undefined
    candidates.push({ candidate: row.value, revision: row.revision,
      target: target ? { content: target.content, fingerprint: canonicalMemoryHash(target),
        shared: target.agentContext?.shared, disabled: memoryLifecycleState(target, Date.now()) !== 'active' } : undefined })
  }
  return { candidates, nextCursor: rows.length > 20 ? String(rows[19].seq) : undefined }
}
// Serialize allow/skip and receipt replay for a candidate. Different candidates still race at the canonical fact CAS.
const pendingDecisions = new Map<string, Promise<void>>()
export function decideAgentMemoryCandidate(service: AgentMemoryService, agentId: string, candidateId: string, raw: unknown) {
  const run = (pendingDecisions.get(candidateId) ?? Promise.resolve()).then(() => decide(service, agentId, candidateId, raw))
  const done = run.then(() => undefined, () => undefined)
  pendingDecisions.set(candidateId, done)
  void done.then(() => { if (pendingDecisions.get(candidateId) === done) pendingDecisions.delete(candidateId) })
  return run
}

async function decide(service: AgentMemoryService, agentId: string, candidateId: string, raw: unknown) {
  const input = AgentMemoryCandidateDecision.parse(raw)
  await service.scrubForgotten({ force: true })
  const key = agentStableId('agent-memory-decision', candidateId, input.clientRequestId)
  const fingerprint = createHash('sha256').update(JSON.stringify(input)).digest('hex')
  const row = await service.agents.store.get<AgentMemoryCandidate>('agent_memory_job', candidateId)
  if (!row || row.value.phase !== 'candidate' || row.value.id !== candidateId || row.value.participantAgentId !== agentId) {
    throw new Error('agent memory candidate not found')
  }
  const receipt = await service.agents.store.getRequest(key)
  if (receipt) {
    if (receipt.fingerprint !== fingerprint) throw new RoomStoreConflictError('memory decision identity changed')
    if (row.value.codeImport) await assertCodeMemorySource(service, row.value)
    return receipt.result
  }
  if (row.revision !== input.expectedRevision || !['pending', 'conflicted'].includes(row.value.status)) {
    throw new RoomStoreConflictError('memory candidate changed; reload before deciding')
  }
  if (row.value.codeImport) await assertCodeMemorySource(service, row.value)
  let memoryId: string | undefined
  if (input.decision === 'allow') {
    if (!await service.available()) throw new RoomStoreConflictError('agent memory is disabled')
    if (!row.value.targetId && (row.value.action !== 'create' || !row.value.captureScope?.conversationId || input.expectedTargetFingerprint !== undefined)) {
      throw new RoomStoreConflictError('candidate has no valid target or capture scope; capture it again before approving')
    }
    try {
      memoryId = await approveAgentFact(service, row.value, key, input.expectedTargetFingerprint)
    } catch (error) {
      if (error instanceof MemoryRevisionConflictError) throw new RoomStoreConflictError(error.message)
      throw error
    }
  }
  const value: AgentMemoryCandidate = { ...row.value, status: input.decision === 'allow' ? 'completed' : 'skipped', memoryId }
  const result = { candidate: value }
  await service.agents.store.commit({ requestId: key, fingerprint,
    checks: [{ kind: 'agent_memory_job', id: candidateId, expectedRevision: row.revision }],
    puts: [{ kind: 'agent_memory_job', id: candidateId, roomId: row.roomId, value }],
    events: [{ roomId: row.roomId!, kind: 'agent.memory.updated', payload: { agentId } }], result })
  if (value.codeImport) await assertCodeMemorySource(service, value)
  return result
}

export async function decideAgentMemoryCandidatesBatch(service: AgentMemoryService, agentId: string, raw: unknown) {
  const input = AgentMemoryCandidateBatchDecision.parse(raw)
  let decidedCount = 0
  let skippedConflicts = 0
  for (const item of input.items) {
    try {
      await decideAgentMemoryCandidate(service, agentId, item.candidateId, {
        clientRequestId: agentStableId('mem-batch', input.clientRequestId, item.candidateId),
        expectedRevision: item.expectedRevision,
        decision: input.decision,
        ...(item.expectedTargetFingerprint ? { expectedTargetFingerprint: item.expectedTargetFingerprint } : {})
      })
      decidedCount += 1
    } catch (error) {
      if (error instanceof RoomStoreConflictError) skippedConflicts += 1
      else throw error
    }
  }
  return { decidedCount, skippedConflicts }
}
