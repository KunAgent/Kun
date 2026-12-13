import process from 'node:process'
import type { HostedRuntimeHandle } from '../cli/hosted-runtime.js'
import type { ServiceManagerHandle } from './service-manager-state.js'

type HostedRuntimeStartMessage = {
  type: 'kun-hosted-runtime-start'
  requestId: number
  instanceId?: string
  args: string[]
  env: Record<string, string | undefined>
}

type HostedRuntimeStopMessage = {
  type: 'kun-hosted-runtime-stop'
  requestId: number
  timeoutMs?: number
}

export type HostedRuntimeHostController = {
  stopActive(timeoutMs?: number): Promise<void>
  dispose(): void
}

const BASE_MANAGER_PROCESS_TITLE = 'kun-service-manager'
const HOSTED_MANAGER_PROCESS_TITLE = 'kun-service-manager (hosted-runtime)'

function setManagerProcessTitle(hosted: boolean): void {
  if (
    process.title !== BASE_MANAGER_PROCESS_TITLE &&
    !process.title.startsWith(`${BASE_MANAGER_PROCESS_TITLE} `)
  ) {
    return
  }
  process.title = hosted ? HOSTED_MANAGER_PROCESS_TITLE : BASE_MANAGER_PROCESS_TITLE
}

function sendIpc(payload: Record<string, unknown>): void {
  if (process.connected && typeof process.send === 'function') {
    process.send(payload, () => undefined)
  }
}

/**
 * Lets the standing Service Manager process co-host the desktop Runtime on
 * demand over its existing parent IPC channel, eliminating a second full
 * Electron-as-Node process while keeping Runtime restarts independent.
 */
export function attachHostedRuntimeIpc(manager: ServiceManagerHandle): HostedRuntimeHostController {
  let active: HostedRuntimeHandle | null = null
  let unregisterInProcess: (() => void) | null = null
  let lifecycle = Promise.resolve()
  let disposed = false

  const releaseInProcess = (): void => {
    const release = unregisterInProcess
    unregisterInProcess = null
    release?.()
  }

  const stopActive = async (timeoutMs?: number): Promise<void> => {
    const current = active
    if (current) await current.stop(timeoutMs)
    if (active === current) {
      active = null
      setManagerProcessTitle(false)
      releaseInProcess()
    }
  }

  const enqueue = (task: () => Promise<void>): Promise<void> => {
    const run = lifecycle.then(task, task)
    lifecycle = run.catch(() => undefined)
    return run
  }

  const onMessage = (raw: unknown): void => {
    if (disposed || !raw || typeof raw !== 'object') return
    const message = raw as Partial<HostedRuntimeStartMessage | HostedRuntimeStopMessage>
    if (message.type === 'kun-hosted-runtime-start' && typeof message.requestId === 'number') {
      const request = message as HostedRuntimeStartMessage
      enqueue(async () => {
        try {
          if (disposed) throw new Error('Service Manager is shutting down')
          await stopActive(5_000)
          process.env.KUN_HOSTED_RUNTIME_IMPORT = '1'
          unregisterInProcess ??= manager.registerInProcessTransport?.() ?? null
          const mod = await import('../cli/serve-main.js')
          const started = await mod.startHostedRuntime({
            args: request.args,
            env: request.env,
            instanceId: request.instanceId,
            manager: { discovery: manager.discovery },
            onStopped: ({ code }) => {
              if (active === started) {
                active = null
                setManagerProcessTitle(false)
                releaseInProcess()
                sendIpc({ type: 'kun-hosted-runtime-exit', code })
              }
            }
          })
          active = started
          if (disposed) {
            await stopActive(5_000)
            throw new Error('Service Manager is shutting down')
          }
          setManagerProcessTitle(true)
          sendIpc({
            type: 'kun-hosted-runtime-started',
            requestId: request.requestId,
            pid: process.pid,
            startupInfo: started.startupInfo
          })
        } catch (error) {
          if (!active) releaseInProcess()
          sendIpc({
            type: 'kun-hosted-runtime-error',
            requestId: request.requestId,
            message: error instanceof Error ? error.message : String(error)
          })
        }
      })
    } else if (message.type === 'kun-hosted-runtime-stop' && typeof message.requestId === 'number') {
      const request = message as HostedRuntimeStopMessage
      enqueue(async () => {
        try {
          await stopActive(request.timeoutMs)
          sendIpc({ type: 'kun-hosted-runtime-stopped', requestId: request.requestId })
        } catch (error) {
          if (!active) releaseInProcess()
          sendIpc({
            type: 'kun-hosted-runtime-error',
            requestId: request.requestId,
            message: error instanceof Error ? error.message : String(error)
          })
        }
      })
    }
  }

  process.on('message', onMessage)
  return {
    stopActive: async (timeoutMs = 10_000) => {
      const budgetMs = Math.max(100, timeoutMs)
      const deadline = Date.now() + budgetMs
      await waitBounded(enqueue(() => stopActive(Math.max(100, deadline - Date.now()))), budgetMs)
    },
    dispose: () => {
      disposed = true
      if (!active) releaseInProcess()
      process.removeListener('message', onMessage)
    }
  }
}

async function waitBounded(promise: Promise<unknown>, timeoutMs: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Hosted Runtime cleanup is still pending')), timeoutMs)
        timer.unref?.()
      })
    ])
  } finally {
    if (timer) clearTimeout(timer)
  }
}
