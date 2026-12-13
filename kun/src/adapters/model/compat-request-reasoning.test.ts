import { describe, expect, it } from 'vitest'
import type { ModelReasoningCapabilityMetadata } from '../../contracts/capabilities-core.js'
import type { TurnItem } from '../../contracts/items.js'
import { emptyUsageSnapshot } from '../../contracts/usage.js'
import {
  applyAnthropicReasoningEffort,
  applyReasoningEffort,
  responsesReasoningForEffort,
  requiresReasoningRoundTrip,
  resolveReasoningEffort
} from './compat-request-reasoning.js'
import { decodeChatCompletionsStreamPayload } from './chat-completions-stream-decoder.js'
import { decodeCompatNonStreamingResponse } from './compat-non-streaming-decoder.js'
import { DEFAULT_MODEL_STREAM_LIMITS, ModelStreamResourceBudget } from './model-stream-resource-budget.js'
import { projectCompatMessages } from './compat-message-projector.js'
import { createCompatRequestCodecs } from './compat-request-builder.js'

it('serializes declared top efforts without an explicit alias mapping', () => {
  const body = {}
  applyReasoningEffort(body, 'xhigh', { reasoning: {
    supportedEfforts: ['xhigh'], defaultEffort: 'xhigh', requestProtocol: 'openai-chat-completions'
  } })
  expect(body).toEqual({ reasoning_effort: 'xhigh' })
  expect(responsesReasoningForEffort('max', {
    supportedEfforts: ['max'], nativeEfforts: ['max'], defaultEffort: 'max', requestProtocol: 'openai-responses'
  })).toEqual({ effort: 'max' })
})

const FLASH_REASONING: ModelReasoningCapabilityMetadata = {
  supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
  defaultEffort: 'max',
  requestProtocol: 'anthropic-thinking'
}

const M3_REASONING: ModelReasoningCapabilityMetadata = {
  supportedEfforts: ['auto', 'off'],
  defaultEffort: 'auto',
  requestProtocol: 'anthropic-thinking'
}

const CLAUDE_REASONING: ModelReasoningCapabilityMetadata = {
  supportedEfforts: ['low', 'medium', 'high', 'max'],
  defaultEffort: 'high',
  requestProtocol: 'anthropic-thinking'
}

describe('Anthropic reasoning effort', () => {
  it.each(['low', 'medium', 'high', 'xhigh', 'max'] as const)(
    'sends %s verbatim for MiniMax-M3.1-Flash',
    (effort) => {
      const body: Record<string, unknown> = {}

      applyAnthropicReasoningEffort(body, effort, FLASH_REASONING)

      expect(body.thinking).toEqual({ type: 'adaptive' })
      expect(body.output_config).toEqual({ effort })
      expect(body.service_tier).toBeUndefined()
    }
  )

  it('normalizes stale off/auto/none to the Flash default without disabling thinking', () => {
    for (const effort of ['off', 'auto', 'none', 'disabled'] as const) {
      const body: Record<string, unknown> = {}

      applyAnthropicReasoningEffort(body, effort, FLASH_REASONING)

      expect(body.thinking).toEqual({ type: 'adaptive' })
      expect(body.output_config).toEqual({ effort: 'max' })
    }
  })

  it('omits thinking fields when no effort is configured so the provider default applies', () => {
    for (const effort of [undefined, ''] as const) {
      const body: Record<string, unknown> = {}

      applyAnthropicReasoningEffort(body, effort, FLASH_REASONING)

      expect(body.thinking).toBeUndefined()
      expect(body.output_config).toBeUndefined()
    }
  })

  it('keeps the historical off semantics for the older MiniMax M3 profile', () => {
    const body: Record<string, unknown> = {}

    applyAnthropicReasoningEffort(body, 'off', M3_REASONING)

    expect(body.thinking).toEqual({ type: 'disabled' })
    expect(body.output_config).toBeUndefined()
  })

  it('keeps the xhigh → max alias for capabilities without a distinct xhigh tier', () => {
    expect(resolveReasoningEffort('xhigh', CLAUDE_REASONING)).toBe('max')

    const body: Record<string, unknown> = {}
    applyAnthropicReasoningEffort(body, 'xhigh', CLAUDE_REASONING)

    expect(body.output_config).toEqual({ effort: 'max' })
  })
})

