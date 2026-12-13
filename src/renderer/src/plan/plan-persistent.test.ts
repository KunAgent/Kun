import { expect, it } from 'vitest'
import { parseCodexModelDescriptors } from '../../../../kun/src/services/provider-model-descriptors'
import { normalizeModelReasoningCapability } from '@shared/app-settings-provider-capabilities'
import { composerReasoningEffortRequestValue, resolveComposerReasoningSelection } from '../components/chat/floating-composer-model-picker-logic'
import { planBuildEffortChoices } from './plan-build-effort'

it('keeps subscription Persistent through discovery, settings, composer and plan build without leaking across providers', () => {
  const model = 'gpt-6.3-astra'
  const profile = parseCodexModelDescriptors(JSON.stringify({ models: [{
    slug: model, visibility: 'list', default_reasoning_level: 'low',
    supported_reasoning_levels: ['low', 'ultra', 'persistent'].map(effort => ({ effort })),
    model_messages: { persistent_turn_budget: { budget_seconds: 86400, refresh_interval_seconds: 43200 } }
  }] })).modelProfiles[model]
  const reasoning = normalizeModelReasoningCapability(profile.reasoning)
  expect(reasoning?.persistentBudget).toEqual({ seconds: 86400, refreshSeconds: 43200 })
  const subscription = { providerId: 'codex-2', label: 'ChatGPT', modelIds: [model], modelProfiles: {
    [model]: { reasoning, supportsReasoning: true, supportsToolCalling: true, inputModalities: ['text' as const],
      outputModalities: ['text' as const], messageParts: [] }
  } }
  const api = { ...subscription, providerId: 'api' }
  const select = (providerId: string) => resolveComposerReasoningSelection({ groups: [subscription, api], providerId, model, harnessId: 'kun', effort: 'persistent' })
  expect(composerReasoningEffortRequestValue(select(subscription.providerId).current)).toBe('persistent')
  expect(select(api.providerId).current).not.toBe('persistent')
  expect(planBuildEffortChoices(subscription, model, false)).toContain('persistent')
  expect(planBuildEffortChoices(api, model, false)).not.toContain('persistent')
  const info = { reasoningEfforts: ['low', 'persistent'] }
  expect(planBuildEffortChoices({ nativeHarnessId: 'codex' }, model, true, info)).toContain('persistent')
  expect(planBuildEffortChoices({ nativeHarnessId: 'custom' }, model, true, info)).not.toContain('persistent')
})
