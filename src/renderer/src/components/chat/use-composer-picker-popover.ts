import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type RefObject
} from 'react'
import { calculateComposerPopoverPlacement } from './floating-composer-popover-placement'
import { bodyZoom } from '../../lib/body-zoom'

type UseComposerPickerPopoverOptions = {
  open: boolean
  onClose: () => void
  preferredWidth: number
  horizontalBoundarySelector?: string
  estimatedHeight: number
  maximumHeight?: number
  align?: 'start' | 'center' | 'end'
  preferredSide?: 'above' | 'below'
}

type ComposerPickerPopover = {
  triggerRef: RefObject<HTMLButtonElement | null>
  menuRef: RefObject<HTMLDivElement | null>
  menuStyle: CSSProperties
}

/**
 * Positions a composer picker menu portaled to document.body so it cannot be
 * clipped by `overflow: hidden` ancestors (which hides overflow for narrow layouts).
 * Handles outside-pointer-down close, Escape close with focus return, and
 * resize/scroll repositioning.
 */
export function useComposerPickerPopover({
  open,
  onClose,
  preferredWidth,
  estimatedHeight,
  horizontalBoundarySelector,
  maximumHeight = 420,
  align,
  preferredSide
}: UseComposerPickerPopoverOptions): ComposerPickerPopover {
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const menuRef = useRef<HTMLDivElement | null>(null)
  const [menuStyle, setMenuStyle] = useState<CSSProperties>({})

  const updatePosition = useCallback((): void => {
    const rect = triggerRef.current?.getBoundingClientRect()
    if (!rect) return
    const placement = calculateComposerPopoverPlacement({
      anchorRect: rect,
      horizontalBounds: horizontalBoundarySelector ? triggerRef.current?.closest(horizontalBoundarySelector)?.getBoundingClientRect() : undefined,
      popoverHeight: menuRef.current?.offsetHeight ?? estimatedHeight,
      viewportHeight: window.innerHeight,
      viewportWidth: window.innerWidth,
      preferredWidth,
      maximumHeight,
      align,
      preferredSide,
      coordinateScale: bodyZoom()
    })
    setMenuStyle((previous) => previous.left === placement.left && previous.top === placement.top &&
      previous.width === placement.width && previous.maxHeight === placement.maxHeight ? previous : placement)
  }, [align, estimatedHeight, horizontalBoundarySelector, maximumHeight, preferredSide, preferredWidth])

  useLayoutEffect(() => {
    if (!open) return
    updatePosition()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(updatePosition)
    if (menuRef.current) observer?.observe(menuRef.current)
    if (triggerRef.current) observer?.observe(triggerRef.current)
    const boundary = horizontalBoundarySelector && triggerRef.current?.closest(horizontalBoundarySelector)
    if (boundary) observer?.observe(boundary)
    // jsdom/node test stubs may not provide rAF — position once and move on.
    const frame = typeof window.requestAnimationFrame === 'function'
      ? window.requestAnimationFrame(updatePosition)
      : null
    const closeOnPointerDown = (event: PointerEvent): void => {
      const target = event.target
      if (!(target instanceof Node)) {
        onClose()
        return
      }
      if (triggerRef.current?.contains(target) || menuRef.current?.contains(target)) return
      onClose()
    }
    const closeOnEscape = (event: globalThis.KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      event.preventDefault()
      onClose()
      triggerRef.current?.focus()
    }
    window.addEventListener('pointerdown', closeOnPointerDown)
    window.addEventListener('keydown', closeOnEscape)
    window.addEventListener('resize', updatePosition)
    window.addEventListener('scroll', updatePosition, true)
    return () => {
      observer?.disconnect()
      if (frame !== null && typeof window.cancelAnimationFrame === 'function') {
        window.cancelAnimationFrame(frame)
      }
      window.removeEventListener('pointerdown', closeOnPointerDown)
      window.removeEventListener('keydown', closeOnEscape)
      window.removeEventListener('resize', updatePosition)
      window.removeEventListener('scroll', updatePosition, true)
    }
  }, [open, onClose, updatePosition, horizontalBoundarySelector])

  return { triggerRef, menuRef, menuStyle }
}
