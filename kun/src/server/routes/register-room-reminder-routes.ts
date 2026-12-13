import { z } from 'zod'
import type { RoomRuntime } from '../../rooms/room-runtime.js'
import type { RouteContext } from '../router.js'
import { readJsonBody } from '../read-json-body.js'
import { RoomIdSchema } from '../../contracts/rooms.js'
import { ReminderTimezoneSchema, RoomReminderQuietHoursSchema, RoomReminderRecurrenceSchema } from '../../contracts/room-reminders.js'
import { RoomStoreConflictError } from '../../rooms/room-store.js'
import { cancelRoomReminder, createRoomReminder, listRoomReminders, reminderFireAt, remindersEnabled, updateRoomReminder } from '../../rooms/room-reminders.js'

type Add = (method: string, path: string, handle: (rooms: RoomRuntime, request: Request, context: RouteContext) => Promise<unknown> | unknown) => void
async function body(request: Request) {
  const result = await readJsonBody(request)
  if (!result.ok) throw new z.ZodError([{ code: 'custom', path: [], message: 'invalid reminder request body' }])
  return result.value
}
/** Reminders only exist inside private user-agent conversations. */
async function privateRoom(rooms: RoomRuntime, roomId: string) {
  const room = await rooms.service.get(roomId)
  if (room.conversationKind !== 'user_agent') {
    throw new RoomStoreConflictError('reminders are only available in private agent conversations')
  }
  return room
}

/**
 * User-facing reminder surface: listing is read-only and cancellation is a
 * user-scoped mutation that always records `user_cancelled`. Agents manage
 * reminders only through their own conversation tools.
 */
const CreateUserReminderBody = z.object({
  clientRequestId: RoomIdSchema,
  note: z.string().trim().min(1).max(1000),
  delaySeconds: z.number().int().min(60).max(30 * 86400).optional(),
  fireAt: z.string().datetime({ offset: true }).optional(),
  timezone: ReminderTimezoneSchema.optional(),
  recurrence: RoomReminderRecurrenceSchema.optional(),
  quietHours: RoomReminderQuietHoursSchema.optional(),
  lookAround: z.boolean().optional()
}).strict()

export function registerRoomReminderRoutes(add: Add): void {
  add('GET', '/v1/rooms/:roomId/reminders', async (rooms, request, { params }) => {
    const status = z.enum(['scheduled', 'paused', 'all']).default('all')
      .parse(new URL(request.url).searchParams.get('status') ?? undefined)
    await privateRoom(rooms, params.roomId)
    return { reminders: await listRoomReminders(rooms.deps.store, params.roomId, { status }) }
  })
  add('POST', '/v1/rooms/:roomId/reminders', async (rooms, request, { params }) => {
    const input = CreateUserReminderBody.parse(await body(request))
    const room = await privateRoom(rooms, params.roomId)
    try {
      return await rooms.exclusive(async () => {
        if (!(await remindersEnabled(rooms.deps.store))) {
          throw new RoomStoreConflictError('reminders are disabled')
        }
        const member = room.members.find((item) => item.id === room.defaultMemberId)
        if (!member?.participantAgentId || !member.enabled || member.removedAt) {
          throw new RoomStoreConflictError('the Agent is unavailable')
        }
        const agent = await rooms.agents.active(member.participantAgentId)
        if (input.lookAround && agent.executor) {
          throw new RoomStoreConflictError('Read-only patrol is supported for Kun native Agents')
        }
        const fireAt = reminderFireAt(input, new Date())
        return {
          reminder: await createRoomReminder(rooms.deps.store, {
            ...input,
            roomId: room.id,
            participantAgentId: agent.id,
            memberId: member.id,
            fireAt,
            chainDepth: 0,
            createdByRunId: 'user-schedule',
            clientSurface: 'gui'
          })
        }
      })
    } finally { rooms.wake() }
  })
  add('POST', '/v1/rooms/:roomId/reminders/:reminderId/cancel', async (rooms, request, { params }) => {
    const input = z.object({ clientRequestId: RoomIdSchema,
      expectedRevision: z.number().int().nonnegative().optional() }).strict().parse(await body(request))
    await privateRoom(rooms, params.roomId)
    try {
      return await rooms.exclusive(() => cancelRoomReminder(rooms.deps.store, params.roomId,
        RoomIdSchema.parse(params.reminderId), {
          clientRequestId: input.clientRequestId,
          reason: 'user_cancelled',
          ...(input.expectedRevision !== undefined ? { expectedRevision: input.expectedRevision } : {}) }))
    } finally { rooms.wake() }
  })
  for (const action of ['pause', 'resume'] as const) {
    add('POST', `/v1/rooms/:roomId/reminders/:reminderId/${action}`, async (rooms, request, { params }) => {
      const input = z.object({ clientRequestId: RoomIdSchema,
        expectedRevision: z.number().int().nonnegative().optional() }).strict().parse(await body(request))
      await privateRoom(rooms, params.roomId)
      try {
        return await rooms.exclusive(() => updateRoomReminder(rooms.deps.store, params.roomId,
          RoomIdSchema.parse(params.reminderId), { ...input, paused: action === 'pause' }))
      } finally { rooms.wake() }
    })
  }

}
