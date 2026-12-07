import { useLayoutEffect, useRef, type RefObject } from 'react'
import { bodyZoom } from '../../lib/body-zoom'

type Handoff = { rect: DOMRect; restoreFocus: boolean }

// Code and Work mount different sidebar trees in the same rail. Pass only the
// painted bounds and keyboard focus across that commit, never across windows.
const handoffs = new WeakMap<Element, Handoff>()

export function useWorkspaceModeThumb(
  rootRef: RefObject<HTMLDivElement | null>,
  tabRefs: RefObject<Array<HTMLButtonElement | null>>,
  selectedIndex: number
): RefObject<HTMLSpanElement | null> {
  const thumbRef = useRef<HTMLSpanElement>(null)

  useLayoutEffect(() => {
    const root = rootRef.current
    const thumb = thumbRef.current
    const tab = tabRefs.current[selectedIndex]
    if (!root || !thumb || !tab) return
    const rail = root.closest('[data-workbench-left-sidebar]') ?? root
    const previous = handoffs.get(rail)
    handoffs.delete(rail)
    let motion: Animation | undefined
    let alignedLeft: number | undefined
    let alignedWidth: number | undefined

    const align = (): DOMRect => {
      const target = tab.getBoundingClientRect()
      const zoom = bodyZoom()
      const left = (target.left - root.getBoundingClientRect().left) / zoom
      const width = target.width / zoom
      if (alignedLeft !== left || alignedWidth !== width) {
        motion?.cancel()
        alignedLeft = left
        alignedWidth = width
        thumb.style.left = left + 'px'
        thumb.style.width = width + 'px'
      }
      thumb.dataset.ready = 'true'
      return target
    }

    const target = align()
    if (previous?.restoreFocus && document.activeElement === document.body) tab.focus({ preventScroll: true })
    if (previous?.rect.width && target.width && thumb.animate &&
        !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      const offset = (previous.rect.left - target.left) / bodyZoom()
      const scale = previous.rect.width / target.width
      if (Math.abs(offset) > 0.25 || Math.abs(scale - 1) > 0.005) {
        motion = thumb.animate([
          { transform: `translateX(${offset}px) scaleX(${scale})` },
          { transform: 'none' }
        ], { duration: 165, easing: 'cubic-bezier(.2, .8, .2, 1)' })
      }
    }

    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(align)
    observer?.observe(root)
    for (const button of tabRefs.current) if (button) observer?.observe(button)
    return () => {
      observer?.disconnect()
      const source = { rect: thumb.getBoundingClientRect(), restoreFocus: root.contains(document.activeElement) }
      handoffs.set(rail, source)
      queueMicrotask(() => { if (handoffs.get(rail) === source) handoffs.delete(rail) })
      motion?.cancel()
    }
  }, [rootRef, tabRefs, selectedIndex])

  return thumbRef
}
