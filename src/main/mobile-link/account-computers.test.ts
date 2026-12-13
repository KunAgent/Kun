import { describe, expect, it, vi } from 'vitest'
import { AccountComputers } from './account-computers'
import type { ArtAccountAccess } from '../art-assets/account-access'

const current = { id: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', credential: 'a'.repeat(64) }
const replacement = { id: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', credential: 'b'.repeat(64) }
const other = 'cccccccc-cccc-cccc-cccc-cccccccccccc'
const host = (id: string, platform = 'macos') => ({ id, name: 'Work computer', online: false, enabled: true, withinQuota: true, platform })
const directory = (devices = [host(other)], limit = 3) => Response.json({ devices, quota: { used: devices.length, limit } })

function fixture(handler: typeof fetch = async () => directory()) {
  let user = 'owner'
  const account = {
    getState: async () => ({ status: 'authenticated', user: { id: user }, error: null }),
    accessToken: async () => 'token-' + user
  } as ArtAccountAccess
  const fetch = vi.fn(handler)
  const identity = vi.fn(async () => current)
  const replaceIdentity = vi.fn(async () => replacement)
  const stopCurrent = vi.fn(async () => {})
  const computers = new AccountComputers({ account, fetch, identity, replaceIdentity, stopCurrent,
    origin: 'https://api-kun-server.com', name: 'Work computer', platform: 'macos' })
  return { computers, fetch, replaceIdentity, stopCurrent, changeAccount: () => { user = 'another-owner' } }
}

describe('account remote computers', () => {
  it('lists computers using only the account session, including legacy host platforms', async () => {
    const legacy = { ...host(other, 'ios'), name: '🖥'.repeat(80) }
    const h = fixture(async () => directory([legacy]))
    await expect(h.computers.list()).resolves.toEqual({
      devices: [legacy], currentId: current.id, quota: { used: 1, limit: 3 }
    })
    expect(h.fetch).toHaveBeenCalledOnce()
    expect(h.fetch.mock.calls[0]?.[0]).toBe('https://api-kun-server.com/api/remote/v1/account/computers')
    expect(Object.fromEntries(new Headers(h.fetch.mock.calls[0]?.[1]?.headers))).toEqual({ authorization: 'Bearer token-owner' })
  })

  const missingRoute = () => Response.json({ error: 'not_found' }, { status: 404 })

  it('reads only legacy hosts on a missing account route and retries the new route on refresh', async () => {
    const h = fixture()
    h.fetch.mockResolvedValueOnce(missingRoute()).mockResolvedValueOnce(Response.json({ devices: [
      { ...host(current.id), role: 'host', withinQuota: undefined, online: null },
      { id: other, role: 'controller', name: 'Phone' }
    ] }))
    await expect(h.computers.list()).resolves.toEqual({ currentId: current.id, quota: null,
      devices: [{ ...host(current.id), withinQuota: null, online: null }] })
    expect(h.fetch.mock.calls[1]?.[0]).toBe('https://api-kun-server.com/api/remote/v1/devices')
    expect(new Headers(h.fetch.mock.calls[1]?.[1]?.headers).get('X-Kun-Device')).toBe(current.id)
    await expect(h.computers.list()).resolves.toMatchObject({ quota: { used: 1, limit: 3 } })
    expect(h.fetch.mock.calls.map(([, init]) => init?.method)).toEqual(['GET', 'GET', 'GET'])
  })

  it.each([[403, 'forbidden'], [404, 'other'], [503, 'not_found']] as const)('does not fall back on %s %s', async (status, error) => {
    const h = fixture(async () => Response.json({ error }, { status }))
    await expect(h.computers.list()).rejects.toThrow(error)
    expect(h.fetch).toHaveBeenCalledOnce()
  })

  it('reports unsupported management when the old server requires a registered computer', async () => {
    const h = fixture(async () => Response.json({ error: 'unauthorized' }, { status: 401 }))
    h.fetch.mockResolvedValueOnce(missingRoute())
    await expect(h.computers.list()).rejects.toThrow('ACCOUNT_COMPUTERS_UNSUPPORTED')
    expect(h.fetch.mock.calls.map(([, init]) => init?.method)).toEqual(['GET', 'GET'])
    expect(h.replaceIdentity).not.toHaveBeenCalled()
  })

  it('discards the legacy list if the account changed', async () => {
    const h = fixture(async () => { h.changeAccount(); return Response.json({ devices: [] }) })
    h.fetch.mockResolvedValueOnce(missingRoute())
    await expect(h.computers.list()).rejects.toThrow('ACCOUNT_CHANGED')
  })

  it('never redirects management operations to the old device API', async () => {
    const h = fixture(async () => missingRoute())
    await expect(h.computers.addCurrent()).rejects.toThrow('ACCOUNT_COMPUTERS_UNSUPPORTED')
    await expect(h.computers.remove(current.id)).rejects.toThrow('not_found')
    expect(h.fetch.mock.calls.map(([, init]) => init?.method)).toEqual(['GET', 'DELETE'])
    expect(h.stopCurrent).not.toHaveBeenCalled()
  })

  it('stops the local relay only after the server confirms self-removal and retains the revoked credential', async () => {
    const h = fixture(async () => Response.json({ ok: true }))
    await h.computers.remove(other)
    expect(h.stopCurrent).not.toHaveBeenCalled()
    await h.computers.remove(current.id)
    expect(h.fetch.mock.calls[1]?.[0]).toBe('https://api-kun-server.com/api/remote/v1/account/computers/' + current.id)
    expect(h.fetch.mock.calls[1]?.[1]?.method).toBe('DELETE')
    expect(h.stopCurrent).toHaveBeenCalledExactlyOnceWith('owner')
    expect(h.replaceIdentity).not.toHaveBeenCalled()
  })

  it('keeps current local access when the server rejects its removal', async () => {
    const h = fixture(async () => Response.json({ error: 'unavailable' }, { status: 503 }))
    await expect(h.computers.remove(current.id)).rejects.toThrow('unavailable')
    expect(h.stopCurrent).not.toHaveBeenCalled()
  })

  it('reports a full account and preserves its existing credentials', async () => {
    const h = fixture(async () => directory([host(other)], 1))
    await expect(h.computers.addCurrent()).rejects.toThrow('remote_machine_limit')
    expect(h.fetch).toHaveBeenCalledOnce()
    expect(h.replaceIdentity).not.toHaveBeenCalled()
  })

  it('shows a quota rejection from the server after a stale capacity read', async () => {
    const h = fixture(async (_, init) => init?.method === 'POST'
      ? Response.json({ error: 'remote_machine_limit' }, { status: 409 }) : directory())
    await expect(h.computers.addCurrent()).rejects.toThrow('remote_machine_limit')
    expect(h.replaceIdentity).not.toHaveBeenCalled()
  })

  it('explicitly re-adds a revoked host with a new identity and leaves remote access off', async () => {
    const h = fixture(async (_, init) => {
      if (init?.method === 'GET') return directory()
      const id = new Headers(init?.headers).get('X-Kun-Device')
      return id === current.id ? Response.json({ error: 'forbidden' }, { status: 403 })
        : Response.json({ deviceId: id, enabled: false })
    })
    await h.computers.addCurrent()
    expect(h.replaceIdentity).toHaveBeenCalledOnce()
    expect(h.fetch.mock.calls.map(([, init]) => init?.method)).toEqual(['GET', 'POST', 'POST'])
    expect(h.fetch.mock.calls.map(([, init]) => new Headers(init?.headers).get('X-Kun-Device'))).toEqual([null, current.id, replacement.id])
  })

  it('discards directory results if the account changes during a request', async () => {
    const h = fixture(async () => { h.changeAccount(); return directory() })
    await expect(h.computers.list()).rejects.toThrow('ACCOUNT_CHANGED')
  })
})
