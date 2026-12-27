/**
 * ACP connection pool: one agent process per
 * `${harnessId}:${credentialIdentity}` key hosts many ACP sessions.
 *
 * the refcount/idle-release/exit-eviction mechanics delegate to the
 * shared `HarnessAgentPool` in `kun/src/session/harness-pool.ts`; this class
 * only renames the lease field to `connection` and restores the
 * `AcpConnectionExit` payload the connection's own `onExit` supplies.
 */
import { HarnessAgentPool, type HarnessPoolAdmission } from '../../session/harness-pool.js'
import type { AcpConnection, AcpConnectionExit } from './acp-connection.js'

export type AcpConnectionLease = {
  readonly key: string
  readonly connection: AcpConnection
  readonly poolState: 'new' | 'reused'
  /** Quarantine this exact connection generation without stopping healthy siblings. */
  markUnhealthy(): void
  /** Idempotent; hands the reference back to the pool. */
  release(): void
}

export class AcpConnectionPool {
  private readonly pool: HarnessAgentPool<AcpConnection>

  constructor(options: { idleReleaseMs?: number } = {}) {
    this.pool = new HarnessAgentPool<AcpConnection>(options)
  }

  async acquire(
    key: string,
    factory: () => Promise<AcpConnection>,
    admission?: HarnessPoolAdmission
  ): Promise<AcpConnectionLease> {
    const lease = await this.pool.acquire(key, factory, admission)
    return {
      key: lease.key,
      connection: lease.agent,
      poolState: lease.poolState,
      markUnhealthy: () => this.pool.markUnhealthy(key, lease),
      release: () => lease.release()
    }
  }

  /** Only fires on unexpected process exit, not on pool-initiated closes. */
  onExit(
    key: string,
    listener: (exit: AcpConnectionExit) => void
  ): () => void {
    return this.pool.onExit(key, (exit) => listener(exit as AcpConnectionExit))
  }

  /** Key-level failures only. Turn-specific failures use the owning lease. */
  markUnhealthy(key: string): void {
    this.pool.markUnhealthy(key)
  }

  /**
   * Activity dormancy: close the pooled connection hosting
   * this unit's ACP session — but only when no turn still leases it, so live
   * sibling sessions on the same agent process are never released with it.
   * Session bindings survive the close; the next turn resumes natively or
   * falls back to portable through the session coordinator.
   */
  releaseForUnit(unitId: string): void {
    this.pool.releaseForUnit(unitId)
  }

  retireIdlePrefix(prefix: string, keep: string): Promise<void> {
    return this.pool.retireIdlePrefix(prefix, keep)
  }

  async dispose(): Promise<void> {
    await this.pool.dispose()
  }
}
