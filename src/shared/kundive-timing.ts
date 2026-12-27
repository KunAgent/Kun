import type { VoiceLatency } from './kundive'

/** Monotonic, call-local. No transcripts, wall clock, telemetry or unbounded samples. */
export class ResponseClock {
  private start?: number
  private total = 0
  stats?: VoiceLatency

  begin(now = performance.now()) { this.start = now }
  cancel() { this.start = undefined }

  finish(now = performance.now()) {
    if (this.start === undefined) return
    const lastMs = Math.max(0, Math.round(now - this.start))
    this.cancel()
    this.total += lastMs
    const samples = (this.stats?.samples ?? 0) + 1
    return this.stats = { lastMs, meanMs: Math.round(this.total / samples), samples }
  }
}
