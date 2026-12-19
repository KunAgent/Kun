import { describe, expect, it, vi } from 'vitest'
import { desktopClientHeaders } from '../../kun/src/shared/client-headers'
import { kunClientHeaders, kunFetch } from './kun-client-http'
import { createAccountTransport } from './kun-account/transport'

const request = vi.hoisted(() => vi.fn<typeof fetch>())
vi.mock('electron', () => ({ app: { getVersion: () => '0.4.10' }, net: { fetch: request } }))
const api = 'https://api-kun-server.com'

describe('Kun desktop request identity', () => {
  it('only labels exact service and relay origins, including the public update and model feeds', () => {
    for (const [platform, name] of [['darwin','macos'], ['win32','windows'], ['linux','linux']] as const) {
      expect(desktopClientHeaders(api, () => '1.2.3-beta.4', platform)).toEqual({
        'X-Kun-Client': 'desktop', 'X-Kun-Version': '1.2.3-beta.4', 'X-Kun-Platform': name
      })
    }
    for (const url of ['wss://api-kun-server.com/api/remote/v1/connect', 'https://www.kun-agent.com/api/models',
      'https://kun-agent.com/api/r2/latest.yml', 'https://deepseek-gui.com/api/r2/update']) {
      expect(kunClientHeaders(url)['X-Kun-Version']).toBe('0.4.10')
    }
    for (const url of [api + '.evil.test', api + ':8080', 'https://evil@api-kun-server.com/', 'blob:https://api-kun-server.com/a', 'http://api-kun-server.com',
      'http://127.0.0.1:8000/api/me', 'wss://lan.test', 'https://www.kun-agent.com/account', 'https://models.dev/api.json']) {
      expect(kunClientHeaders(url)).toEqual({})
    }
  })
  it('replaces stale metadata without losing auth, range or the original request options', async () => {
    const headers = new Headers({ authorization: 'Bearer test', range: 'bytes=1-', 'x-kun-version': 'old' })
    const signal = new AbortController().signal
    request.mockResolvedValueOnce(new Response(null))
    await kunFetch(new URL('/api/me', api), { headers, signal, method: 'GET' })
    const [url, init] = request.mock.calls.at(-1)!
    expect(url).toBe(api + '/api/me')
    expect(init?.signal).toBe(signal)
    expect(init?.redirect).toBe('error')
    const sent = new Headers(init?.headers)
    expect(sent.get('authorization')).toBe('Bearer test')
    expect(sent.get('range')).toBe('bytes=1-')
    expect(sent.get('x-kun-version')).toBe('0.4.10')
    expect(headers.get('x-kun-version')).toBe('old')
    const original = { headers: { Accept: 'image/png' } }
    await kunFetch('https://third.example/avatar', original)
    expect(request.mock.calls.at(-1)?.[1]).toBe(original)
  })
  it('tags account discovery, profile and auth gateway requests', async () => {
    request.mockReset().mockImplementation(async url => {
      const path = new URL(String(url)).pathname
      if (path === '/auth/config') return Response.json({ supabase_url: api, publishable_key: 'sb_publishable_test',
        oauth_enabled: true, providers: { email: true } })
      return Response.json(path === '/api/me' ? { id: 'u1', display_name: 'Kun' } : { sub: 'u1' })
    })
    await createAccountTransport(kunFetch, 'client').user('test')
    expect(request.mock.calls).toHaveLength(3)
    for (const [, init] of request.mock.calls) {
      expect(new Headers(init?.headers).get('X-Kun-Version')).toBe('0.4.10')
    }
  })
})
