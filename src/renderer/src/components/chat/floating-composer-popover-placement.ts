export type ComposerPopoverAnchorRect = Pick<DOMRect, 'bottom' | 'left' | 'right' | 'top'>

export type ComposerPopoverPlacement = {
  left: number
  top: number
  width: number
  maxHeight: number
}

type ComposerPopoverPlacementOptions = {
  horizontalBounds?: Pick<DOMRect, 'left' | 'right'>
  anchorRect: ComposerPopoverAnchorRect
  popoverHeight: number
  viewportHeight: number
  viewportWidth: number
  preferredWidth: number
  maximumHeight: number
  margin?: number
  gap?: number
  coordinateScale?: number
  align?: 'start' | 'center' | 'end'
  preferredSide?: 'above' | 'below'
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max)
}

export function calculateComposerPopoverPlacement({
  anchorRect,
  horizontalBounds,
  popoverHeight,
  viewportHeight,
  viewportWidth,
  preferredWidth,
  maximumHeight,
  margin = 12,
  gap = 8,
  coordinateScale = 1,
  align = 'center',
  preferredSide = 'above'
}: ComposerPopoverPlacementOptions): ComposerPopoverPlacement {
  const scale = Number.isFinite(coordinateScale) && coordinateScale > 0 ? coordinateScale : 1
  const normalizedAnchorRect = {
    bottom: anchorRect.bottom / scale,
    left: anchorRect.left / scale,
    right: anchorRect.right / scale,
    top: anchorRect.top / scale
  }
  const normalizedViewportHeight = viewportHeight / scale
  const normalizedViewportWidth = viewportWidth / scale
  const viewportRight = normalizedViewportWidth - margin
  const start = Math.max(margin, (horizontalBounds?.left ?? 0) / scale)
  const end = Math.min(viewportRight, (horizontalBounds?.right ?? viewportWidth) / scale)
  const minLeft = end > start ? start : margin
  const maxRight = end > start ? end : viewportRight
  const width = Math.min(preferredWidth, Math.max(1, maxRight - minLeft))
  const alignedLeft = align === 'start' ? normalizedAnchorRect.left : align === 'end'
    ? normalizedAnchorRect.right - width
    : (normalizedAnchorRect.left + normalizedAnchorRect.right - width) / 2
  const left = clamp(
    alignedLeft,
    minLeft,
    Math.max(minLeft, maxRight - width)
  )
  const contentHeight = Math.max(1, popoverHeight)
  const targetHeight = Math.min(contentHeight, maximumHeight)
  const spaceAbove = Math.max(1, normalizedAnchorRect.top - margin - gap)
  const spaceBelow = Math.max(
    1,
    normalizedViewportHeight - normalizedAnchorRect.bottom - margin - gap
  )
  const openAbove = preferredSide === 'above'
    ? spaceAbove >= targetHeight || spaceAbove >= spaceBelow
    : spaceBelow < targetHeight && spaceAbove > spaceBelow
  const availableHeight = openAbove ? spaceAbove : spaceBelow
  const maxHeight = Math.min(maximumHeight, availableHeight)
  const visibleHeight = Math.min(contentHeight, maxHeight)
  const preferredTop = openAbove
    ? normalizedAnchorRect.top - gap - visibleHeight
    : normalizedAnchorRect.bottom + gap
  const top = clamp(
    preferredTop,
    margin,
    Math.max(margin, normalizedViewportHeight - margin - visibleHeight)
  )

  return { left, top, width, maxHeight }
}
