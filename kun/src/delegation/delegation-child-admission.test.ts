import { describe, expect, it } from 'vitest'
import { ChildAdmissionScheduler } from './delegation-child-admission.js'

const input = { signal: new AbortController().signal, parentThreadId: 't', fastContext: false }

describe('interactive child admission', () => {
  it('allows one interactive overtaking per background head without starvation', async () => {
    const scheduler = new ChildAdmissionScheduler(() => 1)
    const release = await scheduler.acquire(input)
    const order: string[] = []
    const submit = async (id: string, background: boolean) => {
      const done = await scheduler.acquire({ ...input, background })
      expect(scheduler.activeCount).toBe(1)
      order.push(id)
      done()
      done()
    }
    const waiting = [submit('bg1', true), submit('bg2', true), submit('fg1', false),
      submit('fg2', false), submit('fg3', false)]
    release()
    await Promise.all(waiting)
    expect(order).toEqual(['fg1', 'bg1', 'fg2', 'bg2', 'fg3'])
    expect(scheduler.activeCount).toBe(0)
  })

  it('prioritizes a waiting foreground retrieval at the global ceiling and cleans up cancelled waiters', async () => {
    const scheduler = new ChildAdmissionScheduler(() => 1)
    const holder = await scheduler.acquire({ ...input, fastContext: true })
    const background = scheduler.acquire({ ...input, background: true })
    const stop = new AbortController()
    const cancelled = scheduler.acquire({ ...input, signal: stop.signal })
    const retrieval = scheduler.acquire({ ...input, fastContext: true, parentThreadId: 'other' })
    stop.abort()
    await expect(cancelled).rejects.toThrow(/aborted/)
    holder()
    const finish = await retrieval
    expect(scheduler.activeCount).toBe(1)
    finish()
    ;(await background)()
    expect(scheduler.activeCount).toBe(0)
  })
})
