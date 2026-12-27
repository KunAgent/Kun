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

const quotaState = vi.hoisted(() => ({ entry: null as unknown, selection: vi.fn() }))
vi.mock('../../hooks/use-composer-subscription-quota', () => ({
  useComposerSubscriptionQuota: (selection: unknown) => {
    quotaState.selection(selection)
    return { result: quotaState.entry ? { entry: quotaState.entry } : null }
  }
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

  it('follows the real Codex stops when switching between Max, Persistent and Ultra', async () => {
    const onChange = vi.fn()
    const renderLevel = (composerReasoningEffort: string) => renderPicker({
      composerModel: 'gpt', composerProviderId: 'native', composerReasoningEffort,
      composerModelGroups: [{ providerId: 'native', label: 'Codex', modelIds: ['gpt'], nativeHarnessId: 'codex',
        modelInfo: { gpt: { id: 'gpt', reasoningEfforts: ['high', 'max', 'persistent', 'ultra'] } } }],
      onComposerReasoningEffortChange: onChange
    })
    await renderLevel('max')
    expect(effortTrigger().dataset.effortLook).toBeUndefined()
    await act(async () => effortTrigger().click())
    const slider = effortSlider()
    expect(effortStops()).toEqual(['auto', 'high', 'max', 'persistent', 'ultra'])
    await act(async () => setSliderValue(3))
    expect(onChange).toHaveBeenLastCalledWith('persistent')
    await renderLevel('persistent')
    expect(effortTrigger().dataset.effortLook).toBe('persistent')
    expect(popover()?.dataset.effortLook).toBe('persistent')
    expect(popover()?.querySelector('.ds-effort-glint')).not.toBeNull()
    expect(popover()?.querySelector('[data-at-end]')).toBeNull()
    expect(slider.getAttribute('aria-valuetext')).toBe('Persistent')
    await renderLevel('ultra')
    expect(effortTrigger().dataset.effortLook).toBe('ultra')
    expect(popover()?.dataset.effortLook).toBe('ultra')
    expect(popover()?.querySelector('.ds-effort-glint, [role="tooltip"]')).toBeNull()
    expect(popover()?.querySelector('[data-at-end]')).not.toBeNull()
    await renderLevel('high')
    expect(popover()?.dataset.effortLook).toBeUndefined()
    expect(document.activeElement).toBe(slider)
  })

  it('keeps the localized Ultra label and describes only Kun Ultra with the usage hint', async () => {
    await renderPicker({ composerReasoningEffort: 'max' })
    await act(async () => effortTrigger().click())
    expect(popover()?.querySelector('[data-effort-value]')?.textContent).toBe('Ultra')
    expect(popover()?.dataset.effortLook).toBe('ultra')
    expect(effortSlider().hasAttribute('aria-describedby')).toBe(false)
    await renderPicker({ agentHarnessId: 'kun', composerReasoningEffort: 'kun-ultra' })
    expect(effortTrigger().dataset.effortLook).toBe('ultra')
    const hint = popover()!.querySelector('[role="tooltip"]')!
    expect(hint.textContent).toContain('independent checks')
    expect(effortSlider().getAttribute('aria-describedby')).toBe(hint.id)
    await renderPicker({ agentHarnessId: 'kun', composerReasoningEffort: 'max' })
    expect(popover()?.dataset.effortLook).toBeUndefined()
    expect(popover()?.querySelector('[role="tooltip"]')).toBeNull()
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
    expect(steps.map((step) => step.getAttribute('aria-label'))).toEqual(['默认', '低', '中', '高', 'Max'])
    expect(steps[0]!.getAttribute('aria-checked')).toBe('true')
    await act(async () => effortTrigger().click())
    expect(popover()).not.toBeNull()
    expect(document.querySelector('[data-composer-model-panel]')).toBeNull()
    await act(async () => modelTrigger().click())
    expect(popover()).toBeNull()
  })

  it('keeps catalog speed choices in the model panel and locks the quick slider', async () => {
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
    expect(popover()?.querySelector('[data-effort-fast]')).toBeNull()
    const modelButton = popover()!.querySelector<HTMLButtonElement>('.ds-composer-effort-model')!
    expect(modelButton.textContent).toBe('GPT Test Model')
    await act(async () => modelButton.click())
    const fast = () => document.querySelector<HTMLButtonElement>('[data-composer-speed="priority"]')!
    expect(fast().getAttribute('aria-checked')).toBe('false')
    await act(async () => fast().click())
    expect(onFast).toHaveBeenCalledExactlyOnceWith(true)
    await renderPicker({ ...props, composerFastMode: true })
    expect(fast().getAttribute('aria-checked')).toBe('true')
    await renderPicker({ ...props, canChangeModel: false, composerFastMode: true })
    await act(async () => effortTrigger().click())
    expect(popover()?.querySelector('.ds-composer-effort-model')?.textContent).toBe('GPT Test Model')
    expect(modelTrigger().disabled).toBe(true)
    expect(effortSlider().disabled).toBe(true)
    expect(effortReset()?.disabled).toBe(true)
    expect(popover()?.querySelector('[data-effort-fast]')).toBeNull()
    expect(popover()?.querySelector<HTMLButtonElement>('.ds-composer-effort-model')?.disabled).toBe(true)
    await act(async () => { setSliderValue(0); effortReset()!.click(); modelTrigger().click() })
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

  const previewModel = (): HTMLButtonElement => document.querySelector<HTMLButtonElement>('[data-model-nav][title="sonnet"]')!
  const seedCatalog = (): void => useHarnessStore.setState({ models: { 'claude-code': { models: ['sonnet'], loadedAt: Date.now(), loading: false } } })

  it('browses another Agent without changing the composer, and resets the view on close', async () => {
    seedCatalog()
    const agent = controls()
    const onPickModel = vi.fn(() => true)
    const onComposerModelChange = vi.fn()
    const onComposerReasoningEffortChange = vi.fn()
    await renderPicker({ onComposerModelChange, onComposerReasoningEffortChange,
      agentRail: { controls: agent, surface: 'code', disabled: false, onPickModel } })
    await openPanel()
    await act(async () => item('claude-code')!.click())
    expect(item('claude-code')?.getAttribute('aria-checked')).toBe('true')
    expect(previewModel().getAttribute('aria-checked')).toBe('false')
    expect(modelTrigger().title).toContain('deepseek-v4-pro')
    expect(onComposerModelChange).not.toHaveBeenCalled()
    expect(onComposerReasoningEffortChange).not.toHaveBeenCalled()
    expect(onPickModel).not.toHaveBeenCalled()
    expect(agent.onSelect).not.toHaveBeenCalled()
    await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true })))
    await openPanel()
    expect(item('kun')?.getAttribute('aria-checked')).toBe('true')
  })

  it('only stages a started-thread handoff after an explicit model pick', async () => {
    seedCatalog()
    const agent = controls({ needsConfirm: () => true })
    const onPickModel = vi.fn(() => true)
    await renderPicker({ agentRail: { controls: agent, surface: 'code', disabled: false, onPickModel } })
    await openPanel()
    await act(async () => item('claude-code')!.click())
    expect(onPickModel).not.toHaveBeenCalled()
    await act(async () => previewModel().click())
    expect(onPickModel).toHaveBeenCalledExactlyOnceWith('claude-code', 'sonnet', 'ade-cred:native-login')
    expect(agent.onSelect).not.toHaveBeenCalled()
    expect(document.querySelector('[data-composer-model-panel]')).toBeNull()
  })

  it.each([false, true])('offers a native default only for a successful empty catalog (failed: %s)', async (failed) => {
    await act(async () => useHarnessStore.setState({ models: { 'claude-code': {
      models: [], loadedAt: Date.now(), loading: false, ...(failed ? { error: 'catalog failed' } : {})
    } } }))
    const onPickModel = vi.fn(() => true)
    await renderPicker({ agentRail: { controls: controls(), surface: 'code', disabled: false, onPickModel } })
    await openPanel()
    await act(async () => item('claude-code')!.click())
    const useDefault = document.querySelector<HTMLButtonElement>('[data-agent-default-model]')
    expect(onPickModel).not.toHaveBeenCalled()
    if (failed) expect(useDefault).toBeNull()
    else {
      await act(async () => useDefault!.click())
      expect(onPickModel).toHaveBeenCalledExactlyOnceWith('claude-code', 'default', 'ade-cred:native-login')
    }
  })

  it.each(['workspace', 'model lock'])('allows browsing but not selection with a %s restriction', async (restriction) => {
    seedCatalog()
    const workspace = restriction === 'workspace'
    const agent = controls(workspace ? { workspaceRoots: ['/a', '/b'], supportsAdditionalRoots: () => false } : {})
    const onPickModel = vi.fn(() => true)
    await renderPicker({ canChangeModel: workspace, agentRail: { controls: agent, surface: 'code', disabled: false, onPickModel } })
    await openPanel()
    await act(async () => item('claude-code')!.click())
    expect(previewModel().disabled).toBe(true)
    expect(Boolean(document.querySelector('[data-agent-workspace-blocked]'))).toBe(workspace)
    await act(async () => previewModel().click())
    expect(onPickModel).not.toHaveBeenCalled()
    await act(async () => item('kun')!.click())
    expect(document.querySelector('[data-agent-catalog-preview]')).toBeNull()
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
    const onPickModel = vi.fn(() => true)
    await renderPicker({ agentRail: { controls: agent, surface: 'code', disabled: false, onPickModel } })
    await openPanel()
    // Only the model the Agent lists gets an engine icon; its sibling stays plain.
    expect(document.querySelectorAll('[data-model-engine-switch]')).toHaveLength(1)
    await act(async () => engineButton()!.click())
    expect(agent.onSelect).not.toHaveBeenCalled()
    expect(onPickModel).toHaveBeenCalledExactlyOnceWith('claude-code', 'DeepSeek-V4-Pro', 'ade-cred:native-login')
    expect(document.querySelector('[data-composer-model-panel]')).toBeNull()
  })

  it('shows no engine for a model the other Agent does not list, or when it cannot host the scope', async () => {
    knowClaudeCatalog(['sonnet'])
    const onPickModel = vi.fn(() => true)
    await renderPicker({ agentRail: { controls: controls(), surface: 'code', disabled: false, onPickModel } })
    await openPanel()
    expect(engineButton()).toBeNull()
    knowClaudeCatalog(['deepseek-v4-pro'])
    await renderPicker({ agentRail: { controls: controls({ workspaceRoots: ['/a', '/b'], supportsAdditionalRoots: () => false }), surface: 'code', disabled: false, onPickModel } })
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

  it('shares the exact active subscription with the rail and scopes other logins to the workspace', async () => {
    const quotaSelection = { harnessId: 'claude-code', credentialMode: 'native-login' as const,
      providerId: 'work', workspaceRoot: '/project' }
    quotaState.selection.mockClear()
    await renderPicker({ agentRail: { controls: controls({ harnessId: 'claude-code',
      credentialMode: 'native-login', quotaSelection }), surface: 'code', disabled: false } })
    await openPanel()
    expect(quotaState.selection).toHaveBeenCalledWith(quotaSelection)
    quotaState.selection.mockClear()
    await renderPicker({ agentRail: { controls: controls({ workspaceRoots: ['/another'] }), surface: 'code', disabled: false } })
    expect(quotaState.selection).toHaveBeenCalledWith({ ...quotaSelection, providerId: 'default', workspaceRoot: '/another' })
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

  it('shows Cursor subscription rail quota for a single ready account or the active selected account', async () => {
    const cursorSingle = withHarnessReadiness({
      definition: { id: 'cursor', displayName: 'Cursor', transport: 'cursor-sdk', credentialModes: ['provider'],
        permissionModes: [], modelSource: 'provider', staticModels: [], builtin: true },
      status: { harnessId: 'cursor', installed: 'yes', login: 'signed-in', checkedAt: '' }
    }, [{ harnessId: 'cursor', credentialMode: 'provider' as const, providerId: 'cursor-a' }])
    const cursorMulti = withHarnessReadiness({
      definition: cursorSingle.definition,
      status: cursorSingle.status
    }, [
      { harnessId: 'cursor', credentialMode: 'provider' as const, providerId: 'cursor-a' },
      { harnessId: 'cursor', credentialMode: 'provider' as const, providerId: 'cursor-b' }
    ])
    quotaState.entry = {
      providerId: 'cursor-a',
      providerName: 'Cursor',
      presetId: 'cursor-subscription',
      status: 'available',
      metrics: [
        { id: 'included-plan', label: 'Included plan usage', unit: 'USD', used: 14, limit: 20, remaining: 6, usedPercent: 70 },
        { id: 'auto-composer', label: 'Auto + Composer usage', unit: 'percent', usedPercent: 20 }
      ]
    }
    await renderPicker({ agentRail: { controls: controls({ rows: [cursorSingle] }), surface: 'code', disabled: false } })
    await openPanel()
    const singleBar = document.querySelector<HTMLElement>('[data-agent-rail-quota="cursor"]')
    expect(singleBar?.getAttribute('data-quota-level')).toBe('low')
    expect(singleBar?.style.getPropertyValue('--ds-rail-quota')).toBe('30%')

    await renderPicker({ agentRail: { controls: controls({ rows: [cursorMulti] }), surface: 'code', disabled: false } })
    expect(document.querySelector('[data-agent-rail-quota="cursor"]')).toBeNull()

    await renderPicker({
      agentRail: {
        controls: controls({ harnessId: 'cursor', harnessLabel: 'Cursor', credentialMode: 'provider', providerId: 'cursor-b', rows: [cursorMulti] }),
        surface: 'code',
        disabled: false
      }
    })
    expect(document.querySelector('[data-agent-rail-quota="cursor"]')).not.toBeNull()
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
