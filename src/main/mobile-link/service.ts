import { dispatchMobileInvoke } from './invoke-dispatch'
import { ComputerHostAccess, COMPUTER_DESKTOP_SCOPES } from './computer-host-access'
import { HostDirectory } from './host-directory'
import { PhonePairingApproval, visiblePairings } from './phone-pairing-approval'
import { requireComputerRemote } from '../computer-access/membership'
import { MobileShareHosts } from './share-host'
import { MobileNotifications } from './notifications'
import { MobileWorkboard } from './workboard'
import { MobileLinkAuthorities } from './authorities'
import { mobileLinkScopes, computerDesktopScopes, MOBILE_DEFAULT_SCOPES, MOBILE_REMOTE_SCOPES } from '../../shared/mobile-link-scopes'
import { randomUUID } from 'node:crypto'
import {
  type RemoteApi,
  RequestBudget,
  RemoteClient,
  type ClientDependencies,
  type RelayNotice,
  type DeviceIdentity,
  type Frame
} from '@kun/remote-protocol'
import type { AccountSessionEnding } from '../art-assets/account-access'
import { hasKunAccountSession } from '../../shared/kun-account'
import type { MobileLinkStatus } from '../../shared/mobile-link'
import { MobileSubscriptions, type SubscriptionAuthority } from './subscriptions'
import { createHostApi, disableHost, notifyReconnectedPeers, sessionOperation } from './lifecycle'
import { registerMobileHost } from './device-registration'
import { REMOTE_MACHINE_LIMIT } from '../../shared/account-computers'
/**
 * The relay enforces grants itself: each lease renewal re-reads the peer set into the lease, and a grant change
 * closes this socket so the next ticket lists grants again. Renewal only refreshes local grant metadata, so it
 * lists grants at most this often instead of on every 20 s renewal.
 */
