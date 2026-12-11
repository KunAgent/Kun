import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { isNativeServiceManagerChild } from '../../../kun/src/manager/manager-launch.js'
import {
  extractServeCliArgs,
  isHostedRuntimeChild,
  stopHostedRuntimeChild,
  tryLaunchHostedRuntimeInManager
} from './hosted-runtime-child'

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
