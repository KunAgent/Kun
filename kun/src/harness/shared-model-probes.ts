import { raceProbeAbort } from './probe-abort.js'

type Lookup<T> = {
  controller: AbortController
  task: Promise<T>
  waiters: number
  variant?: string
}

/** Coalesce only metadata reads. A picker disconnect must not cancel another
 * consumer's lookup, and a late result cannot write through a newer refresh. */
export class SharedModelProbes<T> {
  private readonly pending = new Map<string, Lookup<T>>()

  clear(): void {
    this.pending.clear()
  }

  async run(
    key: string,
    signal: AbortSignal | undefined,
    start: (shared: AbortSignal, current: () => boolean) => Promise<T>,
    options: { refresh?: boolean; variant?: string } = {}
  ): Promise<T> {
    signal?.throwIfAborted()
    let lookup = this.pending.get(key)
    if (!lookup || options.refresh || lookup.variant !== options.variant) {
      const controller = new AbortController()
      const current = () => this.pending.get(key)?.controller === controller
      const task = Promise.resolve().then(() => {
        controller.signal.throwIfAborted()
        return start(controller.signal, current)
      }).finally(() => { if (current()) this.pending.delete(key) })
      lookup = { controller, task, waiters: 0, variant: options.variant }
      this.pending.set(key, lookup)
    }
    const active = lookup
    active.waiters++
    try {
      return await raceProbeAbort(active.task, signal)
    } finally {
      if (--active.waiters === 0 && signal?.aborted) {
        if (this.pending.get(key) === active) this.pending.delete(key)
        active.controller.abort()
      }
    }
  }
}
