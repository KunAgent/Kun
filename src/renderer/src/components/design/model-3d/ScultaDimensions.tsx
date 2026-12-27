import { useLayoutEffect, useRef, type ReactElement } from 'react'
import { Box3, Vector3 } from 'three'
import type { ScultaReport } from '@shared/design-sculta'
import type { ModelRuntime } from './model-viewer'

// Sculta XYZ (Z-up) becomes X,Z,Y in the GLB. Project the outside edges of
// the single part's bounding box, not fixed screen-space labels on the model.
export function ScultaDimensions({ runtime, report }: { runtime: ModelRuntime; report: ScultaReport }): ReactElement {
  const ref = useRef<HTMLCanvasElement>(null)
  useLayoutEffect(() => {
    const overlay = ref.current
    const ctx = overlay?.getContext('2d')
    if (!overlay || !ctx) return
    const { controls, camera, root } = runtime
    const { min, max } = new Box3().setFromObject(root)
    const { size } = report.parts[0]
    const dimensions = [size[0], size[2], size[1]]
    let frame = 0
    function paint() {
      frame = 0
      if (!overlay || !ctx) return
      const w = overlay.clientWidth, h = overlay.clientHeight
      const ratio = Math.min(window.devicePixelRatio || 1, 2)
      overlay.width = w * ratio
      overlay.height = h * ratio
      ctx.scale(ratio, ratio)
      camera.updateMatrixWorld()
      const points = Array.from({ length: 8 }, (_, i) => {
        const p = new Vector3(i & 1 ? max.x : min.x, i & 2 ? max.y : min.y, i & 4 ? max.z : min.z).project(camera)
        return { x: (p.x + 1) * w / 2, y: (1 - p.y) * h / 2, z: p.z }
      })
      if (points.some(p => p.z < -1 || p.z > 1)) return
      const labels: { x: number; y: number; half: number }[] = []
      ctx.font = '500 12px system-ui'
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      for (const axis of [0, 2, 1]) {
        const text = `${Number(dimensions[axis].toPrecision(6))} ${report.unit}`
        const half = ctx.measureText(text).width / 2 + 7
        const bit = 1 << axis
        for (let i = 0; i < 8; i++) {
          if (i & bit) continue
          const a = points[i], b = points[i | bit]
          const dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy)
          if (len < 32) continue
          const side = (p: typeof a) => ((p.x - a.x) * dy - (p.y - a.y) * dx) / len
          const sign = points.every(p => side(p) < .1) ? 1 : points.every(p => side(p) > -.1) ? -1 : 0
          if (!sign) continue
          const nx = sign * dy / len, ny = -sign * dx / len
          const offset = 22 + Math.abs(nx) * half
          const x = (a.x + b.x) / 2 + nx * offset, y = (a.y + b.y) / 2 + ny * offset
          if (x < half + 4 || x > w - half - 4 || y < 57 || y > h - 46 ||
              labels.some(l => Math.abs(l.x - x) < half + l.half + 4 && Math.abs(l.y - y) < 26)) continue
          labels.push({ x, y, half })
          ctx.strokeStyle = '#5073bd'
          ctx.beginPath()
          for (const p of [a, b]) {
            ctx.moveTo(p.x + nx * 4, p.y + ny * 4)
            ctx.lineTo(p.x + nx * (offset + 5), p.y + ny * (offset + 5))
          }
          ctx.moveTo(a.x + nx * offset, a.y + ny * offset)
          ctx.lineTo(b.x + nx * offset, b.y + ny * offset)
          ctx.stroke()
          ctx.fillStyle = '#f7faff'
          ctx.beginPath()
          ctx.roundRect(x - half, y - 10, half * 2, 20, 5)
          ctx.fill()
          ctx.fillStyle = '#244a9c'
          ctx.fillText(text, x, y)
          break
        }
      }
    }
    const draw = () => { if (!frame) frame = requestAnimationFrame(paint) }
    const observer = new ResizeObserver(draw)
    observer.observe(overlay)
    controls.addEventListener('change', draw)
    draw()
    return () => {
      observer.disconnect()
      controls.removeEventListener('change', draw)
      cancelAnimationFrame(frame)
    }
  }, [runtime, report])
  return <canvas ref={ref} aria-hidden className="pointer-events-none absolute inset-0 h-full w-full" />
}
