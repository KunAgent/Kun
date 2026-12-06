import { createInterface } from 'node:readline'

// The test uses stdio for signed-host IPC and signaling. WebRTC uses the test networks.
export function connect(input, output, handle) {
  let serial = 0
  const pending = new Map()
  const write = message => {
    if (!output.destroyed && !output.writableEnded) output.write(JSON.stringify(message) + '\n')
  }
  const reader = createInterface({ input })
  reader.on('line', async line => {
    const { id, method, args, value, error } = JSON.parse(line)
    if (method) {
      try { write({ id, value: await handle(method, ...args) }) }
      catch (cause) { write({ id, error: cause.message }) }
      return
    }
    const entry = pending.get(id)
    pending.delete(id)
    if (error) entry?.reject(Error(error))
    else entry?.resolve(value)
  })
  reader.on('close', () => {
    for (const entry of pending.values()) entry.reject(Error('fixture disconnected'))
    pending.clear()
  })
  return (method, ...args) => new Promise((resolve, reject) => {
    if (output.destroyed || output.writableEnded) { reject(Error('fixture disconnected')); return }
    const id = ++serial
    pending.set(id, { resolve, reject })
    write({ id, method, args })
  })
}
