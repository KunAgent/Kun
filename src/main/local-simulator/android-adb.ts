import { spawn } from 'node:child_process'
import { createConnection } from 'node:net'
import { setTimeout as sleep } from 'node:timers/promises'

const port = 5037
const host = '127.0.0.1'
const failed = () => new Error('SIMULATOR_ANDROID_COMMAND_FAILED')
export const adbLocal = ['-L', `tcp:${port}`]

type Options = { current: () => boolean; signal: AbortSignal; maxBuffer: number; env: NodeJS.ProcessEnv }
const request = (service: string) => `${Buffer.byteLength(service).toString(16).padStart(4, '0')}${service}`

// `cat` stops the loop if the ADB pipe closes, even if screencap ignores write errors.
// The device-side timeout also bounds a stuck screencap after the host closes its socket.
const pngStream = 'set -o pipefail; while timeout -k 1 3 screencap -p | cat; do sleep 0.2 || exit; done'
type RequestOptions = Pick<Options, 'current' | 'signal' | 'maxBuffer'>
export function adbStream(transport: string, options: RequestOptions, onBytes: (bytes: Buffer) => void) {
  return requestAdb(['-t', transport, 'exec-out', pngStream], options, onBytes)
}

export function adbRequest(args: string[], options: RequestOptions) {
  return requestAdb(args, options)
}

