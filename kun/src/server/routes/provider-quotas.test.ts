import { describe, expect, it, vi } from 'vitest'
import { ProviderQuotaService } from '../../services/provider-quota-service.js'
import { buildRouter } from './index.js'
import type { ServerRuntime } from './server-runtime.js'

describe('provider quota route', () => {
  it('requires runtime authentication and returns the shared quota snapshot', async () => {
    const list = vi.fn(async () => ({
      entries: [{
        providerId: 'deepseek',
        providerName: 'DeepSeek',
        status: 'available' as const,
        source: 'DeepSeek balance API',
        metrics: [{
          id: 'balance',
          label: 'Account balance',
          unit: 'CNY',
          remaining: 40.76
        }]
      }],
      refreshedAt: '2026-07-28T01:31:00.000Z'
    }))
    const router = buildRouter({
      runtimeToken: 'quota-token',
      insecure: false,
      providerQuotaService: { list }
    } as unknown as ServerRuntime)

    expect((await dispatch(router)).status).toBe(401)
    const response = await dispatch(router, { authorization: 'Bearer quota-token' })

    expect(response.status).toBe(200)
    expect(JSON.parse(response.body)).toMatchObject({
      entries: [{ providerId: 'deepseek', status: 'available' }]
    })
    expect(list).toHaveBeenCalledTimes(1)
  })

  it('filters by the exact decoded ID and skips costs for both a hit and a miss', async () => {
    const id = 'Work+A&region/日本'
    const fetcher = vi.fn(async () => Response.json({ is_available: true, balance_infos: [{ currency: 'USD', total_balance: '10' }] }))
    const loadLocalCosts = vi.fn(async () => ({}))
    const service = new ProviderQuotaService({
      loadSource: async () => ({ profiles: [id, id.toLowerCase()].map((providerId) => ({
        id: providerId, name: providerId, kind: 'http' as const, baseUrl: 'https://api.deepseek.com', apiKey: 'test'
      })) }), fetcher, loadLocalCosts
    })
    const router = buildRouter({ runtimeToken: 'quota-token', insecure: false, providerQuotaService: service } as unknown as ServerRuntime)
    const headers = { authorization: 'Bearer quota-token' }
    const target = new URLSearchParams({ providerId: id, refresh: '1' })
    const response = await dispatch(router, headers, `?${target}`)
    expect(response.status).toBe(200)
    expect(JSON.parse(response.body).entries.map((entry: { providerId: string }) => entry.providerId)).toEqual([id])
    expect(JSON.parse((await dispatch(router, headers, '?providerId=work')).body).entries).toEqual([])
    const preview = await dispatch(router, headers, '?cachedOnly=1')
    expect(JSON.parse(preview.body).entries).toMatchObject([{ providerId: id }])
    expect((await dispatch(router, headers, '?cachedOnly=1&refresh=1')).status).toBe(400)
    expect((await dispatch(router, headers, '?cachedOnly=1&providerId=work')).status).toBe(400)
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(loadLocalCosts).not.toHaveBeenCalled()
    expect(JSON.parse((await dispatch(router, headers)).body).entries).toHaveLength(2)
    expect(loadLocalCosts).toHaveBeenCalledTimes(1)
  })

  it.each(['providerId=', 'providerId=%20x', 'providerId=%00', 'providerId=x&providerId=y', `providerId=${'x'.repeat(129)}`])(
    'rejects malformed or ambiguous targets (%s) without probing', async (query) => {
      const list = vi.fn()
      const router = buildRouter({ runtimeToken: 'quota-token', insecure: false, providerQuotaService: { list } } as unknown as ServerRuntime)
      expect((await dispatch(router, { authorization: 'Bearer quota-token' }, `?${query}`)).status).toBe(400)
      expect(list).not.toHaveBeenCalled()
    }
  )

  it('reports an unavailable runtime service without exposing configuration', async () => {
    const router = buildRouter({
      runtimeToken: 'quota-token',
      insecure: false
    } as unknown as ServerRuntime)
    const response = await dispatch(router, { authorization: 'Bearer quota-token' })
    expect(response.status).toBe(503)
    expect(response.body).not.toContain('quota-token')
  })
})

async function dispatch(
  router: ReturnType<typeof buildRouter>,
  headers: Record<string, string> = {},
  query = ''
): Promise<{ status: number; body: string }> {
  const request = new Request(`http://127.0.0.1/v1/provider-quotas${query}`, { headers })
  const match = router.match('GET', new URL(request.url).pathname)
  if (!match) throw new Error('provider quota route not found')
  const result = await match.handler(request, { params: match.params })
  return result instanceof Response
    ? { status: result.status, body: await result.text() }
    : { status: result.status, body: result.body }
}
