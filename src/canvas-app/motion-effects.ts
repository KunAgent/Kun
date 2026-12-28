import type { Cue } from './animation'

const ns = 'http://www.w3.org/2000/svg'
export type MotionEffects = { particles: boolean; autoFocus: boolean }
type Box = { x: number; y: number; width: number; height: number }

// RoughJS draws each segment twice. Following the raw compound path would
// make a packet jump back to the start of every segment for its second pass.
export function connectorPath(d: string): string {
  const passes = d.trim().split(/(?=M)/)
  if (passes.length % 2) return d
  // Curves and high-roughness lines jitter both endpoints by up to ~4px
  // per pass. Compare both ends, not just an exact match on the first M.
  const endpoints = passes.map(pass => {
    const coords = pass.match(/-?(?:\d*\.)?\d+(?:e[+-]?\d+)?/gi)?.map(Number)
    if (!coords || coords.length < 4) return null
    return [coords[0], coords[1], ...coords.slice(-2)]
  })
  for (let i = 0; i < passes.length; i += 2) {
    const a = endpoints[i]
    const b = endpoints[i + 1]
    if (!a || !b || a.some((value, k) => Math.abs(value - b[k]) > 8)) return d
    // Keep consecutive short segments even if both fit inside that tolerance.
    if (a[2] === b[0] && a[3] === b[1] && (a[0] !== b[0] || a[1] !== b[1])) return d
  }
  return passes.filter((_, i) => i % 2 === 0).map(pass => pass.trim()).join(' ')
}

function addPacket(path: SVGPathElement, cue: Cue, radius: number): void {
  const raw = path.getAttribute('d')
  if (!raw) return
  // RoughJS only double-strokes solid lines. The player sets pathLength on those.
  const d = path.hasAttribute('stroke-dasharray') && !path.hasAttribute('pathLength') ? raw : connectorPath(raw)
  const carrier = document.createElementNS(ns, 'g')
  if (path.hasAttribute('transform')) carrier.setAttribute('transform', path.getAttribute('transform')!)
  // Keep the same local coordinates as the exported connector, including
  // rotations and frame offsets. A non-animated viewer should show no packet.
  const packet = document.createElementNS(ns, 'g')
  packet.setAttribute('opacity', '0')
  for (const [scale, opacity] of [[1.9, 0.25], [1, 1]]) {
    const dot = document.createElementNS(ns, 'circle')
    dot.setAttribute('r', String(radius * scale))
    dot.setAttribute('fill', '#176bff')
    dot.setAttribute('opacity', String(opacity))
    if (scale === 1) {
      dot.setAttribute('stroke', '#fff')
      dot.setAttribute('stroke-width', String(radius * 0.3))
    }
    packet.append(dot)
  }
  const travel = document.createElementNS(ns, 'animateMotion')
  travel.setAttribute('path', d)
  const visibility = document.createElementNS(ns, 'animate')
  visibility.setAttribute('attributeName', 'opacity')
  visibility.setAttribute('values', '0;1;1;0')
  visibility.setAttribute('keyTimes', '0;0.07;0.93;1')
  for (const anim of [travel, visibility]) {
    anim.setAttribute('begin', `${cue.start}ms`)
    anim.setAttribute('dur', `${cue.duration}ms`)
    packet.append(anim)
  }
  carrier.append(packet)
  path.after(carrier)
}

function union(a: Box, b: Box): Box {
  const x = Math.min(a.x, b.x)
  const y = Math.min(a.y, b.y)
  return { x, y, width: Math.max(a.x + a.width, b.x + b.width) - x, height: Math.max(a.y + a.height, b.y + b.height) - y }
}

/** Preserve the original aspect ratio, pad the entire parallel step and never pan past the board. */
export function focusBox(board: Box, target: Box): Box {
  const fraction = Math.min(1, Math.max(0.5, (target.width + 48) / board.width, (target.height + 48) / board.height))
  const width = board.width * fraction
  const height = board.height * fraction
  const x = Math.max(board.x, Math.min(board.x + board.width - width, target.x + (target.width - width) / 2))
  const y = Math.max(board.y, Math.min(board.y + board.height - height, target.y + (target.height - height) / 2))
  return { x, y, width, height }
}

export function addEffects(svg: SVGSVGElement, groups: Map<string, SVGGElement>, cues: Cue[], end: number, effects: MotionEffects): void {
  const board = svg.viewBox.baseVal
  if (!board.width || !board.height) return
  const steps = new Map<number, { box: Box; duration: number }>()
  const radius = Math.max(4, Math.max(board.width, board.height) / 175)
  for (const cue of cues) {
    const group = groups.get(cue.id)
    if (!group) continue
    if (effects.autoFocus) {
      const box = group.getBBox()
      const prev = steps.get(cue.start)
      steps.set(cue.start, { box: prev ? union(prev.box, box) : box, duration: cue.duration })
    }
    if (effects.particles && cue.draw) {
      const path = group.querySelector('path')
      if (path) addPacket(path, cue, radius)
    }
  }
  if (!steps.size) return
  const keys = new Map<number, Box>([[0, board]])
  for (const [start, { box, duration }] of steps) {
    const focus = focusBox(board, box)
    const transition = Math.min(400, duration * 0.4)
    keys.set(start + transition, focus)
    keys.set(start + duration - (start + duration === end ? transition : 0), focus)
  }
  keys.set(end, board)
  const camera = document.createElementNS(ns, 'animate')
  camera.setAttribute('attributeName', 'viewBox')
  camera.setAttribute('dur', `${end}ms`)
  camera.setAttribute('calcMode', 'spline')
  camera.setAttribute('keyTimes', Array.from(keys.keys(), t => t / end).join(';'))
  camera.setAttribute('keySplines', Array(keys.size - 1).fill('0.42 0 0.58 1').join(';'))
  camera.setAttribute('values', Array.from(keys.values(), b => `${b.x} ${b.y} ${b.width} ${b.height}`).join(';'))
  svg.append(camera)
}
