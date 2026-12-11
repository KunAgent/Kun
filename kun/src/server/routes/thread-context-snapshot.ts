import type { ContextSnapshotEvent } from '../../contracts/context-snapshot.js'
import type { HarnessSessionStateEvent } from '../../contracts/harness-session-state.js'
import type { SessionStore } from '../../ports/session-store.js'

/** Optional telemetry must not prevent history loading with an older owner. */
export async function threadContextSnapshot(
  store: SessionStore | undefined,
  threadId: string,
  maxSeq: number
): Promise<{
  contextSnapshot?: ContextSnapshotEvent | null
  harnessSessionState?: HarnessSessionStateEvent | null
}> {
  const result: {
    contextSnapshot?: ContextSnapshotEvent | null
    harnessSessionState?: HarnessSessionStateEvent | null
  } = {}
  if (store?.loadLatestContextSnapshot) {
    try { result.contextSnapshot = await store.loadLatestContextSnapshot(threadId, maxSeq) }
    catch { /* Older manager owners may not expose this read. */ }
  }
  if (store?.loadLatestHarnessSessionState) {
    try {
      const state = await store.loadLatestHarnessSessionState(threadId, maxSeq)
      if (state) result.harnessSessionState = state
    } catch { /* Older manager owners may not expose this read. */ }
  }
  return result
}
