import { expect, it, vi } from 'vitest'
import type { KunAccountState } from '../../shared/kun-account'
import type { ArtAccountAccess } from '../art-assets/account-access'
import { CONTROL_PACKAGE_MEMBERSHIP_REQUIRED as denied } from '../../shared/control-package'
import { ControlPackageUpdates } from './package-updates'

const user = { id: '11111111-1111-1111-1111-111111111111', name: 'Owner', email: 'owner@example.test', avatarUrl: null }
const feed = 'https://updates.example.test/control/updates/metadata/timestamp.json'

function fixture() {
  let state: KunAccountState = { status: 'authenticated', error: null, user }
  let ending: (() => Promise<void>) | undefined
  const account: ArtAccountAccess = {
    getState: async () => state,
    accessToken: async () => 'test-token',
    expire: async () => {},
    onState: () => () => {},
    onSessionEnding: listener => {
      ending = () => listener({ userId: user.id, accessToken: null })
      return () => { ending = undefined }
    }
  }
  const entitlements = vi.fn(async () => Response.json(snapshot('plus')))
  const request = vi.fn<typeof fetch>((input) => String(input) === feed ? Promise.resolve(new Response()) : entitlements())
  const updates = new ControlPackageUpdates(account, request)
  return { updates, request, entitlements, setState: (next: KunAccountState) => { state = next }, end: () => ending!() }
}

function snapshot(tier: 'free' | 'plus' | 'pro' | 'max', expiresAt: string | null = null) {
  return { version: 1, userId: user.id, tier, effectiveTier: tier, status: tier === 'free' ? 'free' : 'active',
    expiresAt, revision: 1, checkedAt: new Date().toISOString(),
    features: { mobileRemote: tier !== 'free', personalAssistant: tier === 'pro' || tier === 'max' } }
}

it.each(['plus', 'pro', 'max'] as const)('lets %s access the signed feed without sending account credentials to it', async tier => {
  const f = fixture()
  f.entitlements.mockResolvedValueOnce(Response.json(snapshot(tier)))
  await expect(f.updates.fetch(feed)).rejects.toThrow(denied)
  await f.updates.run(() => f.updates.fetch(feed, { credentials: 'omit' }))
  expect(f.request).toHaveBeenCalledTimes(2)
  expect(f.request.mock.calls[0]?.[0]).toBe('https://api-kun-server.com/api/account/v1/entitlements')
  expect(new Headers(f.request.mock.calls[0]?.[1]?.headers).get('authorization')).toBe('Bearer test-token')
  expect(f.request.mock.calls[1]?.[0]).toBe(feed)
  expect(new Headers(f.request.mock.calls[1]?.[1]?.headers).get('authorization')).toBeNull()
  await expect(f.updates.fetch(feed)).rejects.toThrow(denied)
})

it('makes no request when signed out and no feed request for free, expired, or unverifiable membership', async () => {
  const f = fixture(), access = () => f.updates.run(() => f.updates.fetch(feed))
  f.setState({ status: 'anonymous', error: null, user: null })
  await expect(access()).rejects.toThrow(denied)
  expect(f.request).not.toHaveBeenCalled()
  f.setState({ status: 'authenticated', error: null, user })
  f.entitlements.mockResolvedValueOnce(Response.json(snapshot('free')))
  await expect(access()).rejects.toThrow(denied)
  f.entitlements.mockResolvedValueOnce(Response.json(snapshot('plus', new Date(0).toISOString())))
  await expect(access()).rejects.toThrow(denied)
  f.entitlements.mockResolvedValueOnce(new Response(null, { status: 503 }))
  await expect(access()).rejects.toThrow('ENTITLEMENTS_UNAVAILABLE')
  expect(f.request.mock.calls.map(([url]) => String(url))).not.toContain(feed)
})

it('cancels a feed request and denies subsequent fetches when the account session ends', async () => {
  const f = fixture()
  await f.updates.run(async () => {
    await f.updates.fetch(feed, { signal: new AbortController().signal })
    const signal = f.request.mock.calls.at(-1)?.[1]?.signal
    expect(signal?.aborted).toBe(false)
    await f.end()
    expect(signal?.aborted).toBe(true)
    await expect(f.updates.fetch(feed)).rejects.toThrow('ACCOUNT_CHANGED')
  })
  expect(f.request).toHaveBeenCalledTimes(2)
})
