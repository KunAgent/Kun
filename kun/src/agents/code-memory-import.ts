import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { ParticipantAgentId } from '../contracts/agent-identities.js'
import { RoomIdSchema } from '../contracts/rooms.js'
import { MemoryNotFoundError } from '../memory/memory-not-found-error.js'
import type { RoomRuntime } from '../rooms/room-runtime.js'
import { RoomStoreConflictError, type RoomStoreCommit } from '../rooms/room-store.js'
import { agentStableId } from './agent-identity-service.js'
import type { AgentMemoryCandidate } from './agent-memory-capture-types.js'
import { factScope, planAgentFact } from './agent-memory-facts.js'
import type { AgentMemoryService } from './agent-memory-service.js'
import { codeAccess, codeMemoryRuntime, codePicker, codeProject, privateCodeRoom, readCodeThread } from './code-memory-access.js'
import { codeCandidates, codeDigest } from './code-memory-extract.js'
import { detachCodeEvidence } from './code-memory-revoke.js'

const kind = 'agent_memory_job'
const phase = 'code_import'
const request = z.object({ clientRequestId: z.string().trim().min(1).max(128), conversationId: RoomIdSchema }).strict()
const selection = request.extend({ projectId: ParticipantAgentId, mode: z.literal('review'),
  threadIds: z.array(ParticipantAgentId).min(1).max(100).transform((ids) => [...new Set(ids)].sort()) })
const revocation = request.extend({ expectedRevision: z.number().int().nonnegative() })

type Operation = {
  phase: typeof phase; participantAgentId: string; roomId: string; projectId: string;
  threadIds: string[]; sourceIds: string[]; count: number;
  status: 'review_ready' | 'succeeded' | 'cleanup_pending' | 'revoked'; revokeFingerprint?: string
}
type Result = { operationId: string; status: Operation['status']; count: number }
const frozenId = (roomId: string, projectId: string, threadId: string) => agentStableId('code-frozen', roomId, projectId, threadId)

export async function listCodeMemoryImports(rooms: RoomRuntime, agentId: string, conversationId: string, days = 7) {
  const window = z.number().int().min(1).max(3650).parse(days)
  const { projects } = await codeAccess(rooms, agentId, RoomIdSchema.parse(conversationId))
  const picker = await codePicker(rooms, projects, Date.now() - window * 86_400_000)
  const store = rooms.deps.store
  const threads = []
  for (const thread of picker.threads) {
    if (!await store.get(kind, frozenId(conversationId, thread.projectId, thread.id))) threads.push(thread)
  }
  const rows = await store.list<Operation>(kind, { participantAgentId: agentId, roomId: conversationId, phase, limit: 1000 })
  const imports = rows.filter(({ value }) => projects.has(value.projectId)).map(({ id, revision, value }) =>
    ({ id, projectId: value.projectId, status: value.status, count: value.count, revision }))
  return { projects: picker.projects, threads, imports }
}

async function forgotten(service: AgentMemoryService, candidate: AgentMemoryCandidate) {
  const memory = service.store()
  if (!memory.isForgotten) throw new RoomStoreConflictError('memory forgetting ledger unavailable')
  return memory.isForgotten({ ...candidate.candidate, scope: 'user', agentContext: { schemaVersion: 1, ...factScope(candidate),
    shared: false, sharedProjectRoots: [], sharedConversationIds: [], locked: false } }, candidate.memoryId)
}

/** A single Room commit publishes both the receipt and its complete set of pending proposals. */
export async function importCodeMemory(rooms: RoomRuntime, agentId: string, raw: unknown): Promise<Result> {
  const input = selection.parse(raw)
  const { conversationId: roomId, projectId, threadIds } = input
  const { projects, room, agent } = await codeAccess(rooms, agentId, roomId)
  const project = codeProject(projects, projectId)
  const store = rooms.deps.store, service = rooms.agentMemory
  const operationId = agentStableId('code-import', agentId, input.clientRequestId)
  const fingerprint = codeDigest(input)
  const previous = await store.getRequest(operationId)
  if (previous) {
    if (previous.fingerprint !== fingerprint) throw new RoomStoreConflictError('Code import request changed')
    return previous.result as Result
  }
  const checks: NonNullable<RoomStoreCommit['checks']> = [
    { kind: 'room', id: roomId, expectedRevision: room.revision },
    { kind: 'agent_identity', id: agentId, expectedRevision: agent.revision },
    { kind, id: operationId, expectedRevision: null }
  ]
  const puts: NonNullable<RoomStoreCommit['puts']> = []
  const seen = new Set<string>(), sourceIds: string[] = []
  for (const threadId of threadIds) {
    const id = frozenId(roomId, projectId, threadId)
    if (await store.get(kind, id)) throw new RoomStoreConflictError('Code source revoked')
    checks.push({ kind, id, expectedRevision: null })
    const thread = await readCodeThread(rooms, project, threadId)
    for (const candidate of codeCandidates(thread, agentId, roomId, project, operationId)) {
      // Terminal, rejected and scrubbed jobs all reserve the original statement id.
      if (seen.has(candidate.id) || await store.get(kind, candidate.id) || await forgotten(service, candidate)) continue
      seen.add(candidate.id)
      const value = await planAgentFact(service, candidate)
      if (value.changeKind === 'noop') continue
      if (puts.length >= 500) throw new RoomStoreConflictError('too many Code proposals; select fewer tasks')
      sourceIds.push(value.candidate.sources[0].id)
      checks.push({ kind, id: value.id, expectedRevision: null })
      puts.push({ kind, id: value.id, roomId, value })
    }
  }
  const count = puts.length, status = count ? 'review_ready' : 'succeeded'
  const result: Result = { operationId, status, count }
  const operation: Operation = { phase, participantAgentId: agentId, roomId, projectId, threadIds, sourceIds, status, count }
  // Recheck directory grants after extraction; Room/identity revisions are fenced at commit.
  codeProject((await codeAccess(rooms, agentId, roomId)).projects, projectId)
  puts.push({ kind, id: operationId, roomId, value: operation })
  const saved = await store.commit({ requestId: operationId, fingerprint, checks, puts, result,
    events: count ? [{ roomId, kind: 'agent.memory.updated', payload: { agentId } }] : [] })
  return saved.result as Result
}

