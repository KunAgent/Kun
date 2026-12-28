import { randomUUID } from 'node:crypto'
import { jsonResponse, type JsonResponse } from '../server/response.js'
import {
  type ManagerResourceFence,
  RESOURCE_COMMIT_TTL_MS,
  RESOURCE_LEASE_TICK_MS,
  ResourceFenceStaleError
} from './resource-lease-state.js'
import type { ServiceManagerState } from './service-manager-state.js'

export async function flushRenewal(
  input: {
    flushState?: () => Promise<void>
    flushStateForRenewal?: (ttlMs: number) => Promise<void>
  },
  ttlMs: number
): Promise<void> {
  if (input.flushStateForRenewal) {
    await input.flushStateForRenewal(ttlMs)
    return
  }
  await input.flushState?.()
}

export async function fencedAtomicJsonMutation<T>(
  input: {
    state: ServiceManagerState
    flushState?: () => Promise<void>
    flushStateForRenewal?: (ttlMs: number) => Promise<void>
  },
  mutation: { fence?: ManagerResourceFence; commitId?: string },
  operation: (beforeCommit?: () => void) => Promise<T>
): Promise<JsonResponse> {
  const { fence } = mutation
  if (!fence) return jsonResponse({ snapshot: await operation() })
  const commitId = mutation.commitId ?? randomUUID()
  let renewalFailure: { error: unknown } | undefined
  const beforeCommit = () => {
    if (renewalFailure) throw renewalFailure.error
    input.state.assertResourceCommit(fence, commitId)
  }
  if (mutation.commitId) {
    // The caller renews and releases its own reservation.
    beforeCommit()
    return jsonResponse({ snapshot: await operation(beforeCommit) })
  }
  if (!input.state.beginResourceCommit(fence, commitId)) return resourceFenceStale()
  let timer: ReturnType<typeof setInterval> | undefined
  let renewalInFlight: Promise<void> | undefined
  let response: JsonResponse
  let cleanupFailure: { error: unknown } | undefined
  try {
    await input.flushState?.()
    beforeCommit()
    timer = setInterval(() => {
      if (renewalInFlight || renewalFailure) return
      renewalInFlight = Promise.resolve().then(async () => {
        if (!input.state.renewResourceCommit(fence, commitId)) throw new ResourceFenceStaleError()
        await flushRenewal(input, RESOURCE_COMMIT_TTL_MS)
      }).catch((error: unknown) => {
        renewalFailure = { error }
      }).finally(() => { renewalInFlight = undefined })
    }, RESOURCE_LEASE_TICK_MS)
    timer.unref?.()
    response = jsonResponse({ snapshot: await operation(beforeCommit) })
  } finally {
    if (timer) clearInterval(timer)
    if (renewalInFlight) await renewalInFlight
    // Always release, but don't replace a failed operation (e.g. revision
    // conflict) with a secondary error from renewal or persistence.
    try {
      input.state.endResourceCommit(fence, commitId)
      await input.flushState?.()
    } catch (error) {
      cleanupFailure = { error }
    }
  }
  // Only reached if the operation succeeded. A failed renewal takes precedence
  // over the final flush, and neither may be reported as a successful write.
  if (renewalFailure) throw renewalFailure.error
  if (cleanupFailure) throw cleanupFailure.error
  return response
}

export function resourceFenceStale(): JsonResponse {
  return jsonResponse({
    code: 'resource_fence_stale',
    message: 'resource lease fencing token is no longer current'
  }, 409)
}

export function isResourceFenceStale(error: unknown): boolean {
  return error instanceof ResourceFenceStaleError ||
    (error instanceof Error && error.cause instanceof ResourceFenceStaleError)
}
