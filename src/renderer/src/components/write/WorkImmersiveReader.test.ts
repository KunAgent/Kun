// @vitest-environment jsdom
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useWriteEditorBridge } from '../../write/write-editor-bridge'
import { WorkImmersiveReader, canExitWorkFocus } from './WorkImmersiveReader'
import { WorkReadAppearance } from './WorkReadingModes'
import { readWorkReadPreferences, useWorkReadPreferences } from './work-read-preferences'

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
let root: Root, host: HTMLDivElement, pane: HTMLDivElement
function mount(pdf = false): void {
  act(() => root.render(h(WorkImmersiveReader, { pane: { current: pane }, pdf, children: h('button', null, 'Exit') })))
}
function key(target: Element, key: string): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
  act(() => { target.dispatchEvent(event) })
  return event
}
function button(label: string): HTMLButtonElement {
  return host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!
}
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.useFakeTimers()
  host = document.createElement('div')
  pane = document.createElement('div')
  document.body.append(host, pane)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove(); pane.remove()
  useWriteEditorBridge.getState().release('reader')
  useWorkReadPreferences.setState(useWorkReadPreferences.getInitialState())
  localStorage.removeItem('kun.work.reader.v1')
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('Work immersive reader', () => {
  it('persists bounded reading preferences without changing writing typography', () => {
    const before = document.documentElement.style.cssText
    localStorage.setItem('kun.work.reader.v1', '{')
    expect(readWorkReadPreferences()).toEqual({ size: 18, soft: false, font: 'sans' })
    act(() => root.render(h(WorkReadAppearance)))
    act(() => { button('workReadSerif').click(); button('workReadSoft').click(); button('workReadLarger').click() })
    expect(readWorkReadPreferences()).toEqual({ size: 19, soft: true, font: 'serif' })
    mount()
    expect(button('workReadSerif').getAttribute('aria-pressed')).toBe('true')
    expect(button('workReadSoft').getAttribute('aria-pressed')).toBe('true')
    act(() => useWorkReadPreferences.getState().update({ size: 999 }))
    expect(button('workReadLarger').disabled).toBe(true)
    expect(document.documentElement.style.cssText).toBe(before)
  })

  it('attaches progress when the PDF viewer mounts after its controls in the same commit', () => {
    const viewer = { current: null as HTMLDivElement | null }
    act(() => root.render(h('div', null,
      h(WorkImmersiveReader, { pane: viewer, pdf: true, children: h('button', null, 'Exit') }),
      h('div', { ref: viewer }, h('div', { className: 'write-pdf-scroller' }))
    )))
    const scroller = host.querySelector<HTMLElement>('.write-pdf-scroller')!
    Object.defineProperties(scroller, { scrollHeight: { value: 1200 }, clientHeight: { value: 400 } })
    scroller.scrollTop = 200
    act(() => { scroller.dispatchEvent(new Event('scroll')); vi.advanceTimersByTime(40) })
    expect(host.querySelector('[role="progressbar"]')?.getAttribute('aria-valuenow')).toBe('25')
  })

  it.each([false, true])('tracks restored position and scroll; wakes idle controls on interaction (PDF: %s)', (pdf) => {
    const scroller = document.createElement('div')
    scroller.className = pdf ? 'write-pdf-scroller' : 'write-rich-host'
    Object.defineProperties(scroller, { scrollHeight: { value: 1400 }, clientHeight: { value: 400 } })
    scroller.scrollTop = 375
    pane.append(scroller)
    mount(pdf)
    const progress = host.querySelector('[role="progressbar"]')!
    const controls = host.querySelector('.work-read-controls')!
    expect(progress.getAttribute('aria-valuenow')).toBe('38')
    expect(Boolean(button('workReadSerif'))).toBe(!pdf)
    scroller.scrollTop = 1050
    act(() => { scroller.dispatchEvent(new Event('scroll')); vi.advanceTimersByTime(3000) })
    expect(progress.getAttribute('aria-valuenow')).toBe('100')
    expect(controls.hasAttribute('data-idle')).toBe(true)
    act(() => { host.dispatchEvent(new Event('pointermove')) })
    expect(controls.hasAttribute('data-idle')).toBe(false)
  })

  it('focuses the current chapter, supports keyboard navigation and returns focus on Escape or jump', () => {
    const jumpToHeading = vi.fn()
    useWriteEditorBridge.getState().publish('reader', {
      outline: [{ text: 'One', pos: 1, level: 1, slug: 'one' }, { text: 'Two', pos: 8, level: 2, slug: 'two' }],
      activeHeadingSlug: 'two', commands: { jumpToHeading, resolveAll: vi.fn(), resolveChunk: vi.fn(), focusChunk: vi.fn() }
    })
    mount()
    const trigger = button('workReadChapters')
    act(() => trigger.click())
    expect(document.activeElement?.textContent).toBe('Two')
    expect(document.activeElement?.getAttribute('aria-current')).toBe('location')
    key(document.activeElement!, 'ArrowUp')
    expect(document.activeElement?.textContent).toBe('One')
    expect(canExitWorkFocus(key(document.activeElement!, 'Escape'))).toBe(false)
    expect(document.activeElement).toBe(trigger)
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    expect(canExitWorkFocus(key(trigger, 'Escape'))).toBe(true)
    act(() => trigger.click())
    key(document.activeElement!, 'Home')
    act(() => (document.activeElement as HTMLButtonElement).click())
    expect(jumpToHeading).toHaveBeenCalledWith(1)
    expect(document.activeElement).toBe(trigger)
  })

  it('respects IME, held Esc, inputs, dialogs and handled events', () => {
    const input = document.createElement('input')
    pane.append(input)
    expect(canExitWorkFocus(key(input, 'Escape'))).toBe(false)
    for (const options of [{ repeat: true }, { isComposing: true }]) {
      expect(canExitWorkFocus(new KeyboardEvent('keydown', { key: 'Escape', ...options }))).toBe(false)
    }
    pane.setAttribute('role', 'dialog')
    expect(canExitWorkFocus(key(pane, 'Escape'))).toBe(false)
  })
})
