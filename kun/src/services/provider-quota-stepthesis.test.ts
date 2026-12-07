import { describe, expect, it, vi } from 'vitest'
import { ProviderQuotaService, classifyProviderQuotaProbe } from './provider-quota-service.js'
import type { ProviderQuotaProbeProfile } from './provider-subscription-quota.js'

const key = 'synthetic-stepthesis-key'
const plan: ProviderQuotaProbeProfile = {
  id: 'stepthesis-2', presetId: 'stepthesis', name: 'StepThesis', kind: 'http',
  baseUrl: 'https://co.air-outer.com/v1', apiKey: key
}
const period = { cost_currency: 'EUR', period_key: 'fixture-period' }
const payload = (usage: object): Response => Response.json({ data: { usage_summary: { ...period, ...usage } } })

function setup(response: Response, profile = plan) {
  const fetcher = vi.fn(async (_url: string | URL, _init?: RequestInit) => response)
  const service = new ProviderQuotaService({ loadSource: async () => ({ profiles: [profile] }), fetcher })
  return { fetcher, entry: async () => (await service.list()).entries[0] }
}

describe('StepThesis quota', () => {
  it.each([[100, 25, 75], [100, 125, 0], [0, 0, 0]])('reports total %s, used %s and remaining %s', async (total, used, remaining) => {
    const { fetcher, entry } = setup(payload({ total, used }))
    const result = await entry()
    expect(result).toMatchObject({ status: 'available', providerId: 'stepthesis-2' })
    expect(result?.metrics[0]).toMatchObject({ limit: total, used, remaining, unit: 'EUR', label: expect.stringContaining('fixture-period') })
    expect(fetcher).toHaveBeenCalledOnce()
    expect(fetcher.mock.calls[0]?.[0]).toBe('https://co.air-outer.com/desk/v2/open/cost')
    expect(fetcher.mock.calls[0]?.[1]).toMatchObject({ method: 'GET', redirect: 'error', headers: { Authorization: `Bearer ${key}` } })
    expect(JSON.stringify(result)).not.toContain(key)
  })

  it('shows used and currency for unlimited plans, ignoring the total', async () => {
    const { entry } = setup(payload({ unlimited: true, used: '23.5', total: 0 }))
    expect(await entry()).toMatchObject({ status: 'available', summary: 'Unlimited' })
    expect((await entry())?.metrics).toEqual([{ id: 'stepthesis-usage', label: 'Used · fixture-period', used: 23.5, unit: 'EUR' }])
  })

  it.each([401, 403, 503, 302])('handles HTTP %s without leaking the body or following redirects', async (status) => {
    const { fetcher, entry } = setup(new Response(key, { status, headers: { Location: 'https://unrelated.example.test/' } }))
    const result = await entry()
    expect(result).toMatchObject({ status: 'error', metrics: [], message: expect.stringMatching(status === 401 || status === 403 ? /did not authorize/ : new RegExp(`HTTP ${status}`)) })
    expect(fetcher).toHaveBeenCalledOnce()
    expect(JSON.stringify(result)).not.toContain(key)
  })

  it('rejects malformed JSON and invalid usage data', async () => {
    await expect(setup(new Response('{')).entry()).resolves.toMatchObject({ status: 'error', message: expect.stringContaining('malformed') })
    for (const usage of [{ total: 'bad', used: 0 }, { total: 0 }, { used: 0, unlimited: true, cost_currency: '' }]) {
      await expect(setup(payload(usage)).entry()).resolves.toMatchObject({ status: 'error', message: expect.stringContaining('invalid quota') })
    }
  })

  it('does not probe without a credential or when the connection is pointed away from the plan', async () => {
    for (const [profile, status] of [[{ ...plan, apiKey: '' }, 'missing_credentials'], [{ ...plan, baseUrl: 'https://api.stepfun.com/v1' }, 'unsupported']] as const) {
      const { fetcher, entry } = setup(payload({ total: 1, used: 0 }), profile)
      await expect(entry()).resolves.toMatchObject({ status })
      expect(fetcher).not.toHaveBeenCalled()
    }
    expect(classifyProviderQuotaProbe({ ...plan, id: 'stepfun', presetId: 'stepfun', baseUrl: 'https://api.stepfun.com/v1' })?.kind).toBe('stepfun-cn')
    expect(classifyProviderQuotaProbe({ ...plan, id: 'other', presetId: undefined })).toBeNull()
  })
})
