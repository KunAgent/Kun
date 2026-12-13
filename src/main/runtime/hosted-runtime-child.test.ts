import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { isNativeServiceManagerChild } from '../../../kun/src/manager/manager-launch.js'
import {
  confirmHostedRuntimeStartup,
  extractServeCliArgs,
  isHostedRuntimeChild,
  stopHostedRuntimeChild,
  tryLaunchHostedRuntimeInManager
} from './hosted-runtime-child'
import { waitForKunStartup } from './kun-runtime-health-monitor'

vi.mock('../../../kun/src/manager/manager-launch.js', () => ({
  isNativeServiceManagerChild: vi.fn(() => false)
}))

function fakeManagerChild() {
  const sent: Array<Record<string, unknown>> = []
  const emitter = new EventEmitter() as EventEmitter & {
    pid: number
    connected: boolean
    exitCode: number | null
    signalCode: NodeJS.Signals | null
    send: (msg: Record<string, unknown>, cb?: (err?: Error | null) => void) => boolean
  }
  emitter.pid = 42424
  emitter.connected = true
  emitter.exitCode = null
  emitter.signalCode = null
  emitter.send = (msg, cb) => {
    sent.push(msg)
    cb?.(null)
    return true
  }
  return { emitter, sent }
}

describe('hosted-runtime-child', () => {
  const prevFlag = process.env.KUN_CONSOLIDATED_RUNTIME
  afterEach(() => {
    vi.useRealTimers()
    if (prevFlag === undefined) delete process.env.KUN_CONSOLIDATED_RUNTIME
    else process.env.KUN_CONSOLIDATED_RUNTIME = prevFlag
  })

  it('extracts CLI arguments following the serve subcommand', () => {
    expect(extractServeCliArgs(['--max-semi-space-size=8', 'serve-entry.js', 'serve', '--port', '4096']))
      .toEqual(['--port', '4096'])
    expect(extractServeCliArgs(['serve-entry.js', 'version'])).toBeNull()
  })

  it('respects opt-out flag and custom binaryPath', () => {
    const { emitter } = fakeManagerChild()
    expect(tryLaunchHostedRuntimeInManager({
      binaryPath: '/custom/kun',
      hasManagerBinding: true,
      managerChild: emitter as never,
      launchArgs: ['entry.js', 'serve', '--port', '4096'],
      env: {}
    })).toBeNull()

    process.env.KUN_CONSOLIDATED_RUNTIME = '0'
    expect(tryLaunchHostedRuntimeInManager({
      binaryPath: '',
      hasManagerBinding: true,
      managerChild: emitter as never,
      launchArgs: ['entry.js', 'serve', '--port', '4096'],
      env: {}
    })).toBeNull()
  })

  it('uses the separate Runtime path for a native Manager with live IPC', () => {
    const { emitter, sent } = fakeManagerChild()
    vi.mocked(isNativeServiceManagerChild).mockReturnValueOnce(true)
    expect(tryLaunchHostedRuntimeInManager({
      binaryPath: '', hasManagerBinding: true, managerChild: emitter as never,
      launchArgs: ['entry.js', 'serve'], env: {}
    })).toBeNull()
    expect(sent).toEqual([])
  })

  it('keeps ownership across a delayed start ACK only for this registered GUI launch', async () => {
    vi.useFakeTimers()
    const { emitter, sent } = fakeManagerChild()
    const child = tryLaunchHostedRuntimeInManager({ binaryPath: '', hasManagerBinding: true,
      managerChild: emitter as never, launchArgs: ['entry.js', 'serve'], env: {} })!
    const { requestId, instanceId } = sent[0]
    expect(instanceId).toEqual(expect.any(String))
    const exact = { instanceId: String(instanceId), pid: emitter.pid, port: 4096, clientOwnerKind: 'gui' }
    for (const wrong of [null, { ...exact, instanceId: 'previous' }, { ...exact, pid: 1 },
      { ...exact, port: 4097 }, { ...exact, clientOwnerKind: 'tui' }]) {
      await expect(confirmHostedRuntimeStartup(child, 4096, async () => wrong)).resolves.toBe(false)
    }
    const ready = waitForKunStartup(child, 4096, { healthPollMs: 100, timeoutMs: 5_000,
      probeHealth: (port) => confirmHostedRuntimeStartup(child, port, async () => exact) })
    const exit = vi.fn()
    child.on('exit', exit)
    await vi.advanceTimersByTimeAsync(100)
    await ready
    await vi.advanceTimersByTimeAsync(65_000)
    expect(exit).not.toHaveBeenCalled()
    emitter.emit('message', { type: 'kun-hosted-runtime-started', requestId, pid: emitter.pid, startupInfo: { port: 4096 } })
    await expect(confirmHostedRuntimeStartup(child, 4096, async () => null)).resolves.toBe(true)
    emitter.emit('exit', null, 'SIGTERM')
    expect(exit).toHaveBeenCalledExactlyOnceWith(null, 'SIGTERM')
    expect(emitter.listenerCount('message')).toBe(0)
    expect(sent).toHaveLength(1)
  })

  it('keeps the startup deadline and consumes a late confirmed stop without leaking a child', async () => {
    vi.useFakeTimers()
    const { emitter, sent } = fakeManagerChild()
    const child = tryLaunchHostedRuntimeInManager({ binaryPath: '', hasManagerBinding: true,
      managerChild: emitter as never, launchArgs: ['entry.js', 'serve'], env: {} })!
    const timedOut = expect(waitForKunStartup(child, 4096, { timeoutMs: 1_000,
      probeHealth: (port) => confirmHostedRuntimeStartup(child, port, async () => null) })).rejects.toThrow('within 1000ms')
    await vi.advanceTimersByTimeAsync(1_000)
    await timedOut
    const late = expect(stopHostedRuntimeChild(child, 500)).rejects.toThrow('timed out')
    await vi.advanceTimersByTimeAsync(2_500)
    await late
    expect(child.exitCode).toBeNull()
    emitter.emit('message', { type: 'kun-hosted-runtime-stopped', requestId: sent[1].requestId })
    expect(child.exitCode).toBe(0)
    expect(emitter.listenerCount('message')).toBe(0)
  })

  it('propagates an explicit launch failure but ignores a reply for another request', () => {
    const { emitter, sent } = fakeManagerChild()
    const child = tryLaunchHostedRuntimeInManager({ binaryPath: '', hasManagerBinding: true,
      managerChild: emitter as never, launchArgs: ['entry.js', 'serve'], env: {} })!
    const failure = { type: 'kun-hosted-runtime-error', message: 'ENOSPC' }
    emitter.emit('message', { ...failure, requestId: -1 })
    expect(child.exitCode).toBeNull()
    emitter.emit('message', { ...failure, requestId: sent[0].requestId })
    expect(child.exitCode).toBe(1)
    expect(emitter.listenerCount('message')).toBe(0)
  })

  it('keeps the hosted child alive and retries when cleanup is not confirmed', async () => {
    const { emitter, sent } = fakeManagerChild()
    const child = tryLaunchHostedRuntimeInManager({
      binaryPath: '', hasManagerBinding: true, managerChild: emitter as never,
      launchArgs: ['entry.js', 'serve'], env: {}
    })!
    const exit = vi.fn()
    child.on('exit', exit)
    emitter.emit('message', { type: 'kun-hosted-runtime-started', requestId: sent[0].requestId, startupInfo: {} })
    const first = stopHostedRuntimeChild(child)
    emitter.emit('message', { type: 'kun-hosted-runtime-error', requestId: sent[1].requestId, message: 'cleanup pending' })
    await expect(first).rejects.toThrow('cleanup pending')
    expect(exit).not.toHaveBeenCalled()
    const retry = stopHostedRuntimeChild(child)
    emitter.emit('message', { type: 'kun-hosted-runtime-stopped', requestId: sent[2].requestId })
    await expect(retry).resolves.toBe(true)
    expect(exit).toHaveBeenCalledWith(0, null)
  })

  it('forwards ready marker and stops hosted runtime without killing the manager', async () => {
    const { emitter, sent } = fakeManagerChild()
    const child = tryLaunchHostedRuntimeInManager({
      binaryPath: '',
      hasManagerBinding: true,
      managerChild: emitter as never,
      launchArgs: ['entry.js', 'serve', '--port', '4096'],
      env: { KUN_RUNTIME_TOKEN: 'secret' }
    })!
    expect(child).not.toBeNull()
    expect(isHostedRuntimeChild(child)).toBe(true)
    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatchObject({
      type: 'kun-hosted-runtime-start',
      args: ['--port', '4096']
    })

    const stdoutChunks: string[] = []
    child.stdout?.setEncoding('utf8')
    child.stdout?.on('data', (chunk: string) => stdoutChunks.push(chunk))

    emitter.emit('message', {
      type: 'kun-hosted-runtime-started',
      requestId: sent[0].requestId,
      pid: 42424,
      startupInfo: { service: 'kun', port: 4096 }
    })
    await vi.waitFor(() => {
      expect(stdoutChunks.join('')).toContain('KUN_READY {"service":"kun","port":4096}')
    })

    const exited = new Promise<number | null>((resolve) => child.once('exit', (code) => resolve(code)))
    const stopPromise = stopHostedRuntimeChild(child, 2_000)
    expect(sent).toHaveLength(2)
    expect(sent[1]).toMatchObject({ type: 'kun-hosted-runtime-stop' })
    emitter.emit('message', {
      type: 'kun-hosted-runtime-stopped',
      requestId: sent[1].requestId
    })
    await expect(stopPromise).resolves.toBe(true)
    await expect(exited).resolves.toBe(0)
    expect(emitter.exitCode).toBeNull()
  })
})
