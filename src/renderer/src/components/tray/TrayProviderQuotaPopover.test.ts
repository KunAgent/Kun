import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProviderQuotaListResult } from '@shared/provider-quota'
import type { KunTrayProviderQuotaApi } from '@shared/tray-provider-quota'
import i18n from '../../i18n'
import { readStylesheetBundle } from '../../testing/stylesheet-bundle'
import { TrayProviderQuotaPopover } from './TrayProviderQuotaPopover'

const result: ProviderQuotaListResult = {
  refreshedAt: '2026-07-28T02:30:00.000Z',
  entries: [
    {
      providerId: 'codex',
      providerName: 'Codex',
      status: 'available',
      source: 'ChatGPT Codex usage API',
      dashboardUrl: 'https://chatgpt.com/codex/settings/usage',
      metrics: [{
        id: 'weekly',
        label: 'Weekly',
        unit: 'requests',
        used: 23,
        limit: 100,
        remaining: 77,
        usedPercent: 23,
        resetsAt: '2026-08-03T00:00:00.000Z'
      }],
      localCost: {
        kind: 'reference_api_estimate',
        currency: 'USD',
        today: { requests: 2, totalTokens: 1_500, amount: 0.025, coverage: 'complete' },
        last30Days: { requests: 7, totalTokens: 9_000, amount: 0.12, coverage: 'partial' },
        updatedAt: '2026-07-28T02:30:00.000Z'
      }
    },
    {
      providerId: 'claude-subscription',
      providerName: 'Claude subscription',
      status: 'unsupported',
      metrics: [],
      message: 'No supported endpoint'
    }
  ]
}

function createApi(overrides: Partial<KunTrayProviderQuotaApi> = {}): KunTrayProviderQuotaApi {
  return {
    list: vi.fn(async () => result),
    context: vi.fn(async () => ({
      locale: 'en' as const,
      colorMode: 'light' as const,
      platform: 'win32' as const,
      darkUiColors: { background: '#181818', border: '#272727', panel: '#2c2c2c' }
    })),
    action: vi.fn(async () => undefined),
    openExternal: vi.fn(async () => undefined),
    onRefresh: vi.fn(() => () => undefined),
    ...overrides
  }
}

function contrastRatio(foreground: string, background: string): number {
  const luminance = (hex: string): number => {
    const channels = hex.match(/[a-f\d]{2}/gi)?.map((channel) => {
      const value = Number.parseInt(channel, 16) / 255
      return value <= 0.04045
        ? value / 12.92
        : ((value + 0.055) / 1.055) ** 2.4
    }) ?? []
    const [red = 0, green = 0, blue = 0] = channels
    return 0.2126 * red + 0.7152 * green + 0.0722 * blue
  }
  const foregroundLuminance = luminance(foreground)
  const backgroundLuminance = luminance(background)
  return (Math.max(foregroundLuminance, backgroundLuminance) + 0.05) /
    (Math.min(foregroundLuminance, backgroundLuminance) + 0.05)
}

