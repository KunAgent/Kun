/** @vitest-environment jsdom */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { KunAccountState } from '@shared/kun-account'
import type { GuiUpdateState } from '@shared/gui-update'
import { createKunWardrobe, type KunWardrobeDrop } from '@shared/rooms-api'
import { useChatStore } from '../../store/chat-store'
import { acceptWardrobe } from '../rooms/room-wardrobe'
import { SidebarStandardFooter } from '../sidebar/SidebarStandardFooter'
import { KunAccountControl } from './KunAccountControl'
import { AccountDropSettingsCard } from './AccountDropSettingsCard'
import { resetAccountAvatarForTests } from './account-avatar'

const roomsRequest = vi.hoisted(() => vi.fn())
vi.mock('../rooms/rooms-client', () => ({ roomsRequest }))
vi.mock('react-i18next', async (importOriginal) => ({
  ...await importOriginal<typeof import('react-i18next')>(),
  useTranslation: () => ({
    t: (key: string, values?: Record<string, string>) => values ? `${key}:${Object.values(values).join(',')}` : key,
    i18n: { language: 'zh' }
  })
}))
let container: HTMLDivElement
let root: Root
const handlers = new Set<(state: KunAccountState) => void>()
// The account hook and the wardrobe store both follow the account, as in the app.
const notify = (state: KunAccountState) => handlers.forEach((handler) => handler(state))
const anonymous: KunAccountState = { status: 'anonymous', user: null, error: null }
const authorizing: KunAccountState = { status: 'authorizing', user: null, error: null }
const signedIn: KunAccountState = { status: 'authenticated', error: null, user: { id: 'user', email: 'p@example.test', name: 'Person', avatarUrl: null } }
let current: KunAccountState
let guiUpdateState: GuiUpdateState = { status: 'idle' }
const bridge = {
  getState: vi.fn(async () => current), login: vi.fn(async () => authorizing), reopenLogin: vi.fn(async () => authorizing),
  cancelLogin: vi.fn(async () => anonymous), refresh: vi.fn(async () => signedIn), logout: vi.fn(async () => anonymous),
  openAccountCenter: vi.fn(async () => {}),
  wardrobe: { settings: vi.fn() },
  onState: vi.fn((handler: (state: KunAccountState) => void) => { handlers.add(handler); return () => { handlers.delete(handler) } })
}
const kunGui = {
  kunAccount: bridge, platform: 'darwin', isRemoteWeb: false,
  getGuiUpdateState: vi.fn(async () => guiUpdateState),
  onGuiUpdateState: vi.fn(() => () => {})
}
const text = () => document.body.textContent ?? ''
const card = () => container.querySelector<HTMLElement>('[data-kun-account-card]')!
const entry = () => container.querySelector<HTMLButtonElement>('[data-kun-account-login]')!
const panel = () => document.querySelector<HTMLElement>('.kun-account-panel')
const button = (label: string) => [...document.querySelectorAll('button')].find((item) => item.textContent?.trim() === label)
  ?? [...document.querySelectorAll('button')].find((item) => item.textContent?.includes(label))!
/** The account's wardrobe mirror, as a refresh after sign-in would deliver it. */
const seed = () => acceptWardrobe({ wardrobe: { ...createKunWardrobe(1), feathers: 40, pending: [1, 2, 3].map(drop) }, revision: 1, mode: 'account' })
const drop = (index: number): KunWardrobeDrop => ({ id: `drop-${index}`, kind: 'item', rarity: 'common', item: { category: 'prop', id: 'book' },
  duplicate: false, feathers: 0, runId: `run-${index}`, createdAt: new Date(2026, 9, 10, 9, index).toISOString() })

beforeEach(() => {
  vi.clearAllMocks()
  current = anonymous
  guiUpdateState = { status: 'idle' }
  kunGui.isRemoteWeb = false
  roomsRequest.mockRejectedValue(new Error('offline'))
  useChatStore.setState({ route: 'chat', runtimeConnection: 'ready' })
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  Object.defineProperty(window, 'kunGui', { configurable: true, value: kunGui })
  container = document.createElement('div'); document.body.append(container); root = createRoot(container)
})
afterEach(async () => { await act(async () => root.unmount()); container.remove(); Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: false }) })

