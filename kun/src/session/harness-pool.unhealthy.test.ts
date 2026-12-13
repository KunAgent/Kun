import { describe, expect, it, vi } from 'vitest'
import { HarnessAgentPool, type PooledAgent } from './harness-pool.js'

function agent(): PooledAgent & { close: ReturnType<typeof vi.fn> } {
  return {
    closed: false,
    close: vi.fn(async () => undefined),
    onExit: () => undefined,
    sessionThreadIds: () => []
  }
}

describe('HarnessAgentPool unhealthy process handling', () => {
  it('keeps active sibling leases alive and blocks reuse until both release', async () => {
    const pool = new HarnessAgentPool<PooledAgent>({ idleReleaseMs: 60_000 })
    const original = agent()
    const first = await pool.acquire('codex:account', async () => original)
    const sibling = await pool.acquire('codex:account', async () => original)
    pool.markUnhealthy('codex:account')
    expect(original.close).not.toHaveBeenCalled()
    await expect(pool.acquire('codex:account', async () => agent()))
      .rejects.toThrow('draining')
    first.release()
    expect(original.close).not.toHaveBeenCalled()
    sibling.release()
    await vi.waitFor(() => expect(original.close).toHaveBeenCalledTimes(1))
    await pool.dispose()
  })

  it('closes an exclusive unhealthy process immediately', async () => {
    const pool = new HarnessAgentPool<PooledAgent>()
    const original = agent()
    const lease = await pool.acquire('codex:account', async () => original)
    pool.markUnhealthy('codex:account')
    await vi.waitFor(() => expect(original.close).toHaveBeenCalledTimes(1))
    lease.release()
  })

  it('closes once healthy siblings release even while the unhealthy lease is still stuck', async () => {
    const pool = new HarnessAgentPool<PooledAgent>({ idleReleaseMs: 60_000 })
    const original = agent()
    const stuck = await pool.acquire('codex:account', async () => original)
    const sibling = await pool.acquire('codex:account', async () => original)

    pool.markUnhealthy('codex:account', stuck)
    // Duplicate marking of the same stuck lease must not evict the healthy sibling.
    pool.markUnhealthy('codex:account', stuck)
    expect(original.close).not.toHaveBeenCalled()

    sibling.release()
    await vi.waitFor(() => expect(original.close).toHaveBeenCalledTimes(1))
    stuck.release()
    await pool.dispose()
  })

  it('keeps a healthy sibling alive when the unhealthy lease releases first', async () => {
    const pool = new HarnessAgentPool<PooledAgent>({ idleReleaseMs: 60_000 })
    const original = agent()
    const stuck = await pool.acquire('codex:account', async () => original)
    const sibling = await pool.acquire('codex:account', async () => original)

    pool.markUnhealthy('codex:account', stuck)
    stuck.release()
    expect(original.close).not.toHaveBeenCalled()

    sibling.release()
    await vi.waitFor(() => expect(original.close).toHaveBeenCalledTimes(1))
    await pool.dispose()
  })

  it('closes immediately when every active lease is marked unhealthy', async () => {
    const pool = new HarnessAgentPool<PooledAgent>({ idleReleaseMs: 60_000 })
    const original = agent()
    const first = await pool.acquire('codex:account', async () => original)
    const second = await pool.acquire('codex:account', async () => original)

    pool.markUnhealthy('codex:account', first)
    expect(original.close).not.toHaveBeenCalled()
    pool.markUnhealthy('codex:account', second)
    await vi.waitFor(() => expect(original.close).toHaveBeenCalledTimes(1))
    first.release()
    second.release()
    await pool.dispose()
  })

  it('rejects new acquires and closes agents returned after dispose starts', async () => {
    const pool = new HarnessAgentPool<PooledAgent>({ idleReleaseMs: 60_000 })
    const lateAgent = agent()
    let resolveFactory!: (value: PooledAgent) => void
    let startedFactory!: () => void
    const started = new Promise<void>((resolve) => { startedFactory = resolve })
    const pending = pool.acquire('codex:account', () => {
      startedFactory()
      return new Promise<PooledAgent>((resolve) => { resolveFactory = resolve })
    })
    await started

    await pool.dispose()
    await expect(pool.acquire('codex:account', async () => agent())).rejects.toThrow('disposed')

    resolveFactory(lateAgent)
    await expect(pending).rejects.toThrow('disposed')
    expect(lateAgent.close).toHaveBeenCalledTimes(1)
  })
})
