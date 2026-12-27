/** @vitest-environment jsdom */
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { defaultKunRuntimeSettings, normalizeAppSettings, type AppSettingsV1 } from '@shared/app-settings'
import { diffSettingsPatch, mergeSettings } from './settings-utils'
import { kundiveModels } from '../kundive/kundive-models'
import type { SharedModelConnection } from './settings-section-providers-shared-api'
import { LaboratorySettingsSection } from './settings-section-laboratory'

const local: SharedModelConnection = {
  id: 'local', name: 'Local', accountId: 'A', enabled: true, kind: 'http', configured: true,
  authType: 'none', credentialStatus: 'not-required', models: ['Org/Raw'], useProxy: false, endpointFormat: 'chat_completions'
}
const subscription: SharedModelConnection = { ...local, id: 'sub', name: 'Subscription', accountId: 'B',
  kind: 'gemini-code-assist', credentialStatus: 'ready', authType: 'oauth' }

it('keeps exact account-bound chat IDs; excludes aliases, collisions, bad credentials, agents and non-chat metadata', () => {
  const cap = { id: 'Org/Raw', inputModalities: ['text', 'image'], outputModalities: ['text'], supportsToolCalling: false, messageParts: [] } as const
  const catalog = kundiveModels([
    { ...local, selectedModel: 'custom', models: ['custom', ...local.models, 'auto', '*', 'audio', 'a-tts', 'img', 'transcribe', 'gpt-live-1.2',
      'whisper', 'embedding', 'sora', 'reranker', 'bad\nmodel', 'mismatch'], modelCapabilities: {
      'Org/Raw': cap, img: { ...cap, id: 'img', outputModalities: ['image'] }, mismatch: cap
    } } as unknown as SharedModelConnection,
    subscription,
    ...[{ configured: false }, { enabled: false }, { accountId: '' }, { kind: 'agent-sdk' }, { kind: 'gemini-cli-api' },
      { credentialStatus: 'missing' }, { credentialStatus: 'unreadable' }, { id: '@route' }, { id: 'route-gateway:local' },
      { id: 'dup' }, { id: 'DUP' }].map((patch, i) => ({ ...local, id: `skip${i}`, ...patch } as SharedModelConnection))
  ])
  expect(catalog).toEqual([
    { providerId: 'local', name: 'Local', accountId: 'A', model: 'custom', vision: false },
    { providerId: 'local', name: 'Local', accountId: 'A', model: 'Org/Raw', vision: true },
    { providerId: 'sub', name: 'Subscription', accountId: 'B', model: 'Org/Raw', vision: false }
  ])
})

it('persists an explicit rebind even if two connections share model and account IDs', () => {
  const base = normalizeAppSettings({ agents: { kun: defaultKunRuntimeSettings() } } as AppSettingsV1)
  const original = { enabled: true, providerId: 'first', accountId: 'A', model: 'Org/Raw' }
  base.agents.kun.lab.kundive = original
  const pin = { ...original, providerId: 'second' }
  const next = mergeSettings(base, { agents: { kun: { lab: { kundive: pin } } } })
  const patch = diffSettingsPatch(base, next)
  expect(mergeSettings(base, patch).agents.kun.lab.kundive).toEqual(pin)
  const disabled = mergeSettings(next, { agents: { kun: { lab: { kundive: { enabled: false } } } } })
  expect(diffSettingsPatch(next, disabled).agents?.kun?.lab?.kundive).toEqual({ enabled: false })
})

afterEach(() => { vi.unstubAllGlobals() })
it('reads only the directory; shows setup, speech and permission entry points; never changes chat', async () => {
  const kun = defaultKunRuntimeSettings()
  const updateKun = vi.fn(), openSettingsCategory = vi.fn()
  const permissions = { needsPermission: true, accessibility: 'granted', screenRecording: 'denied' }
  const requestComputerUsePermission = vi.fn(async () => permissions)
  let providers: SharedModelConnection[] = []
  const runtimeRequest = vi.fn(async () => ({ ok: true, body: JSON.stringify({ schemaVersion: 1, revision: 1, providers }) }))
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('kunGui', { platform: 'darwin', runtimeRequest, requestComputerUsePermission, getComputerUsePermissions: async () => permissions })
  const host = document.createElement('div')
  const root = createRoot(host)
  const ctx = { kun, updateKun, openSettingsCategory, t: (key: string) => key, form: { agents: { kun } } }
  const render = () => act(async () => root.render(createElement(LaboratorySettingsSection, { ctx })))
  const card = () => host.querySelector('[aria-label="labKundiveTitle"].ds-settings-feature')!
  const click = (key: string) => act(async () => { Array.from(card().querySelectorAll('button')).find((b) => b.textContent === key)!.click() })
  try {
    await render()
    expect(card().textContent).toContain('labKundiveEmpty')
    expect(card().textContent).toContain('labKundiveType')
    runtimeRequest.mockRejectedValueOnce(new Error('unavailable'))
    await click('refresh')
    expect(card().textContent).toContain('labKundiveError')
    expect(card().textContent).toContain('computerUsePermission_denied')
    expect(requestComputerUsePermission).not.toHaveBeenCalled()
    await click('computerUseGrantAccessibility')
    expect(requestComputerUsePermission).toHaveBeenCalledWith('accessibility')
    await click('labKundiveConfigure')
    await click('speechToText')
    expect(openSettingsCategory.mock.calls).toEqual([['providers'], ['speechToText']])
    providers = [local, subscription]
    await click('refresh')
    expect(updateKun).not.toHaveBeenCalled()
    const select = card().querySelector('select')!
    expect(select.querySelectorAll('optgroup')).toHaveLength(2)
    const search = card().querySelector<HTMLInputElement>('input[type=search]')!
    const filter = (query: string) => act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, query)
      search.dispatchEvent(new Event('input', { bubbles: true }))
    })
    filter('missing')
    expect(select.disabled).toBe(true)
    expect(card().textContent).toContain('providerModelImportNoneMatch')
    filter('SUB org/raw')
    expect(select.querySelectorAll('optgroup')).toHaveLength(1)
    expect(updateKun).not.toHaveBeenCalled()
    await act(async () => { select.selectedIndex = 1; select.dispatchEvent(new Event('change', { bubbles: true })) })
    expect(search.value).toBe('')
    const pin = { providerId: 'sub', accountId: 'B', model: 'Org/Raw' }
    expect(updateKun.mock.calls).toEqual([[{ lab: { kundive: pin } }]])
    kun.lab.kundive = { enabled: true, ...pin, accountId: 'old' }
    await render()
    expect(card().textContent).toContain('labKundiveStale')
    expect(select.value).toBe('')
    await click('labKundiveClear')
    expect(updateKun).toHaveBeenLastCalledWith({ lab: { kundive: { providerId: '', accountId: '', model: '' } } })
    await act(async () => card().querySelector<HTMLButtonElement>('[role=switch]')!.click())
    expect(updateKun).toHaveBeenLastCalledWith({ lab: { kundive: { enabled: false } } })
    kun.lab.kundive.enabled = false
    await render()
    await act(async () => { window.dispatchEvent(new Event('focus')) })
    expect(card().querySelector('select')).toBeNull()
    expect(runtimeRequest.mock.calls).toEqual(Array(3).fill(['/v1/model-connections', 'GET', undefined]))
  } finally { act(() => root.unmount()) }
})
