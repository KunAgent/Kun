import { describe, expect, it, vi } from 'vitest'
import { ProviderQuotaService, QUOTA_CACHE_TTL_MS } from './provider-quota-service.js'
import type { ProviderQuotaProbeProfile } from './provider-subscription-quota.js'

const profile = (
  overrides: Partial<ProviderQuotaProbeProfile> = {}
): ProviderQuotaProbeProfile => ({
  id: 'deepseek',
  name: 'DeepSeek',
  presetId: 'deepseek',
  kind: 'http',
  baseUrl: 'https://api.deepseek.com',
  apiKey: 'quota-secret',
  ...overrides
})

const deepseekBalance = (balance: string) =>
  Response.json({
    is_available: true,
    balance_infos: [{
      currency: 'CNY',
      total_balance: balance,
      granted_balance: '0',
      topped_up_balance: balance
    }]
  })

describe('ProviderQuotaService cache', () => {
  it('previews completed observations while another probe and local costs are pending, without extra probes', async () => {
    let clock = 1_000_000
    let current = profile()
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    const fetcher = vi.fn(async () => deepseekBalance('40'))
      .mockImplementationOnce(async () => deepseekBalance('20'))
      .mockImplementationOnce(async () => { await gate; return deepseekBalance('30') })
    const loadLocalCosts = vi.fn(async () => { await gate; return {} })
    const service = new ProviderQuotaService({
      loadSource: async () => ({ profiles: [current, profile({ id: 'slow' })] }),
      fetcher, loadLocalCosts, now: () => clock
    })
    const preview = () => service.list({ cachedOnly: true })
    expect((await preview()).entries).toEqual([])
    const full = service.list()
    try {
      await vi.waitFor(async () => expect((await preview()).entries.map(entry => entry.providerId)).toEqual(['deepseek']))
      current = profile({ apiKey: 'another-account' })
      expect((await preview()).entries).toEqual([])
      expect(fetcher).toHaveBeenCalledTimes(2)
      expect(loadLocalCosts).toHaveBeenCalledTimes(1)
    } finally { release() }
    expect((await full).entries).toHaveLength(2)
    clock += QUOTA_CACHE_TTL_MS
    expect((await preview()).entries).toEqual([])
  })

  it('reuses a cached entry inside the TTL instead of re-probing', async () => {
    let clock = 1_000_000
    const fetcher = vi.fn(async () => deepseekBalance('40'))
    const service = new ProviderQuotaService({
      loadSource: async () => ({ profiles: [profile()] }),
      fetcher: fetcher as never,
      now: () => clock
    })
    const first = await service.list()
    clock += QUOTA_CACHE_TTL_MS - 1
    const second = await service.list()
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(second.entries[0]).toEqual(first.entries[0])
  })

  it('re-probes after the TTL expires and forceRefresh skips the cache', async () => {
    let clock = 1_000_000
    const fetcher = vi.fn(async () => deepseekBalance('40'))
    const service = new ProviderQuotaService({
      loadSource: async () => ({ profiles: [profile()] }),
      fetcher: fetcher as never,
      now: () => clock
    })
    await service.list()
    clock += QUOTA_CACHE_TTL_MS + 1
    await service.list()
    expect(fetcher).toHaveBeenCalledTimes(2)
    await service.list({ forceRefresh: true })
    expect(fetcher).toHaveBeenCalledTimes(3)
  })

  it('probes only the providerIds requested by the route refresh', async () => {
    const fetcher = vi.fn(async () => deepseekBalance('40'))
    const service = new ProviderQuotaService({
      loadSource: async () => ({
        profiles: [
          profile(),
          profile({
            id: 'openrouter',
            name: 'OpenRouter',
            presetId: 'openrouter',
            baseUrl: 'https://openrouter.ai/api/v1'
          })
        ]
      }),
      fetcher: fetcher as never
    })
    const result = await service.list({ providerIds: ['deepseek'] })
    expect(result.entries.map((entry) => entry.providerId)).toEqual(['deepseek'])
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('skips local cost aggregation for routing refreshes', async () => {
    const loadLocalCosts = vi.fn(async () => ({}))
    const service = new ProviderQuotaService({
      loadSource: async () => ({ profiles: [profile()] }),
      fetcher: vi.fn(async () => deepseekBalance('40')) as never,
      loadLocalCosts
    })
    await service.list({ providerIds: ['deepseek'], includeLocalCosts: false })
    expect(loadLocalCosts).not.toHaveBeenCalled()
    await service.list({ forceRefresh: true })
    expect(loadLocalCosts).toHaveBeenCalledTimes(1)
  })

  it('exposes transient failure with the original metrics and expires them during retry backoff', async () => {
    let clock = 1_000_000
    let fail = false
    const fetcher = vi.fn(async () =>
      fail ? new Response('down', { status: 503 }) : deepseekBalance('40')
    )
    const service = new ProviderQuotaService({
      loadSource: async () => ({ profiles: [profile()] }),
      fetcher: fetcher as never,
      now: () => clock,
      nowIso: () => new Date(clock).toISOString()
    })
    const first = await service.list()
    expect(first.entries[0]?.status).toBe('available')
    clock += QUOTA_CACHE_TTL_MS + 1
    fail = true
    const second = await service.list()
    expect(second.entries[0]).toMatchObject({ status: 'error', stale: true,
      metrics: first.entries[0].metrics, updatedAt: first.entries[0].updatedAt })
    expect((await service.list()).entries[0]).toEqual(second.entries[0])
    expect(fetcher).toHaveBeenCalledTimes(2)

    clock = 1_000_000 + 15 * 60_000 - 1
    expect((await service.list()).entries[0].stale).toBe(true)
    clock++
    const expired = (await service.list()).entries[0]
    expect(expired).toMatchObject({ status: 'error', metrics: [] })
    expect(expired.stale).toBeUndefined()
    expect(fetcher).toHaveBeenCalledTimes(3)
  })

  it('does not carry quota across a credential change or authorization failure', async () => {
    let current = profile()
    const fetcher = vi.fn(async () => deepseekBalance('40'))
    const service = new ProviderQuotaService({ loadSource: async () => ({ profiles: [current] }), fetcher })
    await service.list()
    fetcher.mockResolvedValueOnce(new Response(null, { status: 401 }))
    expect((await service.list({ forceRefresh: true })).entries[0]).toMatchObject({ status: 'error', metrics: [] })
    await service.list({ forceRefresh: true })
    current = profile({ apiKey: 'other-login' })
    fetcher.mockResolvedValueOnce(new Response(null, { status: 503 }))
    const result = await service.list({ providerId: current.id })
    expect(result.entries[0]).toMatchObject({ status: 'error', metrics: [] })
    expect(result.entries[0].stale).toBeUndefined()
  })

  it('discards a probe that finishes after a different login has been observed', async () => {
    let current = profile()
    let complete!: (response: Response) => void
    const fetcher = vi.fn(async () => deepseekBalance('80'))
      .mockImplementationOnce(() => new Promise<Response>((resolve) => { complete = resolve }))
    const service = new ProviderQuotaService({ loadSource: async () => ({ profiles: [current] }), fetcher })
    const first = service.list()
    await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1))
    current = profile({ apiKey: 'other-login' })
    try {
      expect((await service.list({ providerId: current.id })).entries[0].status).toBe('available')
    } finally {
      complete(deepseekBalance('40'))
    }
    expect((await first).entries[0]).toMatchObject({ status: 'error', metrics: [] })
    expect(fetcher).toHaveBeenCalledTimes(2)
  })

  it('does not fall back to old metrics when a subscription credential is resolved outside the profile', async () => {
    const current = profile({ id: 'codex', presetId: 'codex', baseUrl: 'https://chatgpt.com/backend-api/codex', apiKey: '' })
    const fetcher = vi.fn(async () => Response.json({ rate_limit: { primary_window: { used_percent: 10 } } }))
    const resolveCodexCredential = vi.fn(async () => ({ accessToken: 'first-login' }))
    const service = new ProviderQuotaService({ loadSource: async () => ({ profiles: [current] }), fetcher,
      subscriptionRuntime: { resolveCodexCredential } })
    expect((await service.list()).entries[0]).toMatchObject({ status: 'available', metrics: [{ usedPercent: 10 }] })
    resolveCodexCredential.mockResolvedValueOnce({ accessToken: 'second-login' })
    fetcher.mockResolvedValueOnce(new Response(null, { status: 503 }))
    expect((await service.list({ providerId: current.id })).entries[0]).toMatchObject({ status: 'error', metrics: [] })
  })

  it('reprobes when a usage window resets and does not retain the expired metric', async () => {
    let clock = 1_900_000_000_000
    const current = profile({ id: 'codex', presetId: 'codex', baseUrl: 'https://chatgpt.com/backend-api/codex' })
    const fetcher = vi.fn(async () => Response.json({ rate_limit: { primary_window: {
      used_percent: 100, reset_at: 1_900_000_001
    } } }))
    const service = new ProviderQuotaService({ loadSource: async () => ({ profiles: [current] }), fetcher,
      now: () => clock, nowIso: () => new Date(clock).toISOString() })
    expect((await service.list()).entries[0].metrics).toHaveLength(1)
    clock += 1000
    fetcher.mockResolvedValueOnce(new Response(null, { status: 503 }))
    expect((await service.list()).entries[0]).toMatchObject({ status: 'error', metrics: [] })
    expect(fetcher).toHaveBeenCalledTimes(2)
  })

  it('limits simultaneous probes across separate targeted calls', async () => {
    const profiles = Array.from({ length: 6 }, (_, index) => profile({ id: `provider-${index}` }))
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    const fetcher = vi.fn(async () => { await gate; return deepseekBalance('40') })
    const service = new ProviderQuotaService({ loadSource: async () => ({ profiles }), fetcher })
    const requests = profiles.map(({ id }) => service.list({ providerId: id }))
    try {
      await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(4))
    } finally {
      release()
      await Promise.all(requests)
    }
    expect(fetcher).toHaveBeenCalledTimes(6)
  })

  it('shares one in-flight probe across concurrent targeted and full lists', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const fetcher = vi.fn(async () => {
      await gate
      return deepseekBalance('40')
    })
    const service = new ProviderQuotaService({
      loadSource: async () => ({ profiles: [profile()] }),
      fetcher: fetcher as never
    })
    const full = service.list()
    const targeted = service.list({ providerId: 'deepseek', forceRefresh: true })
    await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1)).finally(release)
    const [a, b] = await Promise.all([full, targeted])
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(a.entries[0]).toEqual(b.entries[0])
  })
})
