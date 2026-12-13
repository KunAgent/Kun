// @vitest-environment jsdom
import { act, createElement, useState, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AdeHarnessRow } from '@shared/ade-harnesses'
import { withHarnessReadiness } from '@shared/test-support/harness-readiness'
import { usePlanBuildAgentStore } from '../../plan/plan-build-agent-store'
import { useChatStore } from '../../store/chat-store'
import { useHarnessStore } from '../../store/harness-store'
import { UNGROUPED_MODEL_PROVIDER_ID } from '../chat/floating-composer-model-picker-logic'
import { PlanBuildAgentPicker, usePlanBuildRoute } from './PlanBuildAgentPicker'
import { PlanBuildHandoffRow } from './PlanBuildHandoffRow'

vi.mock('react-i18next', async (importOriginal) => ({
  ...await importOriginal<typeof import('react-i18next')>(),
  useTranslation: () => ({ t: (key: string) => key })
}))
vi.mock('../../store/harness-store', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../store/harness-store')>(),
  loadHarnesses: vi.fn(),
  loadHarnessModels: vi.fn(),
  loadHarnessProviderGroups: vi.fn()
}))

const READY_IDS = ['kun', 'deepseek-harness', 'cursor', 'antigravity', 'codex', 'opencode', 'devin', 'qoder', 'grok', 'morph', 'custom-agent']
const PLAN_ID = 'contrast-plan'
const OTHER_PLAN_ID = 'other-plan'
const COMPOSER = {
  composerHarnessId: 'kun', composerModel: 'test-model', composerProviderId: 'test',
  composerCredentialMode: 'provider', composerReasoningEffort: 'high'
} as const
const OTHER_ROUTE = { agentId: 'kun', model: 'other-model' }
const NATIVE_MODELS = ['codex-build', ...Array.from({ length: 8 }, (_, index) => `codex-alternate-${index}`)]

function harnessRow(id: string, installed: 'yes' | 'no' = 'yes'): AdeHarnessRow {
  return withHarnessReadiness({
    definition: { id, displayName: id, transport: 'agent-sdk', credentialModes: ['native-login'],
      permissionModes: [], modelSource: 'static', staticModels: [], builtin: true },
    status: { harnessId: id, installed, login: 'signed-in', checkedAt: '' }
  })
}

function ControlledPicker(): ReactElement {
  const [open, setOpen] = useState(false)
  const { route } = usePlanBuildRoute(PLAN_ID)
  return createElement('div', null,
    createElement('textarea', { 'aria-label': 'Composer draft', defaultValue: 'Unsent draft' }),
    createElement(PlanBuildAgentPicker, { planId: PLAN_ID, route, disabled: false, open, onOpenChange: setOpen }))
}

let host: HTMLDivElement
let root: Root
let originalChat: ReturnType<typeof useChatStore.getState>
let originalHarness: ReturnType<typeof useHarnessStore.getState>
let originalPlan: ReturnType<typeof usePlanBuildAgentStore.getState>
const openSettings = vi.fn()

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  openSettings.mockClear()
  originalChat = useChatStore.getState()
  originalHarness = useHarnessStore.getState()
  originalPlan = usePlanBuildAgentStore.getState()
  useChatStore.setState({ ...COMPOSER, activeThreadId: null, composerModelGroups: [
    { providerId: 'test', label: 'Test', modelIds: ['test-model', 'test-alternate'], modelProfiles: {
      'test-model': {
        inputModalities: ['text'], outputModalities: ['text'], supportsToolCalling: true, messageParts: ['text'],
        reasoning: { supportedEfforts: ['low', 'high'], defaultEffort: 'high', requestProtocol: 'none' }
      }
    } }
  ], openSettings })
  useHarnessStore.setState({
    rows: [...READY_IDS.map((id) => harnessRow(id)), harnessRow('setup-agent', 'no')],
    models: { codex: { models: NATIVE_MODELS, loading: false } }, providerGroups: {}, settingsHarnessId: undefined
  })
  usePlanBuildAgentStore.setState({ plans: { [OTHER_PLAN_ID]: OTHER_ROUTE }, handoffs: {}, failures: {} })
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  useChatStore.setState(originalChat, true)
  useHarnessStore.setState(originalHarness, true)
  usePlanBuildAgentStore.setState(originalPlan, true)
  localStorage.removeItem('kun.planBuildAgent.v1')
  vi.unstubAllGlobals()
})

