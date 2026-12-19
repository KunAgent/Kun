export const MIN_DESKTOP_RUNTIME_IDLE_STOP_MS = 10_000

export function resolveDesktopRuntimeIdleStopMs(
  env: NodeJS.ProcessEnv = process.env
): number {
  const raw = env.KUN_RUNTIME_IDLE_STOP_MS?.trim()
  if (!raw) return 0
  const parsed = Number(raw)
  if (!Number.isFinite(parsed) || parsed <= 0) return 0
  return Math.max(MIN_DESKTOP_RUNTIME_IDLE_STOP_MS, Math.floor(parsed))
}

export type DesktopRuntimeIdleControllerDeps<TSettings> = {
  idleStopMs: number
  pollIntervalMs?: number
  now?: () => number
  isStartupReady(): boolean
  isStoppingForQuit(): boolean
  hasPendingLifecycleOperation(): boolean
  hasPendingBackgroundWork?: () => Promise<boolean> | boolean
  isChildRunning(): boolean
  hasActiveWindow(): boolean
  canAutoStart(settings: TSettings): boolean
  loadSettings(): Promise<TSettings | null>
  setManagedRuntimeExpected(expected: boolean): void
  onBeforeIdleStop(): void
  stopIdleRuntime(settings: TSettings, stillIdle: () => boolean): Promise<void>
  ensureRuntime(settings: TSettings): Promise<unknown>
  onInfo?: (source: string, message: string, details?: Record<string, unknown>) => void
  onWarn?: (source: string, message: string, details?: Record<string, unknown>) => void
}

/**
 * Opt-in background hibernation coordinator for the desktop-managed Kun Runtime.
 * Stops the Runtime only after no window remains visible/unminimized for the
 * configured idle period and only through the Manager's atomic idle-stop fence,
 * letting the native Service Manager gateway drop its Node backend afterward.
 */
export class DesktopRuntimeIdleController<TSettings> {
  private readonly idleStopMs: number
  private readonly pollIntervalMs: number
  private readonly now: () => number
  private timer: ReturnType<typeof setInterval> | undefined
  private lastActivityAt: number
  private activityGeneration = 0
  private hibernated = false
  private evaluating = false
  private disposed = false
  private wakePromise: Promise<void> | null = null

  constructor(private readonly deps: DesktopRuntimeIdleControllerDeps<TSettings>) {
    this.idleStopMs = Math.max(0, Math.floor(deps.idleStopMs))
    this.pollIntervalMs = deps.pollIntervalMs !== undefined
      ? Math.max(10, Math.floor(deps.pollIntervalMs))
      : Math.min(15_000, Math.max(1_000, Math.floor(this.idleStopMs / 4)))
    this.now = deps.now ?? (() => Date.now())
    this.lastActivityAt = this.now()
  }

  isEnabled(): boolean {
    return this.idleStopMs > 0
  }

  isHibernated(): boolean {
    return this.hibernated
  }

  start(): void {
    if (!this.isEnabled() || this.disposed || this.timer) return
    this.lastActivityAt = this.now()
    this.timer = setInterval(() => {
      void this.evaluateOnce()
    }, this.pollIntervalMs)
    this.timer.unref?.()
  }

  dispose(): void {
    this.disposed = true
    this.hibernated = false
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = undefined
    }
  }

  noteActivity(): void {
    this.lastActivityAt = this.now()
    this.activityGeneration += 1
  }

  markAwake(): void {
    if (!this.wakePromise) this.hibernated = false
    this.noteActivity()
  }

  wakeIfHibernated(source: string): Promise<void> {
    this.noteActivity()
    if (this.disposed || !this.hibernated || this.deps.isStoppingForQuit() || !this.deps.isStartupReady()) {
      return Promise.resolve()
    }
    if (this.wakePromise) return this.wakePromise
    const run = (async () => {
      try {
        const settings = await this.deps.loadSettings()
        if (!settings || this.disposed || this.deps.isStoppingForQuit() || !this.deps.canAutoStart(settings)) {
          return
        }
        await this.deps.ensureRuntime(settings)
        this.hibernated = false
        this.lastActivityAt = this.now()
        this.deps.onInfo?.('runtime-idle', `Woke hibernated Kun Runtime (${source}).`)
      } catch (error) {
        this.deps.onWarn?.('runtime-idle', `Failed to wake hibernated Kun Runtime (${source}).`, {
          message: error instanceof Error ? error.message : String(error)
        })
      }
    })().finally(() => {
      if (this.wakePromise === run) this.wakePromise = null
    })
    this.wakePromise = run
    return run
  }

  async evaluateOnce(): Promise<'disabled' | 'skipped' | 'deferred' | 'hibernated'> {
    if (!this.isEnabled()) return 'disabled'
    if (
      this.disposed ||
      this.evaluating ||
      this.hibernated ||
      !this.deps.isStartupReady() ||
      this.deps.isStoppingForQuit() ||
      this.deps.hasPendingLifecycleOperation() ||
      !this.deps.isChildRunning()
    ) {
      return 'skipped'
    }
    if (this.deps.hasActiveWindow()) {
      this.lastActivityAt = this.now()
      return 'skipped'
    }
    if (this.now() - this.lastActivityAt < this.idleStopMs) {
      return 'skipped'
    }

    this.evaluating = true
    const generation = this.activityGeneration
    const stillIdle = (): boolean =>
      !this.disposed &&
      !this.deps.isStoppingForQuit() &&
      !this.deps.hasPendingLifecycleOperation() &&
      !this.deps.hasActiveWindow() &&
      this.activityGeneration === generation

    let settings: TSettings | null = null
    let suppressedWatchdog = false
    try {
      settings = await this.deps.loadSettings()
      if (!settings || !stillIdle()) return 'skipped'
      if (!this.deps.canAutoStart(settings)) {
        this.lastActivityAt = this.now()
        return 'skipped'
      }
      if (this.deps.hasPendingBackgroundWork && await this.deps.hasPendingBackgroundWork()) {
        this.lastActivityAt = this.now()
        return 'skipped'
      }
      // Suppress the restart watchdog across the verified idle stop so exiting
      // intentionally does not look like a crash. Restored below if deferred.
      this.deps.setManagedRuntimeExpected(false)
      suppressedWatchdog = true
      this.deps.onBeforeIdleStop()
      await this.deps.stopIdleRuntime(settings, stillIdle)
      if (this.disposed || this.deps.isStoppingForQuit()) return 'skipped'
      this.hibernated = true
      this.deps.onInfo?.('runtime-idle', 'Hibernated idle Kun Runtime.', {
        idleStopMs: this.idleStopMs
      })
      if (this.activityGeneration !== generation || this.deps.hasActiveWindow()) {
        void this.wakeIfHibernated('activity-during-stop')
      }
      return 'hibernated'
    } catch {
      if (suppressedWatchdog && settings && !this.disposed && !this.deps.isStoppingForQuit() && this.deps.canAutoStart(settings)) {
        this.deps.setManagedRuntimeExpected(true)
      }
      this.lastActivityAt = this.now() - this.idleStopMs + this.pollIntervalMs
      return 'deferred'
    } finally {
      this.evaluating = false
    }
  }
}
