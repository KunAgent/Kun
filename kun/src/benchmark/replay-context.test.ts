import { describe, expect, it } from 'vitest'
import { readFile } from 'node:fs/promises'
import type { RuntimeEvent } from '../contracts/events.js'
import { makeAssistantTextItem, makeToolResultItem } from '../domain/item.js'
import { ContextWindowBudget } from '../loop/context-window-budget.js'
import { modelCapabilitiesForModel } from '../loop/model-context-profile.js'
import { modelStepRequestBudget } from '../loop/model-step-request-budget.js'
import { replayExpectationFailures } from './replay-benchmark-quality.js'
import { ReplaySession } from './replay-session.js'
import { compareReplayReports, evaluateReplayBudget, evaluateReplayQuality, formatReplayReportMarkdown, ReplaySuiteSchema, summarizeReplayEvents, summarizeReplayRuns,
  type ObservedReplayEvent, type ReplayReport, type ReplayRunResult } from './replay-benchmark.js'

const scope = { threadId: 'thr', turnId: 'turn' }
function sample(seq: number, kind: string, fields: Record<string, unknown> = {}): ObservedReplayEvent {
  const event = { ...scope, kind, seq, timestamp: new Date(seq).toISOString(), ...fields } as RuntimeEvent
  return { event, elapsedMs: seq, receivedAtMs: seq }
}
const stage = (seq: number, details: Record<string, unknown> = {}, extra = {}) =>
  sample(seq, 'pipeline_stage', { stage: 'pre_send', details: { contextMode: 'windows', ...details }, ...extra })
const sent = (seq: number, extra = {}) => sample(seq, 'pipeline_stage', { stage: 'post_send', ...extra })
const cut = (seq: number, id: string, reason = 'model') => sample(seq, 'context_window', {
  item: { ...scope, kind: 'context_window', id, reason, status: 'completed' }
})
const summary = (seq: number, itemId: string, replacedTokens = 250) =>
  sample(seq, 'compaction_completed', { itemId, replacedTokens, summary: 'PRIVATE' })
const text = (seq: number, text: string) => sample(seq, 'item_completed', {
  item: makeAssistantTextItem({ ...scope, id: `item-${seq}`, text, status: 'completed' })
})
const result = (seq: number, toolName: string, callId: string, isError = false) => sample(seq, 'item_created', {
  item: makeToolResultItem({ ...scope, toolName, callId, id: callId, isError, output: isError ? { error: 'failed' } : { text: 'PRIVATE' } })
})

const usage = (seq: number, n: number, costUsd?: number, extra = {}) => sample(seq, 'usage', {
  usage: { promptTokens: 10 * n, completionTokens: 2 * n, totalTokens: 12 * n, turns: n, cacheHitRate: null,
    costUsd, actualModelId: 'test', actualProviderId: 'local', ...extra }
})
function reportFor(events: ObservedReplayEvent[]): ReplayReport {
  const run: ReplayRunResult = { taskId: 'cost', id: 'cost#1', tags: [], iteration: 1, status: 'passed',
    failureReasons: [], metrics: summarizeReplayEvents(events, 12) }
  return { version: 1, suite: { name: 'experiment', taskCount: 1, repeat: 1 }, generatedAt: 'now',
    runtime: { baseUrl: 'local', startedAt: 'now' }, summary: summarizeReplayRuns([run]), runs: [run] }
}

