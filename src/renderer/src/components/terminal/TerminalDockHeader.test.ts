/** @vitest-environment jsdom */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TerminalDockHeader, type TerminalDockHeaderProps } from './TerminalDockHeader'
import { freshPane, makeTab, initialStatus } from './terminal-dock-model'
import { resetTerminalDockStoreForTest, setDockLayout, useTerminalDockStore } from './terminal-dock-store'

vi.mock('./terminal-dock-actions', () => ({ ptySessionIdFor: (_root: string, pane: { id: string }) => pane.id }))
vi.mock('./TerminalIcon', () => ({ TerminalTargetIcon: () => null }))
const tabs = ['grok', 'zsh'].map((userTitle) => makeTab(freshPane({ kind: 'local' }, { userTitle })))
const callbacks = {
  onSelectTab: vi.fn(), onCloseTab: vi.fn(), onCollapse: vi.fn(), onNewShell: vi.fn(), onNewMenu: vi.fn(),
  onRename: vi.fn(), onTabMenu: vi.fn(), onToggleRail: vi.fn(), onSplit: vi.fn(), onFind: vi.fn(),
  onMore: vi.fn(), onToggleMaximize: vi.fn()
}
function Header() {
  const layout = useTerminalDockStore((s) => s.layout)
  const props: TerminalDockHeaderProps = {
    ...callbacks, scope: { workspaceRoot: '/project', workspaceKey: 'test' },
    workspace: { tabs, activeTabId: tabs[0]!.id, closed: [] }, layout, placement: layout.position,
    status: { [tabs[0]!.focusedPaneId]: { ...initialStatus(), phase: 'ready', commandRunning: true, cwd: '/project/src' } },
    railVisible: false, renamingTabId: null, canSplit: true, findActive: false,
    t: (key, opts) => opts?.title ? `${key}:${opts.title}` : key
  }
  return createElement(TerminalDockHeader, props)
}
let host: HTMLDivElement
let root: Root
const button = (label: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!
const click = (el: HTMLElement) => act(() => el.click())
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  resetTerminalDockStoreForTest()
  setDockLayout({ position: 'bottom', maximized: true })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  act(() => root.render(createElement(Header)))
})
afterEach(() => {
  act(() => root.unmount())
  resetTerminalDockStoreForTest()
  host.remove()
  vi.clearAllMocks()
  vi.unstubAllGlobals()
})

it('moves in both directions, leaves maximized mode and keeps hide separate from close', () => {
  click(button('termDockDockRight'))
  expect(useTerminalDockStore.getState().layout).toMatchObject({ position: 'right', maximized: false })
  expect(button('termDockDockRight').getAttribute('aria-pressed')).toBe('true')
  click(button('termDockDockBottom'))
  expect(host.querySelectorAll('[role=tab]')).toHaveLength(2)
  click(button('termDockHideHint'))
  expect(callbacks.onCollapse).toHaveBeenCalledOnce()
  expect(callbacks.onCloseTab).not.toHaveBeenCalled()
})

it.each(['right','bottom'] as const)('closes only the requested background tab at %s', (position) => {
  if (position === 'right') {
    click(button('termDockDockRight'))
    click(host.querySelector<HTMLButtonElement>('.kun-terminal-session-select')!)
    expect(host.textContent).toContain('src · termDockRunningShort')
  }
  expect(host.querySelector('button button')).toBeNull()
  click(button('termDockCloseNamed:zsh'))
  expect(callbacks.onCloseTab).toHaveBeenCalledExactlyOnceWith(tabs[1])
  expect(callbacks.onSelectTab).not.toHaveBeenCalled()
  expect(callbacks.onCollapse).not.toHaveBeenCalled()
})

it('returns focus on Escape and switches sessions without closing them', () => {
  click(button('termDockDockRight'))
  const trigger = host.querySelector<HTMLButtonElement>('.kun-terminal-session-select')!
  click(trigger)
  const choice = () => host.querySelectorAll<HTMLButtonElement>('.kun-terminal-choice')[1]!
  choice().focus()
  act(() => { choice().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
  expect(document.activeElement).toBe(trigger)
  expect(trigger.getAttribute('aria-expanded')).toBe('false')
  click(trigger)
  click(choice())
  expect(callbacks.onSelectTab).toHaveBeenCalledExactlyOnceWith(tabs[1]!.id)
  expect(callbacks.onCloseTab).not.toHaveBeenCalled()
})
