// @vitest-environment jsdom
import { createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import { expect, it, vi } from 'vitest'
import { SidebarMenuRow, SidebarMoreTools, SidebarNavRow } from './SidebarCodeNav'

vi.mock('../rooms/agent-chat-picker', () => ({ openAgentChatDialog: vi.fn() }))

it('keeps tools open through direct and submenu selections until explicitly collapsed', () => {
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  const select = vi.fn()
  const render = (active: boolean) => flushSync(() => root.render(h(SidebarMoreTools, {
    label: 'More',
    children: [
      h(SidebarMenuRow, { key: 'automation', icon: null, label: 'Automation', items: [
        { id: 'schedule', label: 'Schedule', icon: null, active: false, onSelect: select }
      ] }),
      h(SidebarNavRow, { key: 'artifacts', icon: null, label: 'Artifacts', active, onClick: select })
    ]
  })))
  try {
    render(false)
    const [toggle, automation, artifacts] = host.querySelectorAll('button')
    const panel = document.getElementById(toggle.getAttribute('aria-controls')!)!
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(panel.hasAttribute('inert')).toBe(true)
    flushSync(() => toggle.click())
    expect(panel.hasAttribute('inert')).toBe(false)
    flushSync(() => automation.click())
    flushSync(() => document.querySelector<HTMLButtonElement>('[role="dialog"] button')!.click())
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    flushSync(() => artifacts.click())
    render(true)
    expect(select).toHaveBeenCalledTimes(2)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    flushSync(() => toggle.click())
    expect(panel.hasAttribute('inert')).toBe(true)
    flushSync(() => toggle.click())
    artifacts.focus()
    flushSync(() => artifacts.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
    expect(document.activeElement).toBe(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
  } finally {
    root.unmount()
    host.remove()
  }
})
