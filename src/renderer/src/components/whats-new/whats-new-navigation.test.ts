// @vitest-environment jsdom
import { act, createElement, Fragment } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import i18n from '../../i18n'
import { BUILTIN_RIGHT_PANEL_IDS } from '../../extensions/contribution-ids'
import { useChatStore } from '../../store/chat-store'
import { readComposerDraft, setComposerDraft } from '../../store/composer-draft-store'
import { useWorkbenchLayout } from '../workbench-layout'
import { ChatComposerSurface } from '../workbench/workbench-chat-live-surface'
import { WhatsNewHost } from './WhatsNewHost'
import { openCurrentWhatsNew, useWhatsNewStore } from './whats-new-store'

const onSend = vi.fn()
const launch = vi.fn(async () => undefined)
const draft = 'Keep this unsent draft'
let container: HTMLDivElement
let root: Root

// Mount the real layout and composer only after leaving Settings, just as AppShell does.
function Conversation() {
  const route = useChatStore(state => state.route)
  const threadLoadingId = useChatStore(state => state.threadLoadingId)
  const layout = useWorkbenchLayout({
    activeThreadId: null, workspaceRoot: '/repo', route, threadLoadingId,
    designAssistantOpen: false, designImplementOpen: false, writeAssistantOpen: false,
    latestAutoOpenDevPreviewSignal: null
  })
  return createElement('div', { ref: layout.shellRef, 'data-panel': layout.rightPanelMode },
    createElement('textarea', { className: 'ds-composer-textarea' }),
    createElement('div', { 'data-primary-floating-composer': true },
      createElement(ChatComposerSurface, {
        emptyTaskLayout: true,
        composerProps: {
          mode: 'agent', setMode: vi.fn(), busy: false, runtimeReady: true, hasActiveThread: false,
          taskSurface: 'code', composerModel: 'deepseek-v4-flash', composerProviderId: 'deepseek',
          composerPickList: ['deepseek-v4-flash'], onComposerModelChange: vi.fn(),
          queuedMessages: [], onRemoveQueuedMessage: vi.fn(), onSend, onInterrupt: vi.fn()
        }
      })
    )
  )
}

function Route() {
  const route = useChatStore(state => state.route)
  return route === 'chat' || route === 'ade' ? createElement(Conversation) : null
}

async function click(selector: string): Promise<void> {
  const button = container.querySelector<HTMLButtonElement>(selector)
  expect(button, selector).not.toBeNull()
  await act(async () => button!.click())
}

const next = '.kun-wn-pager button:last-child'

beforeEach(async () => {
  vi.clearAllMocks()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('kundiveLauncher', { open: launch })
  vi.stubGlobal('kunGui', {
    platform: 'darwin', getSettings: async () => ({}),
    getReleaseNotice: async (options?: { current: boolean }) => options?.current
      ? { version: '0.4.11', previousVersion: '0.4.10', changelogUrl: 'https://example.com/changelog' }
      : null
  })
  await i18n.changeLanguage('en')
  useChatStore.setState({
    route: 'chat', workspaceRoot: '/repo', activeThreadId: null, adeDraftOpen: false,
    threadLoadingId: null, blocks: [], busy: false, initialSetupOpen: false
  })
  setComposerDraft(draft)
  useChatStore.getState().openSettings()
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  expect(await openCurrentWhatsNew()).toBe(true)
  await act(async () => {
    root.render(createElement(Fragment, null, createElement(Route), createElement(WhatsNewHost)))
  })
  // The host loads the dialog on demand, after the first render of its Suspense boundary.
  await act(async () => vi.dynamicImportSettled())
  expect(container.querySelector('[data-release-layout="drive"]')).not.toBeNull()
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  useWhatsNewStore.setState(useWhatsNewStore.getInitialState())
  useChatStore.setState({ route: 'chat' })
  setComposerDraft('')
  useChatStore.setState(useChatStore.getInitialState())
  localStorage.clear()
  vi.unstubAllGlobals()
})

it('returns from Settings to the primary composer after loading, without consuming the draft', async () => {
  await act(async () => useChatStore.setState({ threadLoadingId: 'loading' }))
  await click(next)
  await click('[data-whats-new-action="scheduled-send"]')
  expect(useChatStore.getState().route).toBe('chat')
  expect(useWhatsNewStore.getState().workbenchTarget).toBe('scheduled-send')
  await act(async () => useChatStore.setState({ threadLoadingId: null }))
  const input = container.querySelector<HTMLTextAreaElement>('[data-primary-floating-composer] textarea')
  expect(document.activeElement).toBe(input)
  expect(input?.value).toBe(draft)
  expect(readComposerDraft()).toBe(draft)
  expect(onSend).not.toHaveBeenCalled()
  expect(useWhatsNewStore.getState().workbenchTarget).toBeNull()
})

it('opens the remote workbench tab rather than the IM route and can reopen the notes', async () => {
  await click(next)
  await click(next)
  await click('[data-whats-new-action="remote-center"]')
  expect(useChatStore.getState().route).toBe('chat')
  expect(container.querySelector('[data-panel]')?.getAttribute('data-panel')).toBe(BUILTIN_RIGHT_PANEL_IDS.remote)
  expect(useWhatsNewStore.getState().workbenchTarget).toBeNull()
  expect(container.querySelector('[data-whats-new-dialog]')).toBeNull()
  await click('[data-whats-new-reopen]')
  expect(container.querySelector('[data-whats-new-feature="kundive"]')).not.toBeNull()
  expect(launch).not.toHaveBeenCalled()
})

it('invokes the desktop KunDive launcher only on an explicit jump', async () => {
  expect(launch).not.toHaveBeenCalled()
  await click('[data-whats-new-action="kundive"]')
  expect(launch).toHaveBeenCalledOnce()
  expect(useWhatsNewStore.getState().open).toBe(false)
  expect(useChatStore.getState().route).toBe('settings')
})
