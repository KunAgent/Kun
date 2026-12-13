import { EventEmitter, once } from 'node:events'
import { createServer, type RequestListener } from 'node:http'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { adbLayout } from './observe-adb'
import { observe } from './observe'

const mocks = vi.hoisted(() => ({ connect: vi.fn(), worker: vi.fn() }))
vi.mock('node:net', async get => ({ ...await get<typeof import('node:net')>(), createConnection: mocks.connect }))
vi.mock('node:worker_threads', async get => ({ ...await get<typeof import('node:worker_threads')>(), Worker: mocks.worker }))

const frame = { image: 'data:image/jpeg;base64,/9j/AA==', width: 200, height: 400, capturedAt: 1 }
const ios = { id: 'fixture', platform: 'ios', physical: true } as const
const live = () => true

class Socket extends EventEmitter {
  write = vi.fn()
  destroy = vi.fn()
}
function adbPacket(type: number, data: string | Buffer) {
  const payload = Buffer.from(data)
  const header = Buffer.alloc(5)
  header[0] = type
  header.writeUInt32LE(payload.length, 1)
  return Buffer.concat([header, payload])
}

async function withWda(test: (url: string, onRequest: (fn: RequestListener) => void) => Promise<void>) {
  const lease = '/' + 'a'.repeat(48)
  const server = createServer()
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('fixture server not listening')
  try { await test(`http://127.0.0.1:${address.port}${lease}`, fn => { server.on('request', fn) }) }
  finally { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())) }
}

afterEach(() => { vi.useRealTimers(); vi.clearAllMocks() })

describe('observation transport ownership (fixtures only)', () => {
  it('pins UIAutomator to the selected smart-socket transport under fragmented framing', async () => {
    const socket = new Socket()
    mocks.connect.mockReturnValueOnce(socket)
    const pending = observe({ platform: 'android', id: 'raw device label', physical: true, transport: '41' }, frame, 'tree', live)
    expect(mocks.connect).toHaveBeenCalledWith({ host: '127.0.0.1', port: 5037 })
    socket.emit('connect')
    expect(socket.write).toHaveBeenNthCalledWith(1, '0014host:transport-id:41')
    socket.emit('data', Buffer.from('OK'))
    expect(socket.write).toHaveBeenCalledTimes(1)
    socket.emit('data', Buffer.from('AY'))
    expect(socket.write.mock.calls[1][0].slice(4)).toBe('shell,v2,raw:set -o pipefail; wm size && timeout -k 1 8 uiautomator dump /proc/self/fd/1 | cat')
    const result = Buffer.concat([Buffer.from('OKAY'), adbPacket(2, 'private diagnostic'), adbPacket(1,
      'Physical size: 400x800\n<hierarchy rotation="0"><node class="android.widget.Button" text="Done" bounds="[100,200][200,300]"/></hierarchy>'), adbPacket(3, Buffer.from([0]))])
    for (const byte of result) socket.emit('data', Buffer.from([byte]))
    await expect(pending).resolves.toEqual([{ x: 0.25, y: 0.25, width: 0.25, height: 0.125, label: 'Done', identifier: '', role: 'android.widget.Button', enabled: true }])
    expect(socket.destroy).toHaveBeenCalledTimes(1)
  })

  it('rejects an absent or malformed transport and destroys an expired socket before sending the shell service', async () => {
    for (const id of [undefined, '41\n', '0', '18446744073709551616']) await expect(adbLayout(id, live)).rejects.toThrow('SIMULATOR_OBSERVATION_UNAVAILABLE')
    expect(mocks.connect).not.toHaveBeenCalled()
    vi.useFakeTimers()
    let current = true
    const socket = new Socket(); mocks.connect.mockReturnValueOnce(socket)
    const expired = expect(adbLayout('41', () => current)).rejects.toThrow('SIMULATOR_OBSERVATION_UNAVAILABLE')
    socket.emit('connect')
    current = false
    await vi.advanceTimersByTimeAsync(51)
    socket.emit('data', Buffer.from('OKAY'))
    await expired
    expect(socket.destroy).toHaveBeenCalledTimes(1)
    expect(socket.write).toHaveBeenCalledTimes(1)
  })

  it('GETs WDA read endpoints over the pinned loopback lease only', async () => {
    await expect(observe({ ...ios, wdaUrl: 'http://192.0.2.1:8100' }, frame, 'tree', live)).rejects.toThrow('SIMULATOR_OBSERVATION_UNAVAILABLE')
    await withWda(async (url, listen) => {
      const requested: string[] = []
      listen((req, res) => {
        requested.push(`${req.method} ${req.url?.slice(49)}`)
        res.end(JSON.stringify({ value: req.url?.endsWith('/wda/screen') ? { screenSize: { width: 400, height: 800 } } :
          '<AppiumAUT><XCUIElementTypeButton label="Done" x="80" y="160" width="120" height="40"/></AppiumAUT>' }))
      })
      await expect(observe({ ...ios, wdaUrl: url }, frame, 'tree', live)).resolves.toEqual([
        expect.objectContaining({ label: 'Done', x: 0.2, y: 0.2, width: 0.3, height: expect.closeTo(0.05) })
      ])
      expect(requested).toEqual(['GET /wda/screen', 'GET /source'])
    })
  })

  it('destroys the open WDA request on revocation', async () => {
    await withWda(async (url, listen) => {
      let current = true
      let close!: () => void
      const closed = new Promise<void>(resolve => { close = resolve })
      listen((req, res) => {
        if (req.url?.endsWith('/wda/screen')) res.end(JSON.stringify({ value: { screenSize: { width: 400, height: 800 } } }))
        else { res.once('close', close); current = false }
      })
      await expect(observe({ ...ios, wdaUrl: url }, frame, 'tree', () => current)).rejects.toThrow('SIMULATOR_SESSION_ENDED')
      await closed
    })
  })

  it('terminates a worker revoked during OCR startup and ignores late messages', async () => {
    vi.useFakeTimers()
    let current = true
    const worker = Object.assign(new EventEmitter(), { postMessage: vi.fn(), terminate: vi.fn(async () => 0),
      stdout: { resume: vi.fn() }, stderr: { resume: vi.fn() } })
    mocks.worker.mockImplementationOnce(function () { return worker })
    const image = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg=='
    const expired = expect(observe(ios, { ...frame, width: 1, height: 1, image }, 'ocr', () => current)).rejects.toThrow('SIMULATOR_SESSION_ENDED')
    expect(worker.postMessage).toHaveBeenCalledWith(expect.objectContaining({ action: 'load' }))
    current = false
    await vi.advanceTimersByTimeAsync(51)
    worker.emit('message', { action: 'load', jobId: '0', status: 'resolve' })
    await expired
    expect(worker.terminate).toHaveBeenCalledTimes(1)
    expect(worker.postMessage).toHaveBeenCalledTimes(1)
  })
})
