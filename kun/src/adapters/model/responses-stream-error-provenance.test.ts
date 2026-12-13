import { describe, expect, it } from 'vitest'
import { decodeResponsesStreamPayload, createResponsesContentTracker } from './responses-stream-decoder.js'
import { DEFAULT_MODEL_STREAM_LIMITS, ModelStreamResourceBudget } from './model-stream-resource-budget.js'

describe('Responses stream error provenance', () => {
  it('preserves the provider error code and message', () => {
    const decoded = decodeResponsesStreamPayload({
      payload: {
        type: 'error',
        error: {
          code: 'server_is_overloaded',
          message: 'Our servers are currently overloaded. Please try again later.'
        }
      },
      pendingArguments: new Map(),
      pendingByIndex: new Map(),
      completedToolCalls: new Set(),
      sawTextDelta: false,
      contentTracker: createResponsesContentTracker(),
      budget: new ModelStreamResourceBudget(DEFAULT_MODEL_STREAM_LIMITS),
      parseToolArguments: () => ({}),
      normalizeUsage: () => ({
        promptTokens: 0, completionTokens: 0, totalTokens: 0, cacheHitRate: null, turns: 1
      })
    })

    expect(decoded.finishReason).toBe('error')
    expect(decoded.chunks).toEqual([expect.objectContaining({
      kind: 'error', code: 'server_is_overloaded',
      message: 'Our servers are currently overloaded. Please try again later.',
      failure: {
        category: 'unavailable', responseReceived: true,
        providerCode: 'server_is_overloaded', failoverAllowed: false
      }
    })])
  })

  it('keeps canonical call_id via item_id alias map and clears pending entries in response.completed', () => {
    const pendingArguments = new Map()
    const pendingByIndex = new Map<number, string>()
    const completedToolCalls = new Set<string>()
    const contentTracker = createResponsesContentTracker()
    const budget = new ModelStreamResourceBudget(DEFAULT_MODEL_STREAM_LIMITS)
    const common = {
      pendingArguments,
      pendingByIndex,
      completedToolCalls,
      sawTextDelta: false,
      contentTracker,
      budget,
      parseToolArguments: (raw: string) => JSON.parse(raw) as Record<string, unknown>,
      normalizeUsage: () => ({
        promptTokens: 0, completionTokens: 0, totalTokens: 0, cacheHitRate: null, turns: 1
      })
    }

    decodeResponsesStreamPayload({
      ...common,
      payload: {
        type: 'response.output_item.added',
        output_index: 0,
        item: { type: 'function_call', id: 'fc_123', call_id: 'call_abc', name: 'read_file', arguments: '' }
      }
    })
    const delta = decodeResponsesStreamPayload({
      ...common,
      payload: {
        type: 'response.function_call_arguments.delta',
        output_index: 0,
        item_id: 'fc_123',
        delta: '{"path":"a.ts"}'
      }
    })
    expect(delta.chunks).toEqual([{
      kind: 'tool_call_delta',
      callId: 'call_abc',
      toolName: 'read_file',
      argumentsDelta: '{"path":"a.ts"}'
    }])
    expect([...pendingArguments.keys()]).toEqual(['call_abc'])

    const completed = decodeResponsesStreamPayload({
      ...common,
      payload: {
        type: 'response.completed',
        response: {
          status: 'completed',
          output: [{
            type: 'function_call',
            id: 'fc_123',
            call_id: 'call_abc',
            name: 'read_file',
            arguments: '{"path":"a.ts"}'
          }]
        }
      }
    })
    expect(completed.chunks).toEqual([{
      kind: 'tool_call_complete',
      callId: 'call_abc',
      toolName: 'read_file',
      arguments: { path: 'a.ts' }
    }])
    expect(pendingArguments.size).toBe(0)
    expect(pendingByIndex.size).toBe(0)
  })
})
