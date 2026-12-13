import { execFile, spawn } from 'node:child_process'
import { constants } from 'node:fs'
import { access, realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { posix, win32 } from 'node:path'
import { SIMULATOR_LIMITS } from '@kun/remote-protocol'
import { LOCAL_SIMULATOR_BOOT_MS, type LocalSimulatorInput, type LocalSimulatorInventory } from '../../shared/local-simulator'
import type { EncodeSimulatorFrame } from '../remote-simulator/adapter'
import type { Current, LocalSimulatorBackend, LocalSimulatorConnection } from './backend'
import { adbLocal, adbRequest, adbStream, prepareAdb } from './android-adb'
import { PngFrames, pngSize, pngBytes, type PngSize } from './android-frames'

const queryBytes = 256 * 1024
const queryMs = 8_000
const streamFreezeMs = 2_500
const streamInitialRetryMs = 2_000
const streamMaxRetryMs = 16_000
const sessionEnded = 'SIMULATOR_SESSION_ENDED'
const disconnected = 'SIMULATOR_DISCONNECTED'
const ambiguous = 'SIMULATOR_ANDROID_AMBIGUOUS'
const commandFailed = 'SIMULATOR_ANDROID_COMMAND_FAILED'
const commandTimeout = 'SIMULATOR_ANDROID_COMMAND_TIMEOUT'
const fail = (code: string): never => { throw new Error(code) }
const check = (current: Current) => { if (!current()) fail(sessionEnded) }
const avdName = (name: string) => /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,199}$/.test(name) && !/\s/.test(name)
const lines = (bytes: Buffer) => bytes.toString('utf8').split(/\r?\n/).filter(Boolean)

type CommandOptions = { current: Current; signal: AbortSignal; maxBuffer: number; env: NodeJS.ProcessEnv }
type LaunchState = () => boolean
interface AndroidDependencies {
  platform: NodeJS.Platform
  home: string
  env: NodeJS.ProcessEnv
  executable(candidate: string, sdkRoot: string): Promise<string | undefined>
  run(binary: string, args: string[], options: CommandOptions): Promise<Buffer>
  prepareAdb(binary: string, options: CommandOptions): Promise<void>
  stream: typeof adbStream
  launch(binary: string, args: string[], env: NodeJS.ProcessEnv): LaunchState
}

async function executable(candidate: string, sdkRoot: string) {
  const path = process.platform === 'win32' ? win32 : posix
  try {
    const [binary, root] = await Promise.all([realpath(candidate), realpath(sdkRoot)])
    const relative = path.relative(root, binary)
    if (!relative || path.isAbsolute(relative) || relative === '..' || relative.startsWith(`..${path.sep}`)) return
    if (!(await stat(binary)).isFile()) return
    await access(binary, constants.X_OK)
    return binary
  } catch { return undefined }
}

const defaults: AndroidDependencies = {
  platform: process.platform,
  home: homedir(),
  env: process.env,
  executable,
  prepareAdb,
  stream: adbStream,
  run: (binary, args, options) => args[0] === '-L' && args[4] !== 'emu'
    ? adbRequest(args.slice(2), options)
    : new Promise((resolve, reject) => {
      execFile(binary, args, { env: options.env, maxBuffer: options.maxBuffer, signal: options.signal,
        encoding: 'buffer', windowsHide: true, killSignal: 'SIGKILL' },
        (error, stdout) => error ? reject(error) : resolve(stdout))
    }),
  launch: (binary, args, env) => {
    const child = spawn(binary, args, { env, detached: true, shell: false, stdio: 'ignore' })
    let ended = false
    child.once('error', () => { ended = true })
    child.once('exit', () => { ended = true })
    child.unref()
    return () => ended
  }
}

// No inherited server/serial selectors, including differently-cased Windows environment keys.
function localEnv(source: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(source).filter(([key]) => {
    const upper = key.toUpperCase()
    return !upper.startsWith('ADB_') && !upper.startsWith('ANDROID_ADB_') && upper !== 'ANDROID_SERIAL'
  }))
}

