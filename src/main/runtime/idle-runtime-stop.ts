import type { ServiceManagerConnection } from '../../../kun/src/manager/manager-client.js'
import { requestManagerJson } from '../../../kun/src/manager/manager-client-support.js'

export function runtimeStopDeferred(): Error {
  return Object.assign(new Error(
    'Kun may still have active tasks. Automatic restart was deferred. Retry after recovery or use the explicit Runtime restart control.'
  ), { code: 'runtime_busy' })
}

/** Never authorize a stop from a stale port, truncated thread list or missing activity evidence. */
export async function reserveIdleRuntimeStop(input: {
  manager: ServiceManagerConnection
  pid: number
  baseUrl: string
  headers: Headers
  fetch?: typeof fetch
  preserveRoomReminders?: boolean
}): Promise<{ expiresAt: number; release: () => Promise<void> }> {
  try {
    const fetchImpl = input.fetch ?? fetch
    const info = await fetchImpl(`${input.baseUrl}/v1/runtime/info`, {
      headers: input.headers,
      redirect: 'error',
      signal: AbortSignal.timeout(2_000)
    })
    if (!info.ok || info.headers.get('x-kun-active-turn-count') !== '0') {
      await info.body?.cancel()
      throw runtimeStopDeferred()
    }
    const runtime = await info.json() as { pid?: number; instanceId?: string }
    if (runtime.pid !== input.pid || !runtime.instanceId) throw runtimeStopDeferred()
    const managerInstanceId = input.manager.discovery.instanceId
    const runtimeInstanceId = runtime.instanceId
    const result = await requestManagerJson(input.manager, '/v1/manager/reserve-idle-stop', {
      method: 'POST', timeoutMs: 2_000, maxAttempts: 1, fetch: fetchImpl,
      body: { managerInstanceId, runtimeInstanceId, pid: input.pid,
        ...(input.preserveRoomReminders ? { preserveRoomReminders: true } : {}) }
    }) as { managerInstanceId?: string; runtimeInstanceId?: string; pid?: number; expiresAt?: number; reservationId?: string }
    if (result.managerInstanceId !== managerInstanceId || result.runtimeInstanceId !== runtimeInstanceId ||
        result.pid !== input.pid || typeof result.expiresAt !== 'number' || !Number.isSafeInteger(result.expiresAt)) {
      throw runtimeStopDeferred()
    }
    if (input.preserveRoomReminders && !result.reservationId) throw runtimeStopDeferred()
    return {
      expiresAt: result.expiresAt,
      release: async () => {
        if (!result.reservationId) return
        await requestManagerJson(input.manager, '/v1/manager/release-idle-stop', {
          method: 'POST', timeoutMs: 2_000, maxAttempts: 1, fetch: fetchImpl,
          body: { managerInstanceId, runtimeInstanceId, pid: input.pid, reservationId: result.reservationId }
        })
      }
    }
  } catch {
    throw runtimeStopDeferred()
  }
}
