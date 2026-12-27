import { createHash } from 'node:crypto'
import type { RoomMessage } from '../contracts/rooms.js'
import type { RoomRunRecord } from '../contracts/room-runs.js'
import { roomRunSegmentMessageId } from '../rooms/room-run-segments.js'
import type { RoomRequestState, RoomRuntimeDeps } from '../rooms/room-runtime-types.js'
import type { RoomStoredDocument } from '../rooms/room-store.js'
import { agentStableId } from './agent-identity-service.js'

/** Private user evidence must have been admitted to the run that published this reply. */
export async function privateMemoryUserSources(deps: RoomRuntimeDeps, reply: RoomMessage, run: RoomRunRecord) {
  if (run.phase !== 'conversation' || run.status !== 'completed' || run.handoffId || run.taskId || run.mergedIntoRunId ||
    !run.requestId || !run.threadId || !run.turnId || run.id !== reply.originRunId || run.requestId !== reply.sourceRequestId ||
    run.rootRequestId !== reply.rootRequestId || run.roomId !== reply.roomId || run.memberId !== reply.authorMemberId ||
    run.participantAgentId !== reply.authorAgentId || reply.presentationKind ||
    (reply.originItemId ? roomRunSegmentMessageId(run.id, reply.originItemId) !== reply.id : run.publishedMessageId !== reply.id)) return []
  return privateRunUserSources(deps, run, reply.createdAt)
}

/** Shared provenance for a private run. Only messages actually delivered before the
 * host event belong to it; never reconstruct user text from the enriched prompt. */
export async function privateRunUserSources(deps: RoomRuntimeDeps, run: RoomRunRecord, before: string) {
  if (run.phase !== 'conversation' || run.handoffId || run.taskId || run.mergedIntoRunId ||
    !run.requestId || !run.threadId || !run.turnId) return []
  const request = await deps.store.get<RoomRequestState>('request', run.requestId)
  if (!request || request.value.privateRunId !== run.id || request.value.threadId !== run.threadId ||
    request.value.turnId !== run.turnId || (request.value.rootRequestId ?? request.id) !== run.rootRequestId) return []
  const first = await userMessage(deps, request, run)
  const result = first ? [first] : []

  // The request list locates steer intents; only the exact target turn's durable
  // delivery receipt proves a merge. An intent or a queued receipt is not enough.
  const threadStore = deps.threadStore
  if (!threadStore) return result
  const thread = await (threadStore.getMetadata?.(run.threadId) ?? threadStore.get(run.threadId))
  const turn = thread?.turns.find((item) => item.id === run.turnId && item.clientRequestId === run.clientRequestId)
  const receipts = turn?.steeringDeliveries?.filter((entry) => entry.delivered && !entry.sourceTurnId &&
    entry.deliveredAt && Date.parse(entry.deliveredAt) < Date.parse(before))
  if (!receipts?.length) return result
  const byOperation = new Map(receipts.map((entry) => [entry.operationId, entry]))
  const requests = await deps.store.list<RoomRequestState>('request', { roomId: run.roomId, threadId: run.threadId, limit: 256 })
  for (const row of requests) {
    const { steer, privateInput, privateRunId, message } = row.value
    if (steer?.targetRunId !== run.id || steer.targetTurnId !== run.turnId || !privateInput || !privateRunId ||
      steer.operationId !== agentStableId('private-steer', row.id, String(row.value.stepAttempt ?? 0))) continue
    const receipt = byOperation.get(steer.operationId)
    // The delivery drops its text once applied, but retains the fingerprint of
    // the exact admitted payload (including display text).
    const fingerprint = createHash('sha256').update(JSON.stringify({ text: privateInput,
      displayText: message.body.slice(0, 8000), attachmentIds: [], sourceTurnId: null })).digest('hex')
    if (receipt?.fingerprint !== fingerprint) continue
    const merged = await deps.store.get<RoomRunRecord>('room_run', privateRunId)
    if (merged?.roomId !== run.roomId || merged.value.threadId !== run.threadId || merged.value.requestId !== row.id ||
      merged.value.memberId !== run.memberId || merged.value.participantAgentId !== run.participantAgentId ||
      (merged.value.mergedIntoRunId && merged.value.mergedIntoRunId !== run.id) ||
      ['failed', 'cancelled'].includes(merged.value.status)) continue
    const user = await userMessage(deps, row, merged.value)
    if (user) result.push(user)
  }
  return result
}

async function userMessage(deps: RoomRuntimeDeps, row: RoomStoredDocument<RoomRequestState>, run: RoomRunRecord) {
  const request = row.value
  if (row.roomId !== run.roomId || request.roomId !== run.roomId || request.id !== row.id ||
    request.privateMemoryDisabled || request.roomSnapshot.conversationKind !== 'user_agent' || request.privateProtocol !== 'direct-v1' ||
    request.privateContinuation || request.privateReminder || request.privateLookAround || request.privateInboundTrigger || request.handoffReturnId ||
    request.ruleAdoption || request.cancellationRequested || ['failed', 'cancelled', 'stopping'].includes(request.status) ||
    request.sourceMessageId !== run.triggerMessageId) return null
  const user = await deps.store.get<RoomMessage>('message', request.sourceMessageId)
  if (user?.roomId !== run.roomId || user.value.sourceRequestId !== row.id || user.value.authorKind !== 'user' ||
    user.value.status !== 'final' || user.value.presentationKind || user.value.references?.length || user.value.attachmentIds.length ||
    user.value.bodyRevision !== run.triggerMessageRevision || user.value.body !== request.message.body ||
    user.value.clientRequestId !== request.message.clientRequestId || !user.value.body.trim()) return null
  return { message: user.value, run, localDesktop: !request.imConnectionId && (!request.clientSurface || request.clientSurface === 'gui'),
    workspace: request.privateWorkspace }
}
