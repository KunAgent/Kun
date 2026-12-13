import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SimulatorBackend } from '../remote-simulator/service'
import type { Current } from './backend'
import { IosSimulatorBackend } from './ios'
import type { IosCommand } from './ios-tools'
import { coreDevices, developerMode, locked, notRunning, offline, unauthorized, usbDevices, type IosUsbDevice } from './ios-usb'
import { destinationManifest, launchFailed, wdaDiagnostic } from './ios-wda-launch'
import { wdaProtocol } from './ios-wda'

const udid = '00008110-001A101E01FB901E'
const simId = '4C58782A-1055-48FC-910C-3A12AE320426'
const url = `http://127.0.0.1:12345/${'a'.repeat(48)}`
const live = () => true
const frame = { image: 'data:image/jpeg;base64,/9j/AA==', width: 360, height: 720, capturedAt: 1 }
const encode = () => frame
const info = { name: 'Phone', runtime: 'iOS 18.2', state: 'ready' as const, udid, muxId: 4 }
const wdaStatus = { value: { ready: true, build: { productBundleIdentifier: 'test.WebDriverAgentRunner' }, os: { name: 'iOS' } } }
const result = (stderr = '') => ({ ok: !stderr, stderr: Buffer.from(stderr), stdout: Buffer.alloc(0) })
function fixture() {
  const stream = { frame: vi.fn(async () => frame), stop: vi.fn(async () => {}) }
  const xcode = {
    list: vi.fn<SimulatorBackend['list']>(async () => [{ udid: simId, name: 'Sim', runtime: 'com.apple.CoreSimulator.SimRuntime.iOS-26-5', state: 'Booted' }]),
    supported: () => true, available: vi.fn(async () => true), boot: vi.fn<SimulatorBackend['boot']>(),
    input: vi.fn<SimulatorBackend['input']>(async () => {}), stream: vi.fn<SimulatorBackend['stream']>(async () => stream)
  }
  const close = vi.fn(async () => {})
  const discover = vi.fn<() => Promise<IosUsbDevice[]>>(async () => [info])
  const forward = vi.fn(async (_device: IosUsbDevice, _current: Current, _cleanup?: (path: string) => boolean) => ({ url, close }))
  const launchClose = vi.fn(async () => {})
  const launch = vi.fn(async (_project: string, _device: IosUsbDevice, _current: Current) => ({
    close: launchClose, done: new Promise<Awaited<IosCommand['done']>>(() => {})
  }))
  const lockedReply = vi.fn(() => false)
  const send = vi.fn(async (path: string, current: Current, _body?: object, _remove?: boolean): Promise<Record<string, unknown>> => {
    if (!current()) throw new Error('SIMULATOR_SESSION_ENDED')
    if (path === '/status') return wdaStatus
    if (path === '/wda/locked') return { value: lockedReply() }
    if (path === '/session') return { value: { sessionId: 'session-owned' } }
    if (path === '/screenshot') return { value: 'aW1hZ2Vicm93c2Vy' }
    if (path === '/wda/screen') return { value: { screenSize: { width: 360, height: 720 } } }
    return { value: null }
  })
  const paste = vi.fn(async (_text: string) => {})
  const screenshot = vi.fn(async () => frame)
  const backend = new IosSimulatorBackend(xcode, encode, {
    usb: { discover, forward, devicectl: vi.fn() }, simctl: { unicode: async () => paste, screenshot }, launch, send: () => send
  })
  return { backend, xcode, stream, discover, forward, close, launch, launchClose, send, lockedReply, paste, screenshot }
}

afterEach(() => vi.useRealTimers())

