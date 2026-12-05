import type { Room } from '../contracts/rooms.js'
import type { RoomRequestState } from '../rooms/room-runtime-types.js'
import type { RoomStore, RoomStoreCommit, RoomStoredDocument } from '../rooms/room-store.js'
import type { AgentModelBinding } from './agent-models.js'
import { isBackgroundPrivateRequest } from './agent-direct-mail-hold.js'

export type QueuedCarryReason = 'reset' | 'workspace' | 'model'

export type QueuedCarryPlan = {
  carriedIds: string[]
  cancelledBackgroundIds: string[]
  checks: NonNullable<RoomStoreCommit['checks']>
  puts: NonNullable<RoomStoreCommit['puts']>
  events: NonNullable<RoomStoreCommit['events']>
}

/**
 * Prepares atomic migration of queued (not-yet-admitted) private messages when
 * a conversation resets context, switches workspace, or switches model/engine:
 * - User messages carry forward in original order with idempotent messageId and
 *   sanitized engine parameters so nothing typed by the user is lost.
 * - On context reset or workspace switch, queued background mail (continuations,
 *   reminders, handoff returns) from the old session is cancelled cleanly.
 */
export async function prepareDirectQueuedCarry(input: {
  store: RoomStore
  roomId: string
  nextRoom: Room
  nextModel?: AgentModelBinding
  reason: QueuedCarryReason
  crossEngine?: boolean
}): Promise<QueuedCarryPlan> {
  const rows = await input.store.list<RoomRequestState>('request', {
    roomId: input.roomId, status: 'pending', order: 'asc', limit: 200
  })
  const plan: QueuedCarryPlan = {
    carriedIds: [], cancelledBackgroundIds: [], checks: [], puts: [], events: []
  }
  const dropBackground = input.reason === 'reset' || input.reason === 'workspace'
  for (const row of rows) {
    const req = row.value
    if (!req.privateProtocol || req.admissionAttempted || req.turnId || req.steer || req.cancellationRequested) continue
    if (isBackgroundPrivateRequest(req)) {
      // Continuations carry their own durable room_result_inbox lifecycle and are
      // revoked atomically by AgentDirectRunner once the epoch changes.
      if (!dropBackground || req.privateContinuation) continue
      plan.cancelledBackgroundIds.push(row.id)
      plan.checks.push({ kind: 'request', id: row.id, expectedRevision: row.revision })
      plan.puts.push({
        kind: 'request', id: row.id, roomId: input.roomId,
        value: {
          ...req,
          status: 'cancelled',
          cancellationRequested: true,
          error: `Queued background wake dropped on ${input.reason}.`
        } satisfies RoomRequestState
      })
      plan.events.push({ roomId: input.roomId, kind: 'request.updated', payload: { id: row.id } })
      continue
    }
    const sanitizedRoom = sanitizeCarriedRoomSnapshot(input.nextRoom, input.crossEngine === true)
    const carried: RoomRequestState = {
      ...req,
      roomSnapshot: sanitizedRoom,
      // Clear pre-computed session fields so AgentDirectRunner binds cleanly to the new thread/workspace/model.
      privateInput: undefined,
      privateWorkspace: undefined,
      privateModel: input.nextModel ?? undefined,
      threadId: 'private-carried-' + row.id,
      error: undefined
    }
    plan.carriedIds.push(row.id)
    plan.checks.push({ kind: 'request', id: row.id, expectedRevision: row.revision })
    plan.puts.push({ kind: 'request', id: row.id, roomId: input.roomId, value: carried })
    plan.events.push({ roomId: input.roomId, kind: 'request.updated', payload: { id: row.id, carried: true } })
  }
  return plan
}

function sanitizeCarriedRoomSnapshot(room: Room, crossEngine: boolean): Room {
  if (!crossEngine) return room
  const { privateReasoningEffort: _dropEffort, ...rest } = room
  return rest
}

/** Utility for tests and diagnostics: orders queued user rows in deterministic carry sequence. */
export function queuedCarryUserRows(rows: readonly RoomStoredDocument<RoomRequestState>[]): RoomStoredDocument<RoomRequestState>[] {
  return rows
    .filter((row) => row.value.privateProtocol && row.value.status === 'pending' &&
      !row.value.admissionAttempted && !row.value.turnId && !row.value.steer &&
      !row.value.cancellationRequested && !isBackgroundPrivateRequest(row.value))
    .sort((a, b) => a.seq - b.seq)
}
