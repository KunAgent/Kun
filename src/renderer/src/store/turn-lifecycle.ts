import type { ChatState } from './chat-store-types'
import { currentStop, mainRun, sideRun } from './turn-stop'

export type TurnPhase = 'starting' | 'running' | 'approval' | 'question' | 'stopping' | 'ended' | 'unknown' | 'unconfirmed'

/** Project from admission/SSE state, not from the selected model or draft. */
export function turnPhase(state: ChatState, threadId: string | null, side = false): TurnPhase | null {
  const branch = side && threadId ? state.sideConversations?.[threadId] : undefined
  if (side ? !branch : state.activeThreadId !== threadId) return null
  const run = branch ? sideRun(branch) : mainRun(state)
  const blocks = branch ? branch.blocks : state.blocks
  if (!run.active) {
    if (branch) return branch.userItemId ? 'ended' : null
    const thread = state.threads?.find((row) => row.id === threadId) ?? state.adeThreads?.find((row) => row.id === threadId)
    return threadId && (state.lastSettledTurnId?.startsWith(`${threadId}:`) ||
      ['completed', 'failed', 'aborted'].includes(thread?.latestTurnStatus ?? '')) ? 'ended' : null
  }
  const stop = currentStop(run)
  if (stop) return stop.phase
  if (state.runtimeConnection === 'offline' || (branch ? branch.disconnected : state.busyUnconfirmed)) return 'unknown'
  if (!run.turnId) return 'starting'
  let question = false
  for (let i = (blocks?.length ?? 0) - 1; i >= 0; i--) {
    const block = blocks[i]
    if (block.kind === 'user') break
    if (block.kind !== 'approval' && block.kind !== 'user_input') continue
    if (block.status !== 'pending' || (block.turnId && block.turnId !== run.turnId)) continue
    if (block.kind === 'approval') return 'approval'
    if (block.live === true) question = true
  }
  return question ? 'question' : 'running'
}
