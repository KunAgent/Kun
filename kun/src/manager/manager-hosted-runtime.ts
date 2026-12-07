import process from 'node:process'
import type { HostedRuntimeHandle } from '../cli/hosted-runtime.js'
import type { ServiceManagerHandle } from './service-manager-state.js'

type HostedRuntimeStartMessage = {
  type: 'kun-hosted-runtime-start'
  requestId: number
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
  let lifecycle = Promise.resolve()
  let disposed = false

  const stopActive = async (timeoutMs?: number): Promise<void> => {
    const current = active
    active = null
    if (!current) return
    await current.stop(timeoutMs)
  }

  const enqueue = (task: () => Promise<void>): void => {
    lifecycle = lifecycle.then(task, task)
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
          const mod = await import('../cli/serve-main.js')
          const started = await mod.startHostedRuntime({
            args: request.args,
            env: request.env,
            manager: { discovery: manager.discovery },
            onStopped: ({ code }) => {
              if (active === started) active = null
              sendIpc({ type: 'kun-hosted-runtime-exit', code })
            }
          })
          if (disposed) {
            await started.stop(5_000)
            throw new Error('Service Manager is shutting down')
          }
          active = started
          sendIpc({
            type: 'kun-hosted-runtime-started',
            requestId: request.requestId,
            pid: process.pid,
            startupInfo: started.startupInfo
          })
        } catch (error) {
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
    stopActive: async (timeoutMs) => {
      await lifecycle.catch(() => undefined)
      await stopActive(timeoutMs)
    },
    dispose: () => {
      disposed = true
      process.removeListener('message', onMessage)
    }
  }
}
