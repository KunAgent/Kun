import { describe, expect, it, vi } from 'vitest'
import { VerificationQueue, acquireVerificationSlot, withVerificationSlot } from './verification-queue.js'

vi.mock('./verification-memory.js', () => ({ verificationMemoryPressure: async () => false }))

describe('runtime verification budget', () => {
  it('serializes a burst in FIFO order, skipping queued cancellations without leaking slots', async () => {
    const controllers = Array.from({ length: 12 }, () => new AbortController())
    const started: number[] = []
    let active = 0
    let peak = 0
    const finish = await acquireVerificationSlot(new AbortController().signal)
    const jobs = controllers.map(({ signal }, i) => withVerificationSlot(signal, async () => {
      started.push(i)
      peak = Math.max(++active, peak)
      await new Promise(resolve => setImmediate(resolve))
      active--
      if (i === 3) throw new Error('test failed')
    }))
    const results = Promise.allSettled(jobs)
    controllers[0]!.abort()
    controllers[6]!.abort()
    expect(started).toEqual([])
    finish()
    finish()
    expect((await results).filter(result => result.status === 'rejected')).toHaveLength(3)
    expect(peak).toBe(1)
    expect(started).toEqual([1, 2, 3, 4, 5, 7, 8, 9, 10, 11])
  })

  it('checks cancellation again at handoff and after progress, then admits the next job', async () => {
    const signal = new AbortController().signal
    const release = await acquireVerificationSlot(signal)
    const work = vi.fn(async () => {})
    const first = new AbortController()
    const second = new AbortController()
    const skipped = withVerificationSlot(first.signal, work)
    const cancelled = withVerificationSlot(second.signal, work, p => { if (p.status === 'running') second.abort() })
    const failure = withVerificationSlot(signal, work, p => { if (p.status === 'running') throw new Error('closed') })
    const next = withVerificationSlot(signal, async () => 'done')
    release()
    first.abort()
    await expect(skipped).rejects.toThrow()
    await expect(cancelled).rejects.toThrow()
    await expect(failure).rejects.toThrow('closed')
    expect(work).not.toHaveBeenCalled()
    expect(await next).toBe('done')
  })
})

describe('verification queue feedback', () => {
  it('reports pressure once and resumes without polling from other callers', async () => {
    const probe = vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(true).mockResolvedValue(false)
    const pause = vi.fn(async () => {})
    const queue = new VerificationQueue(probe, pause)
    const report = vi.fn()
    const release = await queue.acquire(new AbortController().signal, report)
    expect(pause).toHaveBeenCalledTimes(2)
    expect(report.mock.calls.map(([p]) => p.status)).toEqual(['queued', 'running'])
    expect(report.mock.calls[0]![0]).toMatchObject({ queue_position: 1, queue_reason: 'memory' })
    release()
  })

  it('renumbers after cancellations without resetting wait time and interrupts memory sleep', async () => {
    const probe = vi.fn().mockResolvedValueOnce(true).mockResolvedValue(false)
    const queue = new VerificationQueue(probe)
    const head = new AbortController()
    const middle = new AbortController()
    const report = vi.fn()
    const waiting = vi.fn()
    const first = queue.acquire(head.signal, waiting)
    await vi.waitFor(() => expect(waiting).toHaveBeenCalled())
    const second = queue.acquire(middle.signal)
    const last = queue.acquire(new AbortController().signal, report)
    middle.abort()
    await expect(second).rejects.toThrow()
    expect(probe).toHaveBeenCalledTimes(1)
    head.abort()
    await expect(first).rejects.toThrow()
    const release = await last
    const updates = report.mock.calls.map(([p]) => p)
    expect(updates.map(p => p.queue_position)).toEqual([3, 2, 1, undefined])
    expect(new Set(updates.slice(0, 3).map(p => p.queued_at)).size).toBe(1)
    expect(updates.at(-1).status).toBe('running')
    release()
  })
})
