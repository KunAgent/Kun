/** @vitest-environment jsdom */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { KundiveLauncherApi, KundivePhase } from '@shared/kundive'
import { SidebarStandardFooter } from '../components/sidebar/SidebarStandardFooter'
import { SETTINGS_CHANGED_EVENT } from '../lib/keyboard-shortcut-settings'
import { useToastStore } from '../toast/toast-store'

const env = vi.hoisted(() => ({ account: false, scene: false, openSettings: vi.fn(), getSettings: vi.fn() }))
vi.mock('../agent/runtime-client', () => ({ rendererRuntimeClient: { getSettings: env.getSettings } }))
vi.mock('../store/chat-store', () => ({ useChatStore: { getState: () => ({ openSettings: env.openSettings }) } }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('../components/account/KunAccountControl', () => ({ kunAccountAvailable: () => env.account, KunAccountControl: () => null }))
vi.mock('../components/sidebar/SidebarKunFooter', () => ({
  useSidebarSceneFooter: () => env.scene, SidebarKunStatus: () => null,
  SidebarFocusModeSwitch: () => createElement('button', { role: 'switch' })
}))
vi.mock('../components/sidebar/SidebarFocusModeControl', () => ({ SidebarFocusModeControl: () => createElement('button', { role: 'switch' }) }))
vi.mock('../components/sidebar/SidebarGuiUpdate', () => ({ SidebarGuiUpdate: () => null }))
vi.mock('../components/sidebar/SidebarControlPackageUpdate', () => ({ SidebarControlPackageUpdate: () => null }))
vi.mock('../components/guided-tour/GuidedToursButton', () => ({ GuidedToursButton: () => createElement('button', { 'data-guide': true }) }))

let root: Root
let host: HTMLDivElement
const gui = { platform: 'darwin', isRemoteWeb: false }
const api = { open: vi.fn(async () => {}), onState: vi.fn<KundiveLauncherApi['onState']>(), onSettings: vi.fn<KundiveLauncherApi['onSettings']>() }
const offState = vi.fn(), offSettings = vi.fn()
const launcher = () => host.querySelector<HTMLButtonElement>('.kundive-launcher')!
const settings = (enabled: boolean) => ({ agents: { kun: { lab: { kundive: { enabled } } } } })
const change = (enabled: boolean) => act(() => { window.dispatchEvent(new CustomEvent(SETTINGS_CHANGED_EVENT, { detail: settings(enabled) })) })
const render = async (focus = false) => act(async () => {
  root.render(createElement(SidebarStandardFooter, { focusModeEnabled: focus, onFocusModeChange: vi.fn(), onOpenSettings: vi.fn(), onToggleTheme: vi.fn() }))
})

beforeEach(() => {
  vi.clearAllMocks()
  env.scene = env.account = gui.isRemoteWeb = false
  gui.platform = 'darwin'
  env.getSettings.mockResolvedValue({ agents: { kun: { lab: {} } } })
  api.onState.mockReturnValue(offState)
  api.onSettings.mockReturnValue(offSettings)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('kunGui', gui)
  vi.stubGlobal('kundiveLauncher', api)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

it.each([[true, false], [false, false], [true, true], [false, true]])('places one launcher for account=%s scene=%s', async (account, scene) => {
  env.account = account
  env.scene = scene
  for (const focus of [false, true]) {
    await render(focus)
    expect(host.querySelectorAll('.kundive-launcher')).toHaveLength(1)
    if (account && !scene) expect(host.querySelector('.kun-account-dock-tools')!.firstElementChild).toBe(launcher())
    if (scene || account) expect(launcher().nextElementSibling).toBe(host.querySelector('[data-guide]'))
    else {
      expect(launcher().previousElementSibling).toBe(host.querySelector('[role=switch]'))
      expect(launcher().nextElementSibling?.getAttribute('aria-label')).toBe('settings')
    }
    launcher().focus()
    expect(document.activeElement).toBe(launcher())
    expect(launcher().querySelector('svg.lucide-kun-dive')).not.toBeNull()
    await act(async () => launcher().click())
  }
  expect(api.open).toHaveBeenCalledTimes(2)
  expect(api.onState).toHaveBeenCalledTimes(1)
})

it('shows one pending launch, offers a safe retry on failure and highlights only an open panel', async () => {
  env.account = true
  await render()
  let fail!: (reason: Error) => void
  api.open.mockImplementationOnce(() => new Promise<void>((_, reject) => { fail = reject }))
  act(() => { launcher().click(); launcher().click() })
  expect(api.open).toHaveBeenCalledOnce()
  expect(launcher().disabled).toBe(true)
  expect(launcher().title).toContain('loading')
  await act(async () => fail(new Error('private IPC details')))
  expect(launcher().disabled).toBe(false)
  expect(launcher().getAttribute('aria-pressed')).toBe('false')
  const [toast] = useToastStore.getState().items
  expect(toast).toMatchObject({ tone: 'error', title: 'kundiveOpenFailed' })
  expect(JSON.stringify(toast)).not.toContain('private IPC details')
  await act(async () => toast.actions![0].run())
  expect(api.open).toHaveBeenCalledTimes(2)
  expect(useToastStore.getState().items).toHaveLength(0)
  const update = api.onState.mock.calls[0]![0]
  act(() => update({ phase: 'idle', visible: true }))
  expect(launcher().getAttribute('aria-pressed')).toBe('true')
  expect(launcher().title).toBe('labKundiveTitle')
  act(() => update({ phase: 'idle', visible: false }))
  expect(launcher().getAttribute('aria-pressed')).toBe('false')
})

it('ignores a pending launch failure after disabling the shortcut', async () => {
  await render()
  let fail!: () => void
  api.open.mockImplementationOnce(() => new Promise<void>((_, reject) => { fail = reject }))
  act(() => launcher().click())
  change(false)
  change(true)
  await act(async () => fail())
  expect(useToastStore.getState().items).toHaveLength(0)
  expect(launcher().disabled).toBe(false)
})

it.each(['darwin', 'win32'])('tracks phases and navigation on %s and removes listeners on disable', async platform => {
  gui.platform = platform
  await render()
  const update = api.onState.mock.calls[0]![0]
  const navigate = api.onSettings.mock.calls[0]![0]
  for (const phase of ['listening', 'observing', 'planning', 'guiding', 'approval', 'executing', 'paused', 'done', 'error', 'stopped', 'idle'] as KundivePhase[]) {
    act(() => update({ phase, visible: true }))
    expect(launcher().getAttribute('aria-pressed')).toBe('true')
    if (phase !== 'idle') expect(launcher().title).toContain(`kundivePhase_${phase}`)
  }
  navigate('providers')
  navigate('speechToText')
  expect(env.openSettings.mock.calls).toEqual([['providers'], ['speechToText']])
  act(() => update({ phase: 'executing', visible: true }))
  change(false)
  expect(launcher()).toBeNull()
  expect(offState).toHaveBeenCalledOnce()
  expect(offSettings).toHaveBeenCalledOnce()
  change(true)
  expect(launcher().getAttribute('aria-pressed')).toBe('false')
})

it('does not let a slow initial read resurrect a disabled launcher', async () => {
  let finish!: (value: unknown) => void
  env.getSettings.mockReturnValueOnce(new Promise((resolve) => { finish = resolve }))
  await render()
  change(false)
  await act(async () => finish(settings(true)))
  expect(launcher()).toBeNull()
  expect(api.onState).not.toHaveBeenCalled()
})

it.each([['linux', false], ['win32', true], ['darwin', true]] as const)('does not subscribe on %s remote=%s', async (platform, remote) => {
  gui.platform = platform
  gui.isRemoteWeb = remote
  await render()
  expect(launcher()).toBeNull()
  expect(env.getSettings).not.toHaveBeenCalled()
  expect(api.onSettings).not.toHaveBeenCalled()
})
