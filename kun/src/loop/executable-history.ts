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
  const visible = hidden ? items.filter((item) => !hidden.has(item.turnId)) : items
  if (!hasAnchor) return visible
  // Promotion normally anchors on the preceding turn's final record. Index
  // those independent moves once, rather than copying every prefix per turn.
  const anchors = thread.turns.filter(t => t.queueExecutionAnchorItemId && !hidden?.has(t.id))
  if (anchors.length < 2) return replayMoves(visible, anchors)
  const positions = new Map<string, number>()
  const firstUsers = new Map<string, number>()
  for (const [index, item] of visible.entries()) {
    if (positions.has(item.id)) return replayMoves(visible, anchors)
    positions.set(item.id, index)
    if (item.kind === 'user_message' && !firstUsers.has(item.turnId)) firstUsers.set(item.turnId, index)
  }
  const moved = new Set<number>()
  const insertions = new Map<number, TurnItem[]>()
  for (const turn of anchors) {
    const anchor = positions.get(turn.queueExecutionAnchorItemId!)
    const source = firstUsers.get(turn.id)
    if (anchor === undefined || source === undefined) continue
    // A promoted input can itself be a later anchor. Its position then
    // depends on prior moves; preserve the sequential replay in that case.
    if (moved.has(anchor) || moved.has(source)) return replayMoves(visible, anchors)
    if (source >= anchor) continue
    moved.add(source)
    const list = insertions.get(anchor) ?? []
    list.push(visible[source])
    insertions.set(anchor, list)
  }
  if (!moved.size) return visible
  const ordered: TurnItem[] = []
  for (const [index, item] of visible.entries()) {
    if (!moved.has(index)) ordered.push(item)
    // Sequential inserts immediately after a shared anchor are newest first.
    const list = insertions.get(index)
    if (list) for (let i = list.length - 1; i >= 0; i--) ordered.push(list[i])
  }
  return ordered
}

function replayMoves(visible: TurnItem[], anchors: ThreadRecord['turns']): TurnItem[] {
  for (const turn of anchors) {
    const anchor = visible.findIndex(item => item.id === turn.queueExecutionAnchorItemId)
    if (anchor < 0) continue
    const user = visible.findIndex(item => item.turnId === turn.id && item.kind === 'user_message')
    if (user < 0 || user >= anchor) continue
    const copy = visible.slice()
    const [moved] = copy.splice(user, 1)
    copy.splice(anchor, 0, moved)
    visible = copy
  }
  return visible
}
