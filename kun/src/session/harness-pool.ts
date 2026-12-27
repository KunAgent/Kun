/**
 * Generic agent-process pool (generalized from `acp-connection-pool.ts`):
 * one process per `${harnessId}:${credentialIdentity}` key hosts many sessions.
 * Leases are refcounted; a connection is closed after it has been idle for
 * `idleReleaseMs`. An unexpected process exit evicts the entry and fires the
 * key's `onExit` listeners so hosted session bindings can be rebased.
 */
export const HARNESS_POOL_IDLE_RELEASE_MS = 10 * 60 * 1_000

export type HarnessPoolAdmission = {
  signal?: AbortSignal
  /** Checked under the acquisition lock, including reuse after a pending connect. */
  validate?: () => Promise<unknown>
}

type PoolOptions = {
  idleReleaseMs?: number
  /** Includes queueing, both admission checks and connecting. */
  acquireTimeoutMs?: number
  factoryTimeoutMs?: number
  drainTimeoutMs?: number
  closeTimeoutMs?: number
}

function duration(ms: number | undefined, fallback: number): number {
  return ms !== undefined && ms > 0 && ms <= 0x7fffffff ? ms : fallback
}

type Deadline = { until: number; phase: 'acquire' | 'factory' }

function timeout({ phase }: Deadline): Error {
  return new Error(`harness pool ${phase} timed out`)
}

function check(signal: AbortSignal, deadline: Deadline): void {
  signal.throwIfAborted()
  // Timers can run late, e.g. after sleep or a blocked event loop.
  if (Date.now() >= deadline.until) throw timeout(deadline)
}

/** Observe even a late rejection, but never continue an abandoned acquisition. */
function waitFor<R>(
  operation: Promise<R>,
  signal: AbortSignal,
  deadline: Deadline,
  late?: (value: R) => void
): Promise<R> {
  return new Promise<R>((resolve, reject) => {
    let stopped = false
    const finish = () => {
      stopped = true
      clearTimeout(timer)
      signal.removeEventListener('abort', abort)
    }
    const fail = (error: unknown) => {
      if (stopped) return
      finish()
      reject(error)
    }
    const abort = () => fail(signal.reason)
    const timer = setTimeout(() => fail(timeout(deadline)), deadline.until - Date.now())
    signal.addEventListener('abort', abort, { once: true })
    if (signal.aborted) abort()
    Promise.resolve(operation).then((value) => {
      if (stopped) return late?.(value)
      finish()
      resolve(value)
    }, fail)
  })
}

export type PooledAgentExit = { code: number | null; signal: string | null }

/** Minimal pooled-connection surface; `HarnessAgent` satisfies this. */
export type PooledAgent = {
  readonly closed: boolean
  close(): Promise<void>
  onExit(listener: (exit: PooledAgentExit) => void): void
  sessionThreadIds(): readonly string[]
}

export type HarnessAgentLease<T extends PooledAgent> = {
  readonly key: string
  readonly agent: T
  /** Observed under the acquisition lock, independent of native session resume. */
  readonly poolState: 'new' | 'reused'
  /** Idempotent; hands the reference back to the pool. */
  release(): void
}

type PoolEntry<T extends PooledAgent> = {
  key: string
  agent: T
  activeLeases: Set<HarnessAgentLease<T>>
  unhealthyLeases: Set<HarnessAgentLease<T>>
  /** First quarantine sets a fixed deadline; repeated reports cannot extend it. */
  drainUntil?: number
  idleTimer?: NodeJS.Timeout
  exitListeners: Set<(exit: PooledAgentExit) => void>
  closing: boolean
}

export class HarnessAgentPool<T extends PooledAgent> {
  private readonly entries = new Map<string, PoolEntry<T>>()
  private readonly pending = new Map<string, Promise<void>>()
  private readonly draining = new Set<PoolEntry<T>>()
  private readonly owners = new WeakMap<T, PoolEntry<T>>()
  private readonly closed = new WeakSet<T>()
  private readonly shutdown = new AbortController()

  constructor(private readonly options: PoolOptions = {}) {}

