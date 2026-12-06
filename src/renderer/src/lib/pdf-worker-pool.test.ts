import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  acquireSharedPdfWorker,
  disposeIdlePdfWorker,
  hasActivePdfWorker,
  PDF_WORKER_IDLE_DESTROY_MS
} from './pdf-worker-pool'

class FakePdfWorker {
  destroyed = false
  destroy = vi.fn(() => {
    this.destroyed = true
  })
}

describe('pdf-worker-pool', () => {
  afterEach(() => {
    disposeIdlePdfWorker()
    vi.useRealTimers()
  })

  it('reuses one worker across concurrent leases and destroys it after idle timeout', () => {
    vi.useFakeTimers()
    const created: FakePdfWorker[] = []
    class TrackedWorker extends FakePdfWorker {
      constructor() {
        super()
        created.push(this)
      }
    }

    const first = acquireSharedPdfWorker(TrackedWorker as never)
    const second = acquireSharedPdfWorker(TrackedWorker as never)
    expect(created).toHaveLength(1)
    expect(first.worker).toBe(second.worker)
    expect(hasActivePdfWorker()).toBe(true)

    first.release()
    vi.advanceTimersByTime(PDF_WORKER_IDLE_DESTROY_MS + 100)
    expect(created[0].destroy).not.toHaveBeenCalled()

    second.release()
    vi.advanceTimersByTime(PDF_WORKER_IDLE_DESTROY_MS - 1)
    expect(created[0].destroy).not.toHaveBeenCalled()

    vi.advanceTimersByTime(1)
    expect(created[0].destroy).toHaveBeenCalledOnce()
    expect(hasActivePdfWorker()).toBe(false)

    const third = acquireSharedPdfWorker(TrackedWorker as never)
    expect(created).toHaveLength(2)
    third.release()
    disposeIdlePdfWorker()
    expect(created[1].destroy).toHaveBeenCalledOnce()
  })
})
