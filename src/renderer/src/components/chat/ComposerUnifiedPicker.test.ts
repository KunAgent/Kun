// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AdeHarnessRow } from '@shared/ade-harnesses'
import type { ModelProviderModelGroup } from '@shared/kun-gui-api'
import { withHarnessReadiness } from '@shared/test-support/harness-readiness'
import i18n from '../../i18n'
import { FloatingComposerModelPicker } from './FloatingComposerModelPicker'
import type { ComposerAgentModeControls } from './FloatingComposerAgentModePicker'
import { ComposerHandoffBanner } from './ComposerHandoffBanner'
import { railQuotaLevel } from './ComposerAgentRailQuota'
import { useHarnessStore } from '../../store/harness-store'

const quotaState = vi.hoisted(() => ({ entry: null as unknown }))
vi.mock('../../hooks/use-composer-subscription-quota', () => ({
  useComposerSubscriptionQuota: () => ({ result: quotaState.entry ? { entry: quotaState.entry } : null })
}))

const DEEPSEEK: ModelProviderModelGroup = {
  providerId: 'deepseek', label: 'DeepSeek', modelIds: ['deepseek-v4-pro', 'deepseek-v4-flash'],
  modelProfiles: Object.fromEntries(['deepseek-v4-pro', 'deepseek-v4-flash'].map((id) => [id, {
    inputModalities: ['text'], outputModalities: ['text'], supportsToolCalling: true, messageParts: ['text'],
    reasoning: { supportedEfforts: ['off', 'low', 'medium', 'high', 'max'], defaultEffort: 'high', requestProtocol: 'deepseek-chat-completions' }
  }]))
}
const claudeRow: AdeHarnessRow = withHarnessReadiness({
  definition: { id: 'claude-code', displayName: 'Claude Code', transport: 'agent-sdk', credentialModes: ['native-login'],
    permissionModes: [], modelSource: 'static', staticModels: [], builtin: true },
  status: { harnessId: 'claude-code', installed: 'yes', login: 'signed-in', checkedAt: '' }
}, [{ harnessId: 'claude-code', credentialMode: 'native-login' as const }])

let host: HTMLDivElement
let root: Root
beforeEach(async () => {
  ;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  await i18n.changeLanguage('en')
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(async () => {
  quotaState.entry = null
  useHarnessStore.setState({ models: {} })
  await act(async () => root.unmount())
  host.remove()
  document.body.innerHTML = ''
  ;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = false
})

type PickerProps = Parameters<typeof FloatingComposerModelPicker>[0]
async function renderPicker(props: Partial<PickerProps>): Promise<void> {
  await act(async () => root.render(createElement(FloatingComposerModelPicker, {
    compact: false, mode: 'select', composerModel: 'deepseek-v4-pro', composerProviderId: 'deepseek',
    composerPickList: [], composerModelGroups: [DEEPSEEK], composerReasoningEffort: 'high', canChangeModel: true,
    quickEffort: true, onComposerModelChange: vi.fn(), onComposerReasoningEffortChange: vi.fn(), ...props
  })))
}
const effortTrigger = (): HTMLButtonElement => host.querySelector<HTMLButtonElement>('[data-composer-effort-trigger]')!
const modelTrigger = (): HTMLButtonElement => host.querySelector<HTMLButtonElement>('[data-composer-model-trigger]')!
const popover = (): HTMLElement | null => document.querySelector('[data-composer-effort-popover]')
const effortSlider = (): HTMLInputElement => popover()!.querySelector<HTMLInputElement>('input[type="range"]')!
const effortReset = (): HTMLButtonElement | null => popover()?.querySelector('[data-effort-reset]') ?? null
const effortStops = (): string[] => [...popover()!.querySelectorAll<HTMLElement>('[data-effort-stop]')]
  .map((stop) => stop.dataset.effortStop!)
const setSliderValue = (value: number): void => {
  const slider = effortSlider()
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(slider, String(value))
  slider.dispatchEvent(new Event('input', { bubbles: true }))
}
const pointer = (type: string, clientX: number): void => {
  effortTrigger().dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX }))
}

