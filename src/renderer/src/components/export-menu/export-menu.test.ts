// @vitest-environment jsdom
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ExportMenu, ExportMenuItem } from './index'
import { approachingPanel } from './placement'

let host: HTMLDivElement
let root: Root
const dismiss = vi.fn()
const find = (selector: string) => host.querySelector<HTMLElement>(selector)!
const group = (id: string) => find(`[data-group="${id}"]`)
const panel = () => find('[role=menu] [role=menu]:not([hidden])')
function move(el: HTMLElement, clientX: number, clientY: number) {
  act(() => { el.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX, clientY })) })
}
function key(key: string) {
  act(() => { document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key })) })
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.useFakeTimers()
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  dismiss.mockClear()
  act(() => root.render(h('div', null, h('button', { id: 'trigger' }), h(ExportMenu, {
    label: 'Menu', initialGroup: 'export', onDismiss: dismiss,
    groups: ['export', 'copy'].map(id => ({
      id, label: id, icon: null,
      content: ['pdf', 'disabled', 'png'].map(label => h(ExportMenuItem, {
        key: label, disabled: label === 'disabled', children: label
      }))
    })),
    afterGroups: h(ExportMenuItem, { children: 'plain', id: 'plain' })
  }))))
  vi.spyOn(panel(), 'getBoundingClientRect').mockReturnValue(new DOMRect(100, 100, 200, 210))
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('export menu intent', () => {
  it('protects diagonal travel over another group and a plain row; entering the panel cancels switching', () => {
    move(group('export'), 450, 125)
    move(group('copy'), 395, 160)
    move(find('#plain'), 344, 205)
    expect(panel().ariaLabel).toBe('export')
    move(panel(), 290, 230)
    act(() => vi.advanceTimersByTime(250))
    expect(panel().ariaLabel).toBe('export')
  })
  it('keeps a slow diagonal path across the row boundary even for one-pixel steps', () => {
    move(group('export'), 450, 144)
    for (let delta = 1; delta <= 30; delta++) {
      move(group('copy'), 450 - delta, 144 + delta)
      act(() => vi.advanceTimersByTime(16))
    }
    expect(panel().ariaLabel).toBe('export')
  })
  it('waits for a pause only on a protected path', () => {
    move(group('export'), 450, 125)
    move(group('copy'), 395, 160)
    act(() => vi.advanceTimersByTime(179))
    expect(panel().ariaLabel).toBe('export')
    act(() => vi.advanceTimersByTime(1))
    expect(panel().ariaLabel).toBe('copy')
  })
  it('switches immediately on straight motion and clicks, even with a pending timer', () => {
    move(group('export'), 450, 125)
    move(group('copy'), 450, 160)
    expect(panel().ariaLabel).toBe('copy')
    act(() => group('export').click())
    move(group('export'), 450, 125)
    move(group('copy'), 395, 160)
    act(() => group('copy').click())
    expect(panel().ariaLabel).toBe('copy')
    act(() => group('export').click())
    act(() => vi.advanceTimersByTime(200))
    expect(panel().ariaLabel).toBe('export')
  })
  it('cancels a pending switch when the pointer leaves the root', () => {
    move(group('export'), 450, 125)
    move(group('copy'), 395, 160)
    act(() => {
      group('copy').dispatchEvent(new MouseEvent('pointerout', { bubbles: true, relatedTarget: document.body }))
      vi.advanceTimersByTime(200)
    })
    expect(panel().ariaLabel).toBe('export')
  })
  it.each(['left', 'right'])('uses the visible %s flyout direction to enter and return', side => {
    find('[role=menu]').dataset.side = side
    const enter = side === 'left' ? 'ArrowLeft' : 'ArrowRight'
    const back = side === 'left' ? 'ArrowRight' : 'ArrowLeft'
    key(back)
    expect(document.activeElement).toBe(group('export'))
    key(enter)
    expect(document.activeElement?.textContent).toBe('pdf')
    key(back)
    expect(document.activeElement).toBe(group('export'))
    expect(panel()).toBeNull()
  })
  it('mirrors protection for a right-side panel and rejects reversals', () => {
    const right = new DOMRect(500, 100, 200, 210)
    expect(approachingPanel({ x: 350, y: 125 }, 370, { x: 405, y: 160 }, right)).toBe(true)
    expect(approachingPanel({ x: 350, y: 125 }, 415, { x: 405, y: 160 }, right)).toBe(false)
  })
  it('supports entering a group, skipping disabled actions, returning and dismissing without canvas shortcuts', () => {
    const outside = vi.fn()
    window.addEventListener('keydown', outside)
    try {
      expect(document.activeElement).toBe(group('export'))
      key('ArrowDown')
      expect(document.activeElement).toBe(group('copy'))
      key('Enter')
      expect(document.activeElement?.textContent).toBe('pdf')
      key('ArrowDown')
      expect(document.activeElement?.textContent).toBe('png')
      key('Escape')
      expect(document.activeElement).toBe(group('copy'))
      expect(dismiss).not.toHaveBeenCalled()
      key('Escape')
      expect(dismiss).toHaveBeenCalledOnce()
      expect(document.activeElement).toBe(find('#trigger'))
      expect(outside).not.toHaveBeenCalled()
    } finally {
      window.removeEventListener('keydown', outside)
    }
  })
})
