import { ServiceManagerTransportError } from '../../kun/src/manager/usage-errors'
import type { ScheduleRuntimeDeps } from './schedule-runtime-helpers'

// Detached work has no IPC caller to receive a rejection. Keep diagnostics
// local to the operation and never serialize settings or request bodies.
export function reportSchedulerError(
  logError: ScheduleRuntimeDeps['logError'],
  source: 'schedule' | 'workflow',
  operation: 'poll' | 'sync' | 'status' | 'drain' | 'started',
  error: unknown
): void {
  try {
    logError(source, 'Background scheduler operation failed', {
      operation,
      name: error instanceof Error ? error.name : 'UnknownError',
      ...(error instanceof ServiceManagerTransportError && { kind: error.kind })
    })
  } catch { /* A failing diagnostic sink must not reject a detached task. */ }
}

export type WorkflowSchedulerOptions = {
  intervalMs: number
  tick: () => Promise<void>
  onError: (error: unknown) => void
}

/** Both scheduled tasks and workflows poll shared settings on this timer. */
export class WorkflowScheduler {
  private timer: ReturnType<typeof setInterval> | null = null
  private polling = false

  constructor(private readonly options: WorkflowSchedulerOptions) {}

  start(): void {
    if (this.timer) return
    this.timer = setInterval(() => void this.poll(), this.options.intervalMs)
    this.timer.unref?.()
    void this.poll()
  }

  private async poll(): Promise<void> {
    if (this.polling || !this.timer) return
    this.polling = true
    try {
      await this.options.tick()
    } catch (error) {
      if (this.timer) this.options.onError(error)
    } finally {
      this.polling = false
    }
  }

  stop(): void {
    if (!this.timer) return
    clearInterval(this.timer)
    this.timer = null
  }

  isStarted(): boolean {
    return this.timer !== null
  }
}
