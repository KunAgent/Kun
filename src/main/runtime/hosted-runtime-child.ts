import type { ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { isNativeServiceManagerChild } from '../../../kun/src/manager/manager-launch.js'

const KUN_READY_PREFIX = 'KUN_READY '

type HostedChildMeta = {
  managerChild: ChildProcess
  stop(timeoutMs?: number): Promise<void>
  instanceId: string
  acknowledgedPort(): number | undefined
}

const hostedMeta = new WeakMap<object, HostedChildMeta>()
let nextRequestId = 1

export function isHostedRuntimeChild(child: object | null | undefined): boolean {
  return Boolean(child && hostedMeta.has(child))
}

export function extractServeCliArgs(launchArgs: readonly string[]): string[] | null {
  const serveIndex = launchArgs.indexOf('serve')
  if (serveIndex < 0) return null
  return launchArgs.slice(serveIndex + 1)
}

function sendManagerRpc<T>(
  managerChild: ChildProcess,
  payload: { type: string; requestId: number; timeoutMs: number },
  successType: string,
  timeoutMs: number
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    if (!managerChild.connected || managerChild.exitCode !== null || managerChild.signalCode !== null) {
      reject(new Error('Service Manager IPC channel is unavailable'))
      return
    }
    const { requestId } = payload
    const timer = setTimeout(() => {
      cleanup()
      reject(new Error(`Hosted runtime request "${String(payload.type)}" timed out after ${timeoutMs}ms`))
    }, timeoutMs)
    timer.unref?.()

    const onMessage = (raw: unknown): void => {
      if (!raw || typeof raw !== 'object') return
      const message = raw as { type?: string; requestId?: number; message?: string }
      if (message.requestId !== requestId) return
      if (message.type === successType) {
        cleanup()
        resolve(message as T)
      } else if (message.type === 'kun-hosted-runtime-error') {
        cleanup()
        reject(new Error(message.message || 'Hosted runtime operation failed'))
      }
    }
    const onExit = (): void => {
      cleanup()
      reject(new Error('Service Manager exited during hosted runtime request'))
    }
    const cleanup = (): void => {
      clearTimeout(timer)
      managerChild.removeListener('message', onMessage)
      managerChild.removeListener('exit', onExit)
      managerChild.removeListener('disconnect', onExit)
    }

    managerChild.on('message', onMessage)
    managerChild.once('exit', onExit)
    managerChild.once('disconnect', onExit)
    managerChild.send(payload, (error) => {
      if (!error) return
      cleanup()
      reject(error)
    })
  })
}

/**
 * Starts the Kun Runtime inside the standing Service Manager process over its
 * existing IPC channel and exposes a minimal ChildProcess-compatible adapter
 * so existing supervisor, health monitor, and log-capture flows work unchanged.
 */
