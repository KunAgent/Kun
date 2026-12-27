import { setTimeout as sleep } from 'node:timers/promises'
import { writePersistedManagerState } from './service-manager-state-persistence.js'
import type { ServiceManagerStateSnapshot } from './service-manager-state-snapshot.js'

export const MANAGER_STATE_DEFERRED_FLUSH_SAFE_MS = 2_000

export type ManagerStateWriter = (
  path: string,
  snapshot: ServiceManagerStateSnapshot
) => Promise<void>

export type ManagerStateWriteQueueOptions = {
  /** Durable writer. Defaults to the real `writePersistedManagerState`. */
  writer?: ManagerStateWriter
  /** Foreground retry budget. Transient filesystem errors continue in the background. */
  retry?: { attempts: number; baseDelayMs: number }
  /** Invoked once if the failure requires controlled shutdown. */
  onPermanentFailure?: (error: unknown) => void
}

export type ManagerStateWriteQueueStats = {
  /** Total snapshots enqueued since construction. */
  enqueued: number
  /** Successful durable writes performed. */
  durableWrites: number
  /** 1 when a newer snapshot is waiting behind the in-flight write, else 0. */
  pendingDepth: number
  /** `lastEnqueuedSeq - lastDurableSeq`: revisions not yet persisted. */
  durableLag: number
  /** Wall-clock duration of the last successful write, in ms. */
  lastWriteMs: number
  /** Timestamp of the last completed durable write. */
  lastDurableFlushAt: number
  /** True while a write failure is being retried or has become permanent. */
  degraded: boolean
  errorCode?: string
  recovering?: boolean
  consecutiveFailures?: number
}

/** A snapshot, or a provider the drain calls once just before writing. */
export type ManagerStateSnapshotSource =
  | ServiceManagerStateSnapshot
  | (() => ServiceManagerStateSnapshot)

type PendingSnapshot = { snapshot: ManagerStateSnapshotSource; seq: number }

// Only retry recognised storage failures indefinitely. Invariant/schema errors
// still use the bounded failure path. Never expose a path or raw exception on /health.
const retryable = new Set([
  'ENOSPC', 'EDQUOT', 'EBUSY', 'EAGAIN', 'EINTR', 'EMFILE', 'ENFILE', 'EIO',
  'EROFS', 'ETIMEDOUT', 'EPERM', 'EACCES'
])

function notePersistence(message: string): void {
  // A broken log sink can share the failing volume. It must never change
  // the outcome of a durable write or strand a flush waiter.
  try { console.warn('[kun-manager]', message) } catch { /* best effort */ }
}

function storageCode(error: unknown): string {
  const code = (error as NodeJS.ErrnoException | undefined)?.code
  return typeof code === 'string' && /^E[A-Z0-9_]{1,31}$/.test(code) ? code : 'UNKNOWN'
}

/**
 * Serialize writes and coalesce mutations into one trailing snapshot. During
 * storage failure only the latest snapshot is retained. Foreground durability
 * barriers fail after the short retry budget, while the sole writer keeps
 * probing storage. No revision is acknowledged as durable until written.
 */
export class ManagerStateWriteQueue {
  private readonly writer: ManagerStateWriter
  private readonly retryAttempts: number
  private readonly retryBaseDelayMs: number
  private readonly onPermanentFailure: ((error: unknown) => void) | undefined
  private readonly closing = new AbortController()
  private pending: PendingSnapshot | undefined
  private lastEnqueuedSeq = 0
  private lastDurableSeq = 0
  private durableFlushAt = Date.now()
  private durableWrites = 0
  private lastWriteMs = 0
  private failures = 0
  private failure: unknown
  private permanentFailure: unknown
  private workerRunning = false
  private readonly waiters = new Set<() => void>()

  constructor(
    private readonly path: string,
    options: ManagerStateWriteQueueOptions = {}
  ) {
    this.writer = options.writer ?? writePersistedManagerState
    this.retryAttempts = Math.max(1, options.retry?.attempts ?? 3)
    this.retryBaseDelayMs = Math.max(0, options.retry?.baseDelayMs ?? 500)
    this.onPermanentFailure = options.onPermanentFailure
  }

  observe(state: {
    onMutation(listener: () => void): void
    durableSnapshot(): ServiceManagerStateSnapshot
  }): void {
    const snapshot = () => state.durableSnapshot()
    state.onMutation(() => this.enqueue(snapshot))
  }

  enqueue(snapshot: ManagerStateSnapshotSource): void {
    if (this.closing.signal.aborted || this.permanentFailure !== undefined) return
    this.pending = { snapshot, seq: ++this.lastEnqueuedSeq }
    if (!this.workerRunning) void this.drain()
  }

