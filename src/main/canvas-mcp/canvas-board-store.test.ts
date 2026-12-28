import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { CanvasBoardError, CanvasBoardStore, summarizeElements } from './canvas-board-store'

describe('CanvasBoardStore', () => {
  let dir: string
  let store: CanvasBoardStore

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'kun-canvas-'))
    store = new CanvasBoardStore(dir)
  })
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  it('creates boards from model skeletons and lists them', async () => {
    const board = await store.create('Architecture', [
      { id: 'api', type: 'rectangle', x: 0, y: 0, width: 120, height: 60, label: { text: 'API' } },
      { type: 'text', x: 0, y: 100, text: 'note' }
    ])
    expect(board.boardId).toMatch(/^cb_[a-z0-9]{12}$/)
    expect(board.pending).toBe(true)
    expect(board.elements[0]).toMatchObject({ id: 'api', kunSkeleton: true })
    expect(board.elements[1]!.id).toMatch(/^el_/)
    expect((await store.list())[0]).toMatchObject({ boardId: board.boardId, elementCount: 2 })
    await expect(store.create('x', [{ type: 'image', x: 0, y: 0 }])).rejects.toBeInstanceOf(CanvasBoardError)
    await expect(store.create('x', [{ type: 'rectangle', x: 'a', y: 0 }])).rejects.toThrow(/numeric/)
  })

  it('applies revisioned operations idempotently and reports conflicts', async () => {
    const board = await store.create('Flow', [
      { id: 'a', type: 'rectangle', x: 0, y: 0, label: { text: 'A' } },
      { id: 'b', type: 'rectangle', x: 200, y: 0 },
      { id: 'ab', type: 'arrow', x: 120, y: 30, startBinding: { elementId: 'a' }, endBinding: { elementId: 'b' } }
    ])
    const first = await store.apply({
      boardId: board.boardId,
      expectedRevision: 1,
      operationId: 'op-1',
      operations: [
        { op: 'update', id: 'a', props: { strokeColor: '#ff0000', label: { text: 'API' }, evil: 1 } },
        { op: 'delete', id: 'b' }
      ]
    })
    expect(first.replayed).toBe(false)
    expect(first.board.revision).toBe(2)
    const updated = first.board.elements.find((element) => element.id === 'a')!
    expect(updated).toMatchObject({ strokeColor: '#ff0000', label: { text: 'API' } })
    expect(updated).not.toHaveProperty('evil')
    expect(first.board.elements.find((element) => element.id === 'ab')!.endBinding).toBeNull()
    const replay = await store.apply({ boardId: board.boardId, expectedRevision: 1, operationId: 'op-1', operations: [] })
    expect(replay).toMatchObject({ replayed: true, board: { revision: 2 } })
    await expect(store.apply({ boardId: board.boardId, expectedRevision: 1, operations: [{ op: 'delete', id: 'a' }] }))
      .rejects.toMatchObject({ code: 'conflict', revision: 2 })
    await expect(store.apply({ boardId: board.boardId, expectedRevision: 2, operations: [{ op: 'delete', id: 'zzz' }] }))
      .rejects.toThrow(/unknown element/)
  })

  it('validates animation against the final scene atomically, including new and deleted ids', async () => {
    const api = { id: 'api', type: 'rectangle', x: 0, y: 0 }
    const animation = { steps: [{ targets: ['api', 'db'], durationMs: 800 }] }
    await expect(store.create('Flow', [api], animation)).rejects.toThrow(/unknown element db/)
    expect(await store.list()).toEqual([])
    const { boardId } = await store.create('Flow', [api])
    const { board } = await store.apply({
      boardId, expectedRevision: 1, animation,
      operations: [{ op: 'add', element: { ...api, id: 'db', x: 200 } }]
    })
    expect(board.animation).toEqual(animation)
    await expect(store.apply({
      boardId, expectedRevision: 2, operationId: 'bad', animation, operations: [{ op: 'delete', id: 'api' }]
    })).rejects.toThrow(/unknown element api/)
    expect(await store.read(boardId)).toEqual(board)
  })

  it('preserves steps through edits and prunes missing or tombstoned targets on apply and commit', async () => {
    const elements = ['a', 'b', 'c'].map((id) => ({ id, type: 'rectangle', x: 0, y: 0 }))
    const animation = { particles: false, autoFocus: true, steps: [{ targets: ['a'], durationMs: 300 }, { targets: ['a', 'b', 'c'], durationMs: 600 }] }
    const { boardId } = await store.create('Flow', elements, animation)
    const saved = await store.commit({ boardId, expectedRevision: 1, elements })
    expect(saved.animation).toEqual(animation)
    const { board } = await store.apply({ boardId, expectedRevision: 2, operations: [{ op: 'delete', id: 'a' }] })
    expect(board.animation).toEqual({ particles: false, autoFocus: true, steps: [{ targets: ['b', 'c'], durationMs: 600 }] })
    const edited = await store.commit({ boardId, expectedRevision: 3, elements: [{ ...elements[1], isDeleted: true }] })
    expect(edited).not.toHaveProperty('animation')
    await expect(store.apply({ boardId, expectedRevision: 4, animation: { steps: [{ targets: ['b'], durationMs: 500 }] } }))
      .rejects.toThrow(/unknown element b/)
  })

  it('bounds step count, unique targets, integer durations and total playback time', async () => {
    const elements = Array.from({ length: 51 }, (_, i) => ({ id: `a${i}`, type: 'rectangle', x: 0, y: 0 }))
    const step = { targets: ['a0'], durationMs: 100 }
    const board = await store.create('Limits', elements)
    for (const steps of [
      [{ ...step, targets: [] }], [{ ...step, targets: ['a0', 'a0'] }],
      [{ ...step, targets: elements.map((e) => e.id) }], Array.from({ length: 101 }, () => step),
      Array.from({ length: 13 }, () => ({ ...step, durationMs: 10_000 })),
      ...[99, 100.5, 10_001, NaN, Infinity].map((durationMs) => [{ ...step, durationMs }])
    ]) {
      await expect(store.apply({ boardId: board.boardId, expectedRevision: 1, animation: { steps } }))
        .rejects.toMatchObject({ code: 'invalid' })
    }
    expect(await store.read(board.boardId)).toEqual(board)
  })

  it('rejects duplicate ids and malformed points or label text before writing a revision', async () => {
    const box = { id: 'box', type: 'rectangle', x: 0, y: 0 }
    const arrow = { id: 'arrow', type: 'arrow', x: 0, y: 0 }
    await expect(store.create('Duplicate', [box, box])).rejects.toThrow(/already exists/)
    await expect(store.create('Bad points', [{ ...arrow, points: null }])).rejects.toThrow(/points/)
    await expect(store.create('Bad label', [{ ...box, label: { text: 42 } }])).rejects.toThrow(/label/)
    const board = await store.create('Draft', [box, arrow])
    await expect(store.apply({
      boardId: board.boardId,
      expectedRevision: 1,
      operations: [
        { op: 'delete', id: 'box' },
        { op: 'update', id: 'arrow', props: { points: [[0, 0], [10, '10']] } }
      ]
    })).rejects.toThrow(/points/)
    expect(await store.read(board.boardId)).toEqual(board)
  })

  it('writes frame names and keeps new labels pending on saved shapes', async () => {
    const board = await store.create('Flow', [
      { id: 'lane', type: 'frame', x: 0, y: 0, label: { text: 'Lane' } }
    ])
    expect(board.elements[0]).toMatchObject({ name: 'Lane', children: [] })
    expect(summarizeElements(board.elements)).toEqual([expect.objectContaining({ id: 'lane', text: 'Lane' })])
    const saved = await store.commit({
      boardId: board.boardId, expectedRevision: 1,
      elements: [{ id: 'box', type: 'rectangle', x: 1, y: 2, version: 4 }]
    })
    const { board: updated } = await store.apply({
      boardId: board.boardId, expectedRevision: saved.revision,
      operations: [{ op: 'update', id: 'box', props: { label: { text: 'New label' } } }]
    })
    expect(updated).toMatchObject({ pending: true, elements: [{ id: 'box', version: 4, kunDirty: true, label: { text: 'New label' } }] })
    expect(summarizeElements(updated.elements)).toEqual([expect.objectContaining({ id: 'box', text: 'New label' })])
  })

  it('accepts full drafts from the page and clears pending normalization', async () => {
    const board = await store.create('Draft', [{ id: 'a', type: 'rectangle', x: 0, y: 0 }])
    const saved = await store.commit({
      boardId: board.boardId,
      expectedRevision: 1,
      elements: [{ id: 'a', type: 'rectangle', x: 5, y: 5, version: 3, kunSkeleton: true }],
      appState: { viewBackgroundColor: '#fff' }
    })
    expect(saved).toMatchObject({ revision: 2, pending: false, appState: { viewBackgroundColor: '#fff' } })
    expect(saved.elements[0]).not.toHaveProperty('kunSkeleton')
    await expect(store.commit({ boardId: board.boardId, expectedRevision: 1, elements: [] }))
      .rejects.toMatchObject({ code: 'conflict' })
    await expect(store.read('cb_doesnotexist')).rejects.toMatchObject({ code: 'not_found' })
    await expect(store.read('../../etc/passwd')).rejects.toMatchObject({ code: 'not_found' })
  })

  it('summarizes containers with their bound label text and skips deleted elements', () => {
    const summary = summarizeElements([
      { id: 'box', type: 'rectangle', x: 1.4, y: 2.6, width: 100, height: 40, boundElements: [{ type: 'text', id: 't1' }] },
      { id: 't1', type: 'text', x: 0, y: 0, text: 'Cache', containerId: 'box' },
      { id: 'gone', type: 'ellipse', x: 0, y: 0, isDeleted: true }
    ])
    expect(summary).toEqual([{ id: 'box', type: 'rectangle', x: 1, y: 3, width: 100, height: 40, text: 'Cache' }])
  })
})
