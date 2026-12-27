// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { defaultSpace, loadSpaces, spaceLabel, updateSpaces } from './canvas-spaces'
import { loadBoard, saveBoard } from './canvas-storage'
import { newBoard } from './canvas-model'

const root = 'C:\\project\\demo'
afterEach(() => { vi.restoreAllMocks(); localStorage.clear() })

it('scopes the last selection by normalized project, not label, basename or path suffix', () => {
  const other = '/other/demo'
  const name = 'review:1/2'
  updateSpaces(root, { type: 'add', name })
  const first = loadSpaces('C:/project/demo/')
  expect(first.items.map(item => item.name)).toEqual(['', name])
  expect(first.current).not.toBe(defaultSpace)
  expect(loadSpaces(other).current).toBe(defaultSpace)
  updateSpaces(other, { type: 'add', name })
  const second = loadSpaces(other)
  expect(second.current).not.toBe(first.current)
  const lookalike = `${root}:${first.current}`
  saveBoard({ ...newBoard(lookalike), name: 'Other project' })
  saveBoard({ ...newBoard(root), name: 'Review' }, first.current)
  updateSpaces(root, { type: 'select', id: defaultSpace })
  expect(loadSpaces(root).current).toBe(defaultSpace)
  expect(loadSpaces(other)).toEqual(second)
  expect(loadBoard(lookalike).name).toBe('Other project')
  expect(loadBoard(root, first.current).name).toBe('Review')
  expect(loadBoard(root)).toEqual(newBoard(root))
})

it('renames by stable id, rejects collisions and never replaces the legacy board', () => {
  saveBoard({ ...newBoard(root), name: 'Legacy' })
  const original = loadSpaces(root)
  expect(spaceLabel(original.items[0], true)).toBe('默认工作区')
  expect(spaceLabel(original.items[0], false)).toBe('Default workspace')
  expect(updateSpaces(root, { type: 'add', name: '默认工作区' })).toBe('duplicate')
  expect(updateSpaces(root, { type: 'add', name: 'DEFAULT WORKSPACE' })).toBe('duplicate')
  updateSpaces(root, { type: 'rename', id: defaultSpace, name: ' 工作台 ' })
  updateSpaces(root, { type: 'add', name: ' Sprint ' })
  const index = loadSpaces(root)
  expect(index.items.map(item => item.name)).toEqual(['工作台', 'Sprint'])
  expect(updateSpaces(root, { type: 'rename', id: index.current, name: '工作台' })).toBe('duplicate')
  expect(updateSpaces(root, { type: 'add', name: 'sprint' })).toBe('duplicate')
  expect(updateSpaces(root, { type: 'add', name: '  ' })).toBe('failed')
  expect(updateSpaces(root, { type: 'select', id: 'missing' })).toBe('failed')
  vi.spyOn(crypto, 'randomUUID').mockReturnValue(index.current as ReturnType<typeof crypto.randomUUID>)
  expect(updateSpaces(root, { type: 'add', name: 'Collision' })).toBe('failed')
  expect(loadSpaces(root)).toEqual(index)
  expect(loadBoard(root).name).toBe('Legacy')
})

it('falls back to default on corrupt metadata without overwriting the damaged index', () => {
  updateSpaces(root, { type: 'add', name: 'Review' })
  const key = localStorage.key(0)!
  localStorage.setItem(key, JSON.stringify({ items: [null, { id: '' }, { id: 'x', name: 'A' }, { id: 'x', name: 'B' }], current: 'unknown' }))
  expect(loadSpaces(root)).toEqual({ current: defaultSpace, items: [{ id: defaultSpace, name: '' }, { id: 'x', name: 'A' }] })
  localStorage.setItem(key, '{')
  expect(loadSpaces(root).current).toBe(defaultSpace)
  expect(updateSpaces(root, { type: 'add', name: 'New' })).toBe('failed')
  expect(localStorage.getItem(key)).toBe('{')
})