// A bounded lease for the short-lived CLI only. Aborting never signals a daemon or emulator.
async function bounded<T>(current: Current, ms: number, start: (signal: AbortSignal) => Promise<T>): Promise<T> {
  check(current)
  if (ms <= 0) fail(commandTimeout)
  const abort = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined, watch: ReturnType<typeof setInterval> | undefined
  try {
    const guard = new Promise<never>((_, reject) => {
      const end = (code: string) => { reject(new Error(code)); abort.abort() }
      timer = setTimeout(() => end(current() ? commandTimeout : sessionEnded), ms)
      watch = setInterval(() => { if (!current()) end(sessionEnded) }, 50)
    })
    const value = await Promise.race([guard, start(abort.signal)])
    check(current)
    return value
  } finally {
    clearTimeout(timer)
    clearInterval(watch)
  }
}

type Instance = { serial: string; transport: string; usb?: string }
type UsbDevice = { serial: string; usb: string; transport?: string; name: string; state: 'ready' | 'unauthorized' | 'offline' | 'setup' }
const usbSerial = (value: string) => /^[A-Za-z0-9][A-Za-z0-9_-]{0,199}$/.test(value) && !/\s|^emulator-/i.test(value)
function parseDevices(bytes: Buffer) {
  const [header, ...rows] = lines(bytes)
  if (header !== 'List of devices attached') fail(commandFailed)
  const tagged = (fields: string[], prefix: string) => fields.filter(field => field.startsWith(prefix)).map(field => field.slice(prefix.length))
  const entries = rows.map(line => {
    const [serial, state, ...fields] = line.split(/[\t ]+/)
    return { serial, state, ids: tagged(fields, 'transport_id:'), usb: tagged(fields, 'usb:'), model: tagged(fields, 'model:')[0] }
  })
  const serials = new Map<string, number>(), transports = new Map<string, number>(), ports = new Map<string, number>()
  const count = (map: Map<string, number>, key: string) => map.set(key, (map.get(key) ?? 0) + 1)
  for (const entry of entries) {
    count(serials, entry.serial)
    for (const id of entry.ids) count(transports, id)
    for (const port of entry.usb) count(ports, port)
  }
  const transport = ({ ids, serial }: typeof entries[number]) => {
    const [id] = ids
    if (ids.length === 1 && /^[1-9][0-9]{0,19}$/.test(id) && BigInt(id) <= 18446744073709551615n &&
        serials.get(serial) === 1 && transports.get(id) === 1) return id
  }
  return { entries, serials, ports, transport }
}

type AdbDevices = ReturnType<typeof parseDevices>
function instances(scan: AdbDevices) {
  const online: Instance[] = []
  let unavailable = false
  for (const entry of scan.entries) {
    const { serial, state, usb } = entry
    if (!/^emulator-[1-9][0-9]{3,4}$/.test(serial)) continue
    const port = Number(serial.slice(9))
    if (port < 1024 || port > 65534 || usb.length) continue
    if (state !== 'device') { unavailable = true; continue }
    const transport = scan.transport(entry) ?? fail(ambiguous)
    online.push({ serial, transport })
    if (online.length > 64) fail(ambiguous)
  }
  return { online, unavailable }
}

function usbDevices(scan: AdbDevices) {
  const devices: UsbDevice[] = []
  for (const entry of scan.entries) {
    const { serial, usb: [usb], model } = entry
    if (!usbSerial(serial) || entry.usb.length !== 1 || !/^[!-~]{1,200}$/.test(usb) ||
        scan.serials.get(serial) !== 1 || scan.ports.get(usb) !== 1) continue
    const transport = scan.transport(entry)
    const state = entry.state === 'device' && transport ? 'ready' : entry.state === 'unauthorized' ? 'unauthorized' :
      entry.state === 'offline' ? 'offline' : 'setup'
    const name = model && /^[A-Za-z0-9_.-]{1,100}$/.test(model) ? model.replaceAll('_', ' ') : serial
    devices.push({ serial, usb, transport, name, state })
  }
  return devices
}

