import { afterEach, describe, expect, it, vi } from 'vitest'
import { LOCAL_SIMULATOR_BOOT_MS, type LocalSimulatorInput } from '../../shared/local-simulator'
import { AndroidSimulatorBackend } from './android'
import type { adbStream } from './android-adb'

const adb = '/home/qa/Android/Sdk/platform-tools/adb'
const emulator = '/home/qa/Android/Sdk/emulator/emulator'
const home = { kind: 'button', button: 'home' } as const
const png = () => {
  const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==', 'base64')
  bytes.writeUInt32BE(1080, 16)
  bytes.writeUInt32BE(2400, 20)
  return bytes // The external encoder is mocked; the fixture exercises the PNG envelope and IHDR.
}

function fixture() {
  const state = {
    avds: 'Pixel_8\nTablet_1\n', rows: ['emulator-5554 device product:sdk model:Pixel transport_id:7'],
    names: new Map([['emulator-5554', 'Pixel_8\r\nOK\r\n']]), boot: '1\n', png: png(),
    live: true, exited: false, missing: new Set<string>(), enabledIme: '', selectedIme: ''
  }
  type Options = { signal: AbortSignal; maxBuffer: number; env: NodeJS.ProcessEnv }
  const run = vi.fn(async (binary: string, args: string[], _options: Options) => {
    if (binary === emulator && args.join(' ') === '-list-avds') return Buffer.from(state.avds)
    if (binary !== adb || args.slice(0, 2).join(' ') !== '-L tcp:5037') throw new Error('unexpected binary or server')
    const [selector, value, ...command] = args.slice(2)
    if (selector === 'devices' && value === '-l') return Buffer.from(['List of devices attached', ...state.rows, ''].join('\n'))
    if (selector === '-s' && command.join(' ') === 'emu avd name') return Buffer.from(state.names.get(value) ?? 'KO: private output\n')
    if (selector === '-t') {
      if (command.join(' ') === 'shell getprop sys.boot_completed') return Buffer.from(state.boot)
      if (command.join(' ') === 'exec-out screencap -p') return state.png
      if (command.join(' ') === 'shell ime list -s') return Buffer.from(state.enabledIme)
      if (command.join(' ') === 'shell settings --user current get secure default_input_method') return Buffer.from(state.selectedIme)
      if (command.slice(0, 3).join(' ') === 'shell am broadcast') return Buffer.alloc(0)
      if (command.slice(0, 2).join(' ') === 'shell input') return Buffer.alloc(0)
    }
    throw new Error('unexpected command')
  })
  const launch = vi.fn((_binary: string, _args: string[], _env: NodeJS.ProcessEnv) => () => state.exited)
  const executable = vi.fn(async (candidate: string, _sdkRoot: string) =>
    [adb, emulator].includes(candidate) && !state.missing.has(candidate) ? candidate : undefined)
  const encode = vi.fn((_bytes: Buffer) => ({ image: 'data:image/jpeg;base64,/9j/AA==', width: 360, height: 800 }))
  const env = { ANDROID_HOME: 'relative/sdk', ANDROID_SDK_ROOT: '/opt/missing', ANDROID_SERIAL: 'foreign',
    ADB_SERVER_SOCKET: 'tcp:foreign:5037', Android_Adb_Server_Address: 'foreign', ANDROID_ADB_SERVER_PORT: '7654' }
  const current = () => state.live
  const prepareAdb = vi.fn(async () => {})
  const stream = vi.fn<typeof adbStream>(async () => { throw Error('stream unavailable') })
  const backend = new AndroidSimulatorBackend(encode, { platform: 'linux', home: '/home/qa', env, executable, run, launch, prepareAdb, stream })
  const connect = (id = 'Pixel_8') => backend.connect(id, current)
  const list = () => backend.list(current)
  const commands = () => run.mock.calls.map(([, args]) => args)
  const inputs = () => commands().filter(args => args[4] === 'shell' && args[5] === 'input')
  return { state, env, current, connect, list, run, stream, launch, executable, encode, commands, inputs }
}

const keyboard = 'com.android.adbkeyboard/.AdbIME'
const usb = 'PHONE123 device usb:1-2 model:Pixel_9 transport_id:21'
const fakeClock = () => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance', 'Date'] })

