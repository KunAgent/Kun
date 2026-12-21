import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RemoteClient, type Socket } from '@kun/remote-protocol'
import type { LinkDependencies } from './service'
import type { MobileLinkStatus } from '../../shared/mobile-link'
const mock = vi.hoisted(() => ({
  handlers: new Map<string, (...args: any[]) => any>(),
  power: new Map<string, () => void>(),
  quit: undefined as undefined | (() => void), online: true, address: '192.0.2.1', remembered: false,
  deps: undefined as LinkDependencies | undefined,
  status: vi.fn<() => Promise<MobileLinkStatus>>(), enable: vi.fn(), confirm: vi.fn(),
  resetIdentity: vi.fn(),
  revoke: vi.fn(), setScopes: vi.fn(), suspend: vi.fn(), reconnect: vi.fn(), dispose: vi.fn(),
  trusted: vi.fn(), info: vi.fn(), warn: vi.fn()
}))
vi.mock('electron', () => ({
  app: {
    getVersion: () => '2.3.4',
    getPath: () => '/tmp/mobile-link-test',
    getAppPath: () => '/tmp/mobile-link-test/app',
    once: (_event: string, callback: () => void) => { mock.quit = callback }
  },
  ipcMain: { handle: (channel: string, callback: (...args: any[]) => any) => mock.handlers.set(channel, callback) },
  net: { isOnline: () => mock.online, fetch: vi.fn() },
  powerMonitor: {
    on: (event: string, callback: () => void) => mock.power.set(event, callback),
    removeListener: (event: string, callback: () => void) => {
      if (mock.power.get(event) === callback) mock.power.delete(event)
    }
  }
}))
vi.mock('node:os', () => ({ hostname: () => 'desktop',
  networkInterfaces: () => ({ en0: [{ address: mock.address, family: 'IPv4', internal: false }] }) }))
vi.mock('../ipc/app-ipc-handler-utils', () => ({ assertTrustedWorkbenchSender: mock.trusted }))
vi.mock('../logger', () => ({ logInfo: mock.info, logWarn: mock.warn }))
vi.mock('./direct-register', () => ({ registerDirectLink: () => ({}) }))
vi.mock('./files', () => ({ transferFiles: vi.fn() }))
vi.mock('../computer-access/register', () => ({ registerComputerAccess: vi.fn() }))
vi.mock('./share-file-services', () => ({ transferSharedFiles: vi.fn() }))
vi.mock('./identity', () => ({ loadIdentity: vi.fn(), resetIdentity: mock.resetIdentity }))
vi.mock('./socket', () => ({ MobileLinkSockets: class { open = vi.fn(); dispose = vi.fn() } }))
vi.mock('./relay-preference', () => ({ RelayPreference: class {
  remembered = async () => mock.remembered
  remember = async () => { mock.remembered = true }
  forget = async () => { mock.remembered = false }
} }))
vi.mock('./service', () => ({ MobileLinkService: class {
  constructor(deps: LinkDependencies) { mock.deps = deps }
  status = mock.status
  enable = mock.enable
  confirm = mock.confirm
  revoke = mock.revoke
  setScopes = mock.setScopes
  suspend = mock.suspend
  reconnect = mock.reconnect
  dispose = mock.dispose
} }))
vi.mock('../remote-desktop/engine', () => ({ createDesktopEngine: () => ({
  status: vi.fn(), configure: vi.fn(), stopAll: vi.fn(async () => {})
}) }))
vi.mock('../remote-terminal/engine', () => ({ createTerminalEngine: () => ({
  invoke: vi.fn(async () => ({})), descriptors: vi.fn(() => []), capabilities: vi.fn(() => []),
  detachAll: vi.fn(), stopAll: vi.fn(async () => {}), authorityChanged: vi.fn(), peerGone: vi.fn()
}) }))
import { registerMobileLink } from './register'
import { ControlRelay } from '../control-host/transport'
import { RESUME_RETRY_MS } from './relay-resume'

const account = {
  getState: async () => ({ status: 'anonymous', user: null, error: null }),
  onState: () => () => {}, onSessionEnding: () => () => {}
} as any

beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  mock.handlers.clear(); mock.power.clear()
  mock.online = true; mock.address = '192.0.2.1'; mock.quit = undefined; mock.remembered = false
  mock.enable.mockReset()
  mock.status.mockReset().mockResolvedValue({ enabled: false, online: false, pairings: [], grants: [] })
  mock.resetIdentity.mockReset().mockResolvedValue(undefined)
  mock.trusted.mockImplementation(() => {})
})
afterEach(() => { mock.quit?.(); vi.useRealTimers() })

