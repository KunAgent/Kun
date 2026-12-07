// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ListExitRow } from './ListExitRow'
import {
  LIST_EXIT_CLEANUP_MS,
  mergeListWithExits,
  supportsListExitMotion,
  useListExitMotion,
  type ListExitController,
  type TrackedListExit
} from './use-list-exit-motion'

type Row = { id: string; label: string }

function rows(...ids: string[]): Row[] {
  return ids.map((id) => ({ id, label: `Session ${id}` }))
}

function stubReducedMotion(reduced: boolean): void {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: vi.fn((query: string) => ({
      matches: query === '(prefers-reduced-motion: reduce)' ? reduced : false,
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn()
    }))
  })
}

describe('mergeListWithExits', () => {
  it('re-inserts removed first, middle, and last items at their original slots', () => {
    const tracked: TrackedListExit<Row>[] = [
      { id: 'b', scopeKey: 's', item: { id: 'b', label: 'Session b' }, afterId: 'a', beforeId: 'c', index: 1, phase: 'exiting' }
    ]
    const merged = mergeListWithExits(rows('a', 'c', 'd'), tracked, (r) => r.id)
    expect(merged.map((m) => [m.item.id, m.exiting])).toEqual([
      ['a', false],
      ['b', true],
      ['c', false],
      ['d', false]
    ])

    const firstTracked: TrackedListExit<Row>[] = [
      { id: 'a', scopeKey: 's', item: { id: 'a', label: 'Session a' }, afterId: null, beforeId: 'b', index: 0, phase: 'exiting' }
    ]
    expect(mergeListWithExits(rows('b', 'c'), firstTracked, (r) => r.id).map((m) => [m.item.id, m.exiting])).toEqual([
      ['a', true],
      ['b', false],
      ['c', false]
    ])

    const lastTracked: TrackedListExit<Row>[] = [
      { id: 'c', scopeKey: 's', item: { id: 'c', label: 'Session c' }, afterId: 'b', beforeId: null, index: 2, phase: 'exiting' }
    ]
    expect(mergeListWithExits(rows('a', 'b'), lastTracked, (r) => r.id).map((m) => [m.item.id, m.exiting])).toEqual([
      ['a', false],
      ['b', false],
      ['c', true]
    ])
  })

  it('keeps adjacent multi-deleted items in original visual order regardless of deletion sequence', () => {
    const tracked: TrackedListExit<Row>[] = [
      { id: 'c', scopeKey: 's', item: { id: 'c', label: 'Session c' }, afterId: 'b', beforeId: 'd', index: 2, phase: 'exiting' },
      { id: 'b', scopeKey: 's', item: { id: 'b', label: 'Session b' }, afterId: 'a', beforeId: 'c', index: 1, phase: 'exiting' }
    ]
    const merged = mergeListWithExits(rows('a', 'd'), tracked, (r) => r.id)
    expect(merged.map((m) => [m.item.id, m.exiting])).toEqual([
      ['a', false],
      ['b', true],
      ['c', true],
      ['d', false]
    ])

    // Once 'b' finishes unmounting, 'c' still anchors right before 'd'.
    const afterB = mergeListWithExits(rows('a', 'd'), [tracked[0]!], (r) => r.id)
    expect(afterB.map((m) => [m.item.id, m.exiting])).toEqual([
      ['a', false],
      ['c', true],
      ['d', false]
    ])
  })

  it('never renders a tracked item as exiting if it is still present in liveItems (failure or undo)', () => {
    const tracked: TrackedListExit<Row>[] = [
      { id: 'b', scopeKey: 's', item: { id: 'b', label: 'Session b' }, afterId: 'a', beforeId: 'c', index: 1, phase: 'exiting' }
    ]
    const merged = mergeListWithExits(rows('a', 'b', 'c'), tracked, (r) => r.id)
    expect(merged.map((m) => [m.item.id, m.exiting])).toEqual([
      ['a', false],
      ['b', false],
      ['c', false]
    ])
  })
})

