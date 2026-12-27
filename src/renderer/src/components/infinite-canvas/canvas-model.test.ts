// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import {
  addCard, bounds, consumeReferences, inkId, insertReference, intersects, newBoard, overview, removeCard,
  removeReference, strokeOrigin, updateCard, worldPoint, zoomAround, type Board, type Kind
} from './canvas-model'
import { loadBoard, loadCatalog, mergeFolders, safeFile, saveBoard, saveCatalog, summarize } from './canvas-storage'

const area = { width: 1020, height: 645 }
const web = '/project/web'
const docs = '/project/docs'
function layout(root: string, ...kinds: Kind[]): Board {
  return kinds.reduce((board, kind, i) => addCard(board, kind, String(i), area), newBoard(root))
}

describe('infinite canvas geometry', () => {
  it('fits the three-window layout and never moves earlier cards when adding more', () => {
    const board = layout(web, 'browser', 'terminal', 'agent')
    const box = bounds(board.cards)!
    const { x, y, zoom } = board.view
    expect(x + box.x * zoom).toBeGreaterThanOrEqual(0)
    expect(y + box.y * zoom).toBeGreaterThanOrEqual(0)
    expect(x + (box.x + box.width) * zoom).toBeLessThanOrEqual(area.width)
    expect(y + (box.y + box.height) * zoom).toBeLessThanOrEqual(area.height)
    const expanded = addCard(addCard(board, 'terminal', '3', area), 'file', '4', area)
    expect(expanded.cards.slice(0, 3)).toEqual(board.cards)
    for (const [index, card] of expanded.cards.entries()) {
      expect(expanded.cards.slice(index + 1).some(other => intersects(card, other))).toBe(false)
    }
  })

  it('places the console under the preview with a full-height session in any opening order', () => {
    const trio: Kind[] = ['browser', 'terminal', 'agent']
    for (const a of trio) for (const b of trio.filter(kind => kind !== a)) {
      const c = trio.find(kind => kind !== a && kind !== b)!
      const pair = layout(web, a, b)
      const { cards } = addCard(pair, c, '2', area)
      expect(cards.slice(0, 2)).toEqual(pair.cards)
      const [browser, terminal, agent] = trio.map(kind => cards.find(card => card.kind === kind)!)
      expect(terminal.x).toBe(browser.x)
      expect(terminal.width).toBe(browser.width)
      expect(terminal.y).toBeGreaterThan(browser.y + browser.height)
      expect(agent.x).toBeGreaterThan(browser.x + browser.width)
      expect(agent.y).toBe(browser.y)
      expect(agent.y + agent.height).toBe(terminal.y + terminal.height)
    }
  })

  it('keeps a custom preview layout and avoids placing a session on a moved terminal', () => {
    const pair = updateCard(layout(web, 'browser', 'terminal'), '1', { x: 570, y: 36, width: 580 })
    const next = addCard(pair, 'agent', '2', area)
    expect(next.cards.slice(0, 2)).toEqual(pair.cards)
    expect(pair.cards.some(other => intersects(next.cards[2], other))).toBe(false)
  })

  it('keeps the point under the mouse stationary at both zoom limits', () => {
    const view = { x: -462, y: 83, zoom: 0.63 }
    const pointer = { x: 128, y: 508 }
    const original = worldPoint(view, pointer)
    for (const level of [0, 1, 12]) {
      const next = zoomAround(view, pointer, level)
      expect(next.zoom).toBeGreaterThanOrEqual(0.05)
      expect(next.zoom).toBeLessThanOrEqual(2.5)
      const point = worldPoint(next, pointer)
      expect(point.x).toBeCloseTo(original.x)
      expect(point.y).toBeCloseTo(original.y)
    }
  })

  it('tracks annotations by card and page, separately from freehand canvas ink', () => {
    const page = 'https://example.org/'
    const board = updateCard(layout(web, 'browser'), '0', { url: page })
    const attached = { id: 'a', anchor: '0', page, points: [{ x: 8, y: 6 }] }
    const free = { id: 'b', points: [{ x: -5000, y: 300 }] }
    const moved = updateCard({ ...board, strokes: [attached, free] }, '0', { x: 410, y: 350 })
    expect(strokeOrigin(attached, moved.cards)).toMatchObject({ x: 410, y: 350 })
    expect(strokeOrigin(attached, updateCard(moved, '0', { url: `${page}next` }).cards)).toBeUndefined()
    const remaining = removeCard(moved, '0')
    expect(remaining.strokes).toEqual([free])
    expect(worldPoint(overview(remaining, area), { x: area.width / 2, y: area.height / 2 }).x).toBeCloseTo(-4999.5)
  })
})

