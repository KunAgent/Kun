// Retain only registered route templates. Requests, parameter values, bodies
// and query strings must never enter the monitor's diagnostic state.
type Sample = { route: string; start: number }
const active = new Set<Sample>()
const recent: Array<{ route: string; ms: number; at: number }> = []

export function beginRequestSample(method: string, pattern: string, start: number): Sample {
  const sample = { route: `${method} ${pattern}`.slice(0, 96), start }
  if (active.size < 64) active.add(sample)
  return sample
}

// Measure only time spent inside the handler before it first returns. A
// long-lived SSE or polling request can span a stall without causing one.
export function noteSynchronousDispatch(sample: Sample, now: number): void {
  const ms = Math.round(now - sample.start)
  if (ms < 50) return
  if (recent.length === 8) recent.shift()
  recent.push({ route: sample.route, ms, at: now })
}

export function endRequestSample(sample: Sample): void {
  active.delete(sample)
}

export function requestStallSummary(since: number): string[] {
  const fields: string[] = []
  const longest = recent.filter((sample) => sample.at >= since).sort((a, b) => b.ms - a.ms)[0]
  if (longest) fields.push(`sync dispatch ${longest.route} ${longest.ms}ms`)
  const pending = [...new Set(Array.from(active, (sample) => sample.route))].slice(-4)
  if (pending.length) fields.push(`pending routes ${pending.join(', ')}`)
  return fields
}
