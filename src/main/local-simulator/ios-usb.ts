import { createServer, request, type IncomingMessage, type ServerResponse } from 'node:http'
import { createConnection, type Socket } from 'node:net'
import { randomBytes } from 'node:crypto'
import type { Current } from './backend'
import { boundedJson, check, errorCode, fail, iosTemp, record, startIosCommand, type RunIosCommand } from './ios-tools'
import { join } from 'node:path'

export const usbUnavailable = 'SIMULATOR_IOS_USB_UNAVAILABLE'
export const offline = 'SIMULATOR_IOS_DEVICE_OFFLINE'
export const unauthorized = 'SIMULATOR_IOS_DEVICE_UNAUTHORIZED'
export const locked = 'SIMULATOR_IOS_DEVICE_LOCKED'
export const developerMode = 'SIMULATOR_IOS_DEVELOPER_MODE_REQUIRED'
export const notRunning = 'SIMULATOR_IOS_WDA_NOT_RUNNING'
export const iosUdid = (value: unknown): value is string => typeof value === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{8}-[a-f0-9]{16})$/i.test(value)

export interface IosUsbDevice {
  udid: string; name: string; runtime: string; muxId?: number
  state: 'ready' | 'unauthorized' | 'offline' | 'setup'
  issue?: typeof locked | typeof developerMode
}
export interface UsbForward { url: string; close(): Promise<void> }
interface MuxDevice { id: number; udid: string }

export function usbDevices(raw: unknown): MuxDevice[] {
  const list = record(raw).DeviceList
  return (Array.isArray(list) ? list : []).flatMap((entry: unknown) => {
    const { DeviceID, ConnectionType, SerialNumber } = record(record(entry).Properties)
    return ConnectionType === 'USB' && iosUdid(SerialNumber) && typeof DeviceID === 'number' &&
      Number.isInteger(DeviceID) && DeviceID > 0 && DeviceID <= 0xffffffff ? [{ id: DeviceID, udid: SerialNumber }] : []
  })
}

export function coreDevices(raw: unknown, mux: MuxDevice[]): IosUsbDevice[] {
  const list = record(record(raw).result).devices
  if (!Array.isArray(list)) fail(usbUnavailable)
  const found = new Map<string, IosUsbDevice>()
  for (const entry of list as unknown[]) {
    const { hardwareProperties, deviceProperties, connectionProperties } = record(entry)
    const hardware = record(hardwareProperties), properties = record(deviceProperties), connection = record(connectionProperties)
    const udid = hardware.udid
    if (!iosUdid(udid) || hardware.reality === 'simulated' ||
        ![hardware.deviceType, hardware.productType].some(value => typeof value === 'string' && /^iPhone(?:$|\d)/i.test(value))) continue
    const key = udid.toUpperCase()
    const matching = mux.filter(item => item.udid.toUpperCase() === key)
    const muxId = matching.length === 1 ? matching[0].id : undefined
    // CoreDevice may manage a wired phone through a virtual network interface. The mux USB record is authoritative.
    if (muxId === undefined && connection.transportType !== 'wired' && connection.transportType !== 'usb') continue
    const lock = properties.isLocked === true || connection.isLocked === true || properties.lockState === 'locked'
    const mode = properties.developerModeStatus
    const issue = lock ? locked : mode === 'disabled' ? developerMode : undefined
    const pairing = connection.pairingState
    const state = pairing !== 'paired' ? (muxId !== undefined ? 'unauthorized' : 'offline') :
      muxId === undefined ? 'offline' : issue ? 'setup' : 'ready'
    const device: IosUsbDevice = { udid, muxId, state, issue,
      name: typeof properties.name === 'string' ? properties.name.slice(0, 200) : 'iPhone',
      runtime: typeof properties.osVersionNumber === 'string' ? `iOS ${properties.osVersionNumber.slice(0, 100)}` : 'iOS' }
    if (found.has(key)) found.set(key, { ...device, state: 'offline', muxId: undefined })
    else found.set(key, device)
  }
  return [...found.values()].slice(0, 64)
}