const same = (a: Instance, b: Instance) => a.serial === b.serial && a.transport === b.transport && a.usb === b.usb
const named = (bytes: Buffer) => {
  const output = lines(bytes)
  return output.length === 2 && output[1] === 'OK' && avdName(output[0]) ? output[0] : undefined
}

const keyboardComponents = new Set(['com.android.adbkeyboard/.AdbIME', 'com.android.adbkeyboard/com.android.adbkeyboard.AdbIME'])
const isKeyboard = (value: string) => keyboardComponents.has(value)
const unicodeRequired = 'SIMULATOR_ANDROID_UNICODE_UNAVAILABLE'
function inputArgs(input: LocalSimulatorInput, size?: PngSize): { args: string[]; keyboard?: true } {
  const invalid = () => fail('SIMULATOR_INVALID_INPUT')
  if (!input) return invalid()
  if (input.kind === 'button') {
    const code = input.button === 'home' ? '3' : input.button === 'back' ? '4' : input.button === 'recents' ? '187' : invalid()
    return { args: ['shell', 'input', 'keyevent', code] }
  }
  if (input.kind === 'text') {
    const { text } = input
    if (typeof text !== 'string' || !text.length || text.length > 200 || /[\p{Cc}\p{Cs}\p{Zl}\p{Zp}]/u.test(text)) return invalid()
    // ADB joins shell arguments for the device shell. Never send raw Unicode or shell punctuation.
    if (/^[A-Za-z0-9 ._@+,:/-]+$/.test(text)) return { args: ['shell', 'input', 'text', text.replaceAll(' ', '%s')] }
    if (!/[^\x20-\x7e]/.test(text)) return invalid()
    return { keyboard: true, args: ['shell', 'am', 'broadcast', '--user', 'current', '-a', 'ADB_INPUT_B64', '-p', 'com.android.adbkeyboard', '--es', 'msg', Buffer.from(text).toString('base64')] }
  }
  if (input.kind !== 'tap' && input.kind !== 'swipe') return invalid()
  if (!size) return fail('SIMULATOR_DISPLAY_UNAVAILABLE')
  const pixel = (value: number, dimension: number) => Number.isFinite(value) && value >= 0 && value <= 1
    ? String(Math.min(dimension - 1, Math.floor(value * dimension))) : invalid()
  const start = [pixel(input.x, size.width), pixel(input.y, size.height)]
  if (input.kind === 'tap') {
    const hold = input.holdMs === undefined ? 0 : input.holdMs
    if (!Number.isInteger(hold) || hold < 0 || hold > 2000) return invalid()
    return { args: ['shell', 'input', ...(hold ? ['swipe', ...start, ...start, String(hold)] : ['tap', ...start])] }
  }
  if (!Number.isInteger(input.durationMs) || input.durationMs < 100 || input.durationMs > 2000) return invalid()
  return { args: ['shell', 'input', 'swipe', ...start, pixel(input.endX, size.width), pixel(input.endY, size.height), String(input.durationMs)] }
}

export class AndroidSimulatorBackend implements LocalSimulatorBackend {
  private readonly deps: AndroidDependencies
  constructor(private readonly encode: EncodeSimulatorFrame, dependencies: Partial<AndroidDependencies> = {}) {
    this.deps = { ...defaults, ...dependencies }
  }

  private supported() { return ['darwin', 'linux', 'win32'].includes(this.deps.platform) }

