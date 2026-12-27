import { createHash } from 'node:crypto'
import { MemoryUpdateRequest, type MemoryRecord } from '../contracts/memory.js'
import { containsCredentialLikeData } from '../memory/memory-distillation.js'
import { canonicalMemoryHash } from '../memory/memory-record-normalizer.js'
import { confirmedImpact, type ImpactSnapshot, type ImpactQuery } from '../memory/memory-impact.js'
import { MemoryNotFoundError } from '../memory/memory-not-found-error.js'
import { MemoryRevisionConflictError } from '../memory/memory-revisions.js'
import { MemoryForgottenError } from '../memory/memory-forgetting.js'
import { isRoutineRecord, routineFact, routineValidity } from '../memory/routine-facts.js'
import type { Room } from '../contracts/rooms.js'
import { RoomStoreConflictError, type RoomStoredDocument } from '../rooms/room-store.js'
import { agentStableId } from './agent-identity-service.js'
import { AgentMemoryEdit, type AgentMemoryService } from './agent-memory-service.js'
import type { z } from 'zod'

type Confirmation = { extent: ImpactQuery['extent']; snapshot: ImpactSnapshot; requestHash: string }
type EditJob = { id: string; phase: 'edit'; status: 'prepared' | 'completed' | 'conflicted';
  participantAgentId: string; memoryId: string; input: z.infer<typeof AgentMemoryEdit>;
  fingerprint: string; conversationId?: string; error?: string; impact?: Confirmation }
async function finish(service: AgentMemoryService, row: RoomStoredDocument<EditJob>, memory: MemoryRecord) {
  const job = row.value
  const result = job.impact ? { forgotten: true, memoryId: memory.id, affectedIds: job.impact.snapshot.affectedIds }
    : { memory, fingerprint: canonicalMemoryHash(memory) }
  const receipt = await service.agents.store.commit({ requestId: job.id, fingerprint: job.fingerprint,
    checks: [{ kind: 'agent_memory_job', id: job.id, expectedRevision: row.revision }],
    puts: [{ kind: 'agent_memory_job', id: job.id, taskId: job.memoryId, roomId: row.roomId,
      value: { ...job, status: 'completed' } }], result,
    events: [{ roomId: row.roomId!, kind: 'agent.memory.updated', payload: { agentId: job.participantAgentId, id: job.memoryId } }] })
  return receipt.result
}
async function finishErasure(service: AgentMemoryService, row: RoomStoredDocument<EditJob>, affectedIds: string[]) {
  const job = row.value
  if (job.impact && JSON.stringify([...affectedIds].sort()) !== JSON.stringify(job.impact.snapshot.affectedIds)) {
    throw new RoomStoreConflictError('memory erasure receipt changed')
  }
  const result = { erased: true, memoryId: job.memoryId, affectedIds: job.impact?.snapshot.affectedIds ?? affectedIds }
  await service.scrubForgotten({ force: true })
  if (service.agents.store.scrubMemoryData) {
    for (let start = 0; start < affectedIds.length; start += 1000) {
      await service.agents.store.scrubMemoryData({ memoryIds: affectedIds.slice(start, start + 1000), preserveOperationId: job.id })
    }
  }
  const receipt = await service.agents.store.commit({ requestId: job.id, fingerprint: job.fingerprint,
    checks: [{ kind: 'agent_memory_job', id: job.id, expectedRevision: row.revision }],
    puts: [{ kind: 'agent_memory_job', id: job.id, taskId: job.memoryId, roomId: row.roomId,
      value: { ...job, status: 'completed' } }], result,
    events: [{ roomId: row.roomId!, kind: 'agent.memory.erased', payload: { agentId: job.participantAgentId, id: job.memoryId } }] })
  return receipt.result
}
function routineCorrection(current: MemoryRecord, content?: string) {
  if (!content || !isRoutineRecord(current) || (content === current.content && current.normalizedValue)) return
  const fact = routineFact(content)
  if (!fact || fact.key !== current.factKey || fact.scope !== (current.agentContext?.codeProject ? 'project' : 'user')) {
    throw new RoomStoreConflictError('Correct one supported preference or fact without changing its key or scope')
  }
  return fact
}