describe('draft references', () => {
  it('keeps duplicate selections separate from a hand-edited draft and from each other', () => {
    const board = updateCard(layout(web, 'terminal', 'agent', 'agent'), '1', { draft: 'Selected lines' })
    const ref = { id: 'a', mode: 'once' as const, from: '0', to: '1', quote: 'Selected lines' }
    const next = insertReference(board, ref)
    expect(next.cards[1].draft).toBe('Selected lines')
    expect(next.cards[2].draft).toBeUndefined()
    expect(insertReference(next, ref)).toBe(next)
    const duplicate = { ...ref, id: 'b' }
    const edited = updateCard(insertReference(next, duplicate), '1', { draft: 'Edited' })
    expect(removeReference(edited, ref).links).toEqual([duplicate])
    expect(removeReference(edited, ref).cards[1].draft).toBe('Edited')
    expect(removeCard(next, '0').links).toMatchObject([{ detached: true, quote: 'Selected lines' }])
    expect(removeCard(next, '1').links).toEqual([])
  })
  it('consumes only the sent snapshot, retaining the refreshed association and later edits', () => {
    const ref = { id: 'a', mode: 'once' as const, from: '0', to: '1', quote: 'old' }
    const follow = { ...ref, id: 'b', mode: 'follow' as const }
    const linked = insertReference(insertReference(layout(web, 'file', 'agent'), ref), follow)
    const fresh = { ...follow, quote: 'new' }
    expect(consumeReferences(linked, [ref, follow], [ref, fresh]).links).toEqual([fresh])
    expect(consumeReferences(insertReference(linked, fresh), [ref, follow]).links).toEqual([fresh])
  })
  it('restores intent without connection content, authorization or guest session', () => {
    const board = updateCard(updateCard(layout(web, 'browser', 'agent'), '0', { managed: true, url: 'https://example.org/private',
      instance: 'transient' }), '1', { threadId: 'thread' })
    const link = { id: 'one', mode: 'operate' as const, from: '0', to: '1', quote: 'transient',
      targetThread: 'thread', capture: 'transient', instance: 'transient', selection: 'transient' }
    saveBoard(insertReference({ ...board, strokes: [{ id: 'mark', anchor: '0', page: board.cards[0].url,
      evidence: 'transient', points: [{ x: 1, y: 2 }] }] }, link))
    expect(JSON.stringify(localStorage)).not.toMatch(/transient|private|operate/)
    const restored = loadBoard(web)
    expect(restored.links).toMatchObject([{ mode: 'once', paused: true, quote: '' }])
    expect(restored.cards[0].instance).toBeUndefined()
    expect(restored.strokes[0].page).toBeUndefined()
    expect(strokeOrigin(restored.strokes[0], board.cards)).toBeUndefined()
    localStorage.clear()
  })

  it('rejects missing, self, non-session and empty drawing targets', () => {
    const board = layout(web, 'agent', 'terminal')
    for (const [from, to] of [['x', '0'], ['0', '0'], ['0', '1'], [inkId, '0']]) {
      expect(insertReference(board, { id: 'c', mode: 'once', from, to, quote: 'text' })).toBe(board)
    }
  })
})

