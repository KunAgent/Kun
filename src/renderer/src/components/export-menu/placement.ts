import { autoUpdate } from '@floating-ui/dom'
import { bodyZoom, toLayoutPx } from '../../lib/body-zoom'

export type Point = { x: number; y: number }
export type Placement = 'bottom-end' | 'bottom-start' | 'top-start' | 'side'

// Only defer a row change inside the triangle from the last active-row sample
// to the near edge of the flyout. Never delay a reversal, click or key press.
export function approachingPanel(origin: Point, previousX: number, point: Point, panel: DOMRect): boolean {
  const edge = origin.x >= panel.right ? panel.right : panel.left
  const distance = edge - origin.x
  if (!distance || (point.x - previousX) * distance < 0) return false
  const progress = (point.x - origin.x) / distance
  if (progress <= 0 || progress > 1) return false
  const top = origin.y + (panel.top - origin.y - 5) * progress
  const bottom = origin.y + (panel.bottom - origin.y + 5) * progress
  return point.y >= top - 2 && point.y <= bottom + 2
}

// A manual popover escapes the canvas transform and clipping, but keeps its
// DOM ancestry for the existing outside-click checks, theme and focus styles.
export function positionMenu(anchor: HTMLElement, panel: HTMLElement, placement: Placement, flyoutWidth?: number): () => void {
  const parentMenu = placement === 'side' ? anchor.closest<HTMLElement>('[role="menu"]') : null
  panel.showPopover?.()
  const update = (): void => {
    const rect = anchor.getBoundingClientRect()
    const zoom = bodyZoom()
    const gap = 7 * zoom
    const right = window.innerWidth - gap
    const bottom = window.innerHeight - gap
    const px = (value: number): string => `${toLayoutPx(value, zoom)}px`
    let x: number, y: number
    if (parentMenu) {
      const parent = parentMenu.getBoundingClientRect()
      const left = parent.left - 2 * gap
      const rightSpace = right - parent.right - gap
      const placeLeft = parentMenu.dataset.side === 'left'
      panel.style.maxWidth = px(Math.max(0, placeLeft ? left : rightSpace))
      panel.style.maxHeight = px(bottom - gap)
      x = placeLeft ? parent.left - gap - panel.getBoundingClientRect().width : parent.right + gap
      y = rect.top - 6 * zoom
    } else {
      // Reserve space before hover so opening a group never moves the row under the pointer.
      const reserve = flyoutWidth ? Math.min(flyoutWidth * zoom, (right - 2 * gap) / 2) : 0
      panel.style.maxWidth = px(right - gap - (reserve ? reserve + gap : 0))
      const width = panel.getBoundingClientRect().width
      x = placement === 'bottom-end' ? rect.right - width : rect.left
      if (reserve) {
        const onLeft = x >= reserve + 2 * gap || x - gap >= right - x - width
        panel.dataset.side = onLeft ? 'left' : 'right'
        const minWidth = Math.min(reserve, 170 * zoom)
        x = onLeft ? Math.max(x, minWidth + 2 * gap) : Math.min(x, right - width - gap - minWidth)
      }
      const above = rect.top - gap * 2
      const below = bottom - rect.bottom - gap
      const height = (panel.scrollHeight + 2) * zoom
      const up = placement === 'top-start' ? above >= height || above > below : below < height && above > below
      const available = Math.max(up ? above : below, Math.min(140 * zoom, bottom - gap))
      panel.style.maxHeight = px(available)
      y = up ? rect.top - gap - Math.min(height, available) : rect.bottom + gap
    }
    const bounds = panel.getBoundingClientRect()
    panel.style.left = px(Math.max(gap, Math.min(x, right - bounds.width)))
    panel.style.top = px(Math.max(gap, Math.min(y, bottom - bounds.height)))
  }
  const stop = autoUpdate(anchor, panel, update)
  return () => {
    stop()
    if (panel.isConnected) panel.hidePopover?.()
  }
}
