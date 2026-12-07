import { z } from 'zod'
import type { RoomRuntime } from '../../rooms/room-runtime.js'
import type { RouteContext } from '../router.js'
import { readJsonBody } from '../read-json-body.js'
import { RoomIdSchema } from '../../contracts/rooms.js'
import { RoomStoreConflictError } from '../../rooms/room-store.js'
import { dispatchRoomInboundTrigger, listRoomInboundTriggers } from '../../rooms/room-inbound-triggers.js'

type Add = (method: string, path: string, handle: (rooms: RoomRuntime, request: Request, context: RouteContext) => Promise<unknown> | unknown) => void

async function body(request: Request) {
  const result = await readJsonBody(request)
  if (!result.ok) throw new z.ZodError([{ code: 'custom', path: [], message: 'invalid trigger request body' }])
  return result.value
}

/** Host-only local authenticated trigger endpoint; no public unauthenticated provider webhook. */
export function registerRoomTriggerRoutes(add: Add): void {
  add('GET', '/v1/rooms/:roomId/triggers', async (rooms, request, { params }) => {
    const roomId = RoomIdSchema.parse(params.roomId)
    const room = await rooms.service.get(roomId)
    if (room.conversationKind !== 'user_agent') {
      throw new RoomStoreConflictError('inbound triggers are only available in private agent conversations')
    }
    const rawLimit = new URL(request.url).searchParams.get('limit')
    const limit = rawLimit === null ? 30 : z.coerce.number().int().min(1).max(100).parse(rawLimit)
    return { triggers: await listRoomInboundTriggers(rooms.deps.store, roomId, { limit }) }
  })
  add('POST', '/v1/rooms/:roomId/triggers', async (rooms, request, { params }) => {
    const roomId = RoomIdSchema.parse(params.roomId)
    const input = await body(request)
    return rooms.exclusive(() => dispatchRoomInboundTrigger(rooms, roomId, input))
  })
}