describe('unified composer capsule: reasoning hot zone', () => {
  it('moves the level out of the model trigger into its own control', async () => {
    await renderPicker({})
    expect(effortTrigger().dataset.effortLevel).toBe('high')
    expect(modelTrigger().querySelector('.ds-composer-model-trigger-effort')).toBeNull()
    expect(host.querySelector('.ds-composer-model-picker')?.classList.contains('is-split')).toBe(true)
  })

  it('keeps the single-button trigger when the quick control is not requested', async () => {
    await renderPicker({ quickEffort: false })
    expect(host.querySelector('[data-composer-effort-trigger]')).toBeNull()
    expect(modelTrigger().querySelector('.ds-composer-model-trigger-effort')).not.toBeNull()
  })

  it('uses only supported slider stops and keeps the popover open while changing the level', async () => {
    const onReasoning = vi.fn()
    await renderPicker({ onComposerReasoningEffortChange: onReasoning })
    await act(async () => effortTrigger().click())
    expect(effortStops()).toEqual(['off', 'low', 'medium', 'high', 'max'])
    expect(effortSlider().valueAsNumber).toBe(3)
    expect(popover()?.querySelector('.ds-composer-effort-action')).toBeNull()
    expect(effortReset()).toBeNull()
    expect(document.activeElement).toBe(effortSlider())
    await act(async () => setSliderValue(1))
    expect(onReasoning).toHaveBeenCalledExactlyOnceWith('low')
    await renderPicker({ composerReasoningEffort: 'low', onComposerReasoningEffortChange: onReasoning })
    expect(effortTrigger().dataset.effortLevel).toBe('low')
    expect(popover()?.querySelector('[data-effort-value]')?.textContent).toBe('Low')
    expect(effortSlider().getAttribute('aria-valuetext')).toBe('Low')
    await act(async () => effortSlider().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
    expect(popover()).toBeNull()
    expect(document.activeElement).toBe(effortTrigger())
  })

  it('restores the Codex default from the Chinese quick picker', async () => {
    await i18n.changeLanguage('zh')
    const onReasoning = vi.fn()
    const props = {
      composerModel: 'gpt', composerProviderId: 'native',
      composerModelGroups: [{ providerId: 'native', label: 'Codex', modelIds: ['gpt'], nativeHarnessId: 'codex',
        modelInfo: { gpt: { id: 'gpt', reasoningEfforts: ['low', 'medium', 'high', 'max'] } } }],
      onComposerReasoningEffortChange: onReasoning
    }
    await renderPicker({ ...props, composerReasoningEffort: 'max' })
    await act(async () => effortTrigger().click())
    expect(effortStops()).toEqual(['auto', 'low', 'medium', 'high', 'max'])
    expect(effortSlider().valueAsNumber).toBe(4)
    expect(popover()?.querySelector('[data-effort-value]')?.textContent).toBe('Max')
    expect(popover()?.querySelector('.ds-composer-effort-fill')?.hasAttribute('data-at-end')).toBe(true)
    expect(popover()?.querySelector('[data-effort-fast]')).toBeNull()
    expect(popover()?.querySelectorAll('.ds-composer-effort-action')).toHaveLength(1)
    expect(effortReset()?.title).toBe('沿用 Codex 的推理设置')
    await act(async () => effortReset()!.click())
    expect(onReasoning).toHaveBeenLastCalledWith('auto')
    await renderPicker({ ...props, composerReasoningEffort: 'auto' })
    expect(effortTrigger().textContent).toBe('默认')
    expect(effortSlider().valueAsNumber).toBe(0)
    expect(effortSlider().getAttribute('aria-valuetext')).toContain('沿用 Codex 的推理设置')
    expect(popover()?.querySelector('.ds-composer-effort-fill')).toBeNull()
    expect(effortReset()?.disabled).toBe(true)
    await act(async () => popover()!.querySelector<HTMLButtonElement>('.ds-composer-effort-model')!.click())
    expect(popover()).toBeNull()
    const row = document.querySelector('[data-model-row-effort]')!
    const steps = [...row.querySelectorAll('[role="radio"]')]
    expect(steps.map((step) => step.getAttribute('aria-label'))).toEqual(['默认', '低', '中', '高', '超高'])
    expect(steps[0]!.getAttribute('aria-checked')).toBe('true')
    await act(async () => effortTrigger().click())
    expect(popover()).not.toBeNull()
    expect(document.querySelector('[data-composer-model-panel]')).toBeNull()
    await act(async () => modelTrigger().click())
    expect(popover()).toBeNull()
  })

  it('preserves Fast controls and does not change settings while locked', async () => {
    const onReasoning = vi.fn()
    const onFast = vi.fn()
    const model = 'gpt'
    const props: Partial<PickerProps> = {
      composerModel: model, composerProviderId: 'codex', composerReasoningEffort: 'high',
      composerModelGroups: [{ providerId: 'codex', label: 'Codex', modelIds: [model], nativeHarnessId: 'codex',
        modelInfo: { [model]: { id: model, displayName: 'GPT Test Model', reasoningEfforts: ['low', 'high'] } },
        modelProfiles: { [model]: { inputModalities: ['text'], outputModalities: ['text'],
          supportsToolCalling: true, messageParts: ['text'], serviceTiers: ['priority'] } } }],
      onComposerReasoningEffortChange: onReasoning,
      onComposerFastModeChange: onFast
    }
    await renderPicker(props)
    await act(async () => effortTrigger().click())
    const fast = () => popover()!.querySelector<HTMLButtonElement>('[data-effort-fast]')!
    expect(popover()?.querySelector('.ds-composer-effort-model')?.textContent).toBe('GPT Test Model')
    expect(fast().getAttribute('aria-pressed')).toBe('false')
    await act(async () => fast().click())
    expect(onFast).toHaveBeenCalledExactlyOnceWith(true)
    await renderPicker({ ...props, canChangeModel: false, composerFastMode: true })
    expect(effortSlider().disabled).toBe(true)
    expect(effortReset()?.disabled).toBe(true)
    expect(fast().getAttribute('aria-pressed')).toBe('true')
    expect(fast().getAttribute('aria-disabled')).toBe('true')
    await act(async () => { setSliderValue(0); effortReset()!.click(); fast().click() })
    expect(onReasoning).not.toHaveBeenCalled()
    expect(onFast).toHaveBeenCalledTimes(1)
  })

  it('commits the scrubbed level on release without opening the popover', async () => {
    const onReasoning = vi.fn()
    await renderPicker({ onComposerReasoningEffortChange: onReasoning })
    await act(async () => pointer('pointerdown', 200))
    await act(async () => pointer('pointermove', 200 - 26 * 2))
    expect(effortTrigger().dataset.effortLevel).toBe('low')
    expect(onReasoning).not.toHaveBeenCalledWith('low')
    expect(document.querySelector('[data-composer-effort-hud]')?.textContent).toBe('Low')
    // A real release is followed by its click in the same task; that click must not open the popover.
    await act(async () => { pointer('pointerup', 200 - 26 * 2); effortTrigger().click() })
    expect(onReasoning).toHaveBeenLastCalledWith('low')
    expect(popover()).toBeNull()
    expect(document.querySelector('[data-composer-effort-hud]')).toBeNull()
  })

  it('treats a press that barely moves as a tap and steps with the arrow keys', async () => {
    const onReasoning = vi.fn()
    await renderPicker({ onComposerReasoningEffortChange: onReasoning })
    await act(async () => pointer('pointerdown', 200))
    await act(async () => pointer('pointermove', 203))
    await act(async () => pointer('pointerup', 203))
    await act(async () => effortTrigger().click())
    expect(popover()).not.toBeNull()
    expect(onReasoning).not.toHaveBeenCalled()
    await act(async () => effortTrigger().dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true })))
    expect(onReasoning).toHaveBeenLastCalledWith('max')
  })
})

