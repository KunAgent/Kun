import type { Room } from '../contracts/rooms.js'
import type { RoomRuntime } from '../rooms/room-runtime.js'
import type { RoomRequestState } from '../rooms/room-runtime-types.js'
import { enqueuePrivateContinuation } from '../rooms/room-continuation-service.js'
import { RoomStoreConflictError } from '../rooms/room-store.js'
import { AGENT_RECOVERY_PROMPT, AgentRecoveryChoice, agentChatRecovery, checkRecovery } from '../services/agent-chat-recovery.js'
import { z } from 'zod'

export const DirectRecoveryChoice = AgentRecoveryChoice.extend({ requestId: z.string().min(1), roomRevision: z.number().int().nonnegative() })

export async function directRecovery(rooms: RoomRuntime, room: Room, request: RoomRequestState | undefined) {
  if (!request?.privateProtocol || request.status !== 'failed' || !request.turnId || request.cancellationRequested ||
    request.steer || request.privateInboundTrigger || request.handoffReturnId || request.privateReminder || request.privateLookAround ||
    request.privateContinuation && request.privateContinuation.kind !== 'restart' ||
    room.archivedAt || room.deletedAt || room.conversationKind !== 'user_agent' ||
    room.privateEpoch !== request.roomSnapshot.privateEpoch || room.privateExecutorModel !== request.roomSnapshot.privateExecutorModel) return null
  const member = request.roomSnapshot.members.find(m => m.id === request.roomSnapshot.defaultMemberId)
  if (!member?.executor || !member.participantAgentId) return null
  const thread = await rooms.deps.threads.getMetadata(request.threadId)
  if (thread?.roomContext?.participantAgentId !== member.participantAgentId || thread.roomContext.memberId !== member.id ||
    thread.turns.at(-1)?.harnessId !== member.executor.harnessId) return null
  const state = agentChatRecovery(thread, room.id)
  return state?.sourceTurnId === request.turnId ? { ...state, requestId: request.id, roomRevision: room.revision } : null
}

/** Called under rooms.exclusive. Never send the original message again via the retry action. */
export async function continueDirectChat(rooms: RoomRuntime, roomId: string, input: z.infer<typeof DirectRecoveryChoice>) {
  const room = await rooms.service.get(roomId)
  const [latest] = await rooms.deps.store.list<RoomRequestState>('request', { roomId, limit: 1 })
  const busy = await rooms.deps.store.list('request', { roomId, status: ['running', 'pending', 'stopping', 'recovery_required'], limit: 1 })
  const recovery = await directRecovery(rooms, room, latest?.value)
  if (!recovery || busy.length || recovery.requestId !== input.requestId || recovery.roomRevision !== input.roomRevision) {
    throw new RoomStoreConflictError('Agent conversation has changed')
  }
  try { checkRecovery(recovery, input) } catch { throw new RoomStoreConflictError('Agent recovery is no longer available') }
  const result = await enqueuePrivateContinuation(rooms.deps, {
    threadId: latest.value.threadId, sourceTurnId: recovery.sourceTurnId, kind: 'restart',
    key: recovery.sourceTurnId, prompt: AGENT_RECOVERY_PROMPT
  })
  if (result !== 'queued') throw new RoomStoreConflictError('Agent continuation authority changed')
  rooms.wake()
  return { accepted: true }
}
