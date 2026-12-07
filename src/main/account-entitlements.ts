import { parseEntitlements, RemoteApi, RemoteError, type AccountEntitlements } from '@kun/remote-protocol'
import type { MembershipDisplay } from '../shared/membership-display'
import { KUN_ACCOUNT_ISSUER } from './kun-account/config'
import { sessionOperation } from './mobile-link/lifecycle'
import type { ArtAccountAccess } from './art-assets/account-access'
import { hasKunAccountSession } from '../shared/kun-account'
type Account = Pick<ArtAccountAccess, 'getState' | 'accessToken'>
async function forCurrentAccount<T extends AccountEntitlements>(account: Account, read: () => Promise<T>): Promise<T> {
  const state = await account.getState()
  if (!hasKunAccountSession(state) || !state.user) throw new Error('LOGIN_REQUIRED')
  const owner = state.user.id
  const value = await read()
  const latest = await account.getState()
  if (!hasKunAccountSession(latest) || latest.user?.id !== owner || value.userId !== owner) throw new Error('ACCOUNT_CHANGED')
  return value
}

export function readAccountEntitlements(account: Account, fetch: typeof globalThis.fetch, origin = KUN_ACCOUNT_ISSUER): Promise<AccountEntitlements> {
  return forCurrentAccount(account, () => new RemoteApi({ origin, token: () => account.accessToken(), fetch,
    identity: async () => { throw new Error('IDENTITY_NOT_NEEDED') } }).entitlements())
}

export function readMembershipDisplay(account: Account, request: typeof globalThis.fetch, origin = KUN_ACCOUNT_ISSUER): Promise<MembershipDisplay> {
  return forCurrentAccount(account, async () => {
    const base = new URL(origin)
    if (base.protocol !== 'https:' && !(base.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(base.hostname))) throw Error('UNTRUSTED_ORIGIN')
    const live = base.origin + '/api/account/v1/entitlements'
    const signal = AbortSignal.timeout(15000)
    const token = await sessionOperation(() => account.accessToken(), signal)
    if (!token) throw new RemoteError('LOGIN_REQUIRED')
    const init: RequestInit = { headers: { Authorization: 'Bearer ' + token }, redirect: 'error', credentials: 'omit', signal }
    let response = await request(live + '/display', init)
    if (response.status === 404) {
      await response.body?.cancel().catch(() => {})
      response = await request(live, init)
    }
    if (!response.ok) throw Object.assign(new RemoteError(response.status === 401 ? 'LOGIN_REQUIRED' : 'ENTITLEMENTS_UNAVAILABLE'), { status: response.status })
    const raw = await response.json()
    const value = parseEntitlements(raw)
    return Number.isSafeInteger(raw.servedAt) ? { ...value, servedAt: raw.servedAt } : value
  })
}

/** No positive fallback: missing routes, invalid snapshots and network failures cannot grant access. */
export async function requireAccountFeature(account: Account, fetch: typeof globalThis.fetch,
  feature: keyof AccountEntitlements['features'], owner: string, origin = 'https://api-kun-server.com'): Promise<void> {
  let value: AccountEntitlements
  try { value = await readAccountEntitlements(account, fetch, origin) }
  catch (error) {
    if (['ACCOUNT_CHANGED', 'LOGIN_REQUIRED'].includes((error as Error)?.message)) throw error
    throw new RemoteError('ENTITLEMENTS_UNAVAILABLE')
  }
  if (value.userId !== owner) throw new Error('ACCOUNT_CHANGED')
  if (!value.features[feature]) throw new RemoteError(feature === 'todoCloudSync' ? 'vip_todo_cloud_sync_required' : feature === 'mobileRemote' ? 'vip_mobile_remote_required' : 'vip_personal_assistant_required')
}
