import { afterEach, expect, it, vi } from 'vitest'
const h = vi.hoisted(() => ({
  manager: undefined as any,
  processes: [] as any[],
  stopViewers: vi.fn(async () => {}),
  initialPhase: 'not_installed' as 'not_installed' | 'ready' | 'waiting_for_idle'
}))
vi.mock('electron', () => ({ app: {getPath: () => '/fixture', getAppPath: () => '/app'}, net: {fetch: vi.fn()} }))
vi.mock('../logger', () => ({logWarn: vi.fn()}))
vi.mock('../computer-access/lifecycle', () => ({stopComputerSessions: h.stopViewers}))
vi.mock('./viewer-resources', () => ({controlViewerEntry: () => '/download/viewer/index.html', probeControlViewer: vi.fn(async () => {})}))
vi.mock('./process', () => ({startControlProcess: vi.fn(async (_directory, release, handlers, event) => {
  const process = {exited: false, handlers, event, rpc: {closed: false, call: vi.fn(async (method: string, value?: any): Promise<any> => {
    if (method === 'desktop.command') {
      if (value.method === 'capabilities') return []
      return {supported: true, enabled: value.method === 'configureRemoteAccess' && value.value === true, ready: false, displays: []}
    }
    return {releaseId: release.releaseId}
  })},
    async stop() {process.exited = true; process.rpc.closed = true} }
  h.processes.push(process); return process
})}))
vi.mock('@kun/control-host', () => ({ControlPackageManager: class {
  state: { phase: string; version?: string; releaseId?: string } = {phase: 'starting'}
  initialize = vi.fn(async () => {
    if (h.initialPhase === 'not_installed') return this.state = {phase: 'not_installed'}
    const release = {releaseId: 'installed-package'}
    await this.options.driver.activate('/installed', release)
    return this.state = {phase: h.initialPhase, version: '0.2.0', releaseId: release.releaseId}
  })
  status = () => this.state
  check = vi.fn(async () => this.state)
  apply = vi.fn(async () => this.state)
  recover = vi.fn(async () => this.state)
  install = vi.fn(async () => {
    const release = {releaseId: 'downloaded-package'}
    this.state = {phase: 'verifying'}
    await this.options.driver.probe('/download', release)
    expect(await this.options.driver.drain()).toBe(true)
    this.state = {phase: 'activating'}
    await this.options.driver.activate('/download', release)
    await this.options.driver.resume()
    return this.state = {phase: 'ready'}
  })
  shutdown = async () => {await this.options.driver.stop()}
  constructor(readonly options: any) {h.manager = this}
}}))
import { ControlRuntimeHost } from './runtime-host'
import { resumeControlAdmission } from './admission'
let host: ControlRuntimeHost | undefined
const updateFetch = vi.fn<typeof fetch>()
function permittedHost() {
  const value = new ControlRuntimeHost()
  value.configurePackageUpdates({ run: task => task(), fetch: updateFetch }, () => {})
  return value
}
afterEach(async () => {await host?.shutdown(); host = undefined; h.processes.length = 0; h.initialPhase = 'not_installed'; vi.clearAllMocks(); vi.useRealTimers(); resumeControlAdmission()})
it('starts without a baseline and does not download for status, disabled desktop or check operations', async () => {
  vi.useFakeTimers(); host = permittedHost()
  expect(h.manager.options.baseline).toBeUndefined()
  expect(await host.available()).toBeUndefined()
  const desktop = host.desktop({supported: () => true, displays: () => [], arbiter: {release: async () => {}}, indicator: {hide() {}}} as any)
  expect((await desktop.status()).enabled).toBe(false)
  await desktop.configureRemoteAccess(false)
  await host.packageOperation('check')
  // Advance the idle heartbeat synchronously, then drain pending package work.
  vi.advanceTimersByTime(24 * 3600000)
  await vi.advanceTimersByTimeAsync(0)
  expect(h.manager.install).not.toHaveBeenCalled()
  expect(h.processes).toHaveLength(0)
})
it('revalidates before automatic checks and does not contact the feed after entitlement is lost', async () => {
  vi.useFakeTimers()
  const random = vi.spyOn(Math, 'random').mockReturnValue(0)
  try {
    host = permittedHost()
    const install = host.ready()
    await vi.advanceTimersByTimeAsync(31000)
    await install
    h.manager.check.mockImplementation(() => h.manager.options.fetch('https://updates.test/metadata'))
    updateFetch.mockResolvedValue(new Response())
    await vi.advanceTimersByTimeAsync(6 * 3600000)
    expect(updateFetch).toHaveBeenCalledOnce()
    host.configurePackageUpdates({ run: async () => { throw Error('CONTROL_MEMBERSHIP_REQUIRED') }, fetch: updateFetch }, () => {})
    await vi.advanceTimersByTimeAsync(6 * 3600000)
    expect(h.manager.check).toHaveBeenCalledOnce()
    expect(updateFetch).toHaveBeenCalledOnce()
  } finally { random.mockRestore() }
})
it('first-use download leaves waiting viewer opens intact and deduplicates concurrent demands', async () => {
  vi.useFakeTimers(); host = permittedHost()
  const a = host.ready(), b = host.ready()
  await vi.advanceTimersByTimeAsync(1000)
  expect(await host.available()).toBeUndefined() // Activation health and engine attach are still running.
  await vi.advanceTimersByTimeAsync(30000)
  expect(await a).toBe(await b)
  expect(h.manager.install).toHaveBeenCalledTimes(1)
  expect(h.stopViewers).not.toHaveBeenCalled()
  expect(h.processes).toHaveLength(2) // Isolated probe and activated runtime.
  await host.ready()
  expect(h.manager.install).toHaveBeenCalledTimes(1)
})
it('preserves pending desktop enable and relay start across first-install drains', async () => {
  vi.useFakeTimers(); host = permittedHost()
  const desktop = host.desktop({supported: () => true, displays: () => [], arbiter: {release: async () => {}}, indicator: {hide() {}}} as any)
  const relay = host.relay({ticket: vi.fn(), renew: vi.fn(), socket: vi.fn(), state: vi.fn()} as any)
  const enabled = desktop.configureRemoteAccess(true)
  relay.start()
  await vi.advanceTimersByTimeAsync(31000)
  expect((await enabled).enabled).toBe(true)
  expect(desktop.capabilities().length).toBeGreaterThan(0)
  expect(h.manager.install).toHaveBeenCalledTimes(1)
  const calls = h.processes.at(-1).rpc.call.mock.calls
  expect(calls.filter(([method]: any[]) => method === 'relay.create')).toHaveLength(1)
  expect(calls.filter(([method, value]: any[]) => method === 'relay.command' && value.method === 'start')).toHaveLength(1)
  expect(calls.some(([method, value]: any[]) => method === 'desktop.command' && value.method === 'configureRemoteAccess' && value.value === true)).toBe(true)
  relay.stop()
})
it.each([undefined, false, 'true', true])('forwards only explicit host recovery opt-in (%j)', async value => {
  vi.useFakeTimers()
  h.initialPhase = 'ready'
  host = permittedHost()
  const settings = value === undefined ? {} : { allowReadRecovery: value }
  const deps = { ticket: vi.fn(), renew: vi.fn(), socket: vi.fn(), ...settings, relayRequestTimeoutMs: 20000 }
  const relay = host.relay(deps as any)
  relay.start()
  await vi.advanceTimersByTimeAsync(31000)
  const expected = value === true ? { id: relay.id, allowReadRecovery: true } : { id: relay.id }
  expect(h.processes.at(-1).rpc.call).toHaveBeenCalledWith('relay.create', expected)
  relay.stop()
})
it('routes host tickets and events again when a suspended relay starts again', async () => {
  vi.useFakeTimers(); host = permittedHost()
  const diagnostic = vi.fn()
  const relay = host.relay({ticket: vi.fn(async () => ({url: 'wss://authorized.test/ws', ticket: 'private-ticket'})),
    renew: vi.fn(), socket: vi.fn(), diagnostic} as any)
  relay.start()
  await vi.advanceTimersByTimeAsync(31000)
  const process = h.processes.at(-1)
  for (let round = 0; round < 3; round++) {
    const result = await process.handlers['relay.ticket']({id: relay.id})
    expect(result.url).toMatch(/^control:\/\/ticket\//)
    expect(result.ticket).not.toBe('private-ticket')
    process.event('relay.event', {id: relay.id, event: 'diagnostic', value: {code: 'CONNECTED'}})
    expect(diagnostic).toHaveBeenCalledTimes(round + 1)
    relay.stop()
    expect(() => process.handlers['relay.ticket']({id: relay.id})).toThrow('CONTROL_RPC_REJECTED')
    relay.start()
    await vi.advanceTimersByTimeAsync(0)
  }
  relay.stop()
})
it('checks for control package updates asynchronously on startup when installed and entitled, then keeps 6h polling', async () => {
  vi.useFakeTimers()
  const random = vi.spyOn(Math, 'random').mockReturnValue(0)
  try {
    h.initialPhase = 'ready'
    host = permittedHost()
    h.manager.check.mockImplementation(() => h.manager.options.fetch('https://updates.test/metadata'))
    updateFetch.mockResolvedValue(new Response())
    await vi.advanceTimersByTimeAsync(3100)
    expect(h.manager.check).toHaveBeenCalledTimes(1)
    expect(updateFetch).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(6 * 3600000)
    expect(h.manager.check).toHaveBeenCalledTimes(2)
    expect(updateFetch).toHaveBeenCalledTimes(2)
  } finally { random.mockRestore() }
})
it('skips feed access on startup check when membership is missing', async () => {
  vi.useFakeTimers()
  const random = vi.spyOn(Math, 'random').mockReturnValue(0)
  try {
    h.initialPhase = 'ready'
    host = new ControlRuntimeHost()
    const run = vi.fn(async () => { throw Error('CONTROL_MEMBERSHIP_REQUIRED') })
    host.configurePackageUpdates({ run, fetch: updateFetch }, () => {})
    h.manager.check.mockImplementation(() => h.manager.options.fetch('https://updates.test/metadata'))
    await vi.advanceTimersByTimeAsync(3100)
    expect(run).toHaveBeenCalledTimes(1)
    expect(h.manager.check).not.toHaveBeenCalled()
    expect(updateFetch).not.toHaveBeenCalled()
    expect(await host.available()).toBeDefined()
  } finally { random.mockRestore() }
})
it('does not clobber waiting_for_idle with an immediate startup check', async () => {
  vi.useFakeTimers()
  const random = vi.spyOn(Math, 'random').mockReturnValue(0)
  try {
    h.initialPhase = 'waiting_for_idle'
    host = permittedHost()
    await vi.advanceTimersByTimeAsync(3100)
    expect(h.manager.check).not.toHaveBeenCalled()
  } finally { random.mockRestore() }
})
it('runs the startup check once when package updates are configured after initialization finishes', async () => {
  vi.useFakeTimers()
  const random = vi.spyOn(Math, 'random').mockReturnValue(0)
  try {
    h.initialPhase = 'ready'
    host = new ControlRuntimeHost()
    h.manager.check.mockImplementation(() => h.manager.options.fetch('https://updates.test/metadata'))
    updateFetch.mockResolvedValue(new Response())
    await vi.advanceTimersByTimeAsync(3100)
    expect(h.manager.check).not.toHaveBeenCalled()
    host.configurePackageUpdates({ run: task => task(), fetch: updateFetch }, () => {})
    await vi.advanceTimersByTimeAsync(0)
    expect(h.manager.check).toHaveBeenCalledTimes(1)
    expect(updateFetch).toHaveBeenCalledTimes(1)
    host.configurePackageUpdates({ run: task => task(), fetch: updateFetch }, () => {})
    await vi.advanceTimersByTimeAsync(0)
    expect(h.manager.check).toHaveBeenCalledTimes(1)
  } finally { random.mockRestore() }
})
