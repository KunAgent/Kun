import { memoryProviderModels, memoryErrorCode } from '../../memory/memory-extraction-model.js'
import { canonicalMemoryHash } from '../../memory/memory-record-normalizer.js'
import { agentOnboardingState, updateAgentOnboarding } from '../../agents/agent-onboarding.js'
import { listAgentMemoryCandidates, decideAgentMemoryCandidate, decideAgentMemoryCandidatesBatch } from '../../agents/agent-memory-candidates.js'
import { runAgentMemoryTidyUp } from '../../agents/agent-memory-tidy-up.js'
import { exportAgentMarkdownBundle, importAgentMarkdownBundle } from '../../agents/agent-markdown-bundle.js'
import { agentDirectoryPage } from '../../agents/agent-directory-query.js'
import { AgentMemoryPage } from '../../agents/agent-memory-service.js'
import { MemoryNotFoundError } from '../../memory/memory-not-found-error.js'
import type { MemorySourceEvidence } from '../../contracts/memory.js'
import { RoomIdSchema, type RoomMessage } from '../../contracts/rooms.js'
import type { RoomRunRecord } from '../../contracts/room-runs.js'
import type { RoomTaskExecution } from '../../rooms/room-runtime-types.js'
import { z } from 'zod'
import type { RoomRuntime } from '../../rooms/room-runtime.js'
import type { RouteContext } from '../router.js'
import { ParticipantAgentId, AgentFeaturesSchema } from '../../contracts/agent-identities.js'
import { openAgentConversation } from '../../agents/agent-conversations.js'
import { cancelPendingAgentSetup, skipAgentSetup } from '../../agents/agent-setup.js'
import { readJsonBody } from '../read-json-body.js'
import { DEFAULT_AGENT_TEMPLATES, DIAGNOSTICIAN_AGENT_TEMPLATE } from '../../agents/agent-defaults.js'

import { importCodeMemory, listCodeMemoryImports, revokeCodeMemoryImport } from '../../agents/code-memory-import.js'
import { registerMemoryMaintenanceRoutes } from './memory-maintenance-routes.js'
import { registerMemoryImpactRoutes } from './memory-impact-routes.js'

export type AgentRouteAdd = (method: string, path: string, handle: (rooms: RoomRuntime, request: Request, context: RouteContext) => Promise<unknown> | unknown) => void
async function body(request: Request) {
  const parsed = await readJsonBody(request)
  if (!parsed.ok) throw new z.ZodError([{ code: 'custom', path: [], message: 'invalid request body' }])
  return parsed.value
}
async function privateMemoryScope(rooms: RoomRuntime, params: RouteContext['params']) {
  const roomId = RoomIdSchema.parse(params.roomId), agentId = ParticipantAgentId.parse(params.agentId)
  const room = await rooms.service.get(roomId)
  if (room.deletedAt || room.conversationKind !== 'user_agent' || room.members[0]?.participantAgentId !== agentId || room.members[0].removedAt) {
    throw new MemoryNotFoundError()
  }
  return { roomId, agentId }
}

// Ownership of the memory is not proof that its evidence was captured in that room.
async function privateSource(rooms: RoomRuntime, roomId: string, agentId: string, source: MemorySourceEvidence) {
  const locator = source.locator
  if (!locator?.startsWith(`room:${roomId}/`)) return null
  const match = /^(message|run|task):([\w-]+)(\/.*)?$/.exec(locator.slice(`room:${roomId}/`.length))
  if (!match) return null
  const [, kind, id, suffix] = match
  const store = rooms.deps.store
  if (kind === 'message' && !suffix) {
    const row = await store.get<RoomMessage>('message', id)
    if (row?.roomId !== roomId || row.value.status !== 'final' ||
      (row.value.authorKind !== 'user' && row.value.authorAgentId !== agentId)) return null
  } else if (kind === 'run' && !suffix) {
    const row = await store.get<RoomRunRecord>('room_run', id)
    if (row?.roomId !== roomId || row.value.participantAgentId !== agentId) return null
  } else if (kind === 'task' && suffix) {
    const task = await store.get<RoomTaskExecution>('task', id)
    const target = /^\/(delivery|review):([\w-]+)(?:\/verification:\d+)?$/.exec(suffix)
    if (!target || task?.roomId !== roomId) return null
    const [, type, sourceId] = target
    const owner = type === 'review' ? task.value.reviewer : task.value.task.memberSnapshot
    if (owner?.participantAgentId !== agentId) return null
    const row = await store.get<{ taskId: string }>(type === 'review' ? 'review' : 'delivery', sourceId)
    if (row?.roomId !== roomId || row.value.taskId !== id) return null
  } else return null
  return { locator, excerpt: source.excerpt }
}