// Read the Apple daemon directly: no external proxy executable, inherited socket override or host discovery.
function muxReply(message: string, properties: Record<string, string | number>, signal: AbortSignal,
  openSocket = () => createConnection('/var/run/usbmuxd')): Promise<{ payload: Buffer; socket: Socket }> {
  const payload = Buffer.from(`<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>MessageType</key><string>${message}</string><key>ClientVersionString</key><string>Kun</string>${Object.entries(properties).map(([key, value]) => `<key>${key}</key><integer>${value}</integer>`).join('')}</dict></plist>`)
  const header = Buffer.alloc(16)
  header.writeUInt32LE(16 + payload.length); header.writeUInt32LE(1, 4); header.writeUInt32LE(8, 8); header.writeUInt32LE(1, 12)
  return new Promise((resolve, reject) => {
    if (signal.aborted) { reject(new Error(offline)); return }
    const socket = openSocket()
    let bytes: Buffer<ArrayBufferLike> = Buffer.alloc(0)
    const finish = (error?: Error) => {
      clearTimeout(timer)
      signal.removeEventListener('abort', abort)
      socket.removeListener('data', data); socket.removeListener('error', dead); socket.removeListener('close', dead)
      if (error) { socket.destroy(); reject(error) }
    }
    const dead = () => finish(new Error(usbUnavailable))
    const abort = () => finish(new Error(offline))
    const timer = setTimeout(dead, 2_000)
    const data = (chunk: Buffer) => {
      bytes = bytes.length ? Buffer.concat([bytes, chunk]) : chunk
      if (bytes.length < 16) return
      const length = bytes.readUInt32LE(0)
      if (length < 17 || length > 1024 * 1024 || bytes.readUInt32LE(4) !== 1 || bytes.readUInt32LE(8) !== 8 || bytes.readUInt32LE(12) !== 1) return dead()
      if (bytes.length < length) return
      socket.pause()
      finish()
      // Do not allow a close/error between the handshake and the HTTP client attaching.
      socket.on('error', () => {})
      if (bytes.length > length) socket.unshift(bytes.subarray(length))
      resolve({ payload: bytes.subarray(16, length), socket })
    }
    signal.addEventListener('abort', abort, { once: true })
    socket.on('data', data); socket.once('error', dead); socket.once('close', dead)
    socket.write(Buffer.concat([header, payload]))
  })
}

export class AppleUsb {
  constructor(private readonly run: RunIosCommand = startIosCommand, private readonly openSocket?: () => Socket) {}

  private async listMux(signal: AbortSignal) {
    const { socket, payload } = await muxReply('ListDevices', {}, signal, this.openSocket)
    socket.destroy()
    const result = await this.run('/usr/bin/plutil', ['-convert', 'json', '-o', '-', '--', '-'], () => !signal.aborted,
      { input: payload, timeout: 2_000 }).done
    if (!result.ok) fail(usbUnavailable)
    try { return usbDevices(JSON.parse(result.stdout.toString('utf8'))) } catch { return fail(usbUnavailable) }
  }

  async devicectl(args: string[], current: Current, fallback = usbUnavailable) {
    return iosTemp('kun-ios-device-', async dir => {
      const path = join(dir, 'response.json')
      const result = await this.run('/usr/bin/xcrun', ['devicectl', ...args, '--timeout', '8', '--json-output', path], current,
        { timeout: 10_000 }).done
      check(current)
      if (!result.ok) {
        const diagnostic = result.stderr.toString('utf8') + result.stdout.toString('utf8')
        if (/device is locked|unlock (the|your) (device|iphone)|passcode is enabled/i.test(diagnostic)) fail(locked)
        if (/developer mode.*(disabled|required)|enable developer mode/i.test(diagnostic)) fail(developerMode)
        if (/not paired|not trusted|trust this computer|pairing (denied|failed)/i.test(diagnostic)) fail(unauthorized)
        fail(fallback)
      }
      try { return await boundedJson(path) } catch { return fail(fallback) }
    })
  }

  async discover(current: Current) {
    const abort = new AbortController()
    const watch = setInterval(() => { if (!current()) abort.abort() }, 50)
    try {
      const [raw, mux] = await Promise.all([this.devicectl(['list', 'devices'], current), this.listMux(abort.signal)])
      check(current)
      return coreDevices(raw, mux)
    } finally { clearInterval(watch); abort.abort() }
  }

