import { spawnKundiveHelper } from './helper'
import { z } from 'zod'
import { jpegDimensions } from '../../../kun/src/attachments/jpeg-dimensions'
import type { KundiveNative, NativeCommands, NativeEvent } from './protocol'

const HEARTBEAT_MS = 3_000
// A serial helper cannot process a ping while blocked. Fail before its 15s watchdog.
const TIMEOUT_MS = 10_000
const MAX_LINE = 2 * 1024 * 1024
const MAX_IMAGE = 1024 * 1024
const MAX_ITEMS = 256
const decoder = new TextDecoder('utf-8', { fatal: true })

function validImage(data: string): boolean {
  if (data.length > 4 * Math.ceil(MAX_IMAGE / 3)) return false
  const bytes = Buffer.from(data, 'base64')
  if (bytes.length > MAX_IMAGE || bytes.toString('base64') !== data) return false
  const size = jpegDimensions(bytes)
  return !!size && size.width <= 4096 && size.height <= 4096 &&
    bytes.includes(Buffer.from([0xff, 0xda])) && bytes.readUInt16BE(bytes.length - 2) === 0xffd9
}

// Check cardinality before Zod visits elements: even a bounded line can contain
// hundreds of thousands of invalid entries, each producing a separate issue.
function boundedArray<T extends z.ZodType>(item: T, max = MAX_ITEMS) {
  return z.custom<unknown[]>(value => Array.isArray(value) && value.length <= max).pipe(z.array(item))
}

const permissions = z.strictObject({ screen: z.boolean(), accessibility: z.boolean(), input: z.boolean() })
const positive = z.int().positive()
const frameRequest = z.strictObject({ windowId: positive })
const jpeg = z.string().refine(validImage)
const control = z.strictObject({
  ref: positive, role: z.string(), label: z.string(), enabled: z.boolean(),
  toggle: z.boolean().optional(), actions: boundedArray(z.enum(['press', 'focus', 'setText']), 3)
})
const results = {
  ping: z.strictObject({ version: z.literal(2), canOperate: z.boolean().optional() }),
  permissions, request: permissions,
  browser: z.strictObject({ token: z.string().min(1).max(64),
    label: z.string().max(160).refine(s => !!s.trim() && !/[\p{C}\p{Zl}\p{Zp}/\\]/u.test(s)) }),
  openBrowser: z.strictObject({ opened: z.boolean() }),
  windows: boundedArray(z.strictObject({ id: positive, app: z.string(), title: z.string() })),
  frame: z.strictObject({ image: jpeg }),
  observe: z.strictObject({ token: z.string().min(1), controls: boundedArray(control), image: jpeg.optional() }),
  execute: z.strictObject({ verified: z.boolean() }),
  arm: z.null(), disarm: z.null(), mark: z.null(), clear: z.null()
} satisfies Record<keyof NativeCommands, z.ZodType>
const incoming = z.union([
  z.strictObject({ event: z.enum(['takeover', 'stop', 'lost']) }),
  z.strictObject({ id: positive, ok: z.literal(true), result: z.unknown() }),
  z.strictObject({ id: positive, ok: z.literal(false), error: z.enum([
    'invalid', 'unavailable', 'permissions', 'scope', 'unsafe', 'stale', 'changed', 'expired', 'timeout', 'limit', 'unverified'
  ]) })
])

type Op = keyof NativeCommands
type Call = {
  id: number
  op: Op
  line: string
  scope?: NativeCommands['observe'][0]
  resolve?: (value: unknown) => void
  reject?: (error: Error) => void
}
type Generation = {
  child: ReturnType<typeof spawnKundiveHelper>
  queue: Call[]
  active?: Call
  timeout?: ReturnType<typeof setTimeout>
  heartbeat?: ReturnType<typeof setInterval>
  pingDue: boolean
  lastPing: number
}

