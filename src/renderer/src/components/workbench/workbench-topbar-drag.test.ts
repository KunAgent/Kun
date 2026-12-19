import { readFile } from 'node:fs/promises'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { readStylesheetBundle } from '../../testing/stylesheet-bundle'
import { RailSlot } from './rail-slot'
import { WorkbenchSideRail } from '../chat/WorkbenchTopBar'

describe('workbench topbar drag regions (Electron 44/45 #55476 regression guard)', () => {
  it('places the chat topbar after the scrollable timeline and pins it visually first with -order-1', async () => {
    const source = await readFile(new URL('./WorkbenchChatStage.tsx', import.meta.url), 'utf8')
    const headerIndex = source.indexOf('<header className="chat-topbar ds-topbar-surface -order-1')
    const dropZoneIndex = source.indexOf('<ConversationFileDropZone')
    const trajectoryIndex = source.indexOf('<TrajectoryView')

    expect(headerIndex).toBeGreaterThan(-1)
    expect(dropZoneIndex).toBeGreaterThan(-1)
    expect(trajectoryIndex).toBeGreaterThan(-1)
    expect(headerIndex).toBeGreaterThan(dropZoneIndex)
    expect(headerIndex).toBeGreaterThan(trajectoryIndex)
  })

  it('keeps the floating card 8px top gutter draggable and ordered after .ds-workbench-card', async () => {
    const [contentSource, css] = await Promise.all([
      readFile(new URL('./WorkbenchContent.tsx', import.meta.url), 'utf8'),
      readStylesheetBundle(new URL('../../styles/base-shell.css', import.meta.url))
    ])

    const cardIndex = contentSource.indexOf('className="ds-workbench-card')
    const gutterIndex = contentSource.indexOf('className="ds-workbench-top-drag-gutter"')
    expect(cardIndex).toBeGreaterThan(-1)
    expect(gutterIndex).toBeGreaterThan(cardIndex)
    expect(contentSource).toContain('className="ds-workbench-shell relative')

    expect(css).toContain('.ds-workbench-top-drag-gutter')
    expect(css).toContain('height: var(--kun-card-gutter);')
    expect(css).toContain('app-region: drag;')
    expect(css).toContain('app-region: no-drag;')
  })

  it('makes the top cap of the right rail draggable without blocking the fold button', async () => {
    const slotHtml = renderToStaticMarkup(createElement(RailSlot))
    expect(slotHtml).toContain('class="kun-rail-slot"')
    expect(slotHtml).not.toContain('ds-no-drag')

    const railHtml = renderToStaticMarkup(createElement(WorkbenchSideRail, {
      rightPanelMode: null,
      onToggleRightPanelMode: vi.fn()
    }))
    expect(railHtml).toContain('class="ds-side-rail-top ds-drag"')
    expect(railHtml).toMatch(/ds-side-rail-top ds-drag[^>]*><button[^>]*class="kun-rail-toggle/)

    const css = await readStylesheetBundle(new URL('../../styles/base-shell.css', import.meta.url))
    expect(css).toContain('.ds-workbench-side-rail:has(> .ds-side-rail-top)')
    expect(css).toContain('.ds-side-rail-top {')
  })

  it('keeps the left sidebar titlebar drag spacer after scrollable children with -order-1', async () => {
    const source = await readFile(new URL('../sidebar/SidebarPrimitives.tsx', import.meta.url), 'utf8')
    const childrenIndex = source.indexOf('{children}')
    const spacerIndex = source.indexOf('className="ds-sidebar-titlebar-spacer ds-drag -order-1')

    expect(childrenIndex).toBeGreaterThan(-1)
    expect(spacerIndex).toBeGreaterThan(childrenIndex)
  })

  it('makes Work tab strip, Rooms headers, and Project Board header draggable and DOM-ordered after scroll areas', async () => {
    const [routerSource, workStripSource, workTabsCss, roomsSource, roomsCss, boardViewSource, boardHeaderSource] =
      await Promise.all([
        readFile(new URL('./WorkbenchStageRouter.tsx', import.meta.url), 'utf8'),
        readFile(new URL('../write/WorkTabStrip.tsx', import.meta.url), 'utf8'),
        readFile(new URL('../write/work-tabs.css', import.meta.url), 'utf8'),
        readFile(new URL('../rooms/RoomsWorkspaceView.tsx', import.meta.url), 'utf8'),
        readFile(new URL('../rooms/rooms.css', import.meta.url), 'utf8'),
        readFile(new URL('../project-board/ProjectBoardView.tsx', import.meta.url), 'utf8'),
        readFile(new URL('../project-board/ProjectBoardHeader.tsx', import.meta.url), 'utf8')
      ])

    expect(workStripSource).toContain('className="work-tab-strip ds-drag"')
    expect(routerSource.indexOf('<WorkTabStrip />')).toBeGreaterThan(routerSource.indexOf('<WorkPaperHost'))
    expect(workTabsCss).toMatch(/\.work-tab-strip\s*\{[^}]*order:\s*-1;[^}]*-webkit-app-region:\s*drag;/s)
    expect(workTabsCss).toMatch(/\.work-tab\s*\{[^}]*-webkit-app-region:\s*no-drag;/s)

    expect(roomsSource.indexOf('<RoomDirectHeader')).toBeGreaterThan(roomsSource.indexOf('<RoomTimeline'))
    expect(roomsCss).toMatch(/\.rooms-header\s*\{[^}]*order:\s*-1;[^}]*-webkit-app-region:\s*drag;/s)

    expect(boardHeaderSource).toContain('className="ds-drag -order-1')
    expect(boardViewSource.indexOf('<ProjectBoardHeader')).toBeGreaterThan(boardViewSource.indexOf('<ProjectBoard\n'))
  })
})
