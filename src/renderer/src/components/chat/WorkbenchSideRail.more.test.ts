// @vitest-environment jsdom
import { act, createElement, type ComponentProps } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { BUILTIN_RIGHT_PANEL_IDS as panels, isRightPanelContributionId } from '../../extensions/contribution-ids'
import i18n from '../../i18n'
import { WorkbenchSideRail } from './WorkbenchTopBar'

let host: HTMLDivElement
let root: Root

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  await i18n.changeLanguage('zh')
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

function renderRail(props: Partial<ComponentProps<typeof WorkbenchSideRail>> = {}) {
  act(() => root.render(createElement(WorkbenchSideRail, {
    rightPanelMode: null, onToggleRightPanelMode: vi.fn(), ...props
  })))
  return host.querySelector<HTMLButtonElement>('[data-rail-entry="more"]')!
}

function items() {
  return Array.from(document.querySelectorAll<HTMLButtonElement>('[role="menu"] [role="menuitem"]'))
}

it('opens the secondary panels from More, shows the current one and restores focus on selection', () => {
  vi.stubGlobal('kunGui', { localSimulator: {} })
  const onToggleRightPanelMode = vi.fn()
  const more = renderRail({ rightPanelMode: panels.canvas, canvasEnabled: true, graphEnabled: true, onToggleRightPanelMode })
  expect(more.getAttribute('aria-label')).toBe('更多面板')
  expect(more.getAttribute('data-tooltip')).toContain('白板')
  expect(more.classList.contains('ds-side-rail-button-active')).toBe(true)
  expect(host.querySelector(`[data-rail-entry="${panels.simulator}"]`)).toBeNull()
  expect(isRightPanelContributionId(panels.simulator)).toBe(true)
  expect(items()).toHaveLength(0)
  act(() => more.click())
  expect(more.getAttribute('aria-expanded')).toBe('true')
  const rows = items()
  expect(rows.map((row) => row.textContent)).toEqual(['模拟器', '子代理', '任务', 'Graph', '白板'])
  expect(rows.filter((row) => row.getAttribute('aria-current') === 'true')).toEqual([rows[4]])
  act(() => rows[2].click())
  expect(onToggleRightPanelMode).toHaveBeenCalledExactlyOnceWith(panels.board)
  expect(more.getAttribute('aria-expanded')).toBe('false')
  expect(items()).toHaveLength(0)
  expect(document.activeElement).toBe(more)
})

it('omits disabled panels and never offers the local simulator to remote clients', () => {
  const more = renderRail()
  act(() => more.click())
  expect(items().map((row) => row.textContent)).toEqual(['子代理', '任务'])
  vi.stubGlobal('kunGui', { isRemoteWeb: true, localSimulator: {} })
  renderRail({ canvasEnabled: true })
  expect(items().map((row) => row.textContent)).toEqual(['子代理', '任务', '白板'])
  expect(isRightPanelContributionId(panels.simulator)).toBe(false)
})

it('supports keyboard navigation and dismisses on Escape, a second press or an outside press', () => {
  const onToggleRightPanelMode = vi.fn()
  const more = renderRail({ onToggleRightPanelMode })
  function press(target: HTMLElement) {
    act(() => { target.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })) })
    act(() => target.click())
  }
  function key(key: string) {
    act(() => { document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })) })
  }
  press(more)
  expect(document.activeElement).toBe(items()[0])
  key('ArrowDown')
  expect(document.activeElement).toBe(items()[1])
  key('Escape')
  expect(items()).toHaveLength(0)
  expect(document.activeElement).toBe(more)
  press(more)
  press(more)
  expect(items()).toHaveLength(0)
  press(more)
  press(document.body)
  expect(items()).toHaveLength(0)
  expect(onToggleRightPanelMode).not.toHaveBeenCalled()
})
