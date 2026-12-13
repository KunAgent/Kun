import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { primaryCacheHitRate } from '../../hooks/use-thread-usage'
import { readStylesheetBundle } from '../../testing/stylesheet-bundle'
import { FloatingComposerFooterView } from './FloatingComposerFooterView'

function UsageHistory({ children, title }: { children: ReactNode, title: string }) {
  return createElement('button', { title }, children)
}

function translate(key: string, values: Record<string, unknown> = {}): string {
  const text = {
    sessionUsageFooterLabel: 'Session usage',
    sessionUsageFooterTokens: `${values.tokens} tokens`,
    usagePanelReportedCost: `Reported: ${values.value}`,
    usagePanelApiEstimate: `API equivalent ≈${values.value}`,
    sessionUsageActualCostTitle: 'Metered from published prices or the provider cost field.',
    sessionUsageEstimateTitle: 'Public API-price equivalent of subscription usage.',
    sessionUsagePriceUnavailable: 'Price unavailable',
    sessionUsagePriceUnavailableTitle: 'No trusted price.',
    turnUsageEstimatePartial: 'Partial estimate',
    sessionUsageFooterCache: `${values.cache} cache`,
    sessionUsageFooterTurns: `${values.turns} turns`,
    sessionUsageFooterTtft: `TTFT ${values.ttft}`,
    sessionUsageFooterTps: `${values.tps} tok/s`,
    sessionUsageAvgMetricsTitle: 'Average timing',
    'agentUpdate.usageTimingByAgent': 'Agent-measured timing',
    sessionUsageDetailsTitle: `${values.tokens} tokens · ${values.cost} · ${values.turns} turns`,
    sessionUsageDetailsTitleWithLatestCache: `${values.tokens} tokens · ${values.cost} · ${values.turns} turns`,
    sessionUsageLoading: 'Loading usage',
    sessionUsageUnavailable: 'No usage yet',
    usageHistoryOpen: 'Open usage history',
    usageHistoryTitle: 'Usage history',
    composerShortcut: 'Enter to send · Shift+Enter for newline',
    composerShortcutShiftEnter: 'Shift+Enter to send · Enter for newline'
  } as Record<string, string>
  return text[key] ?? key
}

function usageSummary(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    totalTokens: 11_900_000,
    costUsd: 1.25,
    costCny: null,
    valueEstimateUsd: null,
    valueEstimateCny: null,
    cacheHitRate: 0.41,
    lastTurnCacheHitRate: 0.95,
    cachedTokens: 410,
    cacheMissTokens: 590,
    turns: 278,
    avgTtftMs: 6200,
    avgTokensPerSecond: 121.9,
    ...overrides
  }
}

function renderFooter(overrides: Record<string, unknown> = {}): string {
  const usage = usageSummary()
  const context = {
    BarChart3: () => createElement('svg'),
    FloatingComposerUsageHistory: UsageHistory,
    activeThreadId: 'thread-1',
    compact: false,
    primaryCacheHitRate,
    footerHint: 'Enter to send · Shift+Enter for newline',
    formatCompactNumber: (value: number) => value === 11_900_000 ? '11.9M' : String(value),
    formatCost: () => '$1.25',
    formatPercent: (value: number | null) => value == null ? '-' : `${Math.round(value * 100)}%`,
    formatTps: () => '121.9',
    formatTtftSeconds: () => '6.2s',
    i18n: { language: 'en' },
    showUsageHistoryFooter: true,
    t: translate,
    threadUsage: usage,
    threadUsageState: { loading: false },
    timingThreadUsage: usage,
    ...overrides
  }
  return renderToStaticMarkup(createElement(FloatingComposerFooterView, { context }))
}

