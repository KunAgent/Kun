import { SIMULATOR_LIMITS } from '@kun/remote-protocol'
import { z } from 'zod'
import { LOCAL_SIMULATOR_START_MS, type LocalSimulatorPlatform } from '../../shared/local-simulator'
import type { Current, LocalSimulatorBackend, LocalSimulatorConnection } from './backend'

const platform = z.enum(['ios', 'android'])
const viewId = z.uuid()
const start = z.strictObject({ viewId, platform, deviceId: z.string().min(1).max(255), launchWda: z.boolean().optional() })
const coordinate = z.number().min(0).max(1)
const input = z.strictObject({
  viewId,
  sequence: z.int().positive().max(2147483647),
  input: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('tap'), x: coordinate, y: coordinate, holdMs: z.int().min(0).max(2000).optional() }),
    z.strictObject({ kind: z.literal('swipe'), x: coordinate, y: coordinate, endX: coordinate, endY: coordinate, durationMs: z.int().min(100).max(2000) }),
    z.strictObject({ kind: z.literal('button'), button: z.enum(['home', 'lock', 'back', 'recents']) }),
    z.strictObject({ kind: z.literal('text'), text: z.string().min(1).max(200).regex(/^[^\p{Cc}\p{Cs}\p{Zl}\p{Zp}]+$/u) })
  ])
})

// Never send validation payloads, CLI diagnostics or typed text to the IPC error log.
function checked<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value)
  if (!result.success) throw new Error('SIMULATOR_INVALID_REQUEST')
  return result.data
}

interface View {
  id: string
  platform: LocalSimulatorPlatform
  current: Current
  connection?: LocalSimulatorConnection
  deadline?: ReturnType<typeof setTimeout>
  sequence: number
  inputBusy: boolean
  latest?: import('../../shared/local-simulator').LocalSimulatorFrame
  frameBusy: boolean
}

/** The local workbench has one interactive pane, never a pool of background viewers. */
export class LocalSimulatorSession {
  private view?: View
  private closing?: Promise<void>
  private connecting?: Promise<void>
  private readonly listing = new Map<LocalSimulatorPlatform, ReturnType<LocalSimulatorBackend['list']>>()

  constructor(private readonly backends: Record<LocalSimulatorPlatform, LocalSimulatorBackend>) {}

  async list(request: unknown, current: Current) {
    const name = checked(platform, request)
    // StrictMode remounts the pane during development. Share a read, never a boot or input.
    const pending = this.listing.get(name) ?? this.backends[name].list(current)
    this.listing.set(name, pending)
    try {
      const inventory = await pending
      if (!current()) throw new Error('SIMULATOR_SESSION_ENDED')
      return inventory
    } finally {
      if (this.listing.get(name) === pending) this.listing.delete(name)
    }
  }

  private expire(view: View, ms: number) {
    clearTimeout(view.deadline)
    view.deadline = setTimeout(() => {
      if (this.view === view) void this.close().catch(() => {})
    }, ms)
    view.deadline.unref()
  }

  async start(request: unknown, owner: Current,
    approve?: (id: string, launch: boolean) => Promise<{ wdaProject?: string }>) {
    const p = checked(start, request)
    if (this.view || this.closing) throw new Error('SIMULATOR_BUSY')
    const view: View = {
      id: p.viewId, platform: p.platform, current: () => this.view === view && owner(),
      sequence: 0, inputBusy: false, frameBusy: false
    }
    this.view = view
    this.expire(view, LOCAL_SIMULATOR_START_MS)
    const connection = (async () => {
      let options: { wdaProject?: string } | undefined
      if (p.deviceId.startsWith('usb:')) {
        if (!approve || (p.launchWda && p.platform !== 'ios')) throw new Error('SIMULATOR_NOT_ALLOWED')
        options = await approve(p.deviceId, !!p.launchWda)
        if (!view.current()) throw new Error('SIMULATOR_SESSION_ENDED')
      } else if (p.launchWda) throw new Error('SIMULATOR_INVALID_REQUEST')
      return this.backends[p.platform].connect(p.deviceId, view.current, options)
    })().then(async result => {
      if (!view.current()) {
        await result.stop()
        throw new Error('SIMULATOR_SESSION_ENDED')
      }
      view.connection = result
      this.expire(view, SIMULATOR_LIMITS.idleMs)
    })
    this.connecting = connection
    try {
      await connection
      return { unicode: !!view.connection?.unicode }
    } catch (error) {
      if (this.view === view) {
        clearTimeout(view.deadline)
        this.view = undefined
      }
      throw error
    } finally { this.connecting = undefined }
  }

  private active(id: string) {
    const view = this.view
    if (view?.id !== id || !view.current() || !view.connection) throw new Error('SIMULATOR_SESSION_ENDED')
    return { view, connection: view.connection }
  }

  device(id: string) {
    const { view, connection } = this.active(id)
    const target = connection.target
    if (!target || !view.latest) throw new Error('SIMULATOR_NOT_READY')
    return { target, current: view.current, frame: () => view.latest!,
      tap: async (x: number, y: number) => {
        if (!view.current() || view.inputBusy) throw new Error('SIMULATOR_BUSY')
        view.inputBusy = true
        try { await connection.input({ kind: 'tap', x, y }) } finally { view.inputBusy = false }
      } }
  }

  async frame(request: unknown) {
    const { view, connection } = this.active(checked(viewId, request))
    if (view.frameBusy) throw new Error('SIMULATOR_BUSY')
    view.frameBusy = true
    try {
      const image = await connection.frame()
      if (!view.current()) throw new Error('SIMULATOR_SESSION_ENDED')
      this.expire(view, SIMULATOR_LIMITS.idleMs)
      view.latest = image
      return image
    } catch (error) {
      if (this.view === view) await this.close()
      throw error
    } finally { view.frameBusy = false }
  }

  async input(request: unknown) {
    const p = checked(input, request)
    const { view, connection } = this.active(p.viewId)
    if (p.sequence <= view.sequence) throw new Error('SIMULATOR_INPUT_REPLAY')
    if (view.inputBusy) throw new Error('SIMULATOR_BUSY')
    if (p.input.kind === 'button' && p.input.button !== 'home' &&
        (p.input.button === 'lock') !== (view.platform === 'ios')) throw new Error('SIMULATOR_INVALID_INPUT')
    if (p.input.kind === 'text' && (/[^\x20-\x7e]/.test(p.input.text) ? !connection.unicode :
      view.platform === 'android' && !/^[A-Za-z0-9 ._@+,:/-]+$/.test(p.input.text))) {
      throw new Error('SIMULATOR_INVALID_INPUT')
    }
    view.sequence = p.sequence
    view.inputBusy = true
    try {
      await connection.input(p.input)
      if (!view.current()) throw new Error('SIMULATOR_SESSION_ENDED')
    } finally { view.inputBusy = false }
  }

  async stop(request: unknown) {
    if (checked(viewId, request) === this.view?.id) await this.close()
  }

  async close() {
    this.listing.clear()
    const view = this.view
    if (!view) return this.closing
    this.view = undefined
    clearTimeout(view.deadline)
    // Revoke synchronously, including while the OS is still bringing the device up.
    this.closing = view.connection ? view.connection.stop() : this.connecting?.catch(() => {})
    try { await this.closing } finally { this.closing = undefined }
  }
}