  private async tool(kind: 'emulator' | 'adb', current: Current) {
    const { platform, home, env } = this.deps
    const windows = platform === 'win32', path = windows ? win32 : posix
    const fullPath = (root: string | undefined): root is string => !!root && (windows ? /^[A-Za-z]:[\\/]/.test(root) : path.isAbsolute(root))
    const defaultRoot = windows ? path.join(fullPath(env.LOCALAPPDATA) ? env.LOCALAPPDATA : path.join(home, 'AppData', 'Local'), 'Android', 'Sdk')
      : platform === 'darwin' ? path.join(home, 'Library', 'Android', 'sdk') : path.join(home, 'Android', 'Sdk')
    const folder = kind === 'adb' ? 'platform-tools' : 'emulator'
    for (const root of new Set([env.ANDROID_HOME, env.ANDROID_SDK_ROOT, defaultRoot].filter(fullPath))) {
      const binary = await bounded(current, queryMs, () => this.deps.executable(path.join(root, folder, kind + (windows ? '.exe' : '')), root))
      if (fullPath(binary)) return binary
    }
    check(current)
    return undefined
  }

  private async command(binary: string, args: string[], current: Current, deadline: number, maxBuffer = queryBytes) {
    const env = localEnv(this.deps.env)
    return bounded(current, Math.min(queryMs, deadline - performance.now()), async signal => {
      let output: Buffer
      try { output = await this.deps.run(binary, args, { current, signal, maxBuffer, env }) }
      catch { return fail(commandFailed) }
      if (output.length > maxBuffer) fail(commandFailed)
      return output
    })
  }

  private adb(binary: string, args: string[], current: Current, deadline: number, maxBuffer?: number) {
    return this.command(binary, [...adbLocal, ...args], current, deadline, maxBuffer)
  }

  private prepare(binary: string, current: Current) {
    return bounded(current, queryMs, async signal => {
      try { await this.deps.prepareAdb(binary, { current, signal, maxBuffer: queryBytes, env: localEnv(this.deps.env) }) }
      catch { fail('SIMULATOR_ADB_REQUIRED') }
    })
  }

  private async avds(emulator: string, current: Current) {
    return [...new Set(lines(await this.command(emulator, ['-list-avds'], current, performance.now() + queryMs)).filter(avdName))]
  }

  private async scan(adb: string, current: Current, deadline: number) {
    return parseDevices(await this.adb(adb, ['devices', '-l'], current, deadline))
  }

  private async discover(adb: string, current: Current, deadline: number, initial?: AdbDevices) {
    const scan = async () => instances(await this.scan(adb, current, deadline))
    const { online: before, unavailable } = initial ? instances(initial) : await scan()
    const known: (Instance & { name: string })[] = []
    let unknown = false
    for (const instance of before) {
      // `adb emu` addresses the loopback console by serial, not by ADB transport ID.
      const name = named(await this.adb(adb, ['-s', instance.serial, 'emu', 'avd', 'name'], current, deadline))
      if (name) known.push({ ...instance, name })
      else unknown = true
    }
    if (before.length) {
      const { online: after, unavailable: changed } = await scan()
      if (before.length !== after.length || before.some(a => !after.some(b => same(a, b)))) fail(ambiguous)
      return { known, unknown, unavailable: unavailable || changed }
    }
    return { known, unknown, unavailable }
  }

  async list(current: Current): Promise<LocalSimulatorInventory> {
    check(current)
    if (!this.supported()) return { devices: [], issue: 'unsupported' }
    let avds: string[] = [], sdkMissing = true
    try {
      const emulator = await this.tool('emulator', current)
      if (emulator) {
        avds = await this.avds(emulator, current)
        sdkMissing = false
      }
    } catch { check(current) }
    const virtual = avds.map(name => ({ id: name, name, runtime: 'Android', booted: false }))
    let physical: LocalSimulatorInventory['devices'] = []
    try {
      const adb = await this.tool('adb', current)
      if (!adb) return { devices: virtual, issue: sdkMissing ? 'sdk' : 'adb' }
      await this.prepare(adb, current)
      const deadline = performance.now() + queryMs
      const scan = await this.scan(adb, current, deadline)
      physical = usbDevices(scan).map(({ serial, name, state }) => ({
        id: `usb:${serial}`, name, runtime: 'Android', booted: state === 'ready', kind: 'physical' as const, state
      }))
      if (virtual.length) {
        const { known } = await this.discover(adb, current, deadline, scan)
        for (const device of virtual) device.booted = known.filter(instance => instance.name === device.id).length === 1
      }
      return { devices: [...virtual, ...physical], ...(sdkMissing && !physical.length ? { issue: 'sdk' as const } : {}) }
    } catch {
      check(current)
      // A failed emulator console lookup does not make an independently discovered USB device unusable.
      return { devices: [...virtual, ...physical], ...(physical.length ? {} : { issue: 'adb' as const }) }
    }
  }

