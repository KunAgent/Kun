import { EventEmitter } from 'node:events'
import { randomUUID } from 'node:crypto'
import type { BrowserWindow, IpcMainInvokeEvent } from 'electron'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { RemoteClientSender, remoteInvokeEvent } from '../remote/remote-sender'
import { reserveSimulator, type SimulatorBackend } from '../remote-simulator/service'
import { IosSimulatorBackend } from './ios'
import { registerLocalSimulatorIpc } from './register'
import { LocalSimulatorSession } from './session'

const udid = '4C58782A-1055-48FC-910C-3A12AE320426'
const viewId = randomUUID()
const start = { viewId, deviceId: udid, platform: 'ios' }
const home = { viewId, sequence: 1, input: { kind: 'button', button: 'home' } }
const live = () => true
const frame = { width: 360, height: 720, capturedAt: 1, image: 'data:image/jpeg;base64,/9j/AA==' }

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}

function fixture(booted = false) {
  const stream = { frame: vi.fn(async () => frame), stop: vi.fn(async () => {}) }
  const xcode: SimulatorBackend = {
    list: vi.fn(async () => [{ name: 'test', udid, runtime: 'com.apple.CoreSimulator.SimRuntime.iOS-26-5', state: booted ? 'Booted' as const : 'Shutdown' as const }]),
    supported: () => true, available: async () => true, boot: vi.fn(async () => {}),
    input: vi.fn(async () => {}), stream: vi.fn(async () => stream)
  }
  const ios = new IosSimulatorBackend(xcode, undefined, {
    usb: { discover: async () => [], forward: vi.fn(), devicectl: vi.fn() },
    simctl: { unicode: async () => undefined, screenshot: vi.fn() }
  })
  const androidInput = vi.fn(async () => {})
  const android = { list: vi.fn(async () => ({ devices: [] })), connect: vi.fn(async () => ({ ...stream, input: androidInput })) }
  const session = new LocalSimulatorSession({ ios, android })
  return { session, stream, xcode, androidInput }
}

afterEach(() => vi.useRealTimers())

