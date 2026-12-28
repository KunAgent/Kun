import type { UsageSnapshot } from '../contracts/usage.js'
import { diffUsage } from '../domain/usage.js'
import { formatBytes, formatOptionalMs, percentile } from './replay-benchmark-quality.js'
import type { ObservedReplayEvent, ReplayReport } from './replay-benchmark-runner.js'

/** One ordered pass over the suite. Hold one usage snapshot, never old events. */
export class ReplaySession {
  threadId?: string
  seq = 0
  failed = false
  private previous?: UsageSnapshot

  rebaseUsage(records: ObservedReplayEvent[]): void {
    // The runtime publishes cumulative counters per thread. Within this step
    // every sample must be relative to the SAME preceding step boundary.
    let latest = this.previous
    for (const record of records) {
      const { event } = record
      this.seq = Math.max(this.seq, event.seq)
      if (event.kind !== 'usage') continue
      const { usage } = event
      if (latest && (usage.promptTokens < latest.promptTokens || usage.completionTokens < latest.completionTokens ||
          usage.totalTokens < latest.totalTokens || (usage.cacheHitTokens ?? 0) < (latest.cacheHitTokens ?? 0) ||
          (usage.cacheMissTokens ?? 0) < (latest.cacheMissTokens ?? 0))) throw new Error('session usage counters reset')
      latest = usage
      if (this.previous) {
        const delta = diffUsage(usage, this.previous)
        // diffUsage omits unchanged amounts and clamps resets. A flat USD
        // balance means free only with an explicit zero for this response.
        if (usage.costUsd === undefined || usage.costUsd < (this.previous.costUsd ?? 0)) delete delta.costUsd
        else if (usage.costUsd === this.previous.costUsd && usage.reportedCost?.USD === 0) delta.costUsd = 0
        record.event = { ...event, usage: { ...delta, lastRequestCacheHitRate: usage.lastRequestCacheHitRate } }
      }
    }
    this.previous = latest
  }
}

// A pass has its own history. Do not mix the beginning of a fresh thread
// into the tail of another one, or count skipped steps as fast responses.
export function formatSessionWindows(report: ReplayReport): string[] {
  if (!report.suite.sameThread) return []
  const lines: string[] = []
  const size = Math.ceil(report.suite.taskCount / 4)
  for (let pass = 1; pass <= report.suite.repeat; pass++) {
    const steps = report.runs.filter(run => run.iteration === pass)
    for (let i = 0; i < steps.length; i += size) {
      const group = steps.slice(i, i + size)
      const label = `Session ${pass}, steps ${i + 1}–${i + group.length}`
      if (group.some(run => run.status !== 'passed')) {
        lines.push(`${label}: incomplete`)
        continue
      }
      const median = (key: 'rssBytes' | 'heapUsedBytes' | 'ttftMs' | 'totalMs') => {
        const values = group.flatMap(run => run.metrics[key] ?? [])
        return values.length === group.length ? percentile(values, 0.5) : null
      }
      const memory = (n: number | null) => n === null ? 'n/a' : formatBytes(n)
      lines.push(`${label} p50: TTFT ${formatOptionalMs(median('ttftMs'))}, total ${formatOptionalMs(median('totalMs'))}, ` +
        `RSS ${memory(median('rssBytes'))}, heap used ${memory(median('heapUsedBytes'))}`)
    }
  }
  return lines
}