describe('desktop drop settings', () => {
  it('saves the account setting without opening the wardrobe or clearing existing inventory', async () => {
    current = signedIn
    const existing = { ...createKunWardrobe(1), pending: [drop(1)], feathers: 40 }
    roomsRequest.mockResolvedValue({ wardrobe: existing, revision: 1, mode: 'account' })
    bridge.wardrobe.settings.mockResolvedValue({
      ok: true, value: { wardrobe: { ...existing, settings: { ...existing.settings, drops: false } }, revision: 2, mode: 'account' }
    })
    await act(async () => root.render(createElement(AccountDropSettingsCard)))
    const toggle = container.querySelector<HTMLButtonElement>('[role="switch"]')!
    expect(toggle.getAttribute('aria-checked')).toBe('true')
    await act(async () => toggle.click())
    expect(bridge.wardrobe.settings).toHaveBeenCalledExactlyOnceWith({ drops: false })
    expect(toggle.getAttribute('aria-checked')).toBe('false')
    expect(useChatStore.getState().route).toBe('chat')
    bridge.wardrobe.settings.mockResolvedValueOnce({ ok: false, code: 'service' })
    await act(async () => toggle.click())
    expect(toggle.getAttribute('aria-checked')).toBe('false')
    expect(container.querySelector('[role="alert"]')?.textContent).toBe('kunAccountDropsSaveFailed')
  })

  it('does not render the desktop setting on remote web', async () => {
    kunGui.isRemoteWeb = true
    await act(async () => root.render(createElement(AccountDropSettingsCard)))
    expect(container.textContent).toBe('')
  })
})