describe('TrayProviderQuotaPopover', () => {
  let keydown: ((event: KeyboardEvent) => void) | undefined

  beforeAll(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  })

  afterAll(() => {
    delete (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT
  })

  beforeEach(async () => {
    await i18n.changeLanguage('en')
    keydown = undefined
    vi.stubGlobal('document', {
      documentElement: {
        lang: 'en',
        dataset: {},
        style: { setProperty: vi.fn() }
      }
    })
    const store = new Map<string, string>()
    vi.stubGlobal('window', {
      addEventListener: vi.fn((name: string, handler: (event: KeyboardEvent) => void) => {
        if (name === 'keydown') keydown = handler
      }),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
      setInterval: vi.fn(() => 1),
      clearInterval: vi.fn(),
      localStorage: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => store.set(key, value)
      }
    })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.clearAllMocks()
  })

  it('lists every provider on one page with subscriptions as bars', async () => {
    const api = createApi()
    let renderer!: ReactTestRenderer
    await act(async () => {
      renderer = create(createElement(TrayProviderQuotaPopover, { api }))
    })

    expect(renderer.root.findAllByProps({ role: 'tab' })).toHaveLength(0)
    expect((document.documentElement.dataset as Record<string, string>).platform).toBe('win32')
    expect(renderer.root.findByType('main').props['data-context-ready']).toBe('true')
    const figure = renderer.root
      .findByProps({ className: 'kq-meter', 'data-quota-metric': 'weekly' })
      .findByProps({ className: 'kq-meter-value' })
    expect(figure.props.title).toContain('77 / 100 requests')
    expect(figure.children).toEqual(['77%'])
    expect(renderer.root.findByProps({ role: 'progressbar' }).props['aria-valuenow']).toBe(77)
    const html = JSON.stringify(renderer.toJSON())
    expect(html).toContain('Remaining')
    expect(html).toContain('API reference: today ≈$0.0250')
    expect(html).toContain('1 more without a quota to read: Claude subscription')
    expect(renderer.root.findAllByProps({ 'data-provider-icon': 'codex' }).length).toBeGreaterThan(0)

    const cost = renderer.root.findByProps({ className: 'kq-summary-cost' })
    expect(cost.props['aria-expanded']).toBe(false)
    await act(async () => cost.props.onClick())
    expect(cost.props['aria-expanded']).toBe(true)
    await act(async () => figure.props.onClick())
    expect(figure.children).toEqual(['23%'])
    expect(figure.props.title).toContain('23 / 100 requests')
    expect(renderer.root.findByProps({ role: 'progressbar' }).props['aria-valuenow']).toBe(23)

    await act(async () => renderer.root.findByProps({ 'aria-label': 'Open Codex dashboard' }).props.onClick())
    expect(api.openExternal).toHaveBeenCalledWith('https://chatgpt.com/codex/settings/usage')
    await act(async () => renderer.unmount())
  })

  it('aligns grouped windows, low allowances, counts and money without inventing reset times', async () => {
    const data: ProviderQuotaListResult = {
      refreshedAt: new Date().toISOString(),
      entries: [{
        providerId: 'ag', providerName: 'Antigravity', summary: 'AI Ultra', status: 'available',
        metrics: [
          { id: 'gemini-5h', label: 'Gemini Models · 5h limit', unit: 'percent', usedPercent: 98,
            resetsAt: new Date(Date.now() + 4_080_000).toISOString() },
          { id: 'weekly', label: 'Claude and GPT models · Weekly limit', unit: 'percent', usedPercent: 80 },
          { id: 'premium', label: 'Premium', unit: 'requests', remaining: 50, limit: 100 }
        ]
      }, {
        providerId: 'deepseek', providerName: 'DeepSeek', status: 'available',
        metrics: [{ id: 'balance', label: 'Balance', unit: 'CNY', remaining: 36.73 }]
      }]
    }
    const api = createApi({ list: vi.fn(async () => data) })
    let renderer!: ReactTestRenderer
    await act(async () => { renderer = create(createElement(TrayProviderQuotaPopover, { api })) })
    const rows = renderer.root.findAllByProps({ className: 'kq-meter' })
    expect(rows.map((row) => row.props['data-severity'])).toEqual(['danger', 'warn', 'ok'])
    expect(rows.map((row) => row.findByProps({ className: 'kq-fill' }).props.style.width))
      .toEqual(['2%', '20%', '50%'])
    expect(rows.map((row) => row.findByProps({ className: 'kq-summary-reset' }).children[0]))
      .toEqual(['1h 8m', '—', '50 / 100'])
    expect(rows[0].findByProps({ role: 'progressbar' }).props['aria-label']).toBe('Gemini · 5h')
    expect(rows[1].findByProps({ role: 'progressbar' }).props['aria-label']).toBe('Claude/GPT · 7d')
    expect(JSON.stringify(renderer.toJSON())).toContain('AI Ultra')
    const balance = renderer.root.findByProps({ className: 'kq-summary-balance' })
    expect(balance.findByType('strong').children).toEqual(['¥36.73'])
    await act(async () => renderer.unmount())
  })

  it('applies the macOS dark appearance before revealing the popover', async () => {
    const api = createApi({
      context: vi.fn(async () => ({
        locale: 'zh' as const,
        colorMode: 'dark' as const,
        platform: 'darwin' as const,
        darkUiColors: { background: '#101010', border: '#202020', panel: '#303030' }
      }))
    })
    let renderer!: ReactTestRenderer
    await act(async () => {
      renderer = create(createElement(TrayProviderQuotaPopover, { api }))
    })

    expect(document.documentElement.lang).toBe('zh')
    expect(document.documentElement.dataset).toMatchObject({
      theme: 'dark',
      platform: 'darwin'
    })
    expect(document.documentElement.style.setProperty).toHaveBeenCalledWith(
      '--kun-dark-ui-background',
      '#101010'
    )
    await vi.waitFor(() => {
      expect(renderer.root.findByType('main').props['data-context-ready']).toBe('true')
    })
    await act(async () => renderer.unmount())
  })

  it('refreshes tray source colors when the settings notification fires', async () => {
    let publishRefresh: (() => void) | undefined
    const context = vi.fn()
      .mockResolvedValueOnce({
        locale: 'en' as const,
        colorMode: 'dark' as const,
        platform: 'win32' as const,
        darkUiColors: { background: '#101010', border: '#202020', panel: '#303030' }
      })
      .mockResolvedValueOnce({
        locale: 'en' as const,
        colorMode: 'dark' as const,
        platform: 'win32' as const,
        darkUiColors: { background: '#111111', border: '#222222', panel: '#333333' }
      })
    const api = createApi({
      context,
      onRefresh: vi.fn((handler) => {
        publishRefresh = handler
        return () => undefined
      })
    })
    let renderer!: ReactTestRenderer
    await act(async () => {
      renderer = create(createElement(TrayProviderQuotaPopover, { api }))
    })
    await act(async () => publishRefresh?.())

    expect(context).toHaveBeenCalledTimes(2)
    expect(document.documentElement.style.setProperty).toHaveBeenLastCalledWith(
      '--kun-dark-ui-panel',
      '#333333'
    )
    await act(async () => renderer.unmount())
  })

  it('retains the last quota data when a refresh fails', async () => {
    let publishRefresh: (() => void) | undefined
    const list = vi.fn()
      .mockResolvedValueOnce(result)
      .mockRejectedValueOnce(new Error('provider offline'))
    const api = createApi({
      list,
      onRefresh: vi.fn((handler) => {
        publishRefresh = handler
        return () => undefined
      })
    })
    let renderer!: ReactTestRenderer
    await act(async () => {
      renderer = create(createElement(TrayProviderQuotaPopover, { api }))
    })
    await act(async () => publishRefresh?.())

    const html = JSON.stringify(renderer.toJSON())
    expect(html).toContain('provider offline')
    expect(renderer.root.findAllByProps({ className: 'kq-meter' })).toHaveLength(1)
    await act(async () => renderer.unmount())
  })

  it('dispatches close on Escape and new-chat from the fixed action footer', async () => {
    const api = createApi()
    let renderer!: ReactTestRenderer
    await act(async () => {
      renderer = create(createElement(TrayProviderQuotaPopover, { api }))
    })

    const footer = renderer.root.findByType('footer')
    await act(async () => footer.findByProps({ className: 'tray-icon-button' }).props.onClick())
    expect(api.list).toHaveBeenCalledTimes(2)
    await act(async () => footer.findAllByType('button')[0].props.onClick())
    expect(api.action).toHaveBeenCalledWith('open-app')
    await act(async () => keydown?.({ key: 'Escape' } as KeyboardEvent))
    const newChat = renderer.root.findAllByType('button').find(
      (button) => button.children.includes('New chat')
    )
    expect(newChat).toBeDefined()
    await act(async () => newChat!.props.onClick())

    expect(api.action).toHaveBeenCalledWith('close')
    expect(api.action).toHaveBeenCalledWith('new-chat')
    await act(async () => renderer.unmount())
  })

  it('keeps the quota list independently scrollable above a fixed footer', async () => {
    const css = await readStylesheetBundle(new URL('../../styles/tray-provider-quota.css', import.meta.url))

    expect(css).toMatch(/\.tray-quota-content \{[\s\S]*min-height: 0;[\s\S]*overflow-y: auto/)
    expect(css).toMatch(/\.tray-quota-content::-webkit-scrollbar \{[\s\S]*width: 8px/)
    expect(css).toMatch(/\.tray-quota-footer \{[\s\S]*flex: none/)
    expect(css).toMatch(/\.tray-quota-popover \{[\s\S]*--kq-text: var\(--tray-text\)/)
    expect(css).toContain(':root[data-platform="win32"] .tray-quota-popover')
    expect(css).toContain('@media (forced-colors: active)')
  })

  it('uses the shared neutral visual language without glass or undersized copy', async () => {
    const css = await readStylesheetBundle(new URL('../../styles/tray-provider-quota.css', import.meta.url))

    expect(css).toContain('--tray-bg: #fcfbf8')
    expect(css).toContain('--tray-panel: #f1f0ec')
    expect(css).toContain('--tray-progress: #678d91')
    expect(css).toContain('--tray-bg: var(--kun-dark-ui-background, #212326)')
    expect(css).toContain('--tray-panel: var(--kun-dark-ui-panel, #2e3034)')
    expect(css).toContain('--tray-border: var(--kun-dark-ui-border, #393c40)')
    expect(css).toContain('--tray-progress: #89babd')
    expect(css).toContain('--tray-radius-control: 8px')
    expect(css).toContain('--tray-radius-card: 11px')
    expect(css).toMatch(/\.kq-summary-columns,\s*\.kq-summary-rows \.kq-meter \{[^}]*grid-template-columns:/)
    expect(css).toMatch(/\.kq-summary-rows \.kq-track \{\s*height: 5px/)
    expect(css).toMatch(
      /\.tray-quota-footer button\.is-primary \{[\s\S]*background: var\(--tray-control\)/
    )
    expect(css).not.toContain('linear-gradient')
    expect(css).not.toContain('backdrop-filter')
    expect(css).not.toMatch(/font-size:\s*(?:8(?:\.5)?|9(?:\.5)?|10(?:\.5)?)px/)
    for (const color of ['#696b68', '#935907', '#ad4938']) {
      expect(contrastRatio(color, '#f1f0ec')).toBeGreaterThanOrEqual(4.5)
    }
    for (const color of ['#acafb3', '#f6bd72', '#ff9989']) {
      expect(contrastRatio(color, '#2e3034')).toBeGreaterThanOrEqual(4.5)
    }
  })
})
