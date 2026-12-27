import { z } from 'zod'
import { ParticipantAgentId } from '../../contracts/agent-identities.js'
import { RoomIdSchema } from '../../contracts/rooms.js'
import { listMemoryMaintenance, setMemoryMaintenance } from '../../agents/memory-maintenance.js'
import { readJsonBody } from '../read-json-body.js'
import type { AgentRouteAdd } from './register-agent-identity-routes.js'

const Policy = z.object({ conversationId: RoomIdSchema, projectId: z.string().min(1).max(256),
  enabled: z.boolean(), mode: z.enum(['review', 'reinforce']).optional(), clientRequestId: ParticipantAgentId }).strict()

export function registerMemoryMaintenanceRoutes(add: AgentRouteAdd): void {
  const path = '/v1/agents/:agentId/memory-maintenance'
  add('GET', path, (rooms, request, { params }) => listMemoryMaintenance(rooms,
    ParticipantAgentId.parse(params.agentId), RoomIdSchema.parse(new URL(request.url).searchParams.get('conversationId'))))
  add('POST', path, async (rooms, request, { params }) => {
    const body = await readJsonBody(request)
    const input = Policy.parse(body.ok ? body.value : undefined)
    return setMemoryMaintenance(rooms, ParticipantAgentId.parse(params.agentId), input)
  })
}
