/** @vitest-environment jsdom */
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Sidebar } from '../chat/Sidebar'
import { WriteSidebar } from '../write/WriteSidebar'
import i18n from '../../i18n'
import { getDailyNotesDockState, openDockedDailyNotes, popoutDockedDailyNotes } from '../../daily-notes/dock-state'
import { SidebarStandardFooter } from './SidebarStandardFooter'

const noop = vi.fn()
const sharedProps = {
  connectPhoneSidebarOpen: false,
  onCodeOpen: noop, onWriteOpen: noop,
  onOpenSettings: noop, onToggleConnectPhone: noop, onToggleTheme: noop
}
function codeSidebar() {
  return createElement(Sidebar, {
    ...sharedProps, activeView: 'chat', threads: [], activeThreadId: null,
    connectPhoneInitialTarget: 'feishu', pluginsActive: false, extensionsActive: false, runtimeReady: false,
    threadSearch: '', showArchivedThreads: false, onThreadSearchChange: noop, onSelectThread: noop,
    onRenameThread: noop, onPinThread: noop, onArchiveThread: noop, onDeleteThread: noop,
    onRestoreThread: noop, onNewChat: noop, onNewChatInWorkspace: noop,
    onOpenPlugins: noop, onOpenExtensions: noop, onScheduleOpen: noop, onWorkflowOpen: noop,
    onNewConversation: noop
  })
}

afterEach(() => { vi.unstubAllGlobals() })

describe('daily notes entry', () => {
  it('is available in both Code and Work with no project or connected runtime', async () => {
    await i18n.changeLanguage('zh')
    vi.stubGlobal('kunGui', { openDailyNotes: noop })
    for (const sidebar of [codeSidebar(), createElement(WriteSidebar, { ...sharedProps, activeView: 'write' })]) {
      const host = document.createElement('div')
      host.innerHTML = renderToStaticMarkup(sidebar)
      const buttons = [...host.querySelectorAll('button')].filter(button => button.textContent === '待办')
      expect(buttons).toHaveLength(1)
      expect(buttons[0].disabled).toBe(false)
      expect(buttons[0].getAttribute('aria-label')).toBe('待办')
      expect(buttons[0].closest('.kun-account-dock-surface')).not.toBeNull()
      expect(buttons[0].nextElementSibling?.classList.contains('kun-account-dock-tools')).toBe(true)
    }
  })

  it('opens the native window or toggles the dock in place according to the saved preference', async () => {
    await i18n.changeLanguage('zh')
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const openDailyNotes = vi.fn(async () => {})
    const closeWindow = vi.fn(async () => {})
    vi.stubGlobal('kunGui', { openDailyNotes, dailyNotes: { closeWindow } })
    const host = document.createElement('div')
    const root = createRoot(host)
    try {
      await act(async () => root.render(createElement(SidebarStandardFooter, { onOpenSettings: noop })))
      const button = host.querySelector<HTMLButtonElement>('button[aria-label="待办"]')!
      expect(button.title).toBe('待办')
      await act(async () => button.click())
      expect(openDailyNotes).toHaveBeenCalledOnce()
      await act(async () => openDockedDailyNotes())
      expect(button.getAttribute('aria-expanded')).toBe('true')
      expect(button.getAttribute('aria-controls')).toBe('daily-notes-dock')
      await act(async () => button.click())
      expect(button.getAttribute('aria-expanded')).toBe('false')
      expect(getDailyNotesDockState().open).toBe(false)
      await act(async () => button.click())
      expect(closeWindow).toHaveBeenCalledOnce()
      expect(getDailyNotesDockState().open).toBe(true)
      expect(openDailyNotes).toHaveBeenCalledOnce()
      await act(async () => popoutDockedDailyNotes())
      expect(button.getAttribute('aria-expanded')).toBe('false')
      expect(openDailyNotes).toHaveBeenCalledTimes(2)
    } finally {
      await act(async () => root.unmount())
    }
  })

  it('keeps the native window action off remote browser clients', () => {
    vi.stubGlobal('kunGui', { openDailyNotes: noop, isRemoteWeb: true })
    const host = document.createElement('div')
    host.innerHTML = renderToStaticMarkup(codeSidebar())
    expect(host.querySelector('.kun-account-dock-todo')).toBeNull()
    expect([...host.querySelectorAll('.ds-sidebar-footer button')].some(button => button.textContent === i18n.t('dailyNotes.title'))).toBe(false)
  })
})
