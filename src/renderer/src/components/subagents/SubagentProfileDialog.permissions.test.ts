// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { KunSubagentProfileV1 } from '@shared/app-settings'
import { KUN_RUNTIME_TOOLS_PATH } from '@shared/kun-endpoints'
import { useAgentRosterStore } from '../../store/agent-roster-store'
import { useHarnessStore } from '../../store/harness-store'
import { ProfileDialog } from './SubagentProfileDialog'
import { BUILTIN_TOOL_NAMES, newProfile, PRESET_COLORS } from './subagent-settings-support'

const originalStore = useHarnessStore.getState()
const originalRoster = useAgentRosterStore.getState()
let host: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  useHarnessStore.setState(originalStore, true)
  useAgentRosterStore.setState(originalRoster, true)
  vi.unstubAllGlobals()
})

async function renderDialog(overrides: Partial<KunSubagentProfileV1> = {}, builtin = false) {
  const runtimeRequest = vi.fn(async (path: string) => ({
    ok: true, status: 200, body: JSON.stringify(path === KUN_RUNTIME_TOOLS_PATH ? {
      mcpServers: [{ id: 'alpha', toolCount: 3 }, { id: 'beta', toolCount: 1 }],
      skills: { skills: [{ id: 'notes', name: 'Notes' }, { id: 'audit', name: 'Audit' }, { id: 'audit', name: 'Audit' }] }
    } : { harnesses: [] })
  }))
  vi.stubGlobal('kunGui', { runtimeRequest })
  const onSave = vi.fn<(profile: KunSubagentProfileV1) => void | Promise<void>>()
  const onCancel = vi.fn()
  await act(async () => root.render(createElement(ProfileDialog, {
    profile: { ...newProfile('code'), ...overrides }, isNew: !builtin, builtin, groups: [], onSave, onCancel
  })))
  return { runtimeRequest, onSave, onCancel }
}

const find = (selector: string): HTMLElement => {
  const node = host.querySelector<HTMLElement>(selector)
  expect(node, selector).not.toBeNull()
  return node!
}
const click = async (selector: string): Promise<void> => { await act(async () => find(selector).click()) }
const basic = '[role="tab"][id$="-basic"]'
const permissions = '[role="tab"][id$="-permissions"]'
const submit = '[data-settings-action="primary"]'
const radio = (scope: string): string => `input[type="radio"][value="${scope}"]`
const sectionCounts = (): string[] => Array.from(host.querySelectorAll('button[aria-expanded] > span'), (node) => node.textContent ?? '')

