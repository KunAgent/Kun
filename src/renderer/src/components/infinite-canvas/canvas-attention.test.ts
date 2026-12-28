// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { CanvasAttention, createAttention, elapsed } from './canvas-attention'
import { addCard, newBoard } from './canvas-model'

afterEach(() => { vi.unstubAllGlobals() })

it('cycles only matching cards across focus and return, without automatic navigation', () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const el = document.createElement('div')
  const root = createRoot(el)
  const focus = vi.fn()
  const { cards } = ['a', 'b', 'c'].reduce((board, id) => addCard(board, 'agent', id, { width: 900, height: 600 }), newBoard('/web'))
  const feed = createAttention()
  feed.report('a', 'running')
  feed.report('b', 'waiting')
  feed.report('c', 'running')
  const render = (hidden: boolean) => act(() => root.render(createElement(CanvasAttention, {
    cards, hidden, zh: true, focus, feed
  })))
  render(false)
  expect(focus).not.toHaveBeenCalled()
  expect(el.textContent).toContain('2 运行中')
  el.querySelector<HTMLButtonElement>('[data-phase=running]')!.click()
  render(true)
  expect(el.children.length).toBe(0)
  render(false)
  el.querySelector<HTMLButtonElement>('[data-phase=running]')!.click()
  expect(focus.mock.calls).toEqual([['a'], ['c']])
  act(() => feed.report('a', 'completed'))
  expect(el.textContent).toContain('1 完成未读')
  expect(focus).toHaveBeenCalledTimes(2)
  act(() => el.querySelector<HTMLButtonElement>('[data-phase=unread]')!.click())
  expect(focus).toHaveBeenLastCalledWith('a')
  expect(el.textContent).toContain('1 已完成')
  expect(el.textContent).not.toContain('完成未读')
  act(() => root.unmount())
})

it('distinguishes historical results from newly finished turns, including across a space switch', () => {
  const feed = createAttention()
  const status = () => feed.snapshot().get('a')
  feed.report('a', 'completed', undefined, 'history')
  expect(status()?.unread).toBe(false)
  feed.report('a', 'running', 1000, 'new')
  feed.report('a', 'waiting', 1000, 'new')
  expect(status()?.startedAt).toBe(1000)
  feed.report('a')
  expect(status()).toBeUndefined()
  feed.report('a', 'completed', undefined, 'new')
  expect(status()?.unread).toBe(true)
  feed.read('a')
  feed.report('a')
  feed.report('a', 'completed', undefined, 'new')
  expect(status()?.unread).toBe(false)
  feed.report('a', 'completed', undefined, 'another')
  expect(status()?.unread).toBe(true)
  feed.forget('a')
  feed.report('a', 'completed', undefined, 'rebound')
  expect(status()?.unread).toBe(false)
  expect(elapsed(-1)).toBe('00:00')
  expect(elapsed(206001)).toBe('03:26')
  expect(elapsed(3601000)).toBe('1:00:01')
})