const PrivateMemoryPatch = z.union([
  z.object({ clientRequestId: ParticipantAgentId, expectedFingerprint: z.string(), content: z.string() }).strict(),
  z.object({ clientRequestId: ParticipantAgentId, expectedFingerprint: z.string(), forget: z.literal(true) }).strict()
])

export function registerAgentIdentityRoutes(add: AgentRouteAdd): void {
  registerMemoryMaintenanceRoutes(add)
  registerMemoryImpactRoutes(add)
  add('GET', '/v1/agents/memory-extraction-models', rooms => memoryProviderModels(rooms.deps))
  const imports = '/v1/agents/:agentId/memory-imports'
  add('GET', imports, (rooms, request, { params }) => {
    const query = new URL(request.url).searchParams
    return listCodeMemoryImports(rooms, ParticipantAgentId.parse(params.agentId),
      RoomIdSchema.parse(query.get('conversationId')), z.coerce.number().int().parse(query.get('days') ?? 7))
  })
  add('POST', imports, async (rooms, request, { params }) => {
    const input = await body(request)
    return rooms.exclusive(() => importCodeMemory(rooms, ParticipantAgentId.parse(params.agentId), input))
  })
  add('POST', imports + '/:id/revoke', async (rooms, request, { params }) => {
    const input = await body(request)
    return rooms.exclusive(() => revokeCodeMemoryImport(rooms, ParticipantAgentId.parse(params.agentId),
      ParticipantAgentId.parse(params.id), input))
  })
  const privateMemories = '/v1/rooms/:roomId/agents/:agentId/memories'
  add('GET', privateMemories, async (rooms, request, { params }) => {
    const query = new URL(request.url).searchParams
    const { roomId, agentId } = await privateMemoryScope(rooms, params)
    const page = await rooms.agentMemory.list(agentId, { limit: query.get('limit') ?? undefined,
      cursor: query.get('cursor') ?? undefined }, roomId)
    const entries = await Promise.all(page.memories.map(async ({ memory, fingerprint }) => ({
      id: memory.id, content: memory.content, updatedAt: memory.updatedAt, fingerprint,
      sources: await Promise.all(memory.sources.map((source) => privateSource(rooms, roomId, agentId, source)))
    })))
    return { entries, nextCursor: page.nextCursor }
  })
  add('PATCH', privateMemories + '/:memoryId', async (rooms, request, { params }) => {
    const id = ParticipantAgentId.parse(params.memoryId)
    const input = PrivateMemoryPatch.parse(await body(request))
    return rooms.exclusive(async () => {
      const { roomId, agentId } = await privateMemoryScope(rooms, params)
      await rooms.agentMemory.edit(agentId, id, input, roomId)
      return { ok: true }
    })
  })
  add('GET', '/v1/agents/onboarding', (rooms) => rooms.exclusive(() => agentOnboardingState(rooms.agents)))
  add('POST', '/v1/agents/onboarding', async (rooms, request) => {
    const input = await body(request)
    return rooms.exclusive(() => updateAgentOnboarding(rooms.agents, input))
  })
  add('POST', '/v1/agents/default-members', (rooms) => rooms.exclusive(async () => ({ members: await rooms.agents.defaultMembers([]) })))
  add('GET', '/v1/agents/templates', () => ({ templates: [...DEFAULT_AGENT_TEMPLATES, DIAGNOSTICIAN_AGENT_TEMPLATE] }))
  add('GET', '/v1/agents/features', async (rooms) => {
    const row = await rooms.deps.store.get('agent_features', 'features')
    return { features: await rooms.agents.features(), revision: row?.revision ?? null,
      initializing: !await rooms.deps.store.get('agent_bootstrap', 'identities-v1') }
  })
  add('PUT', '/v1/agents/features', async (rooms, request) => {
    const input = z.object({ clientRequestId: ParticipantAgentId, expectedRevision: z.number().int().nonnegative().nullable(),
      features: AgentFeaturesSchema }).strict().parse(await body(request))
    return rooms.exclusive(() => rooms.agents.updateFeatures(input))
  })
  add('GET', '/v1/agents', (rooms, request) => {
    const params = new URL(request.url).searchParams
    return agentDirectoryPage(rooms.agents, { limit: params.get('limit') ?? undefined, cursor: params.get('cursor') ?? undefined,
      search: params.get('search') ?? undefined, archivedOnly: z.enum(['true', 'false']).parse(params.get('archived_only') ?? 'false') === 'true' })
  })
  add('POST', '/v1/agents', async (rooms, request) => {
    const input = await body(request)
    return rooms.exclusive(() => rooms.agents.create(input))
  })
  add('GET', '/v1/agents/:agentId', async (rooms, _request, { params }) =>
    ({ agent: await rooms.agents.get(ParticipantAgentId.parse(params.agentId)) }))
  add('PATCH', '/v1/agents/:agentId', async (rooms, request, { params }) => {
    const id = ParticipantAgentId.parse(params.agentId), input = await body(request)
    return rooms.exclusive(async () => {
      const previous = await rooms.agents.get(id)
      const result = await rooms.agents.update(id, input)
      if (previous.setup?.status === 'pending' && result.agent.setup?.status === 'skipped') {
        await cancelPendingAgentSetup({ store: rooms.deps.store, inputs: rooms.deps.inputs, turns: rooms.deps.turns, agentId: id })
        rooms.wake()
      }
      return result
    })
  })
  add('POST', '/v1/agents/:agentId/setup', async (rooms, request, { params }) => {
    const id = ParticipantAgentId.parse(params.agentId)
    const input = z.object({ clientRequestId: ParticipantAgentId, action: z.enum(['skip']) }).strict().parse(await body(request))
    return rooms.exclusive(() => skipAgentSetup({
      agents: rooms.agents, store: rooms.deps.store, inputs: rooms.deps.inputs, turns: rooms.deps.turns,
      agentId: id, clientRequestId: input.clientRequestId, wake: () => rooms.wake()
    }))
  })
  add('GET', '/v1/agents/:agentId/runs', async (rooms, request, { params }) => {
    const id = ParticipantAgentId.parse(params.agentId), query = new URL(request.url).searchParams
    await rooms.agents.get(id)
    const cursor = query.has('cursor') ? z.coerce.number().int().nonnegative().parse(query.get('cursor')) : undefined
    const rows = await rooms.deps.store.list('room_run', { participantAgentId: id, beforeSeq: cursor, limit: 31, summaryOnly: true })
    return { runs: rows.slice(0, 30).map((row) => row.value), nextCursor: rows.length > 30 ? String(rows[29].seq) : undefined }
  })
  add('GET', '/v1/agents/:agentId/conversations', async (rooms, request, { params }) => {
    const id = ParticipantAgentId.parse(params.agentId), query = new URL(request.url).searchParams
    await rooms.agents.get(id)
    const cursor = query.has('cursor') ? z.coerce.number().int().nonnegative().parse(query.get('cursor')) : undefined
    const rows = await rooms.deps.store.list('room', { participantAgentId: id, beforeSeq: cursor, limit: 31 })
    return { conversations: rows.slice(0, 30).map((row) => row.value), nextCursor: rows.length > 30 ? String(rows[29].seq) : undefined }
  })
  add('GET', '/v1/agents/:agentId/memory-candidates', async (rooms, request, { params }) => {
    const id = ParticipantAgentId.parse(params.agentId), query = new URL(request.url).searchParams
    const cursor = query.has('cursor') ? z.coerce.number().int().nonnegative().parse(query.get('cursor')) : undefined
    return listAgentMemoryCandidates(rooms.agentMemory, id, cursor)
  })
  add('POST', '/v1/agents/:agentId/memory-candidates/:candidateId/decision', async (rooms, request, { params }) => {
    const id = ParticipantAgentId.parse(params.agentId), candidateId = ParticipantAgentId.parse(params.candidateId), input = await body(request)
    return rooms.exclusive(() => decideAgentMemoryCandidate(rooms.agentMemory, id, candidateId, input))
  })
  add('POST', '/v1/agents/:agentId/memory-candidates/batch-decision', async (rooms, request, { params }) => {
    const id = ParticipantAgentId.parse(params.agentId), input = await body(request)
    return rooms.exclusive(() => decideAgentMemoryCandidatesBatch(rooms.agentMemory, id, input))
  })
  add('GET', '/v1/agents/:agentId/memory-work', async (rooms, _request, { params }) => {
    const id = ParticipantAgentId.parse(params.agentId)
    await rooms.agents.get(id)
    const rows = await rooms.deps.store.list<import('../../agents/agent-memory-capture-types.js').AgentMemoryCapture>('agent_memory_job', {
      participantAgentId: id, phase: 'capture', status: ['pending', 'running', 'deferred', 'failed'], limit: 50, summaryOnly: true })
    return { jobs: rows.map((row) => ({ id: row.id, roomId: row.roomId, status: row.value.status,
      revision: row.revision, attempts: row.value.attempts, retryAt: row.value.retryAt,
      error: row.value.error ? memoryErrorCode(row.value.error) : undefined, runId: row.value.runId })) }
  })
  add('POST', '/v1/agents/:agentId/memory-work/retry', async (rooms, request, { params }) =>
    rooms.retryAgentMemory(ParticipantAgentId.parse(params.agentId), await body(request)))
  add('GET', '/v1/agents/:agentId/memories', (rooms, request, { params }) => {
    const query = new URL(request.url).searchParams
    return rooms.agentMemory.list(ParticipantAgentId.parse(params.agentId), AgentMemoryPage.parse({
      limit: query.get('limit') ?? undefined, cursor: query.get('cursor') ?? undefined,
      includeDeleted: z.enum(['true', 'false']).parse(query.get('include_deleted') ?? 'false') === 'true' }))
  })
  add('POST', '/v1/agents/:agentId/memories', async (rooms, request, { params }) => {
    const id = ParticipantAgentId.parse(params.agentId), raw = await body(request)
    return rooms.exclusive(async () => {
      let payload = raw
      if (raw && typeof raw === 'object' && !Array.isArray(raw) && !('conversationId' in raw)) {
        const { room } = await openAgentConversation(rooms.agents, rooms.service, id)
        payload = { ...(raw as Record<string, unknown>), conversationId: room.id }
      }
      return rooms.agentMemory.create(id, payload)
    })
  })
  add('POST', '/v1/agents/:agentId/memories/tidy-up', async (rooms, request, { params }) => {
    const id = ParticipantAgentId.parse(params.agentId)
    const input = z.object({ clientRequestId: ParticipantAgentId }).strict().parse(await body(request))
    return rooms.exclusive(() => runAgentMemoryTidyUp(rooms.deps, id, input.clientRequestId))
  })
  add('GET', '/v1/agents/:agentId/memories/:memoryId', async (rooms, _request, { params }) => {
    const agentId = ParticipantAgentId.parse(params.agentId), memoryId = ParticipantAgentId.parse(params.memoryId)
    await rooms.agents.get(agentId)
    const memory = await rooms.agentMemory.find(agentId, memoryId)
    return { memory: { ...memory, history: [] }, fingerprint: canonicalMemoryHash(memory) }
  })
  add('GET', '/v1/agents/:agentId/memories/:memoryId/history', async (rooms, _request, { params }) => {
    const id = ParticipantAgentId.parse(params.agentId), memoryId = ParticipantAgentId.parse(params.memoryId)
    await rooms.agents.get(id)
    const store = rooms.agentMemory.store()
    if (!store.history) throw new Error('memory history unavailable')
    return store.history(memoryId, { agent: { agentId: id, manage: true } })
  })
  add('PATCH', '/v1/agents/:agentId/memories/:memoryId', async (rooms, request, { params }) => {
    const id = ParticipantAgentId.parse(params.agentId), memoryId = ParticipantAgentId.parse(params.memoryId), input = await body(request)
    return rooms.exclusive(() => rooms.agentMemory.edit(id, memoryId, input))
  })
  add('GET', '/v1/agents/:agentId/markdown', (rooms, _request, { params }) =>
    exportAgentMarkdownBundle(rooms, ParticipantAgentId.parse(params.agentId)))
  add('POST', '/v1/agents/:agentId/markdown/import', async (rooms, request, { params }) => {
    const id = ParticipantAgentId.parse(params.agentId), input = await body(request)
    return rooms.exclusive(() => importAgentMarkdownBundle(rooms, id, input))
  })
  add('POST', '/v1/agents/:agentId/conversation', async (rooms, _request, { params }) => {
    const id = ParticipantAgentId.parse(params.agentId)
    return rooms.exclusive(() => openAgentConversation(rooms.agents, rooms.service, id))
  })
}