export function createKundiveNative(onEvent: (event: NativeEvent) => void): KundiveNative & { canOperate(): Promise<boolean> } {
  let current: Generation | undefined
  let nextId = 1

  function close(gen: Generation, reason: string, event?: NativeEvent, exited = false): void {
    if (current !== gen) return
    current = undefined // Invalidate before any stream, caller or event callback can re-enter.
    clearInterval(gen.heartbeat)
    clearTimeout(gen.timeout)
    const error = new Error(reason)
    gen.active?.reject?.(error)
    for (const call of gen.queue) call.reject?.(error)
    gen.queue.length = 0
    gen.active = undefined
    const { child } = gen
    child.stdin.destroy()
    child.stdout.destroy()
    if (!exited && child.exitCode == null && child.signalCode == null) {
      // Never signal by PID, process name or group. EOF/watchdog also cover parent death.
      try { child.kill('SIGKILL') } catch { /* already gone */ }
    }
    if (event) onEvent(event)
  }

  function makeCall(op: Op, data?: NativeCommands[Op][0]): Call {
    if (op === 'frame') {
      const frame = frameRequest.safeParse(data)
      if (!frame.success) throw new Error('invalid')
      data = frame.data
    }
    const id = nextId++
    const line = JSON.stringify({ ...data, id, op })
    if (Buffer.byteLength(line) > 16_384) throw new Error('limit')
    const scope = data && 'image' in data ? { ...data } : undefined
    return { id, op, line: line + '\n', scope }
  }

  function pump(gen: Generation): void {
    if (current !== gen || gen.active) return
    if (Date.now() - gen.lastPing >= 15_000) return close(gen, 'timeout', 'lost')
    const call = gen.pingDue ? makeCall('ping') : gen.queue.shift()
    if (!call) return
    if (call.op === 'ping') {
      gen.pingDue = false
      gen.lastPing = Date.now()
    }
    gen.active = call
    gen.timeout = setTimeout(() => close(gen, 'timeout', 'lost'), TIMEOUT_MS)
    try {
      gen.child.stdin.write(call.line, err => { if (err) close(gen, 'unavailable', 'lost') })
    } catch { close(gen, 'unavailable', 'lost') }
  }

  function receive(gen: Generation, line: Uint8Array): void {
    const message = incoming.parse(JSON.parse(decoder.decode(line)))
    if ('event' in message) {
      if (message.event !== 'takeover') return close(gen, 'stale', message.event)
      // Preserve the listener for double Escape, but never dispatch previously queued work.
      for (const call of gen.queue.splice(0)) call.reject?.(new Error('stale'))
      onEvent('takeover')
      return
    }
    const call = gen.active
    if (!call || message.id !== call.id) throw new Error('stale')
    if (!message.ok) {
      if (call.op === 'ping') return close(gen, message.error, 'lost')
      call.reject?.(new Error(message.error))
    } else {
      if (call.op === 'observe') {
        const { controls, image } = results.observe.parse(message.result)
        if (!call.scope || call.scope.image !== !!image || (!call.scope.controls && controls.length) ||
            new Set(controls.map(c => c.ref)).size !== controls.length) throw new Error('scope')
      } else results[call.op].parse(message.result)
      call.resolve?.(message.result)
    }
    clearTimeout(gen.timeout)
    gen.active = undefined
    // Consume coalesced stop/lost events before issuing another command.
    queueMicrotask(() => pump(gen))
  }

  function start(): Generation {
    const child = spawnKundiveHelper([])
    const gen: Generation = { child, queue: [], pingDue: false, lastPing: Date.now() }
    current = gen
    const lost = (): void => close(gen, 'unavailable', 'lost')
    const exited = (): void => close(gen, 'unavailable', 'lost', true)
    child.on('error', lost)
    child.once('exit', exited)
    child.once('close', exited)
    child.stdin.on('error', lost)
    child.stdin.once('close', lost)
    child.stdout.on('error', lost)
    child.stdout.once('end', lost)
    child.stdout.once('close', lost)

    // Bound bytes *before* decoding (including unterminated lines and split UTF-8).
    const buffer = Buffer.allocUnsafe(MAX_LINE)
    let used = 0
    child.stdout.on('data', (chunk: Buffer) => {
      try {
        for (let start = 0; start < chunk.length && current === gen;) {
          const nl = chunk.indexOf(10, start)
          const end = nl < 0 ? chunk.length : nl
          if (used + end - start > MAX_LINE) return close(gen, 'limit', 'lost')
          used += chunk.copy(buffer, used, start, end)
          if (nl < 0) return
          const line = buffer.subarray(0, used)
          used = 0
          receive(gen, line)
          line.fill(0)
          start = nl + 1
        }
      } catch { lost() } // Never log protocol bytes, decoder diagnostics or native stderr.
    })
    gen.heartbeat = setInterval(() => {
      if (gen.active?.op !== 'ping') gen.pingDue = true
      pump(gen)
    }, HEARTBEAT_MS)
    return gen
  }

  return {
    request<K extends Op>(op: K, data?: NativeCommands[K][0]): Promise<NativeCommands[K][1]> {
      return new Promise((resolve, reject) => {
        if (current && current.queue.length >= 16) throw new Error('limit')
        const handshake = !current && op !== 'ping' ? makeCall('ping') : undefined
        const call = makeCall(op, data)
        let gen: Generation
        try { gen = current ?? start() } catch { throw new Error('unavailable') }
        if (handshake) gen.queue.push(handshake)
        gen.queue.push({ ...call, resolve: value => resolve(value as NativeCommands[K][1]), reject })
        pump(gen)
      })
    },
    async canOperate() {
      // Require an affirmative receipt from this generation, never infer from the file name.
      return (await this.request('ping')).canOperate === true
    },
    stop() { if (current) close(current, 'stale') }
  }
}
