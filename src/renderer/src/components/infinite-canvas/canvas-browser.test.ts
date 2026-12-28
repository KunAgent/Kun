// @vitest-environment jsdom
import { act, createElement, useState } from 'react'
import { CANVAS_PARTITION } from '@shared/canvas-browser'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEV_PREVIEW_PARTITION } from '@shared/dev-preview-capture'
import { CanvasBrowser } from './CanvasBrowser'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } })
}))

let host: HTMLDivElement
let renderer: Root
const onNavigate = vi.fn()
function render(url?: string, active = true, root = '/a'): void {
  act(() => renderer.render(createElement(CanvasBrowser, { id: 'card', root, active, url, onNavigate })))
}
function emit(view: Element, name: string, fields = {}): void {
  act(() => { view.dispatchEvent(Object.assign(new Event(name), fields)) })
}
function click(selector: string): void {
  act(() => host.querySelector<HTMLButtonElement>(selector)!.click())
}
function edit(value: string, selector = 'input'): HTMLInputElement {
  const input = host.querySelector<HTMLInputElement>(selector)!
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
  act(() => { input.dispatchEvent(new Event('input', { bubbles: true })) })
  return input
}
function enter(value: string): void {
  const input = edit(value)
  act(() => { input.form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })) })
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('kunGui', { openExternal: vi.fn() })
  vi.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 Electron/42')
  host = document.createElement('div')
  document.body.append(host)
  renderer = createRoot(host)
})

