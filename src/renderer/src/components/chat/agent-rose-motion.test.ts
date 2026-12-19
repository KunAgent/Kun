import { describe, expect, it, vi } from 'vitest'
import { acquireRose, RoseMotion } from './agent-rose-motion'

describe('AgentRose motion', () => {
  it.each([
    ['thinking', 3, 60, 0, .28, 1],
    ['working', 5, 96, .9, .22, 1],
    ['waiting', 4, 26, 0, .42, .6]
  ] as const)('%s traverses each petal once at uniform speed', (state, petals, speed, spin, tail, track) => {
    const motion = new RoseMotion(state)
    const { path } = motion
    expect(path).toHaveLength(240)
    expect(path.filter(([x, y]) => Math.hypot(x, y) < .01)).toHaveLength(petals)
    expect(path[0]).toEqual([26, 0])
    const gaps = path.map(([x, y], i) => {
      const [u, v] = path[(i + 1) % path.length]
      return Math.hypot(x - u, y - v)
    })
    expect(Math.min(...gaps) / Math.max(...gaps)).toBeGreaterThan(.95)
    motion.advance(1000)
    expect(motion.phase * gaps.reduce((a, b) => a + b) / gaps.length).toBeCloseTo(speed)
    expect(motion).toMatchObject({ angle: spin, tail, track })
  })

  it('retargets from the current cubic-out contour without resetting phase', () => {
    const motion = new RoseMotion('thinking')
    const start = motion.path[20][0]
    const target = new RoseMotion('working').path[20][0]
    motion.change('working')
    motion.advance(260)
    const middle = motion.path[20][0]
    expect(middle).toBeCloseTo(start + .875 * (target - start))
    const phase = motion.phase
    motion.change('waiting')
    expect(motion.phase).toBe(phase)
    expect(motion.path[20][0]).toBe(middle)
    motion.advance(10)
    expect(motion.speed).toBeCloseTo(96 + (26 - 96) * .07)
    motion.advance(510)
    expect(motion.path).toEqual(new RoseMotion('waiting').path)
  })

  it.each(['done', 'error'] as const)('writes %s even when mounted in the terminal state', state => {
    const motion = new RoseMotion(state)
    expect(motion.opacity).toBe(1)
    motion.advance(140)
    expect(motion.progress).toBe(0)
    motion.advance(100)
    expect(motion.opacity).toBe(0)
    motion.advance(110)
    expect(motion.progress).toBe(.5)
    motion.advance(210)
    expect(motion.progress).toBe(1)
    expect(motion.running).toBe(state === 'error')
    motion.advance(25)
    expect(motion.shake).toBeCloseTo(state === 'error' ? 1.6 * Math.sin(.35 * Math.PI) * Math.exp(-.175) : 0)
    motion.advance(575)
    expect(motion.running).toBe(false)
    expect(motion.shake).toBe(0)
  })

  it('fades the old mark over 160ms while restoring the rose over 240ms', () => {
    const motion = new RoseMotion('done')
    motion.settle()
    motion.change('working')
    motion.advance(80)
    expect(motion.outgoing).toEqual({ mark: 'done', progress: 1, alpha: .5 })
    expect(motion.opacity).toBeCloseTo(1 / 3)
    motion.advance(80)
    expect(motion.outgoing).toBeUndefined()
    motion.advance(80)
    expect(motion.opacity).toBe(1)
  })

  it('settles without a partial contour, mark or shake for reduced motion', () => {
    const motion = new RoseMotion('thinking')
    motion.change('waiting')
    motion.settle()
    expect(motion.path).toEqual(new RoseMotion('waiting').path)
    motion.change('error')
    motion.settle()
    expect(motion).toMatchObject({ running: false, shake: 0, progress: 1, opacity: 0 })
  })

  it('shares a frame once, survives a handoff and forgets an unused key', () => {
    vi.useFakeTimers()
    try {
      const a = acquireRose('thinking', 'handoff')
      const b = acquireRose('thinking', 'handoff')
      a.tick(0)
      a.tick(100)
      const phase = a.motion.phase
      expect(phase).toBeGreaterThan(0)
      b.tick(100)
      expect(b.motion.phase).toBe(phase)
      a.release()
      b.release()
      vi.advanceTimersByTime(500)
      const c = acquireRose('working', 'handoff')
      expect(c.motion.phase).toBe(phase)
      c.release()
      vi.advanceTimersByTime(2000)
      const d = acquireRose('working', 'handoff')
      expect(d.motion.phase).toBe(0)
      d.release()
      vi.runAllTimers()
    } finally {
      vi.useRealTimers()
    }
  })
})
