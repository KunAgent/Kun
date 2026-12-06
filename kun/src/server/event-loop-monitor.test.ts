import { afterEach, describe, expect, it, vi } from 'vitest'
import { dispatchRequest } from './http-server.js'
import { Router } from './router.js'
import {
  beginRequestSample, endRequestSample, noteSynchronousDispatch, requestStallSummary
} from './event-loop-request-samples.js'
import {
  resolveEventLoopHardStallThresholdMs,
  resolveEventLoopStallThresholdMs,
  startEventLoopMonitor
} from './event-loop-monitor.js'

describe('startEventLoopMonitor', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('logs a stall when a heartbeat is serviced far later than scheduled', () => {
    vi.useFakeTimers()
    let clock = 0
    const logs: string[] = []
    const handle = startEventLoopMonitor({
      intervalMs: 1_000,
      stallThresholdMs: 2_000,
      now: () => clock,
      log: (line) => logs.push(line)
    })

    // Healthy tick: the wall clock advanced exactly one interval → no stall.
    clock = 1_000
    vi.advanceTimersByTime(1_000)
    expect(logs).toHaveLength(0)

    // The loop was blocked: the heartbeat is serviced 6s after the previous one,
    // i.e. ~5s later than its 1s schedule.
    clock = 7_000
    vi.advanceTimersByTime(1_000)
    expect(logs).toHaveLength(1)
    expect(logs[0]).toMatch(/event loop stalled for ~5000ms/)

    handle.stop()
  })

  it('does not log sub-threshold jitter', () => {
    vi.useFakeTimers()
    let clock = 0
    const logs: string[] = []
    const handle = startEventLoopMonitor({
      intervalMs: 1_000,
      stallThresholdMs: 2_000,
      now: () => clock,
      log: (line) => logs.push(line)
    })

    // 1.5s gap → 500ms drift, below the 2s threshold.
    clock = 1_500
    vi.advanceTimersByTime(1_000)
    expect(logs).toHaveLength(0)

    handle.stop()
  })

  it('stops emitting after stop()', () => {
    vi.useFakeTimers()
    let clock = 0
    const logs: string[] = []
    const handle = startEventLoopMonitor({
      intervalMs: 1_000,
      stallThresholdMs: 2_000,
      now: () => clock,
      log: (line) => logs.push(line)
    })
    handle.stop()

    clock = 10_000
    vi.advanceTimersByTime(2_000)
    expect(logs).toHaveLength(0)
  })

  it('classifies a long stall as hard and appends non-sensitive context', () => {
    vi.useFakeTimers()
    let clock = 0
    const logs: string[] = []
    const handle = startEventLoopMonitor({
      intervalMs: 1_000,
      stallThresholdMs: 2_000,
      hardStallThresholdMs: 60_000,
      now: () => clock,
      log: (line) => logs.push(line),
      context: () => ['instance i-1', 'build abc123']
    })

    clock = 900_000
    vi.advanceTimersByTime(1_000)
    expect(logs).toHaveLength(1)
    expect(logs[0]).toMatch(/event loop stalled for ~899000ms/)
    expect(logs[0]).toContain('stall=hard')
    expect(logs[0]).toContain('instance i-1')
    expect(logs[0]).toContain('build abc123')

    handle.stop()
  })

  it('reports measured CPU and loop time without guessing why the timer was late', () => {
    vi.useFakeTimers()
    let clock = 0
    const logs: string[] = []
    const handle = startEventLoopMonitor({
      intervalMs: 1_000,
      stallThresholdMs: 2_000,
      hardStallThresholdMs: 60_000,
      now: () => clock,
      log: (line) => logs.push(line)
    })

    clock = 7_000
    vi.advanceTimersByTime(1_000)
    expect(logs).toHaveLength(1)
    expect(logs[0]).toContain('stall=delay')
    expect(logs[0]).toContain('window=7000ms')
    expect(logs[0]).toMatch(/(thread|process) CPU=\d+ms/)
    expect(logs[0]).toMatch(/loop active=\d+ms/)
    expect(logs[0]).toMatch(/rss=\d+MiB/)

    handle.stop()
  })

  it('reports a pending route template without credentials, query or path values and drops failed requests', async () => {
    const router = new Router()
    let fail!: (error: Error) => void
    router.add('GET', '/threads/:id/*tail', () => new Promise<Response>((_, reject) => { fail = reject }))
    const pending = dispatchRequest(router, new Request('http://local/threads/private/secret?token=hidden', {
      headers: { authorization: 'Bearer credential' }
    }))
    const summary = requestStallSummary(Infinity).join(' ')
    fail(new Error('fixture'))
    await expect(pending).rejects.toThrow('fixture')
    expect(summary).toBe('pending routes GET /threads/:id/*tail')
    expect(requestStallSummary(Infinity)).toEqual([])
  })

  it('bounds pending routes and attributes only recent synchronous work', () => {
    const samples = Array.from({ length: 100 }, (_, index) => beginRequestSample('POST', `/route${index}`, 0))
    try {
      noteSynchronousDispatch(samples[0], 1_100)
      noteSynchronousDispatch(samples[1], 850)
      const fields = requestStallSummary(1_000)
      expect(fields[0]).toBe('sync dispatch POST /route0 1100ms')
      expect(fields[1].split(', ')).toHaveLength(4)
      expect(requestStallSummary(1_101)).toHaveLength(1)
    } finally {
      samples.forEach(endRequestSample)
    }
  })

  it('isolates diagnostic sink failures from the running service', () => {
    vi.useFakeTimers()
    let clock = 0
    const handle = startEventLoopMonitor({
      now: () => clock,
      log: () => { throw new Error('log unavailable') }
    })
    clock = 8_000
    expect(() => vi.advanceTimersByTime(1_000)).not.toThrow()
    handle.stop()
  })
})

describe('resolveEventLoopStallThresholdMs', () => {
  it('defaults to 2000ms', () => {
    expect(resolveEventLoopStallThresholdMs({})).toBe(2_000)
  })

  it('honors a positive override', () => {
    expect(resolveEventLoopStallThresholdMs({ KUN_EVENT_LOOP_STALL_LOG_MS: '5000' })).toBe(5_000)
  })

  it('ignores garbage and non-positive overrides', () => {
    expect(resolveEventLoopStallThresholdMs({ KUN_EVENT_LOOP_STALL_LOG_MS: 'abc' })).toBe(2_000)
    expect(resolveEventLoopStallThresholdMs({ KUN_EVENT_LOOP_STALL_LOG_MS: '0' })).toBe(2_000)
    expect(resolveEventLoopStallThresholdMs({ KUN_EVENT_LOOP_STALL_LOG_MS: '-5' })).toBe(2_000)
  })
})

describe('resolveEventLoopHardStallThresholdMs', () => {
  it('defaults to 60000ms', () => {
    expect(resolveEventLoopHardStallThresholdMs({})).toBe(60_000)
  })

  it('honors a positive override and ignores garbage', () => {
    expect(resolveEventLoopHardStallThresholdMs({ KUN_EVENT_LOOP_STALL_HARD_MS: '120000' })).toBe(120_000)
    expect(resolveEventLoopHardStallThresholdMs({ KUN_EVENT_LOOP_STALL_HARD_MS: 'abc' })).toBe(60_000)
    expect(resolveEventLoopHardStallThresholdMs({ KUN_EVENT_LOOP_STALL_HARD_MS: '0' })).toBe(60_000)
  })
})
