import { createElement } from 'react'
import { act, create as createRenderer } from 'react-test-renderer'
import type { ProviderQuotaListResult } from '@shared/provider-quota'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clearProviderQuotaListCache } from '../../hooks/provider-quota-list-cache'
import { resetUsageRequestCacheForTests } from '../../hooks/usage-request-cache'
import { resetUsageSummaryCacheForTests } from '../../hooks/usage-summary-cache'
import i18n from '../../i18n'
import { QUOTA_MAX_STALE_MS } from '../../lib/quota-cache'
import { UsageQuotaPanel } from './UsageQuotaPanel'
// Preload the real lazy modules so their first transform does not run inside act().
import './ProviderQuotaPanel'
import './SidebarUsagePanel'

function usageResponse(
  path: string,
  modelBucketsOverride?: Array<Record<string, string | number>>,
  agentBucketsOverride?: Array<Record<string, string | number>>
): { ok: boolean; status: number; body: string } {
  if (path.includes('group_by=day')) {
    return {
      ok: true,
      status: 200,
      body: JSON.stringify({
        group_by: 'day',
        from: '2026-07-01',
        to: '2026-07-29',
        timezone: 'UTC',
        buckets: [{
          date: '2026-07-29',
          input_tokens: 900,
          output_tokens: 100,
          reasoning_tokens: 20,
          cached_tokens: 720,
          cache_miss_tokens: 180,
          total_tokens: 1000,
          cost_usd: 1.3583333333,
          cost_cny: 9.78,
          value_estimate_usd: 2344.4486111111,
          value_estimate_cny: 16880.03,
          value_estimate_coverage: 'complete',
          value_estimate_priced_requests: 2,
          value_estimate_unpriced_requests: 0,
          token_economy_savings_tokens: 100,
          turns: 2,
          thread_count: 1,
          cache_hit_rate: 0.8
        }],
        totals: {}
      })
    }
  }
  if (path.includes('group_by=model')) {
    return {
      ok: true,
      status: 200,
      body: JSON.stringify({
        group_by: 'model',
        from: '2026-07-01',
        to: '2026-07-29',
        timezone: 'UTC',
        buckets: modelBucketsOverride ?? [
          { model: 'deepseek-v4', input_tokens: 900, output_tokens: 100, total_tokens: 1000 },
          { model: 'gpt-5.6-sol', input_tokens: 700, output_tokens: 100, total_tokens: 800 },
          { model: 'claude-opus-4', input_tokens: 500, output_tokens: 100, total_tokens: 600 },
          { model: 'gemini-3-pro', input_tokens: 300, output_tokens: 100, total_tokens: 400 },
          { model: 'glm-5.2', input_tokens: 180, output_tokens: 20, total_tokens: 200 },
          { model: 'custom/qwen3-coder', input_tokens: 90, output_tokens: 10, total_tokens: 100 },
          { model: 'glm-4-zero-usage', input_tokens: 0, output_tokens: 0, total_tokens: 0 }
        ],
        agents: agentBucketsOverride ?? [
          { harness_id: 'antigravity', input_tokens: 1500, output_tokens: 300, total_tokens: 1800, turns: 5, thread_count: 2 },
          { harness_id: 'kun', input_tokens: 1000, output_tokens: 200, total_tokens: 1200, turns: 3, thread_count: 1 }
        ],
        days: [],
        totals: { total_tokens: 3100 }
      })
    }
  }
  return {
    ok: true,
    status: 200,
    body: JSON.stringify({
      group_by: 'thread',
      buckets: [{
        thread_id: 'thread-a',
        input_tokens: 900,
        output_tokens: 100,
        reasoning_tokens: 20,
        cached_tokens: 720,
        cache_miss_tokens: 180,
        total_tokens: 1000,
        cost_usd: 1.3583333333,
        cost_cny: 9.78,
        value_estimate_usd: 2344.4486111111,
        value_estimate_cny: 16880.03,
        value_estimate_coverage: 'complete',
        value_estimate_priced_requests: 2,
        value_estimate_unpriced_requests: 0,
        token_economy_savings_tokens: 100,
        turns: 2,
        cache_hit_rate: 0.8,
        last_turn_cache_hit_rate: 0.9
      }],
      totals: {}
    })
  }
}

function inclusiveRangeDays(path: string): number {
  const query = new URL(path, 'http://localhost').searchParams
  const from = new Date(`${query.get('from')}T00:00:00.000Z`)
  const to = new Date(`${query.get('to')}T00:00:00.000Z`)
  return Math.round((to.getTime() - from.getTime()) / 86_400_000) + 1
}

