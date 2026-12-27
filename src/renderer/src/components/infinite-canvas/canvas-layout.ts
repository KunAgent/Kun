import { bounds, centerOn, clamp, defaultView, gap, groupFrames, minSize, overview, type Board, type Box, type Card, type Point, type Size, type View } from './canvas-model'

// Presentation has its own camera. Fit even widely separated windows, but
// don't turn a single pen dot into a screen-sized mark.
export function presentationView(board: Board, area: Size): View {
  const box = bounds(board.cards, board.strokes)
  return box ? centerOn(box, area, 2.5, 0) : defaultView
}

// Let live content reflow into the stage instead of enlarging a small bitmap.
// With pinned ink or an active browser approval the original layout coordinates
// must remain exact, including the title strip. Never write either frame back.
export function focusFrame(card: Size, area: Size, fixed: boolean): Box & { zoom: number } {
  const available = { width: Math.max(1, area.width - 24), height: Math.max(1, area.height - 24) }
  const base = fixed ? card : minSize
  const zoom = Math.min(fixed ? Infinity : 1.2, available.width / base.width, available.height / base.height)
  const width = fixed ? card.width : available.width / zoom
  const height = fixed ? card.height : available.height / zoom
  return { width, height, zoom, x: (area.width - width * zoom) / 2, y: (area.height - height * zoom) / 2 }
}

// The view itself tells us if the user was looking at the full canvas. A
// manual pan, zoom or a window moved outside that fit must take precedence.
export function refitOverview(board: Board, previous: Size, next: Size): Board {
  if (!board.cards.length && !board.strokes.length) return board
  const { x, y, zoom } = overview(board, previous)
  if (board.view.x !== x || board.view.y !== y || board.view.zoom !== zoom) return board
  return { ...board, view: overview(board, next) }
}

// Keep a layout undo small: never stash (or restore) sessions, drafts, titles or URLs.
export type Arrangement = {
  view: Board['view']
  before: Map<string, Point>
  after: Map<string, Box>
}

// Try different column counts at the current viewport aspect ratio. Putting tall
// windows first lets a pair of short ones share a column beside a browser.
export function arrangeWindows(board: Board, area: Size): Arrangement {
  const { cards, view } = board
  const before = new Map(cards.map(({ id, x, y }) => [id, { x, y }]))
  const after = new Map<string, Box>()
  if (!cards.length) return { view, before, after }
  // Whole-board tidy treats each section as one rectangle. Reserve the full
  // footprint even if folded, so later expansion does not obscure a peer.
  if (board.groups?.length) {
    const frames = groupFrames(board)
    const assigned = new Set(frames.flatMap(f => f.group.members))
    const blocks = frames.map(({ members, compact }) => {
      const box = bounds(members)!
      return { ...members[0], x: box.x - 14, y: box.y - 58,
        width: Math.max(box.width + 28, compact.width), height: Math.max(box.height + 72, compact.height) }
    })
    const loose = cards.filter(c => !assigned.has(c.id))
    const packed = arrangeWindows({ ...board, groups: undefined, cards: [...loose, ...blocks] }, area)
    for (const c of loose) after.set(c.id, packed.after.get(c.id)!)
    frames.forEach(({ members }, i) => {
      const block = blocks[i], dest = packed.after.get(block.id)!
      for (const c of members) after.set(c.id, { x: dest.x + c.x - block.x, y: dest.y + c.y - block.y, width: c.width, height: c.height })
    })
    return { before, after, view }
  }
  const origin = bounds(cards)!
  const order = [...cards].sort((a, b) => b.height - a.height)
  let best = Infinity
  for (let count = 1; count <= cards.length; count++) {
    const columns = Array.from({ length: count }, () => ({ width: 0, height: 0, items: [] as Card[] }))
    for (const card of order) {
      const column = columns.reduce((a, b) => a.height <= b.height ? a : b)
      column.items.push(card)
      column.width = Math.max(column.width, card.width)
      column.height += card.height + gap
    }
    const width = columns.reduce((total, column) => total + column.width + gap, 0) - gap
    const height = Math.max(...columns.map(column => column.height)) - gap
    const cost = Math.max(width / Math.max(1, area.width - 56), height / Math.max(1, area.height - 56))
    if (cost < best) {
      best = cost
      let x = origin.x
      for (const column of columns) {
        let y = origin.y
        for (const card of column.items) {
          after.set(card.id, { x, y, width: card.width, height: card.height })
          y += card.height + gap
        }
        x += column.width + gap
      }
    }
    // More columns cannot beat this fit, even at the minimum window width.
    if ((count * (minSize.width + gap) + minSize.width) / Math.max(1, area.width - 56) >= best) break
  }
  return { before, after, view }
}

export function matchesArrangement(cards: Card[], { after }: Arrangement): boolean {
  return cards.length === after.size && cards.every(card => {
    const box = after.get(card.id)
    return box && box.x === card.x && box.y === card.y && box.width === card.width && box.height === card.height
  })
}

export function applyArrangement(board: Board, layout: Arrangement, area: Size, undo = false): Board {
  if (undo && !matchesArrangement(board.cards, layout)) return board
  const positions = undo ? layout.before : layout.after
  const cards = board.cards.map(card => {
    const point = positions.get(card.id)
    return point ? { ...card, x: point.x, y: point.y } : card
  })
  return { ...board, cards, view: undo ? layout.view : overview({ ...board, cards }, area) }
}

export type Guides = { x?: number; y?: number }

/** Snap in screen pixels. Only edges being dragged participate in resizing. */
export function dragBox(card: Card, others: Card[], delta: Point, resize: boolean, scale: number, bypass: boolean) {
  const box: Box = resize
    ? { x: card.x, y: card.y, width: clamp(card.width + delta.x, minSize.width, 4000), height: clamp(card.height + delta.y, minSize.height, 4000) }
    : { x: card.x + delta.x, y: card.y + delta.y, width: card.width, height: card.height }
  const guides: Guides = {}
  if (bypass) return { box, guides }
  for (const axis of ['x', 'y'] as const) {
    const size = axis === 'x' ? 'width' : 'height'
    let nearest = Math.min(5 / scale, 20), offset = 0
    for (const other of others) {
      if (other.id === card.id) continue
      for (const factor of resize ? [1] : [0, 1, 0.5]) {
        const line = other[axis] + other[size] * factor
        const distance = line - (box[axis] + box[size] * factor)
        if (Math.abs(distance) > nearest) continue
        if (resize && (box[size] + distance < minSize[size] || box[size] + distance > 4000)) continue
        nearest = Math.abs(distance)
        offset = distance
        guides[axis] = line
      }
    }
    box[resize ? size : axis] += offset
  }
  return { box, guides }
}
