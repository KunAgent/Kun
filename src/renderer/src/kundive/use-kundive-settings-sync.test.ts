/** @vitest-environment jsdom */
import { act, createElement, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { defaultKunRuntimeSettings, normalizeAppSettings, type AppSettingsV1 } from '@shared/app-settings'
import type { KundiveLauncherApi } from '@shared/kundive'
import { rendererRuntimeClient } from '../agent/runtime-client'
import { mergeSettings } from '../components/settings-utils'
import { useSettingsPersistence } from '../components/use-settings-persistence'
import { useKundiveSettingsSync } from './use-kundive-settings-sync'

const ref = <T,>(current: T) => ({ current })
const pin = { providerId: 'changed', accountId: 'account', model: 'same-name' }
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

it.each([['debounced', 'darwin'], ['in flight', 'darwin'], ['unmount', 'darwin'], ['debounced', 'win32']])('keeps a panel selection without dropping settings edits during %s on %s', async (phase, platform) => {
  vi.useFakeTimers()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const onSelection = vi.fn<KundiveLauncherApi['onSelection']>().mockReturnValue(vi.fn())
  vi.stubGlobal('kunGui', { platform })
  vi.stubGlobal('kundiveLauncher', { onSelection })
  const base = normalizeAppSettings({ agents: { kun: defaultKunRuntimeSettings() } } as AppSettingsV1)
  base.agents.kun.lab.kundive = { enabled: true, ...pin, providerId: 'old' }
  base.theme = 'light'
  const draft = { ...base, theme: 'dark' as const }
  const persisted = ref<AppSettingsV1 | null>(base), pending = ref<AppSettingsV1 | null>(null), version = ref(0)
  const committed = mergeSettings(draft, { agents: { kun: { lab: { kundive: pin } } } })
  let release!: (value: AppSettingsV1) => void
  const response = new Promise<AppSettingsV1>(resolve => { release = resolve })
  const save = vi.spyOn(rendererRuntimeClient, 'setSettings').mockReturnValueOnce(response).mockResolvedValue(committed)
  const scope = { persistedSettingsRef: persisted, pendingSnapshotRef: pending, draftVersion: version,
    saveTimer: ref(null), statusTimer: ref(null), flushOnUnmountRef: ref(null), setSaveStatus: vi.fn(),
    setSaveError: vi.fn(), setSaveIssue: vi.fn(), applyI18n: vi.fn(), reloadUiSettings: vi.fn(), probeRuntime: vi.fn() }
  let view!: AppSettingsV1, writes!: ReturnType<typeof useSettingsPersistence>, rebase!: ReturnType<typeof useKundiveSettingsSync>
  function Host() {
    const [form, setForm] = useState<AppSettingsV1 | null>(draft)
    view = form!
    rebase = useKundiveSettingsSync(persisted, pending, version, setForm)
    writes = useSettingsPersistence({ ...scope, form, setForm, rebaseKundive: rebase })
    return null
  }
  const root = createRoot(document.createElement('div'))
  try {
    act(() => root.render(createElement(Host)))
    writes.scheduleSave(draft)
    if (phase === 'in flight') await act(() => vi.advanceTimersByTimeAsync(451).then(() => {}))
    act(() => onSelection.mock.calls[0][0](pin))
    expect(view.theme).toBe('dark')
    expect(view.agents.kun.lab.kundive).toEqual({ enabled: true, ...pin })
    expect(persisted.current?.theme).toBe('light')
    expect(rebase(base, 0).agents.kun.lab.kundive).toMatchObject(pin)
    if (phase === 'unmount') act(() => root.unmount())
    else await act(() => vi.advanceTimersByTimeAsync(451).then(() => {}))
    expect(save).toHaveBeenCalledExactlyOnceWith({ theme: 'dark' })
    await act(async () => { release(phase === 'in flight' ? draft : committed); await writes.flushPendingSave() })
    expect(persisted.current?.agents.kun.lab.kundive).toMatchObject(pin)
    if (phase !== 'unmount') {
      expect(view.agents.kun.lab.kundive).toMatchObject(pin)
      const explicit = mergeSettings(view, { agents: { kun: { lab: { kundive: { ...pin, providerId: 'old' } } } } })
      save.mockResolvedValueOnce(explicit)
      writes.scheduleSave(explicit)
      await act(async () => { await writes.flushPendingSave() })
      expect(save).toHaveBeenLastCalledWith({ agents: { kun: { lab: { kundive: { ...pin, providerId: 'old' } } } } })
    }
  } finally { act(() => root.unmount()) }
})