describe('per-folder storage', () => {
  afterEach(() => localStorage.clear())

  it('restores the last canvas independently of Code and isolates same-id windows', () => {
    const first = updateCard(layout(web, 'agent'), '0', { draft: 'web only', threadId: 'a' })
    const second = updateCard(layout(docs, 'agent'), '0', { draft: 'docs only', threadId: 'b' })
    saveBoard(first)
    saveBoard(second)
    saveCatalog({ current: docs, folders: [summarize(first), summarize(second)] })
    saveBoard({ ...first, name: 'Frontend', view: { x: -5, y: 15, zoom: 1.5 } })
    const restored = loadCatalog([web, `${web}/`, '/project/mobile'])
    expect(restored.current).toBe(docs)
    expect(restored.folders.map(f => f.root)).toEqual([web, docs, '/project/mobile'])
    expect(loadBoard(`${web}/`)).toMatchObject({ name: 'Frontend', view: { x: -5, y: 15, zoom: 1.5 } })
    expect(loadBoard(web).cards[0]).toMatchObject({ draft: 'web only', threadId: 'a' })
    expect(loadBoard(docs).cards[0]).toMatchObject({ draft: 'docs only', threadId: 'b' })
    expect(loadBoard('/project/mobile')).toEqual(newBoard('/project/mobile'))
    expect(mergeFolders([], ['C:\\project\\web', 'C:/project/web/', 'relative'])).toHaveLength(1)
  })

  it('skips retired windows without losing the sessions, drafts or other references on the board', () => {
    const board = layout(web, 'file', 'agent')
    saveBoard(board)
    const legacy = {
      ...board,
      cards: [board.cards[0], { ...board.cards[1], branchOf: 'lab', collapsed: true, threadId: 'thread', draft: 'keep' },
        { id: 'lab', kind: 'optics', optics: { angle: 30, index: 1.33 } }],
      groups: [{ id: 'group', name: 'Work', members: ['lab', '0', '1'] }],
      links: [{ id: 'old', from: 'lab', to: '1' }, { id: 'file', from: '0', to: '1' }]
    }
    localStorage.setItem(localStorage.key(0)!, JSON.stringify(legacy))
    const restored = loadBoard(web)
    expect(restored.cards).toMatchObject([{ kind: 'file' }, { kind: 'agent', threadId: 'thread', draft: 'keep' }])
    expect(restored.cards[1].branchOf).toBeUndefined()
    expect(restored.cards[1].collapsed).toBeUndefined()
    expect(restored.groups?.[0].members).toEqual(['0', '1'])
    expect(restored.links).toMatchObject([{ id: 'file', paused: true }])
  })

  it('ignores malformed or mismatched storage instead of borrowing another board', () => {
    saveBoard(layout(web, 'agent'))
    const key = localStorage.key(0)!
    localStorage.setItem(key, JSON.stringify(layout(docs, 'agent')))
    expect(loadBoard(web)).toEqual(newBoard(web))
    localStorage.setItem(key, '{')
    expect(loadBoard(web)).toEqual(newBoard(web))
  })

  it('drops unsafe paths, guest URLs, duplicate ids, dangling links and process data', () => {
    for (const path of ['../other', 'dir/../other', '/tmp/outside', 'C:\\dir\\file', 'dir\\..\\other', 'a\0b']) {
      expect(safeFile(path)).toBe(false)
    }
    expect(safeFile('docs/a.md')).toBe(true)
    const board = layout(web, 'file', 'browser', 'terminal')
    const file = { ...board.cards[0], path: '../other', width: -1 }
    const browser = { ...board.cards[1], url: 'file:///tmp/other' }
    const terminal = { ...board.cards[2], sessionId: 'old', draft: 'not a session' }
    saveBoard({ ...board, cards: [file, browser, terminal, file], links: [{ id: 'x', mode: 'once', from: '0', to: 'x', quote: 'orphan' }] })
    const restored = loadBoard(web)
    expect(restored.cards).toHaveLength(3)
    expect(restored.cards[0].width).toBeGreaterThan(0)
    expect(restored.cards[0].path).toBeUndefined()
    expect(restored.cards[1].url).toBeUndefined()
    expect(restored.cards[2]).not.toHaveProperty('sessionId')
    expect(restored.cards[2].draft).toBeUndefined()
    expect(restored.links).toEqual([])
  })
})