function persistent(f: ReturnType<typeof fixture>) {
  let push: ((bytes: Buffer) => void) | undefined
  f.stream.mockImplementation((_id, { signal }, onBytes) => {
    push = onBytes
    return new Promise((_, reject) => signal.addEventListener('abort', () => reject(Error('stopped')), { once: true }))
  })
  return (bytes: Buffer) => push!(bytes)
}

afterEach(() => { vi.useRealTimers() })

describe('Android USB discovery and transport lease', () => {
  it('lists USB states without emulator tools and connects only the requested USB transport', async () => {
    const f = fixture()
    f.state.missing.add(emulator)
    f.state.rows = [usb, 'OTHER device usb:2-1 transport_id:22', 'NOAUTH unauthorized usb:2-2 transport_id:23',
      'OFF offline usb:2-3 transport_id:24', 'SETUP no permissions (udev) usb:2-4 transport_id:25',
      'RECOVERY recovery usb:2-5 transport_id:26', 'BROKEN device usb:2-6 transport_id:0',
      '192.0.2.1:5555 device transport_id:27', 'adb-PHONE123-random._adb-tls-connect._tcp device transport_id:28',
      'emulator-5556 device usb:2-7 transport_id:29', 'NETALIAS device transport_id:30']
    expect(await f.list()).toMatchObject({ devices: [
      { id: 'usb:PHONE123', name: 'Pixel 9', kind: 'physical', booted: true, state: 'ready' },
      { id: 'usb:OTHER', state: 'ready' }, { id: 'usb:NOAUTH', booted: false, state: 'unauthorized' },
      { id: 'usb:OFF', state: 'offline' }, { id: 'usb:SETUP', state: 'setup' },
      { id: 'usb:RECOVERY', state: 'setup' }, { id: 'usb:BROKEN', state: 'setup' }
    ] })
    const connection = await f.connect('usb:PHONE123')
    expect(connection).toMatchObject({ target: { platform: 'android', id: 'PHONE123', physical: true, adbPath: adb } })
    expect(connection).not.toHaveProperty('unicode')
    await connection.input(home)
    expect(f.inputs().map(args => args.slice(2))).toEqual([['-t', '21', 'shell', 'input', 'keyevent', '3']])
    expect(f.commands().every(args => !args.includes('emu') && !args.includes('sys.boot_completed'))).toBe(true)
    expect(f.launch).not.toHaveBeenCalled()
    await connection.stop()
  })

  it.each([
    ['usb:NOAUTH', ['NOAUTH unauthorized usb:2-2 transport_id:23'], 'USB_UNAUTHORIZED'],
    ['usb:OFF', ['OFF offline usb:2-3 transport_id:24'], 'USB_OFFLINE'],
    ['usb:SETUP', ['SETUP recovery usb:2-4 transport_id:25'], 'USB_SETUP'],
    ['usb:PHONE123', [usb, 'OTHER device usb:1-3 transport_id:21'], 'USB_SETUP'],
    ['usb:PHONE123', [usb, 'PHONE123 device transport_id:22'], 'NOT_FOUND'],
    ['usb:PHONE123', [usb, 'OTHER device usb:1-2 transport_id:22'], 'NOT_FOUND'],
    ['usb:PHONE123', ['PHONE123 device transport_id:21'], 'NOT_FOUND'],
    ['usb:localhost:5555', ['localhost:5555 device usb:1-2 transport_id:21'], 'NOT_FOUND'],
    ['usb:[::1]:5555', [], 'NOT_FOUND'], ['usb:emulator-5554', [], 'NOT_FOUND'],
    ['usb:PHONE123\n', [], 'NOT_FOUND'], ['usb:;id', [], 'NOT_FOUND']
  ] as const)('refuses unsafe or unavailable USB %s (%j)', async (id, rows, error) => {
    const f = fixture()
    f.state.rows = [...rows]
    await expect(f.connect(id)).rejects.toThrow(error)
    expect(f.commands().every(args => args.includes('devices'))).toBe(true)
    expect(f.stream).not.toHaveBeenCalled()
    expect(f.launch).not.toHaveBeenCalled()
  })

  it('does not grant a USB connection if the transport disappears during the capability probe', async () => {
    const f = fixture()
    f.state.rows = [usb]
    const run = f.run.getMockImplementation()!
    f.run.mockImplementation((binary, args, options) => {
      if (args.includes('ime')) f.state.rows = []
      return run(binary, args, options)
    })
    await expect(f.connect('usb:PHONE123')).rejects.toThrow('SIMULATOR_DISCONNECTED')
    expect(f.stream).not.toHaveBeenCalled()
    expect(f.inputs()).toEqual([])
  })

  it.each([
    { name: 'unplug', rows: [] }, { name: 'replug', rows: [usb.replace('21', '25')] },
    { name: 'different USB port', rows: [usb.replace('1-2', '1-3')] },
    { name: 'offline', rows: [usb.replace('device', 'offline')] }
  ])('ends an active stream on $name', async ({ rows }) => {
    fakeClock()
    const f = fixture(), push = persistent(f)
    f.state.rows = [usb]
    const connection = await f.connect('usb:PHONE123')
    const first = connection.frame()
    await vi.advanceTimersByTimeAsync(0)
    push(f.state.png)
    await first
    f.state.rows = rows
    await expect(connection.frame()).rejects.toThrow('SIMULATOR_DISCONNECTED')
    expect(f.stream.mock.calls[0][1].signal.aborted).toBe(true)
    expect(f.encode).toHaveBeenCalledOnce()
    f.state.rows = [usb]
    await expect(connection.input(home)).rejects.toThrow('SIMULATOR_SESSION_ENDED')
    expect(f.inputs()).toEqual([])
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('Android ADBKeyboard opt-in', () => {
  it('advertises Unicode only when enabled and selected, and sends only package-scoped UTF-8 base64', async () => {
    const f = fixture()
    f.state.enabledIme = `other/.Keyboard\n${keyboard}\n`
    f.state.selectedIme = 'com.android.adbkeyboard/com.android.adbkeyboard.AdbIME\n'
    const connection = await f.connect()
    expect(connection).toMatchObject({ unicode: true, target: { platform: 'android', id: 'emulator-5554', physical: false, adbPath: adb } })
    const text = '你好; $(id) 😀'
    await connection.input({ kind: 'text', text })
    const broadcasts = () => f.commands().filter(args => args.includes('broadcast'))
    expect(broadcasts()).toEqual([['-L', 'tcp:5037', '-t', '7', 'shell', 'am', 'broadcast', '--user', 'current', '-a', 'ADB_INPUT_B64',
      '-p', 'com.android.adbkeyboard', '--es', 'msg', Buffer.from(text).toString('base64')]])
    f.state.selectedIme = 'other/.Keyboard'
    await expect(connection.input({ kind: 'text', text: '再见' })).rejects.toThrow('SIMULATOR_ANDROID_UNICODE_UNAVAILABLE')
    expect(broadcasts()).toHaveLength(1)
    await connection.input({ kind: 'text', text: 'plain text' })
    expect(f.inputs()).toHaveLength(1)
    expect(f.commands().flat()).not.toContain('install')
    expect(f.commands().flat()).not.toContain('set')
  })

  it.each([[keyboard, 'other/.Keyboard'], ['other/.Keyboard', keyboard], [keyboard, `${keyboard}.Spoof`]])(
    'never broadcasts with an unselected, disabled or lookalike keyboard', async (enabled, selected) => {
      const f = fixture()
      f.state.enabledIme = enabled
      f.state.selectedIme = selected
      const connection = await f.connect()
      expect(connection).not.toHaveProperty('unicode')
      await expect(connection.input({ kind: 'text', text: '你好' })).rejects.toThrow('SIMULATOR_ANDROID_UNICODE_UNAVAILABLE')
      expect(f.commands().flat()).not.toContain('broadcast')
    })
})

describe('Android persistent captures', () => {
  it('frames split and coalesced PNGs, drops old frames and bounds concurrent encoding', async () => {
    fakeClock()
    const f = fixture(), push = persistent(f), connection = await f.connect()
    const first = connection.frame()
    expect(connection.frame()).toBe(first)
    await vi.advanceTimersByTimeAsync(0)
    const old = png(), latest = png()
    // The embedded IEND spelling is not a chunk boundary.
    old.write('IEND', 45)
    latest.writeUInt32BE(1000, 16)
    for (const byte of old.subarray(0, -3)) push(Buffer.from([byte]))
    expect(f.encode).not.toHaveBeenCalled()
    push(Buffer.concat([old.subarray(-3), latest, old.subarray(0, 12)]))
    const image = await first
    expect(f.encode).toHaveBeenCalledExactlyOnceWith(latest)
    expect(await connection.frame()).toBe(image)
    await connection.input({ kind: 'tap', x: 1, y: 0 })
    expect(f.inputs().at(-1)?.slice(6)).toEqual(['tap', '999', '0'])
    push(old.subarray(12))
    await connection.frame()
    expect(f.encode).toHaveBeenLastCalledWith(old)
    expect(f.stream).toHaveBeenCalledOnce()
    expect(f.commands().flat()).not.toContain('screencap')
    await connection.stop()
    expect(f.stream.mock.calls[0][1].signal.aborted).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
  })

  it.each(['freeze', 'oversized', 'invalid'] as const)('downgrades on %s and restarts after cooldown', async mode => {
    fakeClock()
    const f = fixture(), push = persistent(f), connection = await f.connect()
    const first = connection.frame()
    await vi.advanceTimersByTimeAsync(0)
    push(f.state.png)
    await first
    const oldPush = f.stream.mock.calls[0][2]
    const malformed = png()
    if (mode === 'oversized') malformed.writeUInt32BE(0xffffffff, 33)
    if (mode === 'invalid') malformed.writeUInt32BE(0, 16)
    oldPush(mode === 'freeze' ? malformed.subarray(0, 20) : malformed)
    if (mode === 'freeze') await vi.advanceTimersByTimeAsync(2500)
    expect(f.stream.mock.calls[0][1].signal.aborted).toBe(true)
    oldPush(png())
    await connection.frame()
    expect(f.commands().filter(args => args.includes('screencap'))).toHaveLength(1)
    expect(f.stream).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(2000)
    const resumed = connection.frame()
    await vi.advanceTimersByTimeAsync(0)
    expect(f.stream).toHaveBeenCalledTimes(2)
    push(png())
    await resumed
    expect(f.commands().filter(args => args.includes('screencap'))).toHaveLength(1)
    await connection.stop()
  })

  it('times out the first frame, coalesces fallback and backs off repeated stalls', async () => {
    fakeClock()
    const f = fixture(), connection = await f.connect()
    persistent(f)
    const first = connection.frame()
    expect(connection.frame()).toBe(first)
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(2500)
    await first
    expect(f.stream.mock.calls[0][1].signal.aborted).toBe(true)
    expect(f.commands().filter(args => args.includes('screencap'))).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(2000)
    const again = connection.frame()
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(2500)
    await again
    expect(f.stream.mock.calls[1][1].signal.aborted).toBe(true)
    await vi.advanceTimersByTimeAsync(3999)
    await connection.frame()
    expect(f.stream).toHaveBeenCalledTimes(2)
    expect(f.commands().filter(args => args.includes('screencap'))).toHaveLength(3)
    await connection.stop()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('falls back if a complete stream envelope cannot be decoded', async () => {
    fakeClock()
    const f = fixture(), push = persistent(f), connection = await f.connect()
    f.encode.mockImplementationOnce(() => { throw Error('private decoder failure') })
    const first = connection.frame()
    await vi.advanceTimersByTimeAsync(0)
    push(png())
    await expect(first).resolves.toMatchObject({ width: 360, height: 800 })
    expect(f.stream.mock.calls[0][1].signal.aborted).toBe(true)
    expect(f.commands().filter(args => args.includes('screencap'))).toHaveLength(1)
    expect(f.encode).toHaveBeenCalledTimes(2)
  })

  it.each(['stop', 'revoke'] as const)('closes a waiting stream on %s without fallback or late frames', async mode => {
    fakeClock()
    const f = fixture(), push = persistent(f), connection = await f.connect()
    const waiting = expect(connection.frame()).rejects.toThrow('SIMULATOR_SESSION_ENDED')
    await vi.advanceTimersByTimeAsync(0)
    if (mode === 'stop') await connection.stop()
    else f.state.live = false
    await vi.advanceTimersByTimeAsync(50)
    await waiting
    expect(f.stream.mock.calls[0][1].signal.aborted).toBe(true)
    push(png())
    expect(f.encode).not.toHaveBeenCalled()
    expect(f.commands().flat()).not.toContain('screencap')
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('Android SDK discovery and target selection', () => {
  it('probes lazily, ignores relative SDK paths and strips inherited ADB routing', async () => {
    const f = fixture()
    expect(f.executable).not.toHaveBeenCalled()
    expect(await f.list()).toEqual({ devices: [
      { id: 'Pixel_8', name: 'Pixel_8', runtime: 'Android', booted: true },
      { id: 'Tablet_1', name: 'Tablet_1', runtime: 'Android', booted: false }
    ] })
    expect(f.executable.mock.calls).toEqual([
      ['/opt/missing/emulator/emulator', '/opt/missing'], [emulator, '/home/qa/Android/Sdk'],
      ['/opt/missing/platform-tools/adb', '/opt/missing'], [adb, '/home/qa/Android/Sdk']
    ])
    for (const [, , { env }] of f.run.mock.calls) {
      expect(env).not.toHaveProperty('ANDROID_SERIAL')
      expect(env).not.toHaveProperty('ADB_SERVER_SOCKET')
      expect(env).not.toHaveProperty('Android_Adb_Server_Address')
      expect(env).not.toHaveProperty('ANDROID_ADB_SERVER_PORT')
    }
  })

  it.each([
    ['darwin', '/Users/qa', {}, '/Users/qa/Library/Android/sdk', '/emulator/emulator'],
    ['win32', 'C:\\Users\\qa', { LOCALAPPDATA: 'D:\\Local' }, 'D:\\Local\\Android\\Sdk', '\\emulator\\emulator.exe']
  ] as const)('checks the %s GUI SDK defaults', async (platform, homePath, env, root, suffix) => {
    const executable = vi.fn(async () => undefined)
    const backend = new AndroidSimulatorBackend(() => { throw Error('unused') }, { platform, home: homePath, env, executable })
    await expect(backend.list(() => true)).resolves.toEqual({ devices: [], issue: 'sdk' })
    expect(executable).toHaveBeenCalledWith(root + suffix, root)
  })

  it('distinguishes missing SDK, missing ADB and a working SDK with no AVDs', async () => {
    const f = fixture()
    f.state.missing.add(emulator)
    await expect(f.list()).resolves.toEqual({ devices: [], issue: 'sdk' })
    f.state.missing.delete(emulator)
    f.state.missing.add(adb)
    await expect(f.list()).resolves.toMatchObject({ issue: 'adb', devices: [{ id: 'Pixel_8' }, { id: 'Tablet_1' }] })
    await expect(f.connect()).rejects.toThrow('SIMULATOR_ADB_REQUIRED')
    f.state.missing.delete(adb)
    f.state.avds = ''
    await expect(f.list()).resolves.toEqual({ devices: [] })
    await expect(f.connect()).rejects.toThrow('SIMULATOR_NOT_FOUND')
    expect(f.launch).not.toHaveBeenCalled()
  })

  it('reattaches the requested AVD among different emulators and excludes offline, USB and network rows', async () => {
    const f = fixture()
    f.state.rows.unshift('emulator-5556 device model:Tablet transport_id:8', 'emulator-5558 offline transport_id:9',
      'emulator-5560 device usb:1-1 transport_id:10', '192.0.2.1:5555 device transport_id:11',
      'USB123456 device usb:1-2 transport_id:12', 'emulator-5554.example:5555 device transport_id:13')
    f.state.names.set('emulator-5556', 'Tablet_1\nOK\n')
    const connection = await f.connect()
    await connection.input(home)
    expect(f.commands().filter(args => args[2] === '-s').map(args => args[3])).toEqual([
      'emulator-5556', 'emulator-5554', 'emulator-5556', 'emulator-5554'
    ])
    expect(f.inputs()).toEqual([['-L', 'tcp:5037', '-t', '7', 'shell', 'input', 'keyevent', '3']])
    expect(f.launch).not.toHaveBeenCalled()
  })

  it.each(['duplicate AVD', 'duplicate transport', 'missing transport', 'unverified console'])(
    'refuses ambiguous targets: %s', async reason => {
      const f = fixture()
      if (reason === 'duplicate AVD') {
        f.state.rows.push('emulator-5556 device transport_id:8')
        f.state.names.set('emulator-5556', 'Pixel_8\nOK\n')
      } else if (reason === 'duplicate transport') f.state.rows.push('USB123 device usb:1 transport_id:7')
      else if (reason === 'missing transport') f.state.rows = ['emulator-5554 device product:sdk']
      else f.state.names.set('emulator-5554', 'Pixel_8\nKO: private output\n')
      await expect(f.connect()).rejects.toThrow(/^SIMULATOR_ANDROID_AMBIGUOUS$/)
      expect(f.launch).not.toHaveBeenCalled()
      expect(f.commands().some(args => args.includes('shell'))).toBe(false)
    })

  it.each(['-wipe-data', 'Pixel_8;id', 'Pixel_8\n', 'emulator-5554', 'NotEnumerated'])(
    'does not launch or query ADB for an unauthorized target %j', async id => {
      const f = fixture()
      await expect(f.connect(id)).rejects.toThrow('SIMULATOR_NOT_FOUND')
      expect(f.launch).not.toHaveBeenCalled()
      expect(f.run.mock.calls.every(([binary]) => binary === emulator)).toBe(true)
    })
})

describe('Android emulator lifecycle', () => {
  it('launches only the selected AVD and waits for Android readiness, without closing it on stop', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance'] })
    const f = fixture()
    const online = f.state.rows
    f.state.rows = []
    f.state.boot = '0\n'
    const connecting = f.connect()
    await vi.advanceTimersByTimeAsync(0)
    expect(f.launch).toHaveBeenCalledExactlyOnceWith(emulator, ['-avd', 'Pixel_8'], expect.any(Object))
    f.state.rows = online
    await vi.advanceTimersByTimeAsync(1000)
    expect(f.commands().filter(args => args.includes('sys.boot_completed'))).toHaveLength(1)
    f.state.boot = '1\n'
    await vi.advanceTimersByTimeAsync(1000)
    const connection = await connecting
    const beforeStop = f.run.mock.calls.length
    await connection.stop()
    await expect(connection.input(home)).rejects.toThrow('SIMULATOR_SESSION_ENDED')
    expect(f.run).toHaveBeenCalledTimes(beforeStop)
  })

  it.each([false, true])('rechecks identity after a stalled boot probe (transport changed: %s)', async changed => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance'] })
    const f = fixture()
    const online = f.state.rows
    f.state.rows = []
    const run = f.run.getMockImplementation()!
    let stalled = false
    f.run.mockImplementation((binary, args, options) => {
      if (!stalled && args.includes('sys.boot_completed')) {
        stalled = true
        return new Promise(() => {})
      }
      return run(binary, args, options)
    })
    const connecting = f.connect()
    await vi.advanceTimersByTimeAsync(0)
    f.state.rows = online
    await vi.advanceTimersByTimeAsync(9000)
    expect(stalled).toBe(true)
    if (changed) f.state.rows = ['emulator-5554 device transport_id:23']
    const result = changed ? expect(connecting).rejects.toThrow('SIMULATOR_DISCONNECTED')
      : connecting.then(connection => connection.stop())
    await vi.advanceTimersByTimeAsync(1000)
    await result
    expect(f.launch).toHaveBeenCalledOnce()
    expect(f.commands().filter(args => args.includes('sys.boot_completed'))).toHaveLength(changed ? 1 : 2)
    expect(f.inputs()).toHaveLength(0)
  })

  it('does not target or launch a replacement for an offline emulator whose AVD is unknown', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance'] })
    const f = fixture()
    f.state.rows = ['emulator-5554 offline transport_id:7']
    const connecting = expect(f.connect()).rejects.toThrow('SIMULATOR_ANDROID_BOOT_TIMEOUT')
    await vi.advanceTimersByTimeAsync(LOCAL_SIMULATOR_BOOT_MS + 100)
    await connecting
    expect(f.launch).not.toHaveBeenCalled()
    expect(f.commands().every(args => args.includes('-list-avds') || args.includes('devices'))).toBe(true)
  })

  it.each(['exit', 'timeout', 'revoke'] as const)('ends an incomplete cold boot on %s without launching again', async mode => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance'] })
    const f = fixture()
    f.state.rows = []
    const result = expect(f.connect()).rejects.toThrow(mode === 'exit' ? 'SIMULATOR_ANDROID_LAUNCH_FAILED'
      : mode === 'timeout' ? 'SIMULATOR_ANDROID_BOOT_TIMEOUT' : 'SIMULATOR_SESSION_ENDED')
    await vi.advanceTimersByTimeAsync(0)
    if (mode === 'exit') f.state.exited = true
    if (mode === 'revoke') f.state.live = false
    await vi.advanceTimersByTimeAsync(mode === 'timeout' ? LOCAL_SIMULATOR_BOOT_MS + 100 : 1000)
    await result
    expect(f.launch).toHaveBeenCalledTimes(1)
    expect(f.commands().every(args => args.includes('-list-avds') || args.includes('devices'))).toBe(true)
  })
})

describe('Android frames, input and connection revocation', () => {
  it('captures one frame on demand and maps taps, holds and swipes to original pixels', async () => {
    const f = fixture(), connection = await f.connect()
    expect(f.encode).not.toHaveBeenCalled()
    await expect(connection.input({ kind: 'tap', x: 0, y: 0 })).rejects.toThrow('SIMULATOR_DISPLAY_UNAVAILABLE')
    await expect(connection.frame()).resolves.toMatchObject({ width: 360, height: 800, capturedAt: expect.any(Number) })
    expect(f.encode).toHaveBeenCalledExactlyOnceWith(f.state.png)
    expect(f.commands().filter(args => args.includes('screencap'))).toEqual([['-L', 'tcp:5037', '-t', '7', 'exec-out', 'screencap', '-p']])
    await connection.input({ kind: 'tap', x: 1, y: 0 })
    await connection.input({ kind: 'tap', x: 0.5, y: 0.5, holdMs: 2000 })
    await connection.input({ kind: 'swipe', x: 0, y: 0.5, endX: 1, endY: 1, durationMs: 100 })
    expect(f.inputs().map(args => args.slice(6))).toEqual([
      ['tap', '1079', '0'], ['swipe', '540', '1200', '540', '1200', '2000'], ['swipe', '0', '1200', '1079', '2399', '100']
    ])
  })

  it.each(['not PNG', 'too large', 'invalid dimensions', 'truncated'])('rejects %s before encoding', async reason => {
    const f = fixture(), connection = await f.connect()
    if (reason === 'not PNG') f.state.png = Buffer.from('private command error')
    else if (reason === 'too large') f.state.png = Buffer.alloc(32 * 1024 * 1024 + 1)
    else if (reason === 'invalid dimensions') f.state.png.writeUInt32BE(9000, 16)
    else f.state.png = f.state.png.subarray(0, -1)
    await expect(connection.frame()).rejects.toThrow(reason === 'too large' ? 'SIMULATOR_DISCONNECTED' : 'SIMULATOR_INVALID_FRAME')
    expect(f.encode).not.toHaveBeenCalled()
  })

  it('allows only fixed key events and safe text, with spaces encoded for the device shell', async () => {
    const f = fixture(), connection = await f.connect()
    await connection.input({ kind: 'text', text: ' a_b+C./-/@,: ' })
    await connection.input({ kind: 'button', button: 'back' })
    await connection.input({ kind: 'button', button: 'recents' })
    expect(f.inputs().map(args => args.slice(6))).toEqual([['text', '%sa_b+C./-/@,:%s'], ['keyevent', '4'], ['keyevent', '187']])
    const n = f.run.mock.calls.length
    for (const text of ['', 'x'.repeat(201), 'test\n', 'a;id', 'x $(id)', 'a&b', 'a\\ b', '%s', 'a"', 'a*']) {
      await expect(connection.input({ kind: 'text', text })).rejects.toThrow('SIMULATOR_INVALID_INPUT')
    }
    await expect(connection.input({ kind: 'button', button: 'lock' })).rejects.toThrow('SIMULATOR_INVALID_INPUT')
    await expect(connection.input({ kind: 'command', command: 'id' } as unknown as LocalSimulatorInput)).rejects.toThrow('SIMULATOR_INVALID_INPUT')
    expect(f.run).toHaveBeenCalledTimes(n)
  })

  it('rejects malformed gestures before querying or sending input', async () => {
    const f = fixture(), connection = await f.connect()
    await connection.frame()
    const n = f.run.mock.calls.length
    for (const input of [null, { kind: 'tap', x: NaN, y: 1 }, { kind: 'tap', x: 1.01, y: 0 },
      { kind: 'tap', x: 0, y: 0, holdMs: 2001 }, { kind: 'swipe', x: 0, y: 0, endX: 1, endY: 1, durationMs: 99 }]) {
      await expect(connection.input(input as LocalSimulatorInput)).rejects.toThrow('SIMULATOR_INVALID_INPUT')
    }
    expect(f.run).toHaveBeenCalledTimes(n)
  })

  it('rejects a transport replacement during the serial-only console lookup', async () => {
    const f = fixture(), connection = await f.connect()
    const run = f.run.getMockImplementation()!
    f.run.mockImplementation((binary, args, options) => {
      if (args.includes('emu')) f.state.rows = ['emulator-5554 device transport_id:8']
      return run(binary, args, options)
    })
    await expect(connection.input(home)).rejects.toThrow('SIMULATOR_DISCONNECTED')
    expect(f.inputs()).toEqual([])
  })

  it('never reattaches to a reused console port or sends input to a different transport', async () => {
    const f = fixture(), connection = await f.connect()
    f.state.rows = ['emulator-5554 device transport_id:9']
    await expect(connection.input(home)).rejects.toThrow('SIMULATOR_DISCONNECTED')
    f.state.rows = ['emulator-5554 device transport_id:7']
    await expect(connection.input(home)).rejects.toThrow('SIMULATOR_SESSION_ENDED')
    expect(f.inputs()).toEqual([])
    expect(f.launch).not.toHaveBeenCalled()
  })

  it('does not replay a failed input or expose subprocess arguments and output', async () => {
    const f = fixture(), connection = await f.connect()
    const run = f.run.getMockImplementation()!
    f.run.mockImplementation((binary, args, options) => args.includes('input')
      ? Promise.reject(Error('private diagnostic: input text secret')) : run(binary, args, options))
    await expect(connection.input({ kind: 'text', text: 'secret' })).rejects.toThrow(/^SIMULATOR_DISCONNECTED$/)
    await expect(connection.input(home)).rejects.toThrow('SIMULATOR_SESSION_ENDED')
    expect(f.inputs()).toHaveLength(1)
  })

  it.each(['revoke', 'stop', 'timeout'] as const)('aborts a pending operation on %s and ignores late output', async mode => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance'] })
    const f = fixture(), connection = await f.connect()
    const run = f.run.getMockImplementation()!
    let signal: AbortSignal | undefined, release: ((value: typeof f.state.png) => void) | undefined
    f.run.mockImplementation((binary, args, options) => args.includes('screencap')
      ? new Promise(resolve => { signal = options.signal; release = resolve }) : run(binary, args, options))
    const result = expect(connection.frame()).rejects.toThrow(mode === 'timeout' ? 'SIMULATOR_DISCONNECTED' : 'SIMULATOR_SESSION_ENDED')
    await vi.advanceTimersByTimeAsync(0)
    expect(signal?.aborted).toBe(false)
    if (mode === 'stop') await connection.stop()
    if (mode === 'revoke') f.state.live = false
    await vi.advanceTimersByTimeAsync(mode === 'timeout' ? 8000 : 50)
    await result
    expect(signal?.aborted).toBe(true)
    release?.(f.state.png)
    expect(f.encode).not.toHaveBeenCalled()
    await expect(connection.input(home)).rejects.toThrow('SIMULATOR_SESSION_ENDED')
    expect(f.inputs()).toEqual([])
  })
})
