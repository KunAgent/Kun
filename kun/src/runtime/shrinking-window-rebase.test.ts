import { describe, expect, it } from 'vitest'
import {
  claudeModelContextWindowFallback,
  ObservedModelWindows,
  shouldRebaseForShrinkingWindow
} from './shrinking-window-rebase.js'

describe('shrinking-window-rebase', () => {
  it('normalizes prefixes, refreshes LRU entries, and ignores default models', () => {
    const windows = new ObservedModelWindows()
    windows.observe('claude-code', 'kun/anthropic/claude-opus-4-6', 1_000_000)
    expect(windows.get('claude-code', 'claude-opus-4-6')).toBe(1_000_000)
    windows.observe('antigravity', 'models/gemini-2.5-pro', 1_048_576)
    expect(windows.get('antigravity', 'gemini-2.5-pro')).toBe(1_048_576)
    windows.observe('devin', 'default', 262_144)
    expect(windows.get('devin', 'default')).toBeUndefined()
  })

  it('provides conservative Claude static fallbacks', () => {
    expect(claudeModelContextWindowFallback('claude-opus-4-6[1m]')).toBe(1_000_000)
    expect(claudeModelContextWindowFallback('claude-sonnet-4-5')).toBe(200_000)
    expect(claudeModelContextWindowFallback('claude-default')).toBeUndefined()
    expect(claudeModelContextWindowFallback('gpt-5')).toBeUndefined()
  })

  it('triggers rebase across delegated provider kinds only when switching to a smaller window at >= 85% occupancy', async () => {
    const store = {
      peek: async () => ({
        providerKind: 'agent-sdk' as const,
        providerId: 'claude-subscription',
        model: 'claude-opus-4-6[1m]'
      }),
      load: async () => null
    } as never

    expect(await shouldRebaseForShrinkingWindow({
      threadId: 't1',
      providerKind: 'agent-sdk',
      providerId: 'claude-subscription',
      requestedModel: 'claude-sonnet-4-5',
      targetWindow: 200_000,
      store,
      loadLatestContextSnapshot: async () => ({
        model: 'claude-opus-4-6[1m]',
        contextWindowTokens: 1_000_000,
        estimatedInputTokens: 170_000,
        contextManagement: 'sdk-managed'
      })
    })).toBe(true)

    expect(await shouldRebaseForShrinkingWindow({
      threadId: 't1',
      providerKind: 'agent-sdk',
      providerId: 'claude-subscription',
      requestedModel: 'claude-sonnet-4-5',
      targetWindow: 200_000,
      store,
      loadLatestContextSnapshot: async () => ({
        model: 'claude-opus-4-6[1m]',
        contextWindowTokens: 1_000_000,
        estimatedInputTokens: 120_000,
        contextManagement: 'sdk-managed'
      })
    })).toBe(false)

    // Snapshot belonging to a different model must not trigger a stale rebase.
    expect(await shouldRebaseForShrinkingWindow({
      threadId: 't1',
      providerKind: 'agent-sdk',
      providerId: 'claude-subscription',
      requestedModel: 'claude-sonnet-4-5',
      targetWindow: 200_000,
      store,
      loadLatestContextSnapshot: async () => ({
        model: 'other-model',
        contextWindowTokens: 1_000_000,
        estimatedInputTokens: 195_000,
        contextManagement: 'sdk-managed'
      })
    })).toBe(false)
  })
})
