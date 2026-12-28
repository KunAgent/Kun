// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AdeHarnessRow } from '@shared/ade-harnesses'
import type { AppSettingsPatch, AppSettingsV1, KunHarnessSettingsV1 } from '@shared/app-settings'
import { defaultKunHarnessSettings } from '@shared/app-settings-kun-harness'
import { harnessProfileKey } from '@shared/harness-enablement'
import { withHarnessReadiness } from '@shared/test-support/harness-readiness'
import i18n from '../../i18n'
import { rendererRuntimeClient } from '../../agent/runtime-client'
import { SETTINGS_CHANGED_EVENT } from '../../lib/keyboard-shortcut-settings'
import { harnessRowAvailable, resetHarnessPolling, useHarnessStore } from '../../store/harness-store'
import { ComposerAgentRail } from './ComposerAgentRail'
import { FloatingComposerAgentModePicker, type ComposerAgentModeControls } from './FloatingComposerAgentModePicker'

const provider = vi.hoisted(() => ({ listHarnesses: vi.fn(), testHarness: vi.fn(), probeHarness: vi.fn() }))
vi.mock('../../agent/registry', () => ({ getProvider: () => provider }))

function row(id = 'pi', status: Partial<AdeHarnessRow['status']> = {}): AdeHarnessRow {
  return { definition: { id, displayName: id, transport: 'pi-rpc', credentialModes: ['native-login'],
    permissionModes: [], modelSource: 'probe', staticModels: [], builtin: true },
    status: { harnessId: id, installed: 'yes', login: 'signed-in', checkedAt: '', ...status } }
}
const profile = (harnessId = 'pi') => ({ harnessId, credentialMode: 'native-login' as const })
const proof = (id = 'pi') => ({ ok: true, harnessId: id, detect: { status: row(id).status },
  readiness: { usable: true, profileKey: harnessProfileKey(profile(id)), checks: [] } })
function deferred<T>() {
  let resolve!: (result: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}
let root: Root
let settings: KunHarnessSettingsV1
let controls: ComposerAgentModeControls
const app = () => ({ agents: { kun: { harnesses: settings } } }) as AppSettingsV1
const getSettings = vi.fn(async () => app())
const setSettings = vi.fn(async (patch: AppSettingsPatch) => {
  settings = { ...settings, ...patch.agents?.kun?.harnesses }
  return app()
})
const changed = vi.fn()
const browse = vi.fn()
const close = vi.fn()
const initial = useHarnessStore.getState()
const button = (selector: string) => document.querySelector<HTMLButtonElement>(selector)!
const local = (id = 'pi') => button(`[data-composer-local-agent="${id}"]`)
const refresh = () => button('[data-composer-local-refresh]')
const click = async (target: HTMLElement) => { await act(async () => target.click()) }

function Picker({ rail = false }) {
  const rows = useHarnessStore((state) => state.rows)
  const current = { ...controls, rows: rows.filter(harnessRowAvailable) }
  return rail ? createElement(ComposerAgentRail, { controls: current, disabled: false, surface: 'code',
    browsedHarnessId: 'kun', onBrowse: browse, onClose: close, t: i18n.getFixedT('en', 'common') })
    : createElement(FloatingComposerAgentModePicker, { controls: current, surface: 'code' })
}
async function open(rows = [row()], rail = false) {
  await act(async () => {
    useHarnessStore.setState({ rows })
    root.render(createElement(Picker, { rail }))
  })
  if (!rail) await click(button('[data-agent-mode-trigger]'))
}

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('kunGui', { runtimeRequest: vi.fn(), getSettings, setSettings, getRuntimeSettingsSyncStatus: async () => ({ state: 'synced' }) })
  await i18n.changeLanguage('en')
  settings = defaultKunHarnessSettings()
  controls = { harnessId: 'kun', harnessLabel: 'Kun', loading: false, rows: [], discoverLocalAgents: true,
    onSelect: vi.fn(), onManage: vi.fn(), needsConfirm: () => false, onOpen: vi.fn() }
  provider.testHarness.mockImplementation(async (id: string) => proof(id))
  provider.listHarnesses.mockImplementation(async () => useHarnessStore.getState().rows.map((entry) => {
    const enabled = settings.enabledProfiles.filter((item) => item.harnessId === entry.definition.id)
    return enabled.length ? withHarnessReadiness(entry, enabled) : entry
  }))
  window.addEventListener(SETTINGS_CHANGED_EVENT, changed)
  root = createRoot(document.body.appendChild(document.createElement('div')))
})
afterEach(async () => {
  await act(async () => root.unmount())
  window.removeEventListener(SETTINGS_CHANGED_EVENT, changed)
  resetHarnessPolling()
  useHarnessStore.setState(initial, true)
  rendererRuntimeClient.invalidateSettings()
  document.body.replaceChildren()
  vi.clearAllMocks()
  vi.unstubAllGlobals()
})

