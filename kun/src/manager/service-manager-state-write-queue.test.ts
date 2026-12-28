import { describe, expect, it, vi } from 'vitest'
import {
  ManagerStateWriteQueue
} from './service-manager-state-write-queue.js'
import type { ServiceManagerStateSnapshot } from './service-manager-state-snapshot.js'

function snapshot(): ServiceManagerStateSnapshot {
  return {
    version: 5,
    slots: [],
    leases: [],
    pendingExpiredLeases: [],
    threadLeaseFenceHighWater: {},
    resourceLeases: [],
    resourceFenceHighWater: {},
    hostLiveness: {
      suspendedAtMs: null,
      lastReconcileAtMs: null,
      lastReportObservedAtMs: null,
      lastReportSourceId: null,
      lastReportPhase: null,
      sequences: {}
    }
  }
}

describe('ManagerStateWriteQueue', () => {
  it('does not retain timed-out renewal waiters, or acknowledge a durable barrier early', async () => {
    vi.useFakeTimers()
    try {
      let release!: () => void
      const queue = new ManagerStateWriteQueue('unused', {
        writer: () => new Promise<void>(resolve => { release = resolve })
      })
      queue.enqueue(snapshot())
      const strict = vi.fn()
      const barrier = queue.flush().then(strict)
      const waitForExpiry = queue.flushForRenewal(1000).then(strict)
      const deferred = Array.from({ length: 256 }, () => queue.flushForRenewal(30_000))
      await vi.advanceTimersByTimeAsync(26)
      await Promise.all(deferred)
      expect(strict).not.toHaveBeenCalled()
      expect(queue.stats().durableLag).toBe(1)
      expect(queue['waiters'].size).toBe(2)
      release()
      await Promise.all([barrier, waitForExpiry])
      expect(strict).toHaveBeenCalledTimes(2)
      expect(queue['waiters'].size).toBe(0)
      expect(vi.getTimerCount()).toBe(0)
    } finally { vi.useRealTimers() }
  })

  it('builds snapshots lazily and clears an early renewal timer immediately', async () => {
    vi.useFakeTimers()
    try {
      let notify!: () => void
      const state = { onMutation: (fn: () => void) => { notify = fn }, durableSnapshot: vi.fn(snapshot) }
      const queue = new ManagerStateWriteQueue('unused', { writer: async () => {} })
      queue.observe(state)
      for (let i = 0; i < 100; i++) notify()
      await queue.flushForRenewal(30_000)
      expect(state.durableSnapshot).toHaveBeenCalledTimes(2)
      expect(queue.stats().durableLag).toBe(0)
      expect(vi.getTimerCount()).toBe(0)
    } finally { vi.useRealTimers() }
  })

  it('coalesces a burst into at most two durable writes', async () => {
    let releaseFirst!: () => void
    let calls = 0
    const written: ServiceManagerStateSnapshot[] = []
    const writer = vi.fn((_path: string, snapshot: ServiceManagerStateSnapshot) => {
      calls += 1
      written.push(snapshot)
      if (calls === 1) {
        return new Promise<void>((resolve) => { releaseFirst = resolve })
      }
      return Promise.resolve()
    })
    const queue = new ManagerStateWriteQueue('unused.json', { writer })
    const snapshots = Array.from({ length: 20 }, () => snapshot())

    for (const next of snapshots) queue.enqueue(next)
    // The first write is blocked; the other 19 enqueues have coalesced.
    releaseFirst()
    await queue.flush()

    expect(calls).toBeLessThanOrEqual(2)
    expect(written[written.length - 1]).toBe(snapshots[19])
    expect(queue.stats().durableWrites).toBe(calls)
    expect(queue.stats().durableLag).toBe(0)
  })

  it('does not advance durable tracking until the write completes', async () => {
    let release!: () => void
    const writer = vi.fn(() =>
      new Promise<void>((resolve) => { release = resolve })
    )
    const queue = new ManagerStateWriteQueue('unused.json', { writer })
    const before = queue.lastDurableFlushAt

    queue.enqueue(snapshot())

    expect(queue.stats().durableLag).toBe(1)
    expect(queue.lastDurableFlushAt).toBe(before)

    release()
    await queue.flush()

    expect(queue.stats().durableLag).toBe(0)
    expect(queue.lastDurableFlushAt).toBeGreaterThanOrEqual(before)
  })

  it('retries a recoverable failure and clears degraded on success', async () => {
    let calls = 0
    const onPermanentFailure = vi.fn()
    const writer = vi.fn(() => {
      calls += 1
      if (calls === 1) return Promise.reject(new Error('EACCES: permission denied'))
      return Promise.resolve()
    })
    const queue = new ManagerStateWriteQueue('unused.json', {
      writer,
      retry: { attempts: 3, baseDelayMs: 1 },
      onPermanentFailure
    })

    queue.enqueue(snapshot())
    await queue.flush()

    expect(calls).toBe(2)
    expect(queue.degraded).toBe(false)
    expect(queue.failed).toBeUndefined()
    expect(queue.stats().durableWrites).toBe(1)
    expect(onPermanentFailure).not.toHaveBeenCalled()
  })

  it('keeps the latest revision through a prolonged outage and wakes blocked callers', async () => {
    let full = true
    const written: ServiceManagerStateSnapshot[] = []
    const error = Object.assign(new Error('quota'), { code: 'EDQUOT' })
    const shutdown = vi.fn()
    const queue = new ManagerStateWriteQueue('unused', {
      retry: { attempts: 2, baseDelayMs: 2 },
      onPermanentFailure: shutdown,
      writer: async (_, value) => {
        if (full) throw error
        written.push(value)
      }
    })
    queue.enqueue(snapshot())
    await expect(queue.flush()).rejects.toBe(error)
    for (let i = 0; i < 100; i++) queue.enqueue(snapshot())
    const latest = snapshot()
    queue.enqueue(latest)
    expect(queue.stats()).toMatchObject({ durableLag: 102, pendingDepth: 1, recovering: true })
    full = false
    await vi.waitFor(() => expect(queue.degraded).toBe(false))
    await queue.flush()
    expect(written).toEqual([latest])
    expect(queue.stats().durableLag).toBe(0)
    expect(shutdown).not.toHaveBeenCalled()
    await queue.close()
  })

  it('interrupts retry sleep on close and leaves no writer after releasing ownership', async () => {
    const error = Object.assign(new Error('full'), { code: 'ENOSPC' })
    const writer = vi.fn(async () => { throw error })
    const queue = new ManagerStateWriteQueue('unused', {
      retry: { attempts: 1, baseDelayMs: 5_000 }, writer
    })
    queue.enqueue(snapshot())
    await expect(queue.flush()).rejects.toBe(error)
    await expect(queue.close()).rejects.toBe(error)
    queue.enqueue(snapshot())
    expect(writer).toHaveBeenCalledTimes(2)
  })

  it('enters permanent failure after exhausting retries', async () => {
    const error = Object.assign(new Error('invalid snapshot'), { code: 'INVALID_STATE' })
    const onPermanentFailure = vi.fn()
    const writer = vi.fn(() => Promise.reject(error))
    const queue = new ManagerStateWriteQueue('unused.json', {
      writer,
      retry: { attempts: 3, baseDelayMs: 1 },
      onPermanentFailure
    })

    queue.enqueue(snapshot())
    await expect(queue.flush()).rejects.toBe(error)

    expect(writer).toHaveBeenCalledTimes(3)
    expect(onPermanentFailure).toHaveBeenCalledTimes(1)
    expect(onPermanentFailure).toHaveBeenCalledWith(error)
    expect(queue.failed).toBe(error)
    expect(queue.degraded).toBe(true)

    // Subsequent enqueues are no-ops.
    queue.enqueue(snapshot())
    expect(writer).toHaveBeenCalledTimes(3)
  })
})
