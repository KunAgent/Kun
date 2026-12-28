// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { completeStroke, defaultInk, extendStroke, hitsInk, inkOutline } from './canvas-ink'
import { addStroke, canStepInk, eraseStrokes, stepInk } from './canvas-ink-history'
import { addCard, inkId, insertReference, newBoard, removeCard, updateCard, type Stroke } from './canvas-model'
import { loadBoard, saveBoard } from './canvas-storage'

const area = { width: 1000, height: 640 }
const blank = newBoard('/project/drawing')
const dot: Stroke = { id: 'dot', points: [{ x: 10, y: 20 }] }
const arrow: Stroke = { ...dot, id: 'arrow', shape: 'arrow', color: '#3976ed', width: 6 }
const rect: Stroke = { ...dot, id: 'rect', shape: 'rect' }
const rectangle = extendStroke(rect, { x: 150, y: 100 }, 1, false)
const blueArrow = extendStroke(arrow, { x: 100, y: 0 }, 1, false)

describe('ink geometry', () => {
  it('keeps freehand dots, but rejects accidental clicks and flat boxes for shapes', () => {
    expect(completeStroke(dot, 1)).toBe(true)
    expect(completeStroke(arrow, 1)).toBe(false)
    expect(completeStroke(extendStroke(rect, { x: 1, y: 100 }, 1, false), 1)).toBe(false)
    expect(completeStroke(extendStroke(arrow, { x: 5, y: 1 }, 0.4, false), 0.4)).toBe(false)
    expect(extendStroke(dot, { x: 0.5, y: 0 }, 1, false)).toBe(dot)
    expect(extendStroke(dot, { x: 2, y: 1 }, 1, false).points).toHaveLength(2)
  })
  it('redraws from the same origin, with Shift constraining arrows and reverse-dragged squares', () => {
    const square = extendStroke(rectangle, { x: -40, y: 30 }, 2, true)
    expect(square.points).toEqual([{ x: 10, y: 20 }, { x: -30, y: 60 }])
    expect(inkOutline(square)).toEqual([square.points[0], { x: -30, y: 20 }, square.points[1], { x: 10, y: 60 }, square.points[0]])
    const diagonal = extendStroke(blueArrow, { x: -81, y: 70 }, 1, true)
    expect(diagonal.points).toHaveLength(2)
    expect(diagonal.points[1].x - 10).toBeCloseTo(20 - diagonal.points[1].y)
    expect(extendStroke(arrow, { x: 100, y: 8 }, 1, true).points[1].y).toBe(20)
  })
  it('sweeps between samples, hits arrowheads and dots, but not the empty interior of a box', () => {
    const center = { x: 80, y: 70 }
    expect(hitsInk(rectangle, center, center, 1)).toBe(false)
    expect(hitsInk(rectangle, { x: 80, y: -10 }, { x: 80, y: 150 }, 1)).toBe(true)
    expect(hitsInk(blueArrow, { x: 87, y: 33 }, { x: 87, y: 33 }, 2)).toBe(true)
    expect(hitsInk(dot, { x: 24, y: 20 }, { x: 24, y: 20 }, 1)).toBe(false)
    expect(hitsInk(dot, { x: 24, y: 20 }, { x: 24, y: 20 }, 0.5)).toBe(true)
  })
})

