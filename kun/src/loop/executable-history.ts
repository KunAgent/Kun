import { isRejectedQueuedTurn } from '../domain/queue-execution-state.js'
import type { TurnItem } from '../contracts/items.js'
import type { ThreadRecord } from '../contracts/threads.js'

/** Queue admission persists user items, but they are not executable history yet. */
export function executableHistory(items: TurnItem[], thread: ThreadRecord | null): TurnItem[] {
  if (!thread) return items
  let hidden: Set<string> | undefined
  let hasAnchor = false
  for (const turn of thread.turns) {
    if (
      turn.status === 'queued' ||
      turn.admissionPending ||
      turn.steeredToTurnId ||
      isRejectedQueuedTurn(turn)
    ) {
      ;(hidden ??= new Set()).add(turn.id)
    } else if (turn.queueExecutionAnchorItemId) {
      hasAnchor = true
    }
  }
  if (!hidden && !hasAnchor) return items
  let visible = hidden ? items.filter((item) => !hidden.has(item.turnId)) : items
  if (!hasAnchor) return visible
  // Only relocate the original queued user input before its execution anchor.
  // All other records retain their relative order, including compaction
  // boundaries, inherited history and tool-call/result pairs.
  for (const turn of thread.turns) {
    if (!turn.queueExecutionAnchorItemId || hidden?.has(turn.id)) continue
    const anchor = visible.findIndex((item) => item.id === turn.queueExecutionAnchorItemId)
    if (anchor < 0) continue // A later compaction has already materialized the projection.
    const before = visible.slice(0, anchor + 1)
    const admissionUser = visible.find((item) => item.turnId === turn.id && item.kind === 'user_message')
    const moved = before.filter((item) => item === admissionUser)
    if (moved.length === 0) continue
    visible = [...before.filter((item) => item !== admissionUser), ...moved, ...visible.slice(anchor + 1)]
  }
  return visible
}
