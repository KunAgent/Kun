import { kunFetch } from '../kun-client-http'
import { personalRemoteFetch, resetRegionalApi, routePersonalRelay } from '../regional-api'
import { desktopHelperAvailable } from '../remote-desktop/native-input'
import { desktopPlatform } from '../remote-desktop/platform'
import { controlRuntimeHost } from '../control-host/runtime-host'
import { registerControlPackage } from '../control-package/register'
import { registerComputerAccess } from '../computer-access/register'
import { readAccountEntitlements, readMembershipDisplay, requireAccountFeature } from '../account-entitlements'
import { computerRemoteAllowed } from '../../shared/computer-membership'
import { transferSharedFiles } from './share-file-services'
import { MobileDesktopSchedules } from './desktop-schedules'
import { app, ipcMain, net, powerMonitor } from 'electron'
import { hostname, networkInterfaces } from 'node:os'
import { join } from 'node:path'
import type { ArtAccountAccess } from '../art-assets/account-access'
import type { RegisterAppIpcHandlersOptions } from '../ipc/app-ipc-handler-options'
import { assertTrustedWorkbenchSender, parseIpcPayload } from '../ipc/app-ipc-handler-utils'
import { MOBILE_LINK_CHANNELS as channels } from '../../shared/mobile-link'
import { ACCOUNT_COMPUTERS_CHANNELS as accountComputersChannels } from '../../shared/account-computers'
import {
  WORKBOARD_COMPLETION_ATTENTION_CHANNEL,
  workboardCompletionAttentionSchema,
  type WorkboardCompletionAttention
} from '../../shared/workboard-attention'
import { hasKunAccountSession } from '../../shared/kun-account'
import { loadIdentity, resetIdentity } from './identity'
import { MobileLinkService, type LinkDependencies } from './service'
import { transferFiles } from './files'
import { MobileLinkRecovery } from './recovery'
import { createRuntimeOriginWorkspace, createRuntimeTerminalDirectory, createRuntimeTerminalFolder } from './terminal-origin'
import { createSimulatorEngine } from '../remote-simulator/engine'
import { RelayPreference } from './relay-preference'
import { ComputerGrantPreferences } from './computer-grant-preferences'
import { MobileRelayResume } from './relay-resume'
import { logInfo, logWarn } from '../logger'
import { MobileLinkSockets } from './socket'
import { registerDirectLink } from './direct-register'
import { registerDesktopHtmlFileSync } from './html-file-sync'
import { createDesktopEngine } from '../remote-desktop/engine'
import { DesktopIceClient } from './desktop-ice'
import { createTerminalEngine } from '../remote-terminal/engine'
import { AccountComputers } from './account-computers'
const networkKey = () => Object.entries(networkInterfaces()).flatMap(([name, addresses]) =>
  (addresses ?? []).filter((address) => !address.internal && !address.address.startsWith('fe80:'))
    .map((address) => name + ':' + address.family + ':' + address.address)).sort().join('|')