export function launchHostedRuntimeInManager(input: {
  managerChild: ChildProcess
  serveArgs: readonly string[]
  env: Record<string, string | undefined>
}): ChildProcess {
  const { managerChild, serveArgs, env } = input
  const startRequestId = nextRequestId++
  const instanceId = randomUUID()
  let acknowledgedPort: number | undefined
  let startPending = true
  let stopRequestId: number | undefined
  const emitter = new EventEmitter() as EventEmitter & {
    pid: number | undefined
    exitCode: number | null
    signalCode: NodeJS.Signals | null
    connected: boolean
    killed: boolean
    stdout: PassThrough
    stderr: PassThrough
    channel: undefined
    kill: () => boolean
    send: () => boolean
  }
  const stdout = new PassThrough()
  const stderr = new PassThrough()
  let settledExit = false
  let stopPromise: Promise<void> | null = null

  emitter.pid = managerChild.pid
  emitter.exitCode = null
  emitter.signalCode = null
  emitter.connected = false
  emitter.killed = false
  emitter.stdout = stdout
  emitter.stderr = stderr
  emitter.channel = undefined
  emitter.send = () => false

  const markExited = (code: number | null, signal: NodeJS.Signals | null): void => {
    if (settledExit) return
    settledExit = true
    emitter.exitCode = code
    emitter.signalCode = signal
    managerChild.removeListener('message', onManagerMessage)
    managerChild.removeListener('exit', onManagerExit)
    stdout.end()
    stderr.end()
    emitter.emit('exit', code, signal)
  }

  const onManagerMessage = (raw: unknown): void => {
    if (!raw || typeof raw !== 'object') return
    const message = raw as { type?: string; requestId?: number; code?: number; pid?: number; message?: string; startupInfo?: { port?: number } }
    if (message.type === 'kun-hosted-runtime-exit') {
      markExited(typeof message.code === 'number' ? message.code : 0, null)
    } else if (stopRequestId !== undefined && message.requestId === stopRequestId && message.type === 'kun-hosted-runtime-stopped') {
      // The caller's stop wait can expire before the queued stop finishes.
      markExited(0, null)
    } else if (startPending && message.requestId === startRequestId) {
      if (message.type === 'kun-hosted-runtime-started') {
        startPending = false
        if (typeof message.pid === 'number') emitter.pid = message.pid
        acknowledgedPort = message.startupInfo?.port
        stdout.write(`${KUN_READY_PREFIX}${JSON.stringify(message.startupInfo)}\n`)
      } else if (message.type === 'kun-hosted-runtime-error') {
        stderr.write(`kun hosted runtime failed to start: ${message.message || 'Hosted runtime operation failed'}\n`)
        markExited(1, null)
      }
    }
  }
  const onManagerExit = (code: number | null, signal: NodeJS.Signals | null): void => {
    markExited(code, signal)
  }
  managerChild.on('message', onManagerMessage)
  managerChild.once('exit', onManagerExit)

  const stop = (stopTimeoutMs = 10_000): Promise<void> => {
    if (settledExit) return Promise.resolve()
    stopPromise ??= (async () => {
      if (managerChild.exitCode !== null || managerChild.signalCode !== null) {
        markExited(managerChild.exitCode, managerChild.signalCode)
        return
      }
      if (!managerChild.connected) throw new Error('Service Manager IPC disconnected before Runtime stop was confirmed')
      startPending = false
      stopRequestId = nextRequestId++
      await sendManagerRpc(
        managerChild,
        { type: 'kun-hosted-runtime-stop', requestId: stopRequestId, timeoutMs: stopTimeoutMs },
        'kun-hosted-runtime-stopped',
        Math.max(2_000, stopTimeoutMs + 2_000)
      )
      markExited(0, null)
    })().finally(() => { stopPromise = null })
    return stopPromise
  }

  emitter.kill = () => {
    emitter.killed = true
    void stop().catch(() => undefined)
    return true
  }

  const child = emitter as unknown as ChildProcess
  hostedMeta.set(child, { managerChild, stop, instanceId, acknowledgedPort: () => acknowledgedPort })

  // waitForKunStartup owns the deadline and cleanup. A second RPC timer can
  // otherwise fabricate an exit after the exact Runtime is already serving.
  const onSendError = (error: Error | null): void => {
    if (error && !settledExit) stderr.write(`kun hosted runtime start IPC: ${error.message}\n`)
  }
  try {
    managerChild.send({ type: 'kun-hosted-runtime-start', requestId: startRequestId, instanceId, args: [...serveArgs], env }, onSendError)
  } catch (error) {
    onSendError(error instanceof Error ? error : new Error(String(error)))
  }

  return child
}

/** A bare /health or a reused Manager PID cannot identify this particular launch. */
export async function confirmHostedRuntimeStartup(
  child: ChildProcess,
  port: number,
  readDiscovery: () => Promise<{ instanceId: string; pid: number; port: number; clientOwnerKind?: string } | null>
): Promise<boolean> {
  const meta = hostedMeta.get(child)
  if (!meta || child.exitCode !== null || child.signalCode !== null) return false
  if (meta.acknowledgedPort() === port) return true
  // Discovery is published after restart reconciliation, unlike /health or
  // the Manager's early registration. Its launch nonce fences stale records.
  const record = await readDiscovery().catch(() => null)
  return child.exitCode === null && child.signalCode === null &&
    record?.instanceId === meta.instanceId && record.pid === meta.managerChild.pid &&
    record.port === port && record.clientOwnerKind === 'gui'
}

export async function stopHostedRuntimeChild(
  child: ChildProcess,
  timeoutMs = 10_000
): Promise<boolean> {
  const meta = hostedMeta.get(child)
  if (!meta) return false
  await meta.stop(timeoutMs)
  return true
}

export function tryLaunchHostedRuntimeInManager(input: {
  binaryPath: string
  hasManagerBinding: boolean
  managerChild: ChildProcess | undefined
  launchArgs: readonly string[]
  env: Record<string, string | undefined>
}): ChildProcess | null {
  if (process.env.KUN_CONSOLIDATED_RUNTIME === '0') return null
  if (input.binaryPath.trim() || !input.hasManagerBinding) return null
  const { managerChild } = input
  if (!managerChild || !managerChild.connected || managerChild.exitCode !== null || managerChild.signalCode !== null) {
    return null
  }
  // The native gateway owns public discovery; its lazy Node backend has a
  // private address. Keep the GUI Runtime bound to the gateway as a separate child.
  if (isNativeServiceManagerChild(managerChild)) return null
  const serveArgs = extractServeCliArgs(input.launchArgs)
  if (!serveArgs) return null
  return launchHostedRuntimeInManager({
    managerChild,
    serveArgs,
    env: input.env
  })
}
