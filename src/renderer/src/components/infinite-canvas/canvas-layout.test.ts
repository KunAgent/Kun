import { describe, expect, it } from 'vitest'
import { applyArrangement, arrangeWindows, dragBox, focusFrame, matchesArrangement, presentationView, refitOverview } from './canvas-layout'
import { addCard, bounds, intersects, minSize, newBoard, overview, removeCard, updateCard, type Card, type Kind } from './canvas-model'

const area = { width: 1050, height: 655 }
const kinds: Kind[] = ['browser', 'agent', 'terminal', 'file', 'terminal']
const initial = kinds.reduce((board, kind, i) => addCard(board, kind, `${i}`, area), newBoard('/web'))
const pile = { ...initial, cards: initial.cards.map(card => ({ ...card, x: -45, y: 60 })) }

describe('presentation and window focus', () => {
  it('fits distant windows and free ink without moving the editing camera', () => {
    const board = updateCard(initial, '0', { x: -50000 })
    board.strokes = [{ id: 'note', points: [{ x: 63000, y: -22000 }] }]
    const saved = structuredClone(board)
    const view = presentationView(board, area)
    const box = bounds(board.cards, board.strokes)!
    expect(view.zoom).toBeGreaterThan(0)
    expect(view.zoom).toBeLessThan(0.05)
    expect(view.x + box.x * view.zoom).toBeGreaterThan(0)
    expect(view.y + box.y * view.zoom).toBeGreaterThan(0)
    expect(view.x + (box.x + box.width) * view.zoom).toBeLessThan(area.width)
    expect(view.y + (box.y + box.height) * view.zoom).toBeLessThan(area.height)
    expect(board).toEqual(saved)
  })

  it('limits magnification even for just one pen dot', () => {
    const board = { ...newBoard('/ink'), strokes: [{ id: 'dot', points: [{ x: 1, y: 1 }] }] }
    expect(presentationView(board, area).zoom).toBe(2.5)
  })

  it.each([area, { width: 310, height: 600 }])('fills the $width px stage with a live window', viewport => {
    const frame = focusFrame(initial.cards[1], viewport, false)
    expect(frame.width * frame.zoom).toBeCloseTo(viewport.width - 24)
    expect(frame.height * frame.zoom).toBeCloseTo(viewport.height - 24)
    expect(frame.x).toBeCloseTo(12)
    expect(frame.y).toBeCloseTo(12)
    expect(frame.width).toBeGreaterThanOrEqual(minSize.width)
    expect(frame.height).toBeGreaterThanOrEqual(minSize.height)
  })

  it('keeps an annotated or controlled window in its original coordinate system', () => {
    const card = initial.cards[0]
    const frame = focusFrame(card, area, true)
    expect(frame).toMatchObject({ width: card.width, height: card.height })
    expect(frame.x * 2 + frame.width * frame.zoom).toBeCloseTo(area.width)
    expect(frame.y * 2 + frame.height * frame.zoom).toBeCloseTo(area.height)
    expect(Math.min(frame.x, frame.y)).toBeCloseTo(12)
  })
})

describe('resize while viewing the canvas', () => {
  const narrow = { width: 560, height: 460 }
  const full = { ...initial, view: overview(initial, area) }

  it('keeps a full overview fitted without moving windows or ink', () => {
    const ink = { ...newBoard('/notes'), strokes: [{ id: 'a', points: [{ x: -50, y: 0 }, { x: 850, y: 100 }] }] }
    for (const board of [full, { ...ink, view: overview(ink, area) }]) {
      const fitted = refitOverview(board, area, narrow)
      expect(fitted.view).toEqual(overview(board, narrow))
      expect(fitted.view.zoom).toBeLessThan(board.view.zoom)
      expect(fitted.cards).toBe(board.cards)
      expect(fitted.strokes).toBe(board.strokes)
      expect(refitOverview(fitted, narrow, area)).toEqual(board)
    }
  })

  it('leaves manual pan, zoom and blank canvases alone', () => {
    for (const board of [
      newBoard('/blank'),
      { ...full, view: { ...full.view, x: full.view.x + 8 } },
      { ...full, view: { ...full.view, zoom: full.view.zoom * 1.1 } }
    ]) expect(refitOverview(board, area, narrow)).toBe(board)
  })
})

describe('canvas window layout', () => {
  it.each([area, { width: 420, height: 730 }])('fits the stack without overlaps in $width × $height', viewport => {
    const layout = arrangeWindows(pile, viewport)
    const result = applyArrangement(pile, layout, viewport)
    const extent = bounds(result.cards)!
    const { x, y, zoom } = result.view
    expect(x + extent.x * zoom).toBeGreaterThan(0)
    expect(y + extent.y * zoom).toBeGreaterThan(0)
    expect(x + (extent.x + extent.width) * zoom).toBeLessThan(viewport.width)
    expect(y + (extent.y + extent.height) * zoom).toBeLessThan(viewport.height)
    for (const [index, card] of result.cards.entries()) {
      expect({ ...card, x: -45, y: 60 }).toEqual(pile.cards[index])
      expect(result.cards.slice(index + 1).some(other => intersects(card, other))).toBe(false)
    }
    expect(matchesArrangement(result.cards, layout)).toBe(true)
    expect(applyArrangement(result, layout, viewport, true)).toEqual(pile)
  })

  it('restores only positions and viewport, even after a title or draft changed', () => {
    const layout = arrangeWindows(pile, area)
    const arranged = applyArrangement(pile, layout, area)
    const patch = { title: 'Newest', draft: 'Do not lose this draft', z: 86 }
    const edited = updateCard(arranged, '1', patch)
    expect(applyArrangement(edited, layout, area, true)).toEqual(updateCard(pile, '1', patch))
    for (const next of [removeCard(edited, '1'), updateCard(edited, '1', { x: 555, width: 732 })]) {
      expect(matchesArrangement(next.cards, layout)).toBe(false)
      expect(applyArrangement(next, layout, area, true)).toBe(next)
    }
  })
})

describe('alignment guides', () => {
  const card: Card = { ...pile.cards[0], x: 0, y: 0, width: 500, height: 350 }
  const other = { ...card, id: 'other', x: 800, y: 130, width: 400, height: 380 }
  const cards = [card, other]
  it('matches the nearest edge or center in display pixels, unless bypassed', () => {
    const delta = { x: 757, y: 132 }
    const snap = dragBox(card, cards, delta, false, 0.5, false)
    expect(snap.guides).toEqual({ x: 1000, y: 130 })
    expect(snap.box).toMatchObject({ x: 750, y: 130 })
    expect(dragBox(card, cards, delta, false, 1, false).guides).toEqual({ y: 130 })
    expect(dragBox(card, cards, delta, false, 0.5, true).box).toMatchObject(delta)
    expect(dragBox(card, [card], { x: 1, y: 1 }, false, 1, false).guides).toEqual({})
  })

  it('only snaps the dragged edges and respects hard resize limits', () => {
    const snap = dragBox(card, cards, { x: 701, y: 156 }, true, 1, false)
    expect(snap.guides).toEqual({ x: 1200, y: 510 })
    expect(snap.box).toEqual({ x: 0, y: 0, width: 1200, height: 510 })
    const smaller = { ...other, x: -61, y: -157 }
    const min = dragBox(card, [smaller], { x: -300, y: -250 }, true, 1, false)
    expect(min.box).toMatchObject(minSize)
    expect(min.guides).toEqual({})
  })
})
