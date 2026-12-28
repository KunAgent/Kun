import { describe, expect, it } from 'vitest'
import { collectReplayEvents } from './replay-benchmark-runner.js'
import { createReplayHttpClient } from './replay-benchmark-quality.js'
import type { RuntimeEvent } from '../contracts/events.js'
import {
  compareReplayReports,
  evaluateReplayBudget,
  formatReplayReportMarkdown,
  replaySuiteDefinitionHash,
  ReplaySuiteSchema,
  SseMessageDecoder,
  summarizeReplayEvents,
  summarizeReplayRuns,
  type ObservedReplayEvent,
  type ReplayReport,
  type ReplayRunResult
} from './replay-benchmark.js'

const baseTimestamp = Date.parse('2026-06-29T00:00:00.000Z')

function observed(event: RuntimeEvent, elapsedMs: number, delayMs = 10): ObservedReplayEvent {
  return {
    event,
    elapsedMs,
    receivedAtMs: Date.parse(event.timestamp) + delayMs
  }
}

function itemBase(kind: string) {
  return {
    kind,
    id: `item_${kind}`,
    turnId: 'turn_1',
    threadId: 'thread_1',
    role: kind === 'tool_result' ? 'tool' : 'assistant',
    status: 'completed',
    createdAt: '2026-06-29T00:00:00.000Z'
  }
}

