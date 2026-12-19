import { describe, expect, it } from 'vitest'
import {
  buildModelUsageResponse,
  buildThreadUsageResponse,
  buildTurnUsageResponse,
  type ThreadUsageRecord,
  usageQueryUtcRange,
  UsageService
} from './usage-service.js'

const signature = {
  model: 'model-a',
  providerId: 'provider-a',
  endpointFormat: 'chat_completions',
  prefixFingerprint: 'prefix-a',
  toolCatalogFingerprint: 'tools-a',
  activeSkillIds: ['skill-a']
}

describe('usage UTC query ranges', () => {
  it('uses DST-aware half-open UTC boundaries', () => {
    expect(usageQueryUtcRange({
      groupBy: 'day',
      from: '2026-03-08',
      to: '2026-03-08',
      timezone: 'America/New_York'
    })).toEqual({
      fromInclusive: '2026-03-08T05:00:00.000Z',
      toExclusive: '2026-03-09T04:00:00.000Z'
    })
  })
})

describe('usage cache diagnostics', () => {
  it('attaches cache diagnostics to recorded usage snapshots', () => {
    const usage = new UsageService()

    usage.record('thread-a', {
      promptTokens: 1_000,
      completionTokens: 20,
      totalTokens: 1_020,
      cacheHitTokens: 600,
      cacheMissTokens: 200,
      cacheHitRate: 0.75,
      turns: 1
    }, signature)

    const current = usage.forThread('thread-a')
    expect(current.cacheableTokenHitRate).toBe(0.75)
    expect(current.totalInputTokenHitRate).toBe(0.6)
    expect(current.cacheMissReasons).toContain('cold_request')
  })

  it('attaches the per-request cache hit rate to the live snapshot only', () => {
    const usage = new UsageService()

    const withTelemetry = usage.record('thread-a', {
      promptTokens: 1_000,
      completionTokens: 20,
      totalTokens: 1_020,
      cacheHitTokens: 600,
      cacheMissTokens: 200,
      cacheHitRate: 0.75,
      turns: 1
    }, signature)

    expect(withTelemetry.lastRequestCacheHitRate).toBe(0.75)
    // The persisted cumulative counter must not carry the per-request field.
    expect(usage.forThread('thread-a').lastRequestCacheHitRate).toBeUndefined()

    const withoutTelemetry = usage.record('thread-a', {
      promptTokens: 100,
      completionTokens: 10,
      totalTokens: 110,
      cacheHitRate: null,
      turns: 1
    }, signature)

    expect(withoutTelemetry.lastRequestCacheHitRate).toBeNull()
  })

  it('explains a hit-rate regression once a thread has a warm baseline', () => {
    const usage = new UsageService()
    const warm = (hit: number, miss: number) => ({
      promptTokens: hit + miss,
      completionTokens: 10,
      totalTokens: hit + miss + 10,
      cacheHitTokens: hit,
      cacheMissTokens: miss,
      cacheHitRate: hit / (hit + miss),
      turns: 1
    })

    // Two warm turns at ~90% establish the baseline (no regression yet).
    usage.record('thread-r', warm(900, 100), signature)
    usage.record('thread-r', warm(900, 100), signature)
    // A prefix change collapses the hit rate — should be explained.
    const dropped = usage.record('thread-r', warm(50, 950), {
      ...signature,
      prefixFingerprint: 'prefix-b'
    })

    expect(dropped.cacheMissReasons).toContain('stable_prefix_changed')
    expect(dropped.cacheSuggestions?.some((s) => /Cache hit rate dropped/.test(s))).toBe(true)
    expect(dropped.cacheSuggestions?.some((s) => /stable system prefix changed/.test(s))).toBe(true)
  })

  it('does not re-announce the same regression every turn (cooldown)', () => {
    const usage = new UsageService()
    const warm = (hit: number, miss: number) => ({
      promptTokens: hit + miss,
      completionTokens: 10,
      totalTokens: hit + miss + 10,
      cacheHitTokens: hit,
      cacheMissTokens: miss,
      cacheHitRate: hit / (hit + miss),
      turns: 1
    })
    usage.record('thread-c', warm(900, 100), signature)
    usage.record('thread-c', warm(900, 100), signature)
    const first = usage.record('thread-c', warm(50, 950), { ...signature, prefixFingerprint: 'prefix-b' })
    const second = usage.record('thread-c', warm(50, 950), { ...signature, prefixFingerprint: 'prefix-b' })

    expect(first.cacheSuggestions?.some((s) => /Cache hit rate dropped/.test(s))).toBe(true)
    // The very next turn at the same low rate must NOT repeat the announcement.
    expect(second.cacheSuggestions?.some((s) => /Cache hit rate dropped/.test(s))).toBe(false)
  })

  it('starts a fresh baseline when the model changes (no cross-model false regression)', () => {
    const usage = new UsageService()
    const warm = (hit: number, miss: number) => ({
      promptTokens: hit + miss,
      completionTokens: 10,
      totalTokens: hit + miss + 10,
      cacheHitTokens: hit,
      cacheMissTokens: miss,
      cacheHitRate: hit / (hit + miss),
      turns: 1
    })
    usage.record('thread-m', warm(900, 100), signature)
    usage.record('thread-m', warm(900, 100), signature)
    // Switch model: the first turn on model-b is cold and has a low hit rate,
    // but must not be reported as a regression against model-a's baseline.
    const switched = usage.record('thread-m', warm(50, 950), { ...signature, model: 'model-b' })
    expect(switched.cacheSuggestions?.some((s) => /Cache hit rate dropped/.test(s))).toBe(false)
  })

  it('aggregates a gpt-5.6-luna subscription estimate without mixing it into API cost', () => {
    const response = buildThreadUsageResponse([{
      threadId: 'thread-luna',
      model: 'gpt-5.6-luna',
      completedAt: '2026-08-18T00:00:00.000Z',
      usage: {
        promptTokens: 25_300,
        completionTokens: 700,
        totalTokens: 26_000,
        cacheHitRate: 0,
        billingKind: 'subscription',
        turns: 1
      }
    }])

    expect(response.buckets[0]).toMatchObject({
      thread_id: 'thread-luna',
      cost_usd: 0,
      cost_cny: 0
    })
    expect(response.buckets[0]?.value_estimate_usd).toBeGreaterThan(0)
    expect(response.buckets[0]?.value_estimate_cny).toBeGreaterThan(0)
  })

  it('restores a reference estimate for legacy known-model records without billing metadata', () => {
    const response = buildThreadUsageResponse([{
      threadId: 'thread-legacy-luna',
      model: 'codex/gpt-5.6-luna',
      completedAt: '2026-08-18T00:00:00.000Z',
      usage: {
        promptTokens: 25_000,
        completionTokens: 1_000,
        totalTokens: 26_000,
        cacheHitRate: null,
        turns: 1
      }
    }])

    expect(response.buckets[0]).toMatchObject({
      thread_id: 'thread-legacy-luna',
      cost_usd: 0,
      cost_cny: 0
    })
    expect(response.buckets[0]?.value_estimate_usd).toBeGreaterThan(0)
    expect(response.buckets[0]?.value_estimate_cny).toBeGreaterThan(0)
  })

  it('does not infer subscription value from an unqualified API model record', () => {
    const response = buildThreadUsageResponse([{
      threadId: 'thread-api-luna',
      model: 'gpt-5.6-luna',
      completedAt: '2026-08-18T00:00:00.000Z',
      usage: {
        promptTokens: 25_000,
        completionTokens: 1_000,
        totalTokens: 26_000,
        cacheHitRate: null,
        costUsd: 0.02,
        turns: 1
      }
    }])

    expect(response.buckets[0]).toMatchObject({
      cost_usd: 0.02,
      value_estimate_usd: 0,
      value_estimate_cny: 0
    })
  })

  it('aggregates a non-Codex subscription estimate from catalog pricing', () => {
    const response = buildThreadUsageResponse([{
      threadId: 'thread-k3',
      model: 'k3',
      completedAt: '2026-08-18T00:00:00.000Z',
      usage: {
        promptTokens: 1_000_000,
        completionTokens: 500_000,
        totalTokens: 1_500_000,
        cacheHitRate: null,
        billingKind: 'subscription',
        valueEstimateUsd: 3,
        valueEstimateCny: 21.6,
        turns: 1
      }
    }])

    expect(response.buckets[0]).toMatchObject({
      thread_id: 'thread-k3',
      cost_usd: 0,
      cost_cny: 0,
      value_estimate_usd: 3,
      value_estimate_cny: 21.6,
      value_estimate_priced_requests: 1,
      value_estimate_unpriced_requests: 0,
      value_estimate_coverage: 'complete'
    })
  })

  it('repairs legacy zero-price GLM subscription records at query time', () => {
    const response = buildThreadUsageResponse([{
      threadId: 'thread-glm',
      model: 'glm-5.3',
      providerId: 'zhipu-coding-plan',
      completedAt: '2026-08-22T00:00:00.000Z',
      usage: {
        promptTokens: 81_639,
        completionTokens: 919,
        totalTokens: 82_558,
        cacheHitRate: 0.894,
        turns: 1
      }
    }])

    expect(response.buckets[0]).toMatchObject({
      thread_id: 'thread-glm',
      cost_usd: 0,
      cost_cny: 0,
      value_estimate_usd: 0,
      value_estimate_cny: 0,
      value_estimate_priced_requests: 1,
      value_estimate_unpriced_requests: 0,
      value_estimate_coverage: 'complete'
    })
  })

  it('does not mark a legacy GLM API record as zero-price without Coding Plan attribution', () => {
    const response = buildThreadUsageResponse([{
      threadId: 'thread-glm-api',
      model: 'glm-5.3',
      providerId: 'zhipuai',
      completedAt: '2026-08-22T00:00:00.000Z',
      usage: {
        promptTokens: 1_000,
        completionTokens: 100,
        totalTokens: 1_100,
        cacheHitRate: null,
        turns: 1
      }
    }])
    expect(response.buckets[0]).toMatchObject({
      value_estimate_priced_requests: 0,
      value_estimate_unpriced_requests: 1,
      value_estimate_coverage: 'unavailable'
    })
  })

  it('keeps Codex estimate priority when both Codex and catalog estimates exist', () => {
    const response = buildThreadUsageResponse([{
      threadId: 'thread-both',
      model: 'gpt-5.6-luna',
      completedAt: '2026-08-18T00:00:00.000Z',
      usage: {
        promptTokens: 25_300,
        completionTokens: 700,
        totalTokens: 26_000,
        cacheHitRate: 0,
        billingKind: 'subscription',
        valueEstimateUsd: 99,
        valueEstimateCny: 712.8,
        turns: 1
      }
    }])

    const bucket = response.buckets[0]
    expect(bucket?.value_estimate_usd).toBeGreaterThan(0)
    expect(bucket?.value_estimate_usd).not.toBe(99)
  })

  it('surfaces the latest-turn cache diagnostic fields in thread usage', () => {
    const records: ThreadUsageRecord[] = [
      {
        threadId: 'thread-a',
        completedAt: '2026-06-21T00:00:00.000Z',
        usage: {
          promptTokens: 1_000,
          completionTokens: 20,
          totalTokens: 1_020,
          cacheHitTokens: 600,
          cacheMissTokens: 200,
          cacheHitRate: 0.75,
          cacheableTokenHitRate: 0.75,
          totalInputTokenHitRate: 0.6,
          cacheMissReasons: ['tool_catalog_changed'],
          cacheSuggestions: ['Keep MCP and Skill tools stable within a thread.'],
          avgTtftMs: 850,
          avgTokensPerSecond: 42.5,
          turns: 1
        }
      }
    ]

    const response = buildThreadUsageResponse(records)
    expect(response.buckets[0]).toMatchObject({
      thread_id: 'thread-a',
      last_turn_cacheable_hit_rate: 0.75,
      last_turn_total_input_hit_rate: 0.6,
      last_cache_miss_reasons: ['tool_catalog_changed'],
      last_cache_suggestions: ['Keep MCP and Skill tools stable within a thread.'],
      avg_ttft_ms: 850,
      avg_tokens_per_second: 42.5
    })
  })
})