export async function assertCodeMemorySource(service: AgentMemoryService, candidate: AgentMemoryCandidate): Promise<void> {
  const source = candidate.codeImport
  if (!source) return
  const rooms = codeMemoryRuntime(service), store = rooms.deps.store
  const { participantAgentId: agentId, roomId } = candidate
  const { projects } = await codeAccess(rooms, agentId, roomId)
  const operation = await store.get<Operation>(kind, source.id)
  const value = operation?.value
  const conflict = () => new RoomStoreConflictError('Code evidence changed or is no longer available')
  if (!value || value.phase !== phase || value.status !== 'review_ready' || value.participantAgentId !== agentId ||
    value.roomId !== roomId || operation?.roomId !== roomId || !value.threadIds.includes(source.threadId) ||
    projects.get(value.projectId) !== source.project || candidate.rootRequestId !== source.id ||
    !isDeepStrictEqual(candidate.captureScope, { conversationId: roomId }) ||
    await store.get(kind, frozenId(roomId, value.projectId, source.threadId))) throw conflict()
  const thread = await readCodeThread(rooms, source.project, source.threadId)
  for (const fresh of codeCandidates(thread, agentId, roomId, source.project, source.id)) {
    if (fresh.id === candidate.id && isDeepStrictEqual(fresh.codeImport, source) &&
      value.sourceIds.includes(fresh.candidate.sources[0].id) && isDeepStrictEqual(fresh.candidate, candidate.candidate) &&
      fresh.factKey === candidate.factKey && fresh.normalizedValue === candidate.normalizedValue && !await forgotten(service, candidate)) return
  }
  throw conflict()
}

export async function revokeCodeMemoryImport(rooms: RoomRuntime, agentId: string, id: string, raw: unknown): Promise<Result> {
  const input = revocation.parse(raw), roomId = input.conversationId
  // Removing a grant must remain possible after Code access or capture is switched off.
  await privateCodeRoom(rooms, agentId, roomId)
  const store = rooms.deps.store, fingerprint = codeDigest([id, input])
  const requestId = agentStableId('code-revoke', agentId, input.clientRequestId)
  const receipt = await store.getRequest(requestId)
  if (receipt) {
    if (receipt.fingerprint !== fingerprint) throw new RoomStoreConflictError('Code revoke request changed')
    return receipt.result as Result
  }
  const row = await store.get<Operation>(kind, id)
  if (!row || row.value.phase !== phase || row.value.participantAgentId !== agentId || row.roomId !== roomId ||
    row.value.roomId !== roomId) throw new MemoryNotFoundError()
  const { projectId, threadIds, count, sourceIds } = row.value
  let revision = row.revision
  const pending: Operation = { ...row.value, status: 'cleanup_pending', revokeFingerprint: fingerprint }
  if (row.value.status === 'cleanup_pending') {
    if (row.value.revokeFingerprint !== fingerprint && revision !== input.expectedRevision) throw new RoomStoreConflictError('Code revoke changed')
  } else {
    if (row.value.status === 'revoked' || revision !== input.expectedRevision) throw new RoomStoreConflictError('Code import changed')
    const checks: NonNullable<RoomStoreCommit['checks']> = [{ kind, id, expectedRevision: revision }]
    const puts: NonNullable<RoomStoreCommit['puts']> = [{ kind, id, roomId, value: pending }]
    for (const threadId of threadIds) {
      const key = frozenId(roomId, projectId, threadId)
      checks.push({ kind, id: key, expectedRevision: null })
      if (await store.get(kind, key)) { checks.pop(); continue }
      puts.push({ kind, id: key, roomId, value: { phase: 'code_frozen', status: 'revoked', participantAgentId: agentId } })
    }
    const candidates = await store.list<AgentMemoryCandidate>(kind, { roomId, phase: 'candidate', rootRequestId: id,
      participantAgentId: agentId, limit: 500 })
    for (const candidate of candidates) {
      checks.push({ kind, id: candidate.id, expectedRevision: candidate.revision })
      puts.push({ kind, id: candidate.id, roomId, value: { id: candidate.id, phase: 'code_revoked', status: 'cancelled',
        participantAgentId: agentId, roomId, rootRequestId: id } })
    }
    await store.commit({ requestId: requestId + '-freeze', fingerprint, checks, puts,
      events: [{ roomId, kind: 'agent.memory.updated', payload: { agentId } }] })
    revision++
  }
  await detachCodeEvidence(rooms.agentMemory, agentId, roomId, projectId, sourceIds)
  const result: Result = { operationId: id, status: 'revoked', count }
  await store.commit({ requestId, fingerprint, checks: [{ kind, id, expectedRevision: revision }],
    puts: [{ kind, id, roomId, value: { ...pending, status: 'revoked' } }], result,
    events: [{ roomId, kind: 'agent.memory.updated', payload: { agentId } }] })
  return result
}
