import type { ThreadEventSink } from '../agent/types'
import type { ChatState } from './chat-store-types'
import type { ThreadEventSinkBinding } from './thread-presentation-readiness'

type Pulse = { threadId: string; turnId: string; value: 'waiting' | 'done' | 'error' }
let pulse: Pulse | undefined
let timer: ReturnType<typeof setTimeout> | undefined
const listeners = new Set<() => void>()

export function subscribeTurnRose(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function readTurnRose(): Pulse | undefined {
  return pulse
}

function publish(next?: Pulse, duration = 0): void {
  if (timer !== undefined) clearTimeout(timer)
  pulse = next
  timer = next ? setTimeout(() => publish(), duration) : undefined
  for (const listener of listeners) listener()
}

const interruptions = new Set([
  'aborted', 'cancelled', 'canceled', 'interrupted', 'turn_aborted', 'turn_cancelled',
  'turn_canceled', 'turn_interrupted', 'owner_lease_expired', 'orphaned_after_restart'
])
const activity = new Set([
  'item_created', 'item_updated', 'item_completed', 'tool_call_ready', 'tool_call_started',
  'tool_call_finished', 'model_route_switch', 'approval_requested', 'user_input_requested',
  'model_request_started', 'model_request_retry'
])

/** Only the live main stream owns a pulse. Never persist it in a thread snapshot. */
export function createTurnRoseObserver(
  binding: ThreadEventSinkBinding,
  get: () => Pick<ChatState, 'busy' | 'activeThreadId' | 'currentTurnId'>,
  afterCommit: (effect: () => void) => void
) {
  // Hydration explicitly supplies this flag (even for an idle snapshot).
  // Fresh sends omit it: their first segment may contain the whole response.
  let replaying = binding.awaitReplaySynchronization !== undefined
  let owned: Pulse | undefined
  const clear = (): void => {
    if (owned && owned === pulse) publish()
    owned = undefined
  }
  binding.signal?.addEventListener('abort', clear, { once: true })
  // Track pending retries too: a delta may follow in the same uncommitted batch.
  let waitingTurn: string | undefined
  const resume = (): void => {
    waitingTurn = undefined
    afterCommit(clear)
  }
  const observe: NonNullable<ThreadEventSink['onTurnActivity']> = (event) => {
    const kind = event.kind
    const terminal = kind === 'turn_completed' || kind === 'turn_failed' || kind === 'turn_aborted'
    if (!kind || replaying || event.child || (!terminal && !activity.has(kind))) return
    const state = get()
    const threadId = state.activeThreadId
    const turnId = event.turnId ?? event.item?.turnId
    if (!state.busy || !threadId || !turnId || state.currentTurnId !== turnId ||
      (event.threadId && event.threadId !== threadId) || (event.seq != null && event.seq <= (binding.sinceSeq ?? 0))) return
    if (terminal) {
      waitingTurn = undefined
      const cancelled = kind === 'turn_aborted' || interruptions.has(event.code ?? '') || interruptions.has(event.reason ?? '')
      afterCommit(() => {
        if (cancelled) return clear()
        owned = { threadId, turnId, value: kind === 'turn_completed' ? 'done' : 'error' }
        publish(owned, 1200)
      })
      return
    }
    if (kind === 'model_request_retry') {
      waitingTurn = turnId
      const delay = event.delayMs ?? 0
      const start = Date.parse(event.timestamp ?? '')
      const until = Math.min(Date.now(), Number.isFinite(start) ? start : Date.now()) + delay
      afterCommit(() => {
        const remaining = until - Date.now()
        if (!(remaining > 0 && remaining <= 2147483647)) return clear()
        owned = { threadId, turnId, value: 'waiting' }
        publish(owned, remaining)
      })
    } else if (waitingTurn === turnId) resume()
  }
  return {
    observe,
    synchronized: () => { replaying = false },
    deltas: (deltas: Parameters<ThreadEventSink['onDeltas']>[0]) => {
      if (waitingTurn && deltas.some((delta) => (!delta.turnId || delta.turnId === waitingTurn) &&
        (!delta.threadId || delta.threadId === get().activeThreadId))) resume()
    }
  }
}
