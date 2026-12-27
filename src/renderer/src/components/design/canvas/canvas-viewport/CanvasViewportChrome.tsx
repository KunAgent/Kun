import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactElement, type ReactNode, type RefObject } from 'react'
import { SidebarTitlebarToggleButton } from '../../../sidebar/SidebarPrimitives'
import { BoardNavigator } from '../board-nav/BoardNavigator'
import type { BoardGroup } from '../board-nav/board-navigation'
import { CanvasMinimap } from '../CanvasMinimap'
import { PptImageSlotToggle } from '../PptImageSlotToggle'
import { useCanvasInspectorStore } from '../../../../design/canvas/canvas-inspector-store'
import { useCanvasViewportStore } from '../../../../design/canvas/canvas-viewport-store'

/** Below this host width the view controls drop under the toolbar instead of sharing its row. */
const STACKED_CHROME_WIDTH = 470

/** Host-provided pieces of the floating chrome (the Code whiteboard panel supplies these). */
export type CanvasViewportChromeSlots = {
  /** Drawing title shown on the toolbar's menu button. */
  title?: string
  /** Replaces the toolbar on a read-only canvas (preview badge, continue actions). */
  notice?: ReactNode
  /** Host buttons appended to the top-right view controls (focus, collapse). */
  actions?: ReactNode
}

/**
 * Floating canvas chrome: the tool bar and sidebar toggle share the top-left
 * row, view controls sit top-right, and the optional minimap stays above the
 * inspector drawer at the bottom-left.
 */
export function CanvasViewportChrome({
  leftSidebarCollapsed,
  onToggleLeftSidebar,
  sidebarExpandLabel,
  sidebarCollapseLabel,
  minimapEnabled,
  uiScale,
  fitDesignTools,
  review,
  bottomInset,
  toolbar,
  viewControls,
  children
}: {
  leftSidebarCollapsed?: boolean
  onToggleLeftSidebar?: () => void
  sidebarExpandLabel: string
  sidebarCollapseLabel: string
  minimapEnabled: boolean
  uiScale: number
  fitDesignTools?: boolean
  review?: { groups: BoardGroup[]; viewport: RefObject<HTMLDivElement | null>; pageKey: string; onModify?: (prompt: string) => void }
  /** Space taken at the bottom by the inspector drawer or motion dock. */
  bottomInset: number
  toolbar?: ReactNode
  viewControls?: ReactNode
  children?: ReactNode
}): ReactElement {
  const minimapVisible = useCanvasInspectorStore((s) => s.minimapVisible)
  const width = useCanvasViewportStore((s) => s.containerWidth)
  const height = useCanvasViewportStore((s) => s.containerHeight)
  const left = useRef<HTMLDivElement>(null)
  const right = useRef<HTMLDivElement>(null)
  const [tools, setTools] = useState({ left: 0, right: 0 })
  useLayoutEffect(() => {
    if (!fitDesignTools || !left.current || !right.current || typeof ResizeObserver === 'undefined') return
    const measure = (): void => setTools({ left: left.current?.offsetWidth ?? 0, right: right.current?.offsetWidth ?? 0 })
    const observer = new ResizeObserver(measure)
    observer.observe(left.current)
    observer.observe(right.current)
    measure()
    return () => observer.disconnect()
  }, [fitDesignTools])
  const topSpace = width - 2 * (Math.max(tools.left, tools.right) * uiScale + 24)
  const short = height < 540
  const stacked = !review && (width < STACKED_CHROME_WIDTH || (fitDesignTools && (tools.left + tools.right) * uiScale + 36 > width))
  const toolbarScale = fitDesignTools && width > 24 && tools.left ? Math.min(uiScale, (width - 24) / tools.left) : uiScale
  // Each side is positioned on its own: the scale transform shrinks the pills
  // visually but not their layout box, so a shared flex row would wrap early.
  const topLeftStyle: CSSProperties = { transform: `scale(${toolbarScale})`, transformOrigin: 'top left' }
  const topRightStyle: CSSProperties = { transform: `scale(${uiScale})`, transformOrigin: 'top right' }
  return (
    <>
      <div data-review-chrome className="pointer-events-none absolute left-3 top-3 z-[41] flex min-w-0 items-start">
        <div
          className={`pointer-events-auto flex min-w-0 items-center gap-2 ${
            leftSidebarCollapsed ? 'ds-window-controls-safe-inset' : ''
          }`}
          ref={left}
          style={topLeftStyle}
        >
          {onToggleLeftSidebar ? (
            <SidebarTitlebarToggleButton
              onClick={onToggleLeftSidebar}
              title={leftSidebarCollapsed ? sidebarExpandLabel : sidebarCollapseLabel}
              ariaLabel={leftSidebarCollapsed ? sidebarExpandLabel : sidebarCollapseLabel}
            />
          ) : null}
          {!review && toolbar}
        </div>
      </div>
      <div
        data-review-chrome className={`pointer-events-none absolute right-3 z-40 flex flex-col items-end ${stacked ? 'top-[56px]' : 'top-3'}`}
      >
        <div ref={right} className="pointer-events-auto flex flex-col items-end gap-2" style={topRightStyle}>
          {viewControls}
          <PptImageSlotToggle />
        </div>
      </div>
      {review && <>
        <div className="bn-tools" data-short={short} style={{ bottom: bottomInset }}>
          {toolbar}
        </div>
        <BoardNavigator key={review.pageKey} groups={review.groups} viewport={review.viewport} onModify={review.onModify}
          wideTools={short} stacked={topSpace < 220} topSpace={topSpace} bottomInset={bottomInset} />
      </>}
      {children}
      {minimapEnabled && minimapVisible ? (
        <div
          data-review-chrome className={`pointer-events-none absolute z-40 hidden md:block ${review ? 'right-4' : 'left-4'}`}
          style={{
            bottom: bottomInset + (review ? 76 : 16),
            transform: `scale(${uiScale})`,
            transformOrigin: review ? 'bottom right' : 'bottom left'
          }}
        >
          <div className="pointer-events-auto"><CanvasMinimap /></div>
        </div>
      ) : null}
    </>
  )
}
