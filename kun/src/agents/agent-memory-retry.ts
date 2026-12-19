import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { RoomRunRecord } from '../contracts/room-runs.js'
import type { RoomRuntimeDeps } from '../rooms/room-runtime-types.js'
import { RoomStoreConflictError, type RoomStoreCommit } from '../rooms/room-store.js'
import { agentStableId } from './agent-identity-service.js'
import type { AgentMemoryCapture } from './agent-memory-capture-types.js'
import { captureForgotten } from './agent-memory-forgetting.js'

const retryRequest = z.object({
  clientRequestId: z.string().trim().min(1).max(128),
  jobs: z.array(z.object({ id: z.string().min(1).max(256), revision: z.number().int().nonnegative() }).strict()).min(1).max(50)
}).strict().refine(({ jobs }) => new Set(jobs.map(job => job.id)).size === jobs.length)

/** A user retry is a new, bounded attempt on the same evidence, not a replay of a stored prompt. */
export async function retryMemoryCaptures(deps: RoomRuntimeDeps, agentId: string, raw: unknown,
  allowed: (job: AgentMemoryCapture) => Promise<boolean>) {
  const input = retryRequest.parse(raw)
  const requestId = agentStableId('agent-memory-retry', agentId, input.clientRequestId)
  const fingerprint = createHash('sha256').update(JSON.stringify(input)).digest('hex')
  const previous = await deps.store.getRequest(requestId)
  if (previous) {
    if (previous.fingerprint !== fingerprint) throw new RoomStoreConflictError('memory retry identity changed')
    return previous.result
  }
  const checks: NonNullable<RoomStoreCommit['checks']> = []
  const puts: NonNullable<RoomStoreCommit['puts']> = []
  const rooms = new Set<string>()
  for (const { id, revision } of input.jobs) {
    const row = await deps.store.get<AgentMemoryCapture>('agent_memory_job', id)
    const job = row?.value
    if (!row || !job || job.id !== id || job.phase !== 'capture' || row.revision !== revision ||
        job.participantAgentId !== agentId || job.roomId !== row.roomId || !['deferred', 'failed'].includes(job.status) ||
        !await allowed(job) || await captureForgotten(deps.agentMemory!, job)) continue
    checks.push({ kind: 'agent_memory_job', id, expectedRevision: revision })
    puts.push({ kind: 'agent_memory_job', id, roomId: job.roomId, value: {
      ...job, status: 'pending', attempts: 0, retryGeneration: (job.retryGeneration ?? 0) + 1,
      error: undefined, retryAt: undefined
    } })
    // Once the next attempt replaces the snapshot this old run will no longer be
    // reachable by the forget scrubber. Drop any legacy prompt and upstream error now.
    const run = job.runId ? await deps.store.get<RoomRunRecord>('room_run', job.runId) : null
    if (run?.value.phase === 'memory' && run.value.contextId === id && run.roomId === job.roomId) {
      checks.push({ kind: 'room_run', id: run.id, expectedRevision: run.revision })
      puts.push({ kind: 'room_run', id: run.id, roomId: job.roomId,
        value: { ...run.value, input: '', reason: undefined, error: undefined } })
    }
    rooms.add(job.roomId)
  }
  if (!rooms.size) throw new RoomStoreConflictError('no eligible memory work')
  const result = { queued: puts.filter(row => row.kind === 'agent_memory_job').length }
  await deps.store.commit({ requestId, fingerprint, checks, puts, result,
    events: [...rooms].map(roomId => ({ roomId, kind: 'agent.memory.updated', payload: { agentId } })) })
  return result
}
