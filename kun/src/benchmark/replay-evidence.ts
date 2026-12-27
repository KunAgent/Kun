import { requestUsageGaps } from '../domain/request-usage-coverage.js'
import type { ObservedReplayEvent, ReplayReportSummary, ReplayRunMetrics, ReplayRunResult } from './replay-benchmark-runner.js'

// Only the non-secret identity of the route is relevant for comparison. Never
// copy account ids, request ids, URLs, or provider failure details into reports.
export type ReplayTarget = { model: string; providerId?: string; serviceTier?: string; reasoningEffort?: string }

export function targetKey(target: ReplayTarget): string {
  return JSON.stringify([target.model, target.providerId ?? null, target.serviceTier ?? null, target.reasoningEffort ?? null])
}

/** Each step starts with fresh or rebased counters. The ledger is cumulative: savings-only
 * events repeat the counters and are NOT new model responses. Track coverage
 * *within* each pre_send interval, not just whether the last snapshot exists. */
export function replayEvidence(events: ObservedReplayEvent[]) {
  const targets = new Map<string, ReplayTarget>()
  let switches = 0
  let lastTotal = 0
  const meteredSummaries = new Set<string>()
  let lastCost: number | undefined
  let missingCost = false
  let receivedUsage = false
  let routeConfirmed = true
  let request: Record<string, unknown> | undefined
  let priorPartition: string | undefined
  let partitionPairs = 0
  let partitionChanges = 0
  let waiting = false
  let missing = false
  let missingCache = false
  let previousHit = 0
  let previousMiss = 0
  for (const { event } of events) {
    if (event.child) continue
    if (event.kind === 'model_route_switch') switches++
    if (event.kind === 'pipeline_stage' && event.stage === 'pre_send') {
      request = event.details
      const partition = request?.promptCachePartition
      if (priorPartition && typeof partition === 'string' && partition) {
        partitionPairs++
        if (partition !== priorPartition) partitionChanges++
      }
      priorPartition = typeof partition === 'string' ? partition : undefined
      if (waiting) missing = true
      waiting = true
    }
    if (event.kind === 'pipeline_stage' && event.stage === 'response_received') {
      if (waiting || event.details?.incompleteUsage === true) missing = true
      if (event.details?.incompleteCache === true) missingCache = true
      if (event.details?.incompleteCost === true) missingCost = true
      request = undefined
    }
    // Missing summary usage cannot be filled by a later main response.
    if (event.kind === 'compaction_completed' && event.summaryModelAttempted &&
        (!event.itemId || !meteredSummaries.has(event.itemId))) missing = true
    if (event.kind !== 'usage') continue
    const { usage } = event
    const total = Math.max(usage.totalTokens, usage.promptTokens + usage.completionTokens)
    const advanced = total > lastTotal
    if (total < lastTotal) missing = true
    lastTotal = total
    if (lastCost !== undefined && (usage.costUsd === undefined || usage.costUsd < lastCost)) missingCost = true
    if (advanced) {
      // A later unpriced response can repeat the previous cumulative charge.
      // Only a rising ledger or an explicitly priced zero proves coverage.
      if (usage.costUsd === undefined || (usage.costUsd === lastCost && usage.reportedCost?.USD !== 0)) missingCost = true
      lastCost = usage.costUsd
    }
    if (event.attribution && event.attribution !== 'agent-turn') continue
    const gaps = event.summaryGaps ?? requestUsageGaps(usage)
    missing ||= gaps.incompleteUsage
    missingCost ||= gaps.incompleteCost
    missingCache ||= gaps.incompleteCache
    if (!advanced) continue
    // Savings updates repeat cumulative counters. Require progress on every
    // metered request; a previous warm hit cannot fill a later missing frame.
    const hit = usage.cacheHitTokens
    const miss = usage.cacheMissTokens
    if (hit === undefined || miss === undefined || hit < previousHit || miss < previousMiss ||
        hit + miss <= previousHit + previousMiss || usage.lastRequestCacheHitRate === null) missingCache = true
    previousHit = hit ?? 0
    previousMiss = miss ?? 0
    // Keep summary usage (including its cache counts and cost) in totals,
    // but never let it prove or invalidate the main request's serving route.
    if (event.summaryFor) {
      meteredSummaries.add(event.summaryFor)
      continue
    }
    // A request alias is useful for display but not proof of the serving
    // model. Strict comparisons require upstream attribution on every send.
    if (!waiting || !usage.actualModelId || !usage.actualProviderId) routeConfirmed = false
    receivedUsage = true
    waiting = false
    const field = (key: string) => typeof request?.[key] === 'string' ? request[key] : undefined
    const model = usage.actualModelId ?? event.model ?? field('model')
    const providerId = usage.actualProviderId ?? event.providerId ?? field('providerId') ?? field('provider')
    const serviceTier = usage.serviceTier ?? field('serviceTier')
    const reasoningEffort = field('reasoningEffort')
    if (!model) continue
    const target = { model, ...(providerId ? { providerId } : {}),
      ...(serviceTier ? { serviceTier } : {}), ...(reasoningEffort ? { reasoningEffort } : {}) }
    targets.set(targetKey(target), target)
  }
  return { costObserved: receivedUsage && !waiting && !missing && !missingCost && lastCost !== undefined,
    observedTargets: [...targets.values()], routeConfirmed: routeConfirmed && receivedUsage && !waiting && !missing,
    cacheObserved: receivedUsage && !waiting && !missing && !missingCache,
    routeSwitches: switches,
    partitionPairs, partitionChanges, usageObserved: receivedUsage && lastTotal > 0 && !waiting && !missing }
}

// Legacy reports lack interval coverage. Preserve their non-zero readings
// for ordinary comparisons; strict evidence mode requires new telemetry.
export function hasUsage(metrics: ReplayRunMetrics): boolean {
  return metrics.usageObserved !== false && (metrics.totalTokens > 0 || metrics.promptTokens > 0 || metrics.completionTokens > 0)
}

export function hasCache(metrics: ReplayRunMetrics): boolean {
  return metrics.cacheObserved !== false && metrics.cacheHitTokens != null && metrics.cacheMissTokens != null &&
    metrics.cacheHitTokens + metrics.cacheMissTokens > 0
}

export function completeCost(summary: ReplayReportSummary): boolean {
  return summary.costRunCount === undefined ? summary.costUsd > 0 : summary.costRunCount === summary.runCount && summary.runCount > 0
}

export function costSummary(summary: ReplayReportSummary): string {
  return completeCost(summary) ? `$${summary.costUsd.toFixed(6)}` : `n/a (USD coverage ${summary.costRunCount ?? '?'}/${summary.runCount})`
}

export function completeTokens(summary: ReplayReportSummary): boolean {
  return summary.usageRunCount === undefined || summary.usageRunCount === summary.runCount
}

export function qualityScore(run: ReplayRunResult): number | null {
  // An empty rubric returns a synthetic 1.0. Do not present it as evidence.
  return run.quality?.breakdown.length ? run.quality.score : null
}

export function tokenSummary(summary: ReplayReportSummary): string {
  const counts = `${summary.promptTokens} input + ${summary.completionTokens} output`
  return completeTokens(summary) ? counts : `incomplete (${summary.usageRunCount}/${summary.runCount} runs; recorded ${counts})`
}
