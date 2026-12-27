/** One budget for setup, prompt and all steering follow-ups. Do not race durable
 * writes or finalization: a detached writer could modify a subsequent turn. */
export class SessionTurnDeadline {
  private readonly timeout = new AbortController()
  private readonly timer: ReturnType<typeof setTimeout>
  readonly signal: AbortSignal
  forced = false

  constructor(parent: AbortSignal, remainingMs: number, private readonly graceMs: number) {
    this.signal = AbortSignal.any([parent, this.timeout.signal])
    const expire = () => {
      if (!this.signal.aborted) this.timeout.abort(new Error('delegated turn exceeded wall time'))
    }
    this.timer = setTimeout(expire, Math.max(0, remainingMs))
    this.timer.unref?.()
    if (remainingMs <= 0) expire()
  }

  get expired(): boolean { return this.timeout.signal.aborted }

  stop(): void { clearTimeout(this.timer) }

  /** Race only the current transport operation. Observe late rejections and
   * detach a late setup result; never let it dispatch or commit a turn. */
  wait<T>(work: Promise<T>, onLate?: (value: T) => void): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      let grace: ReturnType<typeof setTimeout> | undefined
      let abandoned = false
      const abort = () => {
        grace = setTimeout(() => {
          abandoned = this.forced = true
          reject(this.signal.reason)
        }, this.graceMs)
        grace.unref?.()
      }
      if (this.signal.aborted) abort()
      else this.signal.addEventListener('abort', abort, { once: true })
      const cleanup = () => {
        clearTimeout(grace)
        this.signal.removeEventListener('abort', abort)
      }
      void work.then((value) => {
        cleanup()
        if (abandoned) {
          try { onLate?.(value) } catch { /* already quarantined */ }
        } else resolve(value)
      }, (error) => {
        cleanup()
        reject(error)
      })
    })
  }
}