describe('Gemini OpenAI-compatible reasoning effort and thought_signature', () => {
  const HYDROGEN_REASONING: ModelReasoningCapabilityMetadata = {
    supportedEfforts: ['low', 'medium', 'high', 'xhigh'],
    defaultEffort: 'high',
    requestProtocol: 'openai-chat-completions'
  }
  const FLASH_25_REASONING: ModelReasoningCapabilityMetadata = {
    supportedEfforts: ['off', 'low', 'medium', 'high'],
    defaultEffort: 'medium',
    requestProtocol: 'openai-chat-completions',
    effortMapping: { off: 'none', low: 'low', medium: 'medium', high: 'high' }
  }
  const GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1beta/openai'

  it.each(['low', 'medium', 'high', 'xhigh'] as const)(
    'forwards %s verbatim for Gemini 4 Hydrogen',
    (effort) => {
      const body: Record<string, unknown> = {}
      applyReasoningEffort(body, effort, { geminiOpenAiHost: true, reasoning: HYDROGEN_REASONING })
      expect(body.reasoning_effort).toBe(effort)
    }
  )

  it('normalizes unsupported levels to the profile default and maps Gemini 2.5 Flash off to none', () => {
    const hydrogenStale: Record<string, unknown> = {}
    applyReasoningEffort(hydrogenStale, 'off', { geminiOpenAiHost: true, reasoning: HYDROGEN_REASONING })
    expect(hydrogenStale.reasoning_effort).toBe('high')

    const flashOff: Record<string, unknown> = {}
    applyReasoningEffort(flashOff, 'off', { geminiOpenAiHost: true, reasoning: FLASH_25_REASONING })
    expect(flashOff.reasoning_effort).toBe('none')

    const fallbackOff: Record<string, unknown> = {}
    applyReasoningEffort(fallbackOff, 'off', { geminiOpenAiHost: true })
    expect(fallbackOff.reasoning_effort).toBe('minimal')

    expect(requiresReasoningRoundTrip('high', 'models/gemini-4-hydrogen', GEMINI_BASE, HYDROGEN_REASONING)).toBe(false)
  })

  it('captures extra_content.google.thought_signature and replays it only on matching Gemini routes', () => {
    const budget = new ModelStreamResourceBudget(DEFAULT_MODEL_STREAM_LIMITS)
    const pendingArguments = new Map()
    const pendingByIndex = new Map<number, string>()
    const first = decodeChatCompletionsStreamPayload({
      payload: {
        choices: [{
          delta: {
            tool_calls: [{
              index: 0,
              id: 'call_1',
              function: { name: 'read_file', arguments: '{"path":' },
              extra_content: { google: { thought_signature: 'sig_stream_1' } }
            }]
          }
        }]
      },
      pendingArguments,
      pendingByIndex,
      sawTextDelta: false,
      budget,
      normalizeUsage: () => emptyUsageSnapshot(),
      parseToolArguments: (raw) => JSON.parse(raw) as Record<string, unknown>
    })
    const second = decodeChatCompletionsStreamPayload({
      payload: {
        choices: [{
          delta: { tool_calls: [{ index: 0, function: { arguments: '"a.ts"}' } }] },
          finish_reason: 'tool_calls'
        }]
      },
      pendingArguments,
      pendingByIndex,
      sawTextDelta: first.sawTextDelta,
      budget,
      normalizeUsage: () => emptyUsageSnapshot(),
      parseToolArguments: (raw) => JSON.parse(raw) as Record<string, unknown>
    })
    const completed = second.chunks.find((chunk) => chunk.kind === 'tool_call_complete')
    expect(completed?.providerMetadata).toEqual({ gemini: { thoughtSignature: 'sig_stream_1' } })

    const nonStream = decodeCompatNonStreamingResponse({
      choices: [{
        message: {
          tool_calls: [{
            id: 'call_2',
            function: { name: 'read_file', arguments: '{"path":"b.ts"}' },
            extra_content: { google: { thought_signature: 'sig_sync_2' } }
          }]
        },
        finish_reason: 'tool_calls'
      }]
    }, 'chat_completions', {
      normalizeUsage: () => emptyUsageSnapshot(),
      parseToolArguments: (raw) => JSON.parse(raw) as Record<string, unknown>,
      payloadError: () => null
    })
    expect(nonStream.find((chunk) => chunk.kind === 'tool_call_complete')?.providerMetadata)
      .toEqual({ gemini: { thoughtSignature: 'sig_sync_2' } })

    const history: TurnItem[] = [
      { id: 'u1', turnId: 't1', threadId: 'th1', role: 'user', status: 'completed', createdAt: '2026-12-10T00:00:00Z', kind: 'user_message', text: 'check a.ts' },
      { id: 'tc1', turnId: 't1', threadId: 'th1', role: 'assistant', status: 'completed', createdAt: '2026-12-10T00:00:01Z', kind: 'tool_call', toolName: 'read_file', callId: 'call_1', toolKind: 'tool_call', arguments: { path: 'a.ts' }, providerMetadata: { gemini: { thoughtSignature: 'sig_stream_1' } } },
      { id: 'tr1', turnId: 't1', threadId: 'th1', role: 'tool', status: 'completed', createdAt: '2026-12-10T00:00:02Z', kind: 'tool_result', toolName: 'read_file', callId: 'call_1', toolKind: 'tool_call', output: 'ok', isError: false }
    ]
    const makeRequest = (model: string) => ({
      threadId: 'th1',
      turnId: 't2',
      model,
      providerId: 'gemini-api',
      historyRoutesByTurnId: { t1: { model: 'models/gemini-4-hydrogen', providerId: 'gemini-api' } },
      prefix: [],
      history,
      tools: [],
      abortSignal: new AbortController().signal
    })
    const codecs = createCompatRequestCodecs()
    const sameRouteMessages = projectCompatMessages(makeRequest('models/gemini-4-hydrogen'), { thinkingMode: false, supportsImages: true })
    const geminiBody = codecs.build({
      request: makeRequest('models/gemini-4-hydrogen'),
      model: 'models/gemini-4-hydrogen',
      messages: sameRouteMessages,
      tools: [],
      stream: true,
      endpointFormat: 'chat_completions',
      baseUrl: GEMINI_BASE,
      reasoning: HYDROGEN_REASONING,
      isCodex: false,
      isCodexLite: false,
      codexNativeImageGeneration: false
    }) as { messages: Array<{ tool_calls?: Array<Record<string, unknown>> }> }
    expect(geminiBody.messages[1]?.tool_calls?.[0]?.extra_content).toEqual({
      google: { thought_signature: 'sig_stream_1' }
    })

    const otherHostBody = codecs.build({
      request: makeRequest('models/gemini-4-hydrogen'),
      model: 'models/gemini-4-hydrogen',
      messages: sameRouteMessages,
      tools: [],
      stream: true,
      endpointFormat: 'chat_completions',
      baseUrl: 'https://api.openai.com/v1',
      isCodex: false,
      isCodexLite: false,
      codexNativeImageGeneration: false
    }) as { messages: Array<{ tool_calls?: Array<Record<string, unknown>> }> }
    expect(otherHostBody.messages[1]?.tool_calls?.[0]?.extra_content).toBeUndefined()

    const switchedRouteMessages = projectCompatMessages(makeRequest('models/gemini-4-carbon'), { thinkingMode: false, supportsImages: true })
    const switchedBody = codecs.build({
      request: makeRequest('models/gemini-4-carbon'),
      model: 'models/gemini-4-carbon',
      messages: switchedRouteMessages,
      tools: [],
      stream: true,
      endpointFormat: 'chat_completions',
      baseUrl: GEMINI_BASE,
      isCodex: false,
      isCodexLite: false,
      codexNativeImageGeneration: false
    }) as { messages: Array<{ tool_calls?: Array<Record<string, unknown>> }> }
    expect(switchedBody.messages[1]?.tool_calls?.[0]?.extra_content).toBeUndefined()
  })
})
