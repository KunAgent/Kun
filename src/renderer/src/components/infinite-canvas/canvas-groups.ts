import { addCard, bounds, centerOn, groupFrames, updateCard, visibleBox,
  type Board, type Box, type Card, type Group, type Point, type Size } from './canvas-model'
import { arrangeWindows } from './canvas-layout'

export function windowsInRect(board: Board, rect: Box): string[] {
  const intersects = (box: Box) => box.x < rect.x + rect.width && box.y < rect.y + rect.height &&
    box.x + box.width > rect.x && box.y + box.height > rect.y
  const folded = groupFrames(board).filter(f => f.group.collapsed)
  const hidden = new Set(folded.flatMap(f => f.group.members))
  return [...board.cards.filter(c => !hidden.has(c.id) && intersects(visibleBox(c))).map(c => c.id),
    ...folded.filter(f => intersects(f.box)).flatMap(f => f.group.members)]
}

// Membership lives on the board, never inside a session, guest or terminal.
export function putGroup(board: Board, group: Group): Board {
  const valid = new Set(board.cards.map(c => c.id))
  const ids = new Set(group.members.filter(id => valid.has(id)))
  const groups = (board.groups ?? []).filter(g => g.id !== group.id).map(g => ({
    ...g, members: g.members.filter(id => !ids.has(id))
  })).filter(g => g.members.length)
  if (ids.size) groups.push({ ...group, members: [...ids] })
  return { ...board, groups }
}

export function revealWindow(board: Board, id: string): Board {
  const group = board.groups?.find(g => g.collapsed && g.members.includes(id))
  return group ? putGroup(board, { ...group, collapsed: false }) : board
}

export function moveMembers(board: Board, origins: Map<string, Point>, dx: number, dy: number): Board {
  return { ...board, cards: board.cards.map(card => {
    const start = origins.get(card.id)
    return start ? { ...card, x: start.x + dx, y: start.y + dy } : card
  }) }
}

export function centerGroup(board: Board, id: string, area: Size): Board {
  const frame = groupFrames(board).find(f => f.group.id === id)
  if (!frame) return board
  // Leave the status bar clear of the group's drag handle.
  const view = centerOn(frame.box, { ...area, height: Math.max(1, area.height - 42) })
  return { ...board, view: { ...view, y: view.y + 42 } }
}

export function tidyGroup(board: Board, group: Group, area: Size): Board {
  const members = new Set(group.members)
  const cards = board.cards.filter(c => members.has(c.id))
  const { after } = arrangeWindows({ ...board, cards, groups: undefined }, area)
  const next = putGroup({ ...board, cards: board.cards.map(card => {
    const pos = after.get(card.id)
    return pos ? { ...card, x: pos.x, y: pos.y } : card
  }) }, { ...group, collapsed: false })
  return centerGroup(next, group.id, area)
}

export type WorkerLink = { id: string; label: string }
export type TeamWindow = { id: string; worker?: WorkerLink }
// Placement does not grant access. CanvasTeam resolves both IDs afresh before
// rendering anything. Worker ids are only unique relative to their manager.
export function placeTeam(board: Board, managerId: string, targets: TeamWindow[], area: Size, zh: boolean): Board {
  const owner = board.cards.find(c => c.kind === 'agent' && c.threadId === managerId)
  const manager = board.cards.find(c => c.kind === 'team' && c.managerId === managerId && !c.workerId)
  if (!owner && !manager) return board
  const chosen: Card[] = []
  let next = board
  for (const { id, worker } of targets) {
    const existing = next.cards.find(c => c.kind === 'team' && c.managerId === managerId && c.workerId === worker?.id)
    if (!existing) {
      next = updateCard(addCard(next, 'team', id, area), id, {
        managerId, workerId: worker?.id, title: worker?.label || owner?.title || (zh ? '任务总览' : 'Tasks')
      })
    }
    const card = existing ?? next.cards.find(c => c.id === id)!
    next = revealWindow(next, card.id)
    chosen.push(card)
  }
  const box = bounds(chosen)
  return box ? { ...next, view: centerOn(box, area) } : board
}
