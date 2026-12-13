import { open, type FileHandle } from 'node:fs/promises'
import { constants } from 'node:fs'
import { createConnection, type Socket } from 'node:net'
import { adbRequest } from './android-adb'
import type { MobileTarget } from './backend'
import { fileStamp } from './project-files'
import { requireCurrent, type CommandResult } from './project-process'

export const appId = (value: string) => value.length <= 180 && !/\s/.test(value) && /^[a-zA-Z][a-zA-Z0-9_]*(?:\.[a-zA-Z][a-zA-Z0-9_]*){1,20}$/.test(value)
export const validTransport = (value: string) => !/\s/.test(value) && /^[1-9][0-9]{0,19}$/.test(value) && BigInt(value) <= 18446744073709551615n
export type AndroidProjectStep = { kind: 'ready' } | { kind: 'install'; apk: string; stamp: string } | { kind: 'launch' | 'logs'; id: string }
export type AndroidProjectCommand = (target: MobileTarget, step: AndroidProjectStep, current: () => boolean) => Promise<CommandResult>

export const projectAdb: AndroidProjectCommand = async (target, step, current) => {
  requireCurrent(current)
  const transport = target.transport ?? ''
  if (!validTransport(transport) || /\s/.test(target.id) || !/^[a-zA-Z0-9_.-]{1,120}$/.test(target.id)) return { ok: false, text: '' }
  if ('id' in step && !appId(step.id)) return { ok: false, text: '' }
  const abort = new AbortController()
  const { signal } = abort
  let timedOut = false
  const deadline = setTimeout(() => { timedOut = true; abort.abort() }, step.kind === 'install' ? 120_000 : 12_000)
  const watcher = setInterval(() => { if (!current()) abort.abort() }, 50)
  try {
    // Do not use the adb CLI: its implicit daemon handshake may restart a shared server.
    const output = await adbRequest(['devices', '-l'], { current, signal, maxBuffer: 128 * 1024 })
    const rows = output.toString('utf8').split(/\r?\n/).slice(1).map(line => line.trim().split(/\s+/))
    const marker = `transport_id:${transport}`
    const serial = rows.filter(row => row[0] === target.id)
    const pinned = rows.filter(row => row.includes(marker))
    if (pinned.length !== 1 || serial.length !== 1 || pinned[0] !== serial[0] || pinned[0][1] !== 'device' ||
        pinned[0].filter(field => field.startsWith('transport_id:')).length !== 1 ||
        (target.physical ? !pinned[0].some(field => /^usb:[^\s]+$/.test(field)) || /^emulator-/.test(target.id) :
          !/^emulator-\d{4,5}$/.test(target.id) || pinned[0].some(field => field.startsWith('usb:')))) return { ok: false, text: '' }
    if (step.kind === 'ready') return { ok: true, text: '' }
    const active = () => current() && !signal.aborted
    if (step.kind === 'install') {
      if (!active()) return { ok: false, text: '' }
      const file = await open(step.apk, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
      try {
        const stat = await file.stat()
        if (!stat.isFile() || stat.nlink !== 1 || stat.size < 1 || stat.size > 1024 * 1024 * 1024 || fileStamp(stat) !== step.stamp) return { ok: false, text: '' }
        const result = await shell(transport, `pm install -r -t --user current -S ${stat.size} -`, signal, active, apkBytes(file, stat.size))
        return { ...result, ok: result.ok && /^Success\s*$/m.test(result.stdout) }
      } finally { await file.close() }
    }
    if (step.kind === 'launch') {
      const intent = `--user current -a android.intent.action.MAIN -c android.intent.category.LAUNCHER -p ${step.id}`
      const resolved = await shell(transport, `cmd package resolve-activity --brief ${intent}`, signal, active)
      const component = resolved.stdout.trim().split(/\r?\n/).at(-1) ?? ''
      const [pkg, cls, extra] = component.split('/')
      if (!resolved.ok || pkg !== step.id || extra !== undefined || !/^(?:\.?[A-Za-z_$][\w$]*)(?:\.[A-Za-z_$][\w$]*)*$/.test(cls ?? '') || /\$/.test(cls)) {
        return { ok: false, text: '' }
      }
      const launched = await shell(transport, `am start -W ${intent} -n ${component}`, signal, active)
      return { ...launched, ok: launched.ok && /^Status: ok\s*$/m.test(launched.stdout) && !/^Error:/m.test(launched.text) }
    }
    const found = await shell(transport, `pidof ${step.id}`, signal, active)
    const pid = found.stdout.trim()
    if (!found.ok || !/^[1-9][0-9]{0,9}$/.test(pid)) {
      // A crashed app has no current PID. Accept only AndroidRuntime crash records
      // whose process line names the exact app and agrees with the log record's PID.
      const crash = await shell(transport, `logcat -d -t 250 -v brief -b crash 'AndroidRuntime:E' '*:S'`, signal, active)
      const matched = crash.ok && appCrash(crash.stdout, step.id)
      return { ok: matched, text: matched ? 'FATAL EXCEPTION' : '' }
    }
    const logs = await shell(transport, `logcat -d -t 250 --pid=${pid} -b main -b crash '*:W'`, signal, active)
    // PID reuse would otherwise mix another application's data into the analysis.
    const confirm = await shell(transport, `pidof ${step.id}`, signal, active)
    return confirm.ok && confirm.stdout.trim() === pid ? logs : { ok: false, text: '' }
  } catch {
    return { ok: false, text: '', reason: timedOut ? 'timeout' : undefined }
  } finally {
    clearTimeout(deadline); clearInterval(watcher)
    requireCurrent(current)
  }
}

function appCrash(text: string, app: string) {
  const reports = new Set<string>()
  for (const line of text.split(/\r?\n/)) {
    const row = /^E\/AndroidRuntime\(\s*([1-9][0-9]{0,9})\): (.*)$/.exec(line)
    if (!row) continue
    const [, pid, message] = row
    if (message.startsWith('FATAL EXCEPTION:')) reports.add(pid)
    else if (reports.delete(pid) && message === `Process: ${app}, PID: ${pid}`) return true
  }
  return false
}

async function* apkBytes(file: FileHandle, size: number) {
  let position = 0
  while (position < size) {
    const bytes = Buffer.allocUnsafe(Math.min(64 * 1024, size - position))
    const { bytesRead } = await file.read(bytes, 0, bytes.length, position)
    if (!bytesRead) throw new Error('APK changed during install')
    position += bytesRead
    yield bytes.subarray(0, bytesRead)
  }
}

const request = (service: string) => `${Buffer.byteLength(service).toString(16).padStart(4, '0')}${service}`
const maxOutput = 256 * 1024

function drained(socket: Socket, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const cleanup = () => {
      socket.off('drain', done); socket.off('close', failed); signal.removeEventListener('abort', failed)
    }
    const done = () => { cleanup(); resolve() }
    const failed = () => { cleanup(); reject(new Error('ADB transport unavailable')) }
    socket.once('drain', done); socket.once('close', failed); signal.addEventListener('abort', failed, { once: true })
    if (socket.destroyed || signal.aborted) failed()
  })
}

