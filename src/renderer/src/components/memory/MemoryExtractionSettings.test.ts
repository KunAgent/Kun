// @vitest-environment jsdom
import { act, createElement, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AdeHarnessRow } from '@shared/ade-harnesses'
import { normalizeAppSettings, type AppSettingsV1 } from '@shared/app-settings'
import i18n from '../../i18n'
import { useHarnessStore } from '../../store/harness-store'
import { MemoryExtractionQuickSettings } from './MemoryExtractionSettings'
import { memoryAgentGroups, memoryProviderGroups, pickMemoryTarget, targetGroup } from './memory-extraction-catalog'

const api = vi.hoisted(() => ({ providers: vi.fn(), gateway: vi.fn(), models: vi.fn(), save: vi.fn() }))
vi.mock('../rooms/rooms-client', () => ({ roomsRequest: api.providers }))
vi.mock('../../store/harness-store', async importOriginal => ({
  ...await importOriginal<typeof import('../../store/harness-store')>(),
  loadHarnesses: vi.fn(async () => {}), loadHarnessModels: api.models, loadHarnessProviderGroups: api.gateway
}))
vi.mock('../chat/ComposerAgentRailQuota', () => ({ SUBSCRIPTION_QUOTA_AGENTS: [], ComposerAgentRailQuota: () => null }))

function row(id: string, transport: string, providerId?: string) {
  const profile = { harnessId: id, credentialMode: 'native-login', providerId }
  return { enabled: true, definition: { id, displayName: id, builtin: true, transport,
    credentialModes: ['native-login', 'kun-gateway'] }, status: { installed: 'yes' }, enabledProfiles: [profile],
    readyProfiles: [{ ...profile, expiresAt: new Date(Date.now() + 60000).toISOString() }] } as unknown as AdeHarnessRow
}
const rows = [row('codex', 'codex-app-server'), row('claude-code', 'agent-sdk', 'personal'), row('other', 'acp')]
function Editor() {
  const [editing, setEditing] = useState(false)
  return createElement(MemoryExtractionQuickSettings, { editing, setEditing })
}
let root: Root
const initial = useHarnessStore.getState()
const click = async (selector: string, label = '') => {
  const button = [...document.querySelectorAll<HTMLButtonElement>(selector)].find(b => b.textContent?.includes(label))
  expect(button, `${selector} ${label} in ${document.body.textContent}`).toBeTruthy()
  await act(async () => button!.click())
}
const trigger = '[aria-haspopup="dialog"]'
const done = '[data-dispatch-model-footer] button'
beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  await i18n.changeLanguage('en')
  api.providers.mockResolvedValue([])
  const settings = normalizeAppSettings({} as AppSettingsV1)
  api.save.mockImplementation(async patch => ({ ...settings, agents: { kun: patch.agents.kun } }))
  vi.stubGlobal('kunGui', { getSettings: async () => settings, setSettings: api.save })
  useHarnessStore.setState({ rows, rowsLoading: false,
    models: { codex: { models: ['gpt-5', 'unverified'], modelInfo: [{ id: 'gpt-5', reasoningEfforts: ['low', 'high'], serviceTiers: [{ id: 'fast' }] }] } },
    claudeAccounts: [{ id: 'personal', name: 'Personal', credentialStatus: 'ready', models: ['claude-sonnet'],
      modelInfo: [{ id: 'claude-sonnet', reasoningEfforts: ['medium', 'high'] }] }]
  } as unknown as Partial<typeof initial>)
  root = createRoot(document.body.appendChild(document.createElement('div')))
})
afterEach(async () => {
  await act(async () => root.unmount())
  useHarnessStore.setState(initial, true)
  document.body.innerHTML = ''
  vi.unstubAllGlobals(); vi.clearAllMocks()
})

