import type { Point, Stroke } from './canvas-model'

export const inkColors = ['#ed5a3c', '#e79916', '#129873', '#3976ed'] as const
export const inkWidths = [2, 3.5, 6] as const
export type InkStyle = {
  shape: 'pen' | 'arrow' | 'rect'
  color: typeof inkColors[number]
  width: typeof inkWidths[number]
}
export type Brush = Omit<InkStyle, 'shape'> & { shape: InkStyle['shape'] | 'eraser' }
export const defaultInk: InkStyle = { shape: 'pen', color: inkColors[0], width: inkWidths[1] }

// Older boards contain only points. Never pass an arbitrary stored CSS paint (e.g. a URL) to SVG.
export function inkStyle(stroke: Stroke): InkStyle {
  const { shape, color, width } = stroke
  return {
    shape: (shape === 'rect' || shape === 'arrow') && stroke.points.length === 2 ? shape : 'pen',
    color: color && inkColors.includes(color) ? color : defaultInk.color,
    width: width && inkWidths.includes(width) ? width : defaultInk.width
  }
}

// Shapes store two corners/endpoints, not all intermediate positions of the pointer.
export function extendStroke(stroke: Stroke, delta: Point, scale: number, shift: boolean): Stroke {
  const start = stroke.points[0]
  let { x, y } = delta
  if (stroke.shape === 'rect' || stroke.shape === 'arrow') {
    if (shift && stroke.shape === 'rect') {
      const side = Math.max(Math.abs(x), Math.abs(y))
      x = x < 0 ? -side : side
      y = y < 0 ? -side : side
    } else if (shift) {
      const turn = Math.PI / 4, angle = Math.round(Math.atan2(y, x) / turn) * turn
      const length = Math.hypot(x, y)
      x = length * Math.cos(angle); y = length * Math.sin(angle)
    }
    return { ...stroke, points: [start, { x: start.x + x, y: start.y + y }] }
  }
  const last = stroke.points.at(-1)!
  const point = { x: start.x + x, y: start.y + y }
  if (Math.hypot(last.x - point.x, last.y - point.y) * scale < 1.5) return stroke
  return { ...stroke, points: [...stroke.points, point] }
}

export function completeStroke(stroke: Stroke, scale: number): boolean {
  if (stroke.shape !== 'arrow' && stroke.shape !== 'rect') return true
  const [a, b] = stroke.points
  if (!b) return false
  const length = stroke.shape === 'arrow' ? Math.hypot(b.x - a.x, b.y - a.y) : Math.min(Math.abs(b.x - a.x), Math.abs(b.y - a.y))
  return length * scale >= 3
}

// Rendering and erasing share the same outline, including the two arrow wings.
export function inkOutline(stroke: Stroke): Point[] {
  const [a, b] = stroke.points
  if (!b) return [a, a]
  if (stroke.shape === 'rect') return [a, { x: b.x, y: a.y }, b, { x: a.x, y: b.y }, a]
  if (stroke.shape !== 'arrow') return stroke.points
  const dx = b.x - a.x, dy = b.y - a.y, length = Math.hypot(dx, dy)
  const ratio = length ? Math.min(0.45, (8 + 2.5 * (stroke.width ?? defaultInk.width)) / length) : 0
  const wing = (side: number) => ({ x: b.x - (dx + dy * side) * ratio, y: b.y - (dy - dx * side) * ratio })
  return [a, b, wing(0.55), b, wing(-0.55)]
}

function near(p: Point, a: Point, b: Point, radius: number): boolean {
  const x = b.x - a.x, y = b.y - a.y
  const u = ((p.x - a.x) * x + (p.y - a.y) * y) / (x * x + y * y || 1)
  const t = Math.min(1, Math.max(0, u))
  return (p.x - a.x - t * x) ** 2 + (p.y - a.y - t * y) ** 2 <= radius ** 2
}

function side(a: Point, b: Point, p: Point): number {
  return (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x)
}

// Sweep the full pointer segment, so fast swipes cannot skip thin strokes between events.
export function hitsInk(stroke: Stroke, from: Point, to: Point, scale: number): boolean {
  const radius = 8 / scale + (stroke.width ?? defaultInk.width) / 2
  const left = Math.min(from.x, to.x) - radius, right = Math.max(from.x, to.x) + radius
  const top = Math.min(from.y, to.y) - radius, bottom = Math.max(from.y, to.y) + radius
  const outline = inkOutline(stroke)
  for (let i = 1; i < outline.length; i++) {
    const a = outline[i - 1], b = outline[i]
    if (Math.min(a.x, b.x) > right || Math.max(a.x, b.x) < left ||
      Math.min(a.y, b.y) > bottom || Math.max(a.y, b.y) < top) continue
    if (side(a, b, from) * side(a, b, to) < 0 && side(from, to, a) * side(from, to, b) < 0) return true
    if (near(from, a, b, radius) || near(to, a, b, radius) || near(a, from, to, radius) || near(b, from, to, radius)) return true
  }
  return false
}
