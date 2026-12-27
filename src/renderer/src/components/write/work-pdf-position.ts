import type { ReadingPosition } from '../../write/work-reading-position'

/** Page wrappers are ordered vertically. Avoid forcing layout on every page on every scroll. */
export function workPdfPosition(
  scroller: HTMLDivElement, refs: Map<number, HTMLDivElement>, pages: number
): ReadingPosition & { page: number; offset: number } | undefined {
  const frame = scroller.getBoundingClientRect()
  if (!refs.size || frame.height <= 0 || !pages) return
  const y = frame.top + frame.height * 0.42
  // Sparse refs are possible during mount/unmount.
  const keys = refs.size === pages ? null : [...refs.keys()].sort((a, b) => a - b)
  let low = 0, high = refs.size - 1
  let closest: { page: number; rect: DOMRect; distance: number } | undefined
  while (low <= high) {
    const mid = Math.floor((low + high) / 2)
    const page = keys ? keys[mid] : mid + 1
    const rect = refs.get(page)?.getBoundingClientRect()
    if (!rect || rect.height <= 0 || page > pages) return
    const distance = Math.max(rect.top - y, y - rect.bottom, 0)
    if (!closest || distance < closest.distance) closest = { page, rect, distance }
    if (!distance) break
    if (y < rect.top) high = mid - 1
    else low = mid + 1
  }
  if (!closest) return
  const { page, rect } = closest
  const extent = scroller.scrollHeight - scroller.clientHeight
  return {
    page, pages, offset: (frame.top - rect.top) / rect.height,
    ratio: extent > 0 ? Math.max(0, Math.min(1, scroller.scrollTop / extent)) : 0
  }
}
