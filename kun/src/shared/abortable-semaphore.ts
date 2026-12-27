type Waiter = {
  signal: AbortSignal
  onAbort: () => void
  resolve: (release: () => void) => void
  reject: (error: Error) => void
}

/** FIFO admission. Aborting a holder does not release a slot: the work may
 * still be stopping a process and must release it only after it has settled. */
export class AbortableSemaphore {
  private active = 0
  private readonly waiters = new Set<Waiter>()

  constructor(
    private readonly capacity: number,
    private readonly name: string,
    private readonly onIdle?: () => void
  ) {
    if (!Number.isSafeInteger(capacity) || capacity < 1) throw new RangeError('Invalid semaphore capacity')
  }

  acquire(signal: AbortSignal): Promise<() => void> {
    const aborted = () => new Error(`${this.name} aborted while queued`)
    if (signal.aborted) {
      this.notifyIdle()
      return Promise.reject(aborted())
    }
    if (this.active < this.capacity) {
      this.active++
      return Promise.resolve(this.releaseOnce())
    }
    return new Promise((resolve, reject) => {
      const waiter: Waiter = {
        signal, resolve, reject,
        onAbort: () => {
          this.waiters.delete(waiter)
          reject(aborted())
        }
      }
      this.waiters.add(waiter)
      signal.addEventListener('abort', waiter.onAbort, { once: true })
    })
  }

  async run<T>(signal: AbortSignal, work: () => Promise<T>): Promise<T> {
    const release = await this.acquire(signal)
    try {
      signal.throwIfAborted()
      return await work()
    } finally {
      release()
    }
  }

  snapshot(): { active: number; waiting: number; capacity: number } {
    return { active: this.active, waiting: this.waiters.size, capacity: this.capacity }
  }

  private releaseOnce(): () => void {
    let released = false
    return () => {
      if (released) return
      released = true
      for (const waiter of this.waiters) {
        this.waiters.delete(waiter)
        waiter.signal.removeEventListener('abort', waiter.onAbort)
        if (waiter.signal.aborted) {
          waiter.reject(new Error(`${this.name} aborted while queued`))
          continue
        }
        // Hand off directly so a later arrival cannot jump the queue.
        waiter.resolve(this.releaseOnce())
        return
      }
      this.active--
      this.notifyIdle()
    }
  }

  private notifyIdle(): void {
    if (this.active === 0 && this.waiters.size === 0) this.onIdle?.()
  }
}
