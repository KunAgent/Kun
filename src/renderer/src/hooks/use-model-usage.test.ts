import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { defaultDailyUsageRange } from './use-daily-usage'
import { resetUsageRequestCacheForTests } from './usage-request-cache'
import { resetUsageSummaryCacheForTests } from './usage-summary-cache'
import {
  buildModelUsagePath,
  loadModelUsage,
  normalizeModelUsageResponse,
  useModelUsageState,
  type ModelUsageState
} from './use-model-usage'

type RuntimeRequest = (path: string, method?: string) => Promise<{ ok: boolean; status: number; body: string }>

function setRuntimeRequest(runtimeRequest: RuntimeRequest): void {
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      kunGui: {
        runtimeRequest
      }
    }
  })
}

afterEach(() => {
  resetUsageRequestCacheForTests()
  resetUsageSummaryCacheForTests()
  vi.unstubAllGlobals()
  vi.useRealTimers()
  vi.restoreAllMocks()
  Reflect.deleteProperty(globalThis, 'window')
})

function usageProbe() {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const frames: ModelUsageState[] = []
  let root: ReactTestRenderer | undefined
  type Args = Parameters<typeof useModelUsageState>
  function Probe({ args }: { args: Args }) {
    const state = useModelUsageState(...args)
    frames.push(state)
    return null
  }
  onTestFinished(async () => {
    await act(async () => { root?.unmount() })
  })
  return {
    latest: () => frames[frames.length - 1],
    async render(...args: Args) {
      frames.length = 0
      await act(async () => {
        const element = createElement(Probe, { args })
        if (root) root.update(element)
        else root = create(element)
      })
      return [...frames]
    }
  }
}

function response(scope: string, from: string) {
  return { ok: true, status: 200, body: JSON.stringify({ group_by: 'model', scope, from, to: from }) }
}

describe('useModelUsageState', () => {
  it('pins both local dates without widening, and restores the rolling range when cleared', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-05-15T12:00:00Z'))
    const request = vi.fn<RuntimeRequest>(async () => response('primary', '2024-02-29'))
    setRuntimeRequest(request)
    const probe = usageProbe()
    const range = defaultDailyUsageRange(new Date(), 30, 1)
    await probe.render(false, 0, 30, 'primary', '2024-02-29')
    expect(request).not.toHaveBeenCalled()
    await probe.render(true, 0, 7, 'primary', '2024-02-29')
    await probe.render(true, 0, 30, 'primary', '2024-02-29')
    expect(request).toHaveBeenCalledExactlyOnceWith(buildModelUsagePath({
      ...range, from: '2024-02-29', to: '2024-02-29'
    }), 'GET')
    await probe.render(true, 0, 30, 'primary', null)
    await probe.render(true, 0, 30, 'primary', '  ')
    await probe.render(true, 0, 30, 'primary', '2025-02-29')
    await probe.render(true, 0, 30, 'primary')
    expect(request).toHaveBeenCalledTimes(2)
    expect(request).toHaveBeenLastCalledWith(buildModelUsagePath(range), 'GET')
  })

  it('masks the previous scope and date on first render and ignores a late response', async () => {
    const day = '2026-05-01'
    const next = '2026-05-02'
    let finish!: (value: ReturnType<typeof response>) => void
    const request = vi.fn<RuntimeRequest>()
      .mockResolvedValueOnce(response('primary', day))
      .mockImplementationOnce(() => new Promise<ReturnType<typeof response>>((resolve) => { finish = resolve }))
      .mockResolvedValueOnce(response('side', next))
    setRuntimeRequest(request)
    const probe = usageProbe()
    await probe.render(true, 1, 7, 'primary', day)
    expect(probe.latest().usage?.scope).toBe('primary')
    const pending = await probe.render(true, 1, 7, 'side', day)
    expect(pending[0]).toMatchObject({ usage: null, loading: true })
    await probe.render(true, 1, 7, 'side', next)
    await act(async () => { finish(response('side', day)) })
    expect(probe.latest().usage).toMatchObject({ scope: 'side', from: next })
    await probe.render(true, 1, 7, 'primary', day)
    expect(probe.latest().usage?.scope).toBe('primary')
    expect(request).toHaveBeenCalledTimes(3)
  })

  it('hides prior data during refresh and only falls back to a matching cache on error', async () => {
    const day = '2026-05-01'
    const request = vi.fn<RuntimeRequest>()
      .mockResolvedValueOnce(response('all', day))
      .mockRejectedValue(new Error('offline'))
    setRuntimeRequest(request)
    const probe = usageProbe()
    await probe.render(true, 1, 1, 'all', day)
    const refresh = await probe.render(true, 2, 1, 'all', day)
    expect(refresh[0]).toMatchObject({ usage: null, loading: true })
    expect(probe.latest()).toMatchObject({ usage: { from: day }, stale: true, error: 'offline' })
    const changed = await probe.render(true, 2, 1, 'all', '2026-05-02')
    expect(changed[0]).toMatchObject({ usage: null, error: null })
    expect(probe.latest()).toMatchObject({ usage: null, loading: false, stale: false, error: 'offline' })
  })
})