  async connect(deviceId: string, current: Current): Promise<LocalSimulatorConnection> {
    check(current)
    if (!this.supported()) return fail('SIMULATOR_UNSUPPORTED')
    if (typeof deviceId !== 'string') return fail('SIMULATOR_NOT_FOUND')
    if (deviceId.startsWith('usb:')) return this.connectUsb(deviceId.slice(4), current)
    if (!avdName(deviceId)) return fail('SIMULATOR_NOT_FOUND')
    const emulator = await this.tool('emulator', current) ?? fail('SIMULATOR_SDK_REQUIRED')
    if (!(await this.avds(emulator, current)).includes(deviceId)) return fail('SIMULATOR_NOT_FOUND')
    const adb = await this.tool('adb', current) ?? fail('SIMULATOR_ADB_REQUIRED')
    await this.prepare(adb, current)
    const target = async (active: Current, deadline: number): Promise<{ instance?: Instance; unavailable: boolean }> => {
      const { known, unknown, unavailable } = await this.discover(adb, active, Math.min(deadline, performance.now() + queryMs))
      const matches = known.filter(instance => instance.name === deviceId)
      if (unknown || matches.length > 1) return fail(ambiguous)
      return { instance: matches[0], unavailable }
    }
    const deadline = performance.now() + LOCAL_SIMULATOR_BOOT_MS
    let pinned: Instance | undefined, launched: LaunchState | undefined
    while (performance.now() < deadline) {
      check(current)
      if (launched?.()) return fail('SIMULATOR_ANDROID_LAUNCH_FAILED')
      try {
        const { instance, unavailable } = await target(current, deadline)
        if (pinned && (!instance || !same(pinned, instance))) return fail(disconnected)
        if (instance) {
          pinned = instance
          const ready = await this.adb(adb, ['-t', instance.transport, 'shell', 'getprop', 'sys.boot_completed'], current, deadline)
          if (ready.toString('utf8').trim() === '1') {
            if (launched?.()) return fail('SIMULATOR_ANDROID_LAUNCH_FAILED')
            return this.open(adb, instance, async (active, until) => (await target(active, until)).instance, current)
          }
        } else if (!launched && !unavailable) {
          // An offline emulator may already be the selected AVD. It cannot be targeted or safely replaced.
          check(current)
          try { launched = this.deps.launch(emulator, ['-avd', deviceId], localEnv(this.deps.env)) }
          catch { return fail('SIMULATOR_ANDROID_LAUNCH_FAILED') }
        }
      } catch (error) {
        check(current)
        // A cold AVD can stall a console or getprop read. Recheck its identity on the
        // next poll, never re-launch, change the pinned transport or replay input.
        if (!(error instanceof Error && error.message === commandTimeout && (launched || pinned))) throw error
      }
      const delay = Math.min(1000, deadline - performance.now())
      if (delay <= 0) break
      await bounded(current, delay + queryMs, signal => new Promise(resolve => {
        const timer = setTimeout(resolve, delay)
        signal.addEventListener('abort', () => clearTimeout(timer), { once: true })
      }))
    }
    check(current)
    return fail('SIMULATOR_ANDROID_BOOT_TIMEOUT')
  }

