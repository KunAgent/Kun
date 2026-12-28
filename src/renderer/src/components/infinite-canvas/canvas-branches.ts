import { canvasExcerpt } from '@shared/canvas-redaction'
import {
  bounds, centerOn, gap, inkId, insertReference, intersects, topZ, updateCard,
  type Board, type Card, type Reference, type Size
} from './canvas-model'

// A branch carries just the reviewed text, not a live capture, grant,
// selection buffer, or the source's conversation binding.
export type BranchSnapshot = Pick<Reference, 'from' | 'quote' | 'observed' | 'sourceThread'>

export function addReferenceBranch(board: Board, snapshot: BranchSnapshot, id: string, area: Size): Board {
  const { from, sourceThread, observed } = snapshot
  const source = board.cards.find(c => c.id === from)
  const anchor = from === inkId ? bounds([], board.strokes) : source
  const quote = canvasExcerpt(snapshot.quote.trim())
  if (!anchor || source?.kind === 'team' || source?.threadId !== sourceThread || !id || id === inkId || board.cards.some(c => c.id === id) ||
      !quote || quote.length > 8000 || board.links.some(l => l.id === `snapshot:${id}`)) return board
  const card: Card = { kind: 'agent', id, branchOf: from, draft: '', title: '',
    x: anchor.x + anchor.width + gap, y: anchor.y, width: 440, height: 510, z: topZ(board.cards) + 1 }
  // Reserve the full footprint even while collapsed: expanding must not cover a sibling.
  for (const other of [...board.cards].sort((a, b) => a.y - b.y)) {
    if (intersects(card, other)) card.y = other.y + other.height + gap
  }
  const pair = centerOn(bounds([anchor, card])!, area)
  const view = pair.zoom >= 0.72 ? pair : centerOn(card, area)
  const next = insertReference({ ...board, view, cards: [...board.cards, card] }, {
    id: `snapshot:${id}`, from, to: id, mode: 'once', observed, sourceThread, quote, edited: true
  })
  return next.links === board.links ? board : next
}

// Only offer the direct parent and the original conversation. Old boards can
// have missing or cyclic branch pointers. Never infer a destination by title.
export function returnTargets(board: Board, from: string): Card[] {
  const seen = new Set([from])
  const parents: Card[] = []
  let current = board.cards.find(c => c.id === from && c.kind === 'agent')
  while (current?.branchOf) {
    const id = current.branchOf
    if (seen.has(id)) return []
    seen.add(id)
    current = board.cards.find(c => c.id === id && c.kind === 'agent')
    if (current) parents.push(current)
  }
  return parents.length > 2 ? [parents[0], parents[parents.length - 1]] : parents
}

export function returnBranchSnapshot(board: Board, snapshot: BranchSnapshot, target: Card, id: string, area: Size): Board {
  const { from, sourceThread, observed } = snapshot
  const source = board.cards.find(c => c.id === from)
  const parent = returnTargets(board, from).find(c => c.id === target.id)
  if (!parent || parent.threadId !== target.threadId || !source || source.threadId !== sourceThread ||
      (sourceThread && sourceThread === parent.threadId) || board.links.some(l => l.id === id)) return board
  const next = insertReference(board, { id, from, to: parent.id, targetThread: parent.threadId, mode: 'once',
    sourceThread, observed, quote: canvasExcerpt(snapshot.quote.trim()), edited: true })
  if (next === board) return board
  return { ...updateCard(next, parent.id, { collapsed: false, z: topZ(next.cards) + 1 }), view: centerOn(parent, area) }
}
