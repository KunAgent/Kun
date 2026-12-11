// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getModelProviderPreset, modelProviderPresetProfile } from '@shared/app-settings'
import type { ModelProviderModelGroup } from '@shared/kun-gui-api'
import i18n from '../../i18n'
import { FloatingComposerModelPicker } from './FloatingComposerModelPicker'
import {
  composerReasoningLevels,
  initialExpandedModelGroups
} from './floating-composer-model-panel'
import { composerModelDisplayName, resolveComposerReasoningSelection } from './floating-composer-model-picker-logic'

const CODEX: ModelProviderModelGroup = {
  providerId: 'codex-2',
  presetSource: 'codex',
  label: 'ChatGPT subscription 2',
  modelIds: ['gpt-5.4', 'gpt-5.4-mini', 'gpt-6-astra'],
  modelProfiles: {
    'gpt-5.4': { inputModalities: ['text', 'image'], outputModalities: ['text'], supportsToolCalling: true, messageParts: ['text', 'image_url'], serviceTiers: ['priority'] },
    'gpt-5.4-mini': { inputModalities: ['text', 'image'], outputModalities: ['text'], supportsToolCalling: true, messageParts: ['text', 'image_url'] },
    'gpt-6-astra': { inputModalities: ['text', 'image'], outputModalities: ['text'], supportsToolCalling: true, messageParts: ['text', 'image_url'], serviceTiers: [] }
  }
}
const DEEPSEEK: ModelProviderModelGroup = { providerId: 'deepseek', label: 'DeepSeek', modelIds: ['deepseek-v4-pro', 'deepseek-v4-flash'],
  modelProfiles: Object.fromEntries(['deepseek-v4-pro', 'deepseek-v4-flash'].map((id) => [id, {
    inputModalities: ['text'], outputModalities: ['text'], supportsToolCalling: true, messageParts: ['text'],
    reasoning: { supportedEfforts: ['off', 'low', 'medium', 'high', 'max'], defaultEffort: 'high', requestProtocol: 'deepseek-chat-completions' }
  }])) }

const numbered = (prefix: string, count: number): string[] => Array.from({ length: count }, (_, index) => `${prefix}-${index + 1}`)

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
  await act(async () => root.unmount())
  host.remove()
  document.body.innerHTML = ''
  ;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = false
})

type PickerProps = Parameters<typeof FloatingComposerModelPicker>[0]
async function renderPicker(props: Partial<PickerProps>): Promise<HTMLButtonElement> {
  await act(async () => root.render(createElement(FloatingComposerModelPicker, {
    compact: false,
    mode: 'select',
    composerModel: 'deepseek-v4-pro',
    composerProviderId: 'deepseek',
    composerPickList: [],
    composerModelGroups: [DEEPSEEK],
    composerReasoningEffort: 'high',
    canChangeModel: true,
    onComposerModelChange: vi.fn(),
    onComposerReasoningEffortChange: vi.fn(),
    ...props
  })))
  return host.querySelector<HTMLButtonElement>('[data-composer-model-trigger]')!
}
const panel = (): HTMLElement | null => document.querySelector('[data-composer-model-panel]')
const buttonWithText = (text: string): HTMLButtonElement | undefined =>
  [...document.querySelectorAll<HTMLButtonElement>('[data-composer-model-panel] button')].find((button) => button.textContent?.trim() === text)