// The adb CLI's implicit version handshake can send host:kill. Use only these
// fixed smart-socket services instead. The CLI still handles console authentication.
function requestAdb(args: string[], { current, signal, maxBuffer }: RequestOptions, onBytes?: (bytes: Buffer) => void): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const [selector, id, ...command] = args
    const listing = selector === 'devices' && id === '-l' && !command.length
    const version = selector === 'version' && id === undefined
    const hostQuery = listing || version
    const shellCommand = command[0] === 'shell' ? command.slice(1).join(' ') : ''
    const broadcast = command.length === 12 && command.slice(0, -1).join(' ') ===
      'shell am broadcast --user current -a ADB_INPUT_B64 -p com.android.adbkeyboard --es msg'
    const base64 = command.at(-1) ?? ''
    const keyboard = broadcast && base64.length > 0 && base64.length <= 800 &&
      Buffer.from(base64, 'base64').toString('base64') === base64
    const shell = selector === '-t' && (shellCommand === 'getprop sys.boot_completed' ||
      shellCommand === 'ime list -s' || shellCommand === 'settings --user current get secure default_input_method' || keyboard ||
      /^input (?:keyevent (?:3|4|187)|tap \d+ \d+|swipe \d+ \d+ \d+ \d+ \d+|text (?:[A-Za-z0-9._@+,:/-]|%s){1,200})$/.test(shellCommand) && !/[\r\n]/.test(shellCommand))
    const single = command.join(' ') === 'exec-out screencap -p'
    const streaming = typeof onBytes === 'function' && command.length === 2 && command[0] === 'exec-out' && command[1] === pngStream
    const capture = selector === '-t' && (single || streaming)
    if ((onBytes && !streaming) || (!hostQuery && ((!shell && !capture) || !/^[1-9][0-9]{0,19}$/.test(id) || /\s/.test(id) ||
        BigInt(id) > 18446744073709551615n)) || signal.aborted || !current()) {
      reject(failed()); return
    }
    const socket = createConnection({ host, port, signal })
    let state: 'transport' | 'service' | 'length' | 'hostData' | 'output' | 'exit' = hostQuery ? 'service' : 'transport'
    let pending: Buffer = Buffer.alloc(0), total = 0, remaining = 0, shellBytes = 0
    const parts: Buffer[] = []
    let ended = false
    const end = (error?: Error) => {
      if (ended) return
      ended = true
      signal.removeEventListener('abort', abort)
      socket.destroy()
      if (error) reject(error)
      else {
        const output = Buffer.concat(parts, total)
        resolve(listing ? Buffer.concat([Buffer.from('List of devices attached\n'), output]) : output)
      }
    }
    const abort = () => end(failed())
    signal.addEventListener('abort', abort, { once: true })
    const append = (bytes: Buffer) => {
      total += bytes.length
      if (total > maxBuffer) throw failed()
      parts.push(bytes)
    }
    const send = (service: string) => {
      if (ended || signal.aborted || !current()) throw failed()
      socket.write(request(service))
    }
    socket.on('connect', () => {
      try { send(listing ? 'host:devices-l' : version ? 'host:version' : `host:transport-id:${id}`) }
      catch { end(failed()) }
    })
    socket.on('error', error => end(error))
    socket.on('close', () => end(failed()))
    socket.on('end', () => {
      if (capture && !streaming && state === 'output') end()
      else end(failed())
    })
    socket.on('data', data => {
      if (ended) return
      try {
        if (signal.aborted || !current()) throw failed()
        pending = pending.length ? Buffer.concat([pending, data]) : data
        for (;;) {
          if (state === 'transport' || state === 'service') {
            if (pending.length < 4) return
            if (pending.toString('ascii', 0, 4) !== 'OKAY') throw failed()
            pending = pending.subarray(4)
            if (state === 'transport') {
              send(shell ? `shell,v2,raw:${shellCommand}` : streaming ? `exec:${pngStream}` : 'exec:screencap -p')
              state = 'service'
            } else state = hostQuery ? 'length' : 'output'
          } else if (state === 'length') {
            if (pending.length < 4) return
            const length = pending.toString('ascii', 0, 4)
            if (!/^[a-fA-F0-9]{4}$/.test(length)) throw failed()
            remaining = Number.parseInt(length, 16)
            if (remaining > maxBuffer) throw failed()
            pending = pending.subarray(4)
            state = 'hostData'
          } else if (state === 'hostData') {
            if (pending.length < remaining) return
            if (pending.length !== remaining) throw failed()
            append(pending)
            return end()
          } else if (capture) {
            if (pending.length) {
              if (streaming) onBytes!(pending)
              else append(pending)
            }
            pending = Buffer.alloc(0)
            return
          } else {
            if (pending.length < 5) return
            const type = pending[0], length = pending.readUInt32LE(1)
            if (length > maxBuffer || (type === 3 && length !== 1)) throw failed()
            if (pending.length < 5 + length) return
            const payload = pending.subarray(5, 5 + length)
            pending = pending.subarray(5 + length)
            if (type === 3) {
              if (payload[0] !== 0 || pending.length) throw failed()
              state = 'exit'
              return end()
            }
            if (type !== 1 && type !== 2) throw failed()
            // Bound consumed stderr too; it is never returned to the caller.
            shellBytes += length + 5
            if (shellBytes > maxBuffer) throw failed()
            if (type === 1 && length) append(payload)
          }
        }
      } catch { end(failed()) }
    })
  })
}

export async function prepareAdb(binary: string, options: Options) {
  const probe = async () => {
    const version = await adbRequest(['version'], options)
    if (version.length !== 4 || !/^[\da-fA-F]{4}$/.test(version.toString('latin1'))) throw failed()
  }
  try { await probe(); return } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ECONNREFUSED' || options.signal.aborted || !options.current()) throw failed()
  }
  // Start only when the loopback port refused the connection. The server-mode
  // invocation just binds the port; if another client won the race, it exits.
  const child = spawn(binary, [...adbLocal, 'server', 'nodaemon'], {
    env: options.env, detached: true, shell: false, windowsHide: true, stdio: 'ignore'
  })
  let ended = false
  child.once('error', () => { ended = true })
  child.once('exit', () => { ended = true })
  child.unref()
  for (;;) {
    await sleep(100, undefined, { signal: options.signal })
    try { await probe(); return } catch (error) {
      if (ended || (error as NodeJS.ErrnoException).code !== 'ECONNREFUSED') throw failed()
    }
  }
}