  async acquire(
    key: string,
    factory: () => Promise<T>,
    admission: HarnessPoolAdmission = {}
  ): Promise<HarnessAgentLease<T>> {
    const signal = admission.signal
      ? AbortSignal.any([this.shutdown.signal, admission.signal]) : this.shutdown.signal
    const deadline: Deadline = {
      phase: 'acquire', until: Date.now() + duration(this.options.acquireTimeoutMs, 180_000)
    }
    check(signal, deadline)
    for (let lock = this.pending.get(key); lock; lock = this.pending.get(key)) {
      await waitFor(lock, signal, deadline)
      check(signal, deadline)
    }
    // Install the lock before invoking any caller code, even a synchronous validator.
    let unlock!: () => void
    this.pending.set(key, new Promise<void>((resolve) => { unlock = resolve }))
    try {
      return await this.acquireLocked(key, factory, admission, signal, deadline)
    } finally {
      this.pending.delete(key)
      unlock()
    }
  }

  /** Only fires on unexpected process exit, not on pool-initiated closes. */
  onExit(key: string, listener: (exit: PooledAgentExit) => void): () => void {
    const entry = this.entries.get(key)
    if (!entry) return () => undefined
    entry.exitListeners.add(listener)
    return () => entry.exitListeners.delete(listener)
  }

  /**
   * Quarantine an unhealthy process. When `lease` is provided, close as soon
   * as every remaining active lease is unhealthy so a stuck aborted turn never
   * deadlocks behind a finished sibling. Without `lease`, close immediately
   * with at most one active lease and otherwise wait until all leases release.
   */
  markUnhealthy(key: string, lease?: HarnessAgentLease<T>): void {
    const entry = lease ? this.owners.get(lease.agent) : this.entries.get(key)
    if (!entry || entry.key !== key || entry.closing) return
    if (lease && !entry.activeLeases.has(lease)) return
    const first = entry.drainUntil === undefined
    entry.drainUntil ??= Date.now() + duration(this.options.drainTimeoutMs, 30_000)
    if (lease) entry.unhealthyLeases.add(lease)
    // A key-only report can belong to an older generation still serving a sibling.
    const exclusive = !lease && first && entry.activeLeases.size === 1 &&
      ![...this.draining].some((previous) => previous.key === key)
    if (exclusive || entry.activeLeases.size === entry.unhealthyLeases.size) {
      void this.closeEntry(entry)
    }
  }

  /**
   * Activity dormancy: close the pooled connection hosting
   * this unit's session — but only when no turn still leases it, so live
   * sibling sessions on the same agent process are never released with it.
   * Session bindings survive the close; the next turn resumes natively or
   * falls back to portable through the session coordinator.
   */
  releaseForUnit(unitId: string): void {
    for (const entry of this.entries.values()) {
      if (entry.activeLeases.size !== 0 || entry.closing) continue
      if (!entry.agent.sessionThreadIds().includes(unitId)) continue
      void this.closeEntry(entry)
    }
  }

  /** Retire only idle processes superseded by an executable upgrade. */
  async retireIdlePrefix(prefix: string, keep: string): Promise<void> {
    const closing: Promise<void>[] = []
    for (const [key, entry] of this.entries) {
      if (key !== keep && key.startsWith(prefix) && entry.activeLeases.size === 0) {
        closing.push(this.closeEntry(entry))
      }
    }
    await Promise.all(closing)
  }

  async dispose(): Promise<void> {
    this.shutdown.abort(new Error('harness agent pool has been disposed'))
    const entries = [...this.entries.values(), ...this.draining]
    await Promise.all(entries.map((entry) => this.closeEntry(entry)))
  }

