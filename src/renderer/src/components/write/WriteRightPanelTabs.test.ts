/** @vitest-environment jsdom */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WriteRightPanelId } from '../../write/write-right-panel-state'
import { WriteRightPanelTabs } from './WriteRightPanelTabs'

vi.mock('react-i18next', () => {
  const t = (key: string, options?: { title: string }): string =>
    options ? `${key}:${options.title}` : key
  return { useTranslation: () => ({ t }) }
})

let host: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

function mount() {
  const onActivate = vi.fn(), onClose = vi.fn(), onCollapse = vi.fn()
  const ids = ['outline', 'notes', 'review'] as const
  const render = (activeId: WriteRightPanelId, tabs: readonly WriteRightPanelId[] = ids): void => {
    act(() => root.render(createElement(WriteRightPanelTabs, {
      tabs, activeId, idPrefix: ':work:', onActivate, onClose, onCollapse,
      actions: createElement('button', { id: 'action' }, 'Action')
    })))
  }
  render('notes')
  return { render, onActivate, onClose, onCollapse }
}

function tab(id: WriteRightPanelId): HTMLButtonElement {
  return host.querySelector<HTMLButtonElement>(`[role="tab"][id=":work:-tab-${id}"]`)!
}

function keyDown(target: Element, key: string): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
  act(() => { target.dispatchEvent(event) })
  return event
}

function press(id: WriteRightPanelId, key: string): KeyboardEvent {
  tab(id).focus()
  return keyDown(tab(id), key)
}

const trigger = () => host.querySelector<HTMLButtonElement>('[aria-haspopup="menu"]')
const menu = () => document.querySelector<HTMLElement>('[role="menu"]')
const items = () => Array.from(menu()!.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]'))

function mountOverflow() {
  let measure!: () => void
  const observed = new Set<Element>()
  vi.stubGlobal('ResizeObserver', class {
    constructor(private callback: () => void) {}
    observe(node: Element): void {
      observed.add(node)
      if (node.getAttribute('role') === 'tablist') measure = this.callback
    }
    disconnect(): void {}
  })
  const panel = mount()
  const list = host.querySelector<HTMLElement>('[role="tablist"]')!
  list.parentElement!.style.columnGap = '4px'
  // jsdom does not lay out flex siblings. Reserve the trigger + gap only when mounted.
  const size = { available: 180, content: 250 }
  Object.defineProperties(list, {
    clientWidth: { get: () => size.available - (trigger() ? 32 : 0) },
    scrollWidth: { get: () => Math.max(size.content, list.clientWidth) }
  })
  const resize = () => act(() => measure())
  resize()
  Object.defineProperty(trigger()!, 'offsetWidth', { value: 28 })
  return { ...panel, list, observed, resize, size }
}

