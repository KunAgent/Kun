import { describe, expect, it, vi } from 'vitest'
import { requestRuntimeProviderQuotas } from './runtime-provider-quota'

describe('requestRuntimeProviderQuotas', () => {
  it('uses the canonical Kun quota endpoint and validates its response', async () => {
    const runtimeRequest = vi.fn(async () => ({
      ok: true,
      status: 200,
      body: JSON.stringify({
        entries: [{
          providerId: 'grok-subscription',
          providerName: 'Grok',
          status: 'available',
          metrics: [{ id: 'credits', label: 'Credits usage', unit: 'percent', usedPercent: 12 }]
        }],
        refreshedAt: '2026-08-03T08:00:00.000Z'
      })
    }))

    await expect(requestRuntimeProviderQuotas(runtimeRequest)).resolves.toMatchObject({
      entries: [{ providerId: 'grok-subscription', status: 'available' }]
    })
    expect(runtimeRequest).toHaveBeenCalledWith('/v1/provider-quotas', 'GET')
  })

  it('preserves stale metrics and the original observation timestamp across the Runtime boundary', async () => {
    const entry = {
      providerId: 'deepseek', providerName: 'DeepSeek', status: 'error', stale: true,
      updatedAt: '2026-08-03T08:00:00.000Z',
      metrics: [{ id: 'balance', label: 'Balance', unit: 'USD', remaining: 10 }]
    }
    const snapshot = { entries: [entry], refreshedAt: '2026-08-03T08:05:00.000Z' }
    const request = vi.fn(async () => ({ ok: true, status: 200, body: JSON.stringify(snapshot) }))
    await expect(requestRuntimeProviderQuotas(request, false, 'deepseek')).resolves.toEqual(snapshot)
  })

  it('does not expose an arbitrary runtime error body', async () => {
    const runtimeRequest = vi.fn(async () => ({
      ok: false,
      status: 500,
      body: 'not-json secret upstream response'
    }))

    await expect(requestRuntimeProviderQuotas(runtimeRequest)).rejects.toThrow(
      'Kun returned malformed provider quota data.'
    )
  })
})
