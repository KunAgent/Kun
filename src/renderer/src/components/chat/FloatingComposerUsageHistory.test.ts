// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resetUsageRequestCacheForTests } from '../../hooks/usage-request-cache'
import { resetUsageSummaryCacheForTests, USAGE_SUMMARY_FRESH_MS } from '../../hooks/usage-summary-cache'
import i18n from '../../i18n'
import { useChatStore } from '../../store/chat-store'
import {
  calculateUsageHistoryPopoverPlacement,
  FloatingComposerUsageHistory
} from './FloatingComposerUsageHistory'

describe('usage history placement', () => {
  it('clamps a large popover to the viewport and prefers space above the composer', () => {
    expect(calculateUsageHistoryPopoverPlacement({
      anchorRect: { left: 1000, right: 1120, top: 740, bottom: 768 },
      contentRect: { left: 280, right: 1280 },
      popoverHeight: 640,
      viewportHeight: 800,
      viewportWidth: 1280
    })).toEqual({
      left: 620,
      top: 92,
      width: 648,
      maxHeight: 720
    })

    const narrow = calculateUsageHistoryPopoverPlacement({
      anchorRect: { left: 120, right: 220, top: 500, bottom: 528 },
      popoverHeight: 700,
      viewportHeight: 600,
      viewportWidth: 360
    })
    expect(narrow.width).toBe(336)
    expect(narrow.left).toBe(12)
    expect(narrow.top).toBe(12)
    expect(narrow.maxHeight).toBe(480)
  })

  it('aligns with its trigger inside the chat content instead of over the sidebar', () => {
    expect(calculateUsageHistoryPopoverPlacement({
      anchorRect: { left: 320, right: 440, top: 700, bottom: 728 },
      contentRect: { left: 280, right: 1280 },
      popoverHeight: 500,
      viewportHeight: 800,
      viewportWidth: 1280
    })).toEqual({
      left: 320,
      top: 192,
      width: 648,
      maxHeight: 680
    })
  })

  it('keeps the popover above its trigger on a short Windows viewport', () => {
    const placement = calculateUsageHistoryPopoverPlacement({
      anchorRect: { left: 300, right: 420, top: 430, bottom: 458 },
      contentRect: { left: 240, right: 1024 },
      popoverHeight: 640,
      viewportHeight: 486,
      viewportWidth: 1024
    })

    expect(placement).toEqual({
      left: 300,
      top: 12,
      width: 648,
      maxHeight: 410
    })
    expect(placement.top + placement.maxHeight + 8).toBe(430)
  })

  it('keeps positioning in sync with the app UI scale used on Windows', () => {
    const uiScale = 0.82
    const anchorRect = { left: 379, right: 456, top: 601, bottom: 624 }
    const contentRect = { left: 237, right: 1198 }
    const placement = calculateUsageHistoryPopoverPlacement({
      anchorRect,
      contentRect,
      popoverHeight: 640,
      uiScale,
      viewportHeight: 640,
      viewportWidth: 1237
    })

    const visualLeft = placement.left * uiScale
    const visualRight = (placement.left + placement.width) * uiScale
    const visualBottom = (placement.top + Math.min(640, placement.maxHeight)) * uiScale
    expect(placement.width).toBe(648)
    expect(visualLeft).toBeCloseTo(anchorRect.left, 5)
    expect(visualRight).toBeCloseTo(910.36, 5)
    expect(visualLeft).toBeGreaterThan(contentRect.left)
    expect(visualRight).toBeLessThan(contentRect.right)
    expect(visualBottom + 8 * uiScale).toBeCloseTo(anchorRect.top, 5)
  })

  it('flips below the trigger if the space above is too short', () => {
    expect(calculateUsageHistoryPopoverPlacement({
      anchorRect: { left: 100, right: 120, top: 100, bottom: 132 },
      contentRect: { left: 120, right: 600 },
      popoverHeight: 330, viewportHeight: 640, viewportWidth: 840
    })).toEqual({ left: 120, top: 140, width: 480, maxHeight: 488 })
  })
})

function summary(tokens: number, count = 365) {
  const counters = tokens ? {
    total_tokens: tokens, input_tokens: 1000, output_tokens: tokens - 1000,
    cached_tokens: 924, cache_miss_tokens: 76, cache_hit_rate: 0.924,
    reported_cost_cny: 168.32, turns: 2, thread_count: 1
  } : {}
  const days = Array.from({ length: count }, (_, index) => ({
    date: new Date(Date.UTC(2026, 0, 1 + index)).toISOString().slice(0, 10),
    ...(index === count - 1 ? counters : {})
  }))
  return { ok: true, status: 200, body: JSON.stringify({
    group_by: 'model', scope: 'all', days,
    buckets: tokens ? [
      { model: 'model-a', total_tokens: tokens * 0.6 },
      { model: 'model-b', total_tokens: tokens * 0.4 }
    ] : [],
    totals: { ...counters, days: count, active_days: tokens ? 1 : 0 }
  }) }
}

