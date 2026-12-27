import { useSyncExternalStore } from 'react'

// Keep only completion identities. The visible panel owns the transcript.
const latestByThread = new Map<string, string>()
const listeners = new Set<() => void>()
const capacity = 128
// Ephemeral handoff for observers. A replayed timeline is not a new completion.
const recent = new Map<string, number>()
export function claimRecentCompletion(threadId: string, turnId: string): boolean {
  const at = recent.get(threadId)
  if (at === undefined || latestByThread.get(threadId) !== turnId) return false
  const age = Date.now() - at
  recent.delete(threadId)
  return age >= 0 && age < 5000
}

export function recordComposerPredictionTurn(threadId: string, turnId: string): void {
  if (!threadId || !turnId || latestByThread.get(threadId) === turnId) return
  recent.set(threadId, Date.now())
  latestByThread.delete(threadId)
  latestByThread.set(threadId, turnId)
  if (latestByThread.size > capacity) {
    const oldest = latestByThread.keys().next().value
    if (oldest !== undefined) {
      recent.delete(oldest)
      latestByThread.delete(oldest)
    }
  }
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function useComposerPredictionTurn(threadId: string | null | undefined): string | null {
  return useSyncExternalStore(subscribe, () => threadId ? latestByThread.get(threadId) ?? null : null, () => null)
}