it('works without an API provider and stages native model, effort and a named fallback until Save', async () => {
  await act(async () => root.render(createElement(Editor)))
  await click('[data-memory-extraction] button')
  await click('button', 'Choose model')
  await click(trigger)
  await click('[data-harness-id="other"]')
  expect(document.body.textContent).toContain(i18n.t('memoryExtractionNoRoute'))
  await click('[data-harness-id="codex"]')
  expect(document.body.textContent).not.toContain('unverified')
  await click('button[data-model-nav]', 'gpt-5')
  expect(document.querySelector('[data-reasoning-effort="max"]')).toBeNull()
  await click('[data-composer-model-panel] [data-reasoning-effort="high"]')
  await click('[data-composer-speed="priority"]')
  expect(document.body.textContent).not.toContain(i18n.t('memoryExtractionUnavailable'))
  await click(done)
  await click('input[type="checkbox"]')
  await act(async () => document.querySelectorAll<HTMLButtonElement>(trigger)[1].click())
  await click('[data-harness-id="claude-code"]')
  await click('button[data-model-nav]', 'claude-sonnet')
  await click('[data-reasoning-effort="medium"]')
  await click(done)
  expect(api.save).not.toHaveBeenCalled()
  expect(api.gateway).not.toHaveBeenCalled()
  expect(document.querySelector('[data-pet-provider],[data-pet-model]')).toBeNull()
  await click('button', 'Save')
  expect(api.save).toHaveBeenCalledWith({ agents: { kun: { memoryExtraction: {
    mode: 'custom', primary: { kind: 'harness', harnessId: 'codex', model: 'gpt-5', reasoningEffort: 'high', serviceTier: 'priority' },
    fallback: { kind: 'harness', harnessId: 'claude-code', accountId: 'personal', model: 'claude-sonnet', reasoningEffort: 'medium' }
  } } } })
  await click('[data-memory-extraction] button')
  await click('button[aria-pressed]', 'Auto')
  await click('button', 'Save')
  expect(api.save).toHaveBeenLastCalledWith({ agents: { kun: { memoryExtraction: { mode: 'auto' } } } })
})

it('saves a provider-backed Agent and restores its rail selection without launching its CLI', async () => {
  const agent = row('team-agent', 'acp', 'p')
  agent.definition.credentialModes = ['provider']
  for (const p of [...agent.enabledProfiles!, ...agent.readyProfiles!]) p.credentialMode = 'provider'
  api.providers.mockResolvedValue([{ providerId: 'p', accountId: 'work', model: 'shared', providerLabel: 'Team', serviceTiers: [] }])
  useHarnessStore.setState({ rows: [agent], providerGroups: { 'team-agent': {
    loading: false, groups: [{ providerId: 'p', label: 'Team', models: ['shared'] }]
  } } } as unknown as Partial<typeof initial>)
  await act(async () => root.render(createElement(Editor)))
  await click('[data-memory-extraction] button')
  await click('button', 'Choose model')
  await click(trigger)
  await click('[data-harness-id="team-agent"]')
  await click('button[data-model-nav]', 'shared')
  await click(done)
  await click('button', 'Save')
  expect(api.save).toHaveBeenCalledWith({ agents: { kun: { memoryExtraction: { mode: 'custom', primary: {
    kind: 'provider', providerId: 'p', accountId: 'work', model: 'shared', sourceHarnessId: 'team-agent'
  } } } } })
  await click('[data-memory-extraction] button')
  await click(trigger)
  expect(document.querySelector('[data-harness-id="team-agent"]')?.getAttribute('aria-checked')).toBe('true')
  expect(api.models).not.toHaveBeenCalled()
})

it('never guesses the account for duplicate model IDs or exposes unsupported transports', () => {
  expect(memoryAgentGroups(rows[2], [{ providerId: 'ade-cred:native-login', label: 'Other', modelIds: ['same'] }], [])).toEqual([])
  const groups = memoryProviderGroups(['a', 'b'].map(accountId => ({ providerId: 'p', accountId, providerLabel: 'P',
    model: 'same', presetSource: undefined, reasoning: undefined, serviceTiers: [] })))
  const agent = row('other', 'acp', 'p')
  agent.definition.credentialModes = ['provider']
  for (const p of [...agent.enabledProfiles!, ...agent.readyProfiles!]) p.credentialMode = 'provider'
  const preview = [{ providerId: 'ade-cred:provider:p', label: 'P', modelIds: ['same', 'missing'] }]
  expect(memoryAgentGroups(agent, preview, groups)).toEqual([])
  const direct = memoryAgentGroups(agent, preview, groups.slice(1))
  const choice = { kind: 'provider', providerId: 'p', accountId: 'b', model: 'same' } as const
  expect(pickMemoryTarget(groups, 'kun', 'same', targetGroup(choice))).toEqual(choice)
  expect(pickMemoryTarget(groups, 'kun', 'same')).toBeUndefined()
  expect(pickMemoryTarget(direct, 'other', 'same', targetGroup(choice))).toEqual({ ...choice, sourceHarnessId: 'other' })
  expect(pickMemoryTarget(direct, 'other', 'missing', targetGroup(choice))).toBeUndefined()
})
