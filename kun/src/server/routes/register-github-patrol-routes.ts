import { z } from 'zod'
import { PatrolConfig, PatrolSchedule } from '../../contracts/github-patrol.js'
import { RoomIdSchema } from '../../contracts/rooms.js'
import type { RoomRuntime } from '../../rooms/room-runtime.js'
import { readJsonBody } from '../read-json-body.js'
import type { RouteContext } from '../router.js'
import { strictRuntimeTokenAuthorized } from './gateway-request-guard.js'

type Handler = (rooms: RoomRuntime, request: Request, context: RouteContext) => Promise<unknown> | unknown
const decision = z.object({ revision: z.number().int().nonnegative(), action: z.enum(['confirm', 'dismiss', 'pause', 'resume', 'edit']),
  schedule: PatrolSchedule.optional() }).strict()
async function parse<T>(request: Request, schema: z.ZodType<T>) {
  const body = await readJsonBody(request)
  return schema.parse(body.ok ? body.value : undefined)
}

export function registerGitHubPatrolRoutes(add: (method: string, path: string, handler: Handler) => void, token: string) {
  const base = '/v1/rooms/:roomId/github-patrols'
  const route = (method: string, suffix: string, handler: Handler) => add(method, base + suffix, (rooms, request, context) =>
    strictRuntimeTokenAuthorized(request, token) ? handler(rooms, request, context) : Response.json({ code: 'unauthorized', message: 'unauthorized' }, { status: 401 }))
  route('GET', '', (rooms, _, { params }) => rooms.githubPatrols.list(params.roomId))
  route('POST', '', async (rooms, request, { params }) => {
    const { clientRequestId, config } = await parse(request, z.object({ clientRequestId: RoomIdSchema, config: PatrolConfig }).strict())
    return rooms.exclusive(() => rooms.githubPatrols.propose(params.roomId, clientRequestId, config))
  })
  route('GET', '/events/:id', (rooms, _, { params }) => rooms.githubPatrols.event(params.roomId, RoomIdSchema.parse(params.id)))
  route('POST', '/events/:id', async (rooms, request, { params }) => {
    const { action } = await parse(request, z.object({ action: z.enum(['ignore', 'handoff']) }).strict())
    return rooms.exclusive(() => rooms.githubPatrols.decide(params.roomId, RoomIdSchema.parse(params.id), action))
  })
  route('GET', '/:id', (rooms, _, { params }) => rooms.githubPatrols.entry(params.roomId, RoomIdSchema.parse(params.id)))
  route('POST', '/:id', async (rooms, request, { params }) => {
    const { action, revision, schedule } = await parse(request, decision)
    // Revision and room checks fence the commit after GitHub I/O; don't hold the room lane while probing.
    const result = await rooms.githubPatrols.act(params.roomId, RoomIdSchema.parse(params.id), revision, action, schedule)
    rooms.wake()
    return result
  })
}
