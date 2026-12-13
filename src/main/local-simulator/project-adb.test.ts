import { EventEmitter } from 'node:events'
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { projectAdb } from './project-adb'
import { fileStamp } from './project-files'
import type { MobileTarget } from './backend'

const { connect, listing } = vi.hoisted(() => ({ connect: vi.fn(), listing: vi.fn() }))
vi.mock('node:net', () => ({ createConnection: connect }))
vi.mock('./android-adb', () => ({ adbRequest: listing }))

const target: MobileTarget = { platform: 'android', id: 'emulator-5554', physical: false, transport: '7' }
const grant = () => true
const step = { kind: 'launch', id: 'dev.kun.app' } as const
function devices(rows = 'emulator-5554 device transport_id:7\n') {
  connect.mockReset()
  listing.mockResolvedValue(Buffer.from(`List of devices attached\n${rows}`))
}
function packet(type: number, value: string | number) {
  const payload = typeof value === 'string' ? Buffer.from(value) : Buffer.of(value)
  const header = Buffer.alloc(5); header[0] = type; header.writeUInt32LE(payload.length, 1)
  return Buffer.concat([header, payload])
}
function socket() {
  const value = Object.assign(new EventEmitter(), { write: vi.fn((_data: string | Buffer) => true), destroy: vi.fn() })
  connect.mockReturnValueOnce(value)
  return { value, read: (...data: (Buffer | string)[]) => data.forEach(chunk => value.emit('data', Buffer.from(chunk))),
    requests: () => value.write.mock.calls.map(([data]: unknown[]) => (data as string).slice(4)) }
}

describe('V4 project ADB shell v2 (mock sockets)', () => {
  it.each(['emulator-5554 device transport_id:8', 'emulator-5554 device transport_id:7\nUSB device usb:1-1 transport_id:7',
    'emulator-5554 offline transport_id:7', 'emulator-5554 device usb:1-1 transport_id:7'])('refuses an unverified device: %s', async rows => {
    devices(rows)
    expect((await projectAdb(target, step, grant)).ok).toBe(false)
    expect(connect).not.toHaveBeenCalled()
  })

  it('selects the exact transport on resolution and launch, using only the verified stdout component', async () => {
    devices()
    const resolve = socket(), launch = socket()
    const done = projectAdb(target, step, grant)
    await vi.waitFor(() => expect(connect).toHaveBeenCalledTimes(1))
    resolve.value.emit('connect')
    resolve.read('OK', 'AY', 'OKAY', packet(1, 'dev.kun.app/.MainActivity\n'), packet(2, 'do not treat stderr as the activity'), packet(3, 0))
    await vi.waitFor(() => expect(connect).toHaveBeenCalledTimes(2))
    launch.value.emit('connect')
    launch.read('OKAYOKAY', packet(1, 'Status: ok\n'), packet(3, 0))
    await expect(done).resolves.toMatchObject({ ok: true })
    expect(resolve.requests()).toEqual(['host:transport-id:7',
      'shell,v2,raw:cmd package resolve-activity --brief --user current -a android.intent.action.MAIN -c android.intent.category.LAUNCHER -p dev.kun.app'])
    expect(launch.requests()).toEqual(['host:transport-id:7',
      'shell,v2,raw:am start -W --user current -a android.intent.action.MAIN -c android.intent.category.LAUNCHER -p dev.kun.app -n dev.kun.app/.MainActivity'])
    expect(connect.mock.calls.every(([options]) => options.host === '127.0.0.1' && options.port === 5037)).toBe(true)
  })

  it.each(['dev.kun.app/.Main$(pwd)', 'dev.another.app/.MainActivity', 'dev.kun.app/.Main;id'])('rejects an unsafe resolved component: %s', async component => {
    devices()
    const resolved = socket()
    const done = projectAdb(target, step, grant)
    await vi.waitFor(() => expect(connect).toHaveBeenCalledTimes(1))
    resolved.value.emit('connect')
    resolved.read('OKAYOKAY', packet(1, component), packet(3, 0))
    expect((await done).ok).toBe(false)
    expect(connect).toHaveBeenCalledTimes(1)
  })

  it.each([true, false])('identifies a terminated app from exact crash records (match: %s)', async match => {
    devices()
    const pid = socket(), crash = socket()
    const done = projectAdb(target, { kind: 'logs', id: step.id }, grant)
    await vi.waitFor(() => expect(connect).toHaveBeenCalledTimes(1))
    pid.value.emit('connect'); pid.read('OKAYOKAY', packet(3, 1))
    await vi.waitFor(() => expect(connect).toHaveBeenCalledTimes(2))
    const app = match ? step.id : `${step.id}.other`
    crash.value.emit('connect')
    crash.read('OKAYOKAY', packet(1, `E/AndroidRuntime( 44): FATAL EXCEPTION: main\nE/AndroidRuntime( 44): Process: ${app}, PID: 44\nE/AndroidRuntime( 44): private-token\n`), packet(3, 0))
    await expect(done).resolves.toEqual({ ok: match, text: match ? 'FATAL EXCEPTION' : '' })
    expect(crash.requests()).toEqual(['host:transport-id:7', "shell,v2,raw:logcat -d -t 250 -v brief -b crash 'AndroidRuntime:E' '*:S'"])
  })

  it('sends APK bytes as framed input, never as a shell path, and rejects changed artifacts', async () => {
    devices()
    const dir = await mkdtemp(join(tmpdir(), 'kun-mock-apk-'))
    try {
      const apk = join(dir, 'file; not a command.apk')
      const bytes = Buffer.of(0, 34, 255, 10)
      await writeFile(apk, bytes)
      const stamp = fileStamp(await stat(apk))
      const s = socket()
      const installed = projectAdb(target, { kind: 'install', apk, stamp }, grant)
      await vi.waitFor(() => expect(connect).toHaveBeenCalledOnce())
      s.value.emit('connect')
      s.read('OKAYOKAY')
      await vi.waitFor(() => expect(s.value.write).toHaveBeenCalledTimes(4))
      expect(s.value.write.mock.calls.map(([data]) => data)).toEqual([
        expect.stringMatching(/host:transport-id:7$/), expect.stringMatching(/shell,v2,raw:pm install -r -t --user current -S 4 -$/),
        Buffer.concat([Buffer.of(0, 4, 0, 0, 0), bytes]), Buffer.of(4, 0, 0, 0, 0)
      ])
      s.read(packet(1, 'Success\n'), packet(3, 0))
      await expect(installed).resolves.toMatchObject({ ok: true })
      await writeFile(apk, Buffer.alloc(7))
      expect((await projectAdb(target, { kind: 'install', apk, stamp }, grant)).ok).toBe(false)
      expect(connect).toHaveBeenCalledOnce()
    } finally { await rm(dir, { recursive: true, force: true }) }
  })

  it('rejects renderer-like input in a package ID and sends no service after lease revocation', async () => {
    devices()
    expect((await projectAdb(target, { kind: 'launch', id: 'dev.kun.app;id' }, grant)).ok).toBe(false)
    expect(connect).not.toHaveBeenCalled()
    const s = socket()
    let authorized = true
    const done = expect(projectAdb(target, step, () => authorized)).rejects.toThrow('SIMULATOR_SESSION_ENDED')
    await vi.waitFor(() => expect(connect).toHaveBeenCalledTimes(1))
    s.value.emit('connect')
    authorized = false
    s.read('OKAY')
    await done
    expect(s.requests()).toEqual(['host:transport-id:7'])
  })
})