const render = async (element: ReactElement = createElement(ControlledPicker)): Promise<void> => {
  await act(async () => root.render(element))
}
const trigger = (): HTMLButtonElement => host.querySelector('button[aria-haspopup="dialog"]')!
const dialog = (): HTMLElement | null => document.querySelector('[role="dialog"]')
const agent = (id: string): HTMLButtonElement => dialog()!.querySelector(`[data-plan-build-agent-option="${id}"]`)!
const model = (id: string): HTMLButtonElement => dialog()!.querySelector(`[role="menuitemradio"][title="${id}"]`)!
const effort = (id: string): HTMLButtonElement => dialog()!.querySelector(`[data-model-row-effort-option="${id}"]`)!
const click = async (button: HTMLButtonElement): Promise<void> => { await act(async () => button.click()) }

function expectThemeSurface(element: Element): void {
  expect(element.classList.contains('bg-ds-card')).toBe(true)
  expect(element.classList.contains('text-ds-ink')).toBe(true)
  expect(element.classList.contains('bg-white')).toBe(false)
}

describe('plan build Agent logo contrast', () => {
  it.each(READY_IDS)('pairs the %s trigger logo with theme-aware foreground and background', async (agentId) => {
    await render(createElement(PlanBuildAgentPicker, {
      planId: PLAN_ID, route: { agentId }, disabled: false, open: false, onOpenChange: vi.fn()
    }))
    const logo = trigger().querySelector('[data-agent-icon]')
    expect(logo).not.toBeNull()
    expectThemeSurface(logo!.parentElement!)
  })

  it('uses the theme-aware rail for both ready and setup Agent logos', async () => {
    await render()
    await click(trigger())
    const rail = dialog()!.querySelector('nav.ds-composer-agent-rail')!
    for (const id of READY_IDS) expect(rail.querySelector(`[data-plan-build-agent-option="${id}"].text-ds-ink`)).not.toBeNull()
    expect(rail.querySelector('[data-plan-build-agent-setup-option="setup-agent"].text-ds-muted')).not.toBeNull()
    expect(rail.querySelector('.bg-white')).toBeNull()
  })

  it('keeps the handed-off Agent logo readable and preserves the rebuild action', async () => {
    const onRebuild = vi.fn()
    await render(createElement(PlanBuildHandoffRow, {
      handoff: { threadId: 'build-thread', route: { agentId: 'codex', model: 'test-model' } }, onRebuild
    }))
    expectThemeSurface(host.querySelector('[data-plan-build-handoff] > span')!)
    await click(host.querySelector('button')!)
    expect(onRebuild).toHaveBeenCalledOnce()
  })
})