  flush(): Promise<void> { return this.waitForDurability() }

  /** Only validated renewals may return early. Grants and shutdown always use flush(). */
  async flushForRenewal(ttlMs: number): Promise<void> {
    if (this.recovering) return
    const safeWindow = Math.max(0, ttlMs - MANAGER_STATE_DEFERRED_FLUSH_SAFE_MS)
    const age = Date.now() - this.lastDurableFlushAt
    try {
      // A clock rollback cannot establish freshness. Fall back to a strict barrier.
      if (age < 0 || age >= safeWindow) await this.flush()
      else await this.waitForDurability(performance.now() + Math.min(25, safeWindow - age))
    } catch (error) {
      if (!this.recovering) throw error
    }
  }

  private async waitForDurability(deadline?: number): Promise<void> {
    const target = this.lastEnqueuedSeq
    while (this.lastDurableSeq < target) {
      if (this.permanentFailure !== undefined) throw this.permanentFailure
      if (this.failures >= this.retryAttempts && !this.closing.signal.aborted) throw this.failure
      const remaining = deadline === undefined ? undefined : deadline - performance.now()
      if (remaining !== undefined && remaining <= 0) return
      const timedOut = await new Promise<boolean>((resolve) => {
        let timer: ReturnType<typeof setTimeout> | undefined
        const wake = () => {
          clearTimeout(timer)
          resolve(false)
        }
        this.waiters.add(wake)
        if (remaining !== undefined) {
          timer = setTimeout(() => {
            this.waiters.delete(wake)
            resolve(true)
          }, Math.ceil(remaining))
          timer.unref?.()
        }
      })
      if (timedOut) return
    }
  }

  /** Stop backoff, attempt the final snapshot, and join the writer before releasing ownership. */
  async close(): Promise<void> {
    this.closing.abort()
    await this.flush()
  }

  get failed(): unknown {
    return this.permanentFailure
  }

  get degraded(): boolean {
    return this.failures > 0
  }

  get recovering(): boolean {
    return this.degraded && this.permanentFailure === undefined && retryable.has(storageCode(this.failure))
  }

  get lastDurableFlushAt(): number {
    return this.durableFlushAt
  }

  stats(): ManagerStateWriteQueueStats {
    return {
      enqueued: this.lastEnqueuedSeq,
      durableWrites: this.durableWrites,
      pendingDepth: this.pending !== undefined ? 1 : 0,
      durableLag: this.lastEnqueuedSeq - this.lastDurableSeq,
      lastWriteMs: this.lastWriteMs,
      lastDurableFlushAt: this.durableFlushAt,
      degraded: this.degraded,
      ...(this.degraded ? {
        errorCode: storageCode(this.failure),
        recovering: this.recovering,
        consecutiveFailures: this.failures
      } : {})
    }
  }

  private wakeWaiters(): void {
    for (const wake of this.waiters) wake()
    this.waiters.clear()
  }

  private async drain(): Promise<void> {
    this.workerRunning = true
    try {
      while (this.pending) {
        const item = this.pending
        this.pending = undefined
        const startedAt = performance.now()
        try {
          const snapshot = typeof item.snapshot === 'function' ? item.snapshot() : item.snapshot
          await this.writer(this.path, snapshot)
          this.lastDurableSeq = item.seq
          this.durableFlushAt = Date.now()
          this.lastWriteMs = performance.now() - startedAt
          this.durableWrites += 1
          const recovered = this.failures > 0
          this.failures = 0
          this.failure = undefined
          this.wakeWaiters()
          if (recovered) notePersistence('state persistence recovered')
        } catch (error) {
          this.failure = error ?? new Error('Manager snapshot write failed')
          this.pending ??= item
          this.failures += 1
          if (this.failures === 1) {
            notePersistence('state persistence degraded (' + storageCode(this.failure) + ')')
          }
          const exhausted = this.failures >= this.retryAttempts
          if (this.closing.signal.aborted || (exhausted && !this.recovering)) {
            this.permanentFailure = this.failure
            if (!this.closing.signal.aborted) this.onPermanentFailure?.(this.failure)
            return
          }
          if (exhausted) this.wakeWaiters()
          const delay = Math.min(5_000, Math.max(1, this.retryBaseDelayMs) * 2 ** Math.min(this.failures - 1, 13))
          await sleep(delay, undefined, { signal: this.closing.signal, ref: false }).catch(() => undefined)
        }
      }
    } finally {
      this.workerRunning = false
      this.wakeWaiters()
    }
  }
}