  private async connectUsb(serial: string, current: Current) {
    if (!usbSerial(serial)) return fail('SIMULATOR_NOT_FOUND')
    const adb = await this.tool('adb', current) ?? fail('SIMULATOR_ADB_REQUIRED')
    await this.prepare(adb, current)
    const find = async (active: Current, deadline: number) => usbDevices(await this.scan(adb, active, deadline)).find(device => device.serial === serial)
    const deadline = performance.now() + queryMs
    const device = await find(current, deadline) ?? fail('SIMULATOR_NOT_FOUND')
    if (device.state === 'unauthorized') return fail('SIMULATOR_ANDROID_USB_UNAUTHORIZED')
    if (device.state === 'offline') return fail('SIMULATOR_ANDROID_USB_OFFLINE')
    if (device.state !== 'ready' || !device.transport) return fail('SIMULATOR_ANDROID_USB_SETUP')
    const target = async (active: Current, until: number) => {
      const latest = await find(active, until)
      if (latest?.state === 'ready' && latest.transport) return { serial, transport: latest.transport, usb: latest.usb }
    }
    return this.open(adb, { serial, transport: device.transport, usb: device.usb }, target, current)
  }

  private async hasKeyboard(adb: string, transport: string, current: Current, deadline: number) {
    const enabled = await this.adb(adb, ['-t', transport, 'shell', 'ime', 'list', '-s'], current, deadline)
    if (!lines(enabled).some(line => isKeyboard(line.trim()))) return false
    const selected = await this.adb(adb, ['-t', transport, 'shell', 'settings', '--user', 'current', 'get', 'secure', 'default_input_method'], current, deadline)
    return isKeyboard(selected.toString('utf8').trim())
  }

  private async open(adb: string, instance: Instance, target: (current: Current, deadline: number) => Promise<Instance | undefined>, current: Current) {
    let unicode = false
    try { unicode = await this.hasKeyboard(adb, instance.transport, current, performance.now() + queryMs) }
    catch { check(current) }
    if (instance.usb) {
      const verified = await target(current, performance.now() + queryMs)
      if (!verified || !same(instance, verified)) return fail(disconnected)
    }
    return this.connection(adb, instance, target, current, unicode)
  }

