import { describe, expect, it } from 'vitest'
import {
  BROWSER_PREVIEW_ATTENTION_WIDTH,
  BROWSER_PREVIEW_CHROME,
  BROWSER_PREVIEW_DEFAULT_WIDTH,
  BROWSER_PREVIEW_MIN_WIDTH,
  moveBrowserPreview,
  resizeBrowserPreview,
  resolveBrowserPreviewFrame,
  type BrowserPreviewResizeDirection
} from './agent-browser-preview-layout'

const container = { width: 1200, height: 900 }
const start = { x: 200, y: 150, width: 320, height: 200 }

describe('browser floating preview layout', () => {
  it('starts as a frameless 320 by 200 picture-in-picture viewport and clamps dragging inside the conversation', () => {
    const frame = resolveBrowserPreviewFrame(container)
    expect(BROWSER_PREVIEW_CHROME).toBe(0)
    expect(frame).toEqual({ x: 868, y: 688, width: BROWSER_PREVIEW_DEFAULT_WIDTH, height: 200 })
    expect(moveBrowserPreview({ x: -100, y: 2000 }, frame, container)).toEqual({ x: 12, y: 688 })
    expect(moveBrowserPreview({ x: 2000, y: -100 }, frame, container)).toEqual({ x: 868, y: 12 })
  })

  it('fits a small conversation without overwriting the width chosen for a larger one', () => {
    const geometry = { width: 480, position: { x: 100, y: 100 } }
    const small = resolveBrowserPreviewFrame({ width: 200, height: 120 }, geometry)
    expect(small.width).toBe(153)
    expect(small.height).toBe(96)
    expect(small.x).toBeGreaterThanOrEqual(0)
    expect(small.y).toBeGreaterThanOrEqual(0)
    expect(resolveBrowserPreviewFrame(container, geometry).width).toBe(480)
  })

  it('keeps the compact 320 by 200 viewport usable inside medium conversations', () => {
    expect(resolveBrowserPreviewFrame({ width: 600, height: 350 })).toMatchObject({ width: 320, height: 200 })
  })

  it('expands to a centered 920 by 575 viewport without changing saved geometry', () => {
    const geometry = { width: 320, position: { x: 20, y: 30 } }
    expect(resolveBrowserPreviewFrame(container, geometry, false, true)).toEqual({ x: 140, y: 163, width: 920, height: 575 })
    expect(resolveBrowserPreviewFrame(container, geometry)).toEqual({ x: 20, y: 30, width: 320, height: 200 })
  })

  it('keeps the opposite corner anchored during proportional border resizing and enforces min width', () => {
    expect(resizeBrowserPreview(start, 'se', { x: 160, y: 100 }, container))
      .toEqual({ x: 200, y: 150, width: 480, height: 300 })
    expect(resizeBrowserPreview(start, 'nw', { x: -160, y: -100 }, container))
      .toEqual({ x: 40, y: 50, width: 480, height: 300 })
    expect(resizeBrowserPreview(start, 'se', { x: -200, y: -125 }, container))
      .toEqual({ x: 200, y: 150, width: BROWSER_PREVIEW_MIN_WIDTH, height: 150 })
  })

  it.each(['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'] as BrowserPreviewResizeDirection[])('keeps %s resizing bounded and preserves the 16:10 page aspect ratio', (direction) => {
    const frame = resizeBrowserPreview(start, direction, { x: 4000, y: -4000 }, container)
    expect(frame.x).toBeGreaterThanOrEqual(12)
    expect(frame.y).toBeGreaterThanOrEqual(12)
    expect(frame.x + frame.width).toBeLessThanOrEqual(container.width - 12)
    expect(frame.y + frame.height).toBeLessThanOrEqual(container.height - 12)
    expect(frame.width / frame.height).toBeCloseTo(1.6, 1)
  })

  it('temporarily widens approval surfaces without losing the chosen 320px compact size', () => {
    const geometry = { width: 320, position: { x: 500, y: 200 } }
    expect(resolveBrowserPreviewFrame(container, geometry, true).width).toBe(BROWSER_PREVIEW_ATTENTION_WIDTH)
    expect(resolveBrowserPreviewFrame(container, geometry).width).toBe(320)
  })
})
