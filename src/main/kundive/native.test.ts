import { EventEmitter } from 'node:events'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createKundiveNative } from './native'

const mocks = vi.hoisted(() => ({ spawn: vi.fn(), release: vi.fn(), app: { isPackaged: false, getAppPath: () => '/dev' } }))
vi.mock('node:child_process', () => ({ spawn: mocks.spawn }))
vi.mock('node:os', () => ({ release: mocks.release }))
vi.mock('electron', () => ({ app: mocks.app }))

class Helper extends EventEmitter {
  stdin = new PassThrough()
  stdout = new PassThrough()
  kill = vi.fn()
  writes: { id: number; op: string }[] = []
  constructor() {
    super()
    this.stdin.on('data', chunk => {
      const line = chunk.toString()
      expect(line.split('\n')).toHaveLength(2)
      expect(line.endsWith('\n')).toBe(true)
      this.writes.push(JSON.parse(line))
    })
  }
  send(value: unknown) { this.stdout.write(JSON.stringify(value) + '\n') }
  reply(result: unknown = { version: 2 }) { this.send({ id: this.writes.at(-1)?.id, ok: true, result }) }
}

const props = ['platform', 'resourcesPath'] as const
const originals = props.map(prop => Object.getOwnPropertyDescriptor(process, prop))
function override(key: typeof props[number], value: string) {
  Object.defineProperty(process, key, { value, configurable: true })
}
const observe = { mode: 'guide' as const, windowId: 12, controls: true, image: false }
const control = { ref: 1, label: '标题', role: 'AXTextField', enabled: true, actions: ['setText'] }
const permissions = { screen: false, input: false, accessibility: true }
function jpeg(length: number) {
  // Synthetic SOF + SOS markers; no actual window pixels.
  const bytes = Buffer.alloc(length)
  bytes.set([0xff, 0xd8, 0xff, 0xc0, 0, 7, 8, 0, 1, 0, 1, 0xff, 0xda])
  bytes.writeUInt16BE(0xffd9, length - 2)
  return bytes.toString('base64')
}

