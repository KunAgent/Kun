import { createElement } from 'react'
import { act, create as createRenderer } from 'react-test-renderer'
import type { ProviderQuotaListResult } from '@shared/provider-quota'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clearProviderQuotaListCache, providerQuotaListCache, PROVIDER_QUOTA_LIST_KEY } from '../../hooks/provider-quota-list-cache'
import { resetUsageRequestCacheForTests } from '../../hooks/usage-request-cache'
import { resetUsageSummaryCacheForTests } from '../../hooks/usage-summary-cache'
import i18n from '../../i18n'
import { QUOTA_MAX_STALE_MS } from '../../lib/quota-cache'
import { defaultDailyUsageRange } from '../../hooks/use-daily-usage'
import { UsageTrendChart } from '../usage/UsageTrendChart'
import { UsageQuotaPanel } from './UsageQuotaPanel'
import { useChatStore } from '../../store/chat-store'
// Preload the real lazy modules so their first transform does not run inside act().
import './ProviderQuotaPanel'
import './SidebarUsagePanel'

type Scope = 'all' | 'primary' | 'side'
type ModelRow = [source: Exclude<Scope, 'all'>, model: string, tokens: number]

function counters(tokens: number) {
  const share = tokens / 3000
  return {
    input_tokens: tokens * 0.9, output_tokens: tokens * 0.1, total_tokens: tokens,
    cached_tokens: Math.round(tokens * 0.72), cache_hit_rate: 0.8,
    cost_usd: 1.3583333333 * share, cost_cny: 9.78 * share, reported_cost_cny: 9.78 * share,
    value_estimate_usd: 2344.4486111111 * share, value_estimate_cny: 16880.03 * share,
    value_estimate_coverage: 'complete', value_estimate_unpriced_requests: 0,
    thread_count: tokens ? 1 : 0, turns: tokens ? 2 : 0
  }
}