async function type(selector: string, text: string): Promise<void> {
  const input = find(selector)
  const proto = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(input, text)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

it('keeps the read-only default distinct from Custom, even before any exclusions or after clearing the last one', async () => {
  const { runtimeRequest, onSave } = await renderDialog()
  expect(runtimeRequest).not.toHaveBeenCalledWith(KUN_RUNTIME_TOOLS_PATH, 'GET')
  await act(async () => {
    find(basic).focus()
    find(basic).dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
  })
  expect(document.activeElement).toBe(find(permissions))
  expect(find(`${radio('readOnly')}:checked`)).toBeTruthy()
  expect(find(permissions).textContent).toContain(find(radio('readOnly')).parentElement!.textContent)
  await click(radio('custom'))
  expect(find(`${radio('custom')}:checked`)).toBeTruthy()
  await click('input[value="edit"]')
  await click('input[value="edit"]')
  await click(basic)
  await click(permissions)
  expect(find(`${radio('custom')}:checked`)).toBeTruthy()
  expect(runtimeRequest.mock.calls.filter(([path]) => path === KUN_RUNTIME_TOOLS_PATH)).toHaveLength(1)
  await click(submit)
  expect(onSave.mock.calls[0][0]).toMatchObject({ toolPolicy: 'inherit', surfaces: ['code'] })
  expect(onSave.mock.calls[0][0].blockedTools).toBeUndefined()
})

it('counts catalog intersections, searches collapsed tools, and saves independent exclusions without dropping stale IDs', async () => {
  const { onSave } = await renderDialog({
    toolPolicy: 'inherit', blockedTools: ['old', 'write'], blockedMcpServers: ['gone', 'alpha'], blockedSkills: ['removed', 'notes']
  })
  await click(permissions)
  expect(find(`${radio('custom')}:checked`)).toBeTruthy()
  const toolCount = `${BUILTIN_TOOL_NAMES.length - 1} / ${BUILTIN_TOOL_NAMES.length}`
  expect(sectionCounts()).toEqual([toolCount, '1 / 2', '1 / 2'])
  await click('button[aria-expanded="true"]')
  expect(find('input[value="write"]').closest('[hidden]')).not.toBeNull()
  await type('input[type="search"]', 'WRIT')
  expect(find('input[value="write"]').closest('[hidden]')).toBeNull()
  expect(sectionCounts()).toEqual([toolCount])
  await click('input[value="write"]')
  await type('input[type="search"]', '')
  await click('[role="switch"][aria-label="beta"]')
  await click('[role="switch"][aria-label="Notes"]')
  expect(sectionCounts().slice(1)).toEqual(['0 / 2', '2 / 2'])
  await click(submit)
  expect(onSave.mock.calls[0][0]).toMatchObject({
    toolPolicy: 'inherit', blockedTools: ['old'], blockedMcpServers: ['gone', 'alpha', 'beta'], blockedSkills: ['removed']
  })
})

it('preserves the allowlist and built-in identity; only All clears the exclusions', async () => {
  const { onSave } = await renderDialog({ id: 'explore', name: 'Explore', allowedTools: ['read'], blockedTools: ['read'] }, true)
  expect(find('input[data-dialog-initial]').matches(':disabled')).toBe(true)
  expect(host.querySelector('button[aria-pressed]')).toBeNull()
  await click(permissions)
  expect(find(`${radio('readOnly')}:checked`)).toBeTruthy()
  await click(radio('custom'))
  expect(find('input[value="read"]').matches(':checked')).toBe(false)
  expect(find('input[value="edit"]').matches(':disabled')).toBe(true)
  await click(radio('all'))
  await click(submit)
  const saved = onSave.mock.calls[0][0]
  expect(saved).toMatchObject({ name: 'Explore', allowedTools: ['read'], toolPolicy: 'inherit' })
  expect(saved.blockedTools).toBeUndefined()
})

it('locks dismissal and re-entry until save settles, keeps the edited draft on rejection, and lets the parent close on success', async () => {
  const { onSave, onCancel } = await renderDialog()
  const name = 'input[data-dialog-initial]'
  expect(document.activeElement).toBe(find(name))
  await type(name, '  Reviewer  ')
  await type('[data-subagent-owns]', 'Review changes')
  expect(host.querySelectorAll('button[aria-pressed]')).toHaveLength(6)
  await click(`button[aria-label$="${PRESET_COLORS[2]}"]`)
  let reject!: (reason: Error) => void
  onSave.mockImplementationOnce(() => new Promise<void>((_, fail) => { reject = fail }))
  await act(async () => { find(submit).click(); find(submit).click() })
  expect(onSave).toHaveBeenCalledTimes(1)
  expect(find(submit).matches(':disabled')).toBe(true)
  expect(find(name).matches(':disabled')).toBe(true)
  await act(async () => { find('dialog').dispatchEvent(new Event('cancel', { cancelable: true })) })
  expect(onCancel).not.toHaveBeenCalled()
  await act(async () => reject(new Error('write failed')))
  expect(find('[role="alert"]').textContent).toContain('write failed')
  expect((find(name) as HTMLInputElement).value).toBe('  Reviewer  ')
  expect(find(submit).matches(':disabled')).toBe(false)
  await click(submit)
  expect(onSave).toHaveBeenCalledTimes(2)
  expect(onSave.mock.calls[1][0]).toMatchObject({ name: 'Reviewer', color: PRESET_COLORS[2], owns: 'Review changes', toolPolicy: 'readOnly' })
  expect(host.querySelector('[role="alert"]')).toBeNull()
  expect(onCancel).not.toHaveBeenCalled()
  await act(async () => { find(submit).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
  expect(onCancel).toHaveBeenCalledTimes(1)
})