describe('model usage helpers', () => {
  it('preserves reported costs including zero separately from estimates in every dimension', () => {
    const raw = { reported_cost_usd: 0, reported_cost_cny: 3, cost_usd: 5 }
    const costs = { reportedCostUsd: 0, reportedCostCny: 3, costUsd: 5 }
    const usage = normalizeModelUsageResponse({
      buckets: [{ model: 'm', ...raw }],
      agents: [{ harness_id: 'kun', ...raw }],
      projects: [{ workspace: '/work', ...raw }],
      days: [{ date: '2026-05-01', ...raw }],
      totals: { days: 1, active_days: 1, ...raw }
    })
    expect(usage).toMatchObject({
      buckets: [{ model: 'm', ...costs }],
      agents: [{ harnessId: 'kun', ...costs }],
      projects: [{ workspace: '/work', ...costs }],
      days: [{ date: '2026-05-01', ...costs }],
      totals: { days: 1, activeDays: 1, ...costs }
    })
    const { totals } = normalizeModelUsageResponse({ totals: { reported_cost_usd: '0', reported_cost_cny: null } })
    expect(totals).not.toHaveProperty('reportedCostUsd')
    expect(totals).not.toHaveProperty('reportedCostCny')
  })

  it('builds an encoded model usage request path', () => {
    expect(
      buildModelUsagePath({
        from: '2026-05-01',
        to: '2026-05-31',
        timezone: 'Asia/Shanghai'
      })
    ).toBe('/v1/usage?group_by=model&scope=primary&from=2026-05-01&to=2026-05-31&timezone=Asia%2FShanghai')
  })

  it('builds a model usage request path for a chosen source scope', () => {
    expect(
      buildModelUsagePath(
        { from: '2026-05-01', to: '2026-05-31', timezone: 'Asia/Shanghai' },
        'side'
      )
    ).toBe('/v1/usage?group_by=model&scope=side&from=2026-05-01&to=2026-05-31&timezone=Asia%2FShanghai')
  })

  it('normalizes model buckets and daily chart buckets', () => {
    const normalized = normalizeModelUsageResponse({
      group_by: 'model',
      from: '2026-05-01',
      to: '2026-05-02',
      timezone: 'UTC',
      buckets: [
        {
          model: 'Opus 4.8',
          input_tokens: 100,
          output_tokens: 30,
          total_tokens: 130,
          cache_savings_usd: 0.006,
          cache_savings_cny: 0.0432,
          token_economy_savings_tokens: 2048,
          token_economy_savings_usd: 0.0009,
          token_economy_savings_cny: 0.0063,
          turns: 2,
          thread_count: 1,
          cache_hit_rate: 0.5
        }
      ],
      days: [
        { date: '2026-05-01', total_tokens: 130, turns: 2 },
        { date: '2026-05-02', total_tokens: 0, turns: 0 }
      ],
      totals: { total_tokens: 130, turns: 2, days: 2, active_days: 1, thread_count: 1 }
    })

    expect(normalized.buckets[0]).toMatchObject({
      model: 'Opus 4.8',
      inputTokens: 100,
      outputTokens: 30,
      totalTokens: 130,
      tokenEconomySavingsTokens: 2048,
      turns: 2,
      threadCount: 1,
      cacheHitRate: 0.5
    })
    expect(normalized.days.map((bucket) => bucket.date)).toEqual(['2026-05-01', '2026-05-02'])
    expect(normalized.totals.activeDays).toBe(1)
    expect(normalized.scope).toBe('all')
    expect(normalized.agents).toEqual([])
  })

  it('normalizes agent breakdown buckets alongside models', () => {
    const normalized = normalizeModelUsageResponse({
      group_by: 'model',
      scope: 'primary',
      from: '2026-05-01',
      to: '2026-05-02',
      timezone: 'UTC',
      buckets: [{ model: 'gemini-3-pro', total_tokens: 200, turns: 2 }],
      agents: [
        { harness_id: 'antigravity', input_tokens: 150, output_tokens: 50, total_tokens: 200, turns: 2, thread_count: 1 },
        { harness_id: 'kun', input_tokens: 80, output_tokens: 20, total_tokens: 100, turns: 1, thread_count: 1 }
      ],
      days: [],
      totals: { total_tokens: 300, turns: 3 }
    })

    expect(normalized.agents).toEqual([
      expect.objectContaining({
        harnessId: 'antigravity',
        inputTokens: 150,
        outputTokens: 50,
        totalTokens: 200,
        turns: 2,
        threadCount: 1
      }),
      expect.objectContaining({
        harnessId: 'kun',
        inputTokens: 80,
        outputTokens: 20,
        totalTokens: 100,
        turns: 1,
        threadCount: 1
      })
    ])
  })

  it('normalizes the response scope and falls back to all when missing', () => {
    expect(
      normalizeModelUsageResponse({
        group_by: 'model',
        scope: 'side',
        from: '2026-05-01',
        to: '2026-05-01',
        timezone: 'UTC',
        buckets: [],
        days: [],
        totals: {}
      }).scope
    ).toBe('side')
  })

  it('loads model usage from the runtime request bridge', async () => {
    const runtimeRequest = vi.fn<RuntimeRequest>(async () => ({
      ok: true,
      status: 200,
      body: JSON.stringify({
        group_by: 'model',
        from: '2026-05-01',
        to: '2026-05-01',
        timezone: 'UTC',
        buckets: [{ model: 'Opus 4.8', total_tokens: 10, turns: 1 }],
        days: [{ date: '2026-05-01', total_tokens: 10, turns: 1 }],
        totals: { total_tokens: 10, turns: 1, days: 1, active_days: 1 }
      })
    }))
    setRuntimeRequest(runtimeRequest)

    const loaded = await loadModelUsage(
      { from: '2026-05-01', to: '2026-05-01', timezone: 'UTC' },
      'primary'
    )

    expect(loaded?.buckets[0]?.model).toBe('Opus 4.8')
    expect(runtimeRequest).toHaveBeenCalledWith(
      '/v1/usage?group_by=model&scope=primary&from=2026-05-01&to=2026-05-01&timezone=UTC',
      'GET'
    )
  })

  it('waits for the runtime bridge to settle without a renderer timeout', async () => {
    let resolve!: (value: { ok: boolean; status: number; body: string }) => void
    setRuntimeRequest(() => new Promise((done) => { resolve = done }))

    const pending = loadModelUsage({ from: '2026-05-01', to: '2026-05-01', timezone: 'UTC' }, 'all')
    resolve({
      ok: true,
      status: 200,
      body: JSON.stringify({ group_by: 'model', buckets: [], days: [], totals: {} })
    })

    await expect(pending).resolves.toMatchObject({ groupBy: 'model' })
  })

  it('reports invalid JSON model usage responses with a stable error', async () => {
    setRuntimeRequest(async () => ({ ok: true, status: 200, body: '{bad-json' }))

    await expect(
      loadModelUsage({ from: '2026-05-01', to: '2026-05-01', timezone: 'UTC' }, 'primary')
    ).rejects.toThrow('model usage response was not valid JSON')
  })
})
