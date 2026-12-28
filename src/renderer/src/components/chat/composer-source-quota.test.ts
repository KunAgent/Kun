// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProviderQuotaEntry, ProviderQuotaListResult } from '@shared/provider-quota'
import { readProviderQuotaList, clearProviderQuotaListCache, PROVIDER_QUOTA_LIST_KEY, providerQuotaListCache } from '../../hooks/provider-quota-list-cache'
import { clearComposerSubscriptionQuotaCache, readComposerSubscriptionQuota } from '../../hooks/composer-subscription-quota-cache'
import { emitRendererSettingsChanged } from '../../lib/keyboard-shortcut-settings'
import { QUOTA_FRESH_MS } from '../../lib/quota-cache'
import { formatSourceQuota, useSourceQuota } from './composer-source-quota'
import type { SourceQuotaTarget } from './composer-source-types'

const subscription = vi.hoisted(() => vi.fn())
vi.mock('../../agent/composer-subscription-quota-client', () => ({ requestComposerSubscriptionQuota: subscription }))
const list = vi.fn()
const quota = (providerId: string, accountId: string, usedPercent: number): ProviderQuotaEntry => ({
  providerName: providerId, providerId, accountId, status: 'available', updatedAt: '2026-12-12T00:00:00Z',
  metrics: [{ id: 'weekly', label: 'Weekly quota', unit: 'percent', usedPercent }]
})
const response = (...entries: ProviderQuotaEntry[]): ProviderQuotaListResult => ({ entries, refreshedAt: '2026-12-12T00:00:00Z' })
const source = (accountId = 'a'): SourceQuotaTarget => ({ kind: 'provider', providerId: 'p', accountId })
function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { resolve, promise }
}
function Probe({ target }: { target?: SourceQuotaTarget }) {
  const state = useSourceQuota(target)
  const display = target && formatSourceQuota(state, target, 'gpt-5', 'en')
  return createElement('button', { onClick: state.refresh, 'data-refreshing': state.refreshing, 'data-failed': state.failed, 'data-stale': state.stale, title: display?.note }, display?.text)
}

