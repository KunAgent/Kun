import { app, ipcMain } from 'electron'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { DirectHost } from './direct-host'
import { DirectStore, directConfiguration } from './direct-store'
import type { LinkDependencies } from './service-dependencies'
import type { RegisterAppIpcHandlersOptions } from '../ipc/app-ipc-handler-options'
import { assertTrustedWorkbenchSender } from '../ipc/app-ipc-handler-utils'
import { DIRECT_LINK_CHANNELS as channels } from '../../shared/direct-link'
import { directOwner } from './direct-owner'
import { createDesktopEngine } from '../remote-desktop/engine'
import { createTerminalEngine } from '../remote-terminal/engine'
import { createRuntimeOriginWorkspace, createRuntimeTerminalDirectory } from './terminal-origin'
import { createSimulatorEngine } from '../remote-simulator/engine'
import { logWarn } from '../logger'

export function registerDirectLink(options: RegisterAppIpcHandlersOptions, base: LinkDependencies, root: string) {
  let owner: string | null = null
  let host: DirectHost
  const invoke = async (call: { method: string; params: Record<string, unknown> }, authority: { accountId: string; deviceId: string; authorizationId: string; scopes: readonly string[]; current(): boolean }) => {
    const lease = await options.acquireRuntimeRequestLease()
    if (!authority.current()) throw Error('AUTHORIZATION_REJECTED')
    const response = await lease.request('/v1/remote/invoke', 'POST', JSON.stringify({ accountId: authority.accountId,
      deviceId: authority.deviceId, authorizationId: authority.authorizationId, scopes: authority.scopes,
      call: { ...call, requestId: randomUUID(), expiresAt: Date.now() + 15000 } }))
    if (!response.ok || !authority.current()) throw Error('AUTHORIZATION_REJECTED')
    return JSON.parse(response.body)
  }
  const desktop = createDesktopEngine(async authority => (await host.iceConfiguration(authority.authorizationId)).iceServers, async (authority, resource) => {
    await invoke({ method: `${resource.kind}.history`, params: resource.kind === 'code' ? { threadId: resource.id } : { agentId: resource.id } }, authority)
  })
  const terminal = createTerminalEngine({ invoke, readWorkspace: createRuntimeOriginWorkspace(options), readDirectory: createRuntimeTerminalDirectory(options) })
  const simulatorOrigin = createRuntimeOriginWorkspace(options)
  const simulator = createSimulatorEngine(async (origin, authority) => {
    if (!await simulatorOrigin(origin, authority)) throw Error('SIMULATOR_ORIGIN_UNAVAILABLE')
  })
  const store = (id: string) => {
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(id)) throw Error('INVALID_OWNER')
    return new DirectStore(join(root, id, 'direct.enc'))
  }
  host = new DirectHost({ root, owner: () => owner, link: { ...base, desktop, terminal, simulator },
    read: id => store(id).read(), write: (id, value) => store(id).write(value), revoke: (id, grant) => store(id).revoke(grant), validate: directConfiguration })
  const switchOwner = async (next: string | null) => {
    if (next === owner) return
    owner = next
    await host.endSession()
    if (next && owner === next) await host.restore()
  }
  let observed = false
  const observe = (state: Awaited<ReturnType<LinkDependencies['account']['getState']>>) => {
    observed = true
    void switchOwner(directOwner(state)).catch(() => logWarn('mobile-link', 'DIRECT_RESTORE_FAILED'))
  }
  const release = base.account.onState(observe)
  const ending = base.account.onSessionEnding?.(() => { observed = true; return switchOwner(null) })
  void base.account.getState().then(state => { if (!observed) observe(state) }).catch(() => {})
  ipcMain.handle(channels.status, event => { assertTrustedWorkbenchSender(event, options.getMainWindow); return host.status() })
  ipcMain.handle(channels.retry, async event => { assertTrustedWorkbenchSender(event, options.getMainWindow); await host.restore(); return host.status() })
  ipcMain.handle(channels.configure, (event, value) => { assertTrustedWorkbenchSender(event, options.getMainWindow); return host.configure(value) })
  ipcMain.handle(channels.pair, (event, scopes, relay) => { assertTrustedWorkbenchSender(event, options.getMainWindow); return host.pair(scopes, relay === true) })
  ipcMain.handle(channels.revoke, (event, id) => { assertTrustedWorkbenchSender(event, options.getMainWindow); return host.revoke(id) })
  app.once('before-quit', () => { observed = true; release(); ending?.(); owner = null; void host.endSession() })
  return host
}
