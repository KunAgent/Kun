import { useLayoutEffect, useRef, type PointerEventHandler } from 'react'
import { captureResizePointer, WORKBENCH_RESIZE_CLASS } from './workbench-layout-storage'

/** Keep the starting width and layout constraints fixed for one drag, across renders. */
export function useLeftSidebarResize(
  width: number,
  onResize: (requestedWidth: number) => void
): PointerEventHandler<HTMLDivElement> {
  const stop = useRef<(() => void) | null>(null)
  useLayoutEffect(() => () => stop.current?.(), [])

  return (event) => {
    if (event.button !== 0 || stop.current) return
    event.preventDefault()
    const { currentTarget, pointerId, clientX } = event
    const release = captureResizePointer(currentTarget, pointerId)
    const { style, classList } = document.body
    const { cursor, userSelect } = style
    classList.add(WORKBENCH_RESIZE_CLASS)
    style.cursor = 'col-resize'
    style.userSelect = 'none'

    const move = (e: PointerEvent): void => {
      if (e.pointerId === pointerId) onResize(width + (e.clientX - clientX))
    }
    const end = (e?: PointerEvent): void => {
      if (e && e.pointerId !== pointerId) return
      stop.current = null
      currentTarget.removeEventListener('lostpointercapture', end)
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', end)
      window.removeEventListener('pointercancel', end)
      release()
      classList.remove(WORKBENCH_RESIZE_CLASS)
      style.cursor = cursor
      style.userSelect = userSelect
    }
    stop.current = end
    currentTarget.addEventListener('lostpointercapture', end)
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', end)
    window.addEventListener('pointercancel', end)
  }
}
