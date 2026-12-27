import { detachReference, inkId, strokeOrigin, type Board, type Reference, type Stroke } from './canvas-model'

type InkEdit = {
  kind: 'draw' | 'erase'
  items: { stroke: Stroke; index: number }[]
  links?: Reference[]
}
export type InkHistory = { undo: InkEdit[]; redo: InkEdit[] }
type Direction = keyof InkHistory
const limit = 100

// A gesture belongs to one surface. Skip edits on pages that aren't displayed,
// retaining them in their original stack for when the user navigates back.
function latest(board: Board, direction: Direction): InkEdit | undefined {
  const stack = board.inkHistory?.[direction] ?? []
  for (let i = stack.length - 1; i >= 0; i--) {
    if (strokeOrigin(stack[i].items[0].stroke, board.cards)) return stack[i]
  }
  // A restored board has no in-memory history. Keep the old single-stroke undo.
  if (direction === 'undo') {
    for (let index = board.strokes.length - 1; index >= 0; index--) {
      const stroke = board.strokes[index]
      if (strokeOrigin(stroke, board.cards)) return { kind: 'draw', items: [{ stroke, index }] }
    }
  }
}

export function canStepInk(board: Board, direction: Direction): boolean {
  return !!latest(board, direction)
}

// Only patch ink and its edges. Draft text, running windows and camera are live
// and must never be replaced by an old snapshot when undoing a drawing.
function apply(board: Board, edit: InkEdit, step?: Direction): Board {
  const original = edit
  const adding = (edit.kind === 'draw') !== (step === 'undo')
  let links = board.links, strokes: Stroke[]
  if (adding) {
    strokes = board.strokes.slice()
    for (const { stroke, index } of edit.items) strokes.splice(index, 0, stroke)
    if (edit.links?.length) {
      links = links.map(l => l.detached ? edit.links?.find(old => old.id === l.id && old.quote === l.quote) ?? l : l)
    }
  } else {
    const removed = new Set(edit.items.map(item => item.stroke.id))
    strokes = board.strokes.filter(s => !removed.has(s.id))
    if (!edit.items[0].stroke.anchor && !strokes.some(s => !s.anchor)) {
      edit = { ...edit, links: links.filter(l => l.from === inkId) }
      links = links.map(l => l.from === inkId ? detachReference(l) : l)
    }
  }
  const { undo = [], redo = [] } = board.inkHistory ?? {}
  const inkHistory = {
    undo: step === 'undo' ? undo.filter(e => e !== original) : [...undo, edit].slice(-limit),
    redo: step === 'undo' ? [...redo, edit].slice(-limit) : step === 'redo' ? redo.filter(e => e !== original) : []
  }
  return { ...board, strokes, links, inkHistory }
}

export function stepInk(board: Board, direction: Direction): Board {
  const edit = latest(board, direction)
  return edit ? apply(board, edit, direction) : board
}

export function addStroke(board: Board, stroke: Stroke): Board {
  if (!strokeOrigin(stroke, board.cards)) return board
  return apply(board, { kind: 'draw', items: [{ stroke, index: board.strokes.length }] })
}

export function eraseStrokes(board: Board, erased: ReadonlySet<Stroke>): Board {
  const items: InkEdit['items'] = []
  board.strokes.forEach((stroke, index) => {
    if (erased.has(stroke) && strokeOrigin(stroke, board.cards) &&
      (!items.length || stroke.anchor === items[0].stroke.anchor)) items.push({ stroke, index })
  })
  return items.length ? apply(board, { kind: 'erase', items }) : board
}