describe('model usage aggregation', () => {
  it('keeps every model family, sorts buckets stably, and preserves unknown records', () => {
    const tokensByModel: Array<[string | undefined, number]> = [
      ['deepseek-v4', 700],
      ['gpt-5.6-sol', 600],
      ['glm-5.2', 500],
      ['qwen3-coder', 400],
      ['gemini-3-pro', 300],
      ['claude-opus-4', 200],
      ['custom/model', 100],
      [undefined, 50],
      ['tie-z', 25],
      ['tie-a', 25]
    ]
    const records: ThreadUsageRecord[] = tokensByModel.map(([model, totalTokens], index) => ({
      threadId: `thread-${index}`,
      ...(model ? { model } : {}),
      completedAt: '2026-08-09T00:00:00.000Z',
      usage: {
        promptTokens: totalTokens,
        completionTokens: 0,
        totalTokens,
        cacheHitRate: null,
        turns: 1
      }
    }))

    const response = buildModelUsageResponse(records, {
      groupBy: 'model',
      from: '2026-08-01',
      to: '2026-08-09',
      timezone: 'UTC',
      scope: 'all'
    })

    expect(response.buckets.map((bucket) => bucket.model)).toEqual([
      'deepseek-v4',
      'gpt-5.6-sol',
      'glm-5.2',
      'qwen3-coder',
      'gemini-3-pro',
      'claude-opus-4',
      'custom/model',
      'unknown',
      'tie-a',
      'tie-z'
    ])
    expect(response.buckets).toHaveLength(tokensByModel.length)
    expect(response.totals.total_tokens).toBe(2_900)
  })

  it('attributes each bucket to the actual routed model, not the requested alias', () => {
    const records: ThreadUsageRecord[] = [
      {
        threadId: 'thread-primary',
        relation: 'primary',
        model: 'deepseek-v4-pro',
        providerId: 'provider-a',
        completedAt: '2026-08-09T00:00:00.000Z',
        usage: {
          promptTokens: 1_000,
          completionTokens: 0,
          totalTokens: 1_000,
          cacheHitRate: null,
          turns: 1,
          requestedModelId: 'deepseek-v4-pro',
          actualModelId: 'gpt-6-astra',
          actualProviderId: 'provider-b'
        }
      }
    ]

    const response = buildModelUsageResponse(records, {
      groupBy: 'model',
      from: '2026-08-01',
      to: '2026-08-09',
      timezone: 'UTC',
      scope: 'all'
    })

    expect(response.buckets.map((bucket) => bucket.model)).toEqual(['gpt-6-astra'])
    expect(response.scope).toBe('all')
  })

  it('falls back to requested then thread model when the actual model is absent', () => {
    const records: ThreadUsageRecord[] = [
      {
        threadId: 't1',
        relation: 'primary',
        model: 'thread-model',
        completedAt: '2026-08-09T00:00:00.000Z',
        usage: {
          promptTokens: 1, completionTokens: 0, totalTokens: 1,
          cacheHitRate: null, turns: 1, requestedModelId: 'requested-model'
        }
      },
      {
        threadId: 't2',
        relation: 'primary',
        model: 'thread-model-only',
        completedAt: '2026-08-09T00:00:00.000Z',
        usage: { promptTokens: 2, completionTokens: 0, totalTokens: 2, cacheHitRate: null, turns: 1 }
      }
    ]

    const response = buildModelUsageResponse(records, {
      groupBy: 'model',
      from: '2026-08-01',
      to: '2026-08-09',
      timezone: 'UTC',
      scope: 'all'
    })

    expect(response.buckets.map((bucket) => bucket.model).sort())
      .toEqual(['requested-model', 'thread-model-only'])
  })

  it('filters buckets by primary/side scope while preserving totals under all', () => {
    const record = (threadId: string, relation: 'primary' | 'side'): ThreadUsageRecord => ({
      threadId,
      relation,
      model: relation === 'primary' ? 'gpt-6-astra' : 'deepseek-v4-pro',
      completedAt: '2026-08-09T00:00:00.000Z',
      usage: { promptTokens: 10, completionTokens: 0, totalTokens: 10, cacheHitRate: null, turns: 1 }
    })
    const records: ThreadUsageRecord[] = [record('primary-1', 'primary'), record('side-1', 'side')]
    const base = { groupBy: 'model' as const, from: '2026-08-01', to: '2026-08-09', timezone: 'UTC' }

    const primary = buildModelUsageResponse(records, { ...base, scope: 'primary' })
    const side = buildModelUsageResponse(records, { ...base, scope: 'side' })
    const all = buildModelUsageResponse(records, { ...base, scope: 'all' })

    expect(primary.buckets.map((bucket) => bucket.model)).toEqual(['gpt-6-astra'])
    expect(side.buckets.map((bucket) => bucket.model)).toEqual(['deepseek-v4-pro'])
    expect(all.buckets.map((bucket) => bucket.model).sort()).toEqual(['deepseek-v4-pro', 'gpt-6-astra'])
    expect(primary.scope).toBe('primary')
    expect(side.scope).toBe('side')
    expect(primary.totals.total_tokens + side.totals.total_tokens).toBe(all.totals.total_tokens)
  })

  it('treats legacy threads without a relation as direct (primary)', () => {
    const records: ThreadUsageRecord[] = [
      {
        threadId: 'legacy',
        model: 'gpt-6-astra',
        completedAt: '2026-08-09T00:00:00.000Z',
        usage: { promptTokens: 5, completionTokens: 0, totalTokens: 5, cacheHitRate: null, turns: 1 }
      }
    ]

    const primary = buildModelUsageResponse(records, {
      groupBy: 'model', from: '2026-08-01', to: '2026-08-09', timezone: 'UTC', scope: 'primary'
    })
    const side = buildModelUsageResponse(records, {
      groupBy: 'model', from: '2026-08-01', to: '2026-08-09', timezone: 'UTC', scope: 'side'
    })

    expect(primary.buckets.map((bucket) => bucket.model)).toEqual(['gpt-6-astra'])
    expect(side.buckets).toEqual([])
  })
})

