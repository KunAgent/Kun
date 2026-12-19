// @vitest-environment jsdom
import { createElement } from 'react'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { useRecentThreadShortcut } from './useRecentThreadShortcut'

const open = vi.fn()
let root: ReturnType<typeof createRoot> | undefined
function visit(activeThreadId: string, archived = '', locked = false) {
  root ??= createRoot(document.createElement('div'))
  flushSync(() => root!.render(createElement(Harness, { activeThreadId, archived, locked })))
}
function Harness({ activeThreadId, archived, locked }: { activeThreadId: string; archived: string; locked: boolean }) {
  const threads = ['a', 'b', 'c'].map(id => ({ id, archived: archived === id, title: id, updatedAt: '' }))
  useRecentThreadShortcut({ route: 'chat', runtimeReady: true, activeThreadId, threads }, open, locked)
  return null
}
function press(keys: KeyboardEventInit = {}) {
  const event = new KeyboardEvent('keydown', { key: 'Tab', ctrlKey: true, cancelable: true, ...keys })
  window.dispatchEvent(event)
  return event.defaultPrevented
}
afterEach(() => {
  root?.unmount()
  root = undefined
  open.mockClear()
})

it('toggles the last pair after releasing Control', () => {
  visit('a'); visit('b'); visit('c')
  expect(press()).toBe(true)
  visit('b')
  window.dispatchEvent(new KeyboardEvent('keyup', { key: 'Control' }))
  press()
  expect(open.mock.calls).toEqual([['b'], ['c']])
})
it('keeps the original order while held, reverses with Shift and resets on blur', () => {
  visit('a'); visit('b'); visit('c')
  press(); visit('b'); press(); visit('a'); press({ shiftKey: true }); visit('b')
  window.dispatchEvent(new Event('blur'))
  press()
  expect(open.mock.calls).toEqual([['b'], ['a'], ['b'], ['a']])
})
it('does not consume Tab without a second eligible visit and skips archived threads', () => {
  visit('a')
  expect(press()).toBe(false)
  visit('b'); visit('c', 'b'); press()
  expect(open.mock.calls).toEqual([['a']])
})
it('respects navigation locks, IME, dialogs and other chords', () => {
  visit('a'); visit('b', '', true)
  expect(press()).toBe(false)
  visit('b')
  expect(press({ isComposing: true })).toBe(false)
  expect(press({ ctrlKey: false })).toBe(false)
  expect(press({ altKey: true })).toBe(false)
  const dialog = document.body.appendChild(document.createElement('dialog'))
  dialog.open = true
  expect(press()).toBe(false)
  dialog.remove()
  expect(open).not.toHaveBeenCalled()
})
