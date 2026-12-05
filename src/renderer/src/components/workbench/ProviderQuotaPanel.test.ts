import { createElement } from 'react'
import { act, create as createRenderer, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProviderQuotaListResult } from '@shared/provider-quota'
import i18n from '../../i18n'
import { clearProviderQuotaListCache, providerQuotaListCache } from '../../hooks/provider-quota-list-cache'
import { QUOTA_FRESH_MS, QUOTA_MAX_STALE_MS } from '../../lib/quota-cache'
import { ProviderQuotaPanel, type ProviderQuotaPanelProps } from './ProviderQuotaPanel'

const NOW = Date.parse('2027-01-15T08:00:00.000Z')

const result: ProviderQuotaListResult = {
  refreshedAt: '2027-01-15T08:00:00.000Z',
  entries: [{
    providerId: 'codex',
    providerName: 'Codex',
    presetId: 'codex',
    status: 'available',
    summary: 'plus',
    dashboardUrl: 'https://chatgpt.com/codex/settings/usage',
    metrics: [{
      id: 'primary',
      label: '5h usage',
      unit: 'percent',
      usedPercent: 20,
      resetsAt: '2027-01-15T10:00:00.000Z',
      windowSeconds: 5 * 3_600
    }, {
      id: 'secondary',
      label: '7d usage',
      unit: 'percent',
      usedPercent: 125,
      resetsAt: '2027-01-20T08:00:00.000Z',
      windowSeconds: 7 * 86_400
    }]
  }, {
    providerId: 'deepseek-work',
    providerName: 'DeepSeek Work',
    status: 'available',
    dashboardUrl: 'https://platform.deepseek.com/usage',
    metrics: [{ id: 'balance', label: 'Balance', unit: 'CNY', remaining: 12.5 }]
  }, {
    providerId: 'custom',
    providerName: 'Custom provider',
    status: 'unsupported',
    metrics: []
  }, {
    providerId: 'needs-login',
    providerName: 'Needs login',
    status: 'missing_credentials',
    metrics: [],
    message: 'Sign in before refreshing quota.'
  }, {
    providerId: 'request-failed',
    providerName: 'Request failed',
    status: 'error',
    metrics: [],
    message: 'The provider rejected the quota request.',
    localCost: {
      kind: 'reference_api_estimate',
      currency: 'USD',
      today: { requests: 0, totalTokens: 0, amount: 0, coverage: 'complete' },
      last30Days: { requests: 3, totalTokens: 5_000, amount: 0.08, coverage: 'partial' },
      updatedAt: '2027-01-15T08:00:00.000Z'
    }
  }]
}