describe('unified composer capsule: Agent rail', () => {
  const controls = (overrides: Partial<ComposerAgentModeControls> = {}): ComposerAgentModeControls => ({
    harnessId: 'kun', harnessLabel: 'Kun', rows: [claudeRow], loading: false,
    needsConfirm: () => false, onSelect: vi.fn(), onOpen: vi.fn(), onManage: vi.fn(), ...overrides
  })
  const openPanel = async (): Promise<void> => { await act(async () => modelTrigger().click()) }
  const item = (id: string): HTMLButtonElement | null => document.querySelector<HTMLButtonElement>(`[data-agent-rail-item][data-harness-id="${id}"]`)

  it('lists Kun and ready external Agents beside the model list and refreshes them on open', async () => {
    const agent = controls()
    await renderPicker({ agentRail: { controls: agent, surface: 'code', disabled: false } })
    expect(document.querySelector('[data-composer-agent-rail]')).toBeNull()
    await openPanel()
    expect(agent.onOpen).toHaveBeenCalledOnce()
    expect(document.querySelector('[data-composer-model-panel] [data-composer-agent-rail]')).not.toBeNull()
    expect(item('kun')?.getAttribute('aria-checked')).toBe('true')
    expect(item('claude-code')?.getAttribute('aria-checked')).toBe('false')
    expect(document.querySelector('[data-composer-model-panel] [data-model-nav]')).not.toBeNull()
  })

  it('switches the Agent in one click and keeps the panel open for the model pick', async () => {
    const agent = controls()
    await renderPicker({ agentRail: { controls: agent, surface: 'code', disabled: false } })
    await openPanel()
    await act(async () => item('claude-code')!.click())
    expect(agent.onSelect).toHaveBeenCalledWith('claude-code', 'code')
    expect(document.querySelector('[data-composer-model-panel]')).not.toBeNull()
  })

  it('applies a started-thread pick at once: no confirmation, the composer shows the handoff', async () => {
    const agent = controls({ needsConfirm: () => true })
    await renderPicker({ agentRail: { controls: agent, surface: 'code', disabled: false } })
    await openPanel()
    await act(async () => item('claude-code')!.click())
    expect(agent.onSelect).toHaveBeenCalledOnce()
    expect(agent.onSelect).toHaveBeenCalledWith('claude-code', 'code')
    expect(document.querySelector('[data-harness-switch-confirm]')).toBeNull()
    expect(document.querySelector('[data-agent-workspace-blocked-notice]')).toBeNull()
  })

  it('only refuses an Agent that cannot host the thread scope, with the scope listed', async () => {
    const agent = controls({ workspaceRoots: ['/a', '/b'], supportsAdditionalRoots: () => false })
    await renderPicker({ agentRail: { controls: agent, surface: 'code', disabled: false } })
    await openPanel()
    await act(async () => item('claude-code')!.click())
    expect(agent.onSelect).not.toHaveBeenCalled()
    const notice = document.querySelector('[data-agent-workspace-blocked-notice]')
    expect(notice?.textContent).toContain('Claude Code')
    expect(notice?.textContent).toContain('/b')
    await act(async () => document.querySelector<HTMLButtonElement>('[data-agent-mode-confirm-cancel]')!.click())
    expect(document.querySelector('[data-agent-workspace-blocked-notice]')).toBeNull()
    await act(async () => item('kun')!.click())
    expect(agent.onSelect).toHaveBeenCalledWith('kun', 'code')
  })

  it('opens Agent settings from the rail and shows the executing engine on the trigger icon', async () => {
    const agent = controls({ harnessId: 'claude-code', harnessLabel: 'Claude Code' })
    await renderPicker({ agentRail: { controls: agent, surface: 'code', disabled: false } })
    expect(host.querySelector('[data-composer-engine-badge="claude-code"]')).not.toBeNull()
    expect(modelTrigger().title).toContain('Claude Code')
    await openPanel()
    expect(item('claude-code')?.getAttribute('aria-checked')).toBe('true')
    await act(async () => document.querySelector<HTMLButtonElement>('[data-agent-mode-manage]')!.click())
    expect(agent.onManage).toHaveBeenCalledWith()
  })

  it('shows one Antigravity icon when its own account supplies the model', async () => {
    const agent = controls({ harnessId: 'antigravity', harnessLabel: 'Antigravity' })
    await renderPicker({
      composerModel: 'gemini-4-neon', composerProviderId: 'ade-cred:native-login',
      composerModelGroups: [{
        providerId: 'ade-cred:native-login', label: 'Antigravity account',
        agentIconId: 'antigravity', nativeHarnessId: 'antigravity', modelIds: ['gemini-4-neon']
      }],
      agentRail: { controls: agent, surface: 'code', disabled: false }
    })
    const trigger = modelTrigger()
    expect(trigger.querySelectorAll('[data-agent-icon="antigravity"]')).toHaveLength(1)
    expect(trigger.querySelector('[data-composer-engine-badge]')).toBeNull()
    expect(trigger.title).toContain('Antigravity / Antigravity account /')
  })

  it('shows no engine badge while Kun executes', async () => {
    await renderPicker({ agentRail: { controls: controls(), surface: 'code', disabled: false } })
    expect(host.querySelector('[data-composer-engine-badge]')).toBeNull()
  })
})

