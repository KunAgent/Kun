import { useLayoutEffect, useRef, useState, type ReactElement } from 'react'
import { useLeftSidebarResize } from './use-left-sidebar-resize'
import { workbenchDividerClassName } from './workbench/workbench-divider'
import {
  fitWorkbenchWidths,
  LEFT_PANEL_DEFAULT,
  LEFT_PANEL_WIDTH_KEY,
  persistWidth,
  readStoredWidth,
  RIGHT_PANEL_DEFAULT,
  SIDEBAR_HARD_MIN,
  workbenchWidthConstraintsForRightPanel
} from './workbench-layout-storage'

function fitWidth(containerWidth: number, requested: number): number {
  return fitWorkbenchWidths(
    containerWidth, requested, RIGHT_PANEL_DEFAULT,
    { leftPanelVisible: true, rightPanelVisible: false },
    workbenchWidthConstraintsForRightPanel('chat', null)
  ).left
}

export function SettingsSidebarFrame({ children }: { children: ReactElement }): ReactElement {
  const rail = useRef<HTMLDivElement>(null)
  const [preferred, setPreferred] = useState(() =>
    Math.max(SIDEBAR_HARD_MIN, readStoredWidth(LEFT_PANEL_WIDTH_KEY, LEFT_PANEL_DEFAULT))
  )
  const [available, setAvailable] = useState<number | null>(null)
  useLayoutEffect(() => {
    const surface = rail.current?.parentElement
    if (!surface) return
    const measure = (): void => setAvailable(surface.clientWidth)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(surface)
    return () => observer.disconnect()
  }, [])

  // The workbench may already have narrowed the rail to accommodate a right panel.
  // Keep that width on entry; never persist a temporary fit from resizing the window.
  const width = available === null ? preferred : Math.min(preferred, fitWidth(available, preferred))
  const beginResize = useLeftSidebarResize(width, (requested) => {
    if (!available) return
    const next = fitWidth(available, requested)
    setPreferred(next)
    persistWidth(LEFT_PANEL_WIDTH_KEY, next)
  })

  return (
    <>
      <div ref={rail} data-workbench-left-sidebar className="ds-settings-rail shrink-0" style={{ width }}>
        {children}
      </div>
      <div
        role="separator"
        aria-orientation="vertical"
        className={`${workbenchDividerClassName('chat')} ds-settings-divider`}
        onPointerDown={beginResize}
      />
    </>
  )
}
