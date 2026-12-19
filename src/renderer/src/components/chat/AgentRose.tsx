import { useLayoutEffect, useRef } from 'react'
import { acquireRose, type AgentRoseState, type RoseMotion } from './agent-rose-motion'
import { rosePainter } from './agent-rose-canvas'
import { requestStreamFrame } from './stream-frame'
import { usePrefersReducedMotion } from './streaming-text-effect-client'
import './agent-rose-style.css'

export type { AgentRoseState } from './agent-rose-motion'

type Props = { state: AgentRoseState; className?: string; title?: string; motionKey?: string }

export function AgentRose({ state, className, title, motionKey }: Props) {
  const ref = useRef<HTMLCanvasElement>(null)
  const local = useRef<RoseMotion | undefined>(undefined)
  const still = usePrefersReducedMotion()
  useLayoutEffect(() => {
    const canvas = ref.current
    const ctx = canvas?.getContext('2d')
    if (!canvas || !ctx) return
    const owner = acquireRose(state, motionKey, motionKey === undefined ? local.current : undefined)
    local.current = motionKey === undefined ? owner.motion : undefined
    if (still) owner.motion.settle()
    const paint = rosePainter(canvas, ctx, owner.motion)
    let visible = typeof IntersectionObserver === 'undefined'
    let disposed = false
    let cancel: (() => void) | undefined
    function refresh(now?: number) {
      if (disposed) return
      if (!visible || document.hidden) {
        cancel?.()
        cancel = undefined
        owner.pause()
        return
      }
      if (!still && now !== undefined) owner.tick(now)
      paint()
      if (!cancel && !still && owner.motion.running) {
        cancel = requestStreamFrame(time => {
          cancel = undefined
          refresh(time)
        })
      }
    }
    const redraw = () => refresh()
    const intersection = typeof IntersectionObserver !== 'undefined' ? new IntersectionObserver(entries => {
      visible = entries[entries.length - 1].isIntersecting
      redraw()
    }) : undefined
    intersection?.observe(canvas)
    const resize = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(redraw) : undefined
    resize?.observe(canvas)
    const theme = new MutationObserver(redraw)
    theme.observe(document.documentElement, { attributes: true })
    document.addEventListener('visibilitychange', redraw)
    redraw()
    return () => {
      disposed = true
      cancel?.()
      intersection?.disconnect()
      resize?.disconnect()
      theme.disconnect()
      document.removeEventListener('visibilitychange', redraw)
      owner.release()
    }
  }, [state, motionKey, still, className])
  return <canvas ref={ref} aria-hidden="true" title={title} className={`ds-agent-rose ${className ?? ''}`} />
}
