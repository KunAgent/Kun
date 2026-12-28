import type { ChatState, SideConversation, TurnStop } from './chat-store-types'

export const STOP_CONFIRMATION_MS = 15_000
export type SubscribeToTurns = (listener: () => void) => () => void

type Run = {
  threadId: string | null
  turnId: string | null
  userId: string | null
  active: boolean
  turnStop?: TurnStop | null
}

export function mainRun(state: ChatState): Run {
  return {
    threadId: state.activeThreadId, turnId: state.currentTurnId, userId: state.currentTurnUserId,
    active: state.busy || Boolean(state.currentTurnId), turnStop: state.turnStop
  }
}

export function sideRun(side: SideConversation): Run {
  return {
    threadId: side.threadId, turnId: side.turnId, userId: side.userItemId,
    active: side.busy || Boolean(side.submitting || side.turnId), turnStop: side.turnStop
  }
}

export function currentStop(run: Run): TurnStop | undefined {
  const stop = run.turnStop
  if (!run.active || !stop || (stop.threadId && stop.threadId !== run.threadId)) return
  if (stop.turnId ? stop.turnId !== run.turnId : stop.userId !== run.userId) return
  return stop
}

const flights = new WeakMap<TurnStop, Promise<void>>()

// The provider only resolves a successful interrupt after checking the receipt.
// Keep listening for a natural terminal while waiting; it wins over a late RPC.
export function createTurnStopController(input: {
  subscribe?: SubscribeToTurns
  read: () => Run | undefined
  publish: (stop: TurnStop, error?: unknown) => void
  request: (threadId: string, turnId: string, discard: boolean) => Promise<void>
  confirmed: (threadId: string, turnId: string) => void
}): (discard?: boolean) => Promise<void> {
  return (discard = false) => {
    const start = input.read()
    if (!start?.active) return Promise.resolve()
    const existing = currentStop(start)
    const pending = existing && flights.get(existing)
    if (pending) return pending
    let token: TurnStop = {
      threadId: start.threadId, turnId: start.turnId, userId: start.userId, phase: 'stopping'
    }
    let resolve!: () => void
    const done = new Promise<void>((finish) => { resolve = finish })
    flights.set(token, done)
    let sent = false
    let finished = false
    let unsubscribe: (() => void) | undefined
    const finish = (): void => {
      finished = true
      clearTimeout(timer)
      unsubscribe?.()
      flights.delete(token)
      resolve()
    }
    const owns = (): boolean => {
      const run = input.read()
      return !finished && !!run?.active && run.turnStop === token &&
        (token.threadId ? token.threadId === run.threadId : token.userId === run.userId) &&
        (!token.turnId || token.turnId === run.turnId)
    }
    const fail = (error: unknown): void => {
      if (owns()) input.publish({ ...token, phase: 'unconfirmed' }, error)
      finish()
    }
    const timer = setTimeout(() => fail(new Error('Stop not confirmed by runtime')), STOP_CONFIRMATION_MS)
    const observe = (): void => {
      if (!owns()) return finish()
      if (sent) return
      const run = input.read()!
      // First send may still be creating a thread. Follow only this optimistic
      // user item; its id can be replaced by the durable id during admission.
      if (run.userId !== token.userId || run.threadId !== token.threadId || run.turnId !== token.turnId) {
        flights.delete(token)
        token = { ...token, threadId: run.threadId, turnId: run.turnId, userId: run.userId }
        flights.set(token, done)
        input.publish(token)
        if (sent || !owns()) return
      }
      const { threadId, turnId } = token
      if (!threadId || !turnId) return
      sent = true
      try {
        void input.request(threadId, turnId, discard).then(() => {
          try {
            if (owns()) input.confirmed(threadId, turnId)
          } finally {
            finish()
          }
        }, fail)
      } catch (error) {
        fail(error)
      }
    }
    input.publish(token)
    unsubscribe = input.subscribe?.(observe)
    observe()
    return done
  }
}
