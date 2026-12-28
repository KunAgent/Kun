// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppSettingsV1 } from '@shared/app-settings'
import { getKunRuntimeSettings } from '@shared/app-settings-kun-defaults'
import { rendererRuntimeClient } from '../../agent/runtime-client'
import i18n from '../../i18n'
import { useChatStore } from '../../store/chat-store'
import { resetHarnessPolling, useHarnessStore } from '../../store/harness-store'
import { readOverviewTourDue, useGuidedTourStore } from '../guided-tour/guided-tour-store'
import { InitialSetupDialog } from '../InitialSetupDialog'
import { installSettingsSmokeHost } from '../SettingsUiSmokeHost'
import { coerceRendererSettings } from '../settings-utils'

const initial = useChatStore.getState()
const catalog = useHarnessStore.getState()
const close = vi.fn()
const openCode = vi.fn(async () => {})
let root: Root
let boundary: ReturnType<typeof installSettingsSmokeHost>
const button = (selector: string) => document.querySelector<HTMLButtonElement>(selector)!
const agent = '[data-onboarding-local-choice="claude-code"]'
const primary = '[data-onboarding-primary]'
const writes = () => boundary.calls.filter((call) => call.name === 'setSettings').map((call) => call.args[0])
const harnesses = () => getKunRuntimeSettings(boundary.settings).harnesses
const render = async () => { await act(async () => root.render(createElement(InitialSetupDialog))) }
const click = async (selector: string) => { await act(async () => button(selector).click()) }

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  localStorage.clear()
  boundary = installSettingsSmokeHost(coerceRendererSettings({ version: 1, locale: 'zh', theme: 'light',
    initialSetupCompleted: false, agents: { kun: { approvalPolicy: 'on-request', sandboxMode: 'workspace-write' } } } as AppSettingsV1))
  useChatStore.setState({ initialSetupMode: 'required', closeInitialSetup: close, openCode, route: 'chat',
    runtimeConnection: 'idle', activeThreadId: null, workspaceRoot: '', reloadUiSettings: async () => {},
    probeRuntime: async () => { useChatStore.setState({ runtimeConnection: 'ready' }) } })
  await i18n.changeLanguage('zh')
  root = createRoot(document.body.appendChild(document.createElement('div')))
})
afterEach(async () => {
  await act(async () => root.unmount())
  resetHarnessPolling()
  useGuidedTourStore.setState(useGuidedTourStore.getInitialState(), true)
  localStorage.clear()
  useHarnessStore.setState(catalog, true)
  useChatStore.setState(initial, true)
  rendererRuntimeClient.invalidateSettings()
  document.body.replaceChildren()
  vi.restoreAllMocks()
  vi.clearAllMocks()
  vi.unstubAllGlobals()
})

