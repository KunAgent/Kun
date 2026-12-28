// @vitest-environment jsdom
import { act, createElement, type ComponentProps } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createDefaultShape, createHtmlFrameShape } from '../../../../design/canvas/canvas-types'
import type { Board } from './board-navigation'
import { BoardComparison } from './BoardComparison'

vi.mock('react-i18next', async importOriginal => ({ ...await importOriginal<typeof import('react-i18next')>(), useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('./BoardPreview', () => ({
  BoardPreview: ({ mode, workspaceRoot, board }: { mode: string; workspaceRoot: string; board: Board }) =>
    createElement('span', { 'data-preview': mode, 'data-root': workspaceRoot }, board.shape.id)
}))

function board(title: string, width: number, height: number): Board {
  return { shape: { ...createDefaultShape('frame', 0, 0), id: title, width, height }, title, status: 'active' }
}

let host: HTMLDivElement
let root: Root
let props: ComponentProps<typeof BoardComparison>
let resize: () => void
const find = (selector: string) => host.querySelector<HTMLElement>(selector)!
const click = (selector: string) => act(() => find(selector).click())
function key(target: Element, key: string, extra?: KeyboardEventInit): boolean {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...extra })
  act(() => { target.dispatchEvent(event) })
  return event.defaultPrevented
}
function render(changes: Partial<typeof props> = {}): void {
  props = { ...props, ...changes }
  act(() => root.render(createElement(BoardComparison, props)))
}
function measure(width: number): void {
  Object.defineProperty(find('.bn-pair'), 'clientWidth', { configurable: true, value: width })
  for (const el of host.querySelectorAll<HTMLElement>('.bnc-scroll')) {
    const art = () => el.querySelector<HTMLElement>('.bnc-art')?.style
    Object.defineProperties(el, {
      clientWidth: { configurable: true, value: 432 }, clientHeight: { configurable: true, value: 332 },
      scrollWidth: { configurable: true, get: () => Math.max(432, parseFloat(art()?.width ?? '0')) },
      scrollHeight: { configurable: true, get: () => Math.max(332, parseFloat(art()?.height ?? '0')) }
    })
  }
  act(() => resize())
}
function change(side: string, status: string): void {
  const select = find(`[data-side=${side}] select`) as HTMLSelectElement
  act(() => {
    select.value = status
    select.dispatchEvent(new Event('change', { bubbles: true }))
  })
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: () => void) { resize = callback }
    observe() {}
    disconnect() {}
  })
  host = document.createElement('div')
  host.className = 'bn-surface'
  host.dataset.comparing = 'true'
  host.tabIndex = -1
  document.body.append(host)
  host.focus()
  root = createRoot(host)
  props = {
    a: board('Base', 800, 600), b: board('Draft', 1200, 1000), workspaceRoot: '/test-workspace',
    onAccept: vi.fn(), onInspect: vi.fn(), onDecide: vi.fn(), onClose: vi.fn()
  }
  render()
  measure(1100)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

