import type { ServerRuntime } from '../../server/routes/server-runtime.js'
import type { RemoteScope } from '../contracts.js'
import { requireCode } from '../code/access.js'
import { codeInputEventId } from '../notifications/events.js'

// Attribution is local to this runtime. Never put a device identifier in the timeline or the reply.
// After eviction/restart a submitted item still proves completion, not who submitted it.
const senders = new WeakMap<ServerRuntime, Map<string, string>>()
export function rememberAnswerPeer(runtime: ServerRuntime, eventId: string, scope: RemoteScope) {
  const peers = senders.get(runtime) ?? new Map<string, string>()
  peers.set(eventId, `${scope.accountId}:${scope.deviceId}`)
  if (peers.size > 512) peers.delete(peers.keys().next().value!)
  senders.set(runtime, peers)
}

/** A notification is a pointer, not a grant. Never substitute another gate in this thread. */
export async function locateCodeInput(runtime: ServerRuntime, threadId: string, eventId: string, scope: RemoteScope) {
  const thread = await requireCode(runtime, threadId)
  const target = { threadId, eventId, title: thread.title }
  const matches = (id: string) => codeInputEventId(threadId, id) === eventId
  const pending = runtime.userInputGate.pending(threadId).find(gate => matches(gate.id))
  if (pending && (pending.deadlineAtMs === undefined || pending.deadlineAtMs > Date.now())) {
    return { ...target, status: 'pending', input: pending }
  }
  // Bound the history lookup even if a stale or unknown push is opened in a very large thread.
  const store = runtime.sessionStore
  let before: string | undefined
  for (let page = 0; page < 8 && store.loadItemPage; page++) {
    const slice = await store.loadItemPage(threadId, { before, maxItems: 128, maxBytes: 512 * 1024 })
    for (const item of slice.items) {
      if (item.kind !== 'user_input' || item.threadId !== threadId || !matches(item.inputId)) continue
      if (item.status !== 'submitted' || !item.answers?.length) return { ...target, status: 'missing' }
      const peer = senders.get(runtime)?.get(eventId)
      const different = peer && peer !== `${scope.accountId}:${scope.deviceId}`
      return { ...target, status: 'submitted', input: {
        id: item.inputId, itemId: item.id, threadId, turnId: item.turnId, prompt: item.prompt,
        questions: item.questions, createdAt: item.createdAt, answers: item.answers,
        finishedAt: item.finishedAt, answeredBy: item.answeredBy, ...(different ? { otherDevice: true } : {})
      } }
    }
    if (!slice.nextCursor || slice.nextCursor === before) break
    before = slice.nextCursor
  }
  return { ...target, status: 'missing' }
}
