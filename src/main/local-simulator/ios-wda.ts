import { request } from 'node:http'
import { SIMULATOR_LIMITS } from '@kun/remote-protocol'
import type { LocalSimulatorFrame, LocalSimulatorInput } from '../../shared/local-simulator'
import type { EncodeSimulatorFrame } from '../remote-simulator/adapter'
import type { Current } from './backend'
import { check, ended, errorCode, fail, record } from './ios-tools'
import { locked, notRunning, offline, usbUnavailable } from './ios-usb'

export const wdaProtocol = 'SIMULATOR_IOS_WDA_PROTOCOL'
export const wdaCommand = 'SIMULATOR_IOS_WDA_COMMAND_FAILED'
const maxReply = 12 * 1024 * 1024
const usbCodes = new Set([locked, notRunning, offline, usbUnavailable])

export type WdaRequest = (path: string, current: Current, body?: object, remove?: boolean) => Promise<Record<string, unknown>>
export function wdaRequest(url: string): WdaRequest {
  // Only our numeric loopback / one-time lease URL; no DNS, redirects or proxy environment.
  if (!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/[0-9a-f]{48}$/.test(url)) fail(wdaProtocol)
  return (path, current, body, remove) => {
    check(current)
    const data = body && Buffer.from(JSON.stringify(body))
    return new Promise((resolve, reject) => {
      const finish = (error: string | undefined, value?: Record<string, unknown>) => {
        clearTimeout(timer); clearInterval(watch)
        if (!current()) reject(new Error(ended))
        else if (error) reject(new Error(error))
        else resolve(value!)
      }
      const req = request(url + path, { method: remove ? 'DELETE' : data ? 'POST' : 'GET', agent: false,
        headers: data ? { 'content-type': 'application/json', 'content-length': data.length } : {} }, response => {
        const chunks: Buffer[] = []
        let size = 0
        response.once('error', () => finish(usbUnavailable))
        response.on('data', (bytes: Buffer) => {
          size += bytes.length
          if (size > maxReply) { finish(wdaProtocol); req.destroy(); return }
          chunks.push(bytes)
        })
        response.once('end', () => {
          const transport = response.headers['x-kun-usb-error']
          if (typeof transport === 'string' && usbCodes.has(transport)) { finish(transport); return }
          let envelope: Record<string, unknown>
          try { envelope = record(JSON.parse(Buffer.concat(chunks).toString('utf8'))) } catch { finish(wdaProtocol); return }
          const value = record(envelope.value)
          if (typeof value.error === 'string') {
            const diagnostic = typeof value.message === 'string' ? value.message : ''
            finish(/device is locked|passcode is enabled|unlock (the|your) (device|iphone)/i.test(diagnostic) ? locked : wdaCommand)
          } else if (response.statusCode !== 200 || !Object.hasOwn(envelope, 'value')) finish(wdaProtocol)
          else finish(undefined, envelope)
        })
      })
      const timer = setTimeout(() => { finish(usbUnavailable); req.destroy() }, remove ? 3_000 : path === '/status' ? 5_000 : 13_000)
      const watch = setInterval(() => { if (!current()) req.destroy() }, 50)
      req.once('error', () => finish(usbUnavailable))
      req.end(data)
    })
  }
}

export async function wdaStatus(send: WdaRequest, current: Current) {
  const status = await send('/status', current)
  const value = record(status.value)
  if (value.ready !== true || typeof record(value.build).productBundleIdentifier !== 'string' || record(value.os).name !== 'iOS') fail(wdaProtocol)
  if (status.sessionId != null && status.sessionId !== '') fail('SIMULATOR_BUSY')
}

export class WdaControls {
  private session?: string
  private display?: { width: number; height: number }
  constructor(private readonly send: WdaRequest, private readonly encode: EncodeSimulatorFrame) {}

  private async unlocked(current: Current) {
    const { value } = await this.send('/wda/locked', current)
    if (typeof value !== 'boolean') fail(wdaProtocol)
    if (value) fail(locked)
  }

  async start(current: Current) {
    await this.unlocked(current)
    check(current)
    const reply = await this.send('/session', current, { capabilities: { alwaysMatch: { shouldWaitForQuiescence: false }, firstMatch: [{}] } })
    const id = record(reply.value).sessionId ?? reply.sessionId
    if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(id)) return fail(wdaProtocol)
    this.session = id
    check(current)
  }

  owns(path: string) { return !!this.session && path === `/session/${this.session}` }

  async close(current: Current) {
    const id = this.session
    // It is safe to delete only the session confirmed to be created by this lease.
    try {
      if (id && current()) await this.send(`/session/${id}`, current, undefined, true).catch(() => {})
    } finally { this.session = undefined }
  }

  async frame(current: Current): Promise<LocalSimulatorFrame> {
    const { value } = await this.send('/screenshot', current)
    if (typeof value !== 'string' || value.length < 16 || !/^[a-zA-Z0-9+/]+={0,2}$/.test(value)) return fail('SIMULATOR_INVALID_FRAME')
    try {
      const frame = this.encode(Buffer.from(value, 'base64'))
      if (frame.width <= 0 || frame.height <= 0 || frame.image.length > SIMULATOR_LIMITS.frameBytes) fail('SIMULATOR_INVALID_FRAME')
      check(current)
      this.display = { width: frame.width, height: frame.height }
      return { ...frame, capturedAt: Date.now() }
    } catch (error) { return fail(errorCode(error) === ended ? ended : 'SIMULATOR_INVALID_FRAME') }
  }

  async input(input: LocalSimulatorInput, current: Current) {
    check(current)
    if (!this.session) fail(ended)
    const root = `/session/${this.session}`
    await this.unlocked(current)
    if (input.kind === 'button') {
      if (input.button !== 'home' && input.button !== 'lock') fail('SIMULATOR_INVALID_INPUT')
      await this.send(input.button === 'home' ? '/wda/homescreen' : '/wda/lock', current, {}); return
    }
    if (input.kind === 'text') {
      await this.send(root + '/wda/keys', current, { value: Array.from(input.text) }); return
    }
    const displayed = this.display
    const { value } = await this.send('/wda/screen', current)
    const { width, height } = record(record(value).screenSize)
    if (!displayed || typeof width !== 'number' || typeof height !== 'number' || !Number.isFinite(width) ||
        !Number.isFinite(height) || width < 2 || height < 2 || width > 10_000 || height > 10_000 ||
        (displayed.width > displayed.height) !== (width > height)) return fail('SIMULATOR_DISPLAY_UNAVAILABLE')
    const x = (n: number) => Math.min(width - 1, Math.max(0, Math.round(n * width)))
    const y = (n: number) => Math.min(height - 1, Math.max(0, Math.round(n * height)))
    if (input.kind === 'swipe') {
      await this.send(root + '/wda/dragfromtoforduration', current, {
        fromX: x(input.x), fromY: y(input.y), toX: x(input.endX), toY: y(input.endY), duration: input.durationMs / 1000
      })
    } else {
      await this.send(root + (input.holdMs ? '/wda/touchAndHold' : '/wda/tap'), current,
        { x: x(input.x), y: y(input.y), ...(input.holdMs ? { duration: input.holdMs / 1000 } : {}) })
    }
  }
}
