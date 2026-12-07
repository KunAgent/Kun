import { useLayoutEffect, useRef, type RefObject } from 'react'

/** Keep one highlight under the active tab, even in wrapped lists and horizontally
 * scrolled strips. Only a change of selection moves it. A resize places it directly. */
export function useSlidingTabIndicator(
  listRef: RefObject<HTMLElement | null>,
  tabRefs: RefObject<Array<HTMLElement | null>>,
  activeIndex: number,
  itemCount: number
): RefObject<HTMLSpanElement | null> {
  const indicator = useRef<HTMLSpanElement>(null)
  const selected = useRef<HTMLElement | null>(null)
  const animation = useRef<Animation | null>(null)

  useLayoutEffect(() => {
    const list = listRef.current
    const pill = indicator.current
    if (!list || !pill) return
    const tab = tabRefs.current?.[activeIndex]
    let bounds = ''
    const place = (): void => {
      if (!tab?.offsetWidth || !tab.offsetHeight) {
        animation.current?.cancel()
        selected.current = null
        list.removeAttribute?.('data-indicator')
        bounds = ''
        return
      }
      const { offsetLeft: x, offsetTop: y, offsetWidth: width, offsetHeight: height } = tab
      const next = [x, y, width, height, list.clientWidth].join(',')
      if (next === bounds) return
      bounds = next
      // Read the interpolated rectangle before cancelling an interrupted move.
      const from = selected.current && selected.current !== tab && typeof pill.animate === 'function' &&
        !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
        ? pill.getBoundingClientRect() : null
      animation.current?.cancel()
      selected.current = tab
      if (x < list.scrollLeft) list.scrollLeft = x
      else if (x + width > list.scrollLeft + list.clientWidth) list.scrollLeft = x + width - list.clientWidth
      Object.assign(pill.style, { left: x + 'px', top: y + 'px', width: width + 'px', height: height + 'px' })
      list.dataset.indicator = 'ready'
      if (!from?.width || !from.height) return
      const to = pill.getBoundingClientRect()
      if (!to.width || !to.height) return
      const dx = (from.left - to.left) * width / to.width
      const dy = (from.top - to.top) * height / to.height
      animation.current = pill.animate([
        { transform: `translate(${dx}px, ${dy}px) scale(${from.width / to.width}, ${from.height / to.height})` },
        { transform: 'none' }
      ], { duration: 180, easing: 'cubic-bezier(.32,.72,0,1)' })
    }
    place()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(place)
    observer.observe(list)
    for (const item of tabRefs.current ?? []) if (item) observer.observe(item)
    return () => observer.disconnect()
  }, [activeIndex, itemCount, listRef, tabRefs])

  useLayoutEffect(() => () => {
    animation.current?.cancel()
    selected.current = null
  }, [])
  return indicator
}
