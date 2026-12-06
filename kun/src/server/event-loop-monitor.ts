import { performance } from 'node:perf_hooks'
import { requestStallSummary } from './event-loop-request-samples.js'

export type EventLoopMonitorHandle = { stop: () => void }

export type EventLoopMonitorOptions = {
  /** Heartbeat cadence; the smaller this is, the finer the stall resolution. */
  intervalMs?: number
  /** Log when a heartbeat fires this much later than its scheduled interval. */
  stallThresholdMs?: number
  /** Duration threshold for a hard stall. Duration alone cannot identify its cause. */
  hardStallThresholdMs?: number
  /**
   * Non-sensitive diagnostic context attached to every stall report (for
   * example runtime instance id / build id). Resolved lazily at stall time so
   * the caller can include live counters without keeping stale state.
   */
  context?: () => string[]
  /** Injectable monotonic clock (defaults to performance.now()). */
  now?: () => number
  /** Injectable log sink (defaults to console.warn → captured by the GUI). */
  log?: (line: string) => void
}

const DEFAULT_INTERVAL_MS = 1_000
const DEFAULT_STALL_THRESHOLD_MS = 2_000
const DEFAULT_HARD_STALL_THRESHOLD_MS = 60_000

function cpuSample(): { scope: string; ms: number } {
  try {
    const cpu = process.threadCpuUsage?.()
    if (cpu) return { scope: 'thread', ms: (cpu.user + cpu.system) / 1_000 }
  } catch {
    // Some platforms only expose process totals.
  }
  const cpu = process.cpuUsage()
  return { scope: 'process', ms: (cpu.user + cpu.system) / 1_000 }
}

/** Sample the interval that just stalled. Capturing a stack after the timer
 * resumes would show the monitor itself. CPU and active time include the
 * entire interval, and pending routes are context rather than causal proof.
 */
export function startEventLoopMonitor(options: EventLoopMonitorOptions = {}): EventLoopMonitorHandle {
  const intervalMs = options.intervalMs ?? DEFAULT_INTERVAL_MS
  const stallThresholdMs = options.stallThresholdMs ?? DEFAULT_STALL_THRESHOLD_MS
  const hardStallThresholdMs = options.hardStallThresholdMs ?? DEFAULT_HARD_STALL_THRESHOLD_MS
  const now = options.now ?? (() => performance.now())
  const log = options.log ?? ((line: string) => console.warn(line))

  let last = now()
  let previousCpu = cpuSample()
  let previousLoop = performance.eventLoopUtilization()
  let previousSampleAt = performance.now()
  const timer = setInterval(() => {
    const current = now()
    const elapsed = current - last
    const stall = elapsed - intervalMs
    const cpu = cpuSample()
    const loop = performance.eventLoopUtilization()
    const since = previousSampleAt
    previousSampleAt = performance.now()
    const cpuMs = cpu.ms - previousCpu.ms
    const activeMs = loop.active - previousLoop.active
    last = current
    previousCpu = cpu
    previousLoop = loop
    if (stall < stallThresholdMs) return
    const stallClass = stall >= hardStallThresholdMs ? 'hard' : 'delay'
    try {
      const memory = process.memoryUsage()
      const fields = [
        `stall=${stallClass}`,
        `window=${Math.round(elapsed)}ms`,
        `${cpu.scope} CPU=${Math.round(cpuMs)}ms`,
        `loop active=${Math.round(activeMs)}ms`,
        `rss=${Math.round(memory.rss / 1048576)}MiB`,
        `heap=${Math.round(memory.heapUsed / 1048576)}MiB`,
        ...requestStallSummary(since),
        ...(options.context?.() ?? []).slice(0, 8).map((field) => field.slice(0, 128))
      ]
      log(`[kun] event loop stalled for ~${Math.round(stall)}ms (${fields.join('; ')})`)
    } catch {
      // A diagnostic failure must never interrupt active turns.
    }
  }, intervalMs)
  // Never keep the process alive for the monitor alone.
  timer.unref?.()
  return { stop: () => clearInterval(timer) }
}

/** Resolve the stall-log threshold, overridable via `KUN_EVENT_LOOP_STALL_LOG_MS`. */
export function resolveEventLoopStallThresholdMs(env: NodeJS.ProcessEnv): number {
  const raw = env.KUN_EVENT_LOOP_STALL_LOG_MS
  if (raw && raw.trim()) {
    const parsed = Number(raw)
    if (Number.isFinite(parsed) && parsed > 0) return Math.floor(parsed)
  }
  return DEFAULT_STALL_THRESHOLD_MS
}

/** Resolve the hard-stall classification threshold via `KUN_EVENT_LOOP_STALL_HARD_MS`. */
export function resolveEventLoopHardStallThresholdMs(env: NodeJS.ProcessEnv): number {
  const raw = env.KUN_EVENT_LOOP_STALL_HARD_MS
  if (raw && raw.trim()) {
    const parsed = Number(raw)
    if (Number.isFinite(parsed) && parsed > 0) return Math.floor(parsed)
  }
  return DEFAULT_HARD_STALL_THRESHOLD_MS
}
