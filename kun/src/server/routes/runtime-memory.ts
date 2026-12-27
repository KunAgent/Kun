import { InMemoryEventBus } from '../../adapters/in-memory-event-bus.js'
import type { ServerRuntime } from './server-runtime.js'

/** On demand only. Counts, never payloads, identifiers or paths. The process
 * can host both Manager and Runtime; arrayBuffers is a subset of external. */
export function runtimeMemorySnapshot(runtime: ServerRuntime) {
  const usage = process.memoryUsage()
  return {
    sampledAtMs: Date.now(),
    process: {
      uptimeSeconds: process.uptime(),
      rssBytes: usage.rss,
      peakRssBytes: Math.max(usage.rss, process.resourceUsage().maxRSS * 1024),
      heapUsedBytes: usage.heapUsed,
      heapTotalBytes: usage.heapTotal,
      externalBytes: usage.external,
      arrayBuffersBytes: usage.arrayBuffers
    },
    work: {
      activeTurns: runtime.activeTurnCount?.(),
      inflight: runtime.liveCounters?.().inflight,
      pendingInputs: runtime.userInputGate.pending().length,
      pendingApprovals: runtime.approvalGate.pending().length
    },
    sessionCache: runtime.sessionStore.memoryStats?.(),
    streams: runtime.eventStreamRegistry?.streamCount,
    bus: runtime.eventBus instanceof InMemoryEventBus ? runtime.eventBus.memoryStats() : undefined,
    events: runtime.events.memoryStats(),
    activity: runtime.activityStore?.memoryStats(),
    shells: runtime.backgroundShellRuntime?.memoryStats(),
    model: runtime.llmDebug?.memoryStats()
  }
}
