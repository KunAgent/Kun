import type { TurnMutationFence } from '../contracts/runtime-flavor.js'
import { isManagerPersistenceRejection, ServiceManagerHttpError } from './usage-errors.js'

/**
 * Only a pre-execution rejection is safe to retry here. A 500, a dropped
 * acknowledgement, or another 503 may represent a partially committed write.
 * Keep the original generation, fence, replay token and absolute deadline.
 */
export async function waitForManagerPersistence(
  error: unknown,
  attempt: number,
  deadline: number,
  signal?: AbortSignal
): Promise<void> {
  if (!isManagerPersistenceRejection(error)) throw error
  signal?.throwIfAborted()
  const delay = Math.min(250 * 2 ** Math.min(attempt, 3), 2_000)
  if (Date.now() + delay >= deadline) throw error
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', cancel)
      resolve()
    }, delay)
    const cancel = () => {
      clearTimeout(timer)
      reject(signal?.reason)
    }
    signal?.addEventListener('abort', cancel, { once: true })
  })
  signal?.throwIfAborted()
  if (Date.now() >= deadline) throw error
}

// Internal control flow, consumed by requestManagerJson. The serialized payload
// is kept private to the caller and must never be included in logs or diagnostics.
export class UnadmittedTurnWrite {
  constructor(readonly reason: ServiceManagerHttpError, readonly serialized: string) {}
}

// Give a running turn time to wait for the user to free space. Poll the small
// health response instead of repeatedly transferring a large history mutation.
// Only an explicit refusal before execution permits extending the expiry. Keep
// the same replay ID, payload, Manager generation and original turn fence.
export async function resumeUnadmittedTurnWrite(
  refused: UnadmittedTurnWrite,
  manager: { baseUrl: string; instanceId: string; managerToken: string },
  attempt: number,
  deadline: number,
  timeoutMs: number,
  signal: AbortSignal,
  fetchImpl: typeof fetch
): Promise<unknown> {
  const body = JSON.parse(refused.serialized) as {
    turnFence: TurnMutationFence
    replay: { managerInstanceId: string; expiresAt: number }
  }
  if (body.replay.managerInstanceId !== manager.instanceId) throw refused.reason
  for (;;) {
    await waitForManagerPersistence(refused.reason, attempt++, deadline, signal)
    const response = await fetchImpl(manager.baseUrl + '/health', {
      redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(3_000)])
    }).catch(() => undefined)
    signal.throwIfAborted()
    if (!response?.ok) {
      await response?.body?.cancel()
      continue
    }
    const health = await response.json().catch(() => null) as {
      instanceId?: string; persistence?: { state?: string }
    } | null
    if (health?.instanceId !== manager.instanceId) throw refused.reason
    if (health.persistence?.state === 'healthy') break
    // Some persistence calls have no caller signal. Retire their wait when
    // the Manager no longer recognizes this exact turn, even during an outage.
    if (attempt % 5 !== 0) continue
    const fence = body.turnFence
    const result = await fetchImpl(manager.baseUrl + '/v1/leases/threads/' + encodeURIComponent(fence.threadId), {
      headers: { authorization: 'Bearer ' + manager.managerToken },
      redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(3_000)])
    }).catch(() => undefined)
    if (!result?.ok) {
      await result?.body?.cancel()
      continue
    }
    const { lease } = await result.json() as { lease: TurnMutationFence | null }
    if (!lease || lease.threadId !== fence.threadId || lease.turnId !== fence.turnId ||
        lease.ownerFlavor !== fence.ownerFlavor || lease.ownerInstanceId !== fence.ownerInstanceId ||
        lease.fencingToken !== fence.fencingToken) {
      throw new ServiceManagerHttpError(409, 'stale_turn_fence', 'Turn ownership changed while waiting for storage')
    }
  }
  signal.throwIfAborted()
  if (body.replay.expiresAt - Date.now() < timeoutMs / 2) body.replay.expiresAt = Date.now() + timeoutMs
  return body
}
