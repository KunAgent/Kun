import { useCallback, useLayoutEffect, useRef, type RefObject } from 'react'
import { bodyZoom } from '../../lib/body-zoom'

/** Capture the visible pill before revealing a tab, then move it to the new
 * anchor. CSS keeps both its size and position in sync with any later reflow. */
export function useRightTabHighlight(): {
  ref: RefObject<HTMLSpanElement | null>
  reveal: (target: HTMLElement, animate: boolean) => void
} {
  const highlight = useRef<HTMLSpanElement>(null)
  const anchor = useRef<HTMLElement | null>(null)
  const motion = useRef<Animation | null>(null)

  const reveal = useCallback((target: HTMLElement, animate: boolean): void => {
    const pill = highlight.current
    const changed = anchor.current !== target
    const from = changed && animate && anchor.current?.isConnected ? pill?.getBoundingClientRect() : null
    target.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
    if (!animate) motion.current?.cancel()
    if (!changed || !pill?.animate || !CSS.supports('anchor-scope: --right-tab')) return
    motion.current?.cancel()
    anchor.current?.removeAttribute('data-highlight-anchor')
    target.setAttribute('data-highlight-anchor', '')
    anchor.current = target
    if (!from?.width || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return

    const to = target.getBoundingClientRect()
    if (!to.width) return
    const offset = (from.left - to.left) / bodyZoom()
    const scale = from.width / to.width
    motion.current = pill.animate([
      { transform: `translateX(${offset}px) scaleX(${scale})` },
      { transform: 'none' }
    ], { duration: 160, easing: 'cubic-bezier(.2, .8, .2, 1)' })
  }, [])
  useLayoutEffect(() => () => {
    motion.current?.cancel()
    anchor.current?.removeAttribute('data-highlight-anchor')
    anchor.current = null
  }, [])
  return { ref: highlight, reveal }
}