  private connection(adb: string, instance: Instance, target: (current: Current, deadline: number) => Promise<Instance | undefined>, current: Current, unicode: boolean) {
    type Raw = { bytes: Buffer; dimensions: PngSize; capturedAt: number }
    type Frame = Awaited<ReturnType<LocalSimulatorConnection['frame']>>
    let stopped = false, size: PngSize | undefined
    let latest: Raw | undefined, encoded: { source: Raw; frame: Frame } | undefined
    let stream: AbortController | undefined, firstFrame: Promise<void> | undefined
    let retryAt = 0, retryDelay = streamInitialRetryMs, pending: Promise<Frame> | undefined
    const active = () => !stopped && current()
    const stop = () => {
      stopped = true
      stream?.abort()
      latest = undefined
      encoded = undefined
    }
    const lost = (): never => {
      const revoked = !active()
      stop()
      return fail(revoked ? sessionEnded : disconnected)
    }
    const verify = async (deadline: number) => {
      check(active)
      try {
        const verified = await target(active, deadline)
        if (verified && same(instance, verified)) { check(active); return }
      } catch { /* never expose ADB diagnostics */ }
      return lost()
    }
    const send = async (args: string[], deadline: number, maxBuffer?: number) => {
      check(active)
      try { return await this.adb(adb, ['-t', instance.transport, ...args], active, deadline, maxBuffer) }
      catch { return lost() }
    }
    const startStream = () => {
      const controller = new AbortController(), { signal } = controller
      const parser = new PngFrames()
      let watchdog: ReturnType<typeof setTimeout> | undefined
      let ready: (() => void) | undefined
      firstFrame = new Promise<void>(resolve => { ready = resolve })
      const watch = setInterval(() => { if (!active()) controller.abort() }, 50)
      const resetWatchdog = () => {
        clearTimeout(watchdog)
        watchdog = setTimeout(() => controller.abort(), streamFreezeMs)
        watchdog.unref()
      }
      signal.addEventListener('abort', () => {
        clearInterval(watch)
        clearTimeout(watchdog)
        stream = undefined
        firstFrame = undefined
        latest = undefined
        encoded = undefined
        retryAt = performance.now() + retryDelay
        retryDelay = Math.min(streamMaxRetryMs, retryDelay * 2)
        ready?.()
      }, { once: true })
      watch.unref()
      stream = controller
      resetWatchdog()
      void Promise.resolve().then(() => this.deps.stream(instance.transport, {
        current: active, signal, maxBuffer: pngBytes
      }, bytes => {
        if (signal.aborted || !active()) return
        try {
          const raw = parser.push(bytes)
          if (!raw) return
          latest = { ...raw, capturedAt: Date.now() }
          encoded = undefined
          retryDelay = streamInitialRetryMs
          resetWatchdog()
          ready?.()
          ready = undefined
          firstFrame = undefined
        } catch { controller.abort() }
      })).then(() => controller.abort(), () => controller.abort())
    }
    const encode = (raw: Raw): Frame => {
      check(active)
      const frame = this.encode(raw.bytes)
      if (!Number.isSafeInteger(frame.width) || frame.width < 1 || !Number.isSafeInteger(frame.height) || frame.height < 1 ||
          typeof frame.image !== 'string' || frame.image.length > SIMULATOR_LIMITS.frameBytes) return fail('SIMULATOR_INVALID_FRAME')
      check(active)
      size = raw.dimensions
      return { ...frame, capturedAt: raw.capturedAt }
    }
    const nextFrame = async () => {
      check(active)
      const deadline = performance.now() + 2 * queryMs
      let verified = false
      const verifyOnce = async () => {
        if (!verified) await verify(deadline)
        verified = true
      }
      // A cached frame must not hide a USB unplug or silently follow a new transport.
      if (instance.usb) await verifyOnce()
      if (!stream && performance.now() >= retryAt) {
        await verifyOnce()
        check(active)
        startStream()
      }
      if (firstFrame) {
        await firstFrame
        // The startup wait may have spanned a disconnect. Re-verify before a new request.
        verified = false
      }
      check(active)
      if (instance.usb) await verifyOnce()
      const raw = latest
      if (raw) {
        if (encoded?.source === raw) return encoded.frame
        try {
          const frame = encode(raw)
          encoded = { source: raw, frame }
          return frame
        } catch {
          check(active)
          stream?.abort()
        }
      }
      await verifyOnce()
      const bytes = await send(['exec-out', 'screencap', '-p'], deadline, pngBytes)
      try { return encode({ bytes, dimensions: pngSize(bytes), capturedAt: Date.now() }) }
      catch { check(active); return fail('SIMULATOR_INVALID_FRAME') }
    }
    return {
      target: { platform: 'android' as const, id: instance.serial, physical: !!instance.usb, adbPath: adb, transport: instance.transport },
      ...(unicode ? { unicode: true } : {}),
      frame: () => pending ??= nextFrame().finally(() => { pending = undefined }),
      input: async (input: LocalSimulatorInput) => {
        check(active)
        const { args, keyboard } = inputArgs(input, size)
        if (keyboard && !unicode) return fail(unicodeRequired)
        const deadline = performance.now() + 2 * queryMs
        await verify(deadline)
        if (keyboard) {
          let selected: boolean
          try { selected = await this.hasKeyboard(adb, instance.transport, active, deadline) }
          catch { return lost() }
          if (!selected) return fail(unicodeRequired)
          if (instance.usb) await verify(deadline)
        }
        await send(args, deadline)
        check(active)
      },
      stop: async () => stop()
    }
  }
}
