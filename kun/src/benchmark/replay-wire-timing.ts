import { percentile } from './replay-benchmark-quality.js'

const labels = {
  preWireMs: 'Round start → dispatch',
  connectMs: 'Socket setup (overlaps preparation)',
  wireToResponseMs: 'Dispatch → headers / WS response',
  responseToContentMs: 'Response → first model content',
  firstContentMs: 'Round start → first model content',
  textCommitMs: 'First text → runtime commit'
} as const
const phases = Object.keys(labels) as Array<keyof typeof labels>
export type WireSample = Partial<Record<keyof typeof labels | 'wireAttempts', number>>
export type WireSummary = Partial<Record<keyof typeof labels, { count: number; p50: number; p95: number }>>

// Whitelist numeric fields only. Do not copy headers, identifiers, text or
// arbitrary vendor details from the event into a saved report.
export function readWireSample(raw: unknown): WireSample | undefined {
  if (!raw || typeof raw !== 'object') return
  const value = raw as Record<string, unknown>
  const result: WireSample = {}
  for (const key of phases) {
    const n = value[key]
    if (typeof n === 'number' && Number.isFinite(n) && n >= 0) result[key] = n
  }
  const n = value.wireAttempts
  if (typeof n === 'number' && Number.isSafeInteger(n) && n > 0) result.wireAttempts = n
  return Object.keys(result).length ? result : undefined
}

export function wireSummary(samples: WireSample[]): WireSummary {
  const summary: WireSummary = {}
  for (const key of phases) {
    const values = samples.flatMap(sample => sample[key] ?? [])
    if (values.length) summary[key] = { count: values.length, p50: percentile(values, 0.5)!, p95: percentile(values, 0.95)! }
  }
  return summary
}

export function formatWireSummary(summary: WireSummary = {}): string[] {
  return phases.flatMap(key => {
    const sample = summary[key]
    return sample ? [`${labels[key]} p50/p95: ${sample.p50}ms / ${sample.p95}ms (n=${sample.count})`] : []
  })
}
