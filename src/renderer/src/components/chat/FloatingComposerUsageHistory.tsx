import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactElement,
  type ReactNode
} from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { UsageHistoryPanel } from './UsageHistoryPanel'
import styles from './UsageHistoryPanel.module.css'

const POPOVER_MAX_WIDTH = 648
const POPOVER_MAX_HEIGHT = 720
const POPOVER_ESTIMATED_HEIGHT = 336
const POPOVER_MARGIN = 12
const POPOVER_GAP = 8

type RectEdges = Pick<DOMRect, 'bottom' | 'left' | 'right' | 'top'>

export type UsageHistoryPopoverPlacement = {
  left: number
  top: number
  width: number
  maxHeight: number
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max)
}

export function calculateUsageHistoryPopoverPlacement({
  anchorRect,
  contentRect,
  popoverHeight,
  uiScale = 1,
  viewportHeight,
  viewportWidth
}: {
  anchorRect: RectEdges
  contentRect?: Pick<DOMRect, 'left' | 'right'>
  popoverHeight: number
  uiScale?: number
  viewportHeight: number
  viewportWidth: number
}): UsageHistoryPopoverPlacement {
  const scale = Number.isFinite(uiScale) && uiScale > 0 ? uiScale : 1
  const layoutAnchorRect: RectEdges = {
    bottom: anchorRect.bottom / scale,
    left: anchorRect.left / scale,
    right: anchorRect.right / scale,
    top: anchorRect.top / scale
  }
  const layoutViewportHeight = viewportHeight / scale
  const layoutViewportWidth = viewportWidth / scale
  const viewportRight = Math.max(POPOVER_MARGIN, layoutViewportWidth - POPOVER_MARGIN)
  const layoutContentLeft = contentRect ? contentRect.left / scale : POPOVER_MARGIN
  const layoutContentRight = contentRect ? contentRect.right / scale : viewportRight
  const contentLeft = clamp(layoutContentLeft, POPOVER_MARGIN, viewportRight)
  const contentRight = clamp(layoutContentRight, contentLeft, viewportRight)
  const availableWidth = Math.max(1, contentRight - contentLeft)
  const width = Math.max(1, Math.min(POPOVER_MAX_WIDTH, availableWidth))
  const left = clamp(layoutAnchorRect.left, contentLeft, Math.max(contentLeft, contentRight - width))
  const spaceAbove = Math.max(1, layoutAnchorRect.top - POPOVER_MARGIN - POPOVER_GAP)
  const spaceBelow = Math.max(1, layoutViewportHeight - layoutAnchorRect.bottom - POPOVER_MARGIN - POPOVER_GAP)
  const viewportMaxHeight = Math.max(1, Math.min(POPOVER_MAX_HEIGHT, layoutViewportHeight - POPOVER_MARGIN * 2))
  const desiredHeight = Math.min(Math.max(1, popoverHeight), viewportMaxHeight)
  const openAbove = spaceAbove >= Math.min(desiredHeight, 360) || spaceAbove >= spaceBelow
  const maxHeight = Math.max(1, Math.min(viewportMaxHeight, openAbove ? spaceAbove : spaceBelow))
  const visibleHeight = Math.min(desiredHeight, maxHeight)
  const preferredTop = openAbove
    ? layoutAnchorRect.top - POPOVER_GAP - visibleHeight
    : layoutAnchorRect.bottom + POPOVER_GAP
  const top = clamp(
    preferredTop,
    POPOVER_MARGIN,
    Math.max(POPOVER_MARGIN, layoutViewportHeight - visibleHeight - POPOVER_MARGIN)
  )
  return { left, top, width, maxHeight }
}

function readDocumentUiScale(): number {
  if (
    typeof document === 'undefined' ||
    typeof window === 'undefined' ||
    !document.body ||
    typeof window.getComputedStyle !== 'function'
  ) return 1
  const scale = Number.parseFloat(window.getComputedStyle(document.body).zoom)
  return Number.isFinite(scale) && scale > 0 ? scale : 1
}

type Props = {
  title: string
  children: ReactNode
}

