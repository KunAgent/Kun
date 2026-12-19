type Live = 'thinking' | 'working' | 'waiting'
type Mark = 'done' | 'error'
export type AgentRoseState = Live | Mark

export const samples = 240
const tau = Math.PI * 2
const clamp = (t: number) => Math.max(0, Math.min(1, t))
const mix = (a: number, b: number, t: number) => a + (b - a) * t

// Invert cumulative distance once so all curves share the same phase coordinates.
function rose(k: number) {
  const steps = samples * 16
  const period = k % 2 ? Math.PI : tau
  const distances = [0]
  const points = Array.from({ length: steps + 1 }, (_, i) => {
    const angle = period * i / steps
    const r = 26 * Math.cos(k * angle)
    return [r * Math.cos(angle), r * Math.sin(angle)]
  })
  for (let i = 1; i <= steps; i++) {
    const [x, y] = points[i]
    const [px, py] = points[i - 1]
    distances.push(distances[i - 1] + Math.hypot(x - px, y - py))
  }
  let j = 1
  return Array.from({ length: samples }, (_, i) => {
    const d = i * distances[steps] / samples
    while (distances[j] < d) j++
    const t = (d - distances[j - 1]) / (distances[j] - distances[j - 1])
    return points[j].map((v, axis) => mix(points[j - 1][axis], v, t))
  })
}

const presets = {
  thinking: { path: rose(3), speed: 60, spin: 0, tail: .28, track: 1 },
  working: { path: rose(5), speed: 96, spin: .9, tail: .22, track: 1 },
  waiting: { path: rose(2), speed: 26, spin: 0, tail: .42, track: .6 }
}

// Phase indexes samples; speeds are distances in the 64-unit drawing space.
const spacing = new Map(Object.values(presets).map(({ path }) => [path,
  path.reduce((sum, [x, y], i) => {
    const next = path[(i + 1) % samples]
    return sum + Math.hypot(x - next[0], y - next[1])
  }, 0) / samples
]))

export class RoseMotion {
  state: AgentRoseState
  live: Live
  path: number[][]
  private source: number[][]
  private morph = 520
  private elapsed = 0
  private previous?: { mark: Mark; progress: number }
  private initialOpacity = 1
  speed: number
  spin: number
  tail: number
  track: number
  phase = 0
  angle = 0

  constructor(state: AgentRoseState) {
    this.state = state
    this.live = state === 'done' || state === 'error' ? 'thinking' : state
    const preset = presets[this.live]
    this.path = this.source = preset.path
    this.speed = preset.speed
    this.spin = preset.spin
    this.tail = preset.tail
    this.track = preset.track
  }

  get mark() {
    return this.state === 'done' || this.state === 'error' ? this.state : undefined
  }

  get opacity() {
    return mix(this.initialOpacity, this.mark ? 0 : 1, clamp(this.elapsed / 240))
  }

  get progress() { return clamp((this.elapsed - 140) / 420) }
  get outgoing() {
    if (this.previous && this.elapsed < 160) return { ...this.previous, alpha: 1 - this.elapsed / 160 }
    return undefined
  }

  get shake() {
    const t = (this.elapsed - 560) / 1000
    return this.state === 'error' && t > 0 && t < .6 ? 1.6 * Math.sin(tau * 7 * t) * Math.exp(-7 * t) : 0
  }

  get running() { return !this.mark || this.elapsed < (this.state === 'error' ? 1160 : 560) }

  change(state: AgentRoseState) {
    if (state === this.state) return
    this.previous = this.mark ? { mark: this.mark, progress: this.progress } : undefined
    this.initialOpacity = this.opacity
    this.elapsed = 0
    this.state = state
    if (state !== 'done' && state !== 'error' && state !== this.live) {
      this.live = state
      this.source = this.path
      this.morph = 0
    }
  }

  settle() {
    this.elapsed = 1160
    this.morph = 520
    Object.assign(this, presets[this.live])
  }

  advance(ms: number) {
    if (ms <= 0 || !this.running) return
    this.elapsed += ms
    const target = presets[this.live]
    const dt = ms / 1000
    const blend = clamp(dt * (this.mark === 'error' ? 16 : this.mark ? 4 : 7))
    for (const key of ['speed', 'spin', 'tail', 'track'] as const) {
      this[key] = mix(this[key], this.mark && (key === 'spin' || key === 'speed') ? 0 : target[key], blend)
    }
    this.phase = (this.phase + this.speed * dt / spacing.get(target.path)!) % samples
    this.angle = (this.angle + this.spin * dt) % tau
    if (this.morph < 520) {
      this.morph += ms
      const t = 1 - (1 - clamp(this.morph / 520)) ** 3
      this.path = this.morph >= 520 ? target.path : this.source.map(([x, y], i) => [
        mix(x, target.path[i][0], t), mix(y, target.path[i][1], t)
      ])
    }
  }
}

// Retain only numeric motion data across short gaps between status owners.
type Entry = { motion: RoseMotion; users: number; expiry?: ReturnType<typeof setTimeout>; last?: number }
const cache = new Map<string, Entry>()

export function acquireRose(state: AgentRoseState, key?: string, local?: RoseMotion) {
  const entry: Entry = (key !== undefined && cache.get(key)) || { motion: local ?? new RoseMotion(state), users: 0 }
  if (key !== undefined) cache.set(key, entry)
  clearTimeout(entry.expiry)
  entry.users++
  entry.motion.change(state)
  return {
    motion: entry.motion,
    tick(now: number) {
      if (entry.last !== undefined) entry.motion.advance(now - entry.last)
      entry.last = Math.max(entry.last ?? now, now)
    },
    pause() { if (entry.users === 1) entry.last = undefined },
    release() {
      if (--entry.users || key === undefined) return
      entry.last = undefined
      entry.expiry = setTimeout(() => cache.delete(key), 1500)
    }
  }
}