describe('WriteRightPanelTabs', () => {
  it('preserves the host prefix and exposes only the selected tab in the tab sequence', () => {
    const { onActivate, render } = mount()
    const list = host.querySelector('[role="tablist"]')!
    expect(list.getAttribute('aria-label')).toBe('rightPanelTabs')
    expect(Array.from(list.querySelectorAll('button[role="tab"]'), (button) => [
      button.id, button.getAttribute('aria-controls'), button.getAttribute('aria-selected'),
      button.getAttribute('tabindex'), button.textContent
    ])).toEqual([
      [':work:-tab-outline', ':work:-panel-outline', 'false', '-1', 'workRailOutline'],
      [':work:-tab-notes', ':work:-panel-notes', 'true', '0', 'workRailNotes'],
      [':work:-tab-review', ':work:-panel-review', 'false', '-1', 'workRailReview']
    ])
    act(() => tab('review').click())
    expect(onActivate).toHaveBeenCalledWith('review')
    expect(tab('notes').tabIndex).toBe(0)
    render('review')
    expect(tab('review').tabIndex).toBe(0)
    expect(tab('notes').tabIndex).toBe(-1)
  })

  it('keeps actions immediately before collapse outside the scrolling tabs, without an add button', () => {
    const { onCollapse, onClose } = mount()
    const list = host.querySelector('[role="tablist"]')!
    expect(list.querySelectorAll('button')).toHaveLength(6)
    const action = host.querySelector('#action')!
    expect(list.nextElementSibling).toBe(action)
    const collapse = action.nextElementSibling as HTMLButtonElement
    expect(collapse.getAttribute('aria-label')).toBe('rightPanelCollapse')
    act(() => collapse.click())
    expect(onCollapse).toHaveBeenCalledOnce()
    expect(onClose).not.toHaveBeenCalled()
  })

  it.each([
    ['outline', 'ArrowLeft', 'review'], ['review', 'ArrowRight', 'outline'],
    ['notes', 'ArrowLeft', 'outline'], ['notes', 'ArrowRight', 'review'],
    ['notes', 'Home', 'outline'], ['notes', 'End', 'review']
  ] as const)('moves from %s via %s to %s', (from, key, to) => {
    const { render, onActivate } = mount()
    render(from)
    expect(press(from, key).defaultPrevented).toBe(true)
    expect(onActivate).toHaveBeenCalledWith(to)
    expect(document.activeElement).toBe(tab(to))
  })

  it('leaves unrelated keys alone and focuses the host-selected successor after Delete', () => {
    const { render, onClose, onCollapse, onActivate } = mount()
    expect(press('notes', 'Escape').defaultPrevented).toBe(false)
    expect(press('notes', 'Delete').defaultPrevented).toBe(true)
    expect(onClose.mock.calls).toEqual([['notes']])
    render('outline', ['outline', 'review'])
    expect(document.activeElement).toBe(tab('outline'))
    expect(onActivate).not.toHaveBeenCalled()
    expect(onCollapse).not.toHaveBeenCalled()
  })

  it('closes just the clicked inactive tab and restores focus to the active one', () => {
    const { render, onClose, onActivate, onCollapse } = mount()
    const close = host.querySelector<HTMLButtonElement>('[aria-label="rightPanelCloseTab:workRailReview"]')!
    close.focus()
    act(() => close.click())
    expect(onClose.mock.calls).toEqual([['review']])
    expect(onActivate).not.toHaveBeenCalled()
    expect(onCollapse).not.toHaveBeenCalled()
    render('notes', ['outline', 'notes'])
    expect(document.activeElement).toBe(tab('notes'))
  })

  it('observes label widths and removes the trigger as soon as the chips fit without it', () => {
    const { list, size, resize, observed } = mountOverflow()
    expect(observed.has(tab('review').parentElement!)).toBe(true)
    expect(list.nextElementSibling).toBe(trigger())
    expect(trigger()!.nextElementSibling).toBe(host.querySelector('#action'))
    expect(list.hasAttribute('data-work-tabs-fade')).toBe(true)
    list.scrollLeft = list.scrollWidth - list.clientWidth
    list.dispatchEvent(new Event('scroll'))
    expect(list.hasAttribute('data-work-tabs-fade')).toBe(false)
    size.available = 249
    resize()
    expect(trigger()).not.toBeNull()
    act(() => trigger()!.click())
    size.content = 249
    resize()
    expect(trigger()).toBeNull()
    expect(menu()).toBeNull()
    expect(document.activeElement).toBe(tab('notes'))
    resize()
    expect(trigger()).toBeNull()
  })

  it('shows all titles and the selected tab, then switches from the menu', () => {
    const { onActivate, onClose } = mountOverflow()
    act(() => trigger()!.click())
    expect(menu()!.id).toBe(trigger()!.getAttribute('aria-controls'))
    expect(menu()!.firstElementChild!.textContent).toBe('workOpenTabs3')
    expect(items().map((item) => [item.textContent, item.getAttribute('aria-checked')])).toEqual([
      ['workRailOutline', 'false'], ['workRailNotes', 'true'], ['workRailReview', 'false']
    ])
    expect(document.activeElement).toBe(items()[1])
    act(() => items()[2].click())
    expect(onActivate.mock.calls).toEqual([['review']])
    expect(onClose).not.toHaveBeenCalled()
    expect(menu()).toBeNull()
    expect(document.activeElement).toBe(trigger())
  })

  it('closes one tab at a time by pointer or Delete and restores focus when overflow ends', () => {
    const { render, size, onActivate, onClose, onCollapse } = mountOverflow()
    act(() => trigger()!.click())
    const close = menu()!.querySelector<HTMLButtonElement>('[aria-label="rightPanelCloseTab:workRailReview"]')!
    act(() => { close.focus(); close.click() })
    expect(onClose.mock.calls).toEqual([['review']])
    render('notes', ['outline', 'notes'])
    expect(items()).toHaveLength(2)
    expect(document.activeElement).toBe(items()[1])
    expect(keyDown(document.activeElement!, 'Delete').defaultPrevented).toBe(true)
    expect(onClose.mock.calls).toEqual([['review'], ['notes']])
    size.content = 100
    render('outline', ['outline'])
    expect(trigger()).toBeNull()
    expect(menu()).toBeNull()
    expect(document.activeElement).toBe(tab('outline'))
    expect(onActivate).not.toHaveBeenCalled()
    expect(onCollapse).not.toHaveBeenCalled()
  })

  it('moves keyboard focus, consumes Escape before the panel, and dismisses on outside pointerdown', () => {
    const { onCollapse } = mountOverflow()
    const panelKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) onCollapse()
    }
    window.addEventListener('keydown', panelKey)
    try {
      keyDown(trigger()!, 'ArrowDown')
      keyDown(document.activeElement!, 'End')
      expect(document.activeElement).toBe(items()[2])
      keyDown(document.activeElement!, 'ArrowDown')
      expect(document.activeElement).toBe(items()[0])
      keyDown(document.activeElement!, 'ArrowRight')
      expect(document.activeElement!.getAttribute('aria-label')).toBe('rightPanelCloseTab:workRailOutline')
      keyDown(document.activeElement!, 'ArrowLeft')
      expect(document.activeElement).toBe(items()[0])
      expect(keyDown(document.activeElement!, 'Escape').defaultPrevented).toBe(true)
      expect(menu()).toBeNull()
      expect(document.activeElement).toBe(trigger())
      expect(onCollapse).not.toHaveBeenCalled()
      act(() => trigger()!.click())
      act(() => { host.querySelector('#action')!.dispatchEvent(new Event('pointerdown', { bubbles: true })) })
      expect(menu()).toBeNull()
    } finally {
      window.removeEventListener('keydown', panelKey)
    }
  })

  it('reveals the whole active chip on selection and narrowing, ignoring stale resize callbacks', () => {
    let resize!: () => void
    const observe = vi.fn(), disconnect = vi.fn()
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback: () => void) { resize = callback }
      observe = observe
      disconnect = disconnect
    })
    const { render } = mount()
    const list = host.querySelector('[role="tablist"]')!
    expect(observe).toHaveBeenCalledWith(list)
    Object.defineProperty(list, 'clientWidth', { configurable: true, value: 320 })
    const scroll = vi.fn()
    tab('review').parentElement!.scrollIntoView = scroll
    render('review')
    expect(disconnect).toHaveBeenCalled()
    expect(scroll).toHaveBeenCalledWith({ block: 'nearest', inline: 'nearest' })
    Object.defineProperty(list, 'clientWidth', { value: 80 })
    resize()
    expect(scroll).toHaveBeenCalledTimes(2)
    const stale = resize
    render('review', [])
    stale()
    expect(scroll).toHaveBeenCalledTimes(2)
    expect(host.querySelector('[role="tab"]')).toBeNull()
  })
})