describe('useListExitMotion and ListExitRow', () => {
  let host: HTMLDivElement
  let root: Root
  let controller: ListExitController<Row>

  function Harness({ items, scope = 'main', as = 'div' }: { items: Row[]; scope?: string; as?: 'div' | 'li' }) {
    controller = useListExitMotion<Row>((item) => item.id)
    const rendered = controller.merge(scope, items)
    return createElement(
      as === 'li' ? 'ul' : 'div',
      { className: 'list' },
      rendered.map(({ item, exiting, delayMs }) =>
        createElement(
          ListExitRow,
          { key: item.id, as, exiting, gap: 3, delayMs },
          createElement('div', { 'data-row': item.id }, item.label)
        )
      )
    )
  }

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.useFakeTimers()
    stubReducedMotion(false)
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(() => {
    act(() => root.unmount())
    host.remove()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('holds a row during async confirmation, animates it on commit, and unmounts after cleanup', () => {
    act(() => root.render(createElement(Harness, { items: rows('a', 'b', 'c') })))
    expect(host.querySelectorAll('[data-row]')).toHaveLength(3)
    expect(host.querySelector('[data-exiting="true"]')).toBeNull()

    // Stage hold while dialog confirms, then remove 'b' from live list.
    act(() => {
      controller.hold('b')
    })
    act(() => root.render(createElement(Harness, { items: rows('a', 'c') })))

    // Row 'b' stays pinned in place without starting exit animation yet.
    expect([...host.querySelectorAll('[data-row]')].map((el) => el.getAttribute('data-row'))).toEqual(['a', 'b', 'c'])
    expect(host.querySelector('[data-exiting="true"]')).toBeNull()

    // Commit exit right as dialog closes.
    act(() => {
      controller.commit('b')
    })
    const exitingShell = host.querySelector<HTMLElement>('[data-exiting="true"]')
    expect(exitingShell).not.toBeNull()
    expect(exitingShell?.getAttribute('aria-hidden')).toBe('true')
    expect(exitingShell?.style.getPropertyValue('--kun-exit-gap')).toBe('3px')
    expect(exitingShell?.querySelector('[data-row="b"]')).not.toBeNull()
    expect([...host.querySelectorAll('[data-row]')].map((el) => el.getAttribute('data-row'))).toEqual(['a', 'b', 'c'])

    // Still animating before cleanup timeout.
    act(() => { vi.advanceTimersByTime(LIST_EXIT_CLEANUP_MS - 20) })
    expect(host.querySelector('[data-exiting="true"]')).not.toBeNull()

    // Cleanly removed after collapse settles.
    act(() => { vi.advanceTimersByTime(30) })
    expect(host.querySelector('[data-exiting="true"]')).toBeNull()
    expect([...host.querySelectorAll('[data-row]')].map((el) => el.getAttribute('data-row'))).toEqual(['a', 'c'])
  })

  it('starts exit immediately with begin() and restores cleanly if cancelled', () => {
    act(() => root.render(createElement(Harness, { items: rows('a', 'b') })))

    act(() => {
      controller.begin('a')
    })
    act(() => root.render(createElement(Harness, { items: rows('b') })))
    expect(host.querySelector('[data-exiting="true"] [data-row="a"]')).not.toBeNull()

    // Cancel (e.g. failed optimistic removal or undo) drops the exiting snapshot immediately.
    act(() => {
      controller.cancel('a')
    })
    expect(host.querySelector('[data-exiting="true"]')).toBeNull()
    expect([...host.querySelectorAll('[data-row]')].map((el) => el.getAttribute('data-row'))).toEqual(['b'])
  })

  it('skips exit retention when prefers-reduced-motion is enabled', () => {
    stubReducedMotion(true)
    expect(supportsListExitMotion()).toBe(false)

    act(() => root.render(createElement(Harness, { items: rows('a', 'b') })))
    act(() => {
      controller.begin('a')
    })
    act(() => root.render(createElement(Harness, { items: rows('b') })))

    expect(host.querySelector('[data-exiting="true"]')).toBeNull()
    expect([...host.querySelectorAll('[data-row]')].map((el) => el.getAttribute('data-row'))).toEqual(['b'])
  })

  it('supports semantic li wrappers, patched snapshots, and lead delay before unmount', () => {
    act(() => root.render(createElement(Harness, { items: rows('a', 'b'), as: 'li' })))

    act(() => {
      controller.begin('a', {
        delayMs: 110,
        item: (current) => ({ ...current, label: `${current.label} done` })
      })
    })
    act(() => root.render(createElement(Harness, { items: rows('b'), as: 'li' })))

    const exitingShell = host.querySelector<HTMLElement>('ul > li[data-exiting="true"]')
    expect(exitingShell).not.toBeNull()
    expect(exitingShell?.style.getPropertyValue('--kun-exit-delay')).toBe('110ms')
    expect(exitingShell?.textContent).toContain('Session a done')

    // Still exiting at the base cleanup time because delayMs extends cleanup.
    act(() => { vi.advanceTimersByTime(LIST_EXIT_CLEANUP_MS + 40) })
    expect(host.querySelector('[data-exiting="true"]')).not.toBeNull()

    // Unmounts once base cleanup + lead delay have elapsed.
    act(() => { vi.advanceTimersByTime(80) })
    expect(host.querySelector('[data-exiting="true"]')).toBeNull()
    expect([...host.querySelectorAll('[data-row]')].map((el) => el.getAttribute('data-row'))).toEqual(['b'])
  })
})
