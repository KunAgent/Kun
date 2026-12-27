import type { ThreadStore } from '../ports/thread-store.js'

/** Exact failed turn authorized for one restart continuation attempt. */
export type RestartRecoverySource = Readonly<{
  threadId: string
  turnId: string
}>

/**
 * Cheap source prefilter only. A missing turn can have been recovered from
 * messages.jsonl, so fall back to the hydrated record in that case. Both
 * coordinators recheck the full thread before admitting a continuation.
 */
export async function readRestartCandidate(store: ThreadStore, source: RestartRecoverySource) {
  const metadata = await store.getMetadata?.(source.threadId).catch(() => null)
  if (metadata?.turns.some((turn) => turn.id === source.turnId)) return metadata
  return store.get(source.threadId)
}
