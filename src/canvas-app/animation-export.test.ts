// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { APP_SANDBOX_MAX_MESSAGE_BYTES } from '../shared/app-sandbox'
import { ExportLimitError, exportMotion, MAX_EXPORT_BYTES, samplingPlan } from './animation-export'
import { connectorPath, focusBox, addEffects } from './motion-effects'

const board = { x: 0, y: 0, width: 800, height: 400 }
const ns = 'http://www.w3.org/2000/svg'

describe('guided canvas presentation', () => {
  it('keeps elbows but removes the second pass over each hand-drawn segment', () => {
    expect(connectorPath('M0 0L40 0M0 0L40 0M40 0L40 90M40 0L40 90')).toBe('M0 0L40 0 M40 0L40 90')
    expect(connectorPath('M0 0L40 0M40 0L40 90')).toBe('M0 0L40 0M40 0L40 90')
  })

  it('traces a jittered curve once without dropping real short segments or forks', () => {
    const first = 'M-1.17 -0.86 C14 -1.12, 74.43 -17.57, 89.78 -0.72 C105 16, 71 84, 91 100'
    const second = 'M0.42 1.31 C15.51 1.12, 73.67 -16.29, 88.72 0.44 C104 17, 70 85, 90 102'
    expect(connectorPath(`${first} ${second}`)).toBe(first)
    expect(connectorPath('M0 0L3 0M3 0L3 4')).toBe('M0 0L3 0M3 0L3 4')
    expect(connectorPath('M0 0L40 0M0 0L0 40')).toBe('M0 0L40 0M0 0L0 40')
  })

  it('limits zoom, clamps at edges, and keeps the original aspect ratio', () => {
    expect(focusBox(board, { x: 795, y: 396, width: 3, height: 3 })).toEqual({ x: 400, y: 200, width: 400, height: 200 })
    expect(focusBox(board, board)).toEqual(board)
  })

  it('frames parallel elements together, returns to overview and repeats packets on reused edges', () => {
    const svg = document.createElementNS(ns, 'svg')
    Object.defineProperty(svg, 'viewBox', { value: { baseVal: board } })
    const groups = new Map<string, SVGGElement>()
    for (const [id, x] of [['a', 5], ['b', 755]] as const) {
      const group = document.createElementNS(ns, 'g')
      group.innerHTML = '<path d="M0 0L40 0"/>'
      group.getBBox = () => new DOMRect(x, 50, 40, 20)
      svg.append(group)
      groups.set(id, group)
    }
    const cue = { id: 'a', start: 0, duration: 500, draw: true }
    addEffects(svg, groups, [cue, { ...cue, id: 'b', draw: false }, { ...cue, start: 500 }], 1000, { autoFocus: true, particles: true })
    const views = svg.querySelector('[attributeName=viewBox]')!.getAttribute('values')!.split(';')
    expect(views[1]).toBe('0 0 800 400')
    expect(views.at(-2)).toBe('0 0 400 200')
    expect(views.at(-1)).toBe(views[0])
    const begins = [...svg.querySelectorAll('animateMotion')].map(e => e.getAttribute('begin'))
    expect(begins.sort()).toEqual(['0ms', '500ms'])
  })
})

describe('animation export budget', () => {
  it('keeps video sizes even for portrait content and limits compact GIF work', () => {
    expect(samplingPlan(900, 1600, 1000, false, false)).toMatchObject({ width: 720, height: 1280, frames: 24 })
    expect(samplingPlan(1600, 900, 120000, true, true)).toMatchObject({ width: 480, height: 270, frames: 160 })
    expect(samplingPlan(100, 50, 100, true, false).frames).toBeGreaterThan(2)
    expect(() => samplingPlan(1, 1, 120001, false, true)).toThrow(ExportLimitError)
    expect(() => samplingPlan(0, 100, 500, true, true)).toThrow(RangeError)
    expect(Math.ceil(MAX_EXPORT_BYTES / 3) * 4).toBeLessThan(APP_SANDBOX_MAX_MESSAGE_BYTES)
  })

  it('honors cancellation before sampling or accessing a codec', async () => {
    const controller = new AbortController()
    controller.abort()
    const progress = vi.fn()
    const svg = document.createElementNS(ns, 'svg')
    await expect(exportMotion({ svg, progress, signal: controller.signal, compact: false, duration: 1000, format: 'mp4' })).rejects.toMatchObject({ name: 'AbortError' })
    expect(progress).not.toHaveBeenCalled()
  })
})