describe('first-run local Agent path with the offline desktop bridge', () => {
  it('discovers before the first runtime probe and starts a native draft only after explicit verification', async () => {
    await render()
    expect(button('.kun-onb-eyebrow').textContent).toContain('选择开始方式')
    expect(button('.kun-onb-subtitle').textContent).toContain('配置模型')
    expect(button(agent).textContent).toContain('Claude Code')
    expect(button(primary).textContent).toContain('配置模型')
    await click('[data-onboarding-theme="dark"]')
    await click(agent)
    expect(document.querySelectorAll('.kun-onb-steps li')).toHaveLength(2)
    expect(button('[data-onboarding-permission="ask-for-approval"]').getAttribute('aria-checked')).toBe('true')
    expect(writes()).toEqual([])
    expect(boundary.harnessRuntime.calls.tests).toBe(0)
    await click(primary)
    expect(boundary.harnessRuntime.calls.tests).toBe(1)
    expect(writes()).toEqual([
      { agents: { kun: { harnesses: { enabledProfiles: expect.any(Array) } } } },
      { initialSetupCompleted: true, locale: 'zh', theme: 'dark', agents: { kun: { harnesses: { defaultHarnessId: 'claude-code' } } } }
    ])
    expect(harnesses().enabledProfiles).toEqual([{ harnessId: 'claude-code', credentialMode: 'native-login' }])
    expect(boundary.calls.some(({ name, args }) => name === 'runtimeRequest' && String(args[0]).includes('model-connections') && args[1] !== 'GET')).toBe(false)
    expect(useChatStore.getState()).toMatchObject({ composerHarnessId: 'claude-code', composerCredentialMode: 'native-login',
      composerModel: '', composerProviderId: '' })
    expect(readOverviewTourDue()).toBe(true)
    expect(openCode).toHaveBeenCalledOnce()
    expect(close).toHaveBeenCalledOnce()
  })

  it('offers the exact terminal login command on request without activating the Agent', async () => {
    await render()
    const command = 'C:/Program Files/Local Agent/claude.exe'
    const expected = `& '${command}'`
    await act(async () => useHarnessStore.setState(({ rows }) => ({ rows: rows.map((row) =>
      row.definition.id !== 'claude-code' ? row : {
        ...row, definition: { ...row.definition, setup: { login: { command: 'claude', args: [], note: 'type /login inside the session' } } },
        status: { ...row.status, login: 'signed-out' as const, resolvedCommand: command }
      }) })))
    expect(button(agent)).toBeNull()
    const copy = '[data-onboarding-copy-login]'
    expect(button(copy).title).toBe(expected)
    expect(document.body.textContent).toContain('/login')
    expect(document.body.textContent).not.toContain(command)
    const writeText = vi.fn().mockRejectedValueOnce(new Error('denied')).mockResolvedValueOnce(undefined)
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    await click(copy)
    expect(button('.kun-onb-manual-login').textContent).toBe(button(copy).title)
    await click(copy)
    expect(writeText).toHaveBeenCalledWith(expected)
    expect(button(copy).textContent).toContain('已复制')
    expect(button('.kun-onb-manual-login')).toBeNull()
    expect(boundary.harnessRuntime.calls.tests).toBe(0)
    expect(writes()).toEqual([])
  })

  it('keeps model setup available while scanning, when nothing is installed, and after a scan error', async () => {
    await render()
    const status = () => button('[data-onboarding-local] [role="status"]').textContent
    const rescan = '[data-onboarding-local-rescan]'
    await act(async () => useHarnessStore.setState({ rows: [], rowsLoading: true, rowsLoadedAt: undefined }))
    expect(status()).toContain('正在检测')
    expect(button(rescan).disabled).toBe(true)
    expect(button(primary).disabled).toBe(false)
    await act(async () => useHarnessStore.setState({ rowsLoading: false, rowsLoadedAt: Date.now() }))
    expect(status()).toContain('安装 Codex')
    expect(button(rescan).disabled).toBe(false)
    await act(async () => useHarnessStore.setState({ rowsError: 'offline' }))
    expect(status()).toContain('重新检测')
    expect(button(rescan).disabled).toBe(false)
    await click(primary)
    expect(button('[data-onboarding-step="model"]')).not.toBeNull()
    expect(writes()).toEqual([])
  })

  it('explains an outdated installation without offering an unusable connection', async () => {
    await render()
    const claude = useHarnessStore.getState().rows.find((row) => row.definition.id === 'claude-code')!
    await act(async () => useHarnessStore.setState({ rows: [
      { ...claude, status: { ...claude.status, versionSupported: false } }
    ] }))
    expect(button(agent)).toBeNull()
    expect(button('[data-onboarding-local] [role="status"]').textContent).toContain('还不能直接使用')
    expect(button('[data-onboarding-local-status="outdated"]').textContent).toContain('升级')
    expect(button(primary).disabled).toBe(false)
    expect(writes()).toEqual([])
  })

  it('keeps the chosen language and theme on skip, without opening a second modal or saving an Agent', async () => {
    await render()
    await click('[data-onboarding-locale="en"]')
    await click('[data-onboarding-theme="dark"]')
    await click(agent)
    await click('[data-onboarding-skip]')
    expect(writes()).toEqual([{ initialSetupCompleted: true, locale: 'en', theme: 'dark' }])
    expect(readOverviewTourDue()).toBe(false)
    expect(useGuidedTourStore.getState()).toMatchObject({ active: null, hint: true })
    expect(boundary.harnessRuntime.calls.tests).toBe(0)
    expect(close).toHaveBeenCalledOnce()
  })

  it('can go back to the provider flow, or skip without enabling anything', async () => {
    await render()
    await click(agent)
    await click('[data-onboarding-back]')
    await click(primary)
    expect(button('[data-onboarding-step="model"]')).not.toBeNull()
    await click('[data-onboarding-back]')
    await click(agent)
    await click('[data-onboarding-skip]')
    expect(writes()).toEqual([{ initialSetupCompleted: true }])
    expect(boundary.harnessRuntime.calls.tests).toBe(0)
    expect(close).toHaveBeenCalledOnce()
  })

  it.each(['preview', 'remote'])('does not offer desktop discovery in %s', async (mode) => {
    if (mode === 'remote') window.kunGui.isRemoteWeb = true
    else useChatStore.setState({ initialSetupMode: 'preview' })
    await render()
    expect(button('[data-onboarding-local]')).toBeNull()
    expect(boundary.calls.some(({ name, args }) => name === 'runtimeRequest' && String(args[0]).includes('/v1/harnesses'))).toBe(false)
    expect(writes()).toEqual([])
  })

  it('allows cancellation and ignores the late result of the first check', async () => {
    boundary.harnessRuntime.setOutcome('pending')
    await render()
    await click(agent)
    await click(primary)
    expect(boundary.harnessRuntime.calls.tests).toBe(1)
    expect(button('[data-onboarding-skip]').disabled).toBe(true)
    await click('.kun-onb-foot-end .kun-onb-ghost')
    await act(async () => boundary.harnessRuntime.resolvePending(true))
    expect(button(primary).disabled).toBe(false)
    expect(writes()).toEqual([])
    expect(close).not.toHaveBeenCalled()
  })

  it('retries after a failed handshake without changing an existing conversation', async () => {
    useChatStore.setState({ activeThreadId: 'existing', composerHarnessId: 'kun' })
    boundary.harnessRuntime.setOutcome('failure')
    await render()
    await click(agent)
    await click(primary)
    expect(button('[role="alert"]')).not.toBeNull()
    expect(writes()).toEqual([])
    expect(close).not.toHaveBeenCalled()
    boundary.harnessRuntime.setOutcome('success')
    await click(primary)
    expect(harnesses().defaultHarnessId).toBe('claude-code')
    expect(useChatStore.getState().composerHarnessId).toBe('kun')
    expect(close).toHaveBeenCalledOnce()
  })

  it('can resume a verified connection after the final save failed, without duplicating it', async () => {
    const save = window.kunGui.setSettings
    let fail = true
    vi.spyOn(window.kunGui, 'setSettings').mockImplementation(async (patch) => {
      if (patch.initialSetupCompleted && fail) { fail = false; throw new Error('offline') }
      return save(patch)
    })
    await render()
    await click(agent)
    await click(primary)
    expect(button('[role="alert"]')).not.toBeNull()
    expect(boundary.settings.initialSetupCompleted).toBe(false)
    expect(harnesses().defaultHarnessId).toBe('kun')
    expect(close).not.toHaveBeenCalled()
    await click(primary)
    expect(harnesses().enabledProfiles).toHaveLength(1)
    expect(harnesses().defaultHarnessId).toBe('claude-code')
    expect(close).toHaveBeenCalledOnce()
  })
})
