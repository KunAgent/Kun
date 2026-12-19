import { samples, type RoseMotion } from './agent-rose-motion'

function drawMark(ctx: CanvasRenderingContext2D, mark: 'done' | 'error', progress: number, alpha: number) {
  if (!progress) return
  ctx.globalAlpha = alpha
  ctx.lineWidth = 4.8
  ctx.beginPath()
  if (mark === 'done') {
    const first = Math.hypot(10, 10)
    const distance = progress * (first + 29)
    ctx.moveTo(17, 33)
    const t = Math.min(1, distance / first)
    ctx.lineTo(17 + 10 * t, 33 + 10 * t)
    if (distance > first) {
      const u = progress === 1 ? 1 : (distance - first) / 29
      ctx.lineTo(27 + 20 * u, 43 - 21 * u)
    }
  } else {
    const d = Math.min(22, progress * 44)
    ctx.moveTo(21, 21)
    ctx.lineTo(21 + d, 21 + d)
    if (progress > .5) {
      const e = (progress - .5) * 44
      ctx.moveTo(43, 21)
      ctx.lineTo(43 - e, 21 + e)
    }
  }
  ctx.stroke()
}

function point(path: number[][], phase: number): [number, number] {
  const i = Math.floor(phase)
  const f = phase - i
  const a = path[i % samples]
  const b = path[(i + 1) % samples]
  return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f]
}

export function rosePainter(canvas: HTMLCanvasElement, ctx: CanvasRenderingContext2D, motion: RoseMotion) {
  let ink = ''
  let surface = ''
  let colors: string[] = []
  return () => {
    const style = getComputedStyle(canvas)
    if (!colors.length || ink !== style.color || surface !== style.borderTopColor) {
      ink = style.color
      surface = style.borderTopColor
      // Both theme tokens resolve to sRGB. Bake opacity into the color, not the stroke:
      // overlapping round caps must not accumulate opacity.
      const fg = ink.match(/[\d.]+/g)?.map(Number) ?? [0, 0, 0]
      const bg = surface.match(/[\d.]+/g)?.map(Number) ?? [255, 255, 255]
      colors = Array.from({ length: 256 }, (_, i) => {
        const weight = .16 + .84 * (i / 255) ** 1.6
        return `rgb(${[0, 1, 2].map(c => Math.round(bg[c] + (fg[c] - bg[c]) * weight)).join(',')})`
      })
    }
    const scale = Math.max(2, Math.min(3, window.devicePixelRatio || 1))
    const size = Math.ceil((canvas.clientWidth || 24) * scale)
    if (canvas.width !== size || canvas.height !== size) canvas.width = canvas.height = size
    ctx.setTransform(size / 64, 0, 0, size / 64, 0, 0)
    ctx.clearRect(0, 0, 64, 64)
    ctx.lineCap = ctx.lineJoin = 'round'
    if (motion.opacity > 0) {
      ctx.save()
      ctx.translate(32, 32)
      ctx.rotate(motion.angle)
      ctx.strokeStyle = ink
      ctx.lineWidth = 2.8
      ctx.globalAlpha = .16 * motion.track * motion.opacity
      ctx.beginPath()
      for (const [x, y] of motion.path) ctx.lineTo(x, y)
      ctx.closePath()
      ctx.stroke()
      ctx.globalAlpha = motion.opacity
      const length = samples * motion.tail
      const steps = Math.ceil(length)
      const start = samples + motion.phase - length
      let prev = point(motion.path, start)
      for (let i = 1; i <= steps; ++i) {
        const s = i / steps
        const next = point(motion.path, start + s * length)
        ctx.strokeStyle = colors[Math.round(s * 255)]
        ctx.lineWidth = 2.8 + 2.4 * s ** 1.1
        ctx.beginPath()
        ctx.moveTo(...prev)
        ctx.lineTo(...next)
        ctx.stroke()
        prev = next
      }
      ctx.restore()
    }
    ctx.strokeStyle = ink
    const old = motion.outgoing
    if (old) drawMark(ctx, old.mark, old.progress, old.alpha)
    if (motion.mark) {
      ctx.translate(motion.shake, 0)
      drawMark(ctx, motion.mark, motion.progress, 1)
    }
  }
}