describe('desktop mobile recovery composition', () => {
  it('uses the unified consent for a trusted start and forgets it when revocation cannot be confirmed', async () => {
    const signedIn = { status: 'authenticated', user: { id: 'owner' }, error: null }
    registerMobileLink({ getMainWindow: () => null, acquireRuntimeRequestLease: vi.fn() } as any, { ...account, getState: async () => signedIn })
    await vi.advanceTimersByTimeAsync(0)
    mock.enable.mockResolvedValue({ enabled: true, desktopAccess: true, online: false, pairings: [], grants: [] })
    await mock.handlers.get('mobile-link:enable')!({}, true)
    expect(mock.enable).toHaveBeenLastCalledWith(true, false, true)
    expect(mock.remembered).toBe(true)
    mock.revoke.mockRejectedValueOnce(Error('cloud unavailable'))
    await expect(mock.handlers.get('mobile-link:revoke')!({}, 'grant')).rejects.toThrow('cloud unavailable')
    expect(mock.enable).toHaveBeenLastCalledWith(false)
    expect(mock.remembered).toBe(false)
  })
  it('allows only the trusted workbench to reset a rejected device and leaves access off', async () => {
    mock.remembered = true
    const signedIn = { status: 'authenticated', user: { id: 'owner' }, error: null }
    registerMobileLink({ getMainWindow: () => null, acquireRuntimeRequestLease: vi.fn() } as any, {
      ...account, getState: async () => signedIn
    })
    await vi.advanceTimersByTimeAsync(0)
    mock.enable.mockClear()
    mock.status.mockResolvedValue({ enabled: false, online: false, error: 'DEVICE_AUTHORIZATION_REQUIRED', pairings: [], grants: [] })
    mock.trusted.mockImplementationOnce(() => { throw new Error('untrusted') })
    await expect(mock.handlers.get('mobile-link:reset-identity')!({})).rejects.toThrow('untrusted')
    expect(mock.resetIdentity).not.toHaveBeenCalled()
    await mock.handlers.get('mobile-link:reset-identity')!({})
    expect(mock.resetIdentity).toHaveBeenCalledWith('/tmp/mobile-link-test/mobile-link/owner/identity.enc')
    expect(mock.enable.mock.calls).toEqual([[false]])
    expect(mock.remembered).toBe(false)
  })
  it('refuses to reset a healthy or running device', async () => {
    registerMobileLink({ getMainWindow: () => null, acquireRuntimeRequestLease: vi.fn() } as any, {
      ...account, getState: async () => ({ status: 'authenticated', user: { id: 'owner' }, error: null })
    })
    for (const status of [{ enabled: false }, { enabled: true, error: 'DEVICE_AUTHORIZATION_REQUIRED' },
      { enabled: false, starting: true, error: 'DEVICE_AUTHORIZATION_REQUIRED' }]) {
      mock.status.mockResolvedValue({ online: false, pairings: [], grants: [], ...status })
      await expect(mock.handlers.get('mobile-link:reset-identity')!({})).rejects.toThrow('INVALID_IDENTITY_RESET')
    }
    expect(mock.resetIdentity).not.toHaveBeenCalled()
  })
  it('does not replace credentials after the account changes while stopping', async () => {
    let owner = 'first'
    registerMobileLink({ getMainWindow: () => null, acquireRuntimeRequestLease: vi.fn() } as any, {
      ...account, getState: async () => ({ status: 'authenticated', user: { id: owner }, error: null })
    })
    mock.status.mockResolvedValue({ enabled: false, online: false, error: 'DEVICE_AUTHORIZATION_REQUIRED', pairings: [], grants: [] })
    mock.enable.mockImplementation(async () => { owner = 'second'; return { enabled: false } })
    await expect(mock.handlers.get('mobile-link:reset-identity')!({})).rejects.toThrow('ACCOUNT_CHANGED')
    expect(mock.resetIdentity).not.toHaveBeenCalled()
  })
  it('blocks a second reset and manual startup until the identity write finishes', async () => {
    registerMobileLink({ getMainWindow: () => null, acquireRuntimeRequestLease: vi.fn() } as any, {
      ...account, getState: async () => ({ status: 'authenticated', user: { id: 'owner' }, error: null })
    })
    mock.status.mockResolvedValue({ enabled: false, online: false, error: 'DEVICE_AUTHORIZATION_REQUIRED', pairings: [], grants: [] })
    let finish!: () => void
    mock.resetIdentity.mockImplementation(() => new Promise<void>((resolve) => { finish = resolve }))
    const reset = mock.handlers.get('mobile-link:reset-identity')!({})
    await vi.advanceTimersByTimeAsync(0)
    expect(mock.resetIdentity).toHaveBeenCalledTimes(1)
    await expect(mock.handlers.get('mobile-link:reset-identity')!({})).rejects.toThrow('OPERATION_IN_PROGRESS')
    expect(() => mock.handlers.get('mobile-link:enable')!({}, true)).toThrow('OPERATION_IN_PROGRESS')
    finish()
    await reset
    expect(mock.enable.mock.calls).toEqual([[false]])
  })
  it('restarts an exhausted remembered startup on network restoration without re-enabling a healthy relay', async () => {
    mock.remembered = true
    mock.online = false
    mock.enable.mockRejectedValue(new Error('CONNECTION_UNAVAILABLE'))
    registerMobileLink({ getMainWindow: () => null, acquireRuntimeRequestLease: vi.fn() } as any, {
      ...account, getState: async () => ({ status: 'authenticated', user: { id: 'owner' }, error: null })
    })
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(RESUME_RETRY_MS.reduce((sum, delay) => sum + delay, 0) * 2)
    const attempts = RESUME_RETRY_MS.length + 1
    expect(mock.enable).toHaveBeenCalledTimes(attempts)
    mock.enable.mockResolvedValue({ enabled: true })
    mock.online = true
    await vi.advanceTimersByTimeAsync(5000)
    expect(mock.reconnect).toHaveBeenCalledWith('NETWORK_ONLINE')
    expect(mock.enable).toHaveBeenCalledTimes(attempts + 1)
    expect(mock.enable).toHaveBeenLastCalledWith(true, true)
    mock.address = '192.0.2.2'
    await vi.advanceTimersByTimeAsync(5000)
    mock.power.get('resume')?.()
    await vi.advanceTimersByTimeAsync(5000)
    expect(mock.enable).toHaveBeenCalledTimes(attempts + 1)
  })
  it('stays off by default and connects host power/network recovery without changing device grants', async () => {
    registerMobileLink({ getMainWindow: () => null, acquireRuntimeRequestLease: vi.fn() } as any, account)
    expect(mock.enable).not.toHaveBeenCalled()
    mock.power.get('suspend')?.()
    expect(mock.suspend).toHaveBeenCalledOnce()
    mock.power.get('resume')?.()
    expect(mock.reconnect).toHaveBeenCalledWith('HOST_RESUMED')
    mock.address = '192.0.2.2'
    await vi.advanceTimersByTimeAsync(5000)
    expect(mock.reconnect).toHaveBeenCalledWith('NETWORK_CHANGED')
    expect(mock.enable).not.toHaveBeenCalled()
    mock.quit?.()
    const count = mock.reconnect.mock.calls.length
    expect(mock.power.size).toBe(0)
    await vi.advanceTimersByTimeAsync(30000)
    expect(mock.reconnect).toHaveBeenCalledTimes(count)
    // Never started in this launch, so quitting revokes rather than keeping access.
    expect(mock.dispose).toHaveBeenCalledWith(false)
  })
  it('requires the trusted workbench for advanced permission changes and forwards only explicit UI choices', async () => {
    registerMobileLink({ getMainWindow: () => null, acquireRuntimeRequestLease: vi.fn() } as any, account)
    mock.trusted.mockImplementationOnce(() => { throw new Error('untrusted') })
    expect(() => mock.handlers.get('mobile-link:set-scopes')!({}, 'grant', ['groups.read'])).toThrow('untrusted')
    expect(mock.setScopes).not.toHaveBeenCalled()
    mock.handlers.get('mobile-link:set-scopes')!({}, 'grant', ['groups.read'])
    expect(mock.setScopes).toHaveBeenCalledWith('grant', ['groups.read'])
    mock.handlers.get('mobile-link:confirm')!({}, 'pairing', ['groups.read'])
    expect(mock.confirm).toHaveBeenCalledWith('pairing', ['groups.read'])
  })
  it('records reconnect timings without ticket contents, endpoints or absolute timestamps', () => {
    registerMobileLink({ getMainWindow: () => null, acquireRuntimeRequestLease: vi.fn() } as any, account)
    const details = { attempt: 3, delayMs: 4710, retryAt: Date.now() + 4710, url: 'private', ticket: 'secret' }
    mock.deps!.diagnostic?.('TICKET_READY', { elapsedMs: 216 })
    mock.deps!.diagnostic?.('RETRY_SCHEDULED', details)
    mock.deps!.diagnostic?.('RECONNECT_REQUIRED')
    expect(mock.info).toHaveBeenCalledWith('mobile-link', 'TICKET_READY', { elapsedMs: 216 })
    expect(mock.warn).toHaveBeenCalledWith('mobile-link', 'RETRY_SCHEDULED', { attempt: 3, delayMs: 4710 })
    expect(mock.warn).toHaveBeenCalledWith('mobile-link', 'RECONNECT_REQUIRED', undefined)
  })

  it('retains native upgrade timing, 15 s open stalls and sanitized route switches through the control bridge', async () => {
    registerMobileLink({ getMainWindow: () => null, acquireRuntimeRequestLease: vi.fn() } as any, account)
    const socket: Socket = { send() {}, close() {}, onopen: null, onclose: null, onmessage: null, onerror: null }
    const deps = {
      ticket: async () => ({ url: 'wss://relay.test/ws', ticket: 'private-ticket' }),
      renew: async () => {}, socket: () => socket, diagnostic: mock.deps!.diagnostic
    }
    const host = new ControlRelay(deps, () => new Promise(() => {}), () => {})
    const child = new RemoteClient({ ...deps, diagnostic: (code, details) => host.event('diagnostic', { code, details }) })
    host.start()
    try {
      child.start()
      await vi.advanceTimersByTimeAsync(14_999)
      expect(mock.warn).not.toHaveBeenCalledWith('mobile-link', 'SOCKET_OPEN_TIMEOUT', undefined)
      await vi.advanceTimersByTimeAsync(1)
      expect(mock.warn).toHaveBeenCalledWith('mobile-link', 'SOCKET_OPEN_TIMEOUT', undefined)
      child.resume()
      await vi.advanceTimersByTimeAsync(250)
      socket.onopen?.()
      expect(mock.info).toHaveBeenCalledWith('mobile-link', 'SOCKET_OPENED', { elapsedMs: 250 })
      const details = { elapsedMs: 318, ticket: 'private-ticket', url: 'wss://private', retryAt: Date.now() }
      host.event('diagnostic', { code: 'RELAY_PATH_FAILOVER', details })
      host.event('diagnostic', { code: 'RELAY_PATH_FAILOVER_PRIVATE', details })
      expect(mock.info).toHaveBeenCalledWith('mobile-link', 'RELAY_PATH_FAILOVER', { elapsedMs: 318 })
      expect(JSON.stringify([mock.info.mock.calls, mock.warn.mock.calls])).not.toMatch(/PRIVATE|private|retryAt/)
    } finally { child.stop(); host.stop() }
  })

  it('requires the trusted workbench before status or start and logs only fixed diagnostic metadata', async () => {
    registerMobileLink({ getMainWindow: () => null, acquireRuntimeRequestLease: vi.fn() } as any, account)
    mock.trusted.mockImplementation(() => { throw new Error('untrusted') })
    expect(() => mock.handlers.get('mobile-link:status')!({})).toThrow('untrusted')
    expect(() => mock.handlers.get('mobile-link:enable')!({}, true)).toThrow('untrusted')
    expect(mock.status).not.toHaveBeenCalled()
    expect(mock.enable).not.toHaveBeenCalled()
    mock.deps!.diagnostic?.('CONNECTED', { attempt: 2, elapsedMs: 12 })
    expect(mock.info).toHaveBeenCalledWith('mobile-link', 'CONNECTED', { attempt: 2, elapsedMs: 12 })
    mock.deps!.diagnostic?.('unsafe-url-or-token-value')
    expect(mock.warn).not.toHaveBeenCalled()
    for (const code of ['SOCKET_CLOSED_4401', 'SOCKET_CLOSED_4403', 'SOCKET_CLOSED_1013'])
      mock.deps!.diagnostic?.(code)
    expect(mock.warn.mock.calls.map((call) => call[1])).toEqual([
      'SOCKET_CLOSED_4401', 'SOCKET_CLOSED_4403', 'SOCKET_CLOSED_1013'
    ])
    mock.deps!.diagnostic?.('ARBITRARY_PRIVATE_TEXT')
    mock.deps!.diagnostic?.('SOCKET_CLOSED_99999')
    expect(mock.warn).toHaveBeenCalledTimes(3)
  })
})