export const PEER_LIST_INTERVAL_MS = 300000
import type { LinkDependencies } from './service-dependencies'
export type { LinkDependencies } from './service-dependencies'
export class MobileLinkService {
  private computers = new ComputerHostAccess(async () => this.deps.desktop?.status?.())
  private phones = new PhonePairingApproval()
  private computerPairings = new Set<string>()
  private computerAccessOperation = 0
  private authorities = new MobileLinkAuthorities(() => ({ owner: this.owner, store: this.deps.computerPreferences }))
  private workboard: MobileWorkboard
  private notifications: MobileNotifications
  private shared: MobileShareHosts
  private requestBudget = new RequestBudget()
  private totalRequestBudget = new RequestBudget()
  private authorizationId = randomUUID()
  private authorizationExpiresAt = 0
  // Retained terminals keep the last authenticated lease, never a new socket's lease.
  private authorizationLease = { expiresAt: 0 }
  private authorizationTimer?: ReturnType<typeof setTimeout>
  private transportEpoch = 0
  private lastRecoveryAt = -Infinity
  private suspended = false
  private client?: Pick<RemoteClient, 'online' | 'start' | 'stop' | 'reconnect' | 'resume' | 'send'>
  private api?: RemoteApi
  private owner?: string
  private observedOwner: string | null | undefined
  private generation = 0
  private enabled = false
  private desktopAccess = false
  private phoneAccess = false
  private online = false
  private error?: string
  private identity?: DeviceIdentity
  private lastToken?: string
  private sessionEnding = false
  private peers = new Set<string>()
  private grantPeers = new Map<string, string>()
  private deniedPeers = new Set<string>()
  private deniedGrants = new Map<string, string | undefined>()
  private pairingPeers = new Map<string, string>()
  private grantsVersion = 0
  private filePeers = new Set<string>()
  private enabling = false
  private enableOperation = 0
  private connectionAbort?: AbortController
  private subscriptions: MobileSubscriptions
  private unsubscribe: () => void
  private unsubscribeEnding: () => void
  private disconnecting: Promise<void> = Promise.resolve()
  private directory = new HostDirectory()
  private leaseChecksPairings = false
  constructor(private deps: LinkDependencies) {
    this.workboard = new MobileWorkboard(deps)
    this.notifications = new MobileNotifications(deps)
    this.shared = new MobileShareHosts({ ...deps, fetch: deps.sharedFetch ?? deps.fetch, files: deps.sharedFiles,
      budget: this.requestBudget, totalBudget: this.totalRequestBudget,
      reserveFile: (peer) => {
        if (this.filePeers.size >= 2 || this.filePeers.has(peer)) throw new Error('BACKPRESSURE')
        this.filePeers.add(peer); return () => { this.filePeers.delete(peer) }
      } })
    this.subscriptions = new MobileSubscriptions({
      lease: deps.lease,
      fetch: deps.fetch,
      send: (f) => this.client?.send(f),
      read: (device, authority, method, params) => this.runtimeRead(device, authority, method, params)
    })
    this.unsubscribe = deps.account.onState((state) => {
      const next = hasKunAccountSession(state) ? state.user!.id : null
      const changed =
        this.observedOwner !== undefined && this.observedOwner !== next
      this.observedOwner = next
      if (
        changed ||
        (this.owner && next !== this.owner) ||
        (!next && this.enabling)
      ) {
        void this.endSession({ userId: this.owner ?? null, accessToken: this.lastToken ?? null })
      }
      this.sessionEnding = !next
    })
    this.unsubscribeEnding = deps.account.onSessionEnding?.((session) => this.endSession(session)) ?? (() => {})
  }
  private endSession(session: AccountSessionEnding): Promise<void> {
    if (this.owner && session.userId && session.userId !== this.owner) return Promise.resolve()
    this.sessionEnding = true
    ++this.enableOperation
    this.enabling = false
    const identity = this.identity
    this.stop()
    if (identity && session.accessToken) {
      const token = session.accessToken
      void this.disable(identity, token)
    }
    return this.disconnecting
  }
  private disable(identity: DeviceIdentity, token: string): Promise<boolean> {
    const result = this.disconnecting.catch(() => {}).then(() =>
      disableHost({ origin: this.deps.origin, fetch: this.deps.fetch, identity, token }))
    this.disconnecting = result.then(() => {})
    return result
  }
  stopAccountHost(owner: string) {
    if (this.owner && this.owner !== owner) return
    ++this.enableOperation
    this.enabling = false
    this.stop()
  }
  stop() {
    ++this.computerAccessOperation
    ++this.generation
    ++this.transportEpoch
    clearTimeout(this.authorizationTimer)
    this.authorizationTimer = undefined
    this.directory.invalidate()
    this.leaseChecksPairings = false
    this.suspended = false
    this.connectionAbort?.abort()
    this.connectionAbort = undefined
    this.client?.stop()
    this.client = undefined
    this.subscriptions.clear()
    this.peers.clear()
    this.computers.reset(); this.computerPairings.clear(); this.phones.reset()
    this.authorities.clear()
    this.desktopAccess = false
    this.phoneAccess = false
    void this.deps.desktop?.configureRemoteAccess?.(false).catch(() => {})
    void this.deps.desktop?.stopAll('host_stopped').catch(() => {})
    void this.deps.terminal?.stopAll('host_stopped').catch(() => {})
    void this.deps.simulator?.stopAll().catch(() => {})
    this.workboard.stop()
    this.notifications.stop()
    this.shared.stop()
    this.grantPeers.clear()
    this.deniedPeers.clear()
    this.deniedGrants.clear()
    this.pairingPeers.clear()
    ++this.grantsVersion
    this.owner = undefined
    this.enabled = false
    this.online = false
    this.api = undefined
    this.identity = undefined
    this.lastToken = undefined
    this.error = undefined
    this.authorizationExpiresAt = 0
  }
  /** App quit. Keeping access only closes the relay, so a remembered start can resume with its grants. */
  dispose(keepAccess = false) {
    if (keepAccess) this.stop()
    else void this.endSession({ userId: this.owner ?? null, accessToken: this.lastToken ?? null })
    this.unsubscribe()
    this.unsubscribeEnding()
  }
  workboardAttentionChanged() {
    this.workboard.nudge()
  }
  suspend() {
    if (!this.enabled || this.suspended) return
    this.suspended = true
    this.fenceTransport('host_inactive')
    this.shared.suspend()
    this.deps.diagnostic?.('HOST_SUSPENDED')
    this.client?.stop()
  }
  reconnect(reason = 'NETWORK_RECOVERY') {
    if (!this.enabled || this.sessionEnding || !this.client) return
    const networkHint = reason === 'NETWORK_CHANGED' || reason === 'NETWORK_ONLINE'
    if (networkHint && this.suspended) return
    this.shared.recover(reason)
    if (networkHint) {
      // Interface churn can outpace ticket acquisition and hello. Let the transport
      // keep their deadlines, wake a parked retry or probe an established socket.
      this.deps.diagnostic?.(this.online ? 'NETWORK_HINT_CHECK' : reason)
      try { this.client.resume(); return }
      catch { reason = 'NETWORK_RECOVERY' }
    }
    if (!this.suspended && !this.online && Date.now() - this.lastRecoveryAt < 1000) return
    this.lastRecoveryAt = Date.now()
    const wasSuspended = this.suspended
    this.suspended = false
    this.fenceTransport(reason === 'NETWORK_RECOVERY' ? 'signaling_lost' : 'transport_closed')
    this.deps.diagnostic?.(reason)
    if (wasSuspended) this.client.start()
    else this.client.reconnect()
  }
  private fenceTransport(desktopReason: string) {
    ++this.transportEpoch
    clearTimeout(this.authorizationTimer)
    this.authorizationTimer = undefined
    this.authorizationExpiresAt = 0
    this.authorizationLease = { expiresAt: 0 }
    this.online = false
    this.authorizationId = randomUUID()
    this.subscriptions.clear()
    void this.deps.desktop?.stopAll(desktopReason).catch(() => {})
    // Fence old socket closures, but allow the same grant to attach within its retained lease.
    this.deps.terminal?.detachAll()
    this.peers.clear()
  }
  private transportCurrent(generation: number, epoch: number, signal?: AbortSignal) {
    if (generation !== this.generation || epoch !== this.transportEpoch || signal?.aborted || this.suspended)
      throw new Error('ACCOUNT_CHANGED')
  }
  private authorizeUntil(expiresAt: number) {
    this.authorizationExpiresAt = expiresAt
    this.authorizationLease.expiresAt = expiresAt
    clearTimeout(this.authorizationTimer)
    this.authorizationTimer = setTimeout(() => {
      if (this.authorizationExpiresAt === expiresAt) this.reconnect('LOCAL_LEASE_EXPIRED')
    }, Math.max(1, expiresAt - Date.now()))
  }
  /** A read for one phone under its subscription's authority, as the runtime would answer its invoke. */
  private async runtimeRead(device: string, authority: SubscriptionAuthority, method: string, params: Record<string, unknown>) {
    const lease = await this.deps.lease()
    const response = await lease.request('/v1/remote/invoke', 'POST', JSON.stringify({ accountId: authority.accountId,
      deviceId: device, authorizationId: authority.authorizationId, scopes: authority.scopes,
      call: { method, params, requestId: randomUUID(), expiresAt: Date.now() + 60000 } }))
    const value = JSON.parse(response.body)
    if (!response.ok) throw new Error(typeof value.code === 'string' ? value.code : 'RUNTIME_REJECTED')
    return value as unknown
  }
  /** Relay notices: a phone that went away no longer needs its streams; changed grants are re-read now. */
  private relayNotice(notice: RelayNotice, refresh: () => Promise<void>) {
    if (notice.relay === 'presence') {
      for (const { deviceId, online } of notice.peers) if (!online) {
        this.subscriptions.clear(deviceId); this.deps.terminal?.peerGone(deviceId)
        if (this.deps.desktop?.peerDisconnected) this.deps.desktop.peerDisconnected(deviceId)
        else this.deps.desktop?.authorityChanged(deviceId)
      }
    } else if (notice.relay === 'pairing') {
      this.pairingHint(notice.purpose)
    } else if (notice.relay === 'authorization') {
      this.directory.invalidate()
      void refresh().catch(() => this.deps.diagnostic?.('PEER_METADATA_REFRESH_FAILED'))
    }
  }
  private pairingHint(purpose: 'workbench' | 'desktop') {
    this.directory.invalidate()
    if (purpose === 'desktop') this.computers.poke()
    else this.phones.poke()
  }
  status(passive = false): Promise<MobileLinkStatus> {
    const generation = this.generation, version = this.grantsVersion
    const maxAge = passive ? (this.leaseChecksPairings ? 60_000 : 10_000) : 0
    const present = (lists?: Pick<MobileLinkStatus,'pairings'|'grants'>): MobileLinkStatus => ({
      enabled: this.enabled && this.phoneAccess, desktopAccess: this.desktopAccess, computerAccess: this.computers.active,
      starting: this.enabling && !this.enabled, online: this.online, error: this.error, deviceId: this.identity?.id,
      pairings: generation === this.generation && lists ? lists.pairings : [], grants: generation === this.generation && lists ? lists.grants : []
    })
    return this.directory.read(generation, version, maxAge, () => this.loadDirectory().then(present), present)
  }
  private async loadDirectory() {
    const generation = this.generation
    const grantsVersion = this.grantsVersion
    if (this.api) {
      try {
        const [p, g] = await Promise.all([
          this.computers.pairings(this.api),
          this.computers.grants(this.api)
        ])
        if (generation === this.generation && grantsVersion === this.grantsVersion) {
          const visible = p.pairings.filter(item => this.phoneAccess || item.purpose === 'desktop')
          const grants = g.grants.filter(item => this.phoneAccess || item.purpose === 'desktop')
          this.pairingPeers = new Map(visible.map(pairing => [pairing.id, pairing.controllerId]))
          this.computerPairings = new Set(visible.filter(pairing => pairing.purpose === 'desktop').map(pairing => pairing.id))
          if (this.computers.active && visible.some(item => item.purpose === 'desktop' && !this.deniedPeers.has(item.controllerId))) this.computers.poke()
          const pairings = visiblePairings(visible, this.computers.active, this.phoneAccess, this.deniedPeers)
          this.updateGrants(grants)
          if (!['VIP_REQUIRED', 'ENTITLEMENTS_UNAVAILABLE'].includes(this.error ?? '')) this.error = undefined
          return { pairings, grants: grants.map(grant => ({ ...grant, scopes: this.authorities.scopes(grant.controllerId, grant.id) })) }
        }
      } catch {
        if (generation === this.generation && grantsVersion === this.grantsVersion && !['VIP_REQUIRED', 'ENTITLEMENTS_UNAVAILABLE'].includes(this.error ?? ''))
          this.error = 'CONNECTION_UNAVAILABLE'
      }
    }
  }
  async retryMembership() {
    if (!['VIP_REQUIRED', 'ENTITLEMENTS_UNAVAILABLE'].includes(this.error ?? '')) throw new Error('INVALID_MEMBERSHIP_RETRY')
    const client = this.client, api = this.api
    if (!client || !api) return this.enable(true, true)
    const value = await api.entitlements()
    if (client !== this.client || api !== this.api || value.userId !== this.owner) throw new Error('ACCOUNT_CHANGED')
    if (!value.features.mobileRemote) throw new Error('vip_mobile_remote_required')
    client.start()
    return this.status()
  }

