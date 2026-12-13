// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { COMPOSER_TOOLBAR_FIT_LEVELS, composerToolbarFitRef, fitComposerToolbar } from './composer-toolbar-fit'
import { VoiceRecordingStrip } from './VoiceRecordingStrip'

/**
 * jsdom has no layout, so each fake element reports the geometry it would have
 * at a given level. The level a toolbar settles on must be the smallest one
 * whose geometry fits.
 */
function box(left: number, right: number): DOMRect {
  return { left, right, top: 0, bottom: 10, width: right - left, height: 10, x: left, y: 0, toJSON: () => ({}) }
}

function toolbarFor(fitsAt: number): HTMLElement {
  const toolbar = document.createElement('div')
  toolbar.className = 'ds-composer-toolbar'
  const actions = document.createElement('div')
  actions.className = 'ds-composer-toolbar-actions'
  const send = document.createElement('button')
  actions.append(send)
  toolbar.append(actions)
  document.body.append(toolbar)
  const level = (): number => [...Array(COMPOSER_TOOLBAR_FIT_LEVELS).keys()]
    .filter((index) => toolbar.hasAttribute(`data-fit-${index + 1}`)).length
  Object.defineProperty(toolbar, 'clientWidth', { value: 200 })
  toolbar.getBoundingClientRect = () => box(0, 200)
  actions.getBoundingClientRect = () => box(0, 200)
  // The send button is pushed off the right edge until the toolbar fits.
  send.getBoundingClientRect = () => (level() >= fitsAt ? box(160, 200) : box(180, 260))
  // jsdom reports no client rects at all; mark the controls as rendered.
  for (const element of [toolbar, actions, send]) {
    element.getClientRects = () => [element.getBoundingClientRect()] as unknown as DOMRectList
  }
  return toolbar
}

describe('fitComposerToolbar', () => {
  afterEach(() => { document.body.replaceChildren() })

  it('keeps every word while the toolbar already fits', () => {
    const toolbar = toolbarFor(0)
    expect(fitComposerToolbar(toolbar)).toBe(0)
    expect(toolbar.hasAttribute('data-fit-1')).toBe(false)
  })

  it('settles on the smallest level that fits, with the lower levels still applied', () => {
    const toolbar = toolbarFor(3)
    expect(fitComposerToolbar(toolbar)).toBe(3)
    expect([1, 2, 3, 4].map((step) => toolbar.hasAttribute(`data-fit-${step}`))).toEqual([true, true, true, false])
  })

  it('stops at the last level when nothing fits, and relaxes again from level 0', () => {
    const toolbar = toolbarFor(99)
    expect(fitComposerToolbar(toolbar)).toBe(COMPOSER_TOOLBAR_FIT_LEVELS)
    const wide = toolbarFor(0)
    wide.setAttribute('data-fit-4', '')
    expect(fitComposerToolbar(wide)).toBe(0)
    expect(wide.hasAttribute('data-fit-4')).toBe(false)
  })

  it('refits when recording starts or stops, but not on clock ticks', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.spyOn(window, 'requestAnimationFrame').mockReturnValue(1)
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {})
    const toolbar = toolbarFor(3)
    const slot = document.createElement('div')
    toolbar.querySelector('.ds-composer-toolbar-actions')!.append(slot)
    const root = createRoot(slot)
    const refit = vi.spyOn(toolbar, 'getBoundingClientRect')
    const dispose = composerToolbarFitRef(toolbar)

    try {
      refit.mockClear()
      const startedAtMs = Date.now()
      await act(async () => root.render(createElement(VoiceRecordingStrip, { startedAtMs, getLevel: () => 0 })))
      expect(refit).toHaveBeenCalled()
      expect(toolbar.hasAttribute('data-fit-3')).toBe(true)
      expect(slot.textContent).toBe('0:00')

      refit.mockClear()
      await act(async () => vi.advanceTimersByTime(1000))
      expect(slot.textContent).toBe('0:01')
      expect(refit).not.toHaveBeenCalled()

      await act(async () => root.render(null))
      expect(refit).toHaveBeenCalled()
    } finally {
      dispose?.()
      await act(async () => root.unmount())
      vi.restoreAllMocks()
      vi.unstubAllGlobals()
      vi.useRealTimers()
    }
  })

  it('leaves a hidden toolbar alone', () => {
    const toolbar = document.createElement('div')
    toolbar.setAttribute('data-fit-2', '')
    expect(fitComposerToolbar(toolbar)).toBe(0)
    expect(toolbar.hasAttribute('data-fit-2')).toBe(true)
  })
})

describe('composer toolbar layout css', () => {
  it('keeps the native Agent picker when level 1 drops secondary chrome', () => {
    // OpenCode plugins can replace build/plan, so a picked Agent is the only way to
    // send from a cramped composer (Work); only the sub-agent picker is chrome.
    const css = readFileSync(resolve(process.cwd(), 'src/renderer/src/styles/base-shell/composer-toolbar-layout.css'), 'utf8')
    const level1 = /\.ds-composer-toolbar\[data-fit-1\][^{]*\{[^}]*display: none;/.exec(css)?.[0] ?? ''
    expect(level1).toContain('.ds-composer-agent-picker:not([data-native-agent-picker])')
  })
})
