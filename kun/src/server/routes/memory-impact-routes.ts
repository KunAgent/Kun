import { createHash, randomBytes } from 'node:crypto'
import { z } from 'zod'
import { agentStableId } from '../../agents/agent-identity-service.js'
import { editAgentMemory } from '../../agents/agent-memory-edit.js'
import { ParticipantAgentId } from '../../contracts/agent-identities.js'
import { RoomIdSchema } from '../../contracts/rooms.js'
import { ImpactExtent, previewMemoryImpact, type ImpactSnapshot } from '../../memory/memory-impact.js'
import { MemoryNotFoundError } from '../../memory/memory-not-found-error.js'
import { MemoryRevisionConflictError } from '../../memory/memory-revisions.js'
import type { RoomRuntime } from '../../rooms/room-runtime.js'
import { RoomStoreConflictError } from '../../rooms/room-store.js'
import { readJsonBody } from '../read-json-body.js'
import type { AgentRouteAdd } from './register-agent-identity-routes.js'

const Preview = z.object({ action: z.enum(['forget', 'erase']), extent: ImpactExtent,
  conversationId: RoomIdSchema.optional() }).strict()
const Confirm = z.object({ clientRequestId: ParticipantAgentId, previewToken: z.string().min(1).max(256),
  confirmation: z.object({ memoryId: ParticipantAgentId, irreversible: z.literal(true) }).strict(),
  conversationId: RoomIdSchema.optional() }).strict()
type Pending = z.infer<typeof Preview> & { id: string; agentId: string; snapshot: ImpactSnapshot; expires: number }

async function body(request: Request) {
  const parsed = await readJsonBody(request)
  if (!parsed.ok) throw new z.ZodError([{ code: 'custom', path: [], message: 'invalid request body' }])
  return parsed.value
}
async function authorize(rooms: RoomRuntime, agentId: string, conversationId?: string) {
  await rooms.agents.get(agentId)
  if (!conversationId) return
  const room = await rooms.service.get(conversationId)
  if (room.deletedAt || room.conversationKind !== 'user_agent' || room.members[0]?.participantAgentId !== agentId ||
      room.members[0].removedAt) throw new MemoryNotFoundError()
}

export function registerMemoryImpactRoutes(add: AgentRouteAdd) {
  const pending = new Map<string, Pending>()
  const base = '/v1/agents/:agentId'
  add('POST', base + '/memories/:id/impact-preview', async (rooms, request, { params }) => {
    const agentId = ParticipantAgentId.parse(params.agentId), id = ParticipantAgentId.parse(params.id)
    const input = Preview.parse(await body(request))
    return rooms.exclusive(async () => {
      await authorize(rooms, agentId, input.conversationId)
      const agent = { agentId, conversationId: input.conversationId, manage: true }
      const snapshot = await previewMemoryImpact(rooms.agentMemory.store(), { agent, id, extent: input.extent })
      const previewToken = randomBytes(32).toString('base64url')
      const now = Date.now()
      for (const [key, entry] of pending) if (entry.expires <= now) pending.delete(key)
      if (pending.size >= 256) pending.delete(pending.keys().next().value!)
      pending.set(previewToken, { ...input, agentId, id, snapshot, expires: now + 5 * 60_000 })
      return { previewToken, affectedIds: [...snapshot.affectedIds], affectedCount: snapshot.affectedIds.length }
    })
  })
  add('POST', base + '/memory-operations/confirm', async (rooms, request, { params }) => {
    const agentId = ParticipantAgentId.parse(params.agentId)
    const input = Confirm.parse(await body(request))
    return rooms.exclusive(async () => {
      await authorize(rooms, agentId, input.conversationId)
      const requestHash = createHash('sha256').update(JSON.stringify(input)).digest('hex')
      const key = agentStableId('agent-memory-confirm', agentId, input.clientRequestId)
      const replay = await rooms.agents.store.getRequest(key)
      if (replay) {
        if (replay.fingerprint !== requestHash) throw new RoomStoreConflictError('memory confirmation identity changed')
        return replay.result
      }
      const preview = pending.get(input.previewToken)
      if (!preview || preview.agentId !== agentId || preview.id !== input.confirmation.memoryId ||
        preview.conversationId !== input.conversationId || preview.expires <= Date.now()) {
        throw new RoomStoreConflictError('invalid or expired memory impact preview')
      }
      try {
        const result = await editAgentMemory(rooms.agentMemory, agentId, preview.id, {
          clientRequestId: input.clientRequestId, expectedFingerprint: preview.snapshot.targetFingerprint,
          ...(preview.action === 'erase' ? { erase: true, eraseConfirmation: input.confirmation } : { forget: true })
        }, preview.conversationId, { extent: preview.extent, snapshot: preview.snapshot, requestHash })
        pending.delete(input.previewToken)
        return result
      } catch (error) {
        if (error instanceof MemoryRevisionConflictError || error instanceof MemoryNotFoundError) {
          throw new RoomStoreConflictError('memory impact changed; preview again')
        }
        throw error
      }
    })
  })
}