describe('iOS discovery and leases', () => {
  it('uses the real hardware UDID and lists only wired iPhones', () => {
    const device = { identifier: simId, hardwareProperties: { udid, productType: 'iPhone16,1' },
      deviceProperties: { name: 'iPhone', osVersionNumber: '18.2', developerModeStatus: 'enabled' },
      connectionProperties: { pairingState: 'paired', transportType: 'localNetwork' } }
    const mux = usbDevices({ DeviceList: [
      { Properties: { DeviceID: 3, SerialNumber: udid, ConnectionType: 'Network' } },
      { Properties: { DeviceID: 4, SerialNumber: udid, ConnectionType: 'USB' } }
    ] })
    expect(mux).toEqual([{ id: 4, udid }])
    expect(coreDevices({ result: { devices: [device] } }, [])).toEqual([])
    expect(coreDevices({ result: { devices: [device] } }, mux)).toMatchObject([{ udid, muxId: 4, state: 'ready' }])
    expect(coreDevices({ result: { devices: [device, device] } }, mux)).toMatchObject([{ udid, state: 'offline', muxId: undefined }])
    expect(coreDevices({ result: { devices: [{ ...device, hardwareProperties: { ...device.hardwareProperties, productType: 'iPad14,1' } }] } }, mux)).toEqual([])
  })

  it('separates simulator and physical identities, even with no AXe', async () => {
    const { backend, xcode, forward } = fixture()
    xcode.available.mockResolvedValue(false)
    expect(await backend.list(live)).toMatchObject({ issue: 'axe', devices: [
      { id: simId, runtime: 'iOS 26.5', booted: true }, { id: `usb:${udid}`, kind: 'physical', state: 'ready' }
    ] })
    await expect(backend.connect(udid, live)).rejects.toThrow('SIMULATOR_AXE_REQUIRED')
    await expect(backend.connect(`usb:${simId}`, live)).rejects.toThrow('SIMULATOR_NOT_FOUND')
    const connection = await backend.connect(`usb:${udid}`, live)
    try {
      expect(connection.target).toEqual({ id: udid, platform: 'ios', physical: true, wdaUrl: url })
      expect(forward.mock.calls[0][0]).toEqual(info)
      await expect(backend.connect(`usb:${udid}`, live)).rejects.toThrow('SIMULATOR_BUSY')
    } finally { await connection.stop() }
  })

  it.each([
    ['offline', undefined, offline], ['unauthorized', undefined, unauthorized], ['setup', locked, locked], ['setup', developerMode, developerMode]
  ] as const)('blocks state %s (%s) before forwarding', async (state, issue, code) => {
    const { backend, discover, forward, launch } = fixture()
    discover.mockResolvedValue([{ ...info, state, issue }])
    await expect(backend.connect(`usb:${udid}`, live, { wdaProject: '/approved' })).rejects.toThrow(code)
    expect(forward).not.toHaveBeenCalled(); expect(launch).not.toHaveBeenCalled()
  })

  it('requires explicit launch, only when WDA is absent, and cleans up on failed setup', async () => {
    const { backend, send, close, launch, launchClose, lockedReply } = fixture()
    send.mockRejectedValueOnce(new Error(notRunning))
    await expect(backend.connect(`usb:${udid}`, live)).rejects.toThrow(notRunning)
    expect(launch).not.toHaveBeenCalled(); expect(close).toHaveBeenCalledOnce()
    send.mockRejectedValueOnce(new Error(wdaProtocol))
    await expect(backend.connect(`usb:${udid}`, live, { wdaProject: '/approved' })).rejects.toThrow(wdaProtocol)
    expect(launch).not.toHaveBeenCalled()
    send.mockRejectedValueOnce(new Error(notRunning))
    lockedReply.mockReturnValueOnce(true)
    await expect(backend.connect(`usb:${udid}`, live, { wdaProject: '/approved' })).rejects.toThrow(locked)
    expect(launch).toHaveBeenCalledWith('/approved', info, expect.any(Function), expect.any(Function))
    expect(launchClose).toHaveBeenCalledOnce(); expect(close).toHaveBeenCalledTimes(3)
  })

  it('disables input on lock or cancellation and deletes only its own WDA session once', async () => {
    const { backend, send, close, lockedReply, forward } = fixture()
    let current = true
    const view = await backend.connect(`usb:${udid}`, () => current)
    try {
      expect(await view.frame()).toMatchObject({ width: 360, height: 720 })
      await view.input({ kind: 'tap', x: 0.5, y: 0.25 })
      expect(send).toHaveBeenCalledWith('/session/session-owned/wda/tap', expect.any(Function), { x: 180, y: 180 })
      await view.input({ kind: 'text', text: '中文' })
      expect(send).toHaveBeenCalledWith('/session/session-owned/wda/keys', expect.any(Function), { value: ['中', '文'] })
      lockedReply.mockReturnValueOnce(true)
      await expect(view.input({ kind: 'button', button: 'home' })).rejects.toThrow(locked)
      expect(send.mock.calls.some(([path]) => path === '/wda/homescreen')).toBe(false)
      current = false
      const cleanup = forward.mock.calls[0][2]!
      expect(cleanup('/session/foreign')).toBe(false)
      await expect(view.input({ kind: 'text', text: 'hi' })).rejects.toThrow('SESSION_ENDED')
    } finally { await Promise.all([view.stop(), view.stop()]) }
    expect(send.mock.calls.filter(([, , , removing]) => removing).map(([path]) => path)).toEqual(['/session/session-owned'])
    expect(close).toHaveBeenCalledOnce()
  })
})

describe('simulator fallback', () => {
  it('keeps ASCII and button routes, adds Chinese, and recovers stale frames without replaying input', async () => {
    vi.useFakeTimers()
    const { backend, xcode, stream, paste, screenshot } = fixture()
    const view = await backend.connect(simId, live)
    try {
      expect(view.unicode).toBe(true)
      await view.input({ kind: 'text', text: 'Hello' })
      await view.input({ kind: 'text', text: '你好' })
      expect(xcode.input).toHaveBeenCalledTimes(1)
      expect(paste).toHaveBeenCalledExactlyOnceWith('你好')
      stream.frame.mockRejectedValueOnce(new Error('SIMULATOR_FRAME_STALE'))
      expect(await view.frame()).toEqual(frame)
      expect(screenshot).toHaveBeenCalledOnce(); expect(stream.stop).toHaveBeenCalledOnce()
      await vi.advanceTimersByTimeAsync(1_001)
      expect(await view.frame()).toEqual(frame)
      expect(xcode.stream).toHaveBeenCalledTimes(2)
      expect(xcode.boot).not.toHaveBeenCalled()
      expect(xcode.input).toHaveBeenCalledTimes(1)
    } finally { await view.stop() }
  })
})

describe('WDA no-install manifest', () => {
  it('does not pass local app paths or other test targets to Xcode', () => {
    const input = { TestConfigurations: [{ TestTargets: [{ BlueprintName: 'WebDriverAgentRunner', TestHostPath: 'local.app',
      DependentProductPaths: ['another.app'], UITargetAppPath: 'target.app', TestingEnvironmentVariables: { TEST: 'ok' } }] }] }
    const output = JSON.stringify(destinationManifest(input, 'example.runner'))
    expect(output).toContain('"UseDestinationArtifacts":true')
    expect(output).toContain('"TestHostBundleIdentifier":"example.runner"')
    expect(output).not.toContain('local.app'); expect(output).not.toContain('another.app'); expect(output).not.toContain('target.app')
    expect(wdaDiagnostic(result('requires a development team'), launchFailed)).toBe('SIMULATOR_IOS_WDA_SIGNING_REQUIRED')
    expect(wdaDiagnostic(result('application not installed'), launchFailed)).toBe('SIMULATOR_IOS_WDA_RUNNER_MISSING')
  })
})