describe('plan build executor and model dialog', () => {
  it('requests opening without rendering a dialog until the owner sets open', async () => {
    const onOpenChange = vi.fn()
    const props = { planId: PLAN_ID, route: { agentId: 'kun' }, disabled: false, onOpenChange }
    await render(createElement(PlanBuildAgentPicker, { ...props, open: false }))
    await click(trigger())
    expect(onOpenChange).toHaveBeenCalledExactlyOnceWith(true)
    expect(dialog()).toBeNull()

    await render(createElement(PlanBuildAgentPicker, { ...props, open: true }))
    expect(trigger().getAttribute('aria-expanded')).toBe('true')
    expect(trigger().getAttribute('aria-controls')).toBe(dialog()!.id)
    expect(document.getElementById(dialog()!.getAttribute('aria-describedby')!)?.textContent).toBe('planBuildAgentPlanScope')
  })

  it('browses another Agent without committing and restores the current Agent on reopen', async () => {
    await render()
    await click(trigger())
    const currentLabel = trigger().textContent
    await click(agent('codex'))
    expect(agent('codex').getAttribute('aria-pressed')).toBe('true')
    expect(model('codex-build').getAttribute('aria-checked')).toBe('false')
    expect(dialog()!.querySelector('[data-model-row-effort]')).toBeNull()
    expect(trigger().textContent).toBe(currentLabel)
    expect(usePlanBuildAgentStore.getState().plans).toEqual({ [OTHER_PLAN_ID]: OTHER_ROUTE })

    await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true })))
    expect(dialog()).toBeNull()
    expect(document.activeElement).toBe(trigger())
    await click(trigger())
    expect(agent('kun').getAttribute('aria-pressed')).toBe('true')
    expect(model('test-model').getAttribute('aria-checked')).toBe('true')
  })

  it('commits the browsed Agent only on model selection and leaves the composer route unchanged', async () => {
    await render()
    await click(trigger())
    await click(agent('codex'))
    await click(model('codex-build'))
    expect(usePlanBuildAgentStore.getState().plans).toEqual({
      [PLAN_ID]: { agentId: 'codex', model: 'codex-build', credentialMode: 'native-login' },
      [OTHER_PLAN_ID]: OTHER_ROUTE
    })
    expect(useChatStore.getState()).toMatchObject(COMPOSER)
    expect(host.querySelector('textarea')?.value).toBe('Unsent draft')
    expect(model('codex-build').getAttribute('aria-checked')).toBe('true')
    expect(trigger().textContent).toContain('codex-build')
  })

  it('uses no provider override when selecting an ungrouped model', async () => {
    useChatStore.setState({ composerModelGroups: [
      { providerId: UNGROUPED_MODEL_PROVIDER_ID, label: 'Models', modelIds: ['ungrouped-model'] }
    ], composerReasoningEffort: 'auto' })
    await render()
    await click(trigger())
    await click(model('ungrouped-model'))
    expect(usePlanBuildAgentStore.getState().plans[PLAN_ID]).toEqual({
      agentId: 'kun', model: 'ungrouped-model', reasoningEffort: 'auto'
    })
  })

  it('does not render the dialog when disabled even if the owner sets open', async () => {
    const onOpenChange = vi.fn()
    await render(createElement(PlanBuildAgentPicker, {
      planId: PLAN_ID, route: { agentId: 'kun' }, disabled: true, open: true, onOpenChange
    }))
    await click(trigger())
    expect(trigger().getAttribute('aria-expanded')).toBe('false')
    expect(dialog()).toBeNull()
    expect(onOpenChange).not.toHaveBeenCalled()
  })

  it('filters the browsed catalog and clears the query when switching catalogs', async () => {
    await render()
    await click(trigger())
    await click(agent('codex'))
    const search = dialog()!.querySelector<HTMLInputElement>('input[type="search"]')!
    const typeQuery = async (value: string): Promise<void> => {
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, value)
        search.dispatchEvent(new Event('input', { bubbles: true }))
      })
    }
    await typeQuery('unmatched')
    expect(dialog()!.textContent).toContain('composerNoMatchingModels')
    await typeQuery('build')
    expect([...dialog()!.querySelectorAll('[role="menuitemradio"]')].map((row) => row.getAttribute('title'))).toEqual(['codex-build'])
    expect(usePlanBuildAgentStore.getState().plans[PLAN_ID]).toBeUndefined()
    await click(agent('kun'))
    await click(agent('codex'))
    expect(dialog()!.querySelector<HTMLInputElement>('input[type="search"]')?.value).toBe('')
  })

  it('changes and resets the selected model reasoning for this plan without changing the composer', async () => {
    await render()
    await click(trigger())
    expect(effort('high').getAttribute('aria-checked')).toBe('true')
    await click(effort('kun-ultra'))
    expect(usePlanBuildAgentStore.getState().plans[PLAN_ID]).toEqual({
      agentId: 'kun', model: 'test-model', providerId: 'test', credentialMode: 'provider', reasoningEffort: 'kun-ultra'
    })
    expect(effort('kun-ultra').getAttribute('aria-checked')).toBe('true')
    await click(effort('auto'))
    expect(effort('auto').getAttribute('aria-checked')).toBe('true')
    expect(usePlanBuildAgentStore.getState().plans[PLAN_ID]?.reasoningEffort).toBe('auto')
    expect(useChatStore.getState()).toMatchObject(COMPOSER)
    expect(host.querySelector('textarea')?.value).toBe('Unsent draft')
  })

  it('closes and opens Agent settings for an unavailable Agent without committing a route', async () => {
    await render()
    await click(trigger())
    await click(dialog()!.querySelector('[data-plan-build-agent-setup-option="setup-agent"]')!)
    expect(dialog()).toBeNull()
    expect(useHarnessStore.getState().settingsHarnessId).toBe('setup-agent')
    expect(openSettings).toHaveBeenCalledExactlyOnceWith('agentsHarnesses')
    expect(usePlanBuildAgentStore.getState().plans[PLAN_ID]).toBeUndefined()
  })
})