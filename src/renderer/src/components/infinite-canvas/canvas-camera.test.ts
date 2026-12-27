import { afterEach, describe, expect, it, vi } from 'vitest'
import { createCamera, gridStep, wheelView, zoomCache } from './canvas-camera'
import { worldPoint } from './canvas-model'

const view = { x: 14, y: 32, zoom: .8 }
const anchor = { x: 160, y: 210 }
const event = { deltaX: 12, deltaY: 0, deltaMode: 0, ctrlKey: false, metaKey: false }

describe('canvas camera', () => {
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })
  it('pans horizontally and diagonally in screen coordinates', () => {
    expect(wheelView(view, event, anchor, 2, 800)).toEqual({ ...view, x: 8 })
    expect(wheelView(view, { ...event, deltaY: -8 }, anchor, 1, 800)).toEqual({ ...view, x: 2, y: 40 })
  })
  it('keeps the same world point under the pointer through a pinch', () => {
    let next = view
    for (let i = 0; i < 40; i++) next = wheelView(next, { ...event, ctrlKey: true, deltaY: -2 }, anchor, 1, 800)
    expect(next.zoom).toBeGreaterThan(view.zoom)
    expect(worldPoint(next, anchor).x).toBeCloseTo(worldPoint(view, anchor).x)
    expect(worldPoint(next, anchor).y).toBeCloseTo(worldPoint(view, anchor).y)
    for (const z of [.001, .05, .34, .7, 1, 2.5]) expect(gridStep(z)).toBeGreaterThan(14)
  })
  it('coalesces a burst and never commits a cancelled frame', () => {
    vi.useFakeTimers()
    vi.stubGlobal('window', globalThis)
    vi.stubGlobal('requestAnimationFrame', (f: () => void) => setTimeout(f, 16))
    vi.stubGlobal('cancelAnimationFrame', clearTimeout)
    const paint = vi.fn(), commit = vi.fn(), camera = createCamera(paint, commit)
    for (let i = 0; i < 10; i++) camera.move(wheelView(camera.current(view), event, anchor, 1, 800), true)
    vi.advanceTimersByTime(17)
    expect(paint).toHaveBeenCalledTimes(1)
    expect(commit).not.toHaveBeenCalled()
    vi.advanceTimersByTime(100)
    expect(commit).toHaveBeenCalledWith({ ...view, x: -106 })
    camera.move(view, true)
    camera.cancel()
    vi.runAllTimers()
    expect(commit).toHaveBeenCalledTimes(1)
  })
})

it('holds the dense pinch cache through a reversal but not a pan, close-up or extreme overview', () => {
  expect(zoomCache(.8, .8, false, true)).toBe('none')
  expect(zoomCache(.65, .8, false, true)).toBe('half')
  expect(zoomCache(.8, .8, true, true)).toBe('half')
  expect(zoomCache(.1, .8, true, true)).toBe('none')
  expect(zoomCache(1, .8, true, true)).toBe('none')
  expect(zoomCache(.55, .8, false, false)).toBe('normal')
  expect(zoomCache(.25, .8, true, false)).toBe('none')
})