  private async connect(device: IosUsbDevice, signal: AbortSignal) {
    const mux = await this.listMux(signal)
    const matches = mux.filter(item => item.udid.toUpperCase() === device.udid.toUpperCase())
    if (matches.length !== 1 || matches[0].id !== device.muxId || signal.aborted) fail(offline)
    // usbmuxd represents the 16-bit TCP destination port in network byte order inside its plist.
    const { socket, payload } = await muxReply('Connect', { DeviceID: matches[0].id, PortNumber: ((8100 & 0xff) << 8) | (8100 >> 8) }, signal, this.openSocket)
    const result = /<key>\s*Number\s*<\/key>\s*<integer>\s*(\d+)\s*<\/integer>/.exec(payload.toString('utf8'))
    const code = result && Number(result[1])
    if (code !== 0 || signal.aborted || socket.destroyed) {
      socket.destroy()
      fail(code === 3 ? notRunning : code === 2 || signal.aborted ? offline : usbUnavailable)
    }
    return socket
  }

  async forward(device: IosUsbDevice, current: Current, cleanup?: (path: string) => boolean): Promise<UsbForward> {
    check(current)
    if (!device.muxId) fail(offline)
    const secret = '/' + randomBytes(24).toString('hex')
    const abort = new AbortController(), sockets = new Set<Socket>()
    let stopping: Promise<void> | undefined
    const track = (socket: Socket) => { sockets.add(socket); socket.once('close', () => sockets.delete(socket)) }
    const server = createServer({ requestTimeout: 10_000, headersTimeout: 5_000, maxHeaderSize: 8192 },
      (req, res) => void proxy(req, res))
    const close = () => stopping ??= new Promise<void>(resolve => {
      abort.abort()
      server.close(() => resolve())
      for (const socket of sockets) socket.destroy()
    })
    const proxy = async (req: IncomingMessage, res: ServerResponse) => {
      const path = req.url?.slice(secret.length)
      const method = req.method
      const size = Number(req.headers['content-length'] ?? 0)
      const address = server.address()
      const host = address && typeof address === 'object' ? `127.0.0.1:${address.port}` : ''
      const authorized = () => current() || (method === 'DELETE' && !!path && !!cleanup?.(path))
      if (req.headers.host !== host || !req.url?.startsWith(secret + '/') || !path || !/^\/[a-zA-Z0-9/_-]+$/.test(path) || path.startsWith('//') || !authorized() ||
          (method !== 'GET' && method !== 'POST' && method !== 'DELETE') || req.headers['transfer-encoding'] ||
          !Number.isInteger(size) || size < 0 || size > 8192 || sockets.size > 16) {
        res.writeHead(404, { Connection: 'close' }).end(); req.resume(); return
      }
      let socket: Socket | undefined
      const flight = new AbortController()
      res.once('close', () => flight.abort())
      const watch = setInterval(() => { if (!authorized()) { flight.abort(); res.destroy() } }, 50)
      res.once('close', () => clearInterval(watch))
      try {
        socket = await this.connect(device, AbortSignal.any([abort.signal, flight.signal]))
        if (!authorized() || res.destroyed || !socket || socket.destroyed) { socket?.destroy(); res.destroy(); return }
        track(socket)
        const upstream = request({ method, path, hostname: 'localhost', port: 8100,
          // Supplying createConnection with no agent makes this USB socket the only transport.
          createConnection: () => socket!, headers: { 'content-type': 'application/json', 'content-length': size, connection: 'close' },
          timeout: 12_000 }, reply => {
          res.writeHead(reply.statusCode ?? 502, { 'content-type': 'application/json', connection: 'close' })
          reply.once('error', () => res.destroy()); reply.pipe(res)
        })
        res.once('close', () => upstream.destroy())
        req.once('error', () => upstream.destroy())
        upstream.once('timeout', () => upstream.destroy())
        upstream.once('error', () => { if (!res.headersSent) bridgeError(res, usbUnavailable); else res.destroy() })
        req.pipe(upstream)
        socket.resume()
      } catch (error) { socket?.destroy(); bridgeError(res, errorCode(error) || usbUnavailable) }
    }
    server.on('connection', track)
    server.on('clientError', (_error, socket) => socket.destroy())
    try {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject)
        server.listen(0, '127.0.0.1', () => { server.removeListener('error', reject); resolve() })
      })
      server.on('error', () => { void close() })
      check(current)
      const address = server.address()
      if (!address || typeof address === 'string') return fail(usbUnavailable)
      return { url: `http://127.0.0.1:${address.port}${secret}`, close }
    } catch (error) { await close(); throw error }
  }
}

function bridgeError(res: ServerResponse, code: string) {
  if (!res.destroyed) res.writeHead(502, { 'x-kun-usb-error': code, connection: 'close' }).end()
}