afterEach(() => {
  act(() => renderer.unmount())
  host.remove()
  onNavigate.mockReset()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('CanvasBrowser', () => {
  it('normalizes local previews and only navigates to allowed web addresses', () => {
    render('file:///tmp/test.html')
    expect(host.querySelector('webview')).toBeNull()
    enter('localhost:5173/docs')
    const view = host.querySelector('webview')!
    expect(view.getAttribute('src')).toBe('http://localhost:5173/docs')
    expect(view.getAttribute('partition')).toBe(DEV_PREVIEW_PARTITION)
    expect(view.matches('[allowpopups],[disablewebsecurity],[preload],[nodeintegration]')).toBe(false)
    expect(view.getAttribute('webpreferences')).toContain('sandbox=yes')
    for (const invalid of ['file:///etc', 'javascript:1', 'data:text/html,X', 'http://metadata.google.internal', 'https://u:p@example.org']) {
      enter(invalid)
      expect(host.querySelector('[role=alert]')).not.toBeNull()
      expect(view.getAttribute('src')).toBe('http://localhost:5173/docs')
    }
    expect(onNavigate).toHaveBeenCalledTimes(1)
    enter('https://example.org')
    expect(view.getAttribute('src')).toBe('https://example.org/')
    expect(host.querySelector('webview')).toBe(view)
  })

  it('ignores iframe events, preserves native history and does not reload prop echoes', () => {
    render('5173')
    const url = 'https://example.org/path'
    const view = Object.assign(host.querySelector('webview')!, {
      canGoBack: () => true, canGoForward: () => true, getURL: () => url,
      goBack: vi.fn(), goForward: vi.fn(), reloadIgnoringCache: vi.fn()
    })
    emit(view, 'did-navigate-in-page', { isMainFrame: false, url })
    expect(onNavigate).not.toHaveBeenCalled()
    emit(view, 'did-navigate', { url })
    emit(view, 'page-title-updated', { title: 'Example' })
    expect(onNavigate).toHaveBeenLastCalledWith(url, 'Example')
    const set = vi.spyOn(view, 'setAttribute')
    render(url)
    expect(set).not.toHaveBeenCalledWith('src', url)
    expect(view.reloadIgnoringCache).not.toHaveBeenCalled()
    click('[title=browserBack]')
    click('[title=browserForward]')
    click('[title=browserReload]')
    expect(view.goBack).toHaveBeenCalledOnce()
    expect(view.goForward).toHaveBeenCalledOnce()
    expect(view.reloadIgnoringCache).toHaveBeenCalledOnce()
  })

  it('keeps a draft while the guest navigates and retries the last allowed destination', () => {
    render('5173')
    const view = host.querySelector('webview')!
    const input = edit('https://pending.example')
    const url = 'http://localhost:5173/#page'
    emit(view, 'did-navigate-in-page', { isMainFrame: true, url })
    expect(input.value).toBe('https://pending.example')
    act(() => { input.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Escape' })) })
    expect(input.value).toBe(url)
    emit(view, 'did-navigate', { url: 'http://169.254.169.254/' })
    expect(host.querySelector('webview')).toBeNull()
    expect(onNavigate).toHaveBeenCalledOnce()
    click('[role=alert] button')
    expect(host.querySelector('webview')?.getAttribute('src')).toBe(url)
  })

  it('keeps hidden guests mounted, buffers navigation, and resets on directory replacement', () => {
    render('5173')
    const view = host.querySelector('webview')!
    render('5173', false)
    expect(host.querySelector('[inert] webview')).toBe(view)
    emit(view, 'did-navigate', { url: 'https://example.org/' })
    expect(onNavigate).not.toHaveBeenCalled()
    render('5173')
    expect(host.querySelector('webview')).toBe(view)
    expect(onNavigate).toHaveBeenLastCalledWith('https://example.org/', undefined)
    render('4173', true, '/b')
    expect(host.querySelector('webview')).not.toBe(view)
    emit(view, 'did-navigate', { url: 'https://stale.example.org/' })
    expect(onNavigate).toHaveBeenCalledOnce()
  })

  it('keeps viewport, failures and guest restart local to one instance', () => {
    act(() => renderer.render(['5173', '4173'].map(url => createElement(CanvasBrowser, {
      id: url, key: url, active: true, root: '/a', url, onNavigate
    }))))
    const [a, b] = host.querySelectorAll('webview')
    Object.defineProperty(host.querySelector('.canvas-browser-stage'), 'clientWidth', { value: 300 })
    click('[aria-pressed]')
    expect(a.parentElement!.style.width).toBe('375px')
    expect(a.parentElement!.style.transform).toBe('scale(0.8)')
    expect(b.parentElement!.style.width).toBe('')
    click('[aria-pressed]')
    expect(a.parentElement!.style.width).toBe('')
    emit(a, 'did-fail-load', { errorCode: -3, isMainFrame: true })
    emit(a, 'did-fail-load', { errorCode: -102, isMainFrame: false })
    expect(host.querySelector('[role=alert]')).toBeNull()
    emit(a, 'did-fail-load', { errorCode: -102, errorDescription: 'ERR_CONNECTION_REFUSED', isMainFrame: true })
    expect(host.querySelector('[role=alert]')?.textContent).toContain('ERR_CONNECTION_REFUSED')
    emit(a, 'render-process-gone')
    click('[role=alert] button')
    expect(host.querySelector('webview')).not.toBe(a)
    expect(host.querySelectorAll('webview')[1]).toBe(b)
  })

  it('publishes only the selected page, including blank tabs, without reloading on parent echoes', () => {
    function Card() {
      const [url, setUrl] = useState('https://one.example/')
      return createElement(CanvasBrowser, { id: 'card', root: '/a', url, active: true,
        onNavigate: (value, title) => { onNavigate(value, title); setUrl(value) } })
    }
    act(() => renderer.render(createElement(Card)))
    const url = 'https://one.example/redirect'
    const first = Object.assign(host.querySelector('webview')!, { getURL: () => url })
    const set = vi.spyOn(first, 'setAttribute')
    click('[title="New tab"]')
    expect(onNavigate).toHaveBeenLastCalledWith('', undefined)
    expect(host.querySelector('input')!.value).toBe('')
    expect(host.querySelector('[inert] webview')).toBe(first)
    enter('https://two.example')
    const second = host.querySelectorAll('webview')[1]
    expect(second.getAttribute('src')).toBe('https://two.example/')
    onNavigate.mockClear()
    emit(first, 'did-navigate', { url })
    emit(first, 'page-title-updated', { title: 'Redirected' })
    expect(onNavigate).not.toHaveBeenCalled()
    expect(host.querySelector('[role=tab]')!.textContent).toBe('Redirected')
    click('[role=tab]')
    expect(onNavigate).toHaveBeenCalledExactlyOnceWith(url, 'Redirected')
    expect(host.querySelector('input')!.value).toBe(url)
    expect(set).not.toHaveBeenCalledWith('src', expect.anything())
    click('[title="Close tab"]')
    expect(onNavigate).toHaveBeenLastCalledWith('https://two.example/', undefined)
    expect(host.querySelector('webview')).toBe(second)
    emit(first, 'did-navigate', { url: 'https://gone.example/' })
    expect(onNavigate).toHaveBeenCalledTimes(2)
  })

  it('reorders only the strip, cancels safely and splits validated URLs outside the card', () => {
    const onSplit = vi.fn()
    act(() => renderer.render(createElement(CanvasBrowser, { id: 'card', root: '/a', active: true,
      url: 'https://one.example/', onNavigate, onSplit })))
    click('[title="New tab"]')
    enter('javascript:bad')
    click('[title="Move to new window"]')
    expect(onSplit).not.toHaveBeenCalled()
    enter('https://two.example')
    const [a, b] = host.querySelectorAll('webview')
    const panes = host.querySelectorAll('.canvas-browser-pane')
    const tab = host.querySelector('[role=tab]')!
    vi.spyOn(host.querySelector('.canvas-browser')!, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 300, 200))
    host.querySelectorAll('.canvas-browser-tab').forEach((el, i) => {
      vi.spyOn(el, 'getBoundingClientRect').mockReturnValue(new DOMRect(i * 100, 0, 100, 25))
    })
    const pointer = (type: string, clientX: number): void => {
      act(() => { tab.dispatchEvent(Object.assign(new MouseEvent(type, { bubbles: true, clientX, clientY: 12 }), { pointerId: 1 })) })
    }
    pointer('pointerdown', 20); pointer('pointermove', 150); pointer('pointerup', 150)
    expect(host.querySelectorAll('[role=tab]')[1]).toBe(tab)
    expect(host.querySelectorAll('.canvas-browser-pane')[0]).toBe(panes[0])
    expect(host.querySelectorAll('webview')[0]).toBe(a)
    pointer('pointerdown', 150); pointer('pointermove', 400); pointer('pointercancel', 400)
    expect(onSplit).not.toHaveBeenCalled()
    onNavigate.mockClear()
    pointer('pointerdown', 150); pointer('pointerup', 400)
    expect(onSplit).toHaveBeenCalledExactlyOnceWith('https://one.example/')
    expect(onNavigate).not.toHaveBeenCalled()
    expect(host.querySelector('webview')).toBe(b)
    edit('https://draft.example')
    click('[title="Move to new window"]')
    expect(onSplit).toHaveBeenLastCalledWith('https://two.example/')
    expect(host.querySelector('webview')).toBeNull()
    expect(host.querySelectorAll('[role=tab]')).toHaveLength(1)
    expect(onNavigate).toHaveBeenLastCalledWith('', undefined)
  })

  it('restores the remaining page when a split immediately hides the source window', () => {
    let resume: () => void
    function Card() {
      const [active, show] = useState(true)
      resume = () => show(true)
      const [url, setUrl] = useState('https://one.example/')
      return createElement(CanvasBrowser, { id: 'card', root: '/a', active, url,
        onSplit: () => show(false), onNavigate: (value, title) => { onNavigate(value, title); setUrl(value) } })
    }
    act(() => renderer.render(createElement(Card)))
    const guest = host.querySelector('webview')!
    click('[title="New tab"]'); enter('https://two.example/')
    onNavigate.mockClear()
    click('[title="Move to new window"]')
    expect(host.querySelector('.canvas-browser[inert] webview')).toBe(guest)
    expect(onNavigate).not.toHaveBeenCalled()
    // Re-enable the existing card, without replacing its browser session.
    act(() => resume())
    expect(guest.getAttribute('src')).toBe('https://one.example/')
    expect(onNavigate).toHaveBeenCalledExactlyOnceWith('https://one.example/', undefined)
  })

  it('zooms each same-origin guest independently without using origin-wide native zoom', () => {
    act(() => renderer.render(['a', 'b'].map(id => createElement(CanvasBrowser, {
      id, key: id, active: true, root: '/a', url: '5173', onNavigate
    }))))
    const [a, b] = host.querySelectorAll('webview')
    const native = vi.fn()
    Object.assign(a, { setZoomFactor: native, setZoomLevel: native })
    click('[title="Zoom in"]')
    expect(a.parentElement!.style.transform).toBe('scale(1.1)')
    expect(parseFloat(a.parentElement!.style.width)).toBeCloseTo(100 / 1.1)
    expect(b.parentElement!.style.transform).toBe('')
    click('[title="New tab"]'); enter('5173'); click('[title="Zoom out"]')
    expect(host.querySelectorAll('webview')[1].parentElement!.style.transform).toBe('scale(0.9)')
    click('[role=tab]')
    expect(host.querySelector('[title="Reset zoom"]')!.textContent).toBe('110%')
    click('[title="Reset zoom"]')
    expect(a.parentElement!.style.transform).toBe('')
    expect(native).not.toHaveBeenCalled()
  })

  it('finds only in the current guest, ignores stale counts and clears on switch, escape and navigation', () => {
    render('5173')
    let request = 0
    const view = Object.assign(host.querySelector('webview')!, {
      findInPage: vi.fn(() => ++request), stopFindInPage: vi.fn()
    })
    const find = '[role=search] input'
    click('[title="Find in page"]')
    const input = edit('needle', find)
    expect(view.findInPage).toHaveBeenCalledWith('needle', { forward: true, findNext: true })
    click('[title="Next match"]')
    expect(view.findInPage).toHaveBeenLastCalledWith('needle', { forward: true, findNext: false })
    act(() => { input.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Enter', shiftKey: true })) })
    expect(view.findInPage).toHaveBeenLastCalledWith('needle', { forward: false, findNext: false })
    emit(view, 'found-in-page', { result: { requestId: 3, activeMatchOrdinal: 1, matches: 4 } })
    emit(view, 'found-in-page', { result: { requestId: 2, activeMatchOrdinal: 2, matches: 4 } })
    expect(host.querySelector('[aria-live]')!.textContent).toBe('1/4')
    click('[title="New tab"]')
    expect(view.stopFindInPage).toHaveBeenCalledWith('clearSelection')
    expect(host.querySelector(find)).toBeNull()
    click('[role=tab]'); click('[title="Find in page"]')
    const again = edit('a', find)
    act(() => { again.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Escape' })) })
    expect(host.querySelector(find)).toBeNull()
    click('[title="Find in page"]'); edit('b', find)
    emit(view, 'did-navigate', { url: 'https://example.org/' })
    expect(host.querySelector(find)).toBeNull()
    expect(view.stopFindInPage).toHaveBeenCalledTimes(3)
  })

  it('never exposes managed pages to tabs or split and resets guests across partition changes', async () => {
    const onSplit = vi.fn(), onInstance = vi.fn()
    const canvasBrowser = vi.fn(async () => ({ ok: true, instance: 'isolated' }))
    vi.stubGlobal('kunGui', { openExternal: vi.fn(), canvasBrowser })
    render('5173')
    const ordinary = host.querySelector('webview')
    click('[title="New tab"]')
    const url = 'https://private.example/temporary'
    await act(async () => renderer.render(createElement(CanvasBrowser, { id: 'card', root: '/a', active: true,
      managed: true, url, onSplit, onInstance, onNavigate })))
    const view = host.querySelector('webview')!
    expect(ordinary!.isConnected).toBe(false)
    expect(host.querySelectorAll('webview')).toHaveLength(1)
    expect(view.getAttribute('partition')).toBe(CANVAS_PARTITION + 'isolated')
    expect(onInstance).toHaveBeenCalledWith('isolated')
    expect(host.querySelector('[role=tablist], [title="New tab"], [title="Move to new window"]')).toBeNull()
    render('4173')
    expect(canvasBrowser).toHaveBeenCalledWith({ op: 'dispose', instance: 'isolated' })
    expect(onInstance).toHaveBeenLastCalledWith(undefined)
    expect(view.isConnected).toBe(false)
    expect(host.innerHTML).not.toContain('private.example')
    expect(onSplit).not.toHaveBeenCalled()
  })

  it('does not fall back to a less restricted frame without the desktop bridge', () => {
    vi.stubGlobal('kunGui', undefined)
    render('https://example.org/')
    expect(host.querySelector('iframe,webview')).toBeNull()
    expect(host.querySelector('[role=status]')).not.toBeNull()
  })
})