  private async acquireLocked(
    key: string,
    factory: () => Promise<T>,
    admission: HarnessPoolAdmission,
    signal: AbortSignal,
    deadline: Deadline
  ): Promise<HarnessAgentLease<T>> {
    // Preserve the pre-launch cancellation point even without a validator.
    await (admission.validate && waitFor(admission.validate(), signal, deadline))
    check(signal, deadline)
    const existing = this.entries.get(key)
    if (existing && !existing.agent.closed) {
      if (existing.drainUntil === undefined) {
        this.clearIdle(existing)
        return this.lease(existing, 'reused')
      }
      if (Date.now() < existing.drainUntil) {
        throw new Error(`harness process is draining after an interrupted turn: ${key}`)
      }
      // Lazy expiry needs no background job. Free the key, not the live siblings.
      this.entries.delete(key)
      this.draining.add(existing)
    }
    // Leave room for the ACP 60s handshake plus executable and credential setup.
    const until = Date.now() + duration(this.options.factoryTimeoutMs, 120_000)
    const connect: Deadline = until < deadline.until ? { phase: 'factory', until } : deadline
    const agent = await waitFor(factory(), signal, connect, (late) => { void this.closeUnused(late) })
    try {
      check(signal, connect)
      if (admission.validate) await waitFor(admission.validate(), signal, deadline)
      check(signal, deadline)
      // Another acquisition may have claimed the same object during validation.
      if (this.owners.has(agent) || this.closed.has(agent)) {
        throw new Error('harness agent is already owned or retired')
      }
      if (agent.closed) throw new Error('harness agent closed during acquisition')
      const entry: PoolEntry<T> = {
        key, agent, activeLeases: new Set(), unhealthyLeases: new Set(),
        exitListeners: new Set(), closing: false
      }
      agent.onExit((exit) => this.handleExit(entry, exit))
      check(signal, deadline)
      if (entry.closing || agent.closed) throw new Error('harness agent exited during acquisition')
      this.owners.set(agent, entry)
      this.entries.set(key, entry)
      return this.lease(entry, 'new')
    } catch (error) {
      void this.closeUnused(agent)
      throw error
    }
  }

  private lease(entry: PoolEntry<T>, poolState: HarnessAgentLease<T>['poolState']): HarnessAgentLease<T> {
    const handle: HarnessAgentLease<T> = {
      key: entry.key,
      poolState,
      agent: entry.agent,
      release: () => {
        if (!entry.activeLeases.delete(handle)) return
        entry.unhealthyLeases.delete(handle)
        if (entry.closing) return
        if (entry.drainUntil !== undefined && entry.activeLeases.size === entry.unhealthyLeases.size) {
          void this.closeEntry(entry)
          return
        }
        if (entry.activeLeases.size > 0) return
        entry.idleTimer = setTimeout(() => {
          void this.closeEntry(entry)
        }, this.options.idleReleaseMs ?? HARNESS_POOL_IDLE_RELEASE_MS)
        entry.idleTimer.unref?.()
      }
    }
    entry.activeLeases.add(handle)
    return handle
  }

  private clearIdle(entry: PoolEntry<T>): void {
    if (entry.idleTimer) {
      clearTimeout(entry.idleTimer)
      entry.idleTimer = undefined
    }
  }

  private detach(entry: PoolEntry<T>): void {
    entry.closing = true
    this.clearIdle(entry)
    if (this.entries.get(entry.key) === entry) this.entries.delete(entry.key)
    this.draining.delete(entry)
    if (this.owners.get(entry.agent) === entry) this.owners.delete(entry.agent)
  }

  private handleExit(entry: PoolEntry<T>, exit: PooledAgentExit): void {
    if (entry.closing) return
    this.detach(entry)
    for (const listener of [...entry.exitListeners]) listener(exit)
  }

  private async closeEntry(entry: PoolEntry<T>): Promise<void> {
    if (entry.closing) return
    this.detach(entry)
    await this.closeUnused(entry.agent)
  }

  private async closeUnused(agent: T): Promise<void> {
    if (!agent || this.owners.has(agent) || this.closed.has(agent)) return
    this.closed.add(agent)
    let timer: NodeJS.Timeout | undefined
    try {
      await Promise.race([
        agent.close(),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, duration(this.options.closeTimeoutMs, 5_000))
          timer.unref?.()
        })
      ])
    } catch {
      // Best effort, including synchronous transport errors. Never mask admission failure.
    } finally {
      clearTimeout(timer)
    }
  }
}
