import { afterEach, expect, it, vi } from 'vitest'
import { Router } from '../router.js'
import type { JsonResponse } from '../response.js'
import type { ServerRuntime } from './server-runtime.js'
import { registerHarnessRoutes } from './register-harness-routes.js'
import { probeAcpHandshake } from '../../harness/acp-handshake-probe.js'

// Stop at the process boundary; exercise the production probe route and definition builder.
vi.mock('../../harness/acp-handshake-probe.js', () => ({ probeAcpHandshake: vi.fn(async () => ({ ok: true })) }))

const fixture = { version: '1.0.0', agents: [{ id: 'demo', version: '1.0.0', name: 'Demo', description: 'test',
  license_url: 'https://example.invalid/license', distribution: { npx: { package: 'demo@1.0.0' } } }] }
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs() })

it('only allows local token-authenticated discovery and confirmed fixed-source preparation', async () => {
  for (const key of ['HTTPS_PROXY', 'HTTP_PROXY', 'https_proxy', 'http_proxy']) vi.stubEnv(key, '')
  const fetcher = vi.fn(async () => Response.json(fixture))
  vi.stubGlobal('fetch', fetcher)
  const router = new Router()
  registerHarnessRoutes(router, { runtimeToken: 'local', insecure: true, harnesses: {}, info: () => ({ dataDir: 'unused' }) } as unknown as ServerRuntime)
  const route = async (body?: unknown, token = 'local', address = '127.0.0.1') => {
    const method = body ? 'POST' : 'GET', path = body ? '/v1/acp-registry/prepare' : '/v1/acp-registry'
    const request = new Request(`http://localhost${path}`, { method, body: JSON.stringify(body), headers: {
      authorization: `Bearer ${token}`, 'content-type': 'application/json', 'x-kun-remote-address': address
    } })
    return await router.match(method, path)!.handler(request, { params: {} }) as JsonResponse
  }
  expect((await route(undefined, 'other')).status).toBe(401)
  expect((await route({}, 'local', '192.0.2.1')).status).toBe(403)
  expect((await route({ command: 'sh' })).status).toBe(400)
  expect(fetcher).not.toHaveBeenCalled()
  const index = JSON.parse((await route()).body)
  const { id, version, fingerprint } = index.agents[0]
  const selection = { id, version, fingerprint, kind: 'npx', confirm: true }
  expect((await route({ ...selection, source: 'https://example.invalid' })).status).toBe(400)
  const receipt = JSON.parse((await route(selection)).body)
  expect(receipt).toMatchObject({ command: 'npx', source: 'demo@1.0.0' })
  expect(fetcher).toHaveBeenCalledTimes(2)
  expect(probeAcpHandshake).not.toHaveBeenCalled()
  const path = '/v1/harnesses/probe-definition'
  const request = new Request(`http://localhost${path}`, {
    method: 'POST', headers: { authorization: 'Bearer local', 'content-type': 'application/json' },
    body: JSON.stringify({ id: `registry-${id}`, displayName: 'Demo', command: receipt.command, args: receipt.args })
  })
  const response = await router.match('POST', path)!.handler(request, { params: {} }) as JsonResponse
  expect(JSON.parse(response.body)).toMatchObject({ ok: true })
  expect(probeAcpHandshake).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    id: 'registry-demo', transport: 'acp', launch: expect.objectContaining({ command: 'npx', args: receipt.args })
  }), 'npx', expect.anything())
})
