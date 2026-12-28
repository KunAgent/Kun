// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAgentGroupMotion } from './use-agent-group-motion'

function mount({ reduced = false, waapi = true } = {}) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: reduced && query === '(prefers-reduced-motion: reduce)'
  }))
  const root = createRoot(document.createElement('div'))
  const runs: { target: string; frames: PropertyIndexedKeyframes; timing: KeyframeAnimationOptions; cancel: () => void }[] = []
  let capture: () => void
  function Group({ open }: { open: boolean }) {
    const motion = useAgentGroupMotion(open)
    capture = motion.capture
    // Move the group in the viewport as well, as when chat scroll anchoring kicks in.
    const top = open ? 20 : 100
    function bind(target: string, rect: DOMRect) {
      return (node: HTMLElement | null) => {
        if (!node) return
        node.getBoundingClientRect = () => rect
        if (waapi) Object.defineProperty(node, 'animate', {
          configurable: true,
          value(frames: PropertyIndexedKeyframes, timing: KeyframeAnimationOptions) {
            const run = { target, frames, timing, cancel: vi.fn() }
            runs.push(run)
            return run
          }
        })
      }
    }
    return createElement('div', {
      ref: (node: HTMLDivElement | null) => {
        motion.groupRef.current = node
        bind('group', new DOMRect(0, top, 300, open ? 140 : 40))(node)
      }
    },
    createElement('span', {
      'data-crew-portrait': '0',
      ref: bind('stack', open ? new DOMRect() : new DOMRect(12, top + 10, 20, 20))
    }),
    open && createElement('span', {
      'data-crew-portrait': '0',
      ref: bind('row', new DOMRect(30, top + 68, 24, 24))
    }))
  }
  const render = (open: boolean) => act(() => root.render(createElement(Group, { open })))
  render(false)
  return {
    runs,
    toggle(open: boolean) {
      capture()
      render(open)
    },
    unmount: () => act(() => root.unmount())
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('useAgentGroupMotion', () => {
  it('expands to the visible row and returns to the stack after row removal', () => {
    const { runs, toggle, unmount } = mount()
    expect(runs).toHaveLength(0)
    toggle(true)
    toggle(false)
    expect(runs).toMatchObject([
      { target: 'group', frames: { height: ['40px', '140px'] } },
      { target: 'row', frames: { transform: [`translate(-20px, -60px) scale(${20 / 24})`, 'none'] } },
      { target: 'group', frames: { height: ['140px', '40px'] } },
      { target: 'stack', frames: { transform: ['translate(20px, 60px) scale(1.2)', 'none'] } }
    ])
    for (const run of runs) expect(run.timing.duration).toBe(300)
    unmount()
  })

  it('cancels only the previous run on reversal and the remaining run on unmount', () => {
    const { runs, toggle, unmount } = mount()
    toggle(true)
    toggle(false)
    expect(runs).toHaveLength(4)
    for (const run of runs.slice(0, 2)) expect(run.cancel).toHaveBeenCalledOnce()
    for (const run of runs.slice(2)) expect(run.cancel).not.toHaveBeenCalled()
    unmount()
    for (const run of runs) expect(run.cancel).toHaveBeenCalledOnce()
  })

  it.each([{ reduced: true }, { waapi: false }])('skips both directions with %o', options => {
    const { runs, toggle, unmount } = mount(options)
    toggle(true)
    toggle(false)
    expect(runs).toHaveLength(0)
    unmount()
  })
})
