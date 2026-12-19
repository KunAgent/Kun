import type { AppSettingsV1 } from '../shared/app-settings'
import type { PowerSaveControllerLike } from './schedule-runtime-helpers'
import {
  getRuntimeBaseUrlForSettings,
  kunRuntimeAdapter,
  runtimeAuthHeaders
} from './runtime/kun-adapter'

const DEFAULT_POLL_INTERVAL_MS = 60_000
const STATUS_TIMEOUT_MS = 1_500

export type ScheduledTurnsStatusSnapshot = {
  pendingThreadCount: number
  nextDueAtMs: number | null
}

/**
 * Best-effort probe of the Kun Runtime's scheduled-send dispatcher state.
 * Never starts the runtime on its own and returns null when offline.
 */
export async function probeRuntimeScheduledTurnsStatus(
  settings: AppSettingsV1
): Promise<ScheduledTurnsStatusSnapshot | null> {
  if (!kunRuntimeAdapter.isChildRunning()) return null
  try {
    await kunRuntimeAdapter.resolveConnection(settings)
    const response = await fetch(
      `${getRuntimeBaseUrlForSettings(settings)}/v1/runtime/scheduled-turns/status`,
      {
        headers: runtimeAuthHeaders(settings),
        signal: AbortSignal.timeout(STATUS_TIMEOUT_MS)
      }
    )
    if (!response.ok) return null
    const parsed = (await response.json()) as Partial<ScheduledTurnsStatusSnapshot>
    return {
      pendingThreadCount: typeof parsed.pendingThreadCount === 'number' ? parsed.pendingThreadCount : 0,
      nextDueAtMs: typeof parsed.nextDueAtMs === 'number' ? parsed.nextDueAtMs : null
    }
  } catch {
    return null
  }
}

export async function wakeRuntimeScheduledTurns(settings: AppSettingsV1): Promise<boolean> {
  if (!kunRuntimeAdapter.isChildRunning()) return false
  try {
    await kunRuntimeAdapter.resolveConnection(settings)
    const response = await fetch(
      `${getRuntimeBaseUrlForSettings(settings)}/v1/runtime/scheduled-turns/wake`,
      {
        method: 'POST',
        headers: runtimeAuthHeaders(settings),
        signal: AbortSignal.timeout(STATUS_TIMEOUT_MS)
      }
    )
    return response.ok
  } catch {
    return false
  }
}

/**
 * Holds one reference on the shared PowerSaveController while the Kun Runtime
 * has at least one pending thread-level Scheduled Send waiting to fire.
 */
export class ScheduledSendPowerSaveMonitor {
  private timer: ReturnType<typeof setInterval> | null = null
  private held = false
  private stopped = false
  private inflight: Promise<void> | null = null

  constructor(
    private readonly deps: {
      powerSaveController: PowerSaveControllerLike | null
      hasPendingScheduledTurns: () => Promise<boolean>
      pollIntervalMs?: number
    }
  ) {}

  start(): void {
    if (this.stopped || this.timer) return
    const intervalMs = this.deps.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS
    this.timer = setInterval(() => {
      void this.refresh()
    }, intervalMs)
    this.timer.unref?.()
    void this.refresh()
  }

  refresh(): Promise<void> {
    if (this.stopped || !this.deps.powerSaveController) return Promise.resolve()
    if (this.inflight) return this.inflight
    const run = (async () => {
      let pending = false
      try {
        pending = await this.deps.hasPendingScheduledTurns()
      } catch {
        return
      }
      if (this.stopped) return
      if (pending && !this.held) {
        this.held = this.deps.powerSaveController!.acquire()
      } else if (!pending && this.held) {
        this.deps.powerSaveController!.release()
        this.held = false
      }
    })().finally(() => {
      if (this.inflight === run) this.inflight = null
    })
    this.inflight = run
    return run
  }

  stop(): void {
    if (this.stopped) return
    this.stopped = true
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = null
    }
    if (this.held && this.deps.powerSaveController) {
      this.deps.powerSaveController.release()
      this.held = false
    }
  }
}