describe('useSourceQuota', () => {
  let root: Root
  let host: HTMLDivElement
  const visibility = (value: string) => Object.defineProperty(document, 'visibilityState', { configurable: true, value })
  const show = (...targets: (SourceQuotaTarget | undefined)[]) => act(async () => {
    root.render(createElement('div', null, ...targets.map((target, key) => createElement(Probe, { target, key }))))
  })
  const buttons = () => [...host.querySelectorAll('button')]
  beforeEach(() => {
    vi.useFakeTimers()
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('kunGui', { listProviderQuotas: list })
    visibility('visible')
    list.mockReset(); subscription.mockReset()
    clearProviderQuotaListCache(); clearComposerSubscriptionQuotaCache()
    host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  })
  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove(); vi.useRealTimers(); vi.unstubAllGlobals()
  })

  it('shares a partial answer for the exact provider and account, without changing list freshness', async () => {
    const full = deferred<ProviderQuotaListResult>()
    list.mockReturnValueOnce(full.promise).mockResolvedValueOnce(response(quota('p', 'a', 25)))
    const panel = readProviderQuotaList()
    await show(source(), source('other'))
    await act(async () => vi.advanceTimersByTimeAsync(350))
    expect(buttons()[0].textContent).toBe('75% left')
    expect(buttons()[1].textContent).not.toBe('75% left')
    expect(providerQuotaListCache.peek(PROVIDER_QUOTA_LIST_KEY)).toBeUndefined()
    expect(list).toHaveBeenCalledTimes(2)
    await show(source())
    await act(async () => { full.resolve(response(quota('p', 'a', 30))); await panel })
    expect(buttons()[0].textContent).toBe('70% left')
    expect(providerQuotaListCache.preview(PROVIDER_QUOTA_LIST_KEY)).toBeUndefined()
  })

  it('waits for the panel request and reuses its exact provider and account result', async () => {
    const pending = deferred<ProviderQuotaListResult>()
    list.mockReturnValueOnce(pending.promise)
    const cost = { requests: 2, totalTokens: 40, amount: 1, coverage: 'complete' as const }
    const localCost = { kind: 'reference_api_estimate' as const, currency: 'USD' as const, today: cost, last30Days: cost, updatedAt: response().refreshedAt }
    const panel = readProviderQuotaList()
    await show(source(), source())
    expect(list).toHaveBeenCalledTimes(1)
    await act(async () => { pending.resolve(response({ ...quota('p', 'a', 25), localCost }, quota('other', 'a', 99))); await panel })
    expect(buttons().map((button) => button.textContent)).toEqual(['75% left', '75% left'])
    expect(list).toHaveBeenCalledExactlyOnceWith(undefined)

    const panelSnapshot = providerQuotaListCache.peek(PROVIDER_QUOTA_LIST_KEY)
    list.mockResolvedValueOnce(response(quota('p', 'a', 40)))
    await act(async () => buttons()[0].click())
    const updatedPanel = providerQuotaListCache.peek(PROVIDER_QUOTA_LIST_KEY)
    expect(updatedPanel?.fetchedAt).toBe(panelSnapshot?.fetchedAt)
    expect(updatedPanel?.value.entries).toEqual([{ ...quota('p', 'a', 40), localCost }, quota('other', 'a', 99)])
  })

  it('coalesces exact reads and forced refreshes, retaining old values without crossing accounts', async () => {
    const pending = deferred<ProviderQuotaListResult>()
    const forced = deferred<ProviderQuotaListResult>()
    list.mockReturnValueOnce(pending.promise).mockReturnValueOnce(forced.promise)
    await show(source(), source(), source('b'))
    expect(list).toHaveBeenCalledExactlyOnceWith({ providerId: 'p' })
    await act(async () => pending.resolve(response(quota('p', 'a', 25), quota('other', 'b', 90))))
    expect(buttons().map((button) => button.textContent)).toEqual(['75% left', '75% left', 'Quota not reported'])
    await act(async () => buttons().forEach((button) => button.click()))
    expect(list).toHaveBeenCalledTimes(2)
    expect(list).toHaveBeenLastCalledWith({ providerId: 'p', forceRefresh: true })
    expect(buttons()[0].textContent).toBe('75% left')
    expect(buttons()[1].dataset.refreshing).toBe('true')
    await act(async () => forced.resolve(response(quota('p', 'b', 10))))
    expect(buttons().map((button) => button.textContent)).toEqual(['Quota not reported', 'Quota not reported', '90% left'])
    await act(async () => buttons()[0].click())
    expect(list).toHaveBeenCalledTimes(2)
    expect(providerQuotaListCache.peek(PROVIDER_QUOTA_LIST_KEY)).toBeUndefined()
  })

  it('discards pre-settings responses and clears held quota before the replacement arrives', async () => {
    const old = deferred<ProviderQuotaListResult>()
    const next = deferred<ProviderQuotaListResult>()
    list.mockResolvedValueOnce(response(quota('p', 'a', 25))).mockReturnValueOnce(old.promise).mockReturnValueOnce(next.promise)
    await show(source())
    await act(async () => buttons()[0].click())
    await act(async () => emitRendererSettingsChanged({} as never))
    expect(buttons()[0].textContent).toBe('Checking quota…')
    await act(async () => old.resolve(response(quota('p', 'a', 80))))
    expect(buttons()[0].textContent).toBe('Checking quota…')
    await act(async () => next.resolve(response(quota('p', 'a', 3))))
    expect(buttons()[0].textContent).toBe('97% left')
  })

  it('retries the first failure and only revalidates expired data while visible', async () => {
    const retry = deferred<ProviderQuotaListResult>()
    list.mockRejectedValueOnce(new Error('offline')).mockReturnValueOnce(retry.promise)
      .mockResolvedValueOnce(response({ ...quota('p', 'a', 30), status: 'error', stale: true }))
    await show(source())
    expect(buttons()[0].textContent).toBe('Could not load quota')
    await show(undefined)
    await show(source())
    expect(list).toHaveBeenCalledTimes(1)
    await act(async () => buttons()[0].click())
    await act(async () => retry.resolve(response(quota('p', 'a', 30))))
    visibility('hidden')
    await act(async () => vi.advanceTimersByTime(QUOTA_FRESH_MS + 1))
    expect(list).toHaveBeenCalledTimes(2)
    visibility('visible')
    await act(async () => document.dispatchEvent(new Event('visibilitychange')))
    expect(list).toHaveBeenCalledTimes(3)
    expect(buttons()[0].textContent).toBe('70% left')
    expect(buttons()[0].title).toBe('Last known quota')
    expect(buttons()[0].dataset.stale).toBe('true')
    expect(buttons()[0].dataset.failed).toBe('true')
  })

  it('shares the existing subscription request and never borrows windows after identity changes', async () => {
    const pending = deferred<{ entry: ProviderQuotaEntry; refreshedAt: string; scopeKey: string }>()
    const request = { harnessId: 'codex', credentialMode: 'native-login' }
    subscription.mockReturnValueOnce(pending.promise).mockResolvedValueOnce({
      entry: { ...quota('p', 'new', 9), status: 'error', metrics: [] }, refreshedAt: response().refreshedAt, scopeKey: 'new'
    })
    const existing = readComposerSubscriptionQuota(request)
    await show({ kind: 'subscription', request }, { kind: 'subscription', request })
    expect(subscription).toHaveBeenCalledExactlyOnceWith(request)
    await act(async () => {
      pending.resolve({ entry: quota('p', 'old', 17), refreshedAt: response().refreshedAt, scopeKey: 'old' })
      await existing
    })
    expect(buttons().map((button) => button.textContent)).toEqual(['83% left', '83% left'])
    await act(async () => buttons()[0].click())
    expect(subscription).toHaveBeenLastCalledWith({ ...request, forceRefresh: true })
    expect(buttons()[0].textContent).toBe('Could not load quota')
    expect(buttons()[0].dataset.failed).toBe('true')
    expect(buttons()[0].dataset.stale).toBe('false')
    expect(list).not.toHaveBeenCalled()
  })
})