describe('replay benchmark', () => {
  it('measures one host-clock gap after the last result, excluding children and missing requests', () => {
    const event = (seq: number, ms: number, kind: string, extra = {}) => observed({
      threadId: 'thread_1', turnId: 'turn_1', kind, seq,
      timestamp: new Date(baseTimestamp + ms).toISOString(), ...extra
    } as RuntimeEvent, 1000)
    const result = { item: { ...itemBase('tool_result'), callId: 'read1', toolName: 'read' } }
    const send = { stage: 'pre_send' }
    const metrics = summarizeReplayEvents([
      event(1, 1, 'tool_call_finished', result), event(2, 5, 'item_created', result),
      event(3, 10, 'pipeline_stage', { ...send, turnId: 'other' }),
      event(4, 15, 'pipeline_stage', { ...send, child: { id: 'child' } }),
      event(5, 20, 'pipeline_stage', send), event(6, 25, 'pipeline_stage', send),
      event(7, 30, 'item_completed', result), event(8, 30, 'pipeline_stage', send),
      event(9, 31, 'item_created', result), event(10, 32, 'pipeline_stage', { stage: 'post_send' }),
      event(11, 55, 'pipeline_stage', send), event(12, 99, 'item_created', result),
      event(13, 80, 'pipeline_stage', send), event(14, 101, 'item_created', result),
      event(15, 120, 'turn_completed'), event(16, 140, 'pipeline_stage', send)
    ], 1000)
    expect(metrics).toMatchObject({ toolToNextRequestSamplesMs: [15, 0], toolToNextRequestSampleCount: 2,
      toolToNextRequestP50Ms: 0, toolToNextRequestP95Ms: 15 })
  })

  it('separates client first-tool time from host preparation, excluding child and interrupted samples', () => {
    const stage = (seq: number, ms: number, name: string, extra = {}) => observed({
      threadId: 'thread_1', turnId: 'turn_1', kind: 'pipeline_stage', seq, stage: name,
      timestamp: new Date(baseTimestamp + ms).toISOString(), ...extra
    } as RuntimeEvent, 400 + seq)
    const run = replayRun('passed', 12, 500, 0.8)
    run.metrics = summarizeReplayEvents([
      stage(1, 1, 'input_received'), stage(2, 4, 'input_cached'), stage(3, 8, 'pre_send'),
      stage(4, 9, 'pre_send', { child: { id: 'child' } }),
      stage(5, 10, '', { kind: 'tool_call_ready', child: { id: 'child' } }),
      stage(6, 11, '', { kind: 'tool_call_ready' }), stage(7, 12, 'input_received'),
      stage(8, 13, 'response_received'), stage(9, 15, 'pre_send'),
      stage(10, 20, 'input_received'), stage(11, 22, 'pre_send')
    ], 500)
    expect(run.metrics).toMatchObject({ firstToolMs: 406, modelRounds: 3, preparationSamplesMs: [7, 2] })
    const summary = summarizeReplayRuns([run, replayRun('passed', 12, 500, 0.8)])
    expect(summary).toMatchObject({ firstToolP50Ms: 406, modelRoundsP95: 3, preparationSampleCount: 2,
      preparationP50Ms: 2, preparationP95Ms: 7 })
  })

  it('pools raw handoffs and guards latency, missing evidence and success rate separately', () => {
    const sample = (taskId: string, values?: number[]) => {
      const run = replayRun('passed', 12, 500, 0.8)
      run.taskId = taskId
      if (values) run.metrics.toolToNextRequestSamplesMs = values
      return run
    }
    const baseline = report([sample('a', Array(19).fill(8)), sample('b', [70])], 'before')
    const current = report([sample('a', Array(19).fill(11)), sample('b', [70])], 'after')
    const policy = { defaults: { maxToolToNextRequestAbsoluteIncreaseMs: 2 } }
    expect(current.summary).toMatchObject({ toolToNextRequestSampleCount: 20, toolToNextRequestP95Ms: 11 })
    expect(compareReplayReports(current, baseline, policy)).toMatchObject({
      toolToNextRequestP50MsDelta: 3, toolToNextRequestP95MsDelta: 3,
      regressions: ['tool to next request p95 increased by 3ms']
    })
    expect(formatReplayReportMarkdown(current)).toContain('n=20')
    expect(evaluateReplayBudget(current, { maxToolToNextRequestP95Ms: 10 }).violations).toHaveLength(1)
    const old = report([sample('a'), sample('b')], 'old')
    expect(compareReplayReports(current, old).regressions).toEqual([])
    expect(compareReplayReports(current, old, policy).regressions[0]).toContain('unavailable')
    baseline.runs[0]!.status = 'failed'
    baseline.summary = summarizeReplayRuns(baseline.runs)
    expect(compareReplayReports(baseline, current, policy).regressions.join()).toMatch(/success rate/i)
  })

  it('detects masked task losses without requiring identical repeat order or round counts', () => {
    const a = replayRun('passed', 10, 100, 0.8)
    const b = replayRun('failed', 10, 100, 0.8)
    b.taskId = 'other'
    a.metrics.toolToNextRequestSamplesMs = [5, 5]
    b.metrics.toolToNextRequestSamplesMs = [5]
    const strict = { strictTaskCoverage: true }
    const before = report([a, b], 'before')
    const after = report([{ ...b, status: 'passed' }, { ...a, status: 'failed',
      metrics: { ...a.metrics, toolToNextRequestSamplesMs: [] } }], 'after')
    expect(compareReplayReports(after, before).regressions).toEqual([])
    expect(compareReplayReports(after, before, strict).regressions).toEqual([
      '[task task] passed coverage dropped by 1 run(s)', '[task task] handoffs coverage dropped by 1 run(s)'
    ])
    const repeat = (runs: ReplayRunResult[]) => report(runs.map((run, i) => ({ ...run, taskId: 'same', iteration: i + 1 })), 'x')
    expect(compareReplayReports(repeat([b, a]), repeat([a, b]), strict).regressions).toEqual([])
    expect(compareReplayReports(before, before, strict).regressions).toEqual([])
  })

  it('does not stop the parent replay on a mirrored child terminal event', async () => {
    const terminal = { kind: 'turn_completed', timestamp: new Date(baseTimestamp).toISOString(), threadId: 't', turnId: 'u', status: 'completed' }
    const stream = [
      { ...terminal, seq: 1, threadId: 'another' },
      { ...terminal, seq: 1, turnId: 'previous' },
      { ...terminal, seq: 2, child: { parentThreadId: 't', parentTurnId: 'u', childId: 'c', childStatus: 'completed', childSeq: 4 } },
      { ...terminal, seq: 3 }
    ].map(event => `data: ${JSON.stringify(event)}\n\n`).join('')
    const client = createReplayHttpClient('http://localhost', undefined, async () => new Response(stream))
    const replay = await collectReplayEvents({ client, threadId: 't', turnId: 'u', startedAt: performance.now(), timeoutMs: 1000 })
    expect(replay.events.map(record => record.event.seq)).toEqual([3])
  })

  it('counts physical retries without including private data or inventing missing timings', () => {
    const stage = (seq: number, name: string, timing?: object) => observed({
      threadId: 'thread_1', turnId: 'turn_1', kind: 'pipeline_stage', seq, stage: name,
      timestamp: new Date(baseTimestamp + seq).toISOString(), details: { timing }
    } as RuntimeEvent, seq)
    const records = [stage(1, 'pre_send'), stage(2, 'response_received', { wireAttempts: 2,
      wireToResponseMs: 13, connectMs: -1, firstContentMs: Infinity, key: 'private' }), stage(3, 'pre_send')]
    expect(summarizeReplayEvents(records, 50).wireAttempts).toBeNull()
    const run = replayRun('passed', 20, 50, 0.5)
    run.metrics = summarizeReplayEvents([...records, stage(4, 'response_received', {
      wireAttempts: 1, wireToResponseMs: 0, textCommitMs: 2.3
    })], 50)
    expect(run.metrics.wireSamples).toEqual([{ wireAttempts: 2, wireToResponseMs: 13 },
      { wireAttempts: 1, wireToResponseMs: 0, textCommitMs: 2.3 }])
    expect(summarizeReplayRuns([run])).toMatchObject({wireAttemptsP50: 3, modelRoundsP50: 2,
      wire: { wireToResponseMs: { count: 2, p50: 0, p95: 13 }, textCommitMs: { count: 1, p50: 2.3 } } })
  })

  it('distinguishes an explicit cold read from an incomplete cache ledger', () => {
    const record = (seq: number, fields: object) => observed({ threadId: 't', turnId: 'u', seq,
      timestamp: new Date(baseTimestamp + seq).toISOString(), ...fields } as RuntimeEvent, seq)
    const send = (seq: number) => record(seq, { kind: 'pipeline_stage', stage: 'pre_send' })
    const usage = (n: number, hit: number, rate: number | null) => record(n * 2, { kind: 'usage', usage: {
      turns: n, promptTokens: n * 10, totalTokens: n * 10, completionTokens: 0, cacheHitTokens: hit,
      cacheMissTokens: 10, lastRequestCacheHitRate: rate } })
    const cold = [send(1), usage(1, 0, 0)]
    expect(summarizeReplayEvents(cold, 1)).toMatchObject({ cacheObserved: true, cacheHitRate: 0 })
    const warm = [...cold, send(3), usage(2, 10, 1)]
    expect(summarizeReplayEvents(warm, 1).cacheHitRate).toBe(0.5)
    for (const events of [[...warm, send(5), usage(3, 10, null)], [...warm, record(5, {
      kind: 'pipeline_stage', stage: 'response_received', details: { incompleteCache: true } })]]) {
      const run = replayRun('passed', 1, 1, 0.5)
      run.metrics = summarizeReplayEvents(events, 1)
      expect(run.metrics).toMatchObject({ cacheObserved: false, cacheHitRate: null, usageObserved: true })
      expect(evaluateReplayBudget(report([run], 'now'), { minCacheHitRate: 0 }).passed).toBe(false)
    }
  })

  it('cancels and unlocks a stalled reader even when a custom transport ignores abort', async () => {
    let cancelled = false
    const stream = new ReadableStream<Uint8Array>({ cancel() { cancelled = true } })
    const client = createReplayHttpClient('http://localhost', undefined, async () => new Response(stream))
    const result = await collectReplayEvents({ client, threadId: 't', turnId: 'u', startedAt: performance.now(), timeoutMs: 10 })
    expect(result.timedOut).toBe(true)
    expect(cancelled).toBe(true)
    expect(stream.locked).toBe(false)
  })

  it('keeps only public target fields and distinguishes repeated savings from response usage', () => {
    const event = (seq: number, fields: object) => observed({
      threadId: 'thread_1', turnId: 'turn_1', seq, timestamp: new Date(baseTimestamp + seq).toISOString(), ...fields
    } as RuntimeEvent, seq)
    const send = (seq: number, partition?: string) => event(seq, { kind: 'pipeline_stage', stage: 'pre_send',
      details: { reasoningEffort: 'high', promptCachePartition: partition, providerBaseUrl: 'private-endpoint' } })
    const usage = (seq: number, n: number) => event(seq, { kind: 'usage', model: 'alias', accountId: 'private-account',
      usage: { turns: n, promptTokens: n * 10, completionTokens: n, totalTokens: n * 11, cacheHitRate: null,
        actualProviderId: 'test', actualModelId: 'routed', tokenEconomySavingsTokens: seq * 4 } })
    const records = [usage(1, 0), send(2, 'x'), usage(3, 1), usage(4, 1), send(5, 'x')]
    expect(summarizeReplayEvents(records.slice(0, 1), 1).usageObserved).toBe(false)
    expect(summarizeReplayEvents([...records, usage(6, 1)], 6).usageObserved).toBe(false)
    expect(summarizeReplayEvents([...records, send(6), usage(7, 2)], 7).usageObserved).toBe(false)
    const incomplete = event(7, { kind: 'pipeline_stage', stage: 'response_received', details: { incompleteUsage: true } })
    expect(summarizeReplayEvents([...records, usage(6, 2), incomplete], 7).usageObserved).toBe(false)
    expect(summarizeReplayEvents([...records, usage(6, 2)], 6).routeConfirmed).toBe(true)
    const metrics = summarizeReplayEvents([...records, usage(6, 2), send(7), usage(8, 3), send(9, 'y'), usage(10, 4),
      event(11, { kind: 'model_route_switch', failureSummary: 'private-error' })], 11)
    expect(metrics).toMatchObject({ usageObserved: true, totalTokens: 44, partitionPairs: 1, partitionChanges: 0,
      routeSwitches: 1, observedTargets: [{ providerId: 'test', model: 'routed', reasoningEffort: 'high' }] })
    expect(JSON.stringify(metrics)).not.toContain('private-')
  })

  it('reports missing counters, not savings, and compares rubric evidence per task', () => {
    const before = replayRun('passed', 10, 100, 0.8)
    before.quality = { passed: true, score: 1, violations: [],
      breakdown: [{ dimension: 'files', weight: 1, score: 1, detail: 'ok' }] }
    const after = structuredClone(before)
    after.quality!.score = 0.5
    Object.assign(after.metrics, { usageObserved: false, cacheHitTokens: null, cacheMissTokens: null })
    const current = report([after], 'new')
    const comparison = compareReplayReports(current, report([before], 'old'), { strictTaskCoverage: true })
    expect(comparison.promptTokensDelta).toBeNull()
    expect(comparison.taskComparisons).toMatchObject([{ taskId: 'task', before: { qualityScoreMean: 1 },
      after: { usageRunCount: 0, qualityScoreMean: 0.5, totalP50Ms: 100 } }])
    expect(comparison.regressions.join()).toMatch(/usage coverage.*cache coverage.*rubric score/)
    expect(evaluateReplayBudget(current, { maxPromptTokens: 200, maxTotalTokens: 200 }).violations).toHaveLength(2)
    expect(formatReplayReportMarkdown({ ...current, comparison })).toContain('Prompt token delta: n/a')
    after.quality!.breakdown = []
    expect(summarizeReplayRuns([after]).qualityScoreMean).toBeNull()
  })

  it('checks hidden alias changes, fallback and unavailable telemetry in evidence mode', () => {
    const run = replayRun('passed', 100, 200, 0.7)
    run.model = 'pool'
    const target = { providerId: 'local', model: 'one', reasoningEffort: 'high', serviceTier: 'priority' }
    run.quality = { passed: true, score: 1, violations: [],
      breakdown: [{ dimension: 'outputs', weight: 1, score: 1, detail: 'ok' }] }
    Object.assign(run.metrics, { observedTargets: [target], routeConfirmed: true, routeSwitches: 0,
      usageObserved: true, modelRounds: 1 })
    const baseline = report([run], 'baseline')
    baseline.suite.definitionHash = 'a'.repeat(64)
    const strict = { requireModelEvidence: true }
    expect(compareReplayReports(baseline, baseline, strict).regressions).toEqual([])
    for (const changed of [{ model: 'two' }, { providerId: 'other' }, { reasoningEffort: 'low' }, { serviceTier: undefined }]) {
      const current = structuredClone(baseline)
      current.runs[0].metrics.observedTargets = [{ ...target, ...changed }]
      expect(() => compareReplayReports(current, baseline)).toThrow('observed model routes')
      expect(compareReplayReports(current, baseline, { allowModelChange: true }).regressions).toEqual([])
    }
    const unverified = structuredClone(baseline)
    unverified.runs[0].metrics.routeConfirmed = false
    delete unverified.runs[0].quality
    expect(compareReplayReports(unverified, baseline, strict).regressions.join()).toMatch(/rubric.*unstable model/)
    run.metrics.routeSwitches = 1
    expect(compareReplayReports(baseline, baseline, strict).regressions.join()).toContain('unstable model')
    delete run.metrics.observedTargets
    delete run.metrics.usageObserved
    expect(compareReplayReports(baseline, baseline, strict).regressions.join()).toContain('incomplete token usage')
    expect(compareReplayReports(baseline, baseline).regressions).toEqual([])
  })

  it('reports the first nonempty visible output even if streaming begins a round later', () => {
    const text = (seq: number, kind: string, value: string) => observed({ seq, kind, threadId: 'thread_1', turnId: 'turn_1',
      timestamp: new Date(baseTimestamp + seq).toISOString(), item: { ...itemBase('assistant_text'), text: value }
    } as RuntimeEvent, seq * 10)
    expect(summarizeReplayEvents([text(1, 'item_created', ''), text(2, 'item_completed', 'plan'),
      text(3, 'assistant_text_delta', 'done')], 40).ttftMs).toBe(20)
  })

  it('decodes SSE messages across arbitrary chunks', () => {
    const decoder = new SseMessageDecoder()
    const payload = [
      'id: 4',
      'event: turn_completed',
      `data: ${JSON.stringify({
        kind: 'turn_completed',
        seq: 4,
        timestamp: '2026-06-29T00:00:00.000Z',
        threadId: 'thread_1',
        turnId: 'turn_1',
        status: 'completed'
      })}`,
      '',
      ''
    ].join('\n')

    expect(decoder.push(payload.slice(0, 31))).toEqual([])
    expect(decoder.push(payload.slice(31))).toEqual([
      expect.objectContaining({ id: '4', event: 'turn_completed' })
    ])
  })

  it('computes TTFT, tool, SSE, usage, and memory metrics from runtime events', () => {
    const timestamp = (offset: number) => new Date(baseTimestamp + offset).toISOString()
    const events: ObservedReplayEvent[] = [
      observed({
        kind: 'assistant_text_delta',
        seq: 1,
        timestamp: timestamp(100),
        threadId: 'thread_1',
        turnId: 'turn_1',
        item: { ...itemBase('assistant_text'), kind: 'assistant_text', text: 'hello' }
      } as RuntimeEvent, 120, 20),
      observed({
        kind: 'tool_call_started',
        seq: 2,
        timestamp: timestamp(180),
        threadId: 'thread_1',
        turnId: 'turn_1',
        item: {
          ...itemBase('tool_call'),
          kind: 'tool_call',
          toolName: 'read',
          callId: 'call_1',
          toolKind: 'tool_call',
          arguments: { path: 'README.md' }
        }
      } as RuntimeEvent, 200, 20),
      observed({
        kind: 'tool_call_finished',
        seq: 3,
        timestamp: timestamp(430),
        threadId: 'thread_1',
        turnId: 'turn_1',
        item: {
          ...itemBase('tool_result'),
          kind: 'tool_result',
          toolName: 'read',
          callId: 'call_1',
          toolKind: 'tool_call',
          output: { ok: true },
          isError: false
        }
      } as RuntimeEvent, 450, 20),
      observed({
        kind: 'usage',
        seq: 4,
        timestamp: timestamp(500),
        threadId: 'thread_1',
        turnId: 'turn_1',
        usage: {
          promptTokens: 100,
          completionTokens: 20,
          totalTokens: 120,
          cacheHitTokens: 60,
          cacheMissTokens: 40,
          cacheHitRate: 0.6,
          cacheableTokenHitRate: 0.75,
          totalInputTokenHitRate: 0.6,
          turns: 1,
          costUsd: 0.001
        }
      }, 520, 20),
      observed({
        kind: 'turn_completed',
        seq: 5,
        timestamp: timestamp(580),
        threadId: 'thread_1',
        turnId: 'turn_1',
        status: 'completed'
      }, 600, 20)
    ]

    expect(summarizeReplayEvents(events, 600, 256 * 1024 * 1024)).toEqual({
      ttftMs: 120,
      context: { mode: 'unknown', windows: 0, windowResumes: 0, summaries: 0, summaryResumes: 0,
        modelInitiated: 0, summaryModelAttempts: 0, historyReads: 0, controlCalls: 0 },
      costObserved: true,
      usageObserved: true,
      observedTargets: [],
      routeConfirmed: false,
      routeSwitches: 0,
      partitionPairs: 0,
      partitionChanges: 0,
      totalMs: 600,
      assistantChars: 5,
      eventCount: 5,
      errorEvents: 0,
      toolCalls: 1,
      toolSamplesMs: [250],
      wireSamples: [],
      wireAttempts: null,
      cacheObserved: true,
      toolDurationMs: 250,
      toolDurationP95Ms: 250,
      firstToolMs: 200,
      modelRounds: null,
      preparationSamplesMs: [],
      toolToNextRequestSamplesMs: [],
      toolToNextRequestSampleCount: 0,
      toolToNextRequestP50Ms: null,
      toolToNextRequestP95Ms: null,
      sseDelayP50Ms: 20,
      sseDelayP95Ms: 20,
      promptTokens: 100,
      completionTokens: 20,
      totalTokens: 120,
      cacheHitTokens: 60,
      cacheMissTokens: 40,
      cacheHitRate: 0.6,
      cacheableTokenHitRate: 0.75,
      totalInputTokenHitRate: 0.6,
      costUsd: 0.001,
      peakRssBytes: 256 * 1024 * 1024
    })
  })

  it('aggregates reports and identifies material regressions', () => {
    const baselineRun = replayRun('passed', 100, 1_000, 0.8)
    const currentRun = replayRun('passed', 200, 1_800, 0.6)
    const baseline = report([baselineRun], '2026-06-28T00:00:00.000Z')
    const current = report([currentRun], '2026-06-29T00:00:00.000Z')
    const comparison = compareReplayReports(current, baseline)

    expect(comparison.ttftP95MsDelta).toBe(100)
    expect(comparison.totalP95MsDelta).toBe(800)
    expect(comparison.cacheHitRateDelta).toBeCloseTo(-0.2)
    expect(comparison.regressions).toEqual(expect.arrayContaining([
      expect.stringContaining('total latency'),
      expect.stringContaining('cache hit rate')
    ]))
  })

  it('uses per-model comparison tolerances without changing global defaults', () => {
    const baseline = report([replayRun('passed', 100, 1_000, 0.8)], '2026-06-28T00:00:00.000Z')
    const current = report([replayRun('passed', 450, 1_900, 0.8)], '2026-06-29T00:00:00.000Z')
    current.runtime.model = 'local-model'

    const comparison = compareReplayReports(current, baseline, {
      allowModelChange: true,
      defaults: {
        maxSuccessRateDrop: 0.2,
        maxCacheHitRateDrop: 0.25
      },
      models: {
        'local-model': {
          maxTtftRelativeIncrease: 5,
          maxTotalRelativeIncrease: 5
        }
      }
    })

    expect(comparison.model).toBe('local-model')
    expect(comparison.policy.maxTtftRelativeIncrease).toBe(5)
    expect(comparison.policy.maxSuccessRateDrop).toBe(0.2)
    expect(comparison.policy.maxCacheHitRateDrop).toBe(0.25)
    expect(comparison.regressions).not.toEqual(expect.arrayContaining([
      expect.stringContaining('TTFT'),
      expect.stringContaining('total latency')
    ]))
  })

  it('applies comparison policies to each effective model in a mixed-model suite', () => {
    const baselineFast = replayRun('passed', 100, 1_000, 0.8)
    Object.assign(baselineFast, { id: 'fast#1', taskId: 'fast', model: 'fast-model' })
    const baselineAccurate = replayRun('passed', 100, 1_000, 0.8)
    Object.assign(baselineAccurate, { id: 'accurate#1', taskId: 'accurate', model: 'accurate-model' })
    const currentFast = replayRun('passed', 450, 1_900, 0.8)
    Object.assign(currentFast, { id: 'fast#1', taskId: 'fast', model: 'fast-model' })
    const currentAccurate = replayRun('passed', 500, 2_000, 0.8)
    Object.assign(currentAccurate, { id: 'accurate#1', taskId: 'accurate', model: 'accurate-model' })

    const baseline = report([baselineFast, baselineAccurate], '2026-06-28T00:00:00.000Z')
    const current = report([currentFast, currentAccurate], '2026-06-29T00:00:00.000Z')
    const comparison = compareReplayReports(current, baseline, {
      models: {
        'fast-model': {
          maxTtftRelativeIncrease: 5,
          maxTotalRelativeIncrease: 5
        }
      }
    })

    expect(comparison.model).toBeUndefined()
    expect(comparison.modelComparisons.map((entry) => entry.model)).toEqual([
      'accurate-model',
      'fast-model'
    ])
    expect(comparison.regressions).toEqual(expect.arrayContaining([
      expect.stringContaining('[model accurate-model] TTFT'),
      expect.stringContaining('[model accurate-model] total latency')
    ]))
    expect(comparison.regressions).not.toEqual(expect.arrayContaining([
      expect.stringContaining('[model fast-model]')
    ]))
  })

  it('supports explicit token and memory regression thresholds', () => {
    const baseline = report([replayRun('passed', 100, 1_000, 0.8)], '2026-06-28T00:00:00.000Z')
    const current = report([replayRun('passed', 100, 1_000, 0.8)], '2026-06-29T00:00:00.000Z')
    baseline.summary.promptTokens = 1_000
    current.summary.promptTokens = 1_500
    baseline.summary.peakRssBytes = 100_000
    current.summary.peakRssBytes = 200_000

    const comparison = compareReplayReports(current, baseline, {
      defaults: {
        maxPromptTokensRelativeIncrease: 0.1,
        maxPromptTokensAbsoluteIncrease: 100,
        maxPeakRssRelativeIncrease: 0.1,
        maxPeakRssAbsoluteIncreaseBytes: 10_000
      }
    })

    expect(comparison.regressions).toEqual(expect.arrayContaining([
      expect.stringContaining('prompt tokens'),
      expect.stringContaining('peak RSS')
    ]))
  })

  it('evaluates process peak RSS only through suite defaults', () => {
    const baseline = report([replayRun('passed', 100, 1_000, 0.8)], '2026-06-28T00:00:00.000Z')
    const current = report([replayRun('passed', 100, 1_000, 0.8)], '2026-06-29T00:00:00.000Z')
    baseline.runtime.model = 'local-model'
    current.runtime.model = 'local-model'
    baseline.summary.peakRssBytes = 100
    current.summary.peakRssBytes = 1_000

    const comparison = compareReplayReports(current, baseline, {
      defaults: { maxPeakRssAbsoluteIncreaseBytes: 100 }
    })

    expect(comparison.regressions).toEqual(expect.arrayContaining([
      expect.stringContaining('peak RSS')
    ]))
    expect(comparison.modelComparisons[0]).not.toHaveProperty('peakRssBytesDelta')
    expect(() => compareReplayReports(current, baseline, {
      models: {
        'local-model': { maxPeakRssAbsoluteIncreaseBytes: 1 }
      }
    })).toThrow()
  })

  it('enforces absolute token and memory thresholds when the baseline is zero', () => {
    const baseline = report([replayRun('passed', 100, 1_000, 0.8)], '2026-06-28T00:00:00.000Z')
    const current = report([replayRun('passed', 100, 1_000, 0.8)], '2026-06-29T00:00:00.000Z')
    baseline.summary.promptTokens = 0
    current.summary.promptTokens = 150
    baseline.summary.peakRssBytes = 0
    current.summary.peakRssBytes = 20_000

    const comparison = compareReplayReports(current, baseline, {
      defaults: {
        maxPromptTokensAbsoluteIncrease: 100,
        maxPeakRssAbsoluteIncreaseBytes: 10_000
      }
    })

    expect(comparison.regressions).toEqual(expect.arrayContaining([
      expect.stringContaining('prompt tokens'),
      expect.stringContaining('peak RSS')
    ]))
  })

  it('treats a positive increase from zero as a relative regression', () => {
    const baseline = report([replayRun('passed', 100, 1_000, 0.8)], '2026-06-28T00:00:00.000Z')
    const current = report([replayRun('passed', 100, 1_000, 0.8)], '2026-06-29T00:00:00.000Z')
    baseline.summary.promptTokens = 0
    current.summary.promptTokens = 10
    baseline.summary.costUsd = 0
    current.summary.costUsd = 0.01

    const comparison = compareReplayReports(current, baseline, {
      defaults: { maxPromptTokensRelativeIncrease: 0 }
    })

    expect(comparison.regressions).toEqual(expect.arrayContaining([
      expect.stringContaining('prompt tokens'),
      expect.stringContaining('cost increased')
    ]))
  })

  it('rejects an incompatible baseline unless model changes are explicit', () => {
    const baseline = report([replayRun('passed', 100, 1_000, 0.8)], '2026-06-28T00:00:00.000Z')
    const current = report([replayRun('passed', 100, 1_000, 0.8)], '2026-06-29T00:00:00.000Z')
    baseline.runtime.model = 'model-a'
    current.runtime.model = 'model-b'

    expect(() => compareReplayReports(current, baseline)).toThrow('runtime model')
    expect(() => compareReplayReports(current, baseline, {
      allowModelChange: true
    })).not.toThrow()

    current.suite.taskCount += 1
    expect(() => compareReplayReports(current, baseline, {
      allowModelChange: true
    })).toThrow('task count')
  })

  it('rejects comparisons recorded with different concurrency', () => {
    const baseline = report([replayRun('passed', 100, 1_000, 0.8)], '2026-06-28T00:00:00.000Z')
    const current = report([replayRun('passed', 100, 1_000, 0.8)], '2026-06-29T00:00:00.000Z')
    baseline.suite.concurrency = 1
    current.suite.concurrency = 2

    expect(() => compareReplayReports(current, baseline)).toThrow('concurrency')
  })

  it('rejects comparisons recorded with different thread retention', () => {
    const baseline = report([replayRun('passed', 100, 1_000, 0.8)], '2026-06-28T00:00:00.000Z')
    const current = report([replayRun('passed', 100, 1_000, 0.8)], '2026-06-29T00:00:00.000Z')
    baseline.suite.keepThreads = false
    current.suite.keepThreads = true

    expect(() => compareReplayReports(current, baseline)).toThrow('thread retention')
  })

  it('rejects reports whose normalized suite definitions differ', () => {
    const baseline = report([replayRun('passed', 100, 1_000, 0.8)], '2026-06-28T00:00:00.000Z')
    const current = report([replayRun('passed', 100, 1_000, 0.8)], '2026-06-29T00:00:00.000Z')
    baseline.suite.definitionHash = 'a'.repeat(64)
    current.suite.definitionHash = 'b'.repeat(64)

    expect(() => compareReplayReports(current, baseline)).toThrow('suite definition')
  })

  it('fingerprints semantic suite inputs while leaving model changes to policy', () => {
    const baseline = ReplaySuiteSchema.parse({
      version: 1,
      name: 'fingerprint',
      defaults: { model: 'model-a', timeoutMs: 1_000 },
      tasks: [{ id: 'task', prompt: 'same prompt', model: 'task-model-a' }]
    })
    const modelChanged = ReplaySuiteSchema.parse({
      version: 1,
      name: 'fingerprint',
      defaults: { model: 'model-b', timeoutMs: 1_000 },
      tasks: [{ id: 'task', prompt: 'same prompt', model: 'task-model-b' }]
    })
    const promptChanged = ReplaySuiteSchema.parse({
      version: 1,
      name: 'fingerprint',
      defaults: { model: 'model-b', timeoutMs: 1_000 },
      tasks: [{ id: 'task', prompt: 'changed prompt', model: 'task-model-b' }]
    })

    expect(replaySuiteDefinitionHash(baseline, baseline.tasks)).toBe(
      replaySuiteDefinitionHash(modelChanged, modelChanged.tasks)
    )
    expect(replaySuiteDefinitionHash(baseline, baseline.tasks)).not.toBe(
      replaySuiteDefinitionHash(promptChanged, promptChanged.tasks)
    )
  })

})