describe('composer local connections', () => {
  it('does not read settings or discover from remote or non-main controls', async () => {
    window.kunGui.isRemoteWeb = true
    await open()
    expect(refresh()).toBeNull()
    window.kunGui.isRemoteWeb = false
    controls.discoverLocalAgents = false
    await open([row()], true)
    expect(refresh()).toBeNull()
    expect(getSettings).not.toHaveBeenCalled()
  })

  it('keeps configured, custom, disabled, incompatible and working routes outside discovery; sign-in just opens settings', async () => {
    settings.disabledIds = ['codex']
    settings.providers.devin = { command: '/opt/devin' }
    settings.defaults.opencode = { model: 'mine' }
    settings.enabledProfiles = [{ ...profile('claude-code'), providerId: 'work' }]
    const custom = row('custom'); custom.definition.builtin = false
    const derived = row('derived'); derived.definition.derivedFrom = 'pi'
    const terminal = row('terminal'); terminal.definition.transport = 'terminal'
    await open([row(), row('login', { login: 'signed-out' }), row('codex'), row('opencode'), row('devin'), row('claude-code'),
      custom, derived, terminal, row('old', { versionSupported: false }), row('missing', { installed: 'no' }),
      row('waiting', { detecting: true }), row('unavailable', { reasonCode: 'adapter_missing' }), withHarnessReadiness(row('connected'))])
    expect([...document.querySelectorAll('[data-composer-local-agent]')].map((el) => el.getAttribute('data-composer-local-agent'))).toEqual(['pi', 'login'])
    expect(button('[data-agent-mode-option="connected"]')).not.toBeNull()
    await click(local('login'))
    expect(controls.onManage).toHaveBeenCalledExactlyOnceWith('login')
    expect(refresh()).toBeNull()
    expect(provider.testHarness).not.toHaveBeenCalled()
    expect(provider.probeHarness).not.toHaveBeenCalled()
    expect(setSettings).not.toHaveBeenCalled()
    expect(controls.onSelect).not.toHaveBeenCalled()
  })

  it('rescans even an empty list of suggestions and retries a failed list without touching configured routes', async () => {
    settings.disabledIds = ['devin']
    settings.defaults.codex = { model: 'mine' }
    await open([row('pi', { installed: 'no' }), row('codex'), row('devin')], true)
    expect(local()).toBeNull()
    provider.listHarnesses.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce([row()])
    await click(refresh())
    expect(refresh().title).toContain('Scan failed')
    expect(provider.probeHarness).toHaveBeenCalledExactlyOnceWith('pi')
    await click(refresh())
    expect(local().title).toContain('browse models')
    expect(browse).not.toHaveBeenCalled()
    await click(local())
    expect(browse).toHaveBeenCalledExactlyOnceWith('pi')
    expect(controls.onSelect).not.toHaveBeenCalled()
    expect(local()).toBeNull()
  })

  it('retries failed checks and failed saves, then uses the latest settings and waits for a real proof', async () => {
    await open()
    provider.testHarness.mockResolvedValueOnce({ ...proof(), ok: false })
    await click(local())
    expect(local().title).toContain('Retry connection')
    expect(setSettings).not.toHaveBeenCalled()
    setSettings.mockRejectedValueOnce(new Error('offline'))
    await click(local())
    expect(local().title).toContain('Retry connection')
    expect(changed).not.toHaveBeenCalled()
    settings = { ...settings, enabledProfiles: [profile('codex')], disabledIds: ['devin'], defaults: { codex: { model: 'saved' } } }
    provider.listHarnesses.mockResolvedValueOnce([row()])
    await click(local())
    expect(setSettings).toHaveBeenLastCalledWith({ agents: { kun: { harnesses: { enabledProfiles: [profile('codex'), profile()] } } } })
    expect(changed).toHaveBeenCalledOnce()
    expect(controls.onSelect).not.toHaveBeenCalled()
    expect(local().title).toContain('Retry connection')
    await click(local())
    expect(controls.onSelect).toHaveBeenCalledExactlyOnceWith('pi', 'code')
    expect(setSettings).toHaveBeenCalledTimes(2)
  })

  it.each([true, false])('preserves multi-folder confirmation after connecting (supported: %s)', async (supported) => {
    controls.workspaceRoots = ['/one', '/two']
    controls.needsConfirm = () => true
    controls.supportsAdditionalRoots = () => supported
    await open()
    await click(local())
    expect(controls.onSelect).not.toHaveBeenCalled()
    expect(button('[data-agent-workspace-scope]').textContent).toContain('/two')
    const confirm = button('[data-agent-mode-confirm-yes]')
    expect(confirm.disabled).toBe(!supported)
    await click(confirm)
    expect(controls.onSelect).toHaveBeenCalledTimes(supported ? 1 : 0)
  })

  it.each(['disabled', 'named', 'edited', 'closed'])('rejects a late activation after the target was %s', async (reason) => {
    const pending = deferred<AppSettingsV1>()
    provider.testHarness.mockImplementationOnce(async () => { getSettings.mockReturnValueOnce(pending.promise); return proof() })
    await open([row(), row('codex')])
    await act(async () => { local().click(); local('codex').click() })
    expect(provider.testHarness).toHaveBeenCalledOnce()
    if (reason === 'closed') await click(button('[data-agent-mode-trigger]'))
    if (reason === 'disabled') settings.disabledIds = ['pi']
    if (reason === 'named') settings.enabledProfiles = [{ ...profile(), providerId: 'work' }]
    if (reason === 'edited') settings.providers.pi = { command: '/another/pi' }
    await act(async () => pending.resolve(app()))
    expect(setSettings).not.toHaveBeenCalled()
    expect(controls.onSelect).not.toHaveBeenCalled()
  })

  it('serializes writes across picker remounts and never switches for the closed picker', async () => {
    const pending = deferred<void>()
    setSettings.mockImplementationOnce(async (patch) => {
      await pending.promise
      settings = { ...settings, ...patch.agents?.kun?.harnesses }
      return app()
    })
    await open([row(), row('codex')])
    await click(local())
    expect(setSettings).toHaveBeenCalledOnce()
    await click(button('[data-agent-mode-trigger]'))
    await click(button('[data-agent-mode-trigger]'))
    await click(local('codex'))
    expect(provider.testHarness).toHaveBeenCalledTimes(2)
    expect(setSettings).toHaveBeenCalledOnce()
    await act(async () => pending.resolve())
    expect(settings.enabledProfiles).toEqual([profile(), profile('codex')])
    expect(controls.onSelect).toHaveBeenCalledExactlyOnceWith('codex', 'code')
  })

  it('does not let confirmation select a different account when the catalog changes', async () => {
    controls.needsConfirm = () => true
    await open()
    await click(local())
    const confirm = button('[data-agent-mode-confirm-yes]')
    expect(confirm.disabled).toBe(false)
    await act(async () => useHarnessStore.setState({ rows: [withHarnessReadiness(row(), [{ ...profile(), providerId: 'work' }])] }))
    expect(confirm.disabled).toBe(true)
    await click(confirm)
    expect(controls.onSelect).not.toHaveBeenCalled()
  })

  it('does not switch when another account arrives with the new proof', async () => {
    provider.listHarnesses.mockResolvedValueOnce([withHarnessReadiness(row(), [profile(), { ...profile(), providerId: 'work' }])])
    await open()
    await click(local())
    expect(changed).toHaveBeenCalledOnce()
    expect(controls.onSelect).not.toHaveBeenCalled()
    expect(button('[data-agent-mode-option="pi"]')).not.toBeNull()
  })
})