describe('FloatingComposerFooterView', () => {
  it('renders session metrics without presenting legacy costs as reported charges', () => {
    const html = renderFooter()

    expect(html).not.toContain('Session usage')
    expect(html).toContain('title="11.9M tokens · - · 278 turns"')
    expect(html).toContain('Price unavailable')
    expect(html).toContain('ds-composer-usage-tokens')
    expect(html).toContain('ds-composer-usage-cache')
    expect(html).toContain('ds-composer-usage-turns')
    expect(html).toContain('ds-composer-usage-ttft')
    expect(html).toContain('ds-composer-usage-tps')
    expect(html).toContain('ds-composer-usage-cache-indicator')
    expect(html).toContain('ds-composer-usage-cache-value')
    expect(html).toContain('aria-live="polite"')
    expect(html).toContain('95% cache')
    expect(html).not.toContain('41% cache')
    expect(html).not.toContain('ds-composer-usage-cost')
  })

  it('updates the cache chip from the live per-request rate mid-turn', () => {
    // The composer merges the live usage SSE snapshot over the stale REST
    // summary; the footer should reflect the fresh per-request rate and
    // counters, not the frozen REST values.
    const html = renderFooter({
      threadUsage: usageSummary({
        totalTokens: 220,
        turns: 2,
        cacheHitRate: 0.41,
        lastTurnCacheHitRate: 0.92
      })
    })

    expect(html).toContain('92% cache')
    expect(html).toContain('220 tokens')
    expect(html).toContain('2 turns')
    expect(html).not.toContain('41% cache')
  })

  it('shows a gpt-5.6-luna subscription plan value after throughput', () => {
    const html = renderFooter({
      i18n: { language: 'zh' },
      t: (key: string, values: Record<string, unknown> = {}) => key === 'usagePanelApiEstimate'
        ? `API 等价估算 ≈${values.value}`
        : translate(key, values),
      threadUsage: usageSummary({
        totalTokens: 26_000,
        costUsd: null,
        costCny: null,
        valueEstimateUsd: 0.03,
        valueEstimateCny: 0.216
      })
    })

    expect(html).toContain('API 等价估算 ≈￥0.2160')
    expect(html).toContain('ds-composer-usage-money')
    expect(html.indexOf('ds-composer-usage-tps')).toBeLessThan(html.indexOf('ds-composer-usage-money'))
  })

  it('shows an explained unavailable state after throughput when no trusted price exists', () => {
    const html = renderFooter({
      threadUsage: usageSummary({
        costUsd: null,
        costCny: null,
        valueEstimateUsd: null,
        valueEstimateCny: null
      })
    })

    expect(html).toContain('Price unavailable')
    expect(html).toContain('title="No trusted price."')
    expect(html.indexOf('ds-composer-usage-tps')).toBeLessThan(html.indexOf('ds-composer-usage-money'))
  })

  it('keeps zero-price estimates visible and puts partial coverage in the tooltip', () => {
    const zero = renderFooter({
      threadUsage: usageSummary({
        costUsd: null,
        costCny: null,
        valueEstimateUsd: 0,
        valueEstimateCny: 0,
        valueEstimateCoverage: 'complete'
      })
    })
    expect(zero).toContain('API equivalent ≈$0.0000')
    expect(zero).not.toContain('Price unavailable')

    const partial = renderFooter({
      threadUsage: usageSummary({
        costUsd: null,
        costCny: null,
        valueEstimateUsd: 0.03,
        valueEstimateCny: 0.216,
        valueEstimateCoverage: 'partial'
      })
    })
    expect(partial).toContain('title="Public API-price equivalent of subscription usage. · Partial estimate"')
    expect(partial).toContain('data-session-usage-estimate-partial="true"')
    expect(partial).not.toContain(' · Partial estimate</span>')
  })

  it('keeps metered cost primary and plan value secondary in one money metric', () => {
    const html = renderFooter({
      threadUsage: usageSummary({
        reportedCostUsd: 1.25,
        valueEstimateUsd: 3.5,
        valueEstimateCny: 25.2,
        valueEstimateCoverage: 'partial'
      })
    })

    expect(html).toContain('Reported: $1.25')
    expect(html).toContain('ds-composer-usage-money-estimate')
    expect(html).toContain('API equivalent ≈$3.50')
    expect(html.match(/ds-composer-usage-money(?!-estimate)/g)).toHaveLength(1)
    expect(html).toContain('Partial estimate')
    expect(html).not.toContain(' · Partial estimate</span>')
  })

  it('falls back to cumulative cache telemetry when latest-request telemetry is unavailable', () => {
    const html = renderFooter({
      threadUsage: usageSummary({ lastTurnCacheHitRate: null, cacheHitRate: 0.81 })
    })

    expect(html).toContain('ds-composer-usage-cache')
    expect(html).toContain('81% cache')
  })

  it('renders a zero cache rate instead of treating it as unavailable', () => {
    const html = renderFooter({
      threadUsage: usageSummary({ lastTurnCacheHitRate: 0, cacheHitRate: 0.81 })
    })

    expect(html).toContain('ds-composer-usage-cache')
    expect(html).toContain('0% cache')
    expect(html).not.toContain('81% cache')
  })

  it('keeps loading and unavailable states in the same history trigger', () => {
    expect(renderFooter({ threadUsage: null, threadUsageState: { loading: true } })).toContain('Loading usage')
    expect(renderFooter({ activeThreadId: null, threadUsage: null })).toContain('Usage history')
  })

  it('omits the footer from compact composers', () => {
    expect(renderFooter({ compact: true })).toBe('')
  })

  it('uses the configured send shortcut for the editable Work composer only', () => {
    const work = { compact: true, route: 'write', agentSwitcher: true, canEditComposer: true }
    expect(renderFooter({ ...work, composerSendKey: 'enter' }))
      .toContain('Enter to send · Shift+Enter for newline')
    expect(renderFooter({ ...work, composerSendKey: 'shiftEnter' }))
      .toContain('Shift+Enter to send · Enter for newline')
    expect(renderFooter({ ...work, route: 'chat' })).toBe('')
    expect(renderFooter({ ...work, agentSwitcher: false })).toBe('')
    expect(renderFooter({ ...work, canEditComposer: false })).toBe('')
    expect(renderFooter({ ...work, busy: true })).toBe('')
    expect(renderFooter({ ...work, composerInterrupt: { kind: 'approval' } })).toBe('')
  })

  it('defines the planned container-query reductions without wrapping the footer', async () => {
    const css = await readStylesheetBundle(new URL('../../styles/base-shell.css', import.meta.url))

    expect(css).toMatch(/\.ds-composer-footer\s*\{[^}]*height:\s*2\.5rem[^}]*border-top:\s*0/s)
    expect(css).toMatch(/\.ds-composer-usage-cache-value\s*\{[^}]*min-width:\s*4\.5rem[^}]*overflow:\s*hidden/s)
    expect(css).toContain('@keyframes ds-composer-cache-value-in')
    expect(css).toContain('@keyframes ds-composer-cache-value-out')
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\)[\s\S]*?\.ds-composer-usage-cache-value-in/s)
    expect(css).toMatch(/@container \(max-width: 760px\)[\s\S]*?\.ds-composer-footer-hint/s)
    expect(css).toMatch(/@container \(max-width: 640px\)[\s\S]*?\.ds-composer-usage-label/s)
    expect(css).toMatch(/@container \(max-width: 560px\)[\s\S]*?\.ds-composer-usage-ttft/s)
    expect(css).toContain('.ds-composer-usage-money-estimate')
    expect(css).toMatch(/@container \(max-width: 460px\)[\s\S]*?\.ds-composer-usage-turns/s)
  })
  it('shows TTFT and tok/s for an external Agent and says Kun measured them on its output stream', () => {
    const usage = usageSummary()
    const external = renderFooter({ threadUsage: usage, timingThreadUsage: usage,
      adeComposerEnabled: true, adeComposer: { harnessId: 'devin' } })
    expect(external).toContain('ds-composer-usage-ttft')
    expect(external).toContain('ds-composer-usage-tps')
    expect(external).toContain('title="Agent-measured timing"')
    expect(external).not.toContain('title="Average timing"')
    const native = renderFooter({ threadUsage: usage, timingThreadUsage: usage,
      adeComposerEnabled: true, adeComposer: { harnessId: 'kun' } })
    expect(native).toContain('title="Average timing"')
    expect(native).not.toContain('Agent-measured timing')
  })
  it('labels price-less external Agent usage as billed by the Agent instead of an error', () => {
    const usage = usageSummary({ costUsd: null, totalTokens: 48_000, turns: 2 })
    const external = renderFooter({ threadUsage: usage, timingThreadUsage: usage,
      adeComposerEnabled: true, adeComposer: { harnessId: 'devin' } })
    expect(external).toContain('data-session-usage-agent-billed="true"')
    expect(external).toContain('agentUpdate.usageBilledByAgent')
    expect(external).not.toContain('Price unavailable')
    const native = renderFooter({ threadUsage: usage, timingThreadUsage: usage,
      adeComposerEnabled: true, adeComposer: { harnessId: 'kun' } })
    expect(native).toContain('Price unavailable')
  })
})
