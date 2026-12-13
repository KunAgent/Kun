import { RemoteApi, RemoteError, type DeviceIdentity } from '@kun/remote-protocol'
import type { ArtAccountAccess } from '../art-assets/account-access'
import { hasKunAccountSession } from '../../shared/kun-account'
import { REMOTE_MACHINE_LIMIT, type AccountComputer, type AccountComputersStatus } from '../../shared/account-computers'
import { sessionOperation } from './lifecycle'
import { registerMobileHost } from './device-registration'

const COMPUTERS_PATH = '/api/remote/v1/account/computers'
const uuid = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value)

type Dependencies = {
  account: ArtAccountAccess
  fetch: typeof fetch
  origin: string
  name: string
  platform: string
  identity(owner: string): Promise<DeviceIdentity>
  replaceIdentity(owner: string, current: () => Promise<void>): Promise<DeviceIdentity>
  stopCurrent(owner: string): Promise<void>
}

class MissingAccountDirectory extends Error {
  constructor() { super('ACCOUNT_COMPUTERS_UNSUPPORTED') }
}

function decodeDevices(value: unknown, legacy: boolean): AccountComputer[] {
  const input = value as { devices?: (AccountComputer & { role?: string })[] } | null
  if (!Array.isArray(input?.devices)) throw Error('INVALID_COMPUTER_DIRECTORY')
  const hosts = legacy ? input.devices.filter(device => device?.role !== 'controller') : input.devices
  return hosts.map(device => {
    if (!device || !uuid(device.id) || typeof device.name !== 'string' || Array.from(device.name).length > 80 ||
        typeof device.platform !== 'string' || !device.platform || device.platform.length > 32 || typeof device.enabled !== 'boolean' ||
        (legacy ? device.role !== 'host' : typeof device.withinQuota !== 'boolean') || ![true, false, null].includes(device.online))
      throw Error('INVALID_COMPUTER_DIRECTORY')
    const { id, name, platform, enabled, online } = device
    const withinQuota = typeof device.withinQuota === 'boolean' ? device.withinQuota : null
    return { id, name, platform, enabled, withinQuota, online }
  })
}

function decodeDirectory(value: unknown) {
  const quota = (value as { quota?: AccountComputersStatus['quota'] } | null)?.quota
  if (!quota || !Number.isSafeInteger(quota.used) || quota.used < 0 ||
      !Number.isSafeInteger(quota.limit) || quota.limit < 0) throw Error('INVALID_COMPUTER_DIRECTORY')
  return { devices: decodeDevices(value, false), quota: { used: quota.used, limit: quota.limit } }
}

/** Account management works even when this installation has no usable remote device credential. */
export class AccountComputers {
  constructor(private readonly deps: Dependencies) {}

  async list(): Promise<AccountComputersStatus> {
    const scope = await this.session()
    const [value, identity] = await Promise.all([
      scope.request('GET').catch(error => {
        if (error instanceof MissingAccountDirectory) return error
        throw error
      }),
      this.deps.identity(scope.owner)
    ])
    await scope.current()
    if (!(value instanceof MissingAccountDirectory)) return { ...decodeDirectory(value), currentId: identity.id }

    // Older servers require an already registered host. Never register or revoke to read a list.
    const api = scope.remote(() => identity)
    const legacy = await api.request<unknown>('/devices').catch(error => {
      if (error instanceof RemoteError && [401, 403, 404].includes(error.status ?? 0)) throw value
      throw error
    })
    await scope.current()
    return { devices: decodeDevices(legacy, true), quota: null, currentId: identity.id }
  }

  async addCurrent() {
    const scope = await this.session()
    const value = decodeDirectory(await scope.request('GET'))
    let identity = await this.deps.identity(scope.owner)
    await scope.current()
    if (value.devices.some(device => device.id === identity.id)) return
    if (value.quota.used >= value.quota.limit) throw Error(value.quota.limit ? REMOTE_MACHINE_LIMIT : 'vip_mobile_remote_required')
    const api = scope.remote(() => identity)
    const register = () => registerMobileHost(api, this.deps.name, this.deps.platform)
    try { await register() }
    catch (error) {
      if (!(error instanceof Error) || error.message !== 'DEVICE_AUTHORIZATION_REQUIRED') throw error
      // Keep using the existing credential until explicitly re-adding a revoked installation.
      await scope.current()
      identity = await this.deps.replaceIdentity(scope.owner, scope.current)
      await scope.current()
      await register()
    }
    await scope.current()
  }

  async remove(id: unknown) {
    if (!uuid(id)) throw Error('INVALID_REQUEST')
    const scope = await this.session()
    const identity = await this.deps.identity(scope.owner)
    await scope.request('DELETE', id)
    if (identity.id === id) await this.deps.stopCurrent(scope.owner)
    await scope.current()
  }

  private async session() {
    const account = this.deps.account
    const state = await account.getState()
    if (!hasKunAccountSession(state) || !state.user) throw Error('LOGIN_REQUIRED')
    const owner = state.user.id
    const current = async () => {
      const latest = await account.getState()
      if (!hasKunAccountSession(latest) || latest.user?.id !== owner) throw Error('ACCOUNT_CHANGED')
    }
    const token = async (force = false) => {
      await current()
      const access = await account.accessToken(force)
      await current()
      if (!access) throw Error('LOGIN_REQUIRED')
      return access
    }
    const request = async (method: 'GET' | 'DELETE', id?: string): Promise<unknown> => {
      const url = this.deps.origin + COMPUTERS_PATH + (id ? '/' + id : '')
      const signal = AbortSignal.timeout(15000)
      const send = (access: string) => this.deps.fetch(url, {
        method, headers: { Authorization: 'Bearer ' + access }, redirect: 'error', credentials: 'omit', cache: 'no-store', signal
      })
      return sessionOperation(async () => {
        const access = await token()
        let response = await send(access)
        if (response.status === 401) {
          const refreshed = await token(true)
          if (refreshed !== access && !signal.aborted) {
            await response.body?.cancel().catch(() => {})
            response = await send(refreshed)
          }
        }
        const value = await response.json().catch(() => null)
        await current()
        if (method === 'GET' && response.status === 404 && value?.error === 'not_found') throw new MissingAccountDirectory()
        if (!response.ok) throw Error(typeof value?.error === 'string' ? value.error : 'COMPUTER_DIRECTORY_UNAVAILABLE')
        if (method === 'DELETE' && value?.ok !== true) throw Error('COMPUTER_DIRECTORY_UNAVAILABLE')
        return value
      }, signal)
    }
    const remote = (identity: () => DeviceIdentity) => new RemoteApi({
      origin: this.deps.origin, fetch: this.deps.fetch, identity: async () => identity(),
      token: () => token(), refreshToken: () => token(true)
    })
    return { owner, current, remote, request }
  }
}