// Only locally assembled fixed commands reach this function. shell v2 carries stdin as
// binary frames and returns a distinct exit status; APK bytes never enter a shell or argv.
function shell(transport: string, command: string, signal: AbortSignal, active: () => boolean, input?: AsyncIterable<Buffer>): Promise<CommandResult & { stdout: string }> {
  if (!active()) return Promise.reject(new Error('ADB transport unavailable'))
  return new Promise((resolve, reject) => {
    const socket = createConnection({ host: '127.0.0.1', port: 5037, signal })
    let state: 'transport' | 'service' | 'output' = 'transport'
    let pending: Buffer<ArrayBufferLike> = Buffer.alloc(0), size = 0, closed = false
    let uploaded = !input
    const stdout: Buffer[] = [], stderr: Buffer[] = []
    const end = (result?: CommandResult & { stdout: string }) => {
      if (closed) return
      closed = true
      socket.destroy()
      if (result) resolve(result)
      else reject(new Error('ADB transport unavailable'))
    }
    const sendInput = async () => {
      if (!input) return
      for await (const bytes of input) {
        if (!active() || closed) throw new Error('ADB transport unavailable')
        const header = Buffer.alloc(5)
        header.writeUInt32LE(bytes.length, 1)
        if (!socket.write(Buffer.concat([header, bytes]))) await drained(socket, signal)
      }
      if (!active() || closed) throw new Error('ADB transport unavailable')
      uploaded = true
      socket.write(Buffer.of(4, 0, 0, 0, 0)) // SHELL_CLOSE_STDIN
    }
    socket.once('connect', () => active() ? socket.write(request(`host:transport-id:${transport}`)) : end())
    socket.once('error', () => end())
    socket.once('close', () => end())
    socket.on('data', (bytes: Buffer) => {
      if (closed) return
      if (!active()) return end()
      pending = pending.length ? Buffer.concat([pending, bytes]) : bytes
      for (;;) {
        if (state !== 'output') {
          if (pending.length < 4) return
          if (pending.toString('ascii', 0, 4) !== 'OKAY') return end()
          pending = pending.subarray(4)
          if (state === 'transport') {
            if (!active()) return end()
            socket.write(request(`shell,v2,raw:${command}`))
            state = 'service'
          } else {
            state = 'output'
            void sendInput().catch(() => end())
          }
        } else {
          if (pending.length < 5) return
          const type = pending[0], length = pending.readUInt32LE(1)
          if (length > maxOutput || size + length + 5 > maxOutput) return end()
          if (pending.length < length + 5) return
          const payload = pending.subarray(5, length + 5)
          pending = pending.subarray(length + 5)
          if (type === 3) {
            if (length !== 1 || pending.length) return end()
            const out = Buffer.concat(stdout).toString('utf8')
            return end({ ok: uploaded && payload[0] === 0, stdout: out, text: `${out}\n${Buffer.concat(stderr).toString('utf8')}` })
          }
          if (type !== 1 && type !== 2) return end()
          size += length + 5
          if (length) (type === 1 ? stdout : stderr).push(payload)
        }
      }
    })
  })
}