  async enable(value: boolean, keepGrants = false, desktopAccess = false, phoneAccess = true) {
    if (!value) {
      ++this.enableOperation
      this.enabling = false
      return this.setEnabled(false)
    }
    if (this.enabling) throw new Error('OPERATION_IN_PROGRESS')
    this.enabling = true
    const operation = ++this.enableOperation
    try {
      return await this.setEnabled(value, keepGrants, desktopAccess, phoneAccess)
    } catch (error) {
      if (operation !== this.enableOperation) throw error
      if (!this.enabled) this.stop()
      if ((error as { code?: string })?.code === 'vip_mobile_remote_required') this.error = 'VIP_REQUIRED'
      if ((error as { code?: string })?.code === 'ENTITLEMENTS_UNAVAILABLE') this.error = 'ENTITLEMENTS_UNAVAILABLE'
      if ((error as { code?: string })?.code === REMOTE_MACHINE_LIMIT) this.error = REMOTE_MACHINE_LIMIT
      if ((error as { code?: string })?.code === 'DEVICE_AUTHORIZATION_REQUIRED') {
        this.error = 'DEVICE_AUTHORIZATION_REQUIRED'
        this.deps.diagnostic?.('DEVICE_AUTHORIZATION_REQUIRED')
      }
      throw error
    } finally {
      if (operation === this.enableOperation) this.enabling = false
    }
  }
  private createApi(identity: DeviceIdentity, generation: number, signal: AbortSignal, fetch = this.deps.fetch) {
    return createHostApi({
      origin: this.deps.origin, fetch, identity, signal,
      token: async force => {
        const token = await sessionOperation(() => this.deps.account.accessToken(force), signal)
        if (generation !== this.generation) throw new Error('ACCOUNT_CHANGED')
        // RemoteApi maps a missing token to typed LOGIN_REQUIRED so the transport stops retrying.
        if (token) this.lastToken = token
        return token
      },
      afterCancelledEnable: token => { void this.disable(identity, token) }
    })
  }
  private updateGrants(grants: { id: string; controllerId: string; purpose?: 'desktop' }[]) {
    grants = grants.filter(grant => this.phoneAccess || grant.purpose === 'desktop')
    for (const grant of grants)
      if (this.deniedGrants.has(grant.id)) this.deniedGrants.set(grant.id, grant.controllerId)
    const previous = this.peers
    this.peers = new Set(grants.filter((grant) => !this.deniedPeers.has(grant.controllerId) && !this.deniedGrants.has(grant.id)).map((grant) => grant.controllerId))
    for (const peer of previous) if (!this.peers.has(peer)) this.subscriptions.clear(peer)
    this.grantPeers = new Map(grants.map((grant) => [grant.id, grant.controllerId]))
    const eligibleGrants = grants.filter(grant => !this.deniedPeers.has(grant.controllerId) && !this.deniedGrants.has(grant.id))
    const computerScopes = [...COMPUTER_DESKTOP_SCOPES] as import('../../shared/mobile-link-scopes').MobileLinkScope[]
    if (this.deps.platform === 'macos') computerScopes.push('desktop.unlock')
    for (const peer of this.authorities.sync(eligibleGrants, this.phoneAccess ? (this.desktopAccess ? MOBILE_REMOTE_SCOPES : MOBILE_DEFAULT_SCOPES) : undefined,
      this.computers.current() ? computerScopes : undefined)) this.permissionsChanged(peer)
    const api = this.api, generation = this.generation
    const eligible = () => this.phoneAccess && this.enabled && !this.sessionEnding && this.api === api && generation === this.generation &&
      [...this.grantPeers].some(([id, peer]) => !this.deniedGrants.has(id) && !this.deniedPeers.has(peer))
    if (api && eligible()) { this.notifications.start(api, eligible, value => {
      if (eligible() && value?.workboard?.available === true) this.workboard.start(api, eligible)
      else this.workboard.stop()
    }) }
    else { this.notifications.stop(); this.workboard.stop() }
  }
  private async setEnabled(value: boolean, keepGrants = false, desktopAccess = false, phoneAccess = true) {
    if (!value) {
      const identity = this.identity
      const token = this.lastToken
      this.stop()
      const generation = this.generation
      if (identity && token && !(await this.disable(identity, token)))
        if (generation === this.generation) this.error = 'CONNECTION_UNAVAILABLE'
      return this.status()
    }
    this.stop()
    const generation = this.generation
    const control = new AbortController()
    this.connectionAbort = control
    await sessionOperation(() => this.disconnecting, control.signal)
    if (generation !== this.generation) throw new Error('ACCOUNT_CHANGED')
    const state = await sessionOperation(() => this.deps.account.getState(), control.signal)
    if (generation !== this.generation) throw new Error('ACCOUNT_CHANGED')
    if (!hasKunAccountSession(state) || !state.user)
      throw new Error('LOGIN_REQUIRED')
    if (this.sessionEnding) throw new Error('ACCOUNT_CHANGED')
    await sessionOperation(() => this.deps.requireMembership(state.user!.id), control.signal)
    if (generation !== this.generation) throw new Error('ACCOUNT_CHANGED')
    this.observedOwner = state.user.id
    const owner = state.user.id,
      identity = await sessionOperation(() => this.deps.identity(owner), control.signal)
    if (generation !== this.generation) throw new Error('ACCOUNT_CHANGED')
    this.owner = owner
    this.identity = identity
    const api = this.createApi(identity, generation, control.signal)
    this.api = api
    await registerMobileHost(api, this.deps.name, this.deps.platform)
    // Offline logout or a crashed app may not have completed cloud cleanup, so a fresh start revokes
    // previous grants before it can obtain a relay ticket. Resuming a start the user left on keeps them.
    if (!keepGrants) await api.request('/devices/enabled', 'PUT', { enabled: false })
    const token = this.lastToken
    try {
      await api.request('/devices/enabled', 'PUT', { enabled: true })
      if (generation !== this.generation) throw new Error('ACCOUNT_CHANGED')
      if (desktopAccess) await this.deps.desktop?.configureRemoteAccess?.(true, () => generation === this.generation && !this.sessionEnding)
      if (generation !== this.generation) throw new Error('ACCOUNT_CHANGED')
      this.desktopAccess = desktopAccess
    } catch (error) {
      // An old enable request may finish after logout's disable request.
      // Repeat cleanup after that request settles, still with the old identity.
      if (token && !['vip_mobile_remote_required', REMOTE_MACHINE_LIMIT].includes((error as { code?: string })?.code ?? ''))
        await this.disable(identity, token)
      throw error
    }
    this.enabled = true
    this.phoneAccess = phoneAccess
    // Computer hosting is reconciled separately, after its own opt-out and Max checks.
    if (this.deps.computerAccess) await this.computers.advertise(api, false)
    if (generation !== this.generation) throw Error('ACCOUNT_CHANGED')
    if (this.phoneAccess) this.shared.start({ ownerAccountId: owner, hostDeviceId: identity.id,
      api: this.deps.sharedFetch ? this.createApi(identity, generation, control.signal, this.deps.sharedFetch) : api,
      current: () => this.enabled && generation === this.generation && !this.sessionEnding })
    if (this.phoneAccess) this.phones.watch(api, peer => !this.deniedPeers.has(peer), async () => {
      this.directory.invalidate()
      return this.status()
    })
    let peersListedAt = -Infinity
    const withQuota = <T>(request: Promise<T>, epoch: number) => request.catch(error => {
      if (error?.code === REMOTE_MACHINE_LIMIT && generation === this.generation && epoch === this.transportEpoch) {
        this.stopAccountHost(owner)
        this.error = REMOTE_MACHINE_LIMIT
      }
      throw error
    })
    const refreshPeers = async (epoch: number, signal?: AbortSignal) => {
      const grantsVersion = this.grantsVersion
      const { grants } = await this.computers.grants(api, signal)
      this.transportCurrent(generation, epoch, signal)
      if (grantsVersion !== this.grantsVersion) return
      this.updateGrants(grants)
      peersListedAt = Date.now()
    }
    const transport: ClientDependencies = {
      ticket: async (signal?: AbortSignal) => {
        const started = Date.now(), epoch = ++this.transportEpoch
        const [ticket] = await Promise.all([
          withQuota(api.request<{ url: string; ticket: string }>('/relay-tickets', 'POST', undefined, false, signal), epoch),
          refreshPeers(epoch, signal)
        ])
        this.transportCurrent(generation, epoch, signal)
        this.authorizeUntil(started + 60000)
        return ticket
      },
      renew: async (signal?: AbortSignal, pairingHints?: boolean) => {
        const started = Date.now(), epoch = this.transportEpoch
        // Lease renewal must never wait behind noncritical grants/UI metadata.
        const checkPairing = pairingHints && (this.phoneAccess || this.computers.active)
        const result = await withQuota(api.renew(signal, checkPairing), epoch)
        this.transportCurrent(generation, epoch, signal)
        // The transport reports the server's membership-capped expiry through leaseChanged.
        if (Date.now() - peersListedAt < PEER_LIST_INTERVAL_MS) return result
        peersListedAt = Date.now()
        void refreshPeers(epoch, signal).catch(() => {
          if (generation === this.generation && epoch === this.transportEpoch)
            this.deps.diagnostic?.('PEER_METADATA_REFRESH_FAILED')
        })
        return result
      },
      pairingSnapshot: (pending: readonly ('desktop' | 'workbench')[] | undefined) => {
        if (generation !== this.generation) return
        this.leaseChecksPairings = pending !== undefined
        this.phones.setCovered(this.leaseChecksPairings)
        this.computers.setCovered(this.leaseChecksPairings)
        for (const purpose of pending ?? []) this.pairingHint(purpose)
      },
      socket: this.deps.socket,
      budget: this.requestBudget,
      leaseChanged: (expiresAt: number) => {
        if (generation === this.generation && this.online) this.authorizeUntil(expiresAt)
        if (generation === this.generation && this.computers.active) void this.computers.renewIfDue().then(allowed => {
          if (!allowed && generation === this.generation) this.fenceComputerMembership(this.computers.downgraded)
        })
      },
      relay: (notice: RelayNotice) => {
        if (generation === this.generation) this.relayNotice(notice, () => refreshPeers(this.transportEpoch))
      },
      state: (online: boolean, reason?: string) => {
        if (generation === this.generation) {
          this.online = online
          this.directory.invalidate()
          this.leaseChecksPairings = false
          this.phones.setCovered(false); this.computers.setCovered(false)
          if (reason === 'VIP_REQUIRED') this.error = 'VIP_REQUIRED'
          if (online) this.error = undefined
          if (online) {
            this.authorizationId = randomUUID()
            this.phones.reconnect(); this.computers.reconnect()
            notifyReconnectedPeers(this.peers, this.client, this.deps.diagnostic)
          }
          else {
            const transient = /^(SOCKET_ERROR|SOCKET_CLOSED(_1006|_4410)?|PONG_TIMEOUT|HEARTBEAT_FAILED|SEND_FAILED|RECONNECT_REQUIRED)$/.test(reason ?? '')
            this.fenceTransport(transient ? 'signaling_lost' : 'transport_closed')
          }
        }
      },
      frame: (frame: Frame) => {
        if (generation === this.generation) void this.receive(frame, generation)
      },
      diagnostic: (code, details) => {
        if (generation === this.generation) this.deps.diagnostic?.(code, details)
      }
    }
    this.client = this.deps.createClient?.(transport) ?? new RemoteClient(transport)
    this.client.start()
    return this.status()
  }
  async confirm(id: string, rawScopes?: unknown) {
    const computer = this.computerPairings.has(id)
    const chosen = computer ? computerDesktopScopes(rawScopes) : mobileLinkScopes(rawScopes ?? (this.desktopAccess ? MOBILE_REMOTE_SCOPES : MOBILE_DEFAULT_SCOPES))
    const scopes = !computer && this.desktopAccess ? mobileLinkScopes([...new Set([...chosen, ...COMPUTER_DESKTOP_SCOPES])]) : chosen
    if (!/^[a-f0-9-]{36}$/.test(id) || !this.api) throw new Error('INVALID_PAIRING')
    const generation = this.generation, peer = this.pairingPeers.get(id)
    if (computer) await this.computers.requireMax()
    await this.deps.requireMembership(this.owner!)
    if (generation !== this.generation) throw new Error('ACCOUNT_CHANGED')
    await this.api.request((computer ? '/desktop' : '') + '/pairings/' + id + '/confirm', 'POST')
    if (generation !== this.generation) throw new Error('ACCOUNT_CHANGED')
    ++this.grantsVersion
    if (peer) {
      this.deniedPeers.delete(peer)
      for (const [grantId, controllerId] of this.deniedGrants)
        if (controllerId === peer) this.deniedGrants.delete(grantId)
    }
    const status = await this.status()
    if (generation !== this.generation) throw new Error('ACCOUNT_CHANGED')
    const grant = peer ? status.grants.find((grant) => grant.controllerId === peer && this.grantPeers.get(grant.id) === peer) : undefined
    const defaults = this.phoneAccess ? (this.desktopAccess ? MOBILE_REMOTE_SCOPES : MOBILE_DEFAULT_SCOPES) : ['personal']
    if (grant && this.authorities.set(peer!, grant.id, scopes)) this.permissionsChanged(peer!)
    else if ((computer || scopes.join(',') !== defaults.join(',')) && !grant) throw new Error('AUTHORIZATION_NOT_READY')
    return { ...status, grants: status.grants.map((g) => ({ ...g, scopes: this.authorities.scopes(g.controllerId, g.id) })) }
  }
  async setScopes(id: string, rawScopes: unknown) {
    const generation = this.generation
    const peer = this.grantPeers.get(id)
    const scopes = this.authorities.purpose(peer ?? '', id) === 'desktop' ? computerDesktopScopes(rawScopes) : mobileLinkScopes(rawScopes)
    if (!this.enabled || !peer || this.deniedGrants.has(id)) throw new Error('INVALID_GRANT')
    const authority = this.authorities.identity('', peer, id)
    const currentScopes = this.authorities.scopes(peer, id)
    const verify = () => {
      if (generation !== this.generation || this.sessionEnding || !this.enabled) throw Error('ACCOUNT_CHANGED')
      if (this.grantPeers.get(id) !== peer || this.deniedGrants.has(id) || this.authorities.identity('', peer, id) !== authority)
        throw Error('INVALID_GRANT')
    }
    if (scopes.length && this.authorities.purpose(peer, id) === 'desktop') {
      await this.computers.requireMax(); verify()
    }
    if (scopes.some(scope => !currentScopes.includes(scope))) {
      await this.deps.requireMembership(this.owner!)
      // Neither membership check may overwrite a concurrent reduction or revocation.
      verify()
    }
    if (this.authorities.set(peer, id, scopes)) this.permissionsChanged(peer)
    return this.status()
  }
  htmlSyncTarget(grantId: string) {
    const peer = this.grantPeers.get(grantId)
    const authority = peer && this.peerAuthority(peer)
    if (!this.owner || !this.enabled || !this.phoneAccess || this.sessionEnding || !peer || !this.peers.has(peer) || this.deniedGrants.has(grantId)) return
    if (!authority || authority.grantId !== grantId || authority.purpose || !authority.scopes.includes('personal')) return
    return { accountId: this.owner, grantId, authority: authority.id }
  }
  private peerAuthority(peer: string) {
    const grantId = [...this.grantPeers].find(([, controllerId]) => controllerId === peer)?.[0]
    return { grantId, id: this.authorities.identity(this.authorizationId, peer, grantId),
      purpose: this.authorities.purpose(peer, grantId),
      syncKey: this.authorities.identity('', peer, grantId), scopes: this.authorities.scopes(peer, grantId) }
  }
  private permissionsChanged(peer: string) {
    this.deps.desktop?.authorityChanged(peer)
    this.deps.terminal?.authorityChanged(peer)
    ++this.grantsVersion
    this.directory.invalidate()
    this.subscriptions.clear(peer)
    if (this.online && this.peers.has(peer)) {
      try { this.client?.send({ kind: 'resync_required', id: randomUUID(), dst: peer, payload: { reason: 'permissions_changed' } }) }
      catch { this.deps.diagnostic?.('PEER_RESYNC_FAILED') }
    }
  }
  async revoke(id: string) {
    if (!/^[a-f0-9-]{36}$/.test(id) || !this.api)
      throw new Error('INVALID_GRANT')
    const peer = this.grantPeers.get(id)
    ++this.grantsVersion
    this.deniedGrants.set(id, peer)
    if (peer) {
      this.deps.desktop?.authorityChanged(peer)
      this.deps.terminal?.authorityChanged(peer)
      this.peers.delete(peer)
      this.deniedPeers.add(peer)
      this.authorities.remove(peer)
    }
    this.grantPeers.delete(id)
    if (!this.grantPeers.size) { this.notifications.stop(); this.workboard.stop() }
    this.subscriptions.clear()
    await this.api.request('/grants/' + id, 'DELETE')
    return this.status()
  }
  private async receive(frame: Frame, generation: number) {
    if (Object.hasOwn(frame, 'shared')) return
    const src = frame.src
    if (
      !src ||
      !this.online ||
      Date.now() >= this.authorizationExpiresAt ||
      !this.peers.has(src)
    )
      return
    if (frame.kind === 'subscribe') {
      const authority = this.peerAuthority(src)
      if (authority.purpose === 'desktop') return
      void this.subscriptions.subscribe(src, frame.payload, { accountId: this.owner!, deviceId: src,
        authorizationId: authority.id, syncKey: authority.syncKey, scopes: authority.scopes }).catch(() => {})
      return
    }
    if (frame.kind !== 'invoke' || !frame.id) return
    const authority = this.peerAuthority(src)
    const epoch = this.transportEpoch, terminalLease = this.authorizationLease
    const current = () => generation === this.generation && epoch === this.transportEpoch && this.online && Date.now() < this.authorizationExpiresAt &&
      authority.id === this.peerAuthority(src).id && this.peers.has(src) && (authority.purpose !== 'desktop' || this.computers.current())
    await dispatchMobileInvoke(frame, src, authority, current, { link: this.deps, owner: this.owner, hostId: this.identity?.id, api: this.api,
      filePeers: this.filePeers, requestBudget: this.requestBudget, totalRequestBudget: this.totalRequestBudget, shared: this.shared, subscriptions: this.subscriptions,
      authorizationRemaining: () => Math.max(0, this.authorizationExpiresAt - Date.now()),
      terminalAuthorizationRemaining: () => Math.max(0, terminalLease.expiresAt - Date.now()), send: value => this.client?.send(value) })
  }
  private fenceComputerMembership(downgraded: boolean) {
    for (const [id, peer] of this.grantPeers) if (this.authorities.purpose(peer, id) === 'desktop') {
      if (downgraded && this.authorities.set(peer, id, [])) this.permissionsChanged(peer)
      else this.deps.desktop?.authorityChanged(peer)
    }
  }
  async enableComputerAccess(enabled: boolean, automatic = false) {
    if (!this.deps.computerAccess || !this.deps.desktop) throw Error('DESKTOP_UNSUPPORTED')
    let operation = ++this.computerAccessOperation
    const initialGeneration = this.generation
    const current = () => { if (operation !== this.computerAccessOperation) throw Error('ACCOUNT_CHANGED') }
    if (enabled) {
      await requireComputerRemote(this.deps.account, this.deps.fetch, this.deps.origin)
      current()
      if (initialGeneration !== this.generation) throw Error('ACCOUNT_CHANGED')
    }
    if (!enabled) {
      this.computers.reset()
      await this.deps.desktop.configureRemoteAccess(false)
    }
    if (enabled && !this.enabled) {
      const starting = this.enable(true, true, false, false)
      // enable() synchronously fences the previous host before its first await.
      operation = this.computerAccessOperation
      await starting
    }
    current()
    if (!this.api) return this.status()
    const api = this.api, generation = this.generation
    if (enabled) await this.deps.desktop.configureRemoteAccess(true, () => generation === this.generation && operation === this.computerAccessOperation,
      automatic ? 'computer-auto' : 'computer')
    current()
    if (generation !== this.generation) throw Error('ACCOUNT_CHANGED')
    await this.computers.advertise(api, enabled, true, this.owner)
    current()
    if (generation !== this.generation) throw Error('ACCOUNT_CHANGED')
    if (enabled) this.computers.watch(api, peer => !this.deniedPeers.has(peer), async () => {
      if (!this.online) this.client?.resume()
      ++this.grantsVersion; this.directory.invalidate()
      return this.status()
    }, downgraded => { if (generation === this.generation) this.fenceComputerMembership(downgraded) })
    if (!enabled) for (const [id, peer] of this.grantPeers) if (this.authorities.purpose(peer, id) === 'desktop') {
      this.authorities.remove(peer); this.peers.delete(peer)
    }
    ++this.grantsVersion; this.directory.invalidate()
    if (!enabled && !this.phoneAccess) return this.enable(false)
    return this.status()
  }
}
