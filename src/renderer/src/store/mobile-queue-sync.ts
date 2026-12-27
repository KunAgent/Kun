import type { ChatState } from './chat-store-types'
import { fetchRuntimeQueuedTurnsBestEffort, reconcileQueuedMessages, saveQueuedMessagesForThread } from './queued-message-persistence'
import { queueMutationPending } from './queue-mutation-fence'

type QueueState = Pick<ChatState, 'activeThreadId' | 'currentTurnId' | 'queuedMessages' | 'busy'>

export function installMobileQueueSync(
  subscribe: (listener: (threadId: string) => void) => () => void,
  store: { getState(): QueueState; setState(patch: Pick<QueueState, 'queuedMessages'>): void },
  provider: Parameters<typeof fetchRuntimeQueuedTurnsBestEffort>[0]
): () => void {
  let generation = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  const off = subscribe((threadId) => {
    if (store.getState().activeThreadId !== threadId) return
    const ticket = ++generation
    clearTimeout(timer)
    async function refresh(attempt: number): Promise<void> {
      if (generation !== ticket || store.getState().activeThreadId !== threadId) return
      const before = store.getState()
      const snapshot = queueMutationPending(threadId) ? undefined : await fetchRuntimeQueuedTurnsBestEffort(provider, threadId)
      const state = store.getState()
      if (generation !== ticket || state.activeThreadId !== threadId) return
      if (!snapshot || queueMutationPending(threadId) || before.currentTurnId !== state.currentTurnId ||
        before.queuedMessages !== state.queuedMessages) {
        if (attempt < 5) timer = setTimeout(() => void refresh(attempt + 1), 150 * (attempt + 1))
        return
      }
      // A phone notification must not reset local drafts or desktop admissions in progress.
      const local = state.queuedMessages.filter(row => !row.id.startsWith('mobile-turn:') || row.editIntent || row.steeringRequest)
      const owned = new Set(local.map(row => row.deliveryTurnId))
      const mirrors = reconcileQueuedMessages([], { busy: state.busy, turnId: state.currentTurnId,
        queueBlocked: snapshot.queueBlocked }, snapshot.filter(turn => !turn.scheduledFor && !owned.has(turn.turnId)))
      const positions = new Map(snapshot.map((turn, index) => [turn.turnId, turn.position ?? index]))
      const rows = [...local, ...mirrors]
      const ordered = rows.filter(row => row.deliveryTurnId && positions.has(row.deliveryTurnId))
        .sort((a, b) => positions.get(a.deliveryTurnId!)! - positions.get(b.deliveryTurnId!)!)
      let index = 0
      const queuedMessages = rows.map(row => row.deliveryTurnId && positions.has(row.deliveryTurnId) ? ordered[index++] : row)
      store.setState({ queuedMessages })
      saveQueuedMessagesForThread(threadId, queuedMessages)
    }
    void refresh(0)
  })
  return () => {
    generation++
    clearTimeout(timer)
    off()
  }
}
