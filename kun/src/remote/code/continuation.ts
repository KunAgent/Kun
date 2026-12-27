import { hasManagerWork, type WorkerCard, type WorkerCards } from '../../ade/worker-open-work.js'
import type { ThreadRecord } from '../../contracts/threads.js'
import { threadStatusForRecord } from '../../domain/queue-execution-state.js'
import type { ServerRuntime } from '../../server/routes/server-runtime.js'

/** The dispatch store reads a single shared file even for a filtered query.
 * Index just the flags once per workboard poll. Notifications always read live. */
export function snapshotWorkerCards(service: ServerRuntime['agentDispatchService']): WorkerCards | undefined {
  if (!service) return undefined
  let snapshot: Promise<Map<string, WorkerCard[]>> | undefined
  return { async list(threadId) {
    snapshot ??= service.list().then(cards => {
      const byThread = new Map<string, WorkerCard[]>()
      for (const { kind, state, source, takenOver, cancellationRequested } of cards) {
        if (kind !== 'worker') continue
        const rows = byThread.get(source.threadId) ?? []
        rows.push({ kind, state, takenOver, cancellationRequested })
        byThread.set(source.threadId, rows)
      }
      return byThread
    })
    return (await snapshot).get(threadId) ?? []
  } }
}

/** A persisted completed turn can be a handoff, even while the thread is idle.
 * Only inspect outstanding work; never consume notices or launch a turn here. */
export async function hasCodeContinuation(runtime: ServerRuntime, thread: ThreadRecord, turnId: string,
  cards: WorkerCards | undefined = runtime.agentDispatchService) {
  if (thread.goal?.status === 'active' || thread.status === 'running' || threadStatusForRecord(thread) === 'running') return true
  if (runtime.backgroundShellRuntime?.hasPendingContinuation(thread.id) ||
    runtime.delegationRuntime?.hasDetachedChildrenForThread(thread.id)) return true
  return hasManagerWork(runtime.ade?.stores, cards, thread.id, turnId, 'continuation')
}