const DIAGNOSTIC_CODES = new Set([
  'CONNECTING', 'TICKET_READY', 'CONNECTED', 'RETRY_SCHEDULED', 'RECONNECT_REQUIRED', 'RENEWED', 'RENEW_RETRY', 'APPLICATION_CALLBACK_FAILED',
  'CONNECT_TIMEOUT', 'CONNECT_FAILED', 'SEND_FAILED', 'SOCKET_OPENED', 'SOCKET_OPEN_TIMEOUT', 'HELLO_TIMEOUT', 'PROTOCOL_ERROR',
  'SOCKET_ERROR', 'SOCKET_CLOSED', 'LEASE_EXPIRED', 'AUTHORIZATION_REJECTED', 'VIP_REQUIRED',
  'PONG_TIMEOUT', 'HEARTBEAT_FAILED', 'HOST_SUSPENDED', 'HOST_RESUMED', 'HOST_CLOCK_GAP',
  'NETWORK_ONLINE', 'NETWORK_CHANGED', 'NETWORK_RECOVERY', 'NETWORK_HINT_CHECK', 'LOCAL_LEASE_EXPIRED',
  'PEER_METADATA_REFRESH_FAILED', 'PEER_RESYNC_FAILED',
  'NOTIFICATIONS_UNAVAILABLE', 'NOTIFICATION_POST_FAILED', 'NOTIFICATION_STREAM_RETRY',
  'SHARE_CAPABILITIES_UNAVAILABLE', 'SHARE_METADATA_UNAVAILABLE', 'SHARE_AUTHORIZATION_UNAVAILABLE', 'SHARE_CONNECTED', 'SHARE_RENEWED', 'SHARE_PONG_TIMEOUT', 'SHARE_RENEW_RETRY',
  'WSS_PROXY', 'WSS_DIRECT', 'WSS_PROXY_RESOLUTION_FAILED',
  'RELAY_PATH_SELECTED', 'RELAY_PATH_DEFAULT', 'RELAY_PATH_FAILOVER', 'RELAY_PATH_OBSERVE_FASTER', 'RELAY_PATH_OBSERVE_DEFAULT',
  'RELAY_RESUMED', 'RELAY_RESUME_RETRY', 'RELAY_PREFERENCE_FAILED', 'DEVICE_AUTHORIZATION_REQUIRED', 'COMPUTER_HOST_START_FAILED'
])
export function registerMobileLink(
  options: RegisterAppIpcHandlersOptions,
  account: ArtAccountAccess
) {
  const diagnostic: NonNullable<LinkDependencies['diagnostic']> = (code, details) => {
    if (!/^[A-Z0-9_]{1,64}$/.test(code) ||
        (!DIAGNOSTIC_CODES.has(code) && !/^SOCKET_CLOSED_[1-4][0-9]{3}$/.test(code))) return
    const safe: Record<string, number> = {}
    for (const key of ['attempt', 'elapsedMs', 'delayMs'] as const)
      if (Number.isFinite(details?.[key]) && details![key]! >= 0)
        safe[key] = Math.min(1e9, details![key]!)
    const log = code.startsWith('RELAY_PATH_') || ['CONNECTING', 'TICKET_READY', 'SOCKET_OPENED', 'CONNECTED', 'RENEWED', 'WSS_PROXY', 'WSS_DIRECT', 'NETWORK_HINT_CHECK', 'RELAY_RESUMED'].includes(code) ? logInfo : logWarn
    log('mobile-link', code, Object.keys(safe).length ? safe : undefined)
  }
  registerControlPackage(options, account)
  const sockets = new MobileLinkSockets(undefined, diagnostic)
  const links = join(app.getPath('userData'), 'mobile-link')
  const computerPreferences = new ComputerGrantPreferences(links)
  const desktopSchedules = new MobileDesktopSchedules(options)
  const desktopIce = new DesktopIceClient({ account, origin: 'https://api-kun-server.com',
    identity: owner => loadIdentity(join(links, owner, 'identity.enc')),
    fetch: personalRemoteFetch,
    diagnostic: value => (value.event === 'ice_ready' ? logInfo : logWarn)('remote-desktop', 'Desktop ICE request.', value)
  })
  const desktop = createDesktopEngine(authority => desktopIce.request(authority), async (authority, resource) => {
    const lease = await options.acquireRuntimeRequestLease()
    if (!authority.current()) throw Error('DESKTOP_AUTHORITY_CHANGED')
    const response = await lease.request('/v1/remote/invoke', 'POST', JSON.stringify({ accountId: authority.accountId,
      deviceId: authority.deviceId, authorizationId: authority.authorizationId, scopes: authority.scopes,
      call: { method: `${resource.kind}.history`, params: resource.kind === 'code' ? { threadId: resource.id } : { agentId: resource.id }, requestId: crypto.randomUUID(), expiresAt: Date.now() + 15000 } }))
    if (!response.ok || !authority.current()) throw Error('DESKTOP_AUTHORITY_CHANGED')
  }, computerPreferences.unlockPreference, computerPreferences.windowPreference)
  const terminal = createTerminalEngine({
    invoke: async (call, authority) => {
      const lease = await options.acquireRuntimeRequestLease()
      if (!authority.current()) throw Error('TERMINAL_AUTHORITY_CHANGED')
      const response = await lease.request('/v1/remote/invoke', 'POST', JSON.stringify({ accountId: authority.accountId,
        deviceId: authority.deviceId, authorizationId: authority.authorizationId, scopes: authority.scopes,
        call: { ...call, requestId: crypto.randomUUID(), expiresAt: Date.now() + 15000 } }))
      if (!response.ok || !authority.current()) throw Error('TERMINAL_ORIGIN_UNAVAILABLE')
      return JSON.parse(response.body)
    },
    readWorkspace: createRuntimeOriginWorkspace(options), readDirectory: createRuntimeTerminalDirectory(options),
    resolveFolder: createRuntimeTerminalFolder(options)
  })
  const simulatorOrigin = createRuntimeOriginWorkspace(options)
  const simulator = createSimulatorEngine(async (origin, authority) => {
    if (!await simulatorOrigin(origin, authority)) throw Error('SIMULATOR_ORIGIN_UNAVAILABLE')
  })
  let completionAttention: WorkboardCompletionAttention = {}
  const serviceDependencies: LinkDependencies = {
    simulator,
    createClient: deps => controlRuntimeHost().relay(routePersonalRelay(deps)),
    account,
    requireMembership: (owner) => requireAccountFeature(account, personalRemoteFetch, 'mobileRemote', owner),
    origin: 'https://api-kun-server.com',
    name: hostname(),
    appVersion: app.getVersion(),
    computerAccess: desktopHelperAvailable(),
    computerPreferences,
    platform: desktopPlatform(),
    identity: (owner) => loadIdentity(join(links, owner, 'identity.enc')),
    fetch: personalRemoteFetch,
    sharedFetch: personalRemoteFetch === kunFetch ? undefined : kunFetch,
    socket: (url, headers) => sockets.open(url, headers),
    lease: options.acquireRuntimeRequestLease,
    completionAttention: () => completionAttention,
    queueChanged: (threadId) => {
      const win = options.getMainWindow()
      if (win && !win.isDestroyed()) win.webContents.send(channels.queueChanged, threadId)
    },
    completionRead: (threadId, turnId) => {
      const win = options.getMainWindow()
      if (win && !win.isDestroyed()) win.webContents.send(channels.completionRead, threadId, turnId)
    },
    diagnostic,
    desktop,
    terminal,
    desktopSchedules: (method, params, scope, lease) => desktopSchedules.invoke(method, params, scope, lease),
    sharedFiles: transferSharedFiles,
    files: transferFiles
  }
  const service = new MobileLinkService(serviceDependencies)
  ipcMain.handle(WORKBOARD_COMPLETION_ATTENTION_CHANNEL, (event, payload: unknown) => {
    assertTrustedWorkbenchSender(event, options.getMainWindow)
    completionAttention = parseIpcPayload(
      WORKBOARD_COMPLETION_ATTENTION_CHANNEL,
      workboardCompletionAttentionSchema,
      payload
    )
    service.workboardAttentionChanged()
    return { applied: true }
  })
  const preference = new RelayPreference(links)
  const resume = new MobileRelayResume({ account, relay: service, preference, diagnostic,
    computer: serviceDependencies.computerAccess ? {
      computerAllowed: owner => preference.computerAllowed(owner),
      setComputerAllowed: (owner, allowed) => preference.setComputerAllowed(owner, allowed),
      enable: (enabled, automatic) => service.enableComputerAccess(enabled, automatic)
    } : undefined })
  let changingIdentity = false
  const computers = registerComputerAccess(options, account, enabled => {
    if (enabled && changingIdentity) throw Error('OPERATION_IN_PROGRESS')
    return resume.manualComputer(enabled)
  })
  const stopRemovedComputer = async (owner: string) => {
    service.stopAccountHost(owner)
    await Promise.all([resume.localComputerRemoved(owner), computers?.stopRemovedComputer()])
  }
  const accountComputers = new AccountComputers({
    account, fetch: serviceDependencies.fetch, origin: serviceDependencies.origin,
    name: serviceDependencies.name, platform: serviceDependencies.platform, identity: serviceDependencies.identity,
    stopCurrent: stopRemovedComputer,
    replaceIdentity: async (owner, current) => {
      await stopRemovedComputer(owner)
      await current()
      await computers?.resetIdentity(owner)
      await current()
      return resetIdentity(join(links, owner, 'identity.enc'))
    }
  })
  async function changeIdentity<T>(work: () => Promise<T>) {
    if (changingIdentity) throw Error('OPERATION_IN_PROGRESS')
    changingIdentity = true
    try { return await work() } finally { changingIdentity = false }
  }
  ipcMain.handle(accountComputersChannels.list, event => {
    assertTrustedWorkbenchSender(event, options.getMainWindow)
    return accountComputers.list()
  })
  ipcMain.handle(accountComputersChannels.addCurrent, event => {
    assertTrustedWorkbenchSender(event, options.getMainWindow)
    return changeIdentity(() => accountComputers.addCurrent())
  })
  ipcMain.handle(accountComputersChannels.remove, (event, id: unknown) => {
    assertTrustedWorkbenchSender(event, options.getMainWindow)
    return changeIdentity(() => accountComputers.remove(id))
  })
  const direct = registerDirectLink(options, { ...serviceDependencies, fetch: kunFetch }, links)
  registerDesktopHtmlFileSync(options, service, direct)
  const recovery = new MobileLinkRecovery({
    online: () => net.isOnline(), network: networkKey,
    suspend: () => service.suspend(), reconnect: (reason) => {
      resetRegionalApi()
      service.reconnect(reason)
      resume.recover()
    },
    power: (listener) => {
      const suspend = () => listener('suspend'), resume = () => listener('resume')
      powerMonitor.on('suspend', suspend)
      powerMonitor.on('resume', resume)
      return () => {
        powerMonitor.removeListener('suspend', suspend)
        powerMonitor.removeListener('resume', resume)
      }
    }
  })
  ipcMain.handle(channels.reconnect, (event) => {
    assertTrustedWorkbenchSender(event, options.getMainWindow)
    if (changingIdentity) throw Error('OPERATION_IN_PROGRESS')
    return resume.manual(true)
  })
  ipcMain.handle(channels.entitlements, (event, mode?: unknown) => {
    assertTrustedWorkbenchSender(event, options.getMainWindow)
    const request: typeof fetch = personalRemoteFetch
    if (mode !== undefined && mode !== 'display') throw new Error('INVALID_VALUE')
    const read = mode === 'display' ? readMembershipDisplay : readAccountEntitlements
    return read(account, request).then(value => {
      // A display result can wake a pending retry. enableComputerAccess verifies Max live.
      if (computerRemoteAllowed(value)) resume.computerMembershipAvailable(value.userId)
      return value
    })
  })
  ipcMain.handle(channels.status, (event, passive?: boolean) => {
    assertTrustedWorkbenchSender(event, options.getMainWindow)
    return service.status(passive === true).then(status => ({ ...status, computerStarting: resume.computerStarting }))
  })
  ipcMain.handle(channels.enable, (event, value) => {
    assertTrustedWorkbenchSender(event, options.getMainWindow)
    if (typeof value !== 'boolean') throw new Error('INVALID_VALUE')
    if (value && changingIdentity) throw new Error('OPERATION_IN_PROGRESS')
    return resume.manual(value)
  })
  ipcMain.handle(channels.resetIdentity, async (event) => {
    assertTrustedWorkbenchSender(event, options.getMainWindow)
    return changeIdentity(async () => {
      const state = await account.getState()
      if (!hasKunAccountSession(state) || !state.user) throw new Error('LOGIN_REQUIRED')
      const status = await service.status()
      if (status.enabled || status.starting || status.error !== 'DEVICE_AUTHORIZATION_REQUIRED')
        throw new Error('INVALID_IDENTITY_RESET')
      await resume.manual(false, false)
      const current = await account.getState()
      if (!hasKunAccountSession(current) || current.user?.id !== state.user.id) throw new Error('ACCOUNT_CHANGED')
      await computers?.resetIdentity(state.user.id)
      await resetIdentity(join(links, state.user.id, 'identity.enc'))
      const latest = await account.getState()
      if (!hasKunAccountSession(latest) || latest.user?.id !== state.user.id) throw new Error('ACCOUNT_CHANGED')
      return service.status()
    })
  })
  ipcMain.handle(channels.confirm, (event, id, scopes) => {
    assertTrustedWorkbenchSender(event, options.getMainWindow)
    return service.confirm(id, scopes)
  })
  ipcMain.handle(channels.setScopes, (event, id, scopes) => {
    assertTrustedWorkbenchSender(event, options.getMainWindow)
    return service.setScopes(id, scopes)
  })
  ipcMain.handle(channels.revoke, async (event, id) => {
    assertTrustedWorkbenchSender(event, options.getMainWindow)
    try { return await service.revoke(id) }
    catch (error) {
      // A failed cloud deletion must not restore this phone's default desktop rights on restart.
      await resume.manual(false, false).catch(() => {})
      throw error
    }
  })
  ipcMain.handle(channels.desktopStatus, event => { assertTrustedWorkbenchSender(event, options.getMainWindow); return desktop.status() })
  ipcMain.handle(channels.desktopConfigure, (event, value) => { assertTrustedWorkbenchSender(event, options.getMainWindow); return desktop.configure(value) })
  ipcMain.handle(channels.desktopStop, event => { assertTrustedWorkbenchSender(event, options.getMainWindow); return desktop.stopAll('host_user_ended') })
  app.once('before-quit', () => { recovery.dispose(); resume.dispose(); sockets.dispose() })
}
