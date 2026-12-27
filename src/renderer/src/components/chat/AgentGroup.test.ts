// @vitest-environment jsdom

import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import * as zoom from '../../lib/body-zoom'
import { AgentPortrait, useAgentDisclosure } from './AgentGroup'

function Group() {
  const { root, open, toggle } = useAgentDisclosure(false)
  return createElement('div', { ref: root },
    createElement('button', { onClick: toggle, 'aria-expanded': open },
      createElement('span', { hidden: open }, createElement(AgentPortrait, { index: 0, children: 'Codex' }))),
    open && createElement(AgentPortrait, { index: 0, children: 'Codex' }))
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('keeps the card and portrait aligned at 125% UI zoom, including a reversal while scrolling', () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.spyOn(zoom, 'bodyZoom').mockReturnValue(1.25)
  const host = document.createElement('div')
  const root = createRoot(host)
  const animate = vi.fn(() => ({ cancel: vi.fn() }))
  Object.defineProperty(host, 'animate', { value: animate })
  try {
    act(() => root.render(createElement(Group)))
    const group = host.firstElementChild as HTMLElement
    const button = group.querySelector('button')!
    // Viewport pixels include zoom. The group also moves up 100px when rows mount.
    const open = () => button.getAttribute('aria-expanded') === 'true'
    group.getBoundingClientRect = () => open() ? new DOMRect(0, 0, 500, 250) : new DOMRect(0, 100, 500, 75)
    vi.spyOn(HTMLSpanElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.closest('[hidden]')) return new DOMRect()
      return open() ? new DOMRect(20, 120, 30, 30) : new DOMRect(75, 125, 25, 25)
    })
    // Keep WAAPI stubs local to the elements created by this test.
    group.animate = host.animate
    const original = document.createElement.bind(document)
    vi.spyOn(document, 'createElement').mockImplementation(tag => {
      const element = original(tag)
      element.animate = host.animate
      return element
    })
    group.querySelector<HTMLElement>('[data-crew-portrait]')!.animate = host.animate
    act(() => button.click())
    expect(animate).toHaveBeenNthCalledWith(1, expect.objectContaining({ height: ['60px', '200px'] }), expect.anything())
    expect(animate).toHaveBeenNthCalledWith(2, { transform: ['translate(42px, -78px) scale(0.8333333333333334)', 'none'] }, expect.anything())
    act(() => button.click())
    expect(animate).toHaveBeenNthCalledWith(3, expect.objectContaining({ height: ['200px', '60px'] }), expect.anything())
    expect(animate).toHaveBeenNthCalledWith(4, { transform: ['translate(-42px, 78px) scale(1.2)', 'none'] }, expect.anything())
    for (const run of animate.mock.results.slice(0, 2)) expect(run.value.cancel).toHaveBeenCalledOnce()
  } finally {
    act(() => root.unmount())
  }
  for (const run of animate.mock.results) expect(run.value.cancel).toHaveBeenCalledOnce()
})