describe('workbench simulator lease', () => {
  it('coalesces duplicate discovery without starting a device; diagnoses missing tools', async () => {
    const { session, xcode } = fixture()
    const [list] = await Promise.all([session.list('ios', live), session.list('ios', live)])
    expect(xcode.list).toHaveBeenCalledTimes(1)
    expect(list.devices[0]).toMatchObject({ runtime: 'iOS 26.5', booted: false })
    xcode.available = async () => false
    expect(await session.list('ios', live)).toMatchObject({ issue: 'axe' })
    xcode.list = async () => { throw new Error('toolchain unavailable') }
    expect(await session.list('ios', live)).toEqual({ devices: [], issue: 'xcode' })
    xcode.supported = () => false
    expect(await session.list('ios', live)).toEqual({ devices: [], issue: 'unsupported' })
    expect(xcode.boot).not.toHaveBeenCalled()
  })

  it('rejects unknown devices, shares the remote lock and releases on idle', async () => {
    vi.useFakeTimers()
    const { session, stream, xcode } = fixture()
    await expect(session.start({ ...start, deviceId: 'unlisted' }, live)).rejects.toThrow('NOT_FOUND')
    const release = reserveSimulator(udid)
    try { await expect(session.start(start, live)).rejects.toThrow('BUSY') } finally { release() }
    await session.start(start, live)
    expect(xcode.boot).toHaveBeenCalledTimes(1)
    expect(() => reserveSimulator(udid)).toThrow('BUSY')
    await session.stop(randomUUID())
    expect(await session.frame(viewId)).toEqual(frame)
    await vi.advanceTimersByTimeAsync(30_001)
    expect(stream.stop).toHaveBeenCalledTimes(1)
    await expect(session.input(home)).rejects.toThrow('SESSION_ENDED')
    reserveSimulator(udid)()
  })

  it('cancels before start settles and discards late streams', async () => {
    const { session, xcode, stream } = fixture(true)
    const late = deferred<typeof stream>()
    const streaming = deferred<void>()
    xcode.stream = () => { streaming.resolve(); return late.promise }
    const pending = session.start(start, live)
    await streaming.promise
    const stopping = session.stop(viewId)
    late.resolve(stream)
    await expect(pending).rejects.toThrow('SESSION_ENDED')
    await stopping
    expect(stream.stop).toHaveBeenCalledOnce()
    expect(xcode.boot).not.toHaveBeenCalled()
    reserveSimulator(udid)()
  })

  it('bounds frame and input work; rejects cross-session input, replay and invalid arguments', async () => {
    const { session, stream, xcode } = fixture(true)
    const pending = deferred<typeof frame>()
    const press = deferred<void>()
    stream.frame.mockReturnValueOnce(pending.promise)
    xcode.input = vi.fn(() => press.promise)
    await session.start(start, live)
    await expect(session.start(start, live)).rejects.toThrow('BUSY')
    await expect(session.input({ ...home, viewId: randomUUID() })).rejects.toThrow('SESSION_ENDED')
    for (const input of [{ kind: 'button', button: 'back' }, { kind: 'text', text: 'a\nb' },
      { kind: 'tap', x: NaN, y: 0 }, { kind: 'tap', x: 0, y: 0, command: 'extra' }]) {
      await expect(session.input({ ...home, input })).rejects.toThrow('INVALID')
    }
    const reading = session.frame(viewId)
    await expect(session.frame(viewId)).rejects.toThrow('BUSY')
    const writing = session.input(home)
    await expect(session.input(home)).rejects.toThrow('REPLAY')
    await expect(session.input({ ...home, sequence: 2 })).rejects.toThrow('BUSY')
    press.resolve()
    await writing
    expect(xcode.input).toHaveBeenCalledTimes(1)
    await session.stop(viewId)
    pending.resolve(frame)
    await expect(reading).rejects.toThrow('SESSION_ENDED')
  })

  it('limits Android actions independently of renderer checks', async () => {
    const { session, androidInput } = fixture()
    await session.start({ ...start, platform: 'android', deviceId: 'test' }, live)
    for (const input of [{ kind: 'button', button: 'lock' }, { kind: 'text', text: 'a;b' }]) {
      await expect(session.input({ ...home, input })).rejects.toThrow('INVALID_INPUT')
    }
    expect(androidInput).not.toHaveBeenCalled()
    await session.close()
  })
})

it('restricts IPC to the main document and revokes on navigation, including same URL reload', async () => {
  const { session, stream } = fixture(true)
  const handlers = new Map<string, (event: IpcMainInvokeEvent, p: unknown) => Promise<unknown>>()
  const url = 'file:///workbench/index.html'
  const frame = { processId: 1, routingId: 1, url, detached: false }
  const sender = Object.assign(new EventEmitter(), { mainFrame: frame, isDestroyed: () => false, id: 1 })
  const main = Object.assign(new EventEmitter(), { webContents: sender, isVisible: live, isMinimized: () => false, isDestroyed: () => false })
  const dispose = registerLocalSimulatorIpc({
    ipcMain: { handle: (channel, handler) => { handlers.set(channel, handler) } },
    getMainWindow: () => main as unknown as BrowserWindow, getTrustedRendererUrl: () => url
  }, session)
  const invoke = (name: string, p: unknown, event: unknown = { sender, senderFrame: frame }) =>
    handlers.get('local-simulator:' + name)!(event as IpcMainInvokeEvent, p)
  await expect(invoke('start', start, remoteInvokeEvent(new RemoteClientSender('client', () => {})))).rejects.toThrow('NOT_ALLOWED')
  await expect(invoke('start', start, { sender, senderFrame: { ...frame } })).rejects.toThrow('NOT_ALLOWED')
  frame.url = url + '?storageRelocation=1'
  await expect(invoke('start', start)).rejects.toThrow('NOT_ALLOWED')
  frame.url = url
  await invoke('start', start)
  sender.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })
  await expect(invoke('input', home)).rejects.toThrow('SESSION_ENDED')
  await dispose()
  expect(stream.stop).toHaveBeenCalledOnce()
  await expect(invoke('list', 'ios')).rejects.toThrow('NOT_ALLOWED')
})
