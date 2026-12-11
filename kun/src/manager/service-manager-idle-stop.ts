import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { readJsonBody } from '../server/read-json-body.js'
import { jsonResponse } from '../server/response.js'
import type { Router } from '../server/router.js'
import { authorizedAsync, validation } from './service-manager-router-auth.js'
import type { ServiceManagerState } from './service-manager-state.js'

const requestSchema = z.object({
  managerInstanceId: z.string().min(1),
  runtimeInstanceId: z.string().min(1),
  pid: z.number().int().positive(),
  preserveRoomReminders: z.boolean().optional()
}).strict()
const releaseSchema = requestSchema.omit({ preserveRoomReminders: true }).extend({ reservationId: z.string().uuid() })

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
  statePersistence?: () => { degraded: boolean; durableLag?: number }
  hasScheduledRoomReminders?: () => Promise<boolean>
  serializeRoomWrite: <T>(operation: () => Promise<T>) => Promise<T>
}): { isReserved(ownerInstanceId: string): boolean; blocksRoomReminderWrites(): boolean } {
  const reservations = new Map<string, { pid: number; reservationId: string; expiresAt: number; preserveRoomReminders: boolean }>()
  router.add('POST', '/v1/manager/reserve-idle-stop', (request) => authorizedAsync(
    request, input.managerToken, async () => {
      const body = await readJsonBody(request)
      if (!body.ok) return body.response
      const parsed = requestSchema.safeParse(body.value)
      if (!parsed.success) return validation('invalid idle stop request', parsed.error.issues)
      const { managerInstanceId, runtimeInstanceId, pid, preserveRoomReminders = false } = parsed.data
      return input.serializeRoomWrite(async () => {
        if (preserveRoomReminders && (!input.hasScheduledRoomReminders || await input.hasScheduledRoomReminders())) {
          return jsonResponse({ code: 'runtime_idle_unverified' }, 409)
        }
        // The last state check and reservation must be synchronous; new leases
        // or scheduled reminders must not slip in after we authorize this stop.
        const durable = input.state.durableSnapshot()
        const persistence = input.statePersistence?.()
        const matches = durable.slots.some(({ registration }) =>
          registration.instanceId === runtimeInstanceId && registration.pid === pid
        )
        if (managerInstanceId !== input.instanceId || !matches || input.isDraining?.() ||
            persistence?.degraded !== false || (persistence.durableLag ?? 0) !== 0 ||
            durable.leases.length !== 0 || durable.pendingExpiredLeases.length !== 0) {
          return jsonResponse({ code: 'runtime_idle_unverified' }, 409)
        }
        const now = Date.now()
        for (const [id, reservation] of reservations) if (reservation.expiresAt <= now) reservations.delete(id)
        if (reservations.has(runtimeInstanceId)) return jsonResponse({ code: 'runtime_idle_unverified' }, 409)
        const expiresAt = now + 30_000
        const reservationId = randomUUID()
        reservations.set(runtimeInstanceId, { pid, reservationId, expiresAt, preserveRoomReminders })
        return jsonResponse({ managerInstanceId, runtimeInstanceId, pid, expiresAt, reservationId })
      })
    }
  ))
  router.add('POST', '/v1/manager/release-idle-stop', (request) => authorizedAsync(
    request, input.managerToken, async () => {
      const body = await readJsonBody(request)
      if (!body.ok) return body.response
      const parsed = releaseSchema.safeParse(body.value)
      if (!parsed.success) return validation('invalid idle stop release', parsed.error.issues)
      const { managerInstanceId, runtimeInstanceId, pid, reservationId } = parsed.data
      const current = reservations.get(runtimeInstanceId)
      const released = managerInstanceId === input.instanceId && current?.pid === pid && current.reservationId === reservationId
      if (released) reservations.delete(runtimeInstanceId)
      return jsonResponse({ released })
    }
  ))
  return {
    isReserved: (ownerInstanceId) => (reservations.get(ownerInstanceId)?.expiresAt ?? 0) > Date.now(),
    blocksRoomReminderWrites: () => {
      const now = Date.now()
      return input.state.snapshot().some(({ registration }) => {
        const entry = reservations.get(registration.instanceId)
        return entry?.preserveRoomReminders === true && entry.pid === registration.pid && entry.expiresAt > now
      })
    }
  }
}
