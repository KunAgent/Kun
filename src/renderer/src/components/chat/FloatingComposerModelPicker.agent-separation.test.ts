// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '../../i18n'
import { FloatingComposerModelPicker } from './FloatingComposerModelPicker'
import { harnessModelProfiles } from '../../lib/ade-composer-harness'
import { agentModelReasoningChoices, nativeReasoningChoices } from './floating-composer-model-picker-logic'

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

describe('Model picker after Agent selection moves to the mode control', () => {
  it('offers Ultra as an explicit Kun mode and keeps it separate from the model’s Max effort', async () => {
    const onReasoning = vi.fn()
    const render = (effort: string, harnessId?: string) => act(async () => root.render(createElement(FloatingComposerModelPicker, {
      agentHarnessId: harnessId, compact: false, mode: 'select', composerModel: 'local', composerPickList: ['local'],
      composerModelGroups: [{ providerId: 'api', label: 'Local provider', modelIds: ['local'],
        modelProfiles: { local: { inputModalities: ['text'], outputModalities: ['text'], supportsToolCalling: true, messageParts: ['text'],
          reasoning: { supportedEfforts: ['low', 'max'], defaultEffort: 'low', requestProtocol: 'openai-responses' } } } }],
      composerReasoningEffort: effort, onComposerReasoningEffortChange: onReasoning, canChangeModel: true, onComposerModelChange: vi.fn()
    })))
    await render('max', 'kun')
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')!.click())
    const option = (id: string) => document.querySelector<HTMLButtonElement>(`[data-composer-model-panel] button[data-reasoning-effort="${id}"]`)
    expect(option('max')?.textContent).toBe('Max')
    expect(option('kun-ultra')?.textContent).toBe('Ultra')
    await act(async () => option('kun-ultra')!.click())
    expect(onReasoning).toHaveBeenLastCalledWith('kun-ultra')
    await render('kun-ultra', 'kun')
    expect(option('kun-ultra')?.getAttribute('aria-checked')).toBe('true')
    expect(option('kun-ultra')?.title).toContain('independent checks')
    await render('max', 'claude-code')
    expect(option('kun-ultra')).toBeNull()
  })

  it('constrains Claude gateway compatibility to reasoning off without changing native catalogs', async () => {
    const onReasoning = vi.fn()
    await act(async () => root.render(createElement(FloatingComposerModelPicker, {
      compact: false, mode: 'select', composerModel: 'gateway-model', composerPickList: ['gateway-model'],
      composerModelGroups: [{ providerId: 'ade-cred:kun-gateway:account', label: 'Kun gateway', modelIds: ['gateway-model'] }],
      composerReasoningEffort: 'high', allowedReasoningEfforts: ['off'],
      onComposerReasoningEffortChange: onReasoning, canChangeModel: true, onComposerModelChange: vi.fn()
    })))
    expect(onReasoning).toHaveBeenCalledWith('off')
    expect(host.textContent).not.toContain('High')
  })

  it('uses only advertised Devin reasoning options even when image capabilities are unknown', async () => {
    const onReasoning = vi.fn()
    await act(async () => root.render(createElement(FloatingComposerModelPicker, {
      compact: false, mode: 'select', composerModel: 'native', composerPickList: ['native'],
      composerModelGroups: [{ providerId: 'ade-cred:native-login', label: 'Native sign-in', nativeHarnessId: 'devin',
        modelIds: ['native'], modelInfo: { native: { id: 'native', displayName: 'Native Model',
          reasoningEfforts: ['medium', 'high'], defaultReasoningEffort: 'medium' } } }],
      composerReasoningEffort: 'max', onComposerReasoningEffortChange: onReasoning,
      canChangeModel: true, onComposerModelChange: vi.fn()
    })))
    expect(onReasoning).toHaveBeenCalledWith('medium')
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')!.click())
    expect(document.querySelector('[data-devin-model-list]')).not.toBeNull()
    expect([...document.querySelectorAll<HTMLButtonElement>('[role="radiogroup"] [role="radio"]')].map((option) => option.dataset.reasoningEffort))
      .toEqual(['medium', 'high'])
    // The panel's reasoning control replaces the Devin list's own selector.
    expect(document.querySelector('[data-devin-model-list] select')).toBeNull()
  })

  it('removes the budget control on both Orchestrators and restores the selected Gemini model levels', async () => {
    const ids = ['gemini-4-carbon', 'gemini-pro-orchestrator', 'gemini-pro-orchestrator-argon', 'gemini-4-hydrogen']
    const providerId = 'ade-cred:native-login'
    const renderModel = async (composerModel: string) => act(async () => root.render(createElement(FloatingComposerModelPicker, {
      compact: false, mode: 'select', composerModel, composerProviderId: providerId, composerPickList: ids,
      composerModelGroups: [{ providerId, label: 'Antigravity account', nativeHarnessId: 'antigravity', modelIds: ids,
        modelInfo: { [ids[0]]: { id: ids[0], reasoningEfforts: ['low', 'medium', 'high'] },
          [ids[1]]: { id: ids[1], displayName: 'Orchestrator (Carbon)', reasoningEfforts: ['high'] },
          [ids[3]]: { id: ids[3], reasoningEfforts: ['low', 'medium', 'high', 'xhigh'] } } }],
      composerReasoningEffort: 'high', onComposerReasoningEffortChange: vi.fn(), canChangeModel: true, onComposerModelChange: vi.fn()
    })))
    const trigger = () => host.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')!
    const choices = () => [...document.querySelectorAll<HTMLButtonElement>('[data-composer-model-panel] button[data-reasoning-effort]')].map((b) => b.dataset.reasoningEffort)
    await renderModel(ids[0])
    await act(async () => trigger().click())
    expect(choices()).toEqual(['auto', 'low', 'medium', 'high'])
    for (const id of ids.slice(1, 3)) {
      await renderModel(id)
      expect(document.querySelector('[data-composer-model-panel]')).not.toBeNull()
      expect(choices()).toEqual([])
      expect(trigger().textContent).not.toMatch(/High|Off|Auto/i)
    }
    await renderModel(ids[3])
    expect(choices()).toEqual(['auto', 'low', 'medium', 'high', 'xhigh'])
  })

  it('offers an Agent model only the levels it advertises, plus Auto', async () => {
    expect(nativeReasoningChoices({ reasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'] }))
      .toEqual(['auto', 'low', 'medium', 'high', 'max'])
    expect(nativeReasoningChoices({ reasoningEfforts: ['xhigh'] })).toEqual([])
    expect(nativeReasoningChoices({ reasoningEfforts: [] })).toEqual([])
    expect(nativeReasoningChoices({})).toBeUndefined()
    // Unreported levels (OpenCode reports them only for its probe session's model) offer every level.
    expect(agentModelReasoningChoices({})).toEqual(['auto', 'off', 'low', 'medium', 'high', 'max'])
    expect(agentModelReasoningChoices(undefined)).toEqual(['auto', 'off', 'low', 'medium', 'high', 'max'])
    expect(agentModelReasoningChoices({ reasoningEfforts: [] })).toEqual([])
    expect(agentModelReasoningChoices({ reasoningEfforts: ['low', 'high'] })).toEqual(['auto', 'low', 'high'])
    const codexGroup = (efforts: string[]) => [{ providerId: 'ade-cred:native-login', label: 'Native sign-in', nativeHarnessId: 'codex',
      modelIds: ['gpt'], modelInfo: { gpt: { id: 'gpt', reasoningEfforts: efforts, defaultReasoningEffort: 'low' } } }]
    const onReasoning = vi.fn()
    const render = (effort: string, efforts: string[]) => act(async () => root.render(createElement(FloatingComposerModelPicker, {
      compact: false, mode: 'select', composerModel: 'gpt', composerPickList: ['gpt'], composerModelGroups: codexGroup(efforts),
      composerReasoningEffort: effort, onComposerReasoningEffortChange: onReasoning, canChangeModel: true, onComposerModelChange: vi.fn()
    })))
    // Kun's "off" is not a Codex level: fall back to the model's own default.
    await render('off', ['low', 'medium', 'high', 'xhigh', 'max'])
    expect(onReasoning).toHaveBeenLastCalledWith('low')
    onReasoning.mockClear()
    await render('auto', ['low', 'medium', 'high', 'xhigh', 'max'])
    expect(onReasoning).not.toHaveBeenCalled()
    // A model without levels (e.g. an OpenCode model with no variants) shows no reasoning control.
    await render('high', [])
    expect(onReasoning).not.toHaveBeenCalled()
    await render('ultra', [])
    expect(onReasoning).toHaveBeenLastCalledWith('auto')
  })

  it.each([
    ['codex', 'ultra', 'Ultra'],
    ['codex', 'persistent', 'Persistent'],
    ['claude-code', 'ultracode', 'Ultracode']
  ])('selects the native %s mode separately from Max, and drops it for an unsupported model', async (harness, mode, label) => {
    const onReasoning = vi.fn()
    const render = (model: string, effort: string) => act(async () => root.render(createElement(FloatingComposerModelPicker, {
      compact: false, mode: 'select', composerModel: model, composerPickList: ['full', 'limited'],
      composerModelGroups: [{ providerId: 'native', label: 'Native', nativeHarnessId: harness, modelIds: ['full', 'limited'],
        modelInfo: { full: { id: 'full', reasoningEfforts: ['high', 'xhigh', 'max', mode] },
          limited: { id: 'limited', reasoningEfforts: ['high'], defaultReasoningEffort: 'high' } } }],
      composerReasoningEffort: effort, onComposerReasoningEffortChange: onReasoning, canChangeModel: true, onComposerModelChange: vi.fn()
    })))
    await render('full', 'max')
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')!.click())
    const option = (id: string) => document.querySelector<HTMLButtonElement>(`[data-composer-model-panel] button[data-reasoning-effort="${id}"]`)
    expect(option('xhigh')).not.toBeNull()
    expect(option('max')?.textContent).toBe('Max')
    expect(option(mode)?.textContent).toBe(label)
    await act(async () => option(mode)!.click())
    expect(onReasoning).toHaveBeenLastCalledWith(mode)
    await render('full', mode)
    expect(option(mode)?.getAttribute('aria-checked')).toBe('true')
    await render('limited', mode)
    expect(option(mode)).toBeNull()
    expect(onReasoning).toHaveBeenLastCalledWith('high')
  })

  it('retains a saved account mode while its model details are being fetched', async () => {
    const onReasoning = vi.fn()
    await act(async () => root.render(createElement(FloatingComposerModelPicker, {
      compact: false, mode: 'select', composerModel: 'opus', composerPickList: ['opus'],
      composerModelGroups: [{ providerId: 'saved', label: 'Work account', nativeHarnessId: 'claude-code', modelIds: ['opus'] }],
      composerReasoningEffort: 'ultracode', onComposerReasoningEffortChange: onReasoning,
      canChangeModel: true, onComposerModelChange: vi.fn()
    })))
    expect(onReasoning).not.toHaveBeenCalled()
  })

  it('shows a Cursor model thinking levels instead of Auto alone', async () => {
    await act(async () => root.render(createElement(FloatingComposerModelPicker, {
      compact: false, mode: 'select', composerModel: 'grok-4.6', composerProviderId: 'ade-cred:provider:cursor-subscription',
      composerPickList: ['grok-4.6', 'composer-2.5'], composerReasoningEffort: 'auto',
      composerModelGroups: [{ providerId: 'ade-cred:provider:cursor-subscription', label: 'Provider · Cursor subscription', nativeHarnessId: 'cursor',
        modelIds: ['grok-4.6', 'composer-2.5'], modelInfo: {
          'grok-4.6': { id: 'grok-4.6', displayName: 'Grok 4.6', reasoningEfforts: ['high', 'max'], defaultReasoningEffort: 'high' },
          'composer-2.5': { id: 'composer-2.5', displayName: 'Composer 2.5', reasoningEfforts: [] }
        } }],
      canChangeModel: true, onComposerModelChange: vi.fn(), onComposerReasoningEffortChange: vi.fn()
    })))
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')!.click())
    expect(document.body.textContent).toContain('Grok 4.6')
    expect([...document.querySelectorAll<HTMLButtonElement>('[role="radiogroup"] [role="radio"]')].map((option) => option.dataset.reasoningEffort))
      .toEqual(['auto', 'high', 'max'])
  })

  it('uses native image metadata and does not label unknown capabilities as text-only', async () => {
    await act(async () => root.render(createElement(FloatingComposerModelPicker, {
      compact: false, mode: 'select', composerModel: 'vision', composerPickList: ['vision', 'text', 'unknown'],
      composerModelGroups: [{ providerId: 'ade-cred:native-login', label: 'Native sign-in',
        modelIds: ['vision', 'text', 'unknown'], modelProfiles: harnessModelProfiles([
          { id: 'vision', inputModalities: ['text', 'image'] }, { id: 'text', inputModalities: ['text'] }
        ]) }], canChangeModel: true, onComposerModelChange: vi.fn()
    })))
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')!.click())
    const source = [...document.querySelectorAll<HTMLButtonElement>('[role="menu"] button')]
      .find((button) => button.textContent?.includes('Native sign-in'))!
    await act(async () => source.click())
    expect(document.querySelector('button[title="vision"]')?.textContent).toContain('Vision')
    expect(document.querySelector('button[title="text"]')?.textContent).toContain('Text')
    expect(document.querySelector('button[title="unknown"]')?.textContent).not.toContain('Text')
  })

  it.each([
    ['agent-default', 'Agent default model'],
    ['loading', 'Loading models…'],
    ['unavailable', 'Models unavailable']
  ] as const)('shows the %s catalog state without suggesting an HTTP provider', async (emptyModelState, label) => {
    const onConfigureProviders = vi.fn()
    await act(async () => root.render(createElement(FloatingComposerModelPicker, {
      compact: false, mode: 'select', composerModel: 'default', composerPickList: [],
      composerModelGroups: [{ providerId: 'ade-cred:native-login', label: 'Native sign-in', modelIds: [] }],
      canChangeModel: true, onComposerModelChange: vi.fn(), emptyModelState, onConfigureProviders
    })))
    const trigger = host.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')!
    expect(trigger.textContent).toContain(label)
    expect(trigger.textContent).not.toContain('Set up provider')
    await act(async () => trigger.click())
    expect(document.querySelector('[data-model-catalog-empty]')).not.toBeNull()
    expect(document.body.textContent).not.toContain('Configure providers')
    expect(document.querySelector('[data-agent-icon]')).toBeNull()
    expect(onConfigureProviders).not.toHaveBeenCalled()
  })

  it('explains a failed Agent catalog lookup with its reason instead of the default-model hint', async () => {
    await act(async () => root.render(createElement(FloatingComposerModelPicker, {
      compact: false, mode: 'select', composerModel: 'default', composerPickList: [],
      composerModelGroups: [], canChangeModel: true, onComposerModelChange: vi.fn(),
      emptyModelState: 'agent-failed', emptyModelReason: 'agent_error'
    })))
    const trigger = host.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')!
    expect(trigger.textContent).toContain('Models unavailable')
    await act(async () => trigger.click())
    expect(document.body.textContent).toContain("the Agent's service returned an error")
    expect(document.body.textContent).toContain('retries automatically')
    expect(document.body.textContent).not.toContain('Model choices will appear here')
  })

  it('says the Agent is still being checked when no readiness proof exists', async () => {
    await act(async () => root.render(createElement(FloatingComposerModelPicker, {
      compact: false, mode: 'select', composerModel: 'default', composerPickList: [],
      composerModelGroups: [], canChangeModel: true, onComposerModelChange: vi.fn(), emptyModelState: 'agent-not-ready'
    })))
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')!.click())
    expect(document.body.textContent).toContain('This Agent is being checked')
  })

  it('retains the provider/model trigger and provider selection without an Agent section', async () => {
    const onComposerModelChange = vi.fn()
    await act(async () => root.render(createElement(FloatingComposerModelPicker, {
      compact: false, mode: 'select',
      composerModel: 'model-a', composerProviderId: 'provider-a', composerPickList: ['model-a', 'model-b'],
      composerModelGroups: [{ providerId: 'provider-a', label: 'Provider A', modelIds: ['model-a', 'model-b'] }],
      canChangeModel: true, onComposerModelChange, showProviderInModelLabel: true
    })))
    const trigger = host.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')!
    expect(trigger.textContent).toContain('Provider A · model-a')
    expect(trigger.querySelector('[data-agent-icon]')).toBeNull()
    await act(async () => trigger.click())
    expect(document.querySelector('[data-model-agent-section]')).toBeNull()
    const provider = [...document.querySelectorAll<HTMLButtonElement>('[role="menu"] button')].find((button) => button.textContent?.includes('Provider A'))!
    await act(async () => provider.click())
    const model = [...document.querySelectorAll<HTMLButtonElement>('[role="menu"] button')].find((button) => button.textContent?.includes('model-b'))!
    await act(async () => model.click())
    expect(onComposerModelChange).toHaveBeenCalledWith('model-b', 'provider-a')
  })

  it('keeps native-sign-in model routes without adding an Agent identity to the model trigger', async () => {
    const onComposerModelChange = vi.fn()
    await act(async () => root.render(createElement(FloatingComposerModelPicker, {
      compact: false, mode: 'select', composerModel: 'sonnet', composerPickList: ['sonnet', 'opus'],
      composerModelGroups: [{ providerId: 'ade-cred:native-login', label: 'Native sign-in', modelIds: ['sonnet', 'opus'] }],
      canChangeModel: true, onComposerModelChange
    })))
    const trigger = host.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')!
    expect(trigger.textContent).toContain('sonnet')
    expect(trigger.textContent).not.toContain('Claude')
    expect(trigger.querySelector('[data-model-source-icon="native-login"]')).not.toBeNull()
    expect(trigger.querySelector('[data-provider-icon="kun"]')).toBeNull()
    await act(async () => trigger.click())
    const provider = [...document.querySelectorAll<HTMLButtonElement>('[role="menu"] button')].find((button) => button.textContent?.includes('Native sign-in'))!
    expect(provider.querySelector('[data-model-source-icon="native-login"]')).not.toBeNull()
    expect(provider.querySelector('[data-provider-icon="kun"]')).toBeNull()
    await act(async () => provider.click())
    const model = [...document.querySelectorAll<HTMLButtonElement>('[role="menu"] button')].find((button) => button.textContent?.includes('opus'))!
    await act(async () => model.click())
    expect(onComposerModelChange).toHaveBeenCalledWith('opus', 'ade-cred:native-login')
    expect(document.querySelector('[data-model-agent-section]')).toBeNull()
  })
})