describe('sidebar Kun account card', () => {
  it('starts the browser sign-in from the card and follows it live', async () => {
    await act(async () => root.render(createElement(KunAccountControl)))
    expect(card().dataset.account).toBe('signed-out')
    expect(card().textContent).toContain('kunAccountSignInLabel')
    await act(async () => button('kunAccountSignIn').click())
    expect(bridge.login).toHaveBeenCalledOnce()
    expect(card().dataset.account).toBe('busy')
    expect(card().textContent).toContain('kunAccountCardWaitingHint')
    expect(text()).toContain('kunAccountWaitingTitle')
    await act(async () => button('kunAccountReopen').click())
    expect(bridge.reopenLogin).toHaveBeenCalledOnce()
    expect(text()).toContain('kunAccountReopened')
    await act(async () => button('kunAccountCancel').click())
    expect(bridge.cancelLogin).toHaveBeenCalledOnce()
    expect(panel()).toBeNull()
    expect(card().dataset.account).toBe('signed-out')
  })

  it('opens the guest menu from the card with sign-in but no wardrobe', async () => {
    await act(async () => root.render(createElement(KunAccountControl)))
    await act(async () => entry().click())
    expect(panel()?.dataset.view).toBe('guest')
    expect(entry().getAttribute('aria-expanded')).toBe('true')
    expect(text()).not.toContain('kunAccountGuestBody')
    expect(text()).not.toContain('kunAccountMenuWardrobe')
    expect(useChatStore.getState().route).toBe('chat')
    await act(async () => button('kunAccountGuestSignIn').click())
    expect(bridge.login).toHaveBeenCalledOnce()
    expect(text()).toContain('kunAccountWaitingTitle')
  })

  it('opens a welcome on its own when the browser sign-in finishes, then the card is the account', async () => {
    current = authorizing
    await act(async () => root.render(createElement(KunAccountControl)))
    expect(panel()).toBeNull()
    await act(async () => { current = signedIn; notify(signedIn); seed() })
    expect(text()).toContain('kunAccountWelcomeTitle:Person')
    expect(document.activeElement).not.toBe(button('kunAccountWelcomeOk'))
    await act(async () => button('kunAccountWelcomeOk').click())
    expect(panel()).toBeNull()
    expect(card().dataset.account).toBe('signed-in')
    expect(card().textContent).toContain('Person')
    expect(card().textContent).toContain('p@example.test')
    expect(card().querySelector('[data-sidebar-bottles]')).toBeNull()
    expect(entry().getAttribute('aria-label')).toContain('kunAccountOpenMenu:Person')
    expect(entry().getAttribute('aria-label')).not.toContain('wardrobePageBadgeHint')
  })

  it('shows the account without wardrobe balances, shop, or invitation links', async () => {
    current = signedIn
    await act(async () => root.render(createElement(KunAccountControl)))
    await act(async () => seed())
    await act(async () => entry().click())
    expect(panel()?.dataset.view).toBe('menu')
    expect(document.querySelector('.kun-account-stats')).toBeNull()
    for (const key of ['kunAccountMenuWardrobe', 'kunAccountMenuShop', 'kunAccountMenuInvite']) {
      expect(text()).not.toContain(key)
    }
    expect(text()).toContain('kunAccountKeychainShort')
    expect(text()).toContain('Kun · sidebarKunStatusReady')
    expect(useChatStore.getState().route).toBe('chat')
  })

  it('keeps manage, refresh and local sign-out in the menu', async () => {
    current = signedIn
    await act(async () => root.render(createElement(KunAccountControl)))
    await act(async () => seed())
    await act(async () => entry().click())
    await act(async () => button('kunAccountRefresh').click())
    expect(bridge.refresh).toHaveBeenCalledOnce()
    expect(text()).toContain('kunAccountRefreshed')
    await act(async () => button('kunAccountManage').click())
    expect(bridge.openAccountCenter).toHaveBeenCalledOnce()
    await act(async () => entry().click())
    await act(async () => button('kunAccountSignOut').click())
    expect(bridge.logout).toHaveBeenCalledOnce()
    expect(card().textContent).not.toContain('p@example.test')
    expect(card().dataset.account).toBe('signed-out')
    expect(document.activeElement).toBe(entry())
  })

  it('explains a failed sign-in once; the card then opens the guest menu with the reason', async () => {
    current = authorizing
    await act(async () => root.render(createElement(KunAccountControl)))
    await act(async () => notify({ status: 'anonymous', user: null, error: 'timeout' }))
    expect(panel()?.dataset.view).toBe('error')
    expect(text()).toContain('kunAccountErrorTimeoutTitle')
    expect(card().textContent).toContain('kunAccountCardFailedHint')
    expect(container.querySelector('.kun-account-card-login')?.hasAttribute('data-badge')).toBe(true)
    await act(async () => entry().click())
    expect(panel()).toBeNull()
    await act(async () => entry().click())
    expect(panel()?.dataset.view).toBe('guest')
    expect(text()).toContain('kunAccountErrorTimeoutTitle')
    await act(async () => button('kunAccountGuestSignIn').click())
    expect(bridge.login).toHaveBeenCalledOnce()
  })

  it('walks the menu with the arrow keys and closes on Escape back to the card', async () => {
    current = signedIn
    await act(async () => root.render(createElement(KunAccountControl)))
    await act(async () => seed())
    await act(async () => entry().click())
    const rows = [...panel()!.querySelectorAll<HTMLButtonElement>('.kun-account-view button')]
    // Opening focuses the first row on the next paint; begin navigation after it settles.
    await act(async () => new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve())))
    expect(document.activeElement).toBe(rows[0])
    await act(async () => rows[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })))
    expect(document.activeElement).toBe(rows[1])
    await act(async () => rows[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true })))
    await act(async () => rows[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true })))
    expect(document.activeElement).toBe(rows[rows.length - 1])
    await act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })))
    expect(panel()).toBeNull()
    expect(document.activeElement).toBe(entry())
  })

  it('uses one line in the compact form', async () => {
    await act(async () => root.render(createElement(KunAccountControl, { variant: 'compact' })))
    expect(card().dataset.variant).toBe('compact')
    expect(card().textContent).toContain('kunAccountSignInLabel')
    expect(container.querySelector('.kun-account-card-login')).toBeNull()
    await act(async () => entry().click())
    expect(panel()?.dataset.view).toBe('guest')
  })

  it('hides the account card in Focus mode and restores it when leaving', async () => {
    const footer = (focusModeEnabled: boolean) => createElement(SidebarStandardFooter, {
      focusModeEnabled, connectPhoneSidebarOpen: false, onFocusModeChange: vi.fn(), onOpenSettings: vi.fn(), onToggleConnectPhone: vi.fn()
    })
    await act(async () => root.render(footer(false)))
    expect(card().dataset.variant).toBe('card')
    // Signed out, Focus mode shows no account at all, not even a sign-in prompt.
    await act(async () => root.render(footer(true)))
    expect(card()).toBeNull()
    expect(text()).not.toContain('kunAccountSignInLabel')
    expect(container.querySelector('[role="switch"]')?.getAttribute('aria-checked')).toBe('true')
    await act(async () => root.render(footer(false)))
    expect(card().dataset.variant).toBe('card')
    expect(container.querySelector('.kun-account-card-login')).not.toBeNull()
  })

  it('folds the profile in place and keeps Settings available in both the menu and the toolbar', async () => {
    const onOpenSettings = vi.fn()
    const footer = (focusModeEnabled: boolean) => createElement(SidebarStandardFooter, {
      focusModeEnabled, connectPhoneSidebarOpen: false, onFocusModeChange: vi.fn(), onOpenSettings, onToggleConnectPhone: vi.fn()
    })
    const gear = () => container.querySelector<HTMLButtonElement>('[aria-label="settings"]')
    current = signedIn
    await act(async () => root.render(footer(false)))
    const dock = container.querySelector('[data-kun-account-dock]')!
    const avatar = entry().querySelector('.kun-account-card-face')!
    const details = entry().querySelector('.kun-account-card-text')!
    expect(dock.hasAttribute('data-focus')).toBe(false)
    expect(details.textContent).toContain('Person')
    expect(details.textContent).toContain('p@example.test')
    expect(card().contains(gear())).toBe(false)
    expect(card().querySelector('.kun-account-card-chevron')).not.toBeNull()
    await act(async () => gear()!.click())
    expect(onOpenSettings).toHaveBeenCalledOnce()
    await act(async () => entry().click())
    await act(async () => button('kunAccountMenuSettingsHint').click())
    expect(onOpenSettings).toHaveBeenCalledTimes(2)
    expect(panel()).toBeNull()
    await act(async () => root.render(footer(true)))
    expect(dock.hasAttribute('data-focus')).toBe(true)
    expect(card().dataset.variant).toBe('mini')
    expect(entry().querySelector('.kun-account-card-face')).toBe(avatar)
    expect(avatar.querySelector('.kun-account-presence')?.getAttribute('data-runtime')).toBe('ready')
    expect(details.getAttribute('aria-hidden')).toBe('true')
    expect(entry().getAttribute('aria-label')).toContain('Person')
    expect(dock.querySelector('.kun-account-dock-tools')?.contains(gear())).toBe(true)
    await act(async () => entry().click())
    expect(panel()?.dataset.view).toBe('menu')
  })

  it.each([
    ['signed in', signedIn],
    ['signed out', anonymous]
  ] as const)('preserves the switch, keyboard focus and tool order across both transitions when %s', async (_label, state) => {
    current = state
    const onFocusModeChange = vi.fn()
    const onOpenSettings = vi.fn()
    const onToggleConnectPhone = vi.fn()
    const onToggleTheme = vi.fn()
    const footer = (enabled: boolean) => createElement(SidebarStandardFooter, {
      focusModeEnabled: enabled, connectPhoneSidebarOpen: enabled, onFocusModeChange,
      onOpenSettings, onToggleConnectPhone, onToggleTheme
    })
    await act(async () => root.render(footer(false)))
    const row = container.querySelector<HTMLElement>('.kun-account-dock-surface')!
    const toggle = row.querySelector<HTMLButtonElement>('[role="switch"]')!
    const settings = row.querySelector<HTMLButtonElement>('[aria-label="settings"]')!
    const phone = row.querySelector<HTMLButtonElement>('[aria-label="claw"]')!
    const theme = row.querySelector<HTMLButtonElement>('[aria-label="toggleTheme"]')!
    expect(toggle.querySelector('svg')).toBeNull()
    expect(toggle.querySelector('.ds-focus-mode-switch-track')).not.toBeNull()
    expect(toggle.querySelector('.ds-focus-mode-switch-long')?.textContent).toBe('whatsNewFocusTag')
    const tools = row.querySelector('.kun-account-dock-tools')!
    expect(toggle.nextElementSibling).toBe(tools)
    expect(tools.firstElementChild?.hasAttribute('data-guided-tours-button')).toBe(true)
    expect(tools.firstElementChild?.nextElementSibling).toBe(phone)
    expect(phone.nextElementSibling).toBe(theme)
    expect(theme.nextElementSibling).toBe(settings)
    toggle.focus()
    await act(async () => toggle.click())
    expect(onFocusModeChange).toHaveBeenCalledWith(true)
    await act(async () => root.render(footer(true)))
    expect(document.activeElement).toBe(toggle)
    expect(toggle.getAttribute('aria-checked')).toBe('true')
    expect(toggle.previousElementSibling).toBe(state === signedIn ? card() : null)
    expect(phone.getAttribute('aria-pressed')).toBe('true')
    await act(async () => { toggle.click(); settings.click(); phone.click(); theme.click() })
    expect(onFocusModeChange).toHaveBeenCalledWith(false)
    expect(onOpenSettings).toHaveBeenCalledOnce()
    expect(onToggleConnectPhone).toHaveBeenCalledOnce()
    expect(onToggleTheme).toHaveBeenCalledOnce()
    await act(async () => root.render(footer(false)))
    expect(document.activeElement).toBe(toggle)
    expect(toggle.getAttribute('aria-checked')).toBe('false')
    expect(container.querySelector('.kun-account-dock-tools')).toBe(tools)
    expect(phone.getAttribute('aria-pressed')).toBe('false')
    expect(entry().querySelector('.kun-account-card-text')?.hasAttribute('aria-hidden')).toBe(false)
  })

  it('reserves the bottom row for controls while an update is pending', async () => {
    current = signedIn
    guiUpdateState = { status: 'available', info: {
      ok: true, currentVersion: '0.3.8', latestVersion: '0.3.9', hasUpdate: true,
      releaseUrl: 'https://example.test/releases/0.3.9', channel: 'stable'
    } }
    await act(async () => root.render(createElement(SidebarStandardFooter, {
      focusModeEnabled: true, connectPhoneSidebarOpen: false,
      onFocusModeChange: vi.fn(), onOpenSettings: vi.fn(), onToggleConnectPhone: vi.fn(), onToggleTheme: vi.fn()
    })))
    const updates = container.querySelector('.kun-account-updates')!
    const update = updates.querySelector<HTMLButtonElement>('.ds-sidebar-update-chip')!
    expect(update.previousElementSibling?.getAttribute('data-footer-settings-slot')).toBe('spacer')
    const row = container.querySelector('.kun-account-dock-surface')!
    expect(updates.nextElementSibling).toBe(row)
    expect(row.querySelector('.ds-sidebar-update-chip')).toBeNull()
    const tools = row.querySelector('.kun-account-dock-tools')!
    expect(row.querySelector('[role="switch"]')?.nextElementSibling).toBe(tools)
    await act(async () => update.click())
    expect(updates.querySelector('[role="dialog"]')).not.toBeNull()
    expect(tools.querySelector('[aria-label="settings"]')).not.toBeNull()
    expect(tools.querySelector('[data-guided-tours-button]')).not.toBeNull()
    expect(tools.querySelector('[aria-label="claw"]')).not.toBeNull()
    expect(tools.querySelector('[aria-label="toggleTheme"]')).not.toBeNull()
  })

  it('keeps the same Focus and Settings order in the remote client without account or help controls', async () => {
    kunGui.isRemoteWeb = true
    await act(async () => root.render(createElement(SidebarStandardFooter, {
      focusModeEnabled: true, connectPhoneSidebarOpen: false,
      onFocusModeChange: vi.fn(), onOpenSettings: vi.fn(), onToggleConnectPhone: vi.fn(), onToggleTheme: vi.fn()
    })))
    const row = container.querySelector('.ds-sidebar-footer-bar')!
    const toggle = row.querySelector('[role="switch"]')!
    expect(row.firstElementChild?.getAttribute('data-footer-settings-slot')).toBe('spacer')
    expect(toggle.nextElementSibling?.getAttribute('aria-label')).toBe('settings')
    expect(row.querySelector('[data-guided-tours-button]')).toBeNull()
    expect(card()).toBeNull()
  })

  it('opens the avatar picker from the menu face and switches to the Kun look', async () => {
    const items = new Map<string, string>()
    vi.stubGlobal('localStorage', { getItem: (key: string) => items.get(key) ?? null, setItem: (key: string, value: string) => { items.set(key, value) } })
    resetAccountAvatarForTests()
    current = signedIn
    await act(async () => root.render(createElement(KunAccountControl)))
    await act(async () => entry().click())
    expect(document.querySelector('[data-kun-avatar-picker]')).toBeNull()
    await act(async () => document.querySelector<HTMLButtonElement>('[data-kun-avatar-edit]')!.click())
    const option = (kind: string) => document.querySelector<HTMLButtonElement>(`[data-kun-avatar-option="${kind}"]`)!
    // No account photo and no picture yet: the first choice asks for one, Kun is worn.
    expect(option('own').textContent).toContain('kunAccountAvatarUpload')
    expect(option('kun').getAttribute('aria-checked')).toBe('true')
    await act(async () => option('kun').click())
    expect(JSON.parse(items.get('kun.account.avatar.v1')!).source).toBe('kun')
    vi.unstubAllGlobals()
  })

  it('stays out of the remote browser client', async () => {
    kunGui.isRemoteWeb = true
    await act(async () => root.render(createElement(KunAccountControl)))
    expect(container.innerHTML).toBe('')
  })
})
