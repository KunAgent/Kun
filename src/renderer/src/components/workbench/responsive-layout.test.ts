import { describe, expect, it } from 'vitest'
import { PANEL_RESIZE_HANDLE_WIDTH, RAIL_WIDTH } from '../workbench-layout-storage'
import { CONVERSATION_MIN, NAV_RAIL_WIDTH, resolveWorkbenchLayout } from './responsive-layout'

const desktop = {
  route: 'chat', left: 304, right: 560,
  leftCollapsed: false, rightOpen: true, railCollapsed: false, remoteMobile: false
} as const

describe('conversation-first workbench', () => {
  it.each([
    [1600, 'sidebar', 'side'], [1120, 'rail', 'side'], [960, 'rail', 'side'],
    [959, 'rail', 'tabs'], [640, 'rail', 'tabs'], [639, 'drawer', 'tabs'],
    [560, 'drawer', 'tabs'], [559, 'drawer', 'sheet'], [360, 'drawer', 'sheet']
  ] as const)('uses the intended navigation and tools at %ipx', (width, navigation, tool) => {
    expect(resolveWorkbenchLayout({ ...desktop, width })).toMatchObject({ navigation, tool })
  })

  it('does not compress conversation below its minimum or alternate layouts as tabs change', () => {
    for (const width of [360, 390, 440, 480, 600, 768, 820, 900, 960, 1024, 1180, 1280, 1440, 1920]) {
      for (const route of ['chat', 'ade'] as const) {
        const request = { ...desktop, width, route, right: 1280, left: 480 }
        const layout = resolveWorkbenchLayout(request)
        expect(layout.mainWidth).toBeGreaterThanOrEqual(Math.min(width - 8, CONVERSATION_MIN))
        if (layout.tool !== 'side') {
          expect(layout).toEqual(resolveWorkbenchLayout({ ...request, rightOpen: false }))
        }
        const nav = layout.showRail ? NAV_RAIL_WIDTH : layout.navigation === 'sidebar'
          ? layout.left + PANEL_RESIZE_HANDLE_WIDTH : 0
        const tool = layout.tool === 'side' ? layout.right + PANEL_RESIZE_HANDLE_WIDTH : 0
        expect(layout.mainWidth + nav + tool + (layout.sheetRail ? 0 : RAIL_WIDTH)).toBeLessThanOrEqual(width)
      }
    }
  })

  it('uses the smaller budget under both reduced and enlarged UI scaling', () => {
    expect(resolveWorkbenchLayout({ ...desktop, width: 976, zoom: 0.82 }).tool).toBe('tabs')
    expect(resolveWorkbenchLayout({ ...desktop, width: 800, zoom: 1.25 }).tool).toBe('tabs')
    expect(resolveWorkbenchLayout({ ...desktop, width: 1317, zoom: 0.82 }).showRail).toBe(true)
  })

  it('reclaims unused space and respects both manually folded rails', () => {
    expect(resolveWorkbenchLayout({ ...desktop, width: 1100, rightOpen: false }).navigation).toBe('sidebar')
    const layout = resolveWorkbenchLayout({ ...desktop, width: 800, railCollapsed: true, leftCollapsed: true })
    expect(layout.showRail).toBe(false)
    expect(layout.mainWidth).toBe(792)
  })

  it('keeps remote mobile drawers and its tool menu at the existing mobile breakpoint', () => {
    expect(resolveWorkbenchLayout({ ...desktop, width: 740, remoteMobile: true }))
      .toMatchObject({ navigation: 'drawer', showRail: false, sheetRail: true, tool: 'tabs' })
  })
})