export function FloatingComposerUsageHistory({ title, children }: Props): ReactElement {
  const { t } = useTranslation('common')
  const [open, setOpen] = useState(false)
  const [placement, setPlacement] = useState<UsageHistoryPopoverPlacement | null>(null)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const popoverRef = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    if (!open) {
      setPlacement(null)
      return
    }
    const updatePlacement = (): void => {
      const button = buttonRef.current
      if (!button) return
      const contentBoundary = button.closest<HTMLElement>('[data-usage-history-boundary]')
      setPlacement(calculateUsageHistoryPopoverPlacement({
        anchorRect: button.getBoundingClientRect(),
        contentRect: contentBoundary?.getBoundingClientRect(),
        popoverHeight: popoverRef.current?.offsetHeight ?? POPOVER_ESTIMATED_HEIGHT,
        uiScale: readDocumentUiScale(),
        viewportHeight: window.innerHeight,
        viewportWidth: window.innerWidth
      }))
    }
    updatePlacement()
    const frame = window.requestAnimationFrame(updatePlacement)
    const resizeObserver = typeof ResizeObserver === 'undefined'
      ? null
      : new ResizeObserver(updatePlacement)
    if (buttonRef.current) resizeObserver?.observe(buttonRef.current)
    if (popoverRef.current) resizeObserver?.observe(popoverRef.current)
    const contentBoundary = buttonRef.current?.closest<HTMLElement>('[data-usage-history-boundary]')
    if (contentBoundary) resizeObserver?.observe(contentBoundary)
    window.addEventListener('resize', updatePlacement)
    window.addEventListener('scroll', updatePlacement, true)
    return () => {
      window.cancelAnimationFrame(frame)
      resizeObserver?.disconnect()
      window.removeEventListener('resize', updatePlacement)
      window.removeEventListener('scroll', updatePlacement, true)
    }
  }, [open])

  useEffect(() => {
    if (!open) return
    popoverRef.current?.focus({ preventScroll: true })
    const onPointerDown = (event: PointerEvent): void => {
      if (!(event.target instanceof Node)) return
      if (buttonRef.current?.contains(event.target) || popoverRef.current?.contains(event.target)) return
      setOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      setOpen(false)
      buttonRef.current?.focus()
    }
    window.addEventListener('pointerdown', onPointerDown)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  const viewportWidth = typeof window === 'undefined'
    ? POPOVER_MAX_WIDTH + POPOVER_MARGIN * 2
    : window.innerWidth
  const viewportHeight = typeof window === 'undefined'
    ? POPOVER_MAX_HEIGHT + POPOVER_MARGIN * 2
    : window.innerHeight
  const uiScale = readDocumentUiScale()
  const layoutViewportWidth = viewportWidth / uiScale
  const layoutViewportHeight = viewportHeight / uiScale
  const popoverStyle: CSSProperties = placement
    ? {
        left: placement.left,
        top: placement.top,
        width: placement.width,
        maxHeight: placement.maxHeight
      }
    : {
        left: 0,
        top: 0,
        width: Math.min(POPOVER_MAX_WIDTH, Math.max(1, layoutViewportWidth - POPOVER_MARGIN * 2)),
        maxHeight: Math.min(POPOVER_MAX_HEIGHT, Math.max(1, layoutViewportHeight - POPOVER_MARGIN * 2)),
        visibility: 'hidden'
      }

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className={`ds-composer-usage ds-no-drag flex-nowrap overflow-hidden whitespace-nowrap ${styles.trigger}`}
        title={title}
        aria-label={t('usageHistoryOpen', { defaultValue: 'Open usage history' })}
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => setOpen((value) => !value)}
      >
        {children}
      </button>
      {open && typeof document !== 'undefined' ? createPortal(
        <div
          ref={popoverRef}
          role="dialog"
          aria-modal="false"
          aria-label={t('usageHistoryTitle', { defaultValue: 'Usage history' })}
          data-usage-history-popover
          tabIndex={-1}
          className={`ds-no-drag ${styles.sheet}`}
          style={popoverStyle}
        >
          <UsageHistoryPanel onClose={() => {
            setOpen(false)
            buttonRef.current?.focus()
          }} />
        </div>,
        document.body
      ) : null}
    </>
  )
}