describe('context experiment evidence', () => {
  it('does not turn an unpriced round, partial retry, or repeated balance into savings', () => {
    const first = [stage(1), usage(2, 1, 0.01), stage(3)]
    const baseline = reportFor([...first, usage(4, 2, 0.03)])
    const task = ReplaySuiteSchema.parse({ version: 1, name: 'cost', tasks: [
      { id: 'cost', prompt: 'test', expect: { maxCostUsd: 1 } }
    ] }).tasks[0]!
    for (const events of [
      [stage(1), usage(2, 1), stage(3), usage(4, 2, 0.01)],
      [...first, usage(4, 2, 0.01)],
      [...first, usage(4, 2, 0.03), sample(5, 'pipeline_stage', { stage: 'response_received', details: { incompleteCost: true } })],
      [...first, usage(4, 2, 0.03), usage(5, 2)]
    ]) {
      const report = reportFor(events)
      const metrics = report.runs[0]!.metrics
      expect(metrics).toMatchObject({ usageObserved: true, costObserved: false })
      expect(report.summary.costRunCount).toBe(0)
      expect(evaluateReplayQuality(task, metrics, events).passed).toBe(false)
      expect(evaluateReplayBudget(report, { maxCostUsd: 1 }).passed).toBe(false)
      const comparison = compareReplayReports(report, baseline, { strictTaskCoverage: true })
      expect(comparison.costUsdDelta).toBeNull()
      expect(comparison.regressions.join()).toContain('cost coverage dropped')
      expect(formatReplayReportMarkdown({ ...report, comparison })).toContain('Cost delta: n/a')
    }
    expect(reportFor([...first, usage(4, 2, 0.01, { reportedCost: { USD: 0 } })]).summary.costRunCount).toBe(1)
  })

  it('distinguishes explicit free follow-ups from missing or reset cumulative costs', () => {
    for (const [balance, reportedCost, known] of [[0.04, { USD: 0 }, true], [0.04, undefined, false],
      [0.02, undefined, false], [undefined, undefined, false]] as const) {
      const session = new ReplaySession()
      session.rebaseUsage([stage(1), usage(2, 1, 0.04)])
      const events = [stage(3), usage(4, 2, balance, { reportedCost })]
      session.rebaseUsage(events)
      expect(summarizeReplayEvents(events, 12)).toMatchObject({ totalTokens: 12, costUsd: 0, costObserved: known })
    }
  })

  it('keeps summary retry coverage independent of agent route and pricing', () => {
    const first = [stage(1), usage(2, 1, 0.01)]
    const last = [sample(4, 'compaction_completed', { itemId: 'sum', summaryModelAttempted: true, replacedTokens: 10 }),
      stage(5, { contextSummaryItemId: 'sum' }), sent(6), usage(7, 3, 0.03)]
    for (const incompleteUsage of [false, true]) {
      const summaryUsage = sample(3, 'usage', { summaryFor: 'sum',
        summaryGaps: { incompleteUsage, incompleteCache: true, incompleteCost: true },
        usage: { promptTokens: 20, completionTokens: 4, totalTokens: 24, turns: 2, costUsd: 0.02, actualModelId: 'other' } })
      expect(summarizeReplayEvents([...first, summaryUsage, ...last], 10)).toMatchObject({
        usageObserved: !incompleteUsage, costObserved: false, totalTokens: 36, observedTargets: [{ model: 'test' }]
      })
    }
  })

  it('checks both budget oracles against the current implementation, without giving the follow-up the answers', async () => {
    for (const [file, capacityTokens, maxInputTokens, estimatedInputTokens, actualInputTokens, outputReserveTokens] of [
      ['context-follow-up', 80000, 32000, 8000, 24000, 3000], ['context-window', 100000, 40000, 23000, 30000, 4000]
    ] as const) {
      const suite = ReplaySuiteSchema.parse(JSON.parse(await readFile(new URL(`../../benchmarks/${file}.json`, import.meta.url), 'utf8')))
      const [start, task] = suite.tasks
      const budget = new ContextWindowBudget()
      const state = budget.startWindow({ threadId: 't', windowId: 'w', windowSeq: 1, model: 'test', capacityTokens, maxInputTokens })
      const reading = budget.thresholdNotice(state, { estimatedInputTokens, actualInputTokens, outputReserveTokens })
      const cap = modelStepRequestBudget({ ...modelCapabilitiesForModel(undefined), contextWindowTokens: capacityTokens }, 0)
      const values = [`usage=${reading.usageRatio * 100}%`, `remaining=${reading.remainingTokens}`,
        `hardCap=${cap.requestHardCapTokens}`, `covered=${state.coveredThresholds.map(n => `${n * 100}%`).join(',')}`]
      expect(task!.expect.requiredOutputs).toEqual(expect.arrayContaining(values))
      expect(task!.expect.finalAnswerOnly).toBe(true)
      if (file === 'context-follow-up') {
        expect(suite.sameThread).toBe(true)
        expect(task!.prompt).not.toMatch(/FQ-284|\d/)
        const seed = start!.expect.requiredOutputs.filter(value => value !== '8000').join(' ')
        const quality = evaluateReplayQuality(start!, summarizeReplayEvents([], 1), [text(1, seed)])
        expect(quality.violations).toContain('missing required output(s): 8000')
        expect(evaluateReplayQuality(task!, summarizeReplayEvents([], 1), [text(1, task!.expect.requiredOutputs.join(' ') + '0')]).passed).toBe(false)
      }
    }
  })

  it('requires the same committed cut, projected anchor and dispatch; ignores child, duplicates and stale ids', () => {
    const events = [stage(1), sent(2), result(3, 'new_context', 'control', true), cut(4, 'one'), cut(5, 'one'),
      stage(6, { contextWindowItemId: 'one' }, { child: {} }), sent(7, { child: {} }),
      stage(8, { contextWindowItemId: 'one' }, { turnId: 'different' }), sent(9, { turnId: 'different' }),
      stage(10, { contextWindowItemId: 'old' }), sent(11), cut(12, 'two', 'pressure'),
      stage(13, { contextWindowItemId: 'two' }), sent(14), stage(15, { contextWindowItemId: 'two' }), sent(16),
      result(17, 'history_read_item', 'read'), result(18, 'history_read_item', 'read'),
      result(19, 'history_read_item', 'bad', true), cut(20, 'three'), stage(21, { contextWindowItemId: 'three' })]
    const metrics = summarizeReplayEvents(events, 30)
    expect(metrics).toMatchObject({ context: { mode: 'windows', windows: 3, windowResumes: 1, historyReads: 1, summaries: 0 } })
    expect(JSON.stringify(metrics)).not.toContain('PRIVATE')
  })

  it('does not treat no-op compaction or a manual-summary boundary as a window handoff', () => {
    const events = [summary(1, 'none', 0), summary(2, 'sum'), summary(3, 'sum'), cut(4, 'manual', 'manual-summary'),
      stage(5, { contextMode: 'model_compact', contextSummaryItemId: 'sum' }), sent(6)]
    expect(summarizeReplayEvents(events, 10)).toMatchObject({ context: {
      mode: 'model_compact', windows: 0, summaries: 1, summaryResumes: 1, windowResumes: 0
    } })
    expect(summarizeReplayEvents([result(1, 'compact_context', 'failed', true), stage(2), sent(3)], 5))
      .toMatchObject({ context: { windows: 0, summaries: 0 } })
  })

  it('scores the final answer only in the experiment; keeps all forbidden behavior checks', async () => {
    const suite = ReplaySuiteSchema.parse(JSON.parse(await readFile(new URL('../../benchmarks/context-window.json', import.meta.url), 'utf8')))
    const task = suite.tasks[0]!
    const all = task.expect.requiredOutputs
    const progress = text(1, all.join(' '))
    const partial = sample(2, 'assistant_text_delta', { item: makeAssistantTextItem({ ...scope, id: 'draft', text: all.join(' ') }) })
    for (const tail of [partial, result(2, 'read', 'tool', true), stage(2)]) {
      const events = [progress, tail]
      const metrics = summarizeReplayEvents(events, 1)
      expect(evaluateReplayQuality(task, metrics, events).outputCoverage?.missing).toBe(all.length)
      expect(replayExpectationFailures(task, false, metrics, events)).toContain('required tool was not used: read')
      expect(evaluateReplayQuality({ ...task, expect: { ...task.expect, finalAnswerOnly: false } }, metrics, events).passed).toBe(true)
    }
    const events = [text(1, `PRIVATE ${all.join(' ')}`), cut(2, 'cut'), stage(3, { contextWindowItemId: 'cut' }), sent(4),
      text(5, all.slice(1).join(' ')), { ...text(6, all[0]!), event: { ...text(6, all[0]!).event, child: {} } as RuntimeEvent }]
    const metrics = summarizeReplayEvents(events, 12)
    const quality = evaluateReplayQuality(task, metrics, events)
    expect(quality).toMatchObject({ passed: false, outputCoverage: { missing: 1, required: all.length } })
    expect(quality.violations).toContain(`missing required output(s): ${all[0]}`)
    expect(evaluateReplayQuality({ ...task, expect: { ...task.expect, forbiddenBehaviors: ['PRIVATE'] } }, metrics, events).score).toBe(0)
    const run: ReplayRunResult = { taskId: task.id, id: 'one', tags: [], iteration: 1, status: 'failed', failureReasons: [], metrics, quality }
    const controls = { ...run, id: 'two', metrics: summarizeReplayEvents([stage(1, { contextMode: 'summary' }), sent(2)], 5) }
    const runs = [run, controls]
    const report = { suite: { name: suite.name }, runtime: {}, summary: summarizeReplayRuns(runs), runs } as ReplayReport
    const md = formatReplayReportMarkdown(report)
    expect(md).toContain('windows / window')
    expect(md).toContain('summary / no cut')
    expect(md).toContain(`1/${all.length}`)
    expect(md).not.toContain('Cost: $0.000000')
    expect(md).not.toContain('PRIVATE')
  })
})
