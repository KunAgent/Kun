import { clamp, zoomAround, type Point, type View } from './canvas-model'

type Wheel = Pick<WheelEvent, 'deltaMode' | 'deltaX' | 'deltaY' | 'ctrlKey' | 'metaKey'>
export function wheelView(view: View, event: Wheel, anchor: Point, scale: number, height: number): View {
  const unit = event.deltaMode === 1 ? 18 : event.deltaMode === 2 ? height : 1
  const dy = event.deltaY * unit
  if (event.ctrlKey || event.metaKey) {
    const factor = Math.exp(-clamp(dy, -300, 300) * (event.ctrlKey ? .008 : .002))
    return zoomAround(view, anchor, view.zoom * factor, Math.min(.05, view.zoom))
  }
  return { ...view, x: view.x - event.deltaX * unit / scale, y: view.y - dy / scale }
}

export function gridStep(zoom: number): number {
  return 24 * zoom * 2 ** -Math.round(Math.log2(zoom))
}
export function transform(view: View): string {
  return `translate(${view.x}px, ${view.y}px) scale(${view.zoom})`
}

// Keep a pinch cached when its inertial tail crosses the starting zoom. A
// plain pan must never lower resolution. The .ic-plane counter-scale only
// affects rasterization: pointer coordinates and persisted zoom stay logical.
export function zoomCache(zoom: number, initial: number, cached: boolean, dense: boolean) {
  if (zoom === initial && !cached) return 'none'
  if (dense) return zoom > .2 && zoom < .95 ? 'half' : 'none'
  return zoom > .36 && zoom < .66 ? 'normal' : 'none'
}

// Keep the transient viewport out of the document. Only the latest input in a
// frame is painted. A new destination supersedes the previous idle callback.
export function createCamera(paint: (v: View) => void, commit: (v: View) => void) {
  let pending: View | undefined, frame = 0, timer = 0
  function cancel(): void {
    cancelAnimationFrame(frame)
    window.clearTimeout(timer)
    frame = 0
    pending = undefined
  }
  function flush(): void {
    if (!pending) return
    const next = pending
    cancel()
    paint(next)
    commit(next)
  }
  function move(next: View, wheel = false): void {
    pending = next
    if (!frame) frame = requestAnimationFrame(() => {
      frame = 0
      if (pending) paint(pending)
    })
    window.clearTimeout(timer)
    if (wheel) timer = window.setTimeout(flush, 110)
  }
  return { move, cancel, flush, current: (fallback: View) => pending ?? fallback }
}
