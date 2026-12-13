import { EventEmitter } from 'node:events'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { adbRequest, adbStream, prepareAdb } from './android-adb'

const { connect, spawn, sleep } = vi.hoisted(() => ({ connect: vi.fn(), spawn: vi.fn(), sleep: vi.fn() }))
vi.mock('node:net', () => ({ createConnection: connect }))
vi.mock('node:child_process', () => ({ spawn }))
vi.mock('node:timers/promises', () => ({ setTimeout: sleep }))

function fixture() {
  const socket = Object.assign(new EventEmitter(), { destroy: vi.fn(), write: vi.fn() })
  connect.mockReturnValue(socket)
  const options = { current: () => true, signal: new AbortController().signal, maxBuffer: 1024, env: {} }
  const data = (...chunks: Array<string | Buffer>) => {
    for (const chunk of chunks) socket.emit('data', Buffer.from(chunk))
  }
  return { socket, options, data, services: () => socket.write.mock.calls.map(([wire]) => wire.slice(4)) }
}

function shellPacket(type: number, payload: Buffer) {
  const header = Buffer.alloc(5)
  header[0] = type
  header.writeUInt32LE(payload.length, 1)
  return Buffer.concat([header, payload])
}

beforeEach(() => { vi.resetAllMocks() })

describe('loopback ADB transport', () => {
  it('reads the existing server version without invoking the CLI or sending a shutdown request', async () => {
    const f = fixture()
    const preparing = prepareAdb('/sdk/platform-tools/adb', f.options)
    f.socket.emit('connect')
    f.data('OK', 'AY00040029')
    await preparing
    expect(connect).toHaveBeenCalledExactlyOnceWith({ host: '127.0.0.1', port: 5037, signal: f.options.signal })
    expect(f.services()).toEqual(['host:version'])
    expect(spawn).not.toHaveBeenCalled()
  })

  it('starts server-mode ADB once when there is no loopback listener', async () => {
    const f = fixture()
    const child = Object.assign(new EventEmitter(), { unref: vi.fn() })
    const server = Object.assign(new EventEmitter(), { destroy: vi.fn(), write: vi.fn() })
    connect.mockReturnValueOnce(f.socket).mockReturnValueOnce(server)
    spawn.mockReturnValue(child)
    const preparing = prepareAdb('/sdk/platform-tools/adb', f.options)
    f.socket.emit('error', Object.assign(new Error(), { code: 'ECONNREFUSED' }))
    await vi.waitFor(() => expect(connect).toHaveBeenCalledTimes(2))
    server.emit('connect')
    server.emit('data', Buffer.from('OKAY00040029'))
    await preparing
    expect(spawn).toHaveBeenCalledExactlyOnceWith('/sdk/platform-tools/adb', ['-L', 'tcp:5037', 'server', 'nodaemon'],
      { env: {}, detached: true, shell: false, windowsHide: true, stdio: 'ignore' })
    expect(child.unref).toHaveBeenCalledOnce()
  })

  it('fails closed when a listener does not speak ADB, without invoking the CLI', async () => {
    const f = fixture()
    const preparing = expect(prepareAdb('/sdk/platform-tools/adb', f.options)).rejects.toThrow('SIMULATOR_ANDROID_COMMAND_FAILED')
    f.socket.emit('connect')
    f.data('HTTP')
    await preparing
    expect(spawn).not.toHaveBeenCalled()
  })

  it('reads the long device listing across fragmented smart-socket frames', async () => {
    const f = fixture()
    const payload = 'emulator-5554\tdevice transport_id:7\n'
    const listing = adbRequest(['devices', '-l'], f.options)
    f.socket.emit('connect')
    f.data('OKAY', payload.length.toString(16).padStart(4, '0'), payload.slice(0, 9), payload.slice(9))
    await expect(listing).resolves.toEqual(Buffer.from(`List of devices attached\n${payload}`))
    expect(f.services()).toEqual(['host:devices-l'])
  })

  it('preserves the pinned transport through shell execution and discards private stderr', async () => {
    const f = fixture()
    const input = adbRequest(['-t', '7', 'shell', 'input', 'text', 'a%sb'], f.options)
    f.socket.emit('connect')
    f.data('OK', 'AY', 'OKAY', shellPacket(2, Buffer.from('private')), shellPacket(3, Buffer.from([0])))
    await expect(input).resolves.toEqual(Buffer.alloc(0))
    expect(f.services()).toEqual(['host:transport-id:7', 'shell,v2,raw:input text a%sb'])
  })

  it('does not send shell input after the pinned transport fails', async () => {
    const f = fixture()
    const input = expect(adbRequest(['-t', '7', 'shell', 'input', 'keyevent', '3'], f.options)).rejects.toThrow('SIMULATOR_ANDROID_COMMAND_FAILED')
    f.socket.emit('connect')
    f.data('FAIL0007private')
    await input
    expect(f.services()).toEqual(['host:transport-id:7'])
  })

  it('does not send input if authorization changes while selecting the transport', async () => {
    const f = fixture()
    let live = true
    const pending = expect(adbRequest(['-t', '7', 'shell', 'input', 'keyevent', '3'], { ...f.options, current: () => live }))
      .rejects.toThrow('SIMULATOR_ANDROID_COMMAND_FAILED')
    f.socket.emit('connect')
    live = false
    f.data('OKAY')
    await pending
    expect(f.services()).toEqual(['host:transport-id:7'])
  })

  it('captures one byte stream only after transport and service acknowledgement', async () => {
    const f = fixture(), bytes = Buffer.from([137, 80, 78, 71, 0, 255])
    const capture = adbRequest(['-t', '7', 'exec-out', 'screencap', '-p'], f.options)
    f.socket.emit('connect')
    f.data('OKAY', 'OKAY', bytes.subarray(0, 1), bytes.subarray(1))
    f.socket.emit('end')
    await expect(capture).resolves.toEqual(bytes)
    expect(f.services()).toEqual(['host:transport-id:7', 'exec:screencap -p'])
  })

  it('uses one exec service for fragmented output, and closes it immediately on abort', async () => {
    const f = fixture(), controller = new AbortController(), received = vi.fn()
    const done = expect(adbStream('21', { ...f.options, signal: controller.signal, maxBuffer: 2 }, received))
      .rejects.toThrow('SIMULATOR_ANDROID_COMMAND_FAILED')
    f.socket.emit('connect')
    f.data('OK', 'AY', 'OKAYabc', 'def')
    expect(f.services()).toEqual(['host:transport-id:21', 'exec:set -o pipefail; while timeout -k 1 3 screencap -p | cat; do sleep 0.2 || exit; done'])
    expect(received.mock.calls).toEqual([[Buffer.from('abc')], [Buffer.from('def')]])
    controller.abort()
    await done
    expect(f.socket.destroy).toHaveBeenCalledOnce()
    f.data('late')
    expect(received).toHaveBeenCalledTimes(2)
  })

  it('allows only canonical base64 for the package-scoped ADBKeyboard broadcast', async () => {
    const f = fixture()
    const action = ['-t', '21', 'shell', 'am', 'broadcast', '--user', 'current', '-a', 'ADB_INPUT_B64', '-p', 'com.android.adbkeyboard', '--es', 'msg']
    for (const value of ['', 'x;id', 'YW Jj', 'YWJj\n', 'YWJj=', 'abc_', 'a'.repeat(804)]) {
      await expect(adbRequest([...action, value], f.options)).rejects.toThrow('SIMULATOR_ANDROID_COMMAND_FAILED')
    }
    await expect(adbRequest(action.map(arg => arg === 'com.android.adbkeyboard' ? 'bad.package' : arg).concat('5L2g5aW9'), f.options)).rejects.toThrow()
    expect(connect).not.toHaveBeenCalled()
    const done = adbRequest([...action, '5L2g5aW9'], f.options)
    f.socket.emit('connect')
    f.data('OKAYOKAY', shellPacket(3, Buffer.from([0])))
    await expect(done).resolves.toEqual(Buffer.alloc(0))
    expect(f.services()).toEqual(['host:transport-id:21', 'shell,v2,raw:am broadcast --user current -a ADB_INPUT_B64 -p com.android.adbkeyboard --es msg 5L2g5aW9'])
  })

  it('rejects arbitrary shell and daemon commands before opening a socket', async () => {
    const f = fixture()
    await expect(adbRequest(['-t', '7', 'shell', 'id'], f.options)).rejects.toThrow()
    await expect(adbRequest(['kill-server'], f.options)).rejects.toThrow()
    expect(connect).not.toHaveBeenCalled()
  })
})
