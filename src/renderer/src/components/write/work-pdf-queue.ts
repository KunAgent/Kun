/** A viewer-local queue. Defer dispatch until all page effects in this commit
 * have registered, so DOM order never gives overscan priority over the target. */
export function workPdfQueue() {
  type Job = { page: number; run: () => Promise<void> }
  const waiting = new Set<Job>()
  let target = 1
  let running = 0
  const drain = (): void => {
    while (running < 2 && waiting.size) {
      const job = [...waiting].sort((a, b) => Math.abs(a.page - target) - Math.abs(b.page - target))[0]
      waiting.delete(job)
      running++
      void job.run().catch(() => undefined).finally(() => { running--; drain() })
    }
  }
  return {
    prioritize(page: number) { target = page },
    enqueue(page: number, run: Job['run']) {
      const job = { page, run }
      waiting.add(job)
      queueMicrotask(drain)
      return () => { waiting.delete(job) }
    }
  }
}