describe('turn reference price breakdown', () => {
  it('returns mixed effective-rate groups only on buckets and preserves partial coverage', () => {
    const response = buildTurnUsageResponse([
      {
        threadId: 'thread-priced', turnId: 'turn-mixed', model: 'gpt-5.6-sol',
        completedAt: '2026-08-20T00:00:00.000Z',
        usage: {
          promptTokens: 100_000, completionTokens: 1_000, totalTokens: 101_000,
          cacheHitTokens: 80_000, cacheHitRate: 0.8, turns: 1,
          billingKind: 'subscription', serviceTier: 'priority'
        }
      },
      {
        threadId: 'thread-priced', turnId: 'turn-mixed', model: 'gpt-5.6-sol',
        completedAt: '2026-08-20T00:01:00.000Z',
        usage: {
          promptTokens: 300_000, completionTokens: 2_000, totalTokens: 302_000,
          cacheHitTokens: 250_000, cacheHitRate: 5 / 6, turns: 1,
          billingKind: 'subscription'
        }
      },
      {
        threadId: 'thread-priced', turnId: 'turn-mixed', model: 'unknown-model',
        completedAt: '2026-08-20T00:02:00.000Z',
        usage: {
          promptTokens: 10, completionTokens: 1, totalTokens: 11,
          cacheHitRate: null, turns: 1, billingKind: 'subscription'
        }
      }
    ], { groupBy: 'turn', threadId: 'thread-priced' })

    expect(response.buckets[0]).toMatchObject({
      estimate_coverage: 'partial',
      reference_price_breakdown: {
        currency: 'USD', priced_requests: 2, unpriced_requests: 1,
        groups: [
          expect.objectContaining({ pricing_mode: 'fast', fast_multiplier: 2 }),
          expect.objectContaining({ pricing_mode: 'long_context', fast_multiplier: null })
        ]
      }
    })
    expect(response.totals).not.toHaveProperty('reference_price_breakdown')
    const breakdown = response.buckets[0]?.reference_price_breakdown
    expect(breakdown?.groups.reduce((sum, group) => sum + group.amount, 0))
      .toBe(response.buckets[0]?.reference_estimate_usd)
  })
})

