import { useLayoutEffect, useRef, useSyncExternalStore } from 'react'
import { useChatStore } from '../../store/chat-store'
import { readTurnRose, subscribeTurnRose } from '../../store/turn-rose-signal'

/** A settled anonymous row must never pick up a different row's terminal pulse. */
export function useTurnRoseSignal(
  threadId: string | undefined,
  turnId: string | undefined,
  isProcessing: boolean
): 'waiting' | 'done' | 'error' | undefined {
  const thread = threadId?.trim()
  const turn = turnId?.trim()
  const previous = useRef<{ thread: string; turn: string } | undefined>(undefined)
  // Optimistic rows can precede the durable user item. Keep only this instance's
  // live association across the commit which clears currentTurnId and busy.
  useLayoutEffect(() => {
    if (!thread || turn || previous.current?.thread !== thread) previous.current = undefined
    if (thread && !turn && isProcessing) {
      const state = useChatStore.getState()
      if (state.activeThreadId === thread && state.currentTurnId) {
        previous.current = { thread, turn: state.currentTurnId }
      }
    }
  }, [thread, turn, isProcessing])

  return useSyncExternalStore(subscribeTurnRose, () => {
    const pulse = readTurnRose()
    if (!pulse || !thread || thread !== pulse.threadId) return undefined
    const state = useChatStore.getState()
    if (state.activeThreadId !== thread || (state.currentTurnId && state.currentTurnId !== pulse.turnId)) return undefined
    const id = turn || (isProcessing && state.currentTurnId) ||
      (previous.current?.thread === thread ? previous.current.turn : undefined)
    if (id !== pulse.turnId) return undefined
    return pulse.value === 'waiting' && !isProcessing ? undefined : pulse.value
  }, () => undefined)
}
