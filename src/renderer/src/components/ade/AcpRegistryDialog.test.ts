// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { defaultKunHarnessSettings, normalizeKunHarnessSettings } from '@shared/app-settings-kun-harness'
import { AcpRegistryDialog } from './AcpRegistryDialog'
import { registryStatus } from './acp-registry-client'

const mocks = vi.hoisted(() => ({ runtimeRequest: vi.fn(), probeHarnessDefinition: vi.fn() }))
vi.mock('../../agent/runtime-client', () => ({ rendererRuntimeClient: mocks }))
vi.mock('../../agent/registry', () => ({ getProvider: () => mocks }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
const release = (version: string) => {
  const source = `@local/pkg@${version}`
  const option = { kind: 'npx' as const, source, command: 'npx', args: ['--yes', '--ignore-scripts', '--registry=https://registry.npmjs.org/', '--', source] }
  const agent = { id: 'fixture', name: 'Demo', version, description: 'local fixture', fingerprint: 'a'.repeat(64), targets: [], options: [option] }
  return { agent, option, receipt: { id: agent.id, version, ...option } }
}
const old = release('1.9.0'), next = release('1.10.0')
const installed = normalizeKunHarnessSettings({ providers: {
  'registry-fixture': { extends: 'acp', command: 'npx', label: 'Local name', args: { mode: 'replace', values: old.option.args },
    env: { DEMO: '1' }, secretEnv: [{ name: 'API_KEY', secretRef: 'cred_fixture' }], acpRegistry: old.receipt }
} })
afterEach(() => { vi.resetAllMocks(); vi.unstubAllGlobals(); sessionStorage.clear() })

it.each([false, true])('search, prepare, explicit probe, then persist the tested provider (update=%s)', async update => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  sessionStorage.setItem('kun-agent-custom-draft-v1', '{"name":"unrelated"}')
  const settings = update ? installed : defaultKunHarnessSettings()
  const { agent, receipt } = next
  mocks.runtimeRequest.mockResolvedValueOnce({ ok: true, body: JSON.stringify({ platform: 'darwin-aarch64', agents: [agent] }) })
    .mockResolvedValueOnce({ ok: true, body: JSON.stringify(receipt) })
  mocks.probeHarnessDefinition.mockResolvedValueOnce({ ok: false, detail: 'fixture failure' }).mockResolvedValueOnce({ ok: true, durationMs: 3 })
  const container = document.createElement('div'), root = createRoot(container)
  const updateKun = vi.fn(), onSaved = vi.fn()
  const button = (key: string) => Array.from(container.querySelectorAll('button')).find(node => node.textContent?.endsWith(`.${key}`))!
  const search = async (value: string) => {
    const input = container.querySelector('input')!
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    await act(async () => { input.dispatchEvent(new Event('input', { bubbles: true })) })
  }
  try {
    await act(async () => root.render(createElement(AcpRegistryDialog, { settings, updateKun, onSaved, onClose: vi.fn(), settingsSurface: false })))
    expect(container.textContent).toContain('darwin-aarch64')
    await search('missing')
    expect(container.querySelector('article')).toBeNull()
    await search('@LOCAL')
    expect(mocks.runtimeRequest).toHaveBeenCalledTimes(1)
    await act(async () => button(update ? 'update' : 'install').click())
    expect(JSON.parse(mocks.runtimeRequest.mock.calls[1][2])).toEqual({ id: agent.id, kind: 'npx', version: agent.version, fingerprint: agent.fingerprint, confirm: true })
    expect(mocks.probeHarnessDefinition).not.toHaveBeenCalled()
    expect(button('save').disabled).toBe(true)
    await act(async () => button('run').click())
    expect(button('save').disabled).toBe(true)
    expect(container.textContent).not.toContain('acpFormSaveAnyway')
    await act(async () => button('run').click())
    expect(updateKun).not.toHaveBeenCalled()
    const probe = mocks.probeHarnessDefinition.mock.calls[1][0]
    expect(probe).toMatchObject({ id: 'registry-fixture', command: 'npx', args: receipt.args, displayName: update ? 'Local name' : 'Demo' })
    if (update) expect(probe).toMatchObject({ env: { DEMO: '1' }, secretEnv: [{ name: 'API_KEY', secretRef: 'cred_fixture' }] })
    await act(async () => button('save').click())
    const saved = normalizeKunHarnessSettings(updateKun.mock.calls[0][0].harnesses)
    expect(saved.providers['registry-fixture']).toMatchObject({ extends: 'acp', command: probe.command, args: { mode: 'replace', values: probe.args }, acpRegistry: receipt })
    expect(registryStatus(saved, agent, next.option)).toBe('current')
    expect(registryStatus(saved, old.agent, old.option)).toBe('conflict')
    expect(onSaved).toHaveBeenCalledOnce()
    expect(sessionStorage.getItem('kun-agent-custom-draft-v1')).toBe('{"name":"unrelated"}')
  } finally { await act(async () => root.unmount()) }
})

it('blocks overwrite of unrelated or locally edited commands and publisher changes', () => {
  const { agent, option } = next
  expect(registryStatus(installed, agent, { ...option, source: 'other@1.10.0' })).toBe('conflict')
  for (const override of [{ command: 'edited' }, { acpRegistry: undefined }, { args: { mode: 'replace', values: ['other'] } }]) {
    const settings = normalizeKunHarnessSettings({ providers: { 'registry-fixture': { ...installed.providers['registry-fixture'], ...override } } })
    expect(registryStatus(settings, agent, option)).toBe('conflict')
  }
})
