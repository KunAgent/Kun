import { createHash } from 'node:crypto'
import type { MemoryRecord } from '../contracts/memory.js'
import type { Room, RoomMessage } from '../contracts/rooms.js'
import { isBoundGmailSensitiveHistory, isBoundGmailSensitiveRoom } from '../gmail/thread-data-state.js'
import { memoryLifecycleState } from '../memory/memory-ranking.js'
import { canonicalMemoryHash } from '../memory/memory-record-normalizer.js'
import { RoomStoreConflictError } from '../rooms/room-store.js'
import type { AgentMemoryCandidate } from './agent-memory-capture-types.js'
import type { RoomRequestState, RoomRuntimeDeps } from '../rooms/room-runtime-types.js'

export function reviewableMemory(record: MemoryRecord, agentId: string, roomId: string, now = Date.now()) {
  const owner = record.agentContext
  return record.scope === 'user' && owner?.agentId === agentId && owner.sourceConversationId === roomId &&
    !owner.sourceTaskId && !owner.sourceHandoffId && !owner.codeProject && !owner.locked && !owner.shared &&
    !owner.sharedConversationIds.length && !owner.sharedProjectRoots.length && !record.factKey && !record.normalizedValue &&
    !record.timelineManaged && !record.validFrom && !record.validTo && !record.expiresAt &&
    record.authority === 'reference' && !['preference', 'decision'].includes(record.type) &&
    memoryLifecycleState(record, now) === 'active'
}

/** Personal review has no grant to browse a project, group, handoff, or linked thread. */
export async function privateReviewRoom(deps: RoomRuntimeDeps, agentId: string, roomId: string) {
  const room = await deps.store.get<Room>('room', roomId)
  if (room?.value.id !== roomId || room.value.conversationKind !== 'user_agent' || room.value.archivedAt || room.value.deletedAt ||
    room.value.members.length !== 1 || !room.value.members.some(member => member.participantAgentId === agentId && member.enabled && !member.removedAt) ||
    await isBoundGmailSensitiveRoom(deps.threadStore, roomId)) return
  return room
}

/** Only re-open exact cited messages. Validate author, origin and original text before sharing an excerpt. */
export function agentMemoryReviewEvidence(deps: RoomRuntimeDeps, agentId: string, roomId: string) {
  const cache = new Map<string, ReturnType<typeof readMessage>>()
  const threadChecks = new Map<string, Promise<boolean>>()
  async function readMessage(id: string) {
    const row = await deps.store.get<RoomMessage>('message', id)
    const message = row?.value
    if (row?.roomId !== roomId || !message || message.id !== id || message.status !== 'final' || message.presentationKind ||
      message.attachmentIds.length || message.references?.length || message.handoffId || !message.sourceRequestId ||
      !message.body.trim() || message.body.length > 512 ||
      (message.authorKind !== 'user' && (message.authorKind !== 'member' || message.authorAgentId !== agentId))) return
    const request = await deps.store.get<RoomRequestState>('request', message.sourceRequestId)
    if (request?.roomId !== roomId || request.value.id !== message.sourceRequestId || request.value.roomId !== roomId ||
      request.value.status !== 'completed' || request.value.privateProtocol !== 'direct-v1' ||
      request.value.roomSnapshot.conversationKind !== 'user_agent' || !request.value.threadId || request.value.imConnectionId ||
      request.value.clientSurface && request.value.clientSurface !== 'gui' || request.value.handoffReturnId ||
      request.value.privateContinuation || request.value.privateReminder || request.value.privateLookAround ||
      request.value.privateInboundTrigger || request.value.ruleAdoption || request.value.cancellationRequested ||
      (message.authorKind === 'user' && (request.value.sourceMessageId !== message.id || request.value.message.body !== message.body))) return
    const threadId = request.value.threadId
    if (!threadChecks.has(threadId)) threadChecks.set(threadId, isBoundGmailSensitiveHistory(deps.threadStore, threadId))
    if (!await threadChecks.get(threadId)) return { message, threadId, turnId: request.value.turnId }
  }
  return async (record: MemoryRecord) => {
    if (!record.sources.length || record.sources.length > 4 || !record.content.trim() || record.content.length > 1_200) return
    const excerpts = []
    for (const source of record.sources) {
      const id = source.itemId ?? source.id
      if (!source.contentHash || source.locator !== `room:${roomId}/message:${id}` ||
        !(source.kind === 'user' && source.trust === 'explicit-user' || source.kind === 'inference' && source.trust === 'inferred')) return
      if (!cache.has(id)) cache.set(id, readMessage(id))
      const original = await cache.get(id)
      if (!original || source.threadId && source.threadId !== original.threadId || source.turnId && source.turnId !== original.turnId ||
        (original.message.authorKind === 'user') !== (source.kind === 'user') ||
        createHash('sha256').update(original.message.body).digest('hex') !== source.contentHash) return
      excerpts.push({ id: source.id, messageId: id, trust: source.trust, text: original.message.body })
    }
    if (excerpts.some(source => source.trust === 'explicit-user')) return excerpts
  }
}

/** Revalidate every input of a review before the explicit approval mutates canonical memory. */
export async function assertAgentReviewApproval(deps: RoomRuntimeDeps, proposal: AgentMemoryCandidate) {
  const service = deps.agentMemory
  const { participantAgentId: agentId, tidyUpInputs, roomId, targetId } = proposal
  const stale = () => new RoomStoreConflictError('memory review evidence changed or is unavailable; review again')
  if (!service || !tidyUpInputs?.length || tidyUpInputs.length > 3 || !tidyUpInputs.some(input => input.id === targetId) ||
    !await privateReviewRoom(deps, agentId, roomId)) throw stale()
  const evidence = agentMemoryReviewEvidence(deps, agentId, roomId)
  for (const input of tidyUpInputs) {
    const record = await service.find(agentId, input.id, roomId).catch(() => undefined)
    if (!record || !reviewableMemory(record, agentId, roomId) || canonicalMemoryHash(record) !== input.fingerprint ||
      !await evidence(record)) throw stale()
  }
  await deps.assertOwnership()
}
