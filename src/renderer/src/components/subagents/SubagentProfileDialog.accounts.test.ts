// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { withHarnessReadiness } from '@shared/test-support/harness-readiness'
import type { AdeHarnessRow } from '@shared/ade-harnesses'
import { ProfileDialog } from './SubagentProfileDialog'
import { useHarnessStore } from '../../store/harness-store'

vi.mock('../../store/harness-store', async (original) => ({
  ...await original<typeof import('../../store/harness-store')>(), loadHarnesses: vi.fn(),
  loadHarnessModels: vi.fn(), loadHarnessProviderGroups: vi.fn()
}))
const original = useHarnessStore.getState()
afterEach(() => { useHarnessStore.setState(original, true); vi.unstubAllGlobals() })

it.each([
  { id: 'cursor', mode: 'provider', transport: 'cursor-sdk' },
  { id: 'claude-code', mode: 'native-login', transport: 'agent-sdk' }
] as const)('persists the selected $id account when editing a worker previously bound to a Kun model', async ({ id, mode, transport }) => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const row: AdeHarnessRow = withHarnessReadiness({ definition: { id, displayName: id, transport, credentialModes: [mode],
    staticModels: ['system-only'], modelSource: 'probe', permissionModes: [], builtin: true },
    status: { harnessId: id, installed: 'yes', login: 'signed-in', checkedAt: '' } }, [{ harnessId: id, credentialMode: mode, providerId: 'work' }])
  useHarnessStore.setState({ rows: [row], claudeAccounts: [{ id: 'work', name: 'Work', models: ['account-model'], credentialStatus: 'ready' }],
    providerGroups: { cursor: { groups: [{ providerId: 'work', label: 'Work', models: ['account-model'] }], loading: false } } })
  const host = document.createElement('div'), root = createRoot(host)
  const save = vi.fn()
  try {
    await act(async () => root.render(createElement(ProfileDialog, { profile: { id: 'reviewer', name: 'Reviewer', enabled: true, mode: 'subagent', toolPolicy: 'inherit',
      model: 'ordinary-model', providerId: 'ordinary' }, builtin: false, isNew: true,
      groups: [{ providerId: 'ordinary', label: 'Ordinary', modelIds: ['ordinary-model'] }], onSave: save, onCancel: vi.fn() })))
    const agent = [...host.querySelectorAll('select')].find((item) => [...item.options].some((option) => option.value === id))!
    await act(async () => { agent.value = id; agent.dispatchEvent(new Event('change', { bubbles: true })) })
    const modelPicker = host.querySelector<HTMLButtonElement>('button[aria-label="Model"]') ??
      [...host.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.querySelector('.lucide-chevron-down') && button.classList.contains('w-full'))!
    await act(async () => modelPicker.click())
    const pick = [...host.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === 'account-model')
    expect(pick).toBeDefined()
    expect(host.textContent).not.toContain('ordinary-model')
    expect(host.textContent).not.toContain('system-only')
    await act(async () => pick!.click())
    await act(async () => host.querySelector<HTMLButtonElement>('[data-settings-action="primary"]')!.click())
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ harnessId: id, credentialMode: mode, providerId: 'work', model: 'account-model' }))
  } finally { await act(async () => root.unmount()) }
})
