// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import type { AppSettingsV1 } from '@shared/app-settings'
import i18n from '../../i18n'
import { useChatStore } from '../../store/chat-store'
import { InitialSetupDialog } from '../InitialSetupDialog'
import { coerceRendererSettings } from '../settings-utils'
import { installSettingsSmokeHost } from '../SettingsUiSmokeHost'

it('opens the Agent Center directly from first run with no provider credential or registration', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const initial = coerceRendererSettings({ version: 1, locale: 'zh', theme: 'light', initialSetupCompleted: false } as AppSettingsV1)
  const boundary = installSettingsSmokeHost(initial)
  const previous = useChatStore.getState()
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  const close = vi.fn()
  try {
    useChatStore.setState({ initialSetupMode: 'required', closeInitialSetup: close, reloadUiSettings: vi.fn(async () => {}),
      probeRuntime: vi.fn(async () => {}), route: 'chat' })
    await i18n.changeLanguage('zh')
    await act(async () => root.render(createElement(InitialSetupDialog)))
    const button = [...document.querySelectorAll('button')].find((el) => el.textContent === '打开 Agent 中心')
    expect(button).toBeDefined()
    await act(async () => button!.click())
    expect(close).toHaveBeenCalledOnce()
    expect(useChatStore.getState()).toMatchObject({ route: 'settings', settingsSection: 'agentsHarnesses' })
    expect(boundary.settings.initialSetupCompleted).toBe(true)
    expect(boundary.calls.filter((call) => call.name === 'setSettings').map((call) => call.args[0])).toEqual([
      { initialSetupCompleted: true, locale: 'zh', theme: 'light' }
    ])
    expect(boundary.calls.filter((call) => call.name === 'runtimeRequest' && String(call.args[0]).includes('model-connections') &&
      call.args[1] !== 'GET')).toEqual([])
  } finally {
    await act(async () => root.unmount())
    host.remove()
    useChatStore.setState(previous, true)
    vi.unstubAllGlobals()
  }
})
