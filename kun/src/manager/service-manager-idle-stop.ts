import { z } from 'zod'
import { readJsonBody } from '../server/read-json-body.js'
import { jsonResponse } from '../server/response.js'
import type { Router } from '../server/router.js'
import { authorizedAsync, validation } from './service-manager-router-auth.js'
import type { ServiceManagerState } from './service-manager-state.js'

const requestSchema = z.object({
  managerInstanceId: z.string().min(1),
  runtimeInstanceId: z.string().min(1),
  pid: z.number().int().positive()
}).strict()

/**
 * Serialize a GUI idle-stop decision with lease acquisition. The Manager keeps
 * serving all other owners. A lost response or a GUI that never stops its child
 * must not permanently block that child from accepting work.
 */
export function addIdleStopRoute(router: Router, input: {
  managerToken: string
  instanceId: string
  state: ServiceManagerState
  isDraining?: () => boolean
  statePersistence?: () => { degraded: boolean }
}): (ownerInstanceId: string) => boolean {
  const reservedUntil = new Map<string, number>()
  router.add('POST', '/v1/manager/reserve-idle-stop', (request) => authorizedAsync(
    request, input.managerToken, async () => {
      const body = await readJsonBody(request)
      if (!body.ok) return body.response
      const parsed = requestSchema.safeParse(body.value)
      if (!parsed.success) return validation('invalid idle stop request', parsed.error.issues)
      const { managerInstanceId, runtimeInstanceId, pid } = parsed.data
      // No await between the final check and blocking new acquisitions.
      const matches = input.state.snapshot().some(({ registration }) =>
        registration.instanceId === runtimeInstanceId && registration.pid === pid
      )
      if (managerInstanceId !== input.instanceId || !matches || input.isDraining?.() ||
          input.statePersistence?.().degraded !== false || input.state.activeThreadLeases !== 0) {
        return jsonResponse({ code: 'runtime_idle_unverified' }, 409)
      }
      const now = Date.now()
      for (const [id, until] of reservedUntil) if (until <= now) reservedUntil.delete(id)
      const expiresAt = now + 30_000
      reservedUntil.set(runtimeInstanceId, expiresAt)
      return jsonResponse({ managerInstanceId, runtimeInstanceId, pid, expiresAt })
    }
  ))
  return (ownerInstanceId) => (reservedUntil.get(ownerInstanceId) ?? 0) > Date.now()
}
