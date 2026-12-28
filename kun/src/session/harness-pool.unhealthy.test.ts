import { afterEach, describe, expect, it, vi } from 'vitest'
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
  afterEach(() => { vi.useRealTimers() })

  it('ignores released and foreign lease reports, including after replacement', async () => {
    const pool = new HarnessAgentPool<PooledAgent>()
    const original = agent()
    const old = await pool.acquire('a', async () => original)
    pool.markUnhealthy('a', old)
    const current = agent()
    const valid = await pool.acquire('a', async () => current)
    const foreign = await pool.acquire('b', async () => agent())
    pool.markUnhealthy('a', old)
    pool.markUnhealthy('a', foreign)
    old.release()
    old.release()
    valid.release()
    pool.markUnhealthy('a', valid)
    const next = await pool.acquire('a', async () => agent())
    expect(next.agent).toBe(current)
    expect(current.close).not.toHaveBeenCalled()
    expect(original.close).toHaveBeenCalledOnce()
    next.release()
    foreign.release()
    await pool.dispose()
  })

  it('expires quarantine without killing a healthy sibling or letting late releases evict the replacement', async () => {
    vi.useFakeTimers()
    const pool = new HarnessAgentPool<PooledAgent>({ drainTimeoutMs: 100 })
    const original = agent()
    const stuck = await pool.acquire('a', async () => original)
    const sibling = await pool.acquire('a', async () => original)
    pool.markUnhealthy('a', stuck)
    await vi.advanceTimersByTimeAsync(99)
    pool.markUnhealthy('a', stuck)
    await expect(pool.acquire('a', async () => agent())).rejects.toThrow('draining')
    await vi.advanceTimersByTimeAsync(1)
    const replacement = agent()
    const fresh = await pool.acquire('a', async () => replacement)
    expect(original.close).not.toHaveBeenCalled()
    pool.markUnhealthy('a', stuck)
    sibling.release()
    expect(original.close).toHaveBeenCalledOnce()
    stuck.release()
    expect(replacement.close).not.toHaveBeenCalled()
    const shared = await pool.acquire('a', async () => agent())
    expect(shared.agent).toBe(replacement)
    fresh.release()
    shared.release()
    await pool.dispose()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('routes a draining process exit only to its own listeners and never closes its replacement', async () => {
    vi.useFakeTimers()
    const pool = new HarnessAgentPool<PooledAgent>({ drainTimeoutMs: 10 })
    const original = agent()
    let exit!: Parameters<PooledAgent['onExit']>[0]
    original.onExit = (listener) => { exit = listener }
    const first = await pool.acquire('a', async () => original)
    const sibling = await pool.acquire('a', async () => original)
    const oldExit = vi.fn()
    pool.onExit('a', oldExit)
    pool.markUnhealthy('a')
    await vi.advanceTimersByTimeAsync(10)
    const replacement = agent()
    const fresh = await pool.acquire('a', async () => replacement)
    const newExit = vi.fn()
    pool.onExit('a', newExit)
    exit({ code: 1, signal: null })
    first.release()
    sibling.release()
    expect(oldExit).toHaveBeenCalledOnce()
    expect(newExit).not.toHaveBeenCalled()
    expect(replacement.close).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
    fresh.release()
    await pool.dispose()
    expect(replacement.close).toHaveBeenCalledOnce()
  })

  it('does not infer that the last remaining sibling is unhealthy on a repeated key-only report', async () => {
    const pool = new HarnessAgentPool<PooledAgent>()
    const original = agent()
    const first = await pool.acquire('a', async () => original)
    const second = await pool.acquire('a', async () => original)
    pool.markUnhealthy('a')
    first.release()
    pool.markUnhealthy('a')
    expect(original.close).not.toHaveBeenCalled()
    second.release()
    expect(original.close).toHaveBeenCalledOnce()
    await pool.dispose()
  })

  it('bounds the whole idle retirement and disposal batches despite stalled and throwing closes', async () => {
    vi.useFakeTimers()
    const pool = new HarnessAgentPool<PooledAgent>({ closeTimeoutMs: 25 })
    const stalled = () => new Promise<void>(() => {})
    const agents = Array.from({ length: 5 }, () => agent())
    for (const [i, current] of agents.entries()) {
      current.close.mockImplementation(stalled)
      const lease = await pool.acquire(`key:${i}`, async () => current)
      if (i < 4) lease.release()
    }
    agents[1].close.mockImplementation(() => { throw new Error('close failed') })
    const retired = pool.retireIdlePrefix('key:', 'key:3')
    expect(agents.map(({ close }) => close.mock.calls.length)).toEqual([1, 1, 1, 0, 0])
    await vi.advanceTimersByTimeAsync(25)
    await retired
    const disposed = pool.dispose()
    expect(agents.map(({ close }) => close.mock.calls.length)).toEqual([1, 1, 1, 1, 1])
    await vi.advanceTimersByTimeAsync(25)
    await disposed
    expect(vi.getTimerCount()).toBe(0)
  })

  it('does not publish a connection whose exit registration failed', async () => {
    const pool = new HarnessAgentPool<PooledAgent>()
    const broken = agent()
    broken.onExit = () => { throw new Error('registration failed') }
    await expect(pool.acquire('a', async () => broken)).rejects.toThrow('registration failed')
    expect(broken.close).toHaveBeenCalledOnce()
    const next = await pool.acquire('a', async () => agent())
    expect(next.agent).not.toBe(broken)
    next.release()
    await pool.dispose()
  })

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
