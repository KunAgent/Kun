import type { ToolCallLike } from '../ports/tool-host.js'
import type { ToolDispatchOutcome } from './turn-execution-types.js'

/** A foreground group belongs to exactly one parent slice. Unlike detached jobs,
 * these promises cannot outlive the slice or cause a second wake-up. */
export class UltraInvestigation {
  private readonly cancel = new AbortController()
  private readonly pending = new Set<Promise<void>>()
  private failure: unknown
  private completed = 0
  private requests = 0

  constructor(
    parent: AbortSignal,
    calls: readonly ToolCallLike[],
    dispatch: (call: ToolCallLike, signal: AbortSignal) => Promise<ToolDispatchOutcome>
  ) {
    const signal = AbortSignal.any([parent, this.cancel.signal])
    for (const call of calls) {
      const task = dispatch(call, signal).then(outcome => {
        if (outcome === 'aborted' || outcome === 'goal_stopped' || outcome === 'budget_exhausted') {
          throw new Error(`Ultra investigation stopped: ${outcome}`)
        }
      }).catch(error => {
        // Tool errors have paired results; this is a dispatch/persistence failure.
        if (!signal.aborted) {
          this.failure = error
          this.cancel.abort()
        }
      }).finally(() => {
        this.completed++
        this.pending.delete(task)
      })
      this.pending.add(task)
    }
  }

  get active() { return this.pending.size > 0 }
  get canRead() { return this.active && this.requests < 3 && !this.cancel.signal.aborted }
  beginRead() {
    this.requests++
    return this.completed
  }
  async waitForProgress(previous: number) {
    if (this.completed === previous && this.active) await Promise.race(this.pending)
    if (this.failure) throw this.failure
  }
  async join(cancel = false) {
    if (cancel) this.cancel.abort()
    await Promise.all(this.pending)
    if (!cancel && this.failure) throw this.failure
  }
}
