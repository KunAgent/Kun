import type { AppRoute } from '../../store/chat-store-types'
import {
  fitWorkbenchWidths,
  PANEL_RESIZE_HANDLE_WIDTH,
  RAIL_WIDTH,
  workbenchWidthConstraintsForRightPanel
} from '../workbench-layout-storage'

export const CONVERSATION_MIN = 440
export const NAV_RAIL_WIDTH = 64
const NAV_MIN = 248
const THREE_COLUMN_MIN = 1200
const SIDE_TOOLS_MIN = 960
const NAV_RAIL_MIN = 640
const TOOL_TABS_MIN = 560
const INSPECTOR_MIN = 320
const CARD_GUTTERS = 8

export type NavigationPresentation = 'sidebar' | 'rail' | 'drawer'
export type ToolPresentation = 'side' | 'tabs' | 'sheet'

type LayoutRequest = {
  width: number
  zoom?: number
  route: AppRoute
  left: number
  right: number
  leftCollapsed: boolean
  rightOpen: boolean
  railCollapsed: boolean
  remoteMobile: boolean
}

/** Decide which surfaces fit before sizing them. Never feed fitted sizes back into preferences. */
export function resolveWorkbenchLayout(request: LayoutRequest) {
  const { width, route, left, right, leftCollapsed, rightOpen, railCollapsed, remoteMobile } = request
  // Body zoom changes CSS space without changing the actual window. Respect
  // the tighter of the two so reducing UI scale never postpones the fold.
  const scale = Math.min(1, request.zoom ?? 1)
  const usable = Math.round(width * scale)
  const code = route === 'chat' || route === 'ade'
  const constraints = workbenchWidthConstraintsForRightPanel(route, null)
  const tool: ToolPresentation = !code || usable >= SIDE_TOOLS_MIN ? 'side'
    : usable < TOOL_TABS_MIN ? 'sheet' : 'tabs'
  const sheetRail = code && (remoteMobile || usable < NAV_RAIL_MIN)
  const rail = code ? (railCollapsed || sheetRail ? 0 : RAIL_WIDTH) : constraints.fixedChromeWidth ?? 0
  const available = width - rail - CARD_GUTTERS
  const side = tool === 'side' && rightOpen
  const rightReserve = side ? INSPECTOR_MIN + PANEL_RESIZE_HANDLE_WIDTH : 0
  const readingWidth = Math.max(constraints.mainMinWidth, Math.ceil(CONVERSATION_MIN / scale))
  const navBudget = available - readingWidth - rightReserve - PANEL_RESIZE_HANDLE_WIDTH
  // Never alternate between a list and an icon rail when switching tablet tabs.
  const listFits = navBudget >= NAV_MIN && tool === 'side' && (!code || !side || usable >= THREE_COLUMN_MIN)
  const navigation: NavigationPresentation = remoteMobile || usable < NAV_RAIL_MIN ? 'drawer'
    : listFits ? 'sidebar'
    : code ? 'rail' : 'drawer'
  const showList = navigation === 'sidebar' && !leftCollapsed
  const showRail = navigation === 'rail' && !leftCollapsed
  const listWidth = Math.max(NAV_MIN, Math.min(480, left, navBudget))
  const navWidth = showList ? listWidth + PANEL_RESIZE_HANDLE_WIDTH : showRail ? NAV_RAIL_WIDTH : 0
  const body = available - navWidth
  // Spend spare space on the conversation first. Only compact side-by-side
  // layouts may drop below the normal 560px reading column.
  const mainMinWidth = Math.max(CONVERSATION_MIN, Math.min(readingWidth, body - rightReserve))
  const fitted = fitWorkbenchWidths(body, left, right, {
    leftPanelVisible: false, rightPanelVisible: side
  }, { ...constraints, fixedChromeWidth: 0, mainMinWidth })
  return {
    navigation, showRail, sheetRail, tool,
    left: showList ? listWidth : fitted.left,
    right: fitted.right,
    mainWidth: body - (side ? fitted.right + PANEL_RESIZE_HANDLE_WIDTH : 0)
  }
}
