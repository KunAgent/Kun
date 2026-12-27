import { readWireSample, wireSummary, type WireSample, type WireSummary } from './replay-wire-timing.js'
import type { RuntimeEvent as RuntimeEventValue } from '../contracts/events.js'
import type { ObservedReplayEvent } from './replay-benchmark-runner.js'
import { compactNumbers, isTerminalTurnEvent, percentile, roundMetric } from './replay-benchmark-quality.js'

/** Absent on earlier v1 reports. Keep raw samples to regroup by model. */
export type PipelineRunTiming = {
  toolToNextRequestSamplesMs?: number[]
  preparationSamplesMs?: number[]
  wireSamples?: WireSample[]
  wireAttempts?: number | null
  modelRounds?: number | null
  firstToolMs?: number | null
}

export type PipelineSummary = {
  toolToNextRequestSampleCount?: number
  toolToNextRequestP50Ms?: number | null
  toolToNextRequestP95Ms?: number | null
  wire?: WireSummary
  wireAttemptsP50?: number | null
  wireAttemptsP95?: number | null
  preparationSampleCount?: number
  preparationP50Ms?: number | null
  preparationP95Ms?: number | null
  modelRoundsP50?: number | null
  modelRoundsP95?: number | null
  firstToolP50Ms?: number | null
  firstToolP95Ms?: number | null
}

// Native turns publish the persisted result via TurnService.applyItem.
export function isToolFinish(event: RuntimeEventValue): boolean {
  return event.kind === 'tool_call_finished' || (
    (event.kind === 'item_created' || event.kind === 'item_completed') &&
    event.item.kind === 'tool_result' && event.item.status !== 'running' && event.item.status !== 'pending'
  )
}

function interval(from: RuntimeEventValue | undefined, to: RuntimeEventValue, out: number[]): void {
  if (!from || to.seq <= from.seq) return
  const ms = Date.parse(to.timestamp) - Date.parse(from.timestamp)
  if (Number.isFinite(ms) && ms >= 0) out.push(ms)
}

// Use runtime clocks for both ends of each interval: SSE may deliver a whole
// turn at once. Only the first observable tool, like TTFT, uses client time.
export function pipelineTiming(events: ObservedReplayEvent[]): Required<PipelineRunTiming> {
  const pending = new Map<string, { result?: RuntimeEventValue; input?: RuntimeEventValue }>()
  const toolToNextRequestSamplesMs: number[] = []
  const preparationSamplesMs: number[] = []
  const wireSamples: WireSample[] = []
  let rounds = 0
  let firstToolMs: number | null = null
  for (const { event, elapsedMs } of events) {
    if (event.child || !event.turnId) continue
    if (firstToolMs === null && (event.kind === 'tool_call_ready' || event.kind === 'tool_call_started' ||
      (event.kind === 'item_created' && event.item.kind === 'tool_call'))) firstToolMs = roundMetric(elapsedMs)
    if (event.kind === 'pipeline_stage' && event.stage === 'response_received') {
      const sample = readWireSample(event.details?.timing)
      if (sample) wireSamples.push(sample)
    }
    const finished = isToolFinish(event)
    if (!finished && event.kind !== 'pipeline_stage' && !isTerminalTurnEvent(event.kind)) continue
    const key = JSON.stringify([event.threadId, event.turnId])
    const pair = pending.get(key) ?? {}
    if (finished) {
      // A parallel batch has one handoff, measured from the last result.
      pair.result = event
    } else if (event.kind === 'pipeline_stage' && event.stage === 'input_received') {
      pair.input = event
    } else {
      if (event.kind === 'pipeline_stage') {
        if (event.stage === 'pre_send') {
          rounds++
          interval(pair.result, event, toolToNextRequestSamplesMs)
          interval(pair.input, event, preparationSamplesMs)
        } else if (event.stage !== 'post_send' && event.stage !== 'response_received') continue
      }
      // Never carry a missing pre_send through a response or a terminal event.
      pending.delete(key)
      continue
    }
    pending.set(key, pair)
  }
  // Physical sends are known only when every logical round was instrumented.
  const wireAttempts = rounds && wireSamples.length === rounds && wireSamples.every(sample => sample.wireAttempts)
    ? wireSamples.reduce((sum, sample) => sum + sample.wireAttempts!, 0) : null
  return { toolToNextRequestSamplesMs, preparationSamplesMs, firstToolMs, modelRounds: rounds || null, wireSamples, wireAttempts }
}

export function pipelineSummary(metrics: PipelineRunTiming[]): PipelineSummary {
  const gaps = metrics.flatMap(run => run.toolToNextRequestSamplesMs ?? [])
  const prep = metrics.flatMap(run => run.preparationSamplesMs ?? [])
  const rounds = compactNumbers(metrics.map(run => run.modelRounds))
  const attempts = compactNumbers(metrics.map(run => run.wireAttempts))
  const tools = compactNumbers(metrics.map(run => run.firstToolMs))
  return {
    ...handoffSummary(gaps),
    wire: wireSummary(metrics.flatMap(run => run.wireSamples ?? [])),
    wireAttemptsP50: percentile(attempts, 0.5), wireAttemptsP95: percentile(attempts, 0.95),
    preparationSampleCount: prep.length,
    preparationP50Ms: percentile(prep, 0.5), preparationP95Ms: percentile(prep, 0.95),
    modelRoundsP50: percentile(rounds, 0.5), modelRoundsP95: percentile(rounds, 0.95),
    firstToolP50Ms: percentile(tools, 0.5), firstToolP95Ms: percentile(tools, 0.95)
  }
}

export function handoffSummary(samples: number[]) {
  return {
    toolToNextRequestSampleCount: samples.length,
    toolToNextRequestP50Ms: percentile(samples, 0.5),
    toolToNextRequestP95Ms: percentile(samples, 0.95)
  }
}