describe('unified composer panel: same-model engines, inline level and quota', () => {
  const controls = (overrides: Partial<ComposerAgentModeControls> = {}): ComposerAgentModeControls => ({
    harnessId: 'kun', harnessLabel: 'Kun', rows: [claudeRow], loading: false,
    needsConfirm: () => false, onSelect: vi.fn(), onOpen: vi.fn(), onManage: vi.fn(), ...overrides
  })
  const openPanel = async (): Promise<void> => { await act(async () => modelTrigger().click()) }
  const engineButton = (): HTMLButtonElement | null =>
    document.querySelector<HTMLButtonElement>('[data-model-engine-switch="claude-code"]')
  const knowClaudeCatalog = (models: string[]): void =>
    useHarnessStore.setState({ models: { 'claude-code': { models } } as never })

  it('offers an Agent that already lists the same model and runs it there in one click', async () => {
    knowClaudeCatalog(['DeepSeek-V4-Pro'])
    const agent = controls()
    const applyModel = vi.fn()
    await renderPicker({ agentRail: { controls: agent, surface: 'code', disabled: false, applyModel } })
    await openPanel()
    // Only the model the Agent lists gets an engine icon; its sibling stays plain.
    expect(document.querySelectorAll('[data-model-engine-switch]')).toHaveLength(1)
    await act(async () => engineButton()!.click())
    expect(agent.onSelect).toHaveBeenCalledWith('claude-code', 'code')
    expect(applyModel).toHaveBeenCalledWith('claude-code', 'DeepSeek-V4-Pro', undefined)
    expect(document.querySelector('[data-composer-model-panel]')).toBeNull()
  })

  it('shows no engine for a model the other Agent does not list, or when it cannot host the scope', async () => {
    knowClaudeCatalog(['sonnet'])
    await renderPicker({ agentRail: { controls: controls(), surface: 'code', disabled: false } })
    await openPanel()
    expect(engineButton()).toBeNull()
    knowClaudeCatalog(['deepseek-v4-pro'])
    await renderPicker({ agentRail: { controls: controls({ workspaceRoots: ['/a', '/b'], supportsAdditionalRoots: () => false }), surface: 'code', disabled: false } })
    expect(engineButton()).toBeNull()
  })

  it('does not offer engines outside the main composer rail', async () => {
    knowClaudeCatalog(['deepseek-v4-pro'])
    await renderPicker({})
    await openPanel()
    expect(document.querySelector('[data-model-engines]')).toBeNull()
  })

  it('adjusts the level from the selected model row', async () => {
    const onReasoning = vi.fn()
    await renderPicker({ onComposerReasoningEffortChange: onReasoning })
    await openPanel()
    const row = document.querySelector('[data-model-row-effort]')
    expect(row?.closest('[data-model-row]')?.textContent).toContain('deepseek-v4-pro')
    expect(row?.querySelector('[aria-checked="true"]')?.getAttribute('data-model-row-effort-option')).toBe('high')
    await act(async () => document.querySelector<HTMLButtonElement>('[data-model-row-effort-option="low"]')!.click())
    expect(onReasoning).toHaveBeenLastCalledWith('low')
  })

  it('keeps the inline level out of the picker that has no quick control', async () => {
    await renderPicker({ quickEffort: false })
    await openPanel()
    expect(document.querySelector('[data-model-row-effort]')).toBeNull()
  })

  it('shows the tightest subscription window under the Agent icon only when there is an answer', async () => {
    const rail = (): HTMLElement | null => document.querySelector('[data-agent-rail-quota="claude-code"]')
    await renderPicker({ agentRail: { controls: controls(), surface: 'code', disabled: false } })
    await openPanel()
    expect(rail()).toBeNull()
    quotaState.entry = {
      providerId: 'claude', providerName: 'Claude', status: 'available',
      metrics: [
        { id: 'five-hour', label: 'Five hour', unit: 'percent', usedPercent: 85, windowSeconds: 18_000 },
        { id: 'weekly', label: 'Weekly', unit: 'percent', usedPercent: 10, windowSeconds: 604_800 }
      ]
    }
    await renderPicker({ agentRail: { controls: controls(), surface: 'code', disabled: false } })
    expect(rail()?.getAttribute('data-quota-level')).toBe('critical')
    expect(rail()?.style.getPropertyValue('--ds-rail-quota')).toBe('15%')
    expect(document.querySelector('[data-agent-rail-quota="kun"]')).toBeNull()
  })

  it('hides the quota of an active Agent that runs on a provider key', async () => {
    quotaState.entry = { providerId: 'claude', providerName: 'Claude', status: 'available',
      metrics: [{ id: 'weekly', label: 'Weekly', unit: 'percent', usedPercent: 10, windowSeconds: 604_800 }] }
    await renderPicker({ agentRail: { controls: controls({ harnessId: 'claude-code', harnessLabel: 'Claude Code', credentialMode: 'provider' }), surface: 'code', disabled: false } })
    await openPanel()
    expect(document.querySelector('[data-agent-rail-quota]')).toBeNull()
  })

  it('grades the remaining allowance', () => {
    expect([100, 50, 49, 20, 19, 0].map(railQuotaLevel)).toEqual(['ok', 'ok', 'low', 'low', 'critical', 'critical'])
  })
})

describe('composer handoff notice', () => {
  it('names the target Agent and offers one click back to the thread Agent', async () => {
    const onUndo = vi.fn()
    await act(async () => root.render(createElement(ComposerHandoffBanner, {
      fromLabel: 'Kun', toLabel: 'Claude Code', onUndo, t: i18n.getFixedT('en', 'common')
    })))
    const banner = host.querySelector('[data-composer-handoff]')!
    expect(banner.textContent).toContain('Claude Code')
    expect(banner.querySelector('[data-composer-handoff-undo]')?.textContent).toContain('Kun')
    await act(async () => host.querySelector<HTMLButtonElement>('[data-composer-handoff-undo]')!.click())
    expect(onUndo).toHaveBeenCalledOnce()
  })
})
