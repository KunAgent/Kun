import { createConnection } from 'node:net'
import type { Current } from './backend'
import { maxReply } from './observe-tree'

// Never invoke the adb CLI: it can restart the server or inherit a remote server.
// Give FileWriter a real pipe it can reopen (ADB raw stdout itself may be a socket).
// The dump never touches persistent files or user storage.
const service = 'shell,v2,raw:set -o pipefail; wm size && timeout -k 1 8 uiautomator dump /proc/self/fd/1 | cat'
const wire = (value: string) => Buffer.byteLength(value).toString(16).padStart(4, '0') + value
const failed = () => new Error('SIMULATOR_OBSERVATION_UNAVAILABLE')

export function adbLayout(transport: string | undefined, current: Current): Promise<string> {
  if (!transport || !/^[1-9][0-9]{0,19}$/.test(transport) || /\D/.test(transport) || BigInt(transport) > 18446744073709551615n || !current()) {
    return Promise.reject(failed())
  }
  return new Promise((resolve, reject) => {
    const socket = createConnection({ host: '127.0.0.1', port: 5037 })
    const output: Buffer[] = []
    let bytes = 0, received = 0, stage = 0, done = false
    const header = Buffer.alloc(5)
    let headerSize = 0, remaining = 0, type = 0
    const finish = (success = false) => {
      if (done) return
      done = true
      clearTimeout(timeout); clearInterval(watch); socket.destroy()
      if (success && current()) resolve(Buffer.concat(output, bytes).toString('utf8'))
      else reject(failed())
    }
    const send = (command: string) => {
      if (done || !current()) { finish(); return }
      socket.write(wire(command))
    }
    const timeout = setTimeout(() => finish(), 10_000)
    const watch = setInterval(() => { if (!current()) finish() }, 50)
    timeout.unref(); watch.unref()
    socket.once('connect', () => send(`host:transport-id:${transport}`))
    socket.once('error', () => finish())
    socket.once('close', () => finish())
    socket.on('data', (data: Buffer) => {
      if (done || !current()) { finish(); return }
      for (let offset = 0; offset < data.length && !done;) {
        if (!remaining) {
          const size = stage < 2 ? 4 : 5
          const copied = data.copy(header, headerSize, offset, offset + size - headerSize)
          headerSize += copied; offset += copied
          if (headerSize !== size) return
          headerSize = 0
          if (stage < 2) {
            if (header.toString('ascii', 0, 4) !== 'OKAY') { finish(); return }
            if (++stage === 1) send(service)
            continue
          }
          type = header[0]
          remaining = header.readUInt32LE(1)
          received += remaining + size
          if (received > maxReply || (type === 3 ? remaining !== 1 : type !== 1 && type !== 2)) { finish(); return }
          if (!remaining) continue
        }
        if (offset === data.length) return
        const count = Math.min(remaining, data.length - offset)
        if (type === 3) { finish(data[offset] === 0 && offset + 1 === data.length); return }
        if (type === 1) { output.push(data.subarray(offset, offset + count)); bytes += count }
        offset += count; remaining -= count
      }
    })
  })
}
