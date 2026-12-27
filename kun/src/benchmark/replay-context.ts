import type { ContextWindowMode } from '../contracts/context-windows.js'
import type { ObservedReplayEvent, ReplayRunResult } from './replay-benchmark-runner.js'
import { formatOptionalMs, percentile } from './replay-benchmark-quality.js'

export type ReplayContext = {
  mode: ContextWindowMode | 'unknown' | 'mixed'
  windows: number
  windowResumes: number
  summaries: number
  summaryResumes: number
  modelInitiated: number
  summaryModelAttempts: number
  historyReads: number
  controlCalls: number
}

/** Match the committed item to the projected request, then require dispatch.
 * This is evidence at the ModelClient boundary, not proof of provider receipt.
 * Keep only counts in the report; never export item ids, answers or tool data. */
export function replayContext(events: ObservedReplayEvent[]): ReplayContext {
  let modelInitiated = 0, summaryModelAttempts = 0
  const modes = new Set<ReplayContext['mode']>()
  const windows = new Set<string>(), summaries = new Set<string>()
  const windowResumes = new Set<string>(), summaryResumes = new Set<string>()
  const reads = new Set<string>(), controls = new Set<string>()
  type Cut = { type: 'window' | 'summary'; id: string; key: string; seq: number }
  const active = new Map<string, Cut>()
  const pending = new Map<string, { cut: Cut; seq: number }>()
  for (const { event } of events) {
    if (event.child || !event.turnId) continue
    const scope = JSON.stringify([event.threadId, event.turnId])
    if (event.kind === 'context_window' || event.kind === 'compaction_completed') {
      const window = event.kind === 'context_window'
      if (window && (event.item.reason === 'manual-summary' || event.item.status !== 'completed' ||
          event.item.threadId !== event.threadId || event.item.turnId !== event.turnId)) continue
      if (!window && !(event.replacedTokens && event.replacedTokens > 0)) continue
      const id = window ? event.item.id : event.itemId
      const key = JSON.stringify([scope, id ?? event.seq])
      const seen = window ? windows : summaries
      if (seen.has(key)) continue
      seen.add(key)
      if (window ? event.item.reason === 'model' : event.initiatedByTool) modelInitiated++
      if (!window && event.summaryModelAttempted) summaryModelAttempts++
      pending.delete(scope)
      active.set(scope, { type: window ? 'window' : 'summary', id: id ?? '', key, seq: event.seq })
    } else if (event.kind === 'pipeline_stage') {
      if (event.stage === 'pre_send') {
        const mode = event.details?.contextMode
        modes.add(mode === 'summary' || mode === 'model_compact' || mode === 'windows' ? mode : 'unknown')
        pending.delete(scope)
        const cut = active.get(scope)
        if (!cut?.id || cut.seq >= event.seq) continue
        const projected = cut.type === 'window' ? event.details?.contextWindowItemId : event.details?.contextSummaryItemId
        if (projected === cut.id) pending.set(scope, { cut, seq: event.seq })
      } else if (event.stage === 'post_send') {
        const match = pending.get(scope)
        pending.delete(scope)
        if (match && match.seq < event.seq) {
          const resumed = match.cut.type === 'window' ? windowResumes : summaryResumes
          resumed.add(match.cut.key)
        }
      } else if (event.stage === 'response_received') pending.delete(scope)
    } else if (event.kind === 'turn_completed' || event.kind === 'turn_failed' || event.kind === 'turn_aborted') {
      pending.delete(scope)
      active.delete(scope)
    } else if ('item' in event && (event.item.kind === 'tool_call' || event.item.kind === 'tool_result')) {
      const item = event.item
      const key = JSON.stringify([scope, item.callId])
      if (item.toolName === 'new_context' || item.toolName === 'compact_context') controls.add(key)
      if (item.kind === 'tool_result' && item.toolName === 'history_read_item' && item.status === 'completed' &&
          !item.isError && !(item.output && typeof item.output === 'object' && 'error' in item.output)) reads.add(key)
    }
  }
  return { mode: modes.size > 1 ? 'mixed' : [...modes][0] ?? 'unknown',
    windows: windows.size, windowResumes: windowResumes.size,
    summaries: summaries.size, summaryResumes: summaryResumes.size,
    modelInitiated, summaryModelAttempts, historyReads: reads.size, controlCalls: controls.size }
}

function cohort(context: ReplayContext | undefined): string {
  if (!context) return 'unobserved'
  const { mode, windows, summaries, windowResumes, summaryResumes } = context
  let label = 'no cut'
  if (windows !== windowResumes || summaries !== summaryResumes) label = 'unconfirmed'
  else if (windows && summaries) label = 'mixed cuts'
  else if (windows) label = 'window'
  else if (summaries) label = 'summary'
  else if (context.controlCalls) label = 'attempt only'
  const cuts = windows + summaries
  const trigger = !cuts ? '' : context.modelInitiated === cuts ? ' (tool)' : context.modelInitiated ? ' (mixed triggers)' : ' (host/unknown)'
  return `${mode} / ${label}${trigger}`
}

/** Never pool a control attempt, a no-cut baseline and a confirmed handoff. */
export function formatReplayContext(runs: ReplayRunResult[]): string[] {
  if (!runs.some(run => run.quality?.outputCoverage || run.metrics.context?.windows || run.metrics.context?.summaries)) return []
  const groups = new Map<string, ReplayRunResult[]>()
  for (const run of runs) {
    const name = `${cohort(run.metrics.context)} · ${run.taskId}`
    const group = groups.get(name) ?? []
    group.push(run)
    groups.set(name, group)
  }
  return [...groups].map(([name, group]) => {
    let attempts = 0, missing = 0, required = 0, reads = 0, passed = 0, cost = 0, tokens = 0
    for (const run of group) {
      if (run.status === 'passed') passed++
      missing += run.quality?.outputCoverage?.missing ?? 0
      required += run.quality?.outputCoverage?.required ?? 0
      attempts += run.metrics.context?.summaryModelAttempts ?? 0
      reads += run.metrics.context?.historyReads ?? 0
      tokens += run.metrics.totalTokens
      cost += run.metrics.costUsd
    }
    const median = percentile(group.filter(run => run.status !== 'error').map(run => run.metrics.totalMs), 0.5)
    const usage = group.every(run => run.metrics.usageObserved) ? tokens : 'n/a'
    const amount = group.every(run => run.metrics.costObserved) ? `$${cost.toFixed(6)}` : 'n/a'
    return `Context ${name}: passed ${passed}/${group.length}, missing final outputs ${required ? `${missing}/${required}` : 'n/a'}, ` +
      `summary attempts ${attempts}, history reads ${reads}, p50 ${formatOptionalMs(median)}, tokens ${usage}, USD ${amount}`
  })
}