function expectUsageRange(
  runtimeRequest: ReturnType<typeof vi.fn>,
  groupBy: 'day' | 'model',
  days: number
): void {
  const path = runtimeRequest.mock.calls
    .filter(([path]) => path.includes(`group_by=${groupBy}`))
    .at(-1)?.[0]
  expect(path).toBeTypeOf('string')
  expect(inclusiveRangeDays(path as string)).toBe(days)
}
function stubWindow(
  kunGui: Record<string, unknown>,
  storedTab?: 'usage' | 'quota'
): Map<string, string> {
  const store = new Map<string, string>(storedTab ? [['kun.usagePanel.tab', storedTab]] : [])
  vi.stubGlobal('window', {
    kunGui,
    localStorage: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => store.set(key, value)
    },
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
    setInterval: vi.fn(() => 1),
    clearInterval: vi.fn()
  })
  return store
}

async function mountPanel(): Promise<ReturnType<typeof createRenderer>> {
  let renderer!: ReturnType<typeof createRenderer>
  act(() => {
    renderer = createRenderer(createElement(UsageQuotaPanel, { activeThreadId: 'thread-a' }))
  })
  await act(async () => vi.dynamicImportSettled())
  return renderer
}

describe('UsageQuotaPanel', () => {
  beforeEach(async () => {
    clearProviderQuotaListCache()
    resetUsageRequestCacheForTests()
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    await i18n.changeLanguage('en')
  })

  afterEach(() => {
    resetUsageRequestCacheForTests()
    resetUsageSummaryCacheForTests()
    vi.unstubAllGlobals()
  })

  it('opens on allowances and loads usage only once its tab is chosen', async () => {
    const runtimeRequest = vi.fn(async (path: string) => usageResponse(path))
    const listProviderQuotas = vi.fn(async () => ({
      refreshedAt: '2026-07-29T08:00:00.000Z',
      entries: []
    }))
    const store = stubWindow({ runtimeRequest, listProviderQuotas })

    let renderer!: ReturnType<typeof createRenderer>
    act(() => {
      renderer = createRenderer(createElement(UsageQuotaPanel, { activeThreadId: 'thread-a' }))
    })
    expect(renderer.root.findByProps({ id: 'usage-quota-tab-quota' }).props['aria-selected']).toBe(true)
    expect(JSON.stringify(renderer.toJSON())).toContain('Loading allowances…')
    expect(renderer.root.findByProps({ 'aria-label': 'Refresh' }).props.disabled).toBe(true)
    expect(listProviderQuotas).not.toHaveBeenCalled()

    await act(async () => vi.dynamicImportSettled())
    expect(renderer.root.findByProps({ 'data-provider-quota-panel': true })).toBeTruthy()
    expect(listProviderQuotas).toHaveBeenCalledTimes(1)
    expect(runtimeRequest).not.toHaveBeenCalled()

    act(() => renderer.root.findByProps({ id: 'usage-quota-tab-usage' }).props.onClick())
    await act(async () => vi.dynamicImportSettled())

    expect(renderer.root.findByProps({ id: 'usage-quota-tab-usage' }).props['data-active']).toBe('true')
    expect(renderer.root.findByProps({ 'data-sidebar-usage-panel': true })).toBeTruthy()
    expect(store.get('kun.usagePanel.tab')).toBe('usage')
    expectUsageRange(runtimeRequest, 'day', 90)
    expectUsageRange(runtimeRequest, 'model', 7)
    act(() => renderer.unmount())
  })

  it('loads expired allowances automatically when the right panel is shown again', async () => {
    const snapshot = (remaining: number, time: number): ProviderQuotaListResult => ({
      refreshedAt: new Date(time).toISOString(),
      entries: [{
        providerId: 'deepseek-work', providerName: 'DeepSeek Work', status: 'available',
        metrics: [{ id: 'balance', label: 'Balance', unit: 'CNY', remaining }]
      }]
    })
    let resolve!: (value: ProviderQuotaListResult) => void
    const next = new Promise<ProviderQuotaListResult>((done) => { resolve = done })
    const listProviderQuotas = vi.fn().mockResolvedValueOnce(snapshot(12.5, Date.now())).mockReturnValueOnce(next)
    stubWindow({ listProviderQuotas }, 'quota')

    const renderer = await mountPanel()
    const clock = vi.spyOn(Date, 'now')
    const show = (active: boolean): void => {
      renderer.update(createElement(UsageQuotaPanel, { activeThreadId: 'thread-a', active }))
    }
    const refreshButton = () => renderer.root.findByProps({ 'aria-label': 'Refresh' })

    try {
      expect(JSON.stringify(renderer.toJSON())).toContain('¥12.50')
      await act(async () => show(false))
      const expired = Date.now() + QUOTA_MAX_STALE_MS + 1
      clock.mockReturnValue(expired)
      await act(async () => show(false))
      expect(listProviderQuotas).toHaveBeenCalledTimes(1)

      await act(async () => show(true))
      expect(renderer.root.findByProps({ 'data-provider-quota-loading': true })).toBeTruthy()
      expect(refreshButton().props.disabled).toBe(true)
      expect(listProviderQuotas.mock.calls).toEqual([[undefined], [undefined]])

      await act(async () => resolve(snapshot(27, expired)))
      expect(JSON.stringify(renderer.toJSON())).toContain('¥27.00')
      expect(refreshButton().props.disabled).toBe(false)
    } finally {
      await act(async () => renderer.unmount())
      clock.mockRestore()
    }
  })

  it('ranks models by tokens, five at first, and follows the chosen period', async () => {
    const runtimeRequest = vi.fn(async (path: string) => usageResponse(path))
    stubWindow({ runtimeRequest, listProviderQuotas: vi.fn() }, 'usage')

    const renderer = await mountPanel()
    expect(renderer.root.findByProps({ 'data-usage-period': '7d' }).props['aria-checked']).toBe(true)
    const models = (): string[] => renderer.root.findAllByProps({ className: 'usage-model' })
      .map((row) => row.props['data-usage-model'])
    expect(models()).toEqual(['deepseek-v4', 'gpt-5.6-sol', 'claude-opus-4', 'gemini-3-pro', 'glm-5.2'])
    const output = JSON.stringify(renderer.toJSON())
    expect(output).not.toContain('glm-4-zero-usage')
    expect(output).toContain('1.0k')
    expect(output).toContain('Show all 6')

    await act(async () => {
      renderer.root.findByProps({ className: 'kq-text-button usage-models-more' }).props.onClick()
    })
    expect(models()).toContain('custom/qwen3-coder')

    await act(async () => {
      renderer.root.findByProps({ 'data-usage-period': '30d' }).props.onClick()
    })
    expectUsageRange(runtimeRequest, 'day', 90)
    expectUsageRange(runtimeRequest, 'model', 30)
    expect(models()).toHaveLength(5)

    await act(async () => {
      renderer.root.findByProps({ 'data-usage-period': 'today' }).props.onClick()
    })
    expectUsageRange(runtimeRequest, 'model', 1)
    act(() => renderer.unmount())
  })

  it('shows the models empty state when every returned model bucket has zero usage', async () => {
    const runtimeRequest = vi.fn(async (path: string) =>
      usageResponse(path, [
        { model: 'glm-4-zero-usage', input_tokens: 0, output_tokens: 0, total_tokens: 0 },
        { model: 'deepseek-v4-idle', input_tokens: 0, output_tokens: 0, total_tokens: 0 }
      ]))
    stubWindow({ runtimeRequest, listProviderQuotas: vi.fn() }, 'usage')

    const renderer = await mountPanel()
    const output = JSON.stringify(renderer.toJSON())
    expect(output).toContain('No model usage in this period')
    expect(output).not.toContain('glm-4-zero-usage')
    expect(output).not.toContain('deepseek-v4-idle')
    act(() => renderer.unmount())
  })

  it('labels Chinese reference estimates separately from recorded cost', async () => {
    await i18n.changeLanguage('zh')
    const runtimeRequest = vi.fn(async (path: string) => usageResponse(path))
    stubWindow({ runtimeRequest, listProviderQuotas: vi.fn(async () => ({ entries: [] })) }, 'usage')

    const renderer = await mountPanel()
    const output = JSON.stringify(renderer.toJSON())
    expect(output).toContain('￥9.78')
    expect(output).toContain('订阅折合 ≈￥16,880.03')
    expect(output).not.toContain('￥9.78 · ≈￥16880.03')
    act(() => renderer.unmount())
  })

  it('refreshes only the active Usage tab', async () => {
    const runtimeRequest = vi.fn(async (path: string) => usageResponse(path))
    const listProviderQuotas = vi.fn(async () => ({ refreshedAt: '', entries: [] }))
    stubWindow({ runtimeRequest, listProviderQuotas }, 'usage')

    const renderer = await mountPanel()
    const initialUsageRequests = runtimeRequest.mock.calls.length

    await act(async () => {
      renderer.root.findByProps({ 'aria-label': 'Refresh' }).props.onClick()
    })

    expect(runtimeRequest.mock.calls.length).toBeGreaterThan(initialUsageRequests)
    expect(listProviderQuotas).not.toHaveBeenCalled()
    act(() => renderer.unmount())
  })

  it('refreshes only provider quota and keeps the data and timestamp until the vendors reply', async () => {
    const runtimeRequest = vi.fn(async (path: string) => usageResponse(path))
    const previous: ProviderQuotaListResult = {
      refreshedAt: '2026-07-29T08:00:00.000Z',
      entries: [{
        providerId: 'deepseek-work', providerName: 'DeepSeek Work', status: 'available',
        metrics: [{ id: 'balance', label: 'Balance', unit: 'CNY', remaining: 12.5 }]
      }]
    }
    let resolve!: (value: ProviderQuotaListResult) => void
    const refreshResult = new Promise<ProviderQuotaListResult>((done) => { resolve = done })
    const listProviderQuotas = vi.fn().mockResolvedValueOnce(previous).mockReturnValueOnce(refreshResult)
    stubWindow({ runtimeRequest, listProviderQuotas }, 'quota')

    const renderer = await mountPanel()
    const updatedAt = (): string => renderer.root.findByProps({ className: 'usage-quota-refreshed-at' }).props.title
    const previousTitle = updatedAt()
    act(() => renderer.root.findByProps({ 'aria-label': 'Refresh' }).props.onClick())

    const refresh = renderer.root.findByProps({ 'aria-label': 'Refreshing…' })
    expect(refresh.props.disabled).toBe(true)
    expect(renderer.root.findByProps({ className: 'usage-quota-refreshing', role: 'status' }).children).toEqual(['Refreshing…'])
    expect(renderer.root.findAllByProps({ 'data-provider-quota-loading': true })).toHaveLength(0)
    expect(JSON.stringify(renderer.toJSON())).toContain('¥12.50')
    expect(updatedAt()).toBe(previousTitle)
    act(() => refresh.props.onClick())
    expect(listProviderQuotas).toHaveBeenCalledTimes(2)
    expect(listProviderQuotas).toHaveBeenLastCalledWith({ forceRefresh: true })
    expect(runtimeRequest).not.toHaveBeenCalled()

    await act(async () => resolve({ ...previous, refreshedAt: '2026-07-29T08:30:00.000Z' }))
    expect(updatedAt()).not.toBe(previousTitle)
    expect(renderer.root.findByProps({ 'aria-label': 'Refresh' }).props.disabled).toBe(false)
    expect(renderer.root.findAllByProps({ className: 'usage-quota-refreshing' })).toHaveLength(0)
    act(() => renderer.unmount())
  })

  it('toggles between model and agent usage rankings and renders localized agent rows', async () => {
    const runtimeRequest = vi.fn(async (path: string) => usageResponse(path))
    const store = stubWindow({ runtimeRequest, listProviderQuotas: vi.fn() }, 'usage')

    const renderer = await mountPanel()

    await act(async () => {
      renderer.root.findByProps({ 'data-usage-breakdown': 'agent' }).props.onClick()
    })

    expect(store.get('kun.usage.rankingView')).toBe('agent')
    const agentRows = renderer.root.findAll((node) =>
      node.type === 'li' && typeof node.props['data-usage-agent'] === 'string'
    )
    expect(agentRows.map((row) => row.props['data-usage-agent'])).toEqual(['antigravity', 'kun'])

    const output = JSON.stringify(renderer.toJSON())
    expect(output).toContain('Antigravity')
    expect(output).toContain('Kun')
    expect(output).toContain('5 turns')
    expect(output).toContain('3 turns')
    expect(output).toContain('1.8k')
    expect(output).toContain('1.2k')

    act(() => renderer.unmount())
  })

  it('shows the agent empty state when no agent has usage', async () => {
    const runtimeRequest = vi.fn(async (path: string) => usageResponse(path, undefined, []))
    stubWindow({ runtimeRequest, listProviderQuotas: vi.fn() }, 'usage')

    const renderer = await mountPanel()

    await act(async () => {
      renderer.root.findByProps({ 'data-usage-breakdown': 'agent' }).props.onClick()
    })

    expect(renderer.root.findByProps({ 'data-usage-agent-empty': true })).toBeTruthy()
    expect(JSON.stringify(renderer.toJSON())).toContain('No Agent usage in this range yet.')
    act(() => renderer.unmount())
  })
})
