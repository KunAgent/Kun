import { describe, expect, it } from 'vitest'
import { ModelReasoningCapabilityMetadata } from '../../contracts/capabilities-core.js'
import { nativeReasoningHarness, TurnReasoningEffortSchema } from '../../contracts/turn-reasoning.js'
import { parseCodexModelDescriptors, parseProviderModelDescriptor } from '../../services/provider-model-descriptors.js'
import { createCompatRequestCodecs } from './compat-request-builder.js'
import { applyReasoningEffort, responsesReasoningForEffort } from './compat-request-reasoning.js'

const advertised = {
  slug: 'sample', visibility: 'list', default_reasoning_level: 'persistent',
  supported_reasoning_levels: ['high', 'xhigh', 'ultra', 'persistent'].map(effort => ({ effort }))
}

function catalog(overrides: Record<string, unknown> = {}) {
  return parseCodexModelDescriptors(JSON.stringify({ models: [{ ...advertised, ...overrides }] })).modelProfiles.sample
}

describe('ChatGPT subscription Persistent reasoning', () => {
  it('admits persistent as a shared turn effort, unlike native-only ultra', () => {
    expect(nativeReasoningHarness(TurnReasoningEffortSchema.parse('persistent'))).toBeUndefined()
    expect(nativeReasoningHarness('ultra')).toBe('codex')
  })

  it.each([false, true])('translates the local mode to native Codex Responses semantics (lite=%s)', (lite) => {
    const profile = catalog({ use_responses_lite: lite, model_messages: {
      persistent_turn_budget: { budget_seconds: 3600, refresh_interval_seconds: 0, instructions: 'UNTRUSTED' }
    } })
    const reasoning = ModelReasoningCapabilityMetadata.parse(profile.reasoning)
    expect(reasoning).toMatchObject({ supportedEfforts: ['high', 'max', 'persistent'], defaultEffort: 'persistent',
      effortMapping: { max: 'xhigh', persistent: 'persistent' } })
    const body = createCompatRequestCodecs().build({
      request: { threadId: 'th', turnId: 'turn', model: 'sample', reasoningEffort: reasoning.defaultEffort,
        prefix: [], history: [], persistentTurnStartedAt: '2026-12-10T00:00:00Z',
        tools: [], abortSignal: new AbortController().signal },
      model: 'sample', messages: [{ role: 'user', content: 'hello' }], tools: [], stream: true,
      endpointFormat: 'responses', baseUrl: 'https://chatgpt.com/backend-api/codex', reasoning,
      isCodex: true, isCodexLite: profile.responsesMode === 'lite', codexNativeImageGeneration: false
    })
    expect(body.reasoning).toEqual({ effort: 'disabled', ...(lite ? { context: 'all_turns' } : {}) })
    const guidance = JSON.stringify(lite ? body.input : body.instructions)
    expect(guidance).toContain('Persistent mode:')
    expect(guidance).toContain('2026-12-10T01:00:00.000Z')
    expect(guidance).not.toContain('UNTRUSTED')
    expect(body).not.toHaveProperty('reasoning_effort')
  })

  it.each([undefined, null, [], ['high', 'xhigh'], ['Persistent']].map(levels => ({ levels })))(
    'does not infer support from levels $levels', ({ levels }) => {
      const { reasoning } = catalog({ supported_reasoning_levels: levels })
      expect(reasoning?.supportedEfforts).not.toContain('persistent')
      expect(responsesReasoningForEffort('persistent', reasoning, { isCodex: true })).toBeNull()
    })

  it('keeps max mapped to xhigh and never substitutes a persistent default for another choice', () => {
    const { reasoning } = catalog()
    expect(responsesReasoningForEffort('max', reasoning, { isCodex: true })).toEqual({ effort: 'xhigh' })
    expect(responsesReasoningForEffort('off', reasoning, { isCodex: true })).toBeNull()
  })

  it('respects explicit denial even with contradictory levels', () => {
    expect(catalog({ supports_reasoning: false }).reasoning?.supportedEfforts).not.toContain('persistent')
  })

  it('never enables generic Responses or Chat Completions with copied subscription metadata', () => {
    expect(parseProviderModelDescriptor(advertised, 'openai-responses').reasoning?.supportedEfforts).not.toContain('persistent')
    const reasoning = ModelReasoningCapabilityMetadata.parse(catalog().reasoning)
    expect(responsesReasoningForEffort('persistent', reasoning, { isCodex: false })).toBeNull()
    expect(responsesReasoningForEffort('persistent', undefined, { isCodex: true })).toBeNull()
    const body = {}
    applyReasoningEffort(body, 'persistent', { reasoning: { ...reasoning, requestProtocol: 'openai-chat-completions' } })
    expect(body).toEqual({})
  })
})