function deferredSummary() {
  let resolve!: (result: ReturnType<typeof summary>) => void
  const response = new Promise<ReturnType<typeof summary>>((finish) => { resolve = finish })
  return { response, resolve }
}

const request = vi.fn<(path: string, method?: string) => Promise<ReturnType<typeof summary>>>()
let host: HTMLDivElement
let root: Root
let trigger: HTMLButtonElement
const dialog = () => document.querySelector<HTMLElement>('[data-usage-history-popover]')!
const click = async (button: HTMLElement) => act(async () => { button.click() })
const button = (label: string) => Array.from(dialog().querySelectorAll('button')).find((element) =>
  element.getAttribute('aria-label') === label || element.textContent?.trim() === label
)!
async function changePeriod(value: string) {
  const select = dialog().querySelector('select')!
  await act(async () => {
    select.value = value
    select.dispatchEvent(new Event('change', { bubbles: true }))
  })
}

describe('FloatingComposerUsageHistory', () => {
  beforeEach(async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('kunGui', { runtimeRequest: request })
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation(() => 1)
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => undefined)
    await i18n.changeLanguage('zh')
    useChatStore.setState({ usageRefreshKey: 0 })
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    await act(async () => root.render(createElement(FloatingComposerUsageHistory, {
      title: 'Current usage', children: createElement('span', null, '12k tokens')
    })))
    trigger = host.querySelector<HTMLButtonElement>('[aria-haspopup="dialog"]')!
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    request.mockReset()
    resetUsageRequestCacheForTests()
    resetUsageSummaryCacheForTests()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    vi.useRealTimers()
    await i18n.changeLanguage('en')
  })

  it('opens one compact dialog, shows only the four placeholders on a cold read, and restores focus', async () => {
    const pending = deferredSummary()
    request.mockReturnValueOnce(pending.response)
    expect(trigger.className).toContain('flex-nowrap')
    expect(trigger.className).toContain('overflow-hidden')
    expect(trigger.className).toContain('whitespace-nowrap')
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    expect(dialog()).toBeNull()
    expect(request).not.toHaveBeenCalled()
    await click(trigger)
    expect(dialog().getAttribute('aria-modal')).toBe('false')
    expect(dialog().style.width).toBe('648px')
    expect(dialog().querySelectorAll('dl[aria-hidden=true] dd')).toHaveLength(4)
    expect(dialog().querySelector('[role=status]')?.textContent).toContain('读取中')
    expect(dialog().querySelector('[data-day]')).toBeNull()
    expect(dialog().querySelector('.ds-initial-usage-heatmap')).toBeNull()
    await click(button('关闭'))
    expect(dialog()).toBeNull()
    expect(document.activeElement).toBe(trigger)
    await click(trigger)
    await act(async () => pending.resolve(summary(1200)))
    expect(request).toHaveBeenCalledTimes(1)
    expect(request).toHaveBeenCalledWith(expect.stringContaining('group_by=model&scope=all'), 'GET')
    expect(dialog().querySelectorAll('dl dd')).toHaveLength(4)
    expect(dialog().textContent).toContain('92.4%')
    expect(dialog().textContent).toContain('168.32')
    expect(dialog().querySelectorAll('button[data-day]')).toHaveLength(365)
    await click(button('更多统计'))
    expect(dialog().textContent).toContain('缓存命中924')
    expect(dialog().textContent).toContain('缓存未命中76')
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })) })
    expect(dialog()).toBeNull()
    expect(document.activeElement).toBe(trigger)
    await click(trigger)
    expect(dialog().textContent).toContain('92.4%')
    expect(request).toHaveBeenCalledTimes(1)
    await act(async () => { document.body.dispatchEvent(new Event('pointerdown', { bubbles: true })) })
    expect(dialog()).toBeNull()
  })

  it('uses a single summary across tabs, navigates chart dates, and never shows a different period', async () => {
    const pending = deferredSummary()
    request.mockResolvedValueOnce(summary(2000)).mockReturnValueOnce(pending.response)
    await click(trigger)
    expect(dialog().querySelector('select')?.options).toHaveLength(4)
    const newest = dialog().querySelector<HTMLButtonElement>('button[data-day="364"]')!
    await act(async () => newest.focus())
    expect(dialog().querySelector('[role=tooltip]')?.textContent).toContain('2026-12-31')
    await act(async () => { newest.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true })) })
    expect(dialog().querySelector('[role=tooltip]')?.textContent).toContain('2026-12-24')
    await click(button('模型'))
    expect(request).toHaveBeenCalledTimes(1)
    expect(dialog().querySelector('li')?.textContent).toContain('model-a')
    expect(dialog().querySelector('li small')?.textContent).toBe('60%')
    expect(dialog().querySelectorAll('button [data-segment]')).toHaveLength(3)
    await changePeriod('30d')
    expect(dialog().textContent).not.toContain('model-a')
    expect(dialog().textContent).toContain('读取中')
    await act(async () => pending.resolve(summary(3000, 30)))
    expect(dialog().querySelectorAll('button[data-day]')).toHaveLength(30)
    await click(button('概览'))
    expect(dialog().textContent).toContain('3.0k')
    await changePeriod('all')
    expect(dialog().textContent).toContain('2.0k')
    expect(request).toHaveBeenCalledTimes(2)
  })

  it('offers a single retry on failure and refreshes an empty result when a reply finishes', async () => {
    request.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(summary(0))
      .mockResolvedValueOnce(summary(1200)).mockResolvedValueOnce(summary(1800))
    await click(trigger)
    expect(dialog().querySelector('[role=alert]')?.textContent).toContain('暂时无法读取用量')
    expect(button('刷新')).toBeUndefined()
    await click(button('重试'))
    expect(dialog().textContent).toContain('近 365 天暂无记录')
    expect(dialog().querySelector('dl')).toBeNull()
    await act(async () => { useChatStore.setState({ usageRefreshKey: 1 }) })
    expect(dialog().textContent).toContain('1.2k')
    await click(trigger)
    await act(async () => { useChatStore.setState({ usageRefreshKey: 2 }) })
    expect(request).toHaveBeenCalledTimes(3)
    await click(trigger)
    expect(dialog().textContent).toContain('1.8k')
    expect(request).toHaveBeenCalledTimes(4)
  })

  it('refreshes on the original expiry instead of extending freshness on every open', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    vi.setSystemTime(new Date(2026, 4, 12, 11))
    const pending = deferredSummary()
    request.mockResolvedValueOnce(summary(2100)).mockReturnValueOnce(pending.response)
    await click(trigger)
    await click(trigger)
    await act(async () => { await vi.advanceTimersByTimeAsync(USAGE_SUMMARY_FRESH_MS - 1) })
    await click(trigger)
    expect(request).toHaveBeenCalledTimes(1)
    expect(dialog().textContent).toContain('2.1k')
    await act(async () => { await vi.advanceTimersByTimeAsync(1) })
    expect(request).toHaveBeenCalledTimes(2)
    expect(dialog().textContent).toContain('2.1k')
    expect(dialog().querySelector('[aria-busy=true]')).not.toBeNull()
    await act(async () => pending.resolve(summary(2400)))
    expect(dialog().textContent).toContain('2.4k')
    await click(trigger)
    await act(async () => { await vi.advanceTimersByTimeAsync(USAGE_SUMMARY_FRESH_MS) })
    expect(request).toHaveBeenCalledTimes(2)
  })

  it('does not treat an in-flight read from before a new reply as the latest result', async () => {
    const before = deferredSummary()
    const after = deferredSummary()
    request.mockReturnValueOnce(before.response).mockReturnValueOnce(after.response)
    await click(trigger)
    await act(async () => { useChatStore.setState({ usageRefreshKey: 1 }) })
    expect(request).toHaveBeenCalledTimes(1)
    await act(async () => before.resolve(summary(1400)))
    expect(request).toHaveBeenCalledTimes(2)
    expect(dialog().querySelector('[aria-busy=true]')).not.toBeNull()
    await click(trigger)
    await click(trigger)
    expect(dialog().querySelector('[aria-busy=true]')).not.toBeNull()
    await act(async () => after.resolve(summary(1900)))
    expect(dialog().textContent).toContain('1.9k')
    await click(trigger)
    await click(trigger)
    expect(dialog().textContent).toContain('1.9k')
    expect(request).toHaveBeenCalledTimes(2)
  })

  it('reuses a pending read even when another period has been refreshed in the meantime', async () => {
    const pending = deferredSummary()
    request.mockResolvedValueOnce(summary(2000)).mockReturnValueOnce(pending.response)
      .mockResolvedValueOnce(summary(3000)).mockResolvedValueOnce(summary(1800, 7))
    await click(trigger)
    await changePeriod('7d')
    await changePeriod('all')
    await click(button('刷新'))
    expect(dialog().textContent).toContain('3.0k')
    await changePeriod('7d')
    await act(async () => pending.resolve(summary(1700, 7)))
    expect(request).toHaveBeenCalledTimes(3)
    expect(dialog().textContent).toContain('1.7k')
  })

  it('keeps stale results visible through a failed manual refresh, and retries on reopen', async () => {
    const pending = deferredSummary()
    request.mockResolvedValueOnce(summary(1100)).mockReturnValueOnce(pending.response)
      .mockResolvedValueOnce(summary(1500))
    await click(trigger)
    await click(button('刷新'))
    expect(dialog().textContent).toContain('1.1k')
    expect(dialog().querySelector('dl[aria-hidden=true]')).toBeNull()
    await act(async () => pending.resolve({ ok: false, status: 503, body: '' }))
    expect(dialog().textContent).toContain('刷新失败')
    expect(dialog().textContent).toContain('1.1k')
    await click(trigger)
    await click(trigger)
    expect(dialog().textContent).toContain('1.5k')
    expect(request).toHaveBeenCalledTimes(3)
  })
})
