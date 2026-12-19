import { generateKeyPairSync, sign } from 'node:crypto'
import { afterEach, expect, it, vi } from 'vitest'

const request = vi.hoisted(() => vi.fn<typeof fetch>())
vi.mock('electron', () => ({ app: { getVersion: () => '1.2.3' }, net: { fetch: request } }))

const issuer = 'https://api-kun-server.com'
const directory = issuer + '/api/remote/v1/route-directory'
const region = 'https://hz-01.relay.api-kun-server.com/api/remote/v1/'
const membership = issuer + '/api/account/v1/entitlements'
const { privateKey, publicKey } = generateKeyPairSync('ed25519')
const verifyKey = Buffer.from(publicKey.export({ format: 'jwk' }).x!, 'base64url').toString('hex')
const box = generateKeyPairSync('x25519').publicKey.export({ format: 'jwk' })
const boxKey = Buffer.from(box.x!, 'base64url').toString('hex')
const headers = { Authorization: 'Bearer account-token' }

async function socketAddress(api: typeof import('./regional-api')) {
  let selected = ''
  const permit = Math.floor(Date.now() / 1000 + 60) + '.' + 'b'.repeat(64)
  const relay = api.routePersonalRelay({
    ticket: async () => ({ url: 'wss://api-kun-server.com/api/remote/v1/ws', ticket: 'a'.repeat(64),
      routing: { version: 1, mode: 'active', candidates: [{ id: 'hz-01', permit }] } }),
    renew: async () => {},
    socket(url) {
      selected = url
      return { send() {}, close() {}, onopen: null, onclose: null, onmessage: null, onerror: null }
    }
  })
  const ticket = await relay.ticket()
  relay.socket(ticket.url, { Authorization: 'Ticket ' + ticket.ticket })
  return selected
}

function signedDirectory(init?: RequestInit, via = 'cf') {
  const nonce = new Headers(init?.headers).get('X-Kun-Route-Nonce')
  const payload = Buffer.from(JSON.stringify({ version: 1, nonce, via, expiresAt: Date.now() + 55_000,
    publicKey: boxKey, revision: 1, nodes: via === 'cf' ? [] : [via], network: via === 'cf' ? 'OTHER' : 'CN', mode: 'active' }))
  return Response.json({ payload: payload.toString('base64'), signature: sign(null, payload, privateKey).toString('base64') })
}

async function load(key: string) {
  vi.resetModules()
  vi.stubGlobal('__KUN_ROUTE_VERIFY_KEY__', key)
  request.mockImplementation(async (url, init) => String(url) === directory ? signedDirectory(init) : Response.json({}))
  return import('./regional-api')
}

afterEach(() => {
  request.mockReset()
  vi.unstubAllGlobals()
  vi.resetModules()
})

it('checks the first membership request anonymously, reuses the overseas route and resets it on handoff', async () => {
  const api = await load(verifyKey)
  const { signal } = new AbortController()
  await api.personalRemoteFetch(membership, { headers, signal })
  expect(request.mock.calls.map(([url]) => url)).toEqual([directory, membership])
  const probe = request.mock.calls[0][1], direct = request.mock.calls[1][1]
  expect(probe).toMatchObject({ credentials: 'omit', redirect: 'error' })
  expect(new Headers(probe?.headers).has('Authorization')).toBe(false)
  expect(new Headers(probe?.headers).get('X-Kun-Route-Nonce')).toBeTruthy()
  expect(direct?.signal).toBe(signal)
  expect(direct?.redirect).toBe('error')
  expect(new Headers(direct?.headers).get('Authorization')).toBe(headers.Authorization)
  expect(new Headers(direct?.headers).get('X-Kun-Client')).toBe('desktop')
  expect(api.routeControllerRelay).toBe(api.routePersonalRelay)
  await api.personalRemoteFetch(membership + '/display', { headers })
  expect(await socketAddress(api)).toBe('wss://api-kun-server.com/api/remote/v1/ws')
  api.resetRegionalApi()
  await api.personalRemoteFetch(membership, { headers })
  expect(request.mock.calls.map(([url]) => url)).toEqual([directory, membership, membership + '/display', directory, membership])
})

it('routes the first membership read through Hangzhou when CF is unreachable and the signed route is domestic', async () => {
  const api = await load(verifyKey)
  const controller = new AbortController()
  request.mockImplementation(async (input, init) => {
    if (input === region + 'route-directory') return signedDirectory(init, 'hz-01')
    if (input === region + 'regional') controller.abort()
    throw TypeError('fetch failed')
  })
  await expect(api.personalRemoteFetch(membership, { headers, signal: controller.signal })).rejects.toThrow()
  const business = request.mock.calls.filter(([input]) => !String(input).endsWith('/route-directory'))
  expect(business.map(([input]) => input)).toEqual([region + 'regional'])
  const sent = business[0][1]
  expect(sent).toMatchObject({ method: 'POST', credentials: 'omit', redirect: 'error' })
  expect(new Headers(sent?.headers).has('Authorization')).toBe(false)
  expect(Buffer.from(sent?.body as Uint8Array).includes('account-token')).toBe(false)
  expect(await socketAddress(api)).toBe('wss://hz-01.relay.api-kun-server.com/api/remote/v1/ws')
})

it('never dispatches the user token if the caller cancels during anonymous discovery', async () => {
  const api = await load(verifyKey)
  const controller = new AbortController()
  request.mockImplementationOnce(async (_, init) => { controller.abort(); return signedDirectory(init) })
  await expect(api.personalRemoteFetch(membership, { headers, signal: controller.signal })).rejects.toThrow()
  expect(request.mock.calls.map(([url]) => url)).toEqual([directory])
})

it.each(['', 'invalid', '0'.repeat(64)])('preserves the existing controller and HTTP path with key "%s"', async key => {
  const api = await load(key)
  const { kunFetch } = await import('./kun-client-http')
  expect(api.routeControllerRelay).toBeUndefined()
  expect(api.personalRemoteFetch).toBe(kunFetch)
  await api.personalRemoteFetch(membership, { headers })
  expect(request.mock.calls.map(([url]) => url)).toEqual([membership])
})