function replayRun(
  status: ReplayRunResult['status'],
  ttftMs: number,
  totalMs: number,
  cacheHitRate: number
): ReplayRunResult {
  return {
    id: 'task#1',
    taskId: 'task',
    iteration: 1,
    tags: [],
    status,
    failureReasons: [],
    metrics: {
      ttftMs,
      totalMs,
      assistantChars: 10,
      eventCount: 5,
      errorEvents: 0,
      toolCalls: 0,
      toolDurationMs: 0,
      toolDurationP95Ms: null,
      sseDelayP50Ms: 10,
      sseDelayP95Ms: 20,
      promptTokens: 100,
      completionTokens: 20,
      totalTokens: 120,
      cacheHitTokens: cacheHitRate * 100,
      cacheMissTokens: (1 - cacheHitRate) * 100,
      cacheHitRate,
      cacheableTokenHitRate: cacheHitRate,
      totalInputTokenHitRate: cacheHitRate,
      costUsd: 0.001,
      peakRssBytes: 100
    }
  }
}

function report(runs: ReplayRunResult[], generatedAt: string): ReplayReport {
  return {
    version: 1,
    generatedAt,
    suite: { name: 'test', taskCount: runs.length, repeat: 1 },
    runtime: { baseUrl: 'http://127.0.0.1', startedAt: generatedAt },
    summary: summarizeReplayRuns(runs),
    runs
  }
}