describe('BoardComparison', () => {
  it('keeps slot identity and routes explicit accept, inspect and status to the displayed boards', () => {
    expect(Array.from(host.querySelectorAll('.bn-pair .bn-card .bn-caption strong'), el => el.textContent)).toEqual(['Base', 'Draft'])
    expect(find('[data-preview=before]').dataset.root).toBe(props.workspaceRoot)
    const preview = find('[data-preview=after]')
    render({ b: board('Next', 1000, 600) })
    expect(find('[data-preview=after]')).toBe(preview)
    expect(preview.textContent).toBe('Next')
    for (const side of ['A', 'B']) {
      click(`[data-side=${side}] .bnc-accept`)
      click(`[data-side=${side}] .bnc-inspect`)
      change(side, 'archived')
    }
    expect(props.onAccept).toHaveBeenNthCalledWith(1, props.a)
    expect(props.onAccept).toHaveBeenNthCalledWith(2, props.b)
    expect(props.onInspect).toHaveBeenNthCalledWith(1, props.a)
    expect(props.onInspect).toHaveBeenNthCalledWith(2, props.b)
    expect(props.onDecide).toHaveBeenNthCalledWith(1, props.a, 'archived')
    expect(props.onDecide).toHaveBeenNthCalledWith(2, props.b, 'archived')
    expect(props.onClose).not.toHaveBeenCalled()
  })

  it('blocks both writes on locked and missing boards while allowing inspection', () => {
    render({ a: { ...props.a, shape: { ...props.a.shape, locked: true } }, b: { ...props.b, missing: true, path: 'other.html' } })
    expect(host.querySelectorAll('select:disabled,.bnc-accept:disabled')).toHaveLength(4)
    expect(find('[data-preview=before]')).toBeTruthy()
    expect(find('[data-preview=after]')).toBeNull()
    for (const side of ['A', 'B']) {
      click(`[data-side=${side}] .bnc-accept`)
      change(side, 'accepted')
      click(`[data-side=${side}] .bnc-inspect`)
    }
    expect(props.onAccept).not.toHaveBeenCalled()
    expect(props.onDecide).not.toHaveBeenCalled()
    expect(props.onInspect).toHaveBeenCalledTimes(2)
    render({ b: { ...props.b, shape: createHtmlFrameShape('Draft', 0, 0, 'screen', 'mobile', 'v2'), missing: undefined } })
    expect(find('[data-side=B] select:disabled')).toBeTruthy()
  })

  it('fits each board, then applies one actual or stepped scale to both previews', () => {
    const a = find('[data-side=A] .bnc-art')
    const b = find('[data-side=B] .bnc-art')
    expect(a.style.width).toBe('400px')
    expect(b.style.height).toBe('300px')
    click('[aria-keyshortcuts="1"]')
    expect([a.style.width, b.style.height]).toEqual(['800px', '1000px'])
    click('[aria-label=canvasNavCompareIn]')
    expect([a.style.width, b.style.height]).toEqual(['1000px', '1250px'])
    key(host, '-')
    expect(a.style.width).toBe('800px')
    key(host, '0')
    expect(a.style.width).toBe('400px')
  })

  it('syncs proportional scroll in both directions, ignores echoes and restores after a candidate change', () => {
    key(host, '1')
    const a = find('[data-side=A] .bnc-scroll')
    const b = find('[data-side=B] .bnc-scroll')
    const scroll = (el: HTMLElement) => act(() => { el.dispatchEvent(new Event('scroll')) })
    a.scrollTop = 134
    a.scrollLeft = 92
    scroll(a)
    expect([b.scrollTop, b.scrollLeft]).toEqual([334, 192])
    scroll(b)
    render({ b: board('Longer', 1200, 2332) })
    expect(b.scrollTop).toBe(1000)
    b.scrollTop = 500
    scroll(b)
    expect(a.scrollTop).toBe(67)
    click('[aria-label=canvasNavCompareSync]')
    a.scrollTop = 134
    scroll(a)
    expect(b.scrollTop).toBe(500)
    click('[aria-label=canvasNavCompareSync]')
    expect(b.scrollTop).toBe(1000)
    key(host, '0')
    key(host, '1')
    expect(b.scrollTop).toBe(1000)
  })

  it('recovers progress after a missing version is replaced by artwork of the same size', () => {
    key(host, '1')
    const pane = find('[data-side=B] .bnc-scroll')
    pane.scrollTop = 334
    act(() => { pane.dispatchEvent(new Event('scroll')) })
    render({ b: { ...props.b, missing: true } })
    expect(pane.scrollTop).toBe(0)
    render({ b: board('Recovered', 1200, 1000) })
    expect(pane.scrollTop).toBe(334)
  })

  it('scopes shortcuts to comparison focus, leaves editor and navigation keys alone and exits detail first', () => {
    expect(document.activeElement).toBe(host)
    for (const keyName of ['ArrowLeft', 'ArrowRight', 'c']) expect(key(host, keyName)).toBe(false)
    expect(key(document.body, 'a')).toBe(false)
    expect(key(host, 'a', { ctrlKey: true })).toBe(false)
    expect(key(host, 'b', { isComposing: true })).toBe(false)
    expect(key(find('select'), 'a')).toBe(false)
    expect(key(host, 'a')).toBe(true)
    expect(find('[data-side=B]').hasAttribute('inert')).toBe(true)
    expect(key(document.activeElement!, 'b')).toBe(true)
    expect(find('[data-side=A]').hasAttribute('inert')).toBe(true)
    key(document.activeElement!, 'Escape')
    expect(find('.bn-pair').dataset.single).toBe('false')
    expect(props.onClose).not.toHaveBeenCalled()
    key(host, 'Escape')
    expect(props.onClose).toHaveBeenCalledTimes(1)
  })

  it('defaults to candidate only on narrow surfaces and switches without remounting', () => {
    const a = find('[data-preview=before]')
    measure(350)
    expect(find('[data-side=A]').getAttribute('aria-hidden')).toBe('true')
    expect(find('[data-view=B]').getAttribute('aria-pressed')).toBe('true')
    expect(find('.bnc-expand')).toBeNull()
    click('[data-view=A]')
    expect(find('[data-preview=before]')).toBe(a)
    expect(find('[data-side=B]').getAttribute('aria-hidden')).toBe('true')
    key(host, 'Escape')
    expect(props.onClose).toHaveBeenCalledOnce()
  })
})
