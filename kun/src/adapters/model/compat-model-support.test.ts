import { describe, expect, it } from 'vitest'
import {
  createAnthropicThinkingState,
  decodeAnthropicMessagesStreamPayload
} from './anthropic-messages-stream-decoder.js'
import { isOpenCodeGo, mergeUsageSnapshots } from './compat-model-support.js'
import { normalizeCompatUsage } from './compat-usage-normalizer.js'
import { DEFAULT_MODEL_STREAM_LIMITS, ModelStreamResourceBudget } from './model-stream-resource-budget.js'

describe('compat-model-support OpenCode identity re-exports', () => {
  it('identifies OpenCode Go without treating zen/v1 as Go', () => {
    expect(isOpenCodeGo({ presetSource: 'opencode-go', baseUrl: 'https://example.test' })).toBe(true)
    expect(isOpenCodeGo({ baseUrl: 'https://opencode.ai/zen/v1' })).toBe(false)
  })
})

describe('Anthropic streaming usage merge (mergeUsageSnapshots & decoder)', () => {
  const pricing = {
    inputUsdPerMillion: 3,
    outputUsdPerMillion: 15,
    cacheReadUsdPerMillion: 0.3,
    cacheWriteUsdPerMillion: 3.75
  }

  it('keeps one consistent input reading across revised and output-only frames', () => {
    const usage = (fields: Record<string, unknown>) => normalizeCompatUsage({ usage: fields,
      model: 'test', providerBaseUrl: 'https://example.test' })
    const delta = usage({ output_tokens: 11 })
    const cold = usage({ prompt_tokens: 100, prompt_tokens_details: { cached_tokens: 0 } })
    const warm = usage({ prompt_tokens: 100, prompt_tokens_details: { cached_tokens: 80 } })
    expect(mergeUsageSnapshots(mergeUsageSnapshots(cold, warm), delta)).toMatchObject({
      cacheHitTokens: 80, cacheMissTokens: 20, cacheHitRate: 0.8
    })
    expect(mergeUsageSnapshots(usage({ input_tokens: 100 }), delta).cacheMissTokens).toBeUndefined()
  })

  it('preserves cacheWriteTokens and combines input/cache costs with output-only message_delta without double-counting', () => {
    const start = normalizeCompatUsage({
      usage: {
        input_tokens: 1_000,
        cache_read_input_tokens: 5_000,
        cache_creation_input_tokens: 2_000,
        output_tokens: 2
      },
      model: 'claude-sonnet-4-5',
      providerBaseUrl: 'https://api.anthropic.com',
      catalogPricing: pricing
    })
    const delta = normalizeCompatUsage({
      usage: { output_tokens: 500 },
      model: 'claude-sonnet-4-5',
      providerBaseUrl: 'https://api.anthropic.com',
      catalogPricing: pricing
    })
    const merged = mergeUsageSnapshots(start, delta)
    // 1000 * 3 + 5000 * 0.3 + 2000 * 3.75 + 500 * 15 = 19500 per 1e6 = 0.0195 USD
    expect(merged.promptTokens).toBe(8_000)
    expect(merged.completionTokens).toBe(500)
    expect(merged.totalTokens).toBe(8_500)
    expect(merged.cacheHitTokens).toBe(5_000)
    expect(merged.cacheWriteTokens).toBe(2_000)
    expect(merged.costUsd).toBeUndefined()
    expect(merged.costCny).toBeUndefined()
    expect(merged.valueEstimateUsd).toBeCloseTo(0.0195, 10)
    expect(merged.valueEstimateCny).toBeCloseTo(0.0195 * 7.2, 10)

    // Subscription value estimates are also preserved and combined cleanly.
    const subStart = normalizeCompatUsage({
      usage: {
        input_tokens: 1_000,
        cache_read_input_tokens: 5_000,
        cache_creation_input_tokens: 2_000,
        output_tokens: 0
      },
      model: 'claude-sonnet-4-5',
      providerBaseUrl: 'https://api.anthropic.com',
      billingKind: 'subscription',
      catalogPricing: pricing
    })
    const subDelta = normalizeCompatUsage({
      usage: { output_tokens: 500 },
      model: 'claude-sonnet-4-5',
      providerBaseUrl: 'https://api.anthropic.com',
      billingKind: 'subscription',
      catalogPricing: pricing
    })
    const subMerged = mergeUsageSnapshots(subStart, subDelta)
    expect(subMerged.cacheWriteTokens).toBe(2_000)
    expect(subMerged.valueEstimateUsd).toBeCloseTo(0.0195, 10)
    expect(subMerged.valueEstimateCny).toBeCloseTo(0.0195 * 7.2, 10)
  })

  it('recomputes merged Anthropic stream usage inside decodeAnthropicMessagesStreamPayload', () => {
    const thinkingState = createAnthropicThinkingState()
    const budget = new ModelStreamResourceBudget(DEFAULT_MODEL_STREAM_LIMITS)
    const common = {
      pendingArguments: new Map(),
      pendingByIndex: new Map(),
      completedToolCalls: new Set<string>(),
      thinkingState,
      sawTextDelta: false,
      budget,
      parseToolArguments: (raw: string) => JSON.parse(raw) as Record<string, unknown>,
      normalizeUsage: (usage: Record<string, unknown>) => normalizeCompatUsage({
        usage,
        model: 'claude-sonnet-4-5',
        providerBaseUrl: 'https://api.anthropic.com',
        catalogPricing: pricing
      })
    }
    const startFrame = decodeAnthropicMessagesStreamPayload({
      ...common,
      payload: {
        type: 'message_start',
        message: {
          usage: {
            input_tokens: 1_000,
            cache_read_input_tokens: 5_000,
            cache_creation_input_tokens: 2_000,
            output_tokens: 2
          }
        }
      }
    })
    const deltaFrame = decodeAnthropicMessagesStreamPayload({
      ...common,
      payload: {
        type: 'message_delta',
        delta: { stop_reason: 'end_turn' },
        usage: { output_tokens: 500 }
      }
    })
    const merged = mergeUsageSnapshots(startFrame.usage, deltaFrame.usage!)
    expect(merged.promptTokens).toBe(8_000)
    expect(merged.completionTokens).toBe(500)
    expect(merged.cacheHitTokens).toBe(5_000)
    expect(merged.cacheWriteTokens).toBe(2_000)
    expect(merged.costUsd).toBeUndefined()
    expect(merged.costCny).toBeUndefined()
    expect(merged.valueEstimateUsd).toBeCloseTo(0.0195, 10)
    expect(merged.valueEstimateCny).toBeCloseTo(0.0195 * 7.2, 10)
  })

  it('does not treat a delta carrying cache tokens as outputOnlyDelta', () => {
    const start = normalizeCompatUsage({
      usage: { input_tokens: 1_000, output_tokens: 10 },
      model: 'claude-sonnet-4-5',
      providerBaseUrl: 'https://api.anthropic.com',
      catalogPricing: pricing
    })
    const cacheDelta = {
      ...start,
      promptTokens: 0,
      completionTokens: 100,
      cacheHitTokens: 5_000,
      cacheMissTokens: 0,
      cacheWriteTokens: 0,
      costUsd: 0.005,
      costCny: 0.036
    }
    const merged = mergeUsageSnapshots(start, cacheDelta)
    expect(merged.costUsd).toBeCloseTo(0.005, 10)
    expect(merged.costCny).toBeCloseTo(0.036, 10)
  })

  it('guards prompt_tokens and non-finite output_tokens when merging Anthropic stream usage', () => {
    const thinkingState = createAnthropicThinkingState()
    const budget = new ModelStreamResourceBudget(DEFAULT_MODEL_STREAM_LIMITS)
    const common = {
      pendingArguments: new Map(),
      pendingByIndex: new Map(),
      completedToolCalls: new Set<string>(),
      thinkingState,
      sawTextDelta: false,
      budget,
      parseToolArguments: (raw: string) => JSON.parse(raw) as Record<string, unknown>,
      normalizeUsage: (usage: Record<string, unknown>) => normalizeCompatUsage({
        usage,
        model: 'claude-sonnet-4-5',
        providerBaseUrl: 'https://api.anthropic.com',
        catalogPricing: pricing
      })
    }
    decodeAnthropicMessagesStreamPayload({
      ...common,
      payload: {
        type: 'message_start',
        message: { usage: { prompt_tokens: 2_000, output_tokens: 25 } }
      }
    })
    const deltaFrame = decodeAnthropicMessagesStreamPayload({
      ...common,
      payload: {
        type: 'message_delta',
        delta: { stop_reason: 'end_turn' },
        usage: { prompt_tokens: 0, output_tokens: 'not-a-number' }
      }
    })
    expect(deltaFrame.usage?.promptTokens).toBe(2_000)
    expect(deltaFrame.usage?.completionTokens).toBe(25)
  })

  it('recomputes requestGenerationTokens when a later usage frame adds answer tokens after reasoning', () => {
    const reasoningOnly = normalizeCompatUsage({
      usage: {
        prompt_tokens: 1_000,
        completion_tokens: 100,
        completion_tokens_details: { reasoning_tokens: 100 }
      },
      model: 'o3',
      providerBaseUrl: 'https://api.openai.com/v1'
    })
    const finalFrame = normalizeCompatUsage({
      usage: {
        prompt_tokens: 1_000,
        completion_tokens: 260
      },
      model: 'o3',
      providerBaseUrl: 'https://api.openai.com/v1'
    })
    const merged = mergeUsageSnapshots(reasoningOnly, finalFrame)
    expect(merged.completionTokens).toBe(260)
    expect(merged.reasoningTokens).toBe(100)
    expect(merged.requestGenerationTokens).toBe(160)
  })
})
