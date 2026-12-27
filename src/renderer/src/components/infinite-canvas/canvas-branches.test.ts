// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { addCard, consumeReferences, inkId, intersects, newBoard, removeCard, updateCard, visibleBox } from './canvas-model'
import { addReferenceBranch, returnBranchSnapshot, returnTargets } from './canvas-branches'
import { loadBoard, saveBoard } from './canvas-storage'
import { collectEvidence, describeEvidence } from './canvas-evidence'
import { ReferenceSheet } from './ConnectionSheets'
import { ConnectionContext } from './canvas-connections'

vi.mock('react-i18next', () => ({ useTranslation: () => ({ i18n: { language: 'en' } }) }))
const area = { width: 1200, height: 800 }
const main = updateCard(addCard(newBoard('/refs'), 'agent', 'root', area), 'root', { draft: 'keep', threadId: 't1' })
const sample = { from: 'root', quote: 'selected', sourceThread: 't1', observed: 234 }
const one = updateCard(addReferenceBranch(main, sample, 'one', area), 'one', { threadId: 't2', draft: 'Why?' })
const two = addReferenceBranch(one, { ...sample, from: 'one', sourceThread: 't2' }, 'two', area)

afterEach(() => { localStorage.clear(); vi.unstubAllGlobals() })

it('opens a fresh branch with a redacted, bounded, one-shot quote, not a browser grant', () => {
  const capture = { from: 'page', mode: 'operate', instance: 'guest', capture: 'access', quote: 'URL https://test.com/private\npassword=secret' }
  const page = addCard(main, 'browser', 'page', area)
  const branch = addReferenceBranch(page, capture, 'branch', area)
  expect(branch.links[0]).toMatchObject({ mode: 'once', from: 'page', to: 'branch', edited: true })
  expect(JSON.stringify(branch.links)).not.toMatch(/private|secret|guest|access/)
  expect(branch.cards.at(-1)?.threadId).toBeUndefined()
  expect(branch.cards.at(-1)?.draft).toBe('')
  expect(addReferenceBranch(page, { ...capture, quote: 'x'.repeat(8001) }, 'next', area)).toBe(page)
  expect(addReferenceBranch(main, { ...sample, sourceThread: 'other' }, 'next', area)).toBe(main)
})

it('cannot capture or branch from a team window even when a stale selection remains', async () => {
  const card = { ...main.cards[0], kind: 'team' as const, managerId: 'manager' }
  const team = { ...main, cards: [card] }
  const select = vi.fn(() => ({ selection: 'old selection' }))
  const sources = new Map([[card.id, { element: document.createElement('div'), select }]])
  await expect(collectEvidence(team, sources, card.id, false)).rejects.toThrow('source changed')
  expect(select).not.toHaveBeenCalled()
  expect(describeEvidence({ card, strokes: [], observed: 1, selection: sample.quote }, false)).toBe('')
  expect(addReferenceBranch(team, sample, 'branch', area)).toBe(team)
})

it('keeps nested relationships after sending, collapsing, saving, and returning an excerpt', () => {
  const folded = updateCard(consumeReferences(two, two.links), 'one', { collapsed: true })
  expect(visibleBox(folded.cards[1]).height).toBe(42)
  const sibling = addReferenceBranch(folded, sample, 'another', area)
  expect(intersects(sibling.cards[1], sibling.cards[3])).toBe(false)
  saveBoard(sibling)
  const restored = loadBoard('/refs')
  expect(restored.cards[1]).toMatchObject({ branchOf: 'root', collapsed: true, draft: 'Why?', height: 510 })
  expect(restored.links[0]).toMatchObject({ paused: true, quote: '' })
  const targets = returnTargets(restored, 'two')
  expect(targets.map(c => c.id)).toEqual(['one', 'root'])
  const result = returnBranchSnapshot(restored, { from: 'two', quote: 'answer' }, targets[0], 'answer-id', area)
  expect(result.cards[1]).toMatchObject({ collapsed: false, draft: 'Why?' })
  expect(result.cards[0].draft).toBe('keep')
  expect(result.links.at(-1)).toMatchObject({ to: 'one', targetThread: 't2', quote: 'answer', mode: 'once' })
})

it('rejects stale destinations, unrelated windows, cycles, deleted sources and missing ink', () => {
  const reply = { from: 'two', quote: 'x' }
  const changed = updateCard(two, 'root', { threadId: 'other' })
  expect(returnBranchSnapshot(changed, reply, main.cards[0], 'r', area)).toBe(changed)
  expect(returnTargets(updateCard(two, 'root', { branchOf: 'two' }), 'two')).toEqual([])
  expect(returnTargets(removeCard(two, 'one'), 'two')).toEqual([])
  expect(returnBranchSnapshot(two, { from: 'root', sourceThread: 't1', quote: 'x' }, two.cards[1], 'r', area)).toBe(two)
  const drawing = { from: inkId, quote: 'Arrow' }
  expect(addReferenceBranch(main, drawing, 'a', area)).toBe(main)
  const ink = { ...main, strokes: [{ id: 'mark', points: [{ x: 0, y: 12 }, { x: 200, y: 40 }] }] }
  expect(addReferenceBranch(ink, drawing, 'a', area).cards.at(-1)?.branchOf).toBe(inkId)
})

it('previews only the selected material and preserves ordinary branch links without study modes', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const host = document.createElement('div'), root = createRoot(host)
  const branch = vi.fn(), insert = vi.fn()
  const sources = new Map([['one', { element: host, select: () => ({ selection: 'other text' }) }]])
  try {
    await act(async () => root.render(createElement(ConnectionContext.Provider, { value: { sources, states: [] } },
      createElement(ReferenceSheet, { board: two, zh: false, from: 'one', initial: { selection: 'the answer', message: 'm' },
        insert, close: vi.fn(), branch, openIsolated: vi.fn() }))))
    expect(host.querySelector('textarea')?.value).toContain('the answer')
    expect(host.querySelector('textarea')?.value).not.toContain('other text')
    expect(host.querySelector('[data-link-mode=once]')).not.toBeNull()
    expect(host.querySelector('[data-study], [data-study-template]')).toBeNull()
    expect(host.textContent).not.toMatch(/Quiz me|Explain|Study selection|Experiment/)
    expect(branch).not.toHaveBeenCalled()
    host.querySelector<HTMLButtonElement>('.ic-branch-links button')!.click()
    expect(branch).toHaveBeenCalledWith(expect.objectContaining({ from: 'one', sourceThread: 't2', quote: expect.stringContaining('the answer') }), undefined)
    host.querySelector<HTMLButtonElement>('[data-return-to=root]')!.click()
    expect(branch.mock.lastCall?.[1]).toBe(two.cards[0])
    expect(insert).not.toHaveBeenCalled()
  } finally { await act(async () => root.unmount()) }
})
