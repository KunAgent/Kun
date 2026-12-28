import { afterEach, describe, expect, it, vi } from 'vitest'
import { WorkflowScheduler } from './workflow-scheduler'
import { deferred } from './workflow-test-deferred'

describe('WorkflowScheduler', () => {
  afterEach(() => { vi.useRealTimers() })

  it('starts once, ticks immediately and stops ownership of the timer', async () => {
    vi.useFakeTimers()
    const tick = vi.fn(async () => undefined)
    const scheduler = new WorkflowScheduler({ intervalMs: 100, tick, onError: vi.fn() })
    scheduler.start()
    scheduler.start()
    await Promise.resolve()
    expect(tick).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(200)
    expect(tick).toHaveBeenCalledTimes(3)
    scheduler.stop()
    await vi.advanceTimersByTimeAsync(200)
    expect(tick).toHaveBeenCalledTimes(3)
    expect(scheduler.isStarted()).toBe(false)
  })

  it('skips overlapping polls and recovers on the next interval after a rejected read', async () => {
    vi.useFakeTimers()
    const pending = deferred()
    const failure = new Error('manager timeout')
    const tick = vi.fn(async () => undefined)
      .mockImplementationOnce(async () => { await pending.promise; throw failure })
    const onError = vi.fn()
    const scheduler = new WorkflowScheduler({ intervalMs: 100, tick, onError })
    scheduler.start()
    await vi.advanceTimersByTimeAsync(250)
    expect(tick).toHaveBeenCalledOnce()
    pending.resolve()
    await vi.advanceTimersByTimeAsync(50)
    expect(onError).toHaveBeenCalledWith(failure)
    expect(tick).toHaveBeenCalledTimes(2)
    scheduler.stop()
  })
})