describe('ink editing', () => {
  it('undoes a multi-stroke swipe in one step and preserves order and independent viewport edits', () => {
    const board = addStroke(addStroke(addStroke(blank, dot), blueArrow), rectangle)
    const erased = eraseStrokes(board, new Set([dot, rectangle]))
    expect(erased.strokes).toEqual([blueArrow])
    const view = { x: -10, y: 11, zoom: 2 }
    const undo = stepInk({ ...erased, view }, 'undo')
    expect(undo.strokes).toEqual(board.strokes)
    expect(undo.view).toBe(view)
    expect(stepInk(undo, 'redo').strokes).toEqual([blueArrow])
    expect(stepInk(undo, 'undo').strokes).toEqual([dot, blueArrow])
    expect(canStepInk(addStroke(undo, { ...dot, id: 'new' }), 'redo')).toBe(false)
  })
  it('never edits ink on a hidden page and forgets closed windows', () => {
    const page = 'https://example.org/'
    const browser = updateCard(addCard(blank, 'browser', 'web', area), 'web', { url: page })
    const attached = { ...rectangle, anchor: 'web', page }
    const away = updateCard(addStroke(addStroke(browser, dot), attached), 'web', { url: page + 'other' })
    expect(addStroke(away, { ...attached, id: 'late' })).toBe(away)
    expect(eraseStrokes(away, new Set([attached]))).toBe(away)
    const undo = stepInk(away, 'undo')
    expect(undo.strokes).toEqual([attached])
    expect(canStepInk(undo, 'undo')).toBe(false)
    expect(stepInk(undo, 'undo')).toBe(undo)
    const back = updateCard(undo, 'web', { url: page })
    const removed = stepInk(back, 'undo')
    expect(removed.strokes).toEqual([])
    expect(stepInk(removed, 'redo').strokes).toEqual([attached])
    const closed = removeCard(removed, 'web')
    expect(stepInk(closed, 'redo').strokes).toEqual([dot])
    expect(closed.inkHistory?.redo).toHaveLength(1)
  })
  it('restores a last-stroke link without restoring an older draft', () => {
    const session = addCard(blank, 'agent', 'agent', area)
    const link = { id: 'one', mode: 'once' as const, from: inkId, to: 'agent', quote: 'Review this' }
    const linked = insertReference(addStroke(session, dot), link)
    const erased = eraseStrokes(linked, new Set([dot]))
    expect(erased.links[0].detached).toBe(true)
    expect(erased.cards[0].draft).toBe(linked.cards[0].draft)
    const restored = stepInk(erased, 'undo')
    expect(restored.links).toEqual([link])
    expect(stepInk(restored, 'redo').links[0].detached).toBe(true)
    const edited = updateCard(erased, 'agent', { draft: 'Edited', x: 320 })
    expect(stepInk(edited, 'undo')).toMatchObject({ links: [link], cards: [{ draft: 'Edited', x: 320 }] })
  })
  it('does not repeat the last undo or redo on an empty canvas', () => {
    const undo = stepInk(addStroke(blank, dot), 'undo')
    expect(canStepInk(undo, 'undo')).toBe(false)
    expect(stepInk(undo, 'undo')).toBe(undo)
    const redo = stepInk(undo, 'redo')
    expect(stepInk(redo, 'redo')).toBe(redo)
    expect(redo.strokes).toEqual([dot])
  })
})

describe('saved annotations', () => {
  afterEach(() => localStorage.clear())
  it('saves only committed ink, not erased shapes or temporary history', () => {
    saveBoard(eraseStrokes(addStroke(addStroke(blank, dot), blueArrow), new Set([dot])))
    const data = JSON.parse(localStorage.getItem(localStorage.key(0)!)!)
    expect(data).not.toHaveProperty('inkHistory')
    expect(data.strokes).toEqual([blueArrow])
    const restored = loadBoard(blank.root)
    expect(restored.strokes).toEqual([blueArrow])
    expect(stepInk(stepInk(restored, 'undo'), 'redo').strokes).toEqual([blueArrow])
  })
  it('keeps old red strokes readable and rejects duplicate ids and unsupported SVG styles', () => {
    const bad = { ...dot, id: 'bad', shape: 'arrow', color: 'url(#invalid)', width: -1 } as unknown as Stroke
    saveBoard({ ...blank, strokes: [dot, dot, bad, rectangle] })
    expect(loadBoard(blank.root).strokes).toEqual([
      { ...dot, ...defaultInk }, { ...dot, id: 'bad', ...defaultInk }, { ...defaultInk, ...rectangle }
    ])
  })
})