describe('turn usage source attribution', () => {
  it('aggregates record sources onto the turn bucket and omits it for native-only turns', () => {
    const record = (turnId: string, extra: Partial<ThreadUsageRecord> = {}): ThreadUsageRecord => ({
      threadId: 'thread-gw',
      turnId,
      completedAt: '2026-08-20T00:00:00.000Z',
      usage: { promptTokens: 10, completionTokens: 1, totalTokens: 11, cacheHitRate: null, turns: 1 },
      ...extra
    })
    const response = buildTurnUsageResponse([
      record('turn-native'),
      record('turn-gw', { source: 'harness-gateway', harnessId: 'claude-code' }),
      record('turn-gw', { source: 'harness-reported', harnessId: 'claude-code' })
    ], { groupBy: 'turn', threadId: 'thread-gw' })

    expect(response.buckets).toHaveLength(2)
    const native = response.buckets.find((bucket) => bucket.turn_id === 'turn-native')
    const gateway = response.buckets.find((bucket) => bucket.turn_id === 'turn-gw')
    expect(native).not.toHaveProperty('sources')
    expect(gateway?.sources).toEqual(['harness-gateway', 'harness-reported'])
  })
})

describe('usage per-turn timing aggregation', () => {
  const timed = (overrides: Record<string, unknown>) => ({
    promptTokens: 100,
    completionTokens: 10,
    totalTokens: 110,
    cacheHitRate: null,
    turns: 1,
    ...overrides
  })

  it('attaches turn averages to the cumulative snapshot per turnId', () => {
    const usage = new UsageService()
    // Turn A: two model calls within one user turn.
    usage.record('thread-a', timed({ completionTokens: 40, requestTtftMs: 800, requestGenerationMs: 2_000 }), undefined, 'turn-a')
    const turnASnapshot = usage.record('thread-a', timed({ completionTokens: 120, requestTtftMs: 1_200, requestGenerationMs: 2_000 }), undefined, 'turn-a')
    // Turn B: separate averages, must not bleed into turn A.
    const afterTurnB = usage.record('thread-a', timed({ completionTokens: 50, requestTtftMs: 500, requestGenerationMs: 1_000 }), undefined, 'turn-b')

    expect(turnASnapshot.turnAvgTtftMs).toBe(1_000)
    expect(turnASnapshot.turnAvgTokensPerSecond).toBe(40)
    // Session averages aggregate across all calls in the thread.
    expect(afterTurnB.avgTtftMs).toBe((800 + 1_200 + 500) / 3)
    expect(afterTurnB.avgTokensPerSecond).toBe(210 / 5_000 * 1_000)
    // Turn B has its own fresh averages.
    expect(afterTurnB.turnAvgTtftMs).toBe(500)
  })

  it('keeps zero-duration output out of both TPS sums, even alongside a timed request', () => {
    const usage = new UsageService()
    usage.record('t', timed({ completionTokens: 1_800, requestGenerationMs: 0, requestTtftMs: 800 }), undefined, 'turn')
    const result = usage.record('t', timed({
      completionTokens: 100, requestGenerationTokens: 40, requestGenerationMs: 1_000, requestTtftMs: 200
    }), undefined, 'turn')
    expect(result).toMatchObject({
      completionTokens: 1_900, turns: 2, avgTtftMs: 500, turnAvgTtftMs: 500,
      avgTokensPerSecond: 40, turnAvgTokensPerSecond: 40
    })
    expect(usage.total().avgTokensPerSecond).toBe(40)
  })

  it('reports null turn averages without timing data', () => {
    const usage = new UsageService()
    const snapshot = usage.record('thread-a', timed({}), undefined, 'turn-a')

    expect(snapshot.turnAvgTtftMs).toBeNull()
    expect(snapshot.turnAvgTokensPerSecond).toBeNull()
  })

  it('does not fold timing into a turn when turnId is omitted', () => {
    const usage = new UsageService()
    const snapshot = usage.record('thread-a', timed({ requestTtftMs: 900, requestGenerationMs: 1_000 }))

    expect(snapshot.turnAvgTtftMs).toBeUndefined()
    // Session aggregation still applies.
    expect(snapshot.avgTtftMs).toBe(900)
  })

  it('endTurn releases per-turn aggregation for finished turns', () => {
    const usage = new UsageService()
    usage.record('thread-a', timed({ requestTtftMs: 800, requestGenerationMs: 1_000 }), undefined, 'turn-a')
    usage.endTurn('thread-a', 'turn-a')

    // A new call in the same turnId starts a fresh aggregation window.
    const next = usage.record('thread-a', timed({ requestTtftMs: 200, requestGenerationMs: 1_000 }), undefined, 'turn-a')
    expect(next.turnAvgTtftMs).toBe(200)
  })

  it('hands a settling turn the same averages its usage events carried', () => {
    const usage = new UsageService()
    usage.record('thread-a', timed({ completionTokens: 40, requestTtftMs: 800, requestGenerationMs: 1_000 }), undefined, 'turn-a')
    const last = usage.record('thread-a', timed({ completionTokens: 60, requestTtftMs: 1_200, requestGenerationMs: 1_500 }), undefined, 'turn-a')

    expect(usage.turnModelTiming('thread-a', 'turn-a')).toEqual({
      avgTtftMs: last.turnAvgTtftMs,
      avgTokensPerSecond: last.turnAvgTokensPerSecond
    })
    usage.record('thread-a', timed({}), undefined, 'turn-quiet')
    expect(usage.turnModelTiming('thread-a', 'turn-quiet')).toBeUndefined()
    usage.endTurn('thread-a', 'turn-a')
    expect(usage.turnModelTiming('thread-a', 'turn-a')).toBeUndefined()
  })
})
