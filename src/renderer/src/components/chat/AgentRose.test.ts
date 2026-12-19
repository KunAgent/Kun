// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { AgentRose } from './AgentRose'

const frames = new Set<FrameRequestCallback>()
vi.mock('./stream-frame', () => ({
  requestStreamFrame(callback: FrameRequestCallback) {
    frames.add(callback)
    return () => frames.delete(callback)
  }
}))
vi.mock('./streaming-text-effect-client', () => ({ usePrefersReducedMotion: () => false }))

function frame(time: number) {
  const batch = [...frames]
  frames.clear()
  batch.forEach(callback => callback(time))
}

afterEach(() => {
  frames.clear()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('pauses outside the viewport, finishes the check on the shared clock and releases its ticket', () => {
  const host = document.createElement('div')
  const root = createRoot(host)
  const ctx = {
    setTransform: vi.fn(), clearRect: vi.fn(), save: vi.fn(), restore: vi.fn(), rotate: vi.fn(),
    translate: vi.fn(), beginPath: vi.fn(), closePath: vi.fn(), stroke: vi.fn(),
    moveTo: vi.fn(), lineTo: vi.fn()
  }
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx as unknown as CanvasRenderingContext2D)
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
  let intersect!: (visible: boolean) => void
  vi.stubGlobal('IntersectionObserver', class {
    constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
      intersect = visible => callback([{ isIntersecting: visible }])
    }
    observe() {}
    disconnect() {}
  })
  try {
    flushSync(() => root.render(createElement(AgentRose, { state: 'done', title: 'Done', className: 'size-5' })))
    const canvas = host.querySelector('canvas')!
    expect(canvas.getAttribute('aria-hidden')).toBe('true')
    expect(canvas.title).toBe('Done')
    expect(canvas.classList.contains('size-5')).toBe(true)
    expect(host.querySelector('[role=status]')).toBeNull()
    expect(frames.size).toBe(0)
    intersect(true)
    frame(0)
    frame(140)
    intersect(false)
    expect(frames.size).toBe(0)
    intersect(true)
    frame(5000)
    expect(frames.size).toBe(1)
    frame(5420)
    expect(ctx.moveTo).toHaveBeenLastCalledWith(17, 33)
    expect(ctx.lineTo).toHaveBeenCalledWith(27, 43)
    expect(ctx.lineTo).toHaveBeenLastCalledWith(47, 22)
    expect(frames.size).toBe(0)
    flushSync(() => root.render(createElement(AgentRose, { state: 'working' })))
    intersect(true)
    expect(frames.size).toBe(1)
  } finally {
    root.unmount()
  }
  expect(frames.size).toBe(0)
})
