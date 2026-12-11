// @vitest-environment jsdom
import { act, createElement, useRef, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TimelinePrependAnchor } from './TimelinePrependAnchor'

function Fixture({ commit = null, before = 0, within = 0, after = 0, native = 0 }: {
  commit?: number | null; before?: number; within?: number; after?: number; native?: number
}): ReactElement {
  const containerRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const turn = (key: string, top: number, height: number, ...children: ReactElement[]): ReactElement =>
    createElement('div', { key, 'data-timeline-turn-key': key, 'data-layout-top': top, 'data-test-height': height }, ...children)
  const block = (key: string, top: number, height: number): ReactElement =>
    createElement('div', { key, 'data-timeline-block-id': key, 'data-layout-top': top, 'data-test-height': height })
  return createElement('div', { ref: containerRef, 'data-viewport': true, 'data-native-adjustment': native },
    createElement(TimelinePrependAnchor, {
      containerRef, contentRef, prependCommit: commit,
      children: createElement('div', { ref: contentRef },
        before > 0 ? turn('earlier', 0, before) : null,
        turn('current', before, 800 + within,
          block('opening', before, 180), block('reading', before + 180 + within, 260)),
        turn('latest', before + 800 + within, 500 + after))
    }))
}

function rect(top: number, height: number): DOMRect {
  return { top, bottom: top + height, height, left: 0, right: 800, x: 0, y: top, width: 800, toJSON: () => ({}) }
}

describe('TimelinePrependAnchor', () => {
  let host: HTMLDivElement
  let root: Root
  let zoom: number
  let nativeApplied: boolean
  const viewport = (): HTMLDivElement => host.querySelector<HTMLDivElement>('[data-viewport]')!
  const readingY = (): number => host.querySelector('[data-timeline-block-id="reading"]')!.getBoundingClientRect().top
  const render = async (props: Parameters<typeof Fixture>[0] = {}): Promise<void> => {
    await act(async () => root.render(createElement(Fixture, props)))
  }

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    zoom = 1
    nativeApplied = false
    const getComputedStyle = window.getComputedStyle.bind(window)
    vi.spyOn(window, 'getComputedStyle').mockImplementation((element) => {
      const style = getComputedStyle(element)
      return element === document.body ? Object.assign(style, { zoom: String(zoom) }) : style
    })
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(300)
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const el = this.closest<HTMLDivElement>('[data-viewport]')!
      // Model native anchoring occurring when the committed layout is first read.
      const adjustment = Number(el.dataset.nativeAdjustment)
      if (adjustment && !nativeApplied) {
        nativeApplied = true
        el.scrollTop += adjustment
      }
      if (this === el) return rect(20, 300 * zoom)
      return rect(20 + (Number(this.dataset.layoutTop) - el.scrollTop) * zoom, Number(this.dataset.testHeight) * zoom)
    })
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('uses the viewport at commit time and ignores simultaneous growth below it', async () => {
    await render()
    viewport().scrollTop = 100
    await render({ after: 320 })
    expect(viewport().scrollTop).toBe(100)
    viewport().scrollTop = 225 // continued scrolling during the request
    const beforeY = readingY()
    await render({ commit: 1, before: 500, after: 650 })
    expect(readingY()).toBe(beforeY)
    expect(viewport().scrollTop).toBe(725)
  })

  it.each([0.82, 1, 1.2])('preserves a block inside a partial turn at %s UI zoom', async (scale) => {
    zoom = scale
    await render()
    viewport().scrollTop = 225
    const beforeY = readingY()
    await render({ commit: 1, within: 280 })
    expect(viewport().scrollTop).toBeCloseTo(505)
    expect(readingY()).toBeCloseTo(beforeY)
  })

  it('does not apply an offset the browser has already applied', async () => {
    await render()
    viewport().scrollTop = 225
    const beforeY = readingY()
    await render({ commit: 1, before: 500, native: 500 })
    expect(readingY()).toBe(beforeY)
    expect(viewport().scrollTop).toBe(725)
  })
})
