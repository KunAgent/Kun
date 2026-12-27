import { describe, expect, it } from 'vitest'
import { mapFrame, moveViewport } from './canvas-map'

const area = { width: 940, height: 420 }
const content = { x: -1500, y: -370, width: 830, height: 700 }
describe('canvas minimap', () => {
  it.each([0.05, 1, 2.5])('contains the viewport and distant windows at zoom %s', zoom => {
    const view = { x: -2800, y: 960, zoom }
    const { frame, viewport } = mapFrame(content, view, area, 2)
    expect(frame.width / frame.height).toBeCloseTo(2)
    expect(viewport.x * zoom + view.x).toBeCloseTo(0)
    expect(viewport.height * zoom).toBeCloseTo(area.height)
    for (const box of [content, viewport]) {
      expect(frame.x).toBeLessThan(box.x)
      expect(frame.y).toBeLessThan(box.y)
      expect(frame.x + frame.width).toBeGreaterThan(box.x + box.width)
      expect(frame.y + frame.height).toBeGreaterThan(box.y + box.height)
    }
  })
  it('pans in map coordinates without changing zoom', () => {
    const view = { x: 10, y: -35, zoom: 0.5 }
    const delta = { x: 0.25, y: -0.1 }
    expect(moveViewport(view, { width: 2000, height: 1000 }, delta)).toEqual({ x: -240, y: 15, zoom: 0.5 })
  })
})