function usageResponse(
  path: string,
  todayOverride?: ModelRow[],
  agentBucketsOverride?: Array<Record<string, string | number>>
): { ok: boolean; status: number; body: string } {
  if (path.includes('group_by=model')) {
    const { scope, from, to, timezone } = Object.fromEntries(new URL(path, 'http://localhost').searchParams)
    const { from: yesterday, to: today } = defaultDailyUsageRange(new Date(), 2, 1)
    const rows: Record<string, ModelRow[]> = {
      [yesterday]: todayOverride ? [] : [
        ['primary', 'claude-opus-4', 500], ['primary', 'gemini-3-pro', 250], ['primary', 'glm-5.2', 150],
        ['side', 'step-5', 40], ['side', 'deepseek-flash', 60]
      ],
      [today]: todayOverride ?? [
        ['side', 'custom/qwen3-coder', 120], ['primary', 'gpt-5.6-sol', 800], ['side', 'mini', 80],
        ['primary', 'deepseek-v4', 1000], ['primary', 'glm-4-zero-usage', 0]
      ]
    }
    const buckets: Array<{ model: string } & ReturnType<typeof counters>> = []
    const days = Array.from({ length: inclusiveRangeDays(path) }, (_, index) => {
      const date = new Date(Date.parse(from) + index * 86_400_000).toISOString().slice(0, 10)
      let total = 0
      for (const [source, model, tokens] of rows[date] ?? []) {
        if (scope !== 'all' && source !== scope) continue
        buckets.push({ model, ...counters(tokens) })
        total += tokens
      }
      return { date, ...counters(total) }
    })
    const total = days.reduce((sum, day) => sum + day.total_tokens, 0)
    const antigravity = buckets.filter(({ model }) => ['deepseek-v4', 'gpt-5.6-sol'].includes(model))
      .reduce((sum, bucket) => sum + bucket.total_tokens, 0)
    return {
      ok: true,
      status: 200,
      body: JSON.stringify({
        group_by: 'model', scope, from, to, timezone, buckets,
        agents: agentBucketsOverride ?? [
          { harness_id: 'antigravity', ...counters(antigravity), turns: 5, thread_count: 2 },
          { harness_id: 'kun', ...counters(total - antigravity), turns: 3 }
        ].filter((agent) => agent.total_tokens > 0),
        projects: [{ workspace: '/fixtures/project-a', ...counters(total) }],
        days,
        totals: {
          ...counters(total), turns: days.reduce((sum, day) => sum + day.turns, 0),
          days: days.length, active_days: days.filter((day) => day.total_tokens > 0).length
        }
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

function modelRequests(runtimeRequest: ReturnType<typeof vi.fn>) {
  expect(runtimeRequest.mock.calls.some(([path]) => path.includes('group_by=day'))).toBe(false)
  return runtimeRequest.mock.calls.filter(([path]) => path.includes('group_by=model')).map(([path]) => {
    const { scope, from, to } = Object.fromEntries(new URL(path, 'http://localhost').searchParams)
    return { scope, from, to }
  })
}

function expectRange(runtimeRequest: ReturnType<typeof vi.fn>, days: number): void {
  const { from, to } = defaultDailyUsageRange(new Date(), days)
  const requests = modelRequests(runtimeRequest).filter((query) => query.from === from && query.to === to)
  expect(requests.map(({ scope }) => scope).sort()).toEqual(['all', 'side'])
}

type Panel = ReturnType<typeof createRenderer>

function models(panel: Panel): string[] {
  return panel.root.findAll((node) => typeof node.props['data-usage-model'] === 'string')
    .map((row) => row.props['data-usage-model'])
}

function scopeButton(panel: Panel, scope: Scope) {
  return panel.root.find((node) => node.type === 'button' && node.props['data-usage-scope'] === scope)
}

function expectWeek(panel: Panel, scope: Scope, total: string, lastTwo: number[]): void {
  for (const key of ['all', 'primary', 'side'] as const) {
    expect(scopeButton(panel, key).props['aria-pressed']).toBe(key === scope)
  }
  expect(scopeButton(panel, scope).findByType('b').children.join('')).toBe(total)
  const kpis = panel.root.findByProps({ 'data-usage-kpis': true })
  const chart = panel.root.findByType(UsageTrendChart)
  const turns = chart.props.selectedDay ? 2 : 4
  expect(kpis.findByProps({ className: 'usage-split' }).findAllByType('span')[1].children.join('')).toBe(`${turns} turns`)
  expect(chart.props.buckets.map((day: { totalTokens: number }) => day.totalTokens))
    .toEqual([0, 0, 0, 0, 0, ...lastTwo])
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

  it('shows projects without another request and keeps cached account quotas scoped', async () => {
    const runtimeRequest = vi.fn(async (path: string) => {
      const response = usageResponse(path)
      const body = JSON.parse(response.body)
      if (path.includes('group_by=model')) {
        for (const row of [...body.days, body.totals]) {
          delete row.reported_cost_cny
          row.value_estimate_coverage = 'unavailable'
        }
      } else if (path.includes('group_by=thread')) {
        body.buckets[0].quota_account = { provider_id: 'provider-a', account_id: 'account-a' }
        body.buckets[0].reported_cost_usd = 0
      }
      return { ...response, body: JSON.stringify(body) }
    })
    const listProviderQuotas = vi.fn()
    stubWindow({ runtimeRequest, listProviderQuotas }, 'usage')
    const fixture = (accountId: string, remaining: number): ProviderQuotaListResult => ({
      refreshedAt: new Date().toISOString(), entries: [{ providerId: 'provider-a', accountId,
        providerName: 'Provider A', status: 'available', source: 'quota fixture', updatedAt: new Date().toISOString(),
        metrics: [{ id: 'balance', label: 'Balance', remaining, unit: 'USD', resetsAt: new Date(Date.now() + 3600000).toISOString() }] }]
    })
    await providerQuotaListCache.load(PROVIDER_QUOTA_LIST_KEY, async () => fixture('account-b', 99), true)
    const { activeThreadId, threadLoadingId } = useChatStore.getState()
    useChatStore.setState({ activeThreadId: 'thread-a', threadLoadingId: 'thread-a' })
    const renderer = await mountPanel()
    expect(renderer.root.findByProps({ 'data-usage-session-quota': true }).props.title).toBe('Not reported')
    expect(JSON.stringify(renderer.toJSON())).toContain('Reported: $0.0000')
    const before = runtimeRequest.mock.calls.length
    act(() => renderer.root.findByProps({ 'data-usage-breakdown': 'project' }).props.onClick())
    expect(JSON.stringify(renderer.toJSON())).toContain('project-a')
    expect(runtimeRequest).toHaveBeenCalledTimes(before)
    await act(async () => { await providerQuotaListCache.load(PROVIDER_QUOTA_LIST_KEY, async () => fixture('account-a', 0), true) })
    expect(renderer.root.findByProps({ 'data-usage-session-quota': true }).props.title).toMatch(/Balance:.*0.*quota fixture/)
    expect(listProviderQuotas).not.toHaveBeenCalled()
    act(() => renderer.unmount())
    useChatStore.setState({ activeThreadId, threadLoadingId })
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
    expectRange(runtimeRequest, 7)
    expect(modelRequests(runtimeRequest)).toHaveLength(2)
    act(() => renderer.unmount())
  })

  it('switches between the shared summary and detailed quota view without another fetch', async () => {
    const listProviderQuotas = vi.fn(async (): Promise<ProviderQuotaListResult> => ({
      refreshedAt: new Date().toISOString(),
      entries: [{
        providerId: 'codex', providerName: 'Codex', status: 'available',
        metrics: [{ id: 'weekly', label: 'Weekly', unit: 'percent', usedPercent: 92 }]
      }]
    }))
    stubWindow({ listProviderQuotas }, 'quota')
    const renderer = await mountPanel()
    const summary = () => renderer.root.findAllByProps({ className: 'kq-summary-columns' })
    expect(summary()).toHaveLength(1)
    expect(renderer.root.findByProps({ className: 'kq-meter-value' }).children).toEqual(['8%'])
    expect(renderer.root.findAllByType('footer')).toHaveLength(0)
    act(() => renderer.root.findByProps({ 'data-quota-view': 'summary' }).props.onClick())
    expect(summary()).toHaveLength(0)
    expect(renderer.root.findByProps({ 'data-quota-overview': true })).toBeTruthy()
    act(() => renderer.root.findByProps({ 'data-quota-view': 'detailed' }).props.onClick())
    expect(summary()).toHaveLength(1)
    expect(listProviderQuotas).toHaveBeenCalledTimes(1)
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

  it('starts all and side in parallel without fetching primary or allowances', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    const runtimeRequest = vi.fn(async (path: string) => {
      if (path.includes('group_by=model')) await gate
      return usageResponse(path)
    })
    const listProviderQuotas = vi.fn()
    stubWindow({ runtimeRequest, listProviderQuotas }, 'usage')
    const panel = await mountPanel()
    try {
      expectRange(runtimeRequest, 7)
      expect(modelRequests(runtimeRequest)).toHaveLength(2)
      expect(listProviderQuotas).not.toHaveBeenCalled()
    } finally {
      await act(async () => release())
      act(() => panel.unmount())
    }
  })

  it('shows all nine active models by default and filters the ranking, KPIs and trend together', async () => {
    const runtimeRequest = vi.fn(async (path: string) => usageResponse(path))
    stubWindow({ runtimeRequest, listProviderQuotas: vi.fn() }, 'usage')

    const renderer = await mountPanel()
    expect(renderer.root.findByProps({ 'data-usage-period': '7d' }).props['aria-checked']).toBe(true)
    const primary = ['deepseek-v4', 'gpt-5.6-sol', 'claude-opus-4', 'gemini-3-pro', 'glm-5.2']
    const side = ['custom/qwen3-coder', 'mini', 'deepseek-flash', 'step-5']
    expect(models(renderer)).toEqual([...primary, ...side])
    expectWeek(renderer, 'all', '3.0k', [1000, 2000])
    const output = JSON.stringify(renderer.toJSON())
    expect(output).not.toContain('glm-4-zero-usage')
    expect(output).toContain('1.0k')
    expect(output).not.toContain('Show all')
    await act(async () => scopeButton(renderer, 'side').props.onClick())
    expect(models(renderer)).toEqual(side)
    expectWeek(renderer, 'side', '300', [100, 200])
    expect(modelRequests(runtimeRequest)).toHaveLength(2)

    await act(async () => scopeButton(renderer, 'primary').props.onClick())
    expect(models(renderer)).toEqual(primary)
    expectWeek(renderer, 'primary', '2.7k', [900, 1800])
    const { from, to } = defaultDailyUsageRange(new Date(), 7)
    expect(modelRequests(runtimeRequest).slice(2)).toEqual([{ scope: 'primary', from, to }])

    await act(async () => scopeButton(renderer, 'all').props.onClick())
    expect(models(renderer)).toEqual([...primary, ...side])
    expectWeek(renderer, 'all', '3.0k', [1000, 2000])
    act(() => renderer.unmount())
  })

  it('expands beyond ten models and resets the ranking when the period changes', async () => {
    const rows = Array.from({ length: 11 }, (_, i): ModelRow => ['primary', `model-${i}`, 110 - i * 10])
    const runtimeRequest = vi.fn(async (path: string) => usageResponse(path, rows))
    stubWindow({ runtimeRequest }, 'usage')
    const renderer = await mountPanel()
    expect(models(renderer)).toHaveLength(10)
    expect(JSON.stringify(renderer.toJSON())).toContain('Show all 11')

    await act(async () => {
      renderer.root.findByProps({ className: 'kq-text-button usage-models-more' }).props.onClick()
    })
    expect(models(renderer)).toEqual(rows.map(([, model]) => model))

    await act(async () => {
      renderer.root.findByProps({ 'data-usage-period': '30d' }).props.onClick()
    })
    expectRange(runtimeRequest, 30)
    expect(models(renderer)).toHaveLength(10)
    act(() => renderer.unmount())
  })

  it('reuses the weekly trend for today, queries today’s models and caches previous periods', async () => {
    const runtimeRequest = vi.fn(async (path: string) => usageResponse(path))
    stubWindow({ runtimeRequest }, 'usage')
    const renderer = await mountPanel()
    await act(async () => renderer.root.findByProps({ 'data-usage-period': '30d' }).props.onClick())
    expectRange(runtimeRequest, 30)

    await act(async () => {
      renderer.root.findByProps({ 'data-usage-period': 'today' }).props.onClick()
    })
    const { to: today } = defaultDailyUsageRange(new Date(), 1, 1)
    expectRange(runtimeRequest, 7)
    expect(modelRequests(runtimeRequest)).toContainEqual({ scope: 'all', from: today, to: today })
    expect(renderer.root.findByType(UsageTrendChart).props.selectedDay).toBe(today)
    expectWeek(renderer, 'all', '2.0k', [1000, 2000])
    expect(models(renderer)).toEqual(['deepseek-v4', 'gpt-5.6-sol', 'custom/qwen3-coder', 'mini'])
    const previousCount = runtimeRequest.mock.calls.length
    resetUsageRequestCacheForTests()
    await act(async () => renderer.root.findByProps({ 'data-usage-period': '30d' }).props.onClick())
    expect(runtimeRequest).toHaveBeenCalledTimes(previousCount)
    await act(async () => renderer.root.findByProps({ 'data-usage-period': '90d' }).props.onClick())
    expectRange(runtimeRequest, 90)
    act(() => renderer.unmount())
  })

  it('queries the selected chart date and preserves it when changing source', async () => {
    const runtimeRequest = vi.fn(async (path: string) => usageResponse(path))
    const listProviderQuotas = vi.fn()
    stubWindow({ runtimeRequest, listProviderQuotas }, 'usage')
    const panel = await mountPanel()
    const chart = () => panel.root.findByType(UsageTrendChart).props
    const { from: yesterday } = defaultDailyUsageRange(new Date(), 2, 1)
    await act(async () => chart().onSelectDay(yesterday))
    expect(modelRequests(runtimeRequest)).toContainEqual({ scope: 'all', from: yesterday, to: yesterday })
    expect(chart().selectedDay).toBe(yesterday)
    expectWeek(panel, 'all', '1.0k', [1000, 2000])
    expect(models(panel)).toEqual(['claude-opus-4', 'gemini-3-pro', 'glm-5.2', 'deepseek-flash', 'step-5'])

    await act(async () => scopeButton(panel, 'side').props.onClick())
    expect(modelRequests(runtimeRequest)).toContainEqual({ scope: 'side', from: yesterday, to: yesterday })
    expect(chart().selectedDay).toBe(yesterday)
    expectWeek(panel, 'side', '100', [100, 200])
    expect(models(panel)).toEqual(['deepseek-flash', 'step-5'])
    expect(listProviderQuotas).not.toHaveBeenCalled()
    act(() => panel.unmount())
  })

  it('shows the models empty state when every returned model bucket has zero usage', async () => {
    const runtimeRequest = vi.fn(async (path: string) =>
      usageResponse(path, [
        ['primary', 'glm-4-zero-usage', 0],
        ['side', 'deepseek-v4-idle', 0]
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
    expect(output).toContain('API 等价估算 ≈￥16,880.03')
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
    const beforeSwitch = runtimeRequest.mock.calls.length

    await act(async () => {
      renderer.root.findByProps({ 'data-usage-breakdown': 'agent' }).props.onClick()
    })

    expect(runtimeRequest).toHaveBeenCalledTimes(beforeSwitch)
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
