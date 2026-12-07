import { afterEach, describe, expect, it, vi } from 'vitest'
import { ManagerRemoteSessionStore } from './remote-data-stores.js'

describe('ManagerRemoteSessionStore event watch', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('checks the cheap high-water mark without rescanning an unchanged event log', async () => {
    const store = new ManagerRemoteSessionStore(null as never)
    const highestSeq = vi.spyOn(store, 'highestSeq').mockResolvedValue(42)
    const loadEventPage = vi.spyOn(store, 'loadEventPage').mockResolvedValue({ events: [], hasMore: false, eventBytes: 0 })
    const abort = new AbortController()
    const iterator = store.watchEventsSince('thread_idle', 42, abort.signal)[Symbol.asyncIterator]()
    const pending = iterator.next()

    await vi.waitFor(() => expect(highestSeq).toHaveBeenCalledTimes(1))
    expect(loadEventPage).not.toHaveBeenCalled()
    abort.abort()
    await expect(pending).resolves.toEqual({ done: true, value: undefined })
  })

  it('loads the durable tail via paged iteration when the manager high-water mark advances', async () => {
    const store = new ManagerRemoteSessionStore(null as never)
    vi.spyOn(store, 'highestSeq').mockResolvedValue(43)
    const event = {
      kind: 'heartbeat' as const,
      threadId: 'thread_live',
      seq: 43,
      timestamp: '2026-08-28T00:00:00.000Z'
    }
    const loadEventPage = vi.spyOn(store, 'loadEventPage').mockResolvedValue({
      events: [event],
      hasMore: false,
      eventBytes: 64
    })
    const abort = new AbortController()
    const iterator = store.watchEventsSince('thread_live', 42, abort.signal)[Symbol.asyncIterator]()

    await expect(iterator.next()).resolves.toEqual({ done: false, value: event })
    expect(loadEventPage).toHaveBeenCalledWith('thread_live', expect.objectContaining({ sinceSeq: 42 }))
    abort.abort()
    await iterator.return?.()
  })

  it('backs idle high-water probes off and resets the interval on new events', async () => {
    vi.useFakeTimers()
    const store = new ManagerRemoteSessionStore(null as never)
    const highestSeq = vi.spyOn(store, 'highestSeq')
      .mockResolvedValueOnce(42)
      .mockResolvedValueOnce(42)
      .mockResolvedValue(43)
    vi.spyOn(store, 'loadEventPage').mockResolvedValue({ events: [], hasMore: false, eventBytes: 0 })
    const abort = new AbortController()
    const iterator = store.watchEventsSince('thread_idle_backoff', 42, abort.signal)[Symbol.asyncIterator]()
    const pending = iterator.next()

    // 0ms, then 250ms and 500ms later: two idle ticks double the interval.
    await vi.advanceTimersByTimeAsync(750)
    expect(highestSeq).toHaveBeenCalledTimes(3)

    // The third probe observed a new high-water mark, so the next probe is
    // back on the fast interval instead of the backed-off one.
    await vi.advanceTimersByTimeAsync(250)
    expect(highestSeq).toHaveBeenCalledTimes(4)

    abort.abort()
    await expect(pending).resolves.toEqual({ done: true, value: undefined })
  })

  it('skips redundant manager page loads when a live cursor getter already observed the local event', async () => {
    const store = new ManagerRemoteSessionStore(null as never)
    let localSeq = 42
    const highestSeq = vi.spyOn(store, 'highestSeq').mockResolvedValue(45)
    const loadEventPage = vi.spyOn(store, 'loadEventPage').mockResolvedValue({ events: [], hasMore: false, eventBytes: 0 })
    localSeq = 45
    const abort = new AbortController()
    const iterator = store.watchEventsSince('thread_local', () => localSeq, abort.signal)[Symbol.asyncIterator]()
    const pending = iterator.next()

    await vi.waitFor(() => expect(highestSeq).toHaveBeenCalledTimes(1))
    expect(loadEventPage).not.toHaveBeenCalled()
    abort.abort()
    await expect(pending).resolves.toEqual({ done: true, value: undefined })
  })
})