describe('Kundive native pipe', () => {
  let child: Helper
  const event = vi.fn()
  let native: ReturnType<typeof createKundiveNative>
  beforeEach(() => {
    vi.useFakeTimers()
    override('platform', 'darwin')
    override('resourcesPath', '/fixture/Kun.app/Contents/Resources')
    mocks.spawn.mockReset().mockImplementation(() => (child = new Helper()))
    mocks.app.isPackaged = false
    mocks.release.mockReturnValue('22.0.0')
    event.mockReset()
    native = createKundiveNative(event)
  })
  afterEach(() => {
    native.stop()
    vi.useRealTimers()
    props.forEach((key, i) => {
      if (originals[i]) Object.defineProperty(process, key, originals[i]!)
      else Reflect.deleteProperty(process, key)
    })
  })

  it.each([[{ version: 2 }, false], [{ version: 2, canOperate: false }, false],
    [{ version: 2, canOperate: true }, true]] as const)('requires explicit operation capability from %j', async (result, expected) => {
    const ready = native.canOperate()
    expect(child.writes).toEqual([{ op: 'ping', id: 1 }])
    child.reply(result)
    await expect(ready).resolves.toBe(expected)
  })

  it('rejects a malformed capability and a subsequent old helper cannot inherit one', async () => {
    const ready = native.canOperate()
    child.reply({ version: 2, canOperate: 'true' })
    await expect(ready).rejects.toThrow()
    const next = native.canOperate()
    child.reply()
    await expect(next).resolves.toBe(false)
  })

  it('does not launch on construction, stop, unsupported platforms or before macOS 13', async () => {
    native.stop()
    override('platform', 'linux')
    await expect(native.request('ping')).rejects.toThrow('unavailable')
    override('platform', 'darwin')
    mocks.release.mockReturnValue('21.6.0')
    await expect(native.request('windows')).rejects.toThrow('unavailable')
    expect(mocks.spawn).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('uses the isolated Windows executable, with a hidden console and only launch environment data', async () => {
    override('platform', 'win32')
    mocks.release.mockReturnValue('6.3.9600')
    await expect(native.request('permissions')).rejects.toThrow('unavailable')
    mocks.release.mockReturnValue('10.0.26100')
    mocks.app.isPackaged = true
    const request = native.request('ping')
    const [path, args, options] = mocks.spawn.mock.calls[0]
    expect(path).toBe(join(process.resourcesPath, 'native', 'kundive-helper.exe'))
    expect(args).toEqual([])
    expect(options).toMatchObject({ windowsHide: true, shell: false, cwd: join(process.resourcesPath, 'native'),
      env: { KUNDIVE_PARENT_PID: String(process.pid) } })
    expect(options.env).not.toHaveProperty('NODE_OPTIONS')
    expect(options.env).not.toHaveProperty('KUN_RUNTIME_TOKEN')
    child.reply()
    await request
    native.stop()
    expect(child.kill).toHaveBeenCalledOnce()
  })

  it('handshakes once, serializes flat requests, handles fragmented UTF-8 and short errors', async () => {
    const first = native.request('observe', observe)
    const second = native.request('request', { kind: 'input' })
    expect(mocks.spawn).toHaveBeenCalledExactlyOnceWith(join('/dev/.cache/kundive-native', process.arch, 'kundive-helper'), [], {
      cwd: '/', env: { PATH: '/usr/bin:/bin' }, shell: false, stdio: ['pipe', 'pipe', 'ignore']
    })
    expect(child.writes).toEqual([{ id: 1, op: 'ping' }])
    child.reply()
    await Promise.resolve()
    expect(child.writes.slice(1)).toEqual([{ id: 2, op: 'observe', ...observe }])
    const result = { token: 't', controls: [control] }
    const line = Buffer.from(JSON.stringify({ id: 2, ok: true, result }) + '\n')
    const split = line.indexOf('标') + 1
    child.stdout.write(line.subarray(0, split))
    child.stdout.write(line.subarray(split))
    await expect(first).resolves.toEqual(result)
    expect(child.writes[2]).toEqual({ id: 3, op: 'request', kind: 'input' })
    child.send({ id: 3, ok: false, error: 'permissions' })
    await expect(second).rejects.toThrow('permissions')
    const third = native.request('permissions')
    child.reply(permissions)
    await expect(third).resolves.toEqual(permissions)
    expect(event).not.toHaveBeenCalled()
    expect(mocks.spawn).toHaveBeenCalledTimes(1)
  })

  it('invalidates the old generation immediately, including pending handshake and stale callbacks', async () => {
    mocks.app.isPackaged = true
    const previous = [native.request('windows'), native.request('permissions')]
    const old = child
    expect(mocks.spawn.mock.calls[0][0]).toBe(join(process.resourcesPath, 'native/kundive-helper'))
    native.stop()
    native.stop()
    const fresh = native.request('ping')
    old.stdout.emit('data', Buffer.from('{"event":"lost"}\n'))
    old.stdin.emit('error', new Error('EPIPE'))
    old.emit('exit')
    old.emit('close')
    expect(old.kill).toHaveBeenCalledTimes(1)
    expect(old.stdin.destroyed && old.stdout.destroyed).toBe(true)
    await Promise.all(previous.map(promise => expect(promise).rejects.toThrow('stale')))
    child.reply()
    await expect(fresh).resolves.toEqual({ version: 2 })
    expect(event).not.toHaveBeenCalled()
    expect(child.kill).not.toHaveBeenCalled()
  })

  it('cancels an active call and the queue without affecting another instance', async () => {
    const other = createKundiveNative(event)
    const active = native.request('windows')
    const old = child
    old.reply()
    await Promise.resolve()
    const queued = native.request('permissions')
    const fresh = other.request('ping')
    native.stop()
    old.stdout.emit('data', Buffer.from('{"id":2,"ok":true,"result":[]}\n'))
    await Promise.all([active, queued].map(promise => expect(promise).rejects.toThrow('stale')))
    expect(old.writes.map(w => w.op)).toEqual(['ping', 'windows'])
    expect(old.kill).toHaveBeenCalledExactlyOnceWith('SIGKILL')
    expect(child.kill).not.toHaveBeenCalled()
    child.reply()
    await expect(fresh).resolves.toEqual({ version: 2 })
    other.stop()
    expect(event).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('accepts Swift null acknowledgements and sends execute exactly once, even if unverified', async () => {
    const arm = native.request('arm', { token: 't' })
    child.reply()
    await Promise.resolve()
    child.reply(null)
    await expect(arm).resolves.toBeNull()
    const command = { token: 't', action: 'setText' as const, ref: 2, text: '周报' }
    const execute = native.request('execute', command)
    child.reply({ verified: false })
    await expect(execute).resolves.toEqual({ verified: false })
    expect(child.writes.at(-1)).toEqual({ id: 3, op: 'execute', ...command })
    expect(child.writes).toHaveLength(3)
  })

  it('keeps the listener for a second Escape but never sends queued commands after takeover', async () => {
    const active = native.request('arm', { token: 'a' })
    const next = native.request('execute', { token: 'a', ref: 1, action: 'focus' })
    child.reply()
    await Promise.resolve()
    child.stdout.write('{"event":"takeover"}\n{"event":"stop"}\n{"event":"lost"}\n')
    await Promise.all([active, next].map(promise => expect(promise).rejects.toThrow('stale')))
    expect(event.mock.calls).toEqual([['takeover'], ['stop']])
    expect(child.writes.map(w => w.op)).toEqual(['ping', 'arm'])
    expect(child.kill).toHaveBeenCalledOnce()
  })

  it('sends one heartbeat every 3s and fails closed before the helper watchdog', async () => {
    const ready = native.request('ping')
    child.reply()
    await ready
    vi.advanceTimersByTime(2999)
    expect(child.writes).toHaveLength(1)
    vi.advanceTimersByTime(1)
    child.reply()
    vi.advanceTimersByTime(3000)
    const waiting = native.request('windows')
    vi.advanceTimersByTime(10000)
    await expect(waiting).rejects.toThrow('timeout')
    expect(child.writes.map(w => w.op)).toEqual(['ping', 'ping', 'ping'])
    expect(event.mock.calls).toEqual([['lost']])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('prioritizes an overdue ping without overlapping or retrying a timed-out execute', async () => {
    const query = native.request('permissions')
    child.reply()
    await Promise.resolve()
    const execute = native.request('execute', { token: 't', ref: 1, action: 'press' })
    vi.advanceTimersByTime(6000)
    expect(child.writes).toHaveLength(2)
    child.reply(permissions)
    await expect(query).resolves.toEqual(permissions)
    expect(child.writes[2].op).toBe('ping')
    child.reply()
    await Promise.resolve()
    vi.advanceTimersByTime(10000)
    await expect(execute).rejects.toThrow('timeout')
    expect(child.writes.map(w => w.op)).toEqual(['ping', 'permissions', 'ping', 'execute'])
    expect(mocks.spawn).toHaveBeenCalledOnce()
    expect(event.mock.calls).toEqual([['lost']])
  })

  it.each(['exit', 'close', 'error', 'stdin', 'stdout', 'lost'])('reports %s only once', async reason => {
    const pending = native.request('windows')
    if (reason === 'stdin') child.stdin.emit('error', new Error('EPIPE'))
    else if (reason === 'stdout') child.stdout.emit('end')
    else if (reason === 'lost') child.send({ event: 'lost' })
    else child.emit(reason)
    child.emit('exit')
    child.emit('close')
    await expect(pending).rejects.toThrow()
    expect(event.mock.calls).toEqual([['lost']])
    if (reason === 'exit' || reason === 'close') expect(child.kill).not.toHaveBeenCalled()
  })

  it.each(['{', '{"event":"input"}', '{"id":2,"ok":true,"result":{"version":2}}',
    '{"id":1,"ok":true,"result":{"version":1}}', '{"id":1,"ok":false,"error":"private data"}',
    '{"id":1,"ok":true}', '{"id":1,"ok":true,"result":{"version":2},"event":"stop"}'])('rejects invalid framing or handshake: %s', async line => {
    const request = native.request('windows')
    child.stdout.write(line + '\n')
    await expect(request).rejects.toThrow('unavailable')
    expect(event.mock.calls).toEqual([['lost']])
    expect(child.writes).toHaveLength(1)
  })

  it('limits request and unterminated reply bytes and suppresses OS error details', async () => {
    await expect(native.request('arm', { token: '值'.repeat(6000) })).rejects.toThrow('limit')
    expect(mocks.spawn).not.toHaveBeenCalled()
    mocks.spawn.mockImplementationOnce(() => { throw new Error('sensitive path') })
    await expect(native.request('ping')).rejects.toThrow('unavailable')
    const pending = native.request('windows')
    child.stdout.write(Buffer.alloc(2 * 1024 * 1024))
    child.stdout.write('x')
    await expect(pending).rejects.toThrow('limit')
    expect(child.kill).toHaveBeenCalledOnce()
  })

  it('requests only a window frame and preserves the pipe on a capture rejection', async () => {
    const frame = native.request('frame', { windowId: 12 })
    child.reply()
    await Promise.resolve()
    expect(child.writes[1]).toEqual({ id: 2, op: 'frame', windowId: 12 })
    const image = jpeg(1024 * 1024)
    child.reply({ image })
    await expect(frame).resolves.toEqual({ image })
    const rejected = native.request('frame', { windowId: 12 })
    child.send({ id: 3, ok: false, error: 'stale' })
    await expect(rejected).rejects.toThrow('stale')
    expect(child.writes.map(w => w.op)).toEqual(['ping', 'frame', 'frame'])
    expect(child.kill).not.toHaveBeenCalled()
    expect(event).not.toHaveBeenCalled()
  })

  it('rejects missing, invalid or extra frame parameters before dispatch', async () => {
    for (const args of [undefined, { windowId: 0 }, { windowId: -1 }, { windowId: 1.5 }, observe]) {
      await expect(native.request('frame', args)).rejects.toThrow('invalid')
    }
    expect(mocks.spawn).not.toHaveBeenCalled()
  })

  it.each(['missing', 'controls', 'token', 'not JPEG', 'oversize'])('rejects an invalid frame: %s', async kind => {
    const pending = native.request('frame', { windowId: 12 })
    child.reply()
    await Promise.resolve()
    const image = jpeg(32)
    if (kind === 'missing') child.reply({})
    if (kind === 'controls') child.reply({ image, controls: [] })
    if (kind === 'token') child.reply({ image, token: 't' })
    if (kind === 'not JPEG') child.reply({ image: 'YWJj' })
    if (kind === 'oversize') child.reply({ image: jpeg(1024 * 1024 + 1) })
    await expect(pending).rejects.toThrow('unavailable')
    expect(event.mock.calls).toEqual([['lost']])
  })

  it('accepts 256 unique controls and exactly 1 MiB of canonical JPEG', async () => {
    const pending = native.request('observe', { ...observe, image: true })
    child.reply()
    await Promise.resolve()
    child.reply({ token: 't', controls: Array.from({ length: 256 }, (_, i) => ({ ...control, ref: i + 1 })), image: jpeg(1024 * 1024) })
    expect((await pending).controls).toHaveLength(256)
  })

  it.each(['duplicate', 'too many', 'oversize', 'url', 'padding', 'not JPEG', 'scope'])('rejects an invalid observation: %s', async kind => {
    const pending = native.request('observe', { ...observe, image: kind !== 'scope' })
    child.reply()
    await Promise.resolve()
    let image = jpeg(32)
    if (kind === 'oversize') image = jpeg(1024 * 1024 + 1)
    if (kind === 'url') image = 'data:image/jpeg;base64,' + image
    if (kind === 'padding') image += '='
    if (kind === 'not JPEG') image = 'YWJj'
    const length = kind === 'too many' ? 257 : 2
    child.reply({ token: 't', controls: Array.from({ length }, (_, i) => ({ ...control, ref: kind === 'duplicate' ? 1 : i + 1 })), image })
    await expect(pending).rejects.toThrow()
    expect(event.mock.calls).toEqual([['lost']])
  })
})
