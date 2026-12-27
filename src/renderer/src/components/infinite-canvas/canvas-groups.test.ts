// @vitest-environment jsdom
import { afterEach, expect, it } from 'vitest'
import { addCard, groupColors, groupFrames, newBoard, removeCard, updateCard, visibleCards, type Group } from './canvas-model'
import { moveMembers, placeTeam, putGroup, revealWindow, tidyGroup, windowsInRect } from './canvas-groups'
import { applyArrangement, arrangeWindows } from './canvas-layout'
import { loadBoard, saveBoard } from './canvas-storage'

const area = { width: 1200, height: 800 }
const group: Group = { id: 'group', name: 'UI', icon: '🎨', color: groupColors[2], members: ['a', 'b'], collapsed: false }
const root = '/canvas-groups'
function fixture() {
  const board = ['a', 'b', 'c'].reduce((b, id) => addCard(b, 'agent', id, area), newBoard(root))
  return putGroup(updateCard(board, 'a', { threadId: 'manager', draft: 'unsent' }), group)
}
afterEach(() => localStorage.clear())

it('projects a compact list, selects the whole list and restores the same windows', () => {
  const board = fixture()
  const folded = putGroup(board, { ...group, collapsed: true })
  const box = groupFrames(folded)[0].box
  expect(visibleCards(folded)).toHaveLength(2)
  expect(windowsInRect(folded, { ...box, width: 5, height: 5 })).toEqual(['a', 'b'])
  const [a] = board.cards
  expect(windowsInRect(board, { x: a.x, y: a.y, width: 8, height: 5 })).toEqual(['a'])
  const revealed = revealWindow(folded, 'b')
  expect(revealed.groups).toEqual([group])
  expect(revealed.cards).toBe(board.cards)
  expect(putGroup(folded, { ...group, members: [] }).cards).toBe(board.cards)
})

it('prevents duplicate membership, drops dangling IDs, and removes only empty groups', () => {
  const moved = putGroup(fixture(), { ...group, id: 'other', members: ['b', 'b', 'missing', 'c'] })
  expect(moved.groups?.map(g => g.members)).toEqual([['a'], ['b', 'c']])
  expect(removeCard(moved, 'a').groups?.map(g => g.id)).toEqual(['other'])
})

it('rolls back a group drag without reverting live content, including after a tidy', () => {
  const board = fixture()
  const origins = new Map(board.cards.slice(0, 2).map(c => [c.id, c]))
  const moved = moveMembers(board, origins, -260, 143)
  expect(moved.cards[0].x).toBe(board.cards[0].x - 260)
  expect(moved.cards[1].y).toBe(board.cards[1].y + 143)
  expect(moved.cards[2]).toBe(board.cards[2])
  const cancelled = moveMembers(updateCard(moved, 'a', { draft: 'changed' }), origins, 0, 0)
  expect(cancelled.cards[0]).toEqual({ ...board.cards[0], draft: 'changed' })
  const tidy = tidyGroup(cancelled, group, area)
  expect(tidy.cards[2]).toBe(board.cards[2])
  const layout = arrangeWindows(tidy, area)
  const packed = applyArrangement(tidy, layout, area)
  expect(packed.cards[1].x - packed.cards[0].x).toBe(tidy.cards[1].x - tidy.cards[0].x)
  expect(packed.cards[1].y - packed.cards[0].y).toBe(tidy.cards[1].y - tidy.cards[0].y)
  expect(applyArrangement(packed, layout, area, true)).toEqual(tidy)
})

it('keeps group and team bindings scoped to a board, never casting a worker as a Code thread', () => {
  const board = fixture()
  const worker = { id: 'w', label: 'Test' }
  const targets = [{ id: 'roster' }, { id: 'member', worker }]
  expect(placeTeam(board, 'unknown', targets, area, false)).toBe(board)
  const placed = placeTeam(board, 'manager', targets, area, true)
  expect(placeTeam(placed, 'manager', targets, area, true).cards).toEqual(placed.cards)
  saveBoard(board)
  saveBoard(putGroup(placed, { ...group, collapsed: true }), 'other')
  expect(loadBoard(root).cards).toHaveLength(3)
  const reload = loadBoard(root, 'other')
  expect(reload.cards[4]).toMatchObject({ kind: 'team', managerId: 'manager', workerId: 'w' })
  expect(reload.cards[4].threadId).toBeUndefined()
  expect(reload.groups).toEqual([{ ...group, collapsed: true }])
  expect(reload.cards[0].draft).toBe('unsent')
})

it('validates stored membership, color and team identity without discarding a good board', () => {
  const board = fixture()
  saveBoard({ ...board, groups: [group, { ...group, id: 'x', members: ['a', 'orphan', 'c', 'c'], color: 'url(test)' }],
    cards: [...board.cards, { ...board.cards[0], id: 'bad', kind: 'team', workerId: 'worker' }] })
  const reload = loadBoard(root)
  expect(reload.cards).toHaveLength(3)
  expect(reload.groups?.[1]).toMatchObject({ members: ['c'], color: groupColors[0] })
})