async function apply(service: AgentMemoryService, row: RoomStoredDocument<EditJob>) {
  const job = row.value, input = job.input
  let current: MemoryRecord
  try { current = await service.find(job.participantAgentId, job.memoryId, job.conversationId) }
  catch (error) {
    const erasedIds = input.erase ? await service.store().erasureReceipt?.(job.id) : undefined
    if (erasedIds?.length) return finishErasure(service, row, erasedIds)
    throw error
  }
  if (current.agentContext?.lastOperationId === job.id) {
    if (input.forget) await service.scrubForgotten({ force: true })
    return finish(service, row, current)
  }
  if (canonicalMemoryHash(current) !== input.expectedFingerprint) throw new RoomStoreConflictError('memory changed; reload before editing')
  const owner = current.agentContext!
  const access = { agent: { agentId: job.participantAgentId, manage: true, conversationId: job.conversationId,
    operationId: job.id, expectedFingerprint: input.expectedFingerprint } }
  if (job.impact) {
    const store = service.store()
    if (!store.lifecycle || !input.erase && !input.forget) throw new RoomStoreConflictError('memory lifecycle is unavailable')
    const guard = { id: current.id, extent: job.impact.extent, fingerprint: job.impact.snapshot.fingerprint }
    const agent = { ...access.agent, expectedImpact: guard }
    const result = await confirmedImpact.run({ guard, agent }, () => store.lifecycle!(current.id, {
      action: input.erase ? 'erase' : 'forget', expectedRevision: job.impact!.snapshot.revision,
      confirmation: input.eraseConfirmation
    }, { agent }))
    if (input.erase) return finishErasure(service, row, result.affectedIds)
    await service.scrubForgotten({ force: true })
    return finish(service, row, result.memory!)
  }
  if (input.erase || input.rollbackRevision !== undefined) {
    const store = service.store()
    if (!store.lifecycle) throw new RoomStoreConflictError('memory lifecycle is unavailable')
    const result = await store.lifecycle(current.id, {
      action: input.erase ? 'erase' : 'rollback', expectedRevision: current.revision,
      targetRevision: input.rollbackRevision, confirmation: input.eraseConfirmation
    }, access)
    if (input.erase) return finishErasure(service, row, result.affectedIds)
    return finish(service, row, result.memory!)
  }
  // Keep prior evidence in the revision, never as proof of the new value.
  const fact = routineCorrection(current, input.content)
  const observedAt = new Date().toISOString()
  const memory = input.forget ? await service.store().delete(current.id, access) :
    await service.store().update(current.id, MemoryUpdateRequest.parse({
      expectedRevision: current.revision, content: input.content, disabled: input.disabled,
      ...(fact && input.content && {
        normalizedValue: fact.value, observedAt,
        ...routineValidity({ ...fact, change: 'correct' }, input.content, observedAt),
        sources: [{ id: job.id, kind: 'user', trust: 'explicit-user', locator: `routine-edit:${job.id}`,
          excerpt: input.content, contentHash: createHash('sha256').update(input.content).digest('hex') }]
      }),
      agentContext: { ...owner, lastOperationId: job.id,
        locked: input.locked ?? (input.content ? true : owner.locked),
        shared: input.shared ?? owner.shared, sharedConversationIds: input.sharedConversationIds ?? owner.sharedConversationIds,
        sharedProjectRoots: input.sharedProjectRoots ?? owner.sharedProjectRoots }
    }), access)
  if (input.forget) await service.scrubForgotten({ force: true })
  return finish(service, row, memory)
}
export async function recoverAgentMemoryEdits(service: AgentMemoryService, memoryId?: string, roomId?: string) {
  const rows = await service.agents.store.list<EditJob>('agent_memory_job', {
    taskId: memoryId, roomId, phase: 'edit', status: 'prepared', order: 'asc', limit: 50 })
  for (const row of rows) {
    try {
      const parsed = AgentMemoryEdit.safeParse(row.value.input)
      if (!parsed.success || parsed.data.erase && parsed.data.eraseConfirmation?.memoryId !== row.value.memoryId) {
        throw new RoomStoreConflictError('invalid prepared memory edit; submit a new confirmed request')
      }
      await apply(service, row)
    } catch (error) {
      if (!(error instanceof RoomStoreConflictError) && !(error instanceof MemoryRevisionConflictError) && !(error instanceof MemoryForgottenError) &&
        !(row.value.impact && error instanceof MemoryNotFoundError)) throw error
      await service.agents.store.commit({ requestId: 'conflict:' + row.id,
        checks: [{ kind: 'agent_memory_job', id: row.id, expectedRevision: row.revision }],
        puts: [{ kind: 'agent_memory_job', id: row.id, taskId: row.taskId, roomId: row.roomId,
          value: { ...row.value, status: 'conflicted', error: error.message } }] })
    }
  }
}
export async function editAgentMemory(service: AgentMemoryService, agentId: string, id: string, raw: unknown,
  conversationId?: string, impact?: Confirmation) {
  const input = AgentMemoryEdit.parse(raw)
  if (input.erase && input.eraseConfirmation?.memoryId !== id) {
    throw new RoomStoreConflictError('confirm the exact memory before irreversible erasure')
  }
  await service.agents.get(agentId)
  if (conversationId !== undefined && !impact) await service.find(agentId, id, conversationId)
  await recoverAgentMemoryEdits(service, id, conversationId)
  const key = impact ? agentStableId('agent-memory-confirm', agentId, input.clientRequestId) : conversationId === undefined
    ? agentStableId('agent-memory-edit', agentId, id, input.clientRequestId)
    : agentStableId('agent-memory-edit', agentId, id, conversationId, input.clientRequestId)
  const hash = impact?.requestHash ?? createHash('sha256').update(JSON.stringify(input)).digest('hex')
  const replay = await service.agents.store.getRequest(key)
  if (replay) {
    if (replay.fingerprint !== hash) throw new RoomStoreConflictError('memory edit identity changed')
    return replay.result
  }
  let current: MemoryRecord
  try { current = await service.find(agentId, id, conversationId) }
  catch (error) {
    if (impact) throw error
    if (input.erase && input.eraseConfirmation?.memoryId === id && input.eraseConfirmation.irreversible) {
      const completed = await service.agents.store.list<EditJob>('agent_memory_job', {
        taskId: id, phase: 'edit', status: 'completed', limit: 50 })
      const prior = completed.find((row) => row.value.participantAgentId === agentId &&
        row.value.input?.erase && row.value.input.expectedFingerprint === input.expectedFingerprint)
      const receipt = prior ? await service.agents.store.getRequest(prior.id) : null
      if (receipt?.result && typeof receipt.result === 'object' &&
        (receipt.result as { erased?: boolean }).erased === true) return receipt.result
    }
    throw error
  }
  if (current.agentContext?.codeProject && (input.shared || input.sharedProjectRoots?.length || input.sharedConversationIds?.length)) {
    throw new RoomStoreConflictError('Code project memories cannot be shared')
  }
  if (conversationId !== undefined && current.deletedAt && !(impact && input.erase)) throw new RoomStoreConflictError('memory was already forgotten')
  if (canonicalMemoryHash(current) !== input.expectedFingerprint) throw new RoomStoreConflictError('memory changed; reload before editing')
  routineCorrection(current, input.content) // Reject unsupported edits before preparing a durable job.
  if (input.shared && current.type !== 'preference') throw new RoomStoreConflictError('only a preference can be universal')
  if (input.content && containsCredentialLikeData({ content: input.content, type: current.type,
    confidence: 1, importance: current.importance, tags: [], observedAt: new Date().toISOString(), sources: current.sources })) {
    throw new RoomStoreConflictError('credential-like content cannot be saved as memory')
  }
  for (const roomId of input.sharedConversationIds ?? []) {
    const room = await service.agents.store.get<Room>('room', roomId)
    if (!room?.value.members.some((member) => member.participantAgentId === agentId && !member.removedAt)) {
      throw new RoomStoreConflictError('sharing requires this agent to participate in the target conversation')
    }
  }
  const missingRoots = new Set(input.sharedProjectRoots ?? [])
  let afterSeq = 0
  while (missingRoots.size) {
    const rooms = await service.agents.store.list<Room>('room', { limit: 50, afterSeq, order: 'asc' })
    for (const room of rooms) {
      const member = room.value.members.find((m) => m.participantAgentId === agentId && m.enabled && !m.removedAt)
      for (const repo of room.value.repositories) {
        if (member?.allowedRepositoryIds.includes(repo.id) && repo.availability === 'available') missingRoots.delete(repo.canonicalRoot)
      }
    }
    if (rooms.length < 50) break
    afterSeq = rooms.at(-1)!.seq
  }
  if (missingRoots.size) throw new RoomStoreConflictError('share only to an authorized canonical project')
  const job: EditJob = { id: key, phase: 'edit', status: 'prepared', participantAgentId: agentId, memoryId: id, input, fingerprint: hash, conversationId, ...(impact ? { impact } : {}) }
  await service.agents.store.commit({ requestId: 'prepare:' + key, fingerprint: hash,
    checks: [{ kind: 'agent_memory_job', id: key, expectedRevision: null }],
    puts: [{ kind: 'agent_memory_job', id: key, roomId: current.agentContext!.sourceConversationId, taskId: id, value: job }] })
  return apply(service, (await service.agents.store.get<EditJob>('agent_memory_job', key))!)
}
