import { useCallback, useLayoutEffect, useRef, type RefObject } from 'react'
import { transform } from './canvas-camera'
import type { Card, Size, View } from './canvas-model'

// The focused surface reflows once. Animate only the compositor transform,
// matching the card's old screen rectangle to its new one (including fixed ink).
export function useCanvasFlight(stage: RefObject<HTMLDivElement | null>, target: Card | undefined, view: View, frame: Size | undefined, active: boolean): () => void {
  const requested = useRef(false)
  const previous = useRef<{ target?: Card; view: View; frame?: Size }>(undefined)
  const flight = useRef<Animation | undefined>(undefined)
  useLayoutEffect(() => {
    const el = stage.current
    const old = previous.current
    previous.current = active ? { target, view, frame } : undefined
    const navigate = requested.current
    requested.current = false
    if (!active || !el || !old || (!navigate && old.target?.id === target?.id) || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return
    const world = el.querySelector<HTMLElement>('.ic-world')
    if (!world || !world.animate) return
    flight.current?.cancel()
    const timing = { duration: 310, easing: 'cubic-bezier(.22,.8,.22,1)' }
    let from: string
    if (target && frame) {
      const { x, y, zoom } = old.view
      if (old.target) {
        const direction = Math.sign(target.x - old.target.x || target.y - old.target.y)
        from = transform({ ...view, x: view.x + direction * el.clientWidth * .28 })
      } else {
        from = `translate(${x + target.x * zoom}px, ${y + target.y * zoom}px) scale(${zoom * target.width / frame.width}, ${zoom * target.height / frame.height})`
      }
    } else if (old.target && old.frame && !target) {
      const c = old.target
      const sx = old.frame.width * old.view.zoom / c.width
      const sy = old.frame.height * old.view.zoom / c.height
      // A folded section has no visible card to animate back into. Scaling
      // the entire board to its hidden position would also move unrelated cards.
      const card = world.querySelector<HTMLElement>(`[data-window="${CSS.escape(c.id)}"]`)
      if (!card || card.inert || c.collapsed) return
      // Webviews and terminal layers can exhaust the tile budget even below
      // the dense-board threshold. Animate the returning card only, without
      // reparenting a live guest or changing the resolution of ordinary pans.
      if (el.parentElement?.dataset.dense === 'true' || world.querySelector('webview, .canvas-terminal')) {
        const x = (old.view.x - view.x) / view.zoom, y = (old.view.y - view.y) / view.zoom
        const start = `translate(${x}px,${y}px) scale(${sx / view.zoom},${sy / view.zoom})`
        const top = { transformOrigin: '0 0', zIndex: '2147483647' }
        flight.current = card.animate([{ ...top, transform: start }, { ...top, transform: card.style.transform }], timing)
        return
      }
      from = `translate(${old.view.x - c.x * sx}px, ${old.view.y - c.y * sy}px) scale(${sx}, ${sy})`
    } else if (navigate && !target) {
      from = transform(old.view)
    } else return
    flight.current = world.animate([{ transform: from }, { transform: transform(view) }], timing)
  }, [active, stage, target, view, frame])
  useLayoutEffect(() => {
    const cancel = () => flight.current?.cancel()
    window.addEventListener('pointerdown', cancel, true)
    window.addEventListener('wheel', cancel, true)
    window.addEventListener('keydown', cancel, true)
    return () => {
      cancel()
      window.removeEventListener('pointerdown', cancel, true)
      window.removeEventListener('wheel', cancel, true)
      window.removeEventListener('keydown', cancel, true)
    }
  }, [])
  return useCallback(() => { requested.current = true }, [])
}