describe('composer model and reasoning control', () => {
  it('offers Terra reasoning levels from the subscription preset instead of Auto alone', async () => {
    const provider = modelProviderPresetProfile(getModelProviderPreset('codex')!)
    const onReasoning = vi.fn()
    const trigger = await renderPicker({
      composerModel: 'gpt-6.1-terra', composerProviderId: provider.id, composerReasoningEffort: 'auto',
      composerModelGroups: [{ providerId: provider.id, label: provider.name, modelIds: ['gpt-6.1-terra'],
        modelProfiles: provider.modelProfiles }],
      onComposerReasoningEffortChange: onReasoning
    })
    expect(onReasoning).toHaveBeenLastCalledWith('low')
    await act(async () => trigger.click())
    const buttons = [...document.querySelectorAll<HTMLButtonElement>('[data-composer-model-panel] button[data-reasoning-effort]')]
    expect(buttons.map((button) => button.dataset.reasoningEffort)).toEqual(['low', 'medium', 'high', 'max'])
    expect(buttons.find((button) => button.dataset.reasoningEffort === 'low')?.getAttribute('aria-checked')).toBe('true')
    await act(async () => buttons.find((button) => button.dataset.reasoningEffort === 'max')!.click())
    expect(onReasoning).toHaveBeenLastCalledWith('max')
  })

  it('keeps a task picker open across model and reasoning changes until Done', async () => {
    const onModel = vi.fn()
    const onReasoning = vi.fn()
    const onOpen = vi.fn()
    const trigger = await renderPicker({ reasoningScope: 'task', composerReasoningEffort: undefined,
      onComposerModelChange: onModel, onComposerReasoningEffortChange: onReasoning, onOpenChange: onOpen })
    expect(onReasoning).not.toHaveBeenCalled()
    expect(trigger.textContent).toContain('Task default')
    await act(async () => trigger.click())
    expect(document.querySelector('[data-dispatch-model-footer]')?.textContent).toContain('Only applies to this task')
    expect(document.querySelector('[data-composer-reasoning-inherited]')).not.toBeNull()
    await act(async () => document.querySelector<HTMLButtonElement>('[data-composer-model-panel] button[data-reasoning-effort="high"]')?.click())
    expect(onReasoning).toHaveBeenLastCalledWith('high')
    const nextModel = document.querySelector<HTMLButtonElement>('[data-model-nav][title="deepseek-v4-flash"]')
    expect(nextModel).not.toBeNull()
    await act(async () => nextModel!.click())
    expect(onModel).toHaveBeenLastCalledWith('deepseek-v4-flash', 'deepseek')
    expect(panel()).not.toBeNull()
    expect(onOpen).toHaveBeenLastCalledWith(true)
    await act(async () => document.querySelector<HTMLButtonElement>('[data-dispatch-model-footer] button')?.click())
    expect(panel()).toBeNull()
    expect(onOpen).toHaveBeenLastCalledWith(false)
    expect(document.activeElement).toBe(trigger)
  })

  it.each(['unknown', 'unsupported'] as const)('explains a task model with %s reasoning instead of hiding the section', async (availability) => {
    const groups: ModelProviderModelGroup[] = [{ providerId: 'provider', label: 'Provider', modelIds: ['plain-model'],
      modelProfiles: availability === 'unsupported' ? { 'plain-model': { inputModalities: ['text'], outputModalities: ['text'],
        supportsToolCalling: true, messageParts: ['text'], supportsReasoning: false } } : {} }]
    const onReasoning = vi.fn()
    const trigger = await renderPicker({ reasoningScope: 'task', composerModel: 'plain-model', composerProviderId: 'provider',
      composerModelGroups: groups, onComposerReasoningEffortChange: onReasoning })
    await act(async () => trigger.click())
    expect(document.querySelector(`[data-composer-reasoning-unavailable="${availability}"]`)).not.toBeNull()
    expect(document.querySelectorAll('button[data-reasoning-effort]')).toHaveLength(0)
    expect(onReasoning).not.toHaveBeenCalled()
    expect(trigger.textContent).toContain(availability === 'unsupported' ? 'Not adjustable' : 'Task default')
  })

  it('normalizes only to reported model levels and intersects native transport capabilities', () => {
    const group: ModelProviderModelGroup = { ...DEEPSEEK, modelProfiles: { 'deepseek-v4-flash': {
      inputModalities: ['text'], outputModalities: ['text'], supportsToolCalling: true, messageParts: ['text'],
      reasoning: { supportedEfforts: ['off', 'high', 'max'], defaultEffort: 'max', requestProtocol: 'deepseek-chat-completions' } } } }
    const known = resolveComposerReasoningSelection({ groups: [group], model: 'deepseek-v4-flash', providerId: 'deepseek',
      effort: 'low', requireReportedLevels: true })
    expect(known.options.map((option) => option.id)).toEqual(['off', 'high', 'max'])
    expect(known.current).toBe('max')
    const native: ModelProviderModelGroup[] = [{ providerId: 'native', label: 'Native', modelIds: ['native-model'], nativeHarnessId: 'codex',
      modelInfo: { 'native-model': { id: 'native-model', displayName: 'Native model', reasoningEfforts: ['low', 'high', 'xhigh'], defaultReasoningEffort: 'high' } } }]
    const limited = resolveComposerReasoningSelection({ groups: native, model: 'native-model', providerId: 'native',
      effort: 'xhigh', requireReportedLevels: true, allowedEfforts: ['auto', 'high', 'xhigh'] })
    expect(limited.options.map((option) => option.id)).toEqual(['auto', 'high', 'xhigh'])
    expect(limited.current).toBe('xhigh')
    expect(resolveComposerReasoningSelection({ groups: [], model: 'unreported', requireReportedLevels: true }).availability).toBe('unknown')
  })

  it('offers every reasoning level for an Agent model whose levels were not reported', async () => {
    // CodeMaker/OpenCode report levels only for the model their probe session selected.
    const group: ModelProviderModelGroup = { providerId: 'ade-cred:native-login', label: 'CodeMaker account', nativeHarnessId: 'codemaker',
      modelIds: ['openai/gpt-6.1-sol', 'openai/gpt-6-luna'], modelInfo: { 'openai/gpt-6.1-sol': { id: 'openai/gpt-6.1-sol', displayName: 'GPT 6.1 Sol' },
        'openai/gpt-6-luna': { id: 'openai/gpt-6-luna', displayName: 'GPT 6 Luna', reasoningEfforts: ['low', 'high'] } } }
    const trigger = await renderPicker({ composerModel: 'openai/gpt-6.1-sol', composerProviderId: group.providerId, composerModelGroups: [group], composerReasoningEffort: 'auto' })
    await act(async () => trigger.click())
    expect([...document.querySelectorAll<HTMLButtonElement>('[role="radiogroup"] [role="radio"]')].map((segment) => segment.textContent))
      .toEqual(['Auto', 'Off', 'Low', 'Med', 'High', 'Ultra'])
    expect(document.querySelector('[data-composer-model-panel] button[data-reasoning-effort="auto"][aria-checked="true"]')).not.toBeNull()
  })

  it('groups a provider-qualified Agent catalog by provider and shows short names', async () => {
    const ids = ['openai/gpt-6-luna', 'openai/gpt-6-sol', 'opencode/big-pickle', 'opencode/exo-free']
    const group: ModelProviderModelGroup = { providerId: 'ade-cred:native-login', label: 'OpenCode account', nativeHarnessId: 'opencode',
      agentIconId: 'opencode', modelIds: ids, modelInfo: Object.fromEntries(ids.map((id) => [id, { id,
        displayName: id.startsWith('openai') ? `OpenAI/${id.slice(7).toUpperCase()}` : `OpenCode Zen/${id.slice(9)}` }])) }
    const trigger = await renderPicker({ composerModel: 'opencode/big-pickle', composerProviderId: group.providerId, composerModelGroups: [group] })
    expect(trigger.textContent).toContain('big-pickle')
    expect(trigger.textContent).not.toContain('OpenCode Zen')
    expect(trigger.querySelector('[data-model-source-icon="agent-account"] [data-agent-icon="opencode"]')).not.toBeNull()
    await act(async () => trigger.click())
    const sections = [...document.querySelectorAll('[data-model-provider-section]')].map((node) => node.getAttribute('aria-label'))
    expect(sections).toEqual(['OpenAI', 'OpenCode Zen'])
    // Control for the group test below: provider sections do carry a brand mark.
    expect(document.querySelectorAll('[data-model-provider-section] [data-provider-icon]').length).toBeGreaterThan(0)
    expect([...document.querySelectorAll('[role="menuitemradio"]')].map((row) => row.textContent)).toEqual(['GPT-6-LUNA', 'GPT-6-SOL', 'big-pickle', 'exo-free'])
    expect(document.querySelector('[role="menuitemradio"][aria-checked="true"]')?.getAttribute('title')).toBe('OpenCode Zen/big-pickle (opencode/big-pickle)')
  })

  it('groups an Agent catalog by its own option groups so same-named models stay distinguishable', async () => {
    const route = (name: string, model: string) => `["${name}","${model}"]`
    const rows = [
      [route('deepseek-official', 'deepseek-v4-flash'), 'deepseek-v4-flash', 'DeepSeek'],
      [route('deepseek-official', 'deepseek-flash'), 'DeepSeek-V4.1-Flash', 'DeepSeek'],
      [route('deepseek-account', 'deepseek-flash'), 'DeepSeek-V4.1-Flash', 'DeepSeek Account'],
      [route('deepseek-account', 'deepseek-v4-pro'), 'DeepSeek-V4-Pro', 'DeepSeek Account']
    ] as const
    const group: ModelProviderModelGroup = { providerId: 'ade-cred:native-login', label: 'DeepSeek Harness account', nativeHarnessId: 'deepseek-harness',
      modelIds: rows.map(([id]) => id), modelInfo: Object.fromEntries(rows.map(([id, displayName, section]) => [id, { id, displayName, group: section }])) }
    const trigger = await renderPicker({ composerModel: rows[2][0], composerProviderId: group.providerId, composerModelGroups: [group] })
    await act(async () => trigger.click())
    expect([...document.querySelectorAll('[data-model-provider-section]')].map((node) => node.getAttribute('aria-label'))).toEqual(['DeepSeek', 'DeepSeek Account'])
    expect([...document.querySelectorAll('[role="menuitemradio"]')].map((row) => row.textContent)).toEqual(rows.map(([, name]) => name))
    // Group headings carry no provider brand mark: they are routes, not providers.
    expect(document.querySelectorAll('[data-model-provider-section] [data-provider-icon]')).toHaveLength(0)
    const selected = document.querySelectorAll('[role="menuitemradio"][aria-checked="true"]')
    expect(selected).toHaveLength(1)
    expect(selected[0]!.closest('[data-model-provider-section]')?.getAttribute('aria-label')).toBe('DeepSeek Account')
  })

  it('opens one panel with reasoning segments above the model list', async () => {
    const onReasoning = vi.fn()
    const trigger = await renderPicker({ onComposerReasoningEffortChange: onReasoning })
    expect(trigger.textContent).toContain('deepseek-v4-pro')
    expect(trigger.textContent).toContain('High')
    await act(async () => trigger.click())
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
    const segments = [...document.querySelectorAll<HTMLButtonElement>('[role="radiogroup"] [role="radio"]')]
    expect(segments.map((segment) => segment.textContent)).toEqual(['Off', 'Low', 'Med', 'High', 'Ultra'])
    expect(segments.find((segment) => segment.getAttribute('aria-checked') === 'true')?.textContent).toBe('High')
    await act(async () => segments[1]!.click())
    expect(onReasoning).toHaveBeenCalledWith('low')
    // Changing the effort keeps the panel open for a model pick.
    expect(panel()).not.toBeNull()
    expect([...document.querySelectorAll('[role="menuitemradio"]')].map((row) => row.getAttribute('title'))).toEqual(['deepseek-v4-pro', 'deepseek-v4-flash'])
  })

  it('moves the effort with arrow keys', async () => {
    const onReasoning = vi.fn()
    const opened = await renderPicker({ onComposerReasoningEffortChange: onReasoning })
    await act(async () => opened.click())
    const group = document.querySelector<HTMLElement>('[role="radiogroup"]')!
    await act(async () => group.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })))
    expect(onReasoning).toHaveBeenLastCalledWith('max')
  })

  it('labels the native Codex default in the trigger and beside the manual levels', async () => {
    const onReasoning = vi.fn()
    const group: ModelProviderModelGroup = { providerId: 'ade-cred:native-login', label: 'Native sign-in', nativeHarnessId: 'codex',
      modelIds: ['gpt'], modelInfo: { gpt: { id: 'gpt', reasoningEfforts: ['low', 'medium', 'high'], defaultReasoningEffort: 'low' } } }
    const trigger = await renderPicker({ composerModel: 'gpt', composerProviderId: group.providerId, composerModelGroups: [group],
      composerReasoningEffort: 'auto', onComposerReasoningEffortChange: onReasoning })
    expect(trigger.textContent).toContain('Default')
    await act(async () => trigger.click())
    const segments = [...document.querySelectorAll<HTMLButtonElement>('[data-composer-model-panel] [role="radiogroup"] [role="radio"]')]
    expect(segments.map((segment) => segment.textContent)).toEqual(['Default', 'Low', 'Med', 'High'])
    expect([...segments[0]!.parentElement!.children]).toEqual(segments)
    expect(segments[0]!.title).toBe("Use Codex's default reasoning effort")
    expect(segments.filter((segment) => segment.getAttribute('aria-checked') === 'true').map((segment) => segment.dataset.reasoningEffort)).toEqual(['auto'])
    // Clicking the current setting preserves it.
    await act(async () => segments[0]!.click())
    expect(onReasoning).not.toHaveBeenCalled()
    await act(async () => segments[3]!.click())
    expect(onReasoning).toHaveBeenLastCalledWith('high')
    expect(composerReasoningLevels([{ id: 'auto', labelKey: '' }, { id: 'max', labelKey: '' }, { id: 'off', labelKey: '' }])).toEqual(['off', 'max'])
  })

  it('walks between Auto and the levels with arrow keys', async () => {
    const onReasoning = vi.fn()
    const group: ModelProviderModelGroup = { providerId: 'ade-cred:native-login', label: 'Native sign-in', nativeHarnessId: 'codex',
      modelIds: ['gpt'], modelInfo: { gpt: { id: 'gpt', reasoningEfforts: ['low', 'medium', 'high'], defaultReasoningEffort: 'low' } } }
    const trigger = await renderPicker({ composerModel: 'gpt', composerProviderId: group.providerId, composerModelGroups: [group],
      composerReasoningEffort: 'low', onComposerReasoningEffortChange: onReasoning })
    await act(async () => trigger.click())
    const radios = document.querySelector<HTMLElement>('[data-composer-model-panel] [role="radiogroup"]')!
    await act(async () => radios.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true })))
    expect(onReasoning).toHaveBeenLastCalledWith('auto')
  })

  it('shows Fast on the trigger and switches it back to Standard inside the panel', async () => {
    const onFast = vi.fn()
    const trigger = await renderPicker({ composerModel: 'gpt-5.4', composerProviderId: 'codex-2', composerModelGroups: [CODEX],
      composerFastMode: true, onComposerFastModeChange: onFast })
    expect(trigger.querySelector('.lucide-zap')).not.toBeNull()
    expect(trigger.getAttribute('aria-label')).toContain('Fast mode on')
    await act(async () => trigger.click())
    expect(document.querySelector('.ds-composer-panel-toggle.is-fast')).toBeNull()
    const fast = document.querySelector<HTMLButtonElement>('[data-composer-speed="priority"]')!
    expect(fast.getAttribute('aria-checked')).toBe('true')
    await act(async () => document.querySelector<HTMLButtonElement>('[data-composer-speed="standard"]')!.click())
    expect(onFast).toHaveBeenCalledWith(false)
  })

  it('offers Ultrafast only when that Codex model catalog lists it', async () => {
    const onSpeed = vi.fn()
    const tier = (id: string, name: string, description: string) => ({ id, name, description })
    const group: ModelProviderModelGroup = {
      providerId: 'ade-cred:native-login', label: 'Codex', nativeHarnessId: 'codex',
      modelIds: ['gpt-6.2-sol', 'gpt-6-luna'],
      modelInfo: {
        'gpt-6.2-sol': { id: 'gpt-6.2-sol', serviceTiers: [
          tier('priority', 'Fast', '2x speed, increased usage'),
          tier('ultrafast', 'Ultrafast', 'The fastest available responses for latency-sensitive work.')
        ] },
        'gpt-6-luna': { id: 'gpt-6-luna', serviceTiers: [tier('priority', 'Fast', '1.5x speed')] }
      }
    }
    const trigger = await renderPicker({
      composerModel: 'gpt-6.2-sol', composerProviderId: group.providerId, composerModelGroups: [group],
      composerSpeedTier: 'ultrafast', onComposerSpeedTierChange: onSpeed, onComposerFastModeChange: vi.fn()
    })
    expect(trigger.querySelector('[data-composer-speed-active="ultrafast"]')?.textContent).toBe('Ultrafast')
    await act(async () => trigger.click())
    expect([...document.querySelectorAll('[data-composer-speed]')].map((node) => node.getAttribute('data-composer-speed')))
      .toEqual(['standard', 'priority', 'ultrafast'])
    expect(document.querySelector('[data-composer-speed="ultrafast"]')?.textContent).toContain('latency-sensitive')
    expect(document.querySelector('[data-composer-speed="ultrafast"]')?.getAttribute('aria-checked')).toBe('true')
    await act(async () => document.querySelector<HTMLButtonElement>('[data-composer-speed="priority"]')!.click())
    expect(onSpeed).toHaveBeenCalledWith('priority')

    await act(async () => root.render(createElement(FloatingComposerModelPicker, {
      compact: false, mode: 'select', composerModel: 'gpt-6-luna', composerProviderId: group.providerId,
      composerPickList: [], composerModelGroups: [group], canChangeModel: true, onComposerModelChange: vi.fn(),
      composerSpeedTier: 'ultrafast', onComposerSpeedTierChange: onSpeed, onComposerFastModeChange: vi.fn()
    })))
    expect([...document.querySelectorAll('[data-composer-speed]')].map((node) => node.getAttribute('data-composer-speed')))
      .toEqual(['standard', 'priority'])
    expect(document.querySelector('[data-composer-speed="standard"]')?.getAttribute('aria-checked')).toBe('true')
  })

  it.each([
    ['gpt-5.4-mini', 'Fast support is not confirmed for this model'],
    ['gpt-6-astra', 'This model does not offer Fast mode.']
  ])('explains why Fast is unavailable for %s', async (model, reason) => {
    const onFast = vi.fn()
    const trigger = await renderPicker({ composerModel: model, composerProviderId: 'codex-2', composerModelGroups: [CODEX],
      composerFastMode: true, onComposerFastModeChange: onFast })
    expect(trigger.querySelector('.lucide-zap')).toBeNull()
    await act(async () => trigger.click())
    const fast = document.querySelector<HTMLButtonElement>('.ds-composer-panel-toggle.is-fast')!
    expect(fast.getAttribute('aria-disabled')).toBe('true')
    expect(fast.getAttribute('aria-pressed')).toBe('false')
    expect(fast.title).toContain(reason)
    await act(async () => fast.click())
    expect(onFast).not.toHaveBeenCalled()
  })

  it('hides Fast for providers without it', async () => {
    const opened = await renderPicker({ composerFastMode: true, onComposerFastModeChange: vi.fn() })
    await act(async () => opened.click())
    expect(document.querySelector('.ds-composer-panel-toggle.is-fast')).toBeNull()
  })

  it('lists long catalogs by provider, expands the current one and filters across all', async () => {
    const onModel = vi.fn()
    const groups = [
      { providerId: 'alpha', label: 'Alpha', modelIds: numbered('alpha', 9) },
      { providerId: 'beta', label: 'Beta', modelIds: numbered('beta', 9) }
    ]
    const trigger = await renderPicker({ composerModel: 'beta-2', composerProviderId: 'beta', composerModelGroups: groups, onComposerModelChange: onModel })
    await act(async () => trigger.click())
    const rows = (): string[] => [...document.querySelectorAll('[role="menuitemradio"]')].map((row) => row.textContent ?? '')
    expect(rows()).toEqual(numbered('beta', 9))
    const alpha = document.querySelector<HTMLButtonElement>('[data-model-provider="alpha"] button[aria-expanded]')!
    expect(alpha.getAttribute('aria-expanded')).toBe('false')
    expect(alpha.textContent).toContain('9')
    await act(async () => alpha.click())
    expect(rows()).toHaveLength(18)
    await act(async () => alpha.click())

    const search = document.querySelector<HTMLInputElement>('[data-composer-model-panel] input[type="search"]')!
    expect(document.activeElement).toBe(search)
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    await act(async () => {
      setValue.call(search, '-7')
      search.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(rows()).toEqual(['alpha-7', 'beta-7'])
    await act(async () => [...document.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')][0]!.click())
    expect(onModel).toHaveBeenCalledWith('alpha-7', 'alpha')
    expect(panel()).toBeNull()
    expect(initialExpandedModelGroups(groups.slice(0, 1), null)).toEqual(new Set(['alpha']))
  })

  it('closes on Escape and returns focus to the trigger', async () => {
    const trigger = await renderPicker({})
    await act(async () => trigger.click())
    await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })))
    expect(panel()).toBeNull()
    expect(document.activeElement).toBe(trigger)
  })

  it('offers provider settings at the bottom of the panel', async () => {
    const onConfigure = vi.fn()
    const opened = await renderPicker({ onConfigureProviders: onConfigure })
    await act(async () => opened.click())
    await act(async () => buttonWithText('Open provider settings')!.click())
    expect(onConfigure).toHaveBeenCalled()
    expect(panel()).toBeNull()
  })

  it('hides the leading models/ resource prefix in the composer trigger, effort popover, and menu while keeping wire ids', async () => {
    const onModel = vi.fn()
    const group: ModelProviderModelGroup = {
      providerId: 'gemini-api',
      presetSource: 'gemini-api',
      label: 'Google Gemini API',
      modelIds: ['models/gemini-4-neon', 'models/gemini-4-hydrogen'],
      modelInfo: {
        'models/gemini-4-neon': { id: 'models/gemini-4-neon', displayName: 'models/gemini-4-neon' }
      },
      modelProfiles: {
        'models/gemini-4-neon': {
          inputModalities: ['text', 'image'],
          outputModalities: ['text'],
          supportsToolCalling: true,
          messageParts: ['text', 'image_url'],
          reasoning: { supportedEfforts: ['low', 'medium', 'high', 'xhigh'], defaultEffort: 'high', requestProtocol: 'openai-chat-completions' }
        }
      }
    }
    const trigger = await renderPicker({
      composerModel: 'models/gemini-4-neon',
      composerProviderId: 'gemini-api',
      composerModelGroups: [group],
      composerReasoningEffort: 'high',
      quickEffort: true,
      onComposerModelChange: onModel
    })
    expect(trigger.querySelector('.ds-composer-model-trigger-model')?.textContent).toBe('gemini-4-neon')
    expect(trigger.title).toContain('models/gemini-4-neon')

    const effortTrigger = host.querySelector<HTMLButtonElement>('[data-composer-effort-trigger]')!
    await act(async () => effortTrigger.click())
    expect(document.querySelector('.ds-composer-effort-model')?.textContent).toBe('gemini-4-neon')

    await act(async () => trigger.click())
    const rows = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')]
    expect(rows.map((row) => row.querySelector('span')?.textContent)).toEqual(['gemini-4-neon', 'gemini-4-hydrogen'])
    expect(rows.map((row) => row.getAttribute('title'))).toEqual(['models/gemini-4-neon', 'models/gemini-4-hydrogen'])
    await act(async () => rows[1]!.click())
    expect(onModel).toHaveBeenCalledWith('models/gemini-4-hydrogen', 'gemini-api')
  })

  it('keeps the models/ prefix when stripping would collide and leaves vendor prefixes intact', () => {
    expect(composerModelDisplayName('models/gemini-4-neon', undefined, ['models/gemini-4-neon', 'gemini-4-neon'])).toBe('models/gemini-4-neon')
    expect(composerModelDisplayName('models/gemini-4-neon', 'Gemini 4 Neon')).toBe('Gemini 4 Neon')
    expect(composerModelDisplayName('google/gemini-4-neon')).toBe('google/gemini-4-neon')
    expect(composerModelDisplayName('models/')).toBe('models/')
  })
})