function stubWindow(listProviderQuotas: ReturnType<typeof vi.fn>, openExternal = vi.fn()) {
  const store = new Map<string, string>()
  vi.stubGlobal('window', {
    kunGui: { listProviderQuotas, openExternal },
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
  const viewDocument = Object.assign(new EventTarget(), { visibilityState: 'visible' as DocumentVisibilityState })
  vi.stubGlobal('document', viewDocument)
  return viewDocument
}

function text(renderer: ReactTestRenderer): string {
  return JSON.stringify(renderer.toJSON())
}

function deferredQuota(): {
  promise: Promise<ProviderQuotaListResult>
  resolve: (value: ProviderQuotaListResult) => void
  reject: (error: Error) => void
} {
  let resolve!: (value: ProviderQuotaListResult) => void
  let reject!: (error: Error) => void
  const promise = new Promise<ProviderQuotaListResult>((onResolve, onReject) => {
    resolve = onResolve
    reject = onReject
  })
  return { promise, resolve, reject }
}

describe('ProviderQuotaPanel', () => {
  beforeEach(async () => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    vi.setSystemTime(NOW)
    clearProviderQuotaListCache()
    await i18n.changeLanguage('en')
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('shows visible feedback through a slow first load, a failure, and a retry', async () => {
    await i18n.changeLanguage('zh')
    const first = deferredQuota()
    const retry = deferredQuota()
    const listProviderQuotas = vi.fn()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(retry.promise)
    const onStatusChange = vi.fn()
    stubWindow(listProviderQuotas)

    let renderer!: ReactTestRenderer
    await act(async () => {
      renderer = createRenderer(createElement<ProviderQuotaPanelProps>(ProviderQuotaPanel, { onStatusChange }))
    })
    expect(text(renderer)).toContain('正在加载额度…')
    expect(renderer.root.findAllByProps({ className: 'kq-card provider-quota-placeholder' })).toHaveLength(2)
    expect(renderer.root.findByProps({ role: 'status' })).toBeTruthy()
    expect(onStatusChange).toHaveBeenLastCalledWith({ loading: true })

    act(() => { vi.advanceTimersByTime(7_999) })
    expect(text(renderer)).not.toContain('仍在查询额度…')
    act(() => { vi.advanceTimersByTime(1) })
    expect(text(renderer)).toContain('仍在查询额度…')
    expect(renderer.root.findAllByProps({ role: 'alert' })).toHaveLength(0)

    await act(async () => first.reject(new Error('provider offline')))
    expect(text(renderer)).toContain('未能加载额度')
    expect(renderer.root.findAllByProps({ 'data-provider-quota-loading': true })).toHaveLength(0)
    expect(onStatusChange).toHaveBeenLastCalledWith({ loading: false })

    act(() => renderer.root.findByProps({ className: 'kq-chip-button provider-quota-retry' }).props.onClick())
    expect(listProviderQuotas).toHaveBeenLastCalledWith({ forceRefresh: true })
    expect(text(renderer)).toContain('正在加载额度…')
    expect(text(renderer)).not.toContain('仍在查询额度…')
    expect(onStatusChange).toHaveBeenLastCalledWith({ loading: true })

    await act(async () => retry.resolve(result))
    expect(renderer.root.findAllByProps({ 'data-provider-quota-loading': true })).toHaveLength(0)
    expect(renderer.root.findAllByProps({ role: 'progressbar' })).toHaveLength(2)
    expect(onStatusChange).toHaveBeenLastCalledWith({ loading: false, refreshedAt: result.refreshedAt })
    act(() => renderer.unmount())
  })

  it('lays allowances, balances, problems and unsupported providers out as sections', async () => {
    const listProviderQuotas = vi.fn(async () => result)
    const openExternal = vi.fn()
    stubWindow(listProviderQuotas, openExternal)

    let renderer!: ReactTestRenderer
    await act(async () => {
      renderer = createRenderer(createElement(ProviderQuotaPanel))
    })

    expect(listProviderQuotas).toHaveBeenCalledWith(undefined)
    const scroller = renderer.root.findByProps({ 'data-provider-quota-scroller': true })
    const stopPropagation = vi.fn()
    scroller.props.onWheel({ stopPropagation })
    expect(stopPropagation).toHaveBeenCalledTimes(1)

    // Every window is visible at once, no card to expand first.
    const meters = renderer.root.findAllByProps({ role: 'progressbar' })
    expect(meters).toHaveLength(2)
    expect(meters.map((meter) => meter.props['aria-valuenow'])).toEqual([20, 100])
    expect(renderer.root.findByProps({ 'data-quota-metric': 'secondary', className: 'kq-meter' })
      .props['data-severity']).toBe('danger')
    const html = text(renderer)
    expect(html).toContain('5-hour')
    expect(html).toContain('7-day')
    expect(html).toContain('Plus')
    expect(html).toContain('20% used')
    expect(html).toContain('in 2 hr.')

    expect(renderer.root.findByProps({ className: 'kq-balance', 'data-quota-provider': 'deepseek-work' }))
      .toBeTruthy()
    expect(html).toContain('¥12.50')

    const problems = renderer.root.findAllByProps({ className: 'kq-problem' })
    expect(problems.map((row) => row.props['data-quota-provider'])).toEqual(['needs-login', 'request-failed'])
    expect(html).toContain('Sign in before refreshing quota.')
    expect(renderer.root.findByProps({ 'data-provider-local-cost': true })).toBeTruthy()

    expect(renderer.root.findByProps({ 'data-quota-unsupported': true })).toBeTruthy()
    expect(html).toContain('Custom provider')

    act(() => renderer.root.findByProps({ 'aria-label': 'Open Codex dashboard' }).props.onClick())
    expect(openExternal).toHaveBeenCalledWith('https://chatgpt.com/codex/settings/usage')
    act(() => renderer.unmount())
  })

  it('turns every meter between used and left from one toggle', async () => {
    stubWindow(vi.fn(async () => result))
    let renderer!: ReactTestRenderer
    await act(async () => {
      renderer = createRenderer(createElement(ProviderQuotaPanel))
    })

    act(() => renderer.root.findByProps({ 'data-quota-mode': 'left' }).props.onClick())
    const meters = renderer.root.findAllByProps({ role: 'progressbar' })
    expect(meters.map((meter) => meter.props['aria-valuenow'])).toEqual([80, 0])
    expect(text(renderer)).toContain('80% left')
    expect(window.localStorage.getItem('kun.quota.displayMode')).toBe('left')

    // A click on a meter's figure turns them back.
    act(() => renderer.root.findAllByProps({ className: 'kq-meter-value' })[0]!.props.onClick())
    expect(renderer.root.findAllByProps({ role: 'progressbar' })[0]!.props['aria-valuenow']).toBe(20)
    act(() => renderer.unmount())
  })

  it('shows the Antigravity quota guide with a single official help action', async () => {
    await i18n.changeLanguage('zh')
    const guideUrl = 'https://antigravity.google/docs/cli/commands/usage'
    const openExternal = vi.fn()
    stubWindow(vi.fn(async () => ({ ...result, entries: [{
      providerId: 'native:antigravity',
      providerName: 'Antigravity',
      presetId: 'gemini-subscription',
      status: 'unsupported',
      dashboardUrl: guideUrl,
      metrics: []
    }] })), openExternal)

    let renderer!: ReactTestRenderer
    await act(async () => {
      renderer = createRenderer(createElement(ProviderQuotaPanel))
    })

    const row = renderer.root.findByProps({ 'data-quota-provider': 'native:antigravity' })
    expect(text(renderer)).toContain('在官方 CLI 中输入 /usage')
    expect(row.findAllByProps({ className: 'kq-problem-status' })).toHaveLength(0)
    expect(row.findAllByType('button')).toHaveLength(1)
    const guide = row.findByType('button')
    expect(guide.children).toContain('查看方法')
    act(() => guide.props.onClick())
    expect(openExternal).toHaveBeenCalledWith(guideUrl)
    act(() => renderer.unmount())
  })

  it('retries a failed provider by asking the vendors again', async () => {
    const listProviderQuotas = vi.fn(async () => result)
    stubWindow(listProviderQuotas)
    let renderer!: ReactTestRenderer
    await act(async () => {
      renderer = createRenderer(createElement(ProviderQuotaPanel))
    })

    await act(async () => renderer.root.findByProps({ 'aria-label': 'Retry Request failed' }).props.onClick())
    expect(listProviderQuotas).toHaveBeenLastCalledWith({ forceRefresh: true })
    act(() => renderer.unmount())
  })

  it('keeps the last allowances on screen when a refresh fails', async () => {
    const listProviderQuotas = vi.fn()
      .mockResolvedValueOnce(result)
      .mockRejectedValueOnce(new Error('provider offline'))
    stubWindow(listProviderQuotas)
    let renderer!: ReactTestRenderer
    await act(async () => {
      renderer = createRenderer(createElement<ProviderQuotaPanelProps>(ProviderQuotaPanel, { refreshKey: 0 }))
    })
    await act(async () => renderer.update(createElement<ProviderQuotaPanelProps>(ProviderQuotaPanel, { refreshKey: 1 })))

    expect(listProviderQuotas).toHaveBeenLastCalledWith({ forceRefresh: true })
    expect(text(renderer)).toContain('Refresh failed; showing the last data read')
    expect(renderer.root.findAllByProps({ role: 'progressbar' })).toHaveLength(2)
    act(() => renderer.unmount())
  })

  it('offers adding a provider when nothing reports an allowance', async () => {
    stubWindow(vi.fn(async () => ({ refreshedAt: result.refreshedAt, entries: [] })))
    let renderer!: ReactTestRenderer
    await act(async () => {
      renderer = createRenderer(createElement(ProviderQuotaPanel))
    })

    const html = text(renderer)
    expect(html).toContain('No allowances to show yet')
    expect(html).toContain('Add a provider')
    act(() => renderer.unmount())
  })

  it('shows the held allowances at once on a later mount, without asking again while fresh', async () => {
    const listProviderQuotas = vi.fn(async () => result)
    stubWindow(listProviderQuotas)
    let renderer!: ReactTestRenderer
    await act(async () => {
      renderer = createRenderer(createElement(ProviderQuotaPanel))
    })
    act(() => renderer.unmount())
    expect(listProviderQuotas).toHaveBeenCalledTimes(1)

    // Reopening the panel paints from the cache on the very first render.
    act(() => {
      renderer = createRenderer(createElement(ProviderQuotaPanel))
    })
    expect(renderer.root.findAllByProps({ role: 'progressbar' })).toHaveLength(2)
    await act(async () => undefined)
    expect(listProviderQuotas).toHaveBeenCalledTimes(1)
    act(() => renderer.unmount())
  })

  it('re-reads quietly once the held allowances are stale, keeping them on screen meanwhile', async () => {
    let release!: (value: ProviderQuotaListResult) => void
    const listProviderQuotas = vi.fn()
      .mockResolvedValueOnce(result)
      .mockReturnValueOnce(new Promise<ProviderQuotaListResult>((resolve) => { release = resolve }))
    stubWindow(listProviderQuotas)
    let renderer!: ReactTestRenderer
    await act(async () => {
      renderer = createRenderer(createElement(ProviderQuotaPanel))
    })
    act(() => renderer.unmount())

    vi.setSystemTime(NOW + QUOTA_FRESH_MS + 1)
    const onStatusChange = vi.fn()
    await act(async () => {
      renderer = createRenderer(createElement<ProviderQuotaPanelProps>(ProviderQuotaPanel, { onStatusChange }))
    })
    expect(listProviderQuotas).toHaveBeenCalledTimes(2)
    expect(listProviderQuotas).toHaveBeenLastCalledWith(undefined)
    expect(renderer.root.findAllByProps({ role: 'progressbar' })).toHaveLength(2)
    expect(onStatusChange).not.toHaveBeenCalledWith(expect.objectContaining({ loading: true }))
    await act(async () => release({ ...result, refreshedAt: '2027-01-15T08:01:01.000Z' }))
    expect(onStatusChange).toHaveBeenLastCalledWith({ loading: false, refreshedAt: '2027-01-15T08:01:01.000Z' })
    act(() => renderer.unmount())
  })

  it('keeps a manual refresh pending when a superseded quiet read finishes', async () => {
    const quiet = deferredQuota()
    const manual = deferredQuota()
    const listProviderQuotas = vi.fn()
      .mockResolvedValueOnce(result)
      .mockReturnValueOnce(quiet.promise)
      .mockReturnValueOnce(manual.promise)
    const onStatusChange = vi.fn()
    stubWindow(listProviderQuotas)

    let renderer!: ReactTestRenderer
    await act(async () => {
      renderer = createRenderer(createElement<ProviderQuotaPanelProps>(ProviderQuotaPanel, { onStatusChange, refreshKey: 0 }))
    })
    await act(async () => providerQuotaListCache.markStale())
    await act(async () => renderer.update(createElement<ProviderQuotaPanelProps>(ProviderQuotaPanel, {
      onStatusChange, refreshKey: 1
    })))
    expect(listProviderQuotas.mock.calls).toEqual([[undefined], [undefined], [{ forceRefresh: true }]])

    await act(async () => quiet.reject(new Error('superseded')))
    expect(onStatusChange).toHaveBeenLastCalledWith({ loading: true, refreshing: true, refreshedAt: result.refreshedAt })
    expect(renderer.root.findAllByProps({ role: 'alert' })).toHaveLength(0)
    expect(renderer.root.findAllByProps({ role: 'progressbar' })).toHaveLength(2)

    const refreshedAt = '2027-01-15T08:01:00.000Z'
    await act(async () => manual.resolve({ ...result, refreshedAt }))
    expect(onStatusChange).toHaveBeenLastCalledWith({ loading: false, refreshedAt })
    act(() => renderer.unmount())
  })

  it('re-reads when another surface forced a refresh of the vendors', async () => {
    const listProviderQuotas = vi.fn(async () => result)
    stubWindow(listProviderQuotas)
    let renderer!: ReactTestRenderer
    await act(async () => {
      renderer = createRenderer(createElement(ProviderQuotaPanel))
    })
    expect(listProviderQuotas).toHaveBeenCalledTimes(1)

    await act(async () => providerQuotaListCache.markStale())
    expect(listProviderQuotas).toHaveBeenCalledTimes(2)
    expect(listProviderQuotas).toHaveBeenLastCalledWith(undefined)
    expect(renderer.root.findAllByProps({ role: 'progressbar' })).toHaveLength(2)
    act(() => renderer.unmount())
  })

  it('reloads a kept-mounted panel when reopening it after its cached data expired', async () => {
    const next = deferredQuota()
    const listProviderQuotas = vi.fn().mockResolvedValueOnce(result).mockReturnValueOnce(next.promise)
    stubWindow(listProviderQuotas)
    let renderer!: ReactTestRenderer
    await act(async () => {
      renderer = createRenderer(createElement<ProviderQuotaPanelProps>(ProviderQuotaPanel, { active: true }))
    })
    expect(renderer.root.findAllByProps({ role: 'progressbar' })).toHaveLength(2)

    act(() => renderer.update(createElement<ProviderQuotaPanelProps>(ProviderQuotaPanel, { active: false })))
    vi.setSystemTime(NOW + QUOTA_MAX_STALE_MS + 1)
    await act(async () => renderer.update(createElement<ProviderQuotaPanelProps>(ProviderQuotaPanel, { active: true })))

    expect(renderer.root.findAllByProps({ 'data-provider-quota-loading': true })).toHaveLength(1)
    expect(listProviderQuotas.mock.calls).toEqual([[undefined], [undefined]])
    await act(async () => next.resolve(result))
    expect(renderer.root.findAllByProps({ role: 'progressbar' })).toHaveLength(2)
    act(() => renderer.unmount())
  })

  it('revalidates when the window becomes visible again while keeping displayable data', async () => {
    const next = deferredQuota()
    const listProviderQuotas = vi.fn().mockResolvedValueOnce(result).mockReturnValueOnce(next.promise)
    const viewDocument = stubWindow(listProviderQuotas)
    let renderer!: ReactTestRenderer
    await act(async () => {
      renderer = createRenderer(createElement(ProviderQuotaPanel))
    })

    vi.setSystemTime(NOW + QUOTA_FRESH_MS + 1)
    viewDocument.visibilityState = 'hidden'
    await act(async () => { viewDocument.dispatchEvent(new Event('visibilitychange')) })
    expect(listProviderQuotas).toHaveBeenCalledTimes(1)

    viewDocument.visibilityState = 'visible'
    await act(async () => { viewDocument.dispatchEvent(new Event('visibilitychange')) })
    expect(listProviderQuotas.mock.calls).toEqual([[undefined], [undefined]])
    expect(renderer.root.findAllByProps({ role: 'progressbar' })).toHaveLength(2)
    expect(renderer.root.findAllByProps({ 'data-provider-quota-loading': true })).toHaveLength(0)
    await act(async () => next.resolve(result))
    act(() => renderer.unmount())
  })

  it('renders Antigravity Gemini Models and Claude and GPT models with Weekly/5h limits and circular progress rings', async () => {
    const antigravityResult: ProviderQuotaListResult = {
      refreshedAt: '2027-01-15T08:00:00.000Z',
      entries: [
        {
          providerId: 'native:antigravity',
          providerName: 'Antigravity',
          presetId: 'gemini-subscription',
          status: 'available',
          summary: 'Google AI Pro · user@gmail.com',
          metrics: [
            {
              id: 'gemini-weekly',
              label: 'Gemini Models · Weekly limit',
              unit: 'percent',
              usedPercent: 10,
              windowSeconds: 604_800,
              resetsAt: '2027-01-21T14:00:00.000Z'
            },
            {
              id: 'gemini-5h',
              label: 'Gemini Models · 5h limit',
              unit: 'percent',
              usedPercent: 2,
              windowSeconds: 18_000,
              resetsAt: '2027-01-15T12:25:00.000Z'
            },
            {
              id: '3p-weekly',
              label: 'Claude and GPT models · Weekly limit',
              unit: 'percent',
              usedPercent: 0,
              windowSeconds: 604_800
            },
            {
              id: '3p-5h',
              label: 'Claude and GPT models · 5h limit',
              unit: 'percent',
              usedPercent: 0,
              windowSeconds: 18_000
            }
          ]
        }
      ]
    }
    stubWindow(vi.fn(async () => antigravityResult))
    let renderer!: ReactTestRenderer
    await act(async () => {
      renderer = createRenderer(createElement(ProviderQuotaPanel))
    })

    const html = text(renderer)
    expect(html).toContain('Gemini Models')
    expect(html).toContain('Claude and GPT models')
    expect(html).toContain('Weekly limit')
    expect(html).toContain('5h limit')
    expect(html).toContain('Resets in 6d 6h')
    expect(html).toContain('Resets in 4h 25m')
    expect(html).toContain('90% left')
    expect(html).toContain('98% left')
    expect(html).toContain('100% left')
    expect(renderer.root.findAllByProps({ role: 'progressbar' })).toHaveLength(4)

    // Clicking a grouped row toggles immediately to 'used' on the very first click.
    const firstRowButton = renderer.root.findAllByProps({ className: 'kq-meter-value kq-grouped-row-value' })[0]!
    await act(async () => firstRowButton.props.onClick())
    expect(text(renderer)).toContain('10% used')
    expect(text(renderer)).toContain('2% used')
    act(() => renderer.unmount())
  })
})
