import type { RoomRuntime } from '../../rooms/room-runtime.js'
import type { RouteContext } from '../router.js'
import type { ServerRuntime } from './server-runtime.js'
import { readJsonBody } from '../read-json-body.js'
import { ApprovalConsentVerifier, KUN_APPROVAL_CONSENT_HEADER } from '../approval-consent.js'
import { RoomPermissionRequestSchema, roomPermissionConsentSubject } from '../../contracts/room-permissions.js'
import { agentPermissions, setAgentPermissions } from '../../agents/agent-permissions.js'
import { jsonResponse } from '../response.js'
import { DailyPolicyRequest, dailyConsentSubject } from '../../contracts/kun-daily.js'
import { dailyView, setDailyPolicy } from '../../rooms/kun-daily.js'

type Add = (method: string, path: string, handle: (rooms: RoomRuntime, request: Request, context: RouteContext) => Promise<unknown>) => void
export function registerRoomPermissionRoutes(add: Add, runtime: ServerRuntime) {
  const consent = new ApprovalConsentVerifier(runtime.runtimeToken)
  add('GET', '/v1/rooms/:roomId/direct/daily', (rooms, _request, { params }) => dailyView(rooms.deps, params.roomId))
  add('PUT', '/v1/rooms/:roomId/direct/daily', async (rooms, request, { params }) => {
    const raw = await readJsonBody(request)
    if (!raw.ok) return raw.response
    const input = DailyPolicyRequest.parse(raw.value)
    if (input.roomId !== params.roomId || !consent.verifyAndConsume({ token: request.headers.get(KUN_APPROVAL_CONSENT_HEADER),
      approvalId: dailyConsentSubject(input), decision: 'allow' })) return jsonResponse({ error: 'Protected daily policy confirmation required' }, 403)
    await rooms.exclusive(() => setDailyPolicy(rooms.deps, input))
    rooms.wakeDaily()
    return { confirmed: true }
  })
  add('GET', '/v1/rooms/:roomId/direct/permissions', (rooms, _request, { params }) => agentPermissions(rooms, params.roomId))
  add('PUT', '/v1/rooms/:roomId/direct/permissions', async (rooms, request, { params }) => {
    const raw = await readJsonBody(request)
    if (!raw.ok) return raw.response
    const input = RoomPermissionRequestSchema.parse(raw.value)
    if (!consent.verifyAndConsume({ token: request.headers.get(KUN_APPROVAL_CONSENT_HEADER),
      approvalId: roomPermissionConsentSubject(params.roomId, input), decision: 'allow' })) return jsonResponse({ error: 'Protected permission confirmation required' }, 403)
    return rooms.exclusive(() => setAgentPermissions(rooms, params.roomId, input))
  })
}
