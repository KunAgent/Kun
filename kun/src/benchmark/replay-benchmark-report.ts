import { formatSessionWindows } from './replay-session.js'
import { formatWireSummary } from './replay-wire-timing.js'
import { createHash } from 'node:crypto'
import { formatReplayContext } from './replay-context.js'
import { completeCost, costSummary, completeTokens, hasCache, hasUsage, qualityScore, targetKey, tokenSummary } from './replay-evidence.js'

import {
  ReplayBudgetSchema,
  ReplayComparisonPolicySchema,
  ReplayComparisonThresholdsSchema,
  summarizeReplayRuns
} from './replay-benchmark-runner.js'
import type {
  ReplayBudget,
  ReplayBudgetEvaluation,
  ReplayBudgetViolation,
  ReplayComparison,
  ReplayComparisonPolicy,
  ReplayComparisonThresholds,
  ReplayModelComparison,
  ReplayReport,
  ReplayReportSummary,
  ReplayRunResult,
  ReplaySuite,
  ReplaySummaryComparison,
  ReplayTask
} from './replay-benchmark-runner.js'
import {
  addMaximumViolation,
  addMinimumViolation,
  appendList,
  formatBytes,
  formatOptionalMs,
  formatOptionalPercent,
  formatPercent,
  formatSignedFixed,
  formatSignedNumber,
  formatSignedOptionalMs,
  formatSignedOptionalPercent,
  formatSignedPercent,
  isIncreaseRegression,
  nullableDelta
} from './replay-benchmark-quality.js'

export function parseReplayComparisonPolicy(input: unknown): ReplayComparisonPolicy {
  return ReplayComparisonPolicySchema.parse(input ?? {})
}

export function compareReplayReports(
  current: ReplayReport,
  baseline: ReplayReport,
  policyInput: unknown = {}
): ReplayComparison {
  const configuredPolicy = parseReplayComparisonPolicy(policyInput)
  const pairs = assertReplayReportsComparable(current, baseline, configuredPolicy)
  const groupedPairs = groupReplayRunPairsByCurrentModel(pairs, current, baseline)
  const modelComparisons = [...groupedPairs.values()]
    .sort((left, right) => (left.model ?? '').localeCompare(right.model ?? ''))
    .map((group): ReplayModelComparison => {
      const policy = replayComparisonThresholdsForModel(configuredPolicy, group.model)
      const { peakRssBytesDelta: _peakRss, ...metrics } = compareReplaySummaries(
        groupedPairs.size === 1 ? current.summary : summarizeReplayRuns(group.currentRuns),
        groupedPairs.size === 1 ? baseline.summary : summarizeReplayRuns(group.baselineRuns),
        policy,
        { includePeakRss: false }
      )
      return {
        ...(group.model ? { model: group.model } : {}),
        baselineModels: [...group.baselineModels].sort(),
        runCount: group.currentRuns.length,
        policy,
        ...metrics
      }
    })
  const onlyModel = modelComparisons.length === 1 ? modelComparisons[0] : undefined
  const policy = onlyModel?.policy ?? ReplayComparisonThresholdsSchema.parse(configuredPolicy.defaults)
  const globalPolicy = ReplayComparisonThresholdsSchema.parse(configuredPolicy.defaults)
  const metrics = compareReplaySummaries(current.summary, baseline.summary, globalPolicy)
  const modelRegressions = modelComparisons.flatMap((comparison) =>
    comparison.regressions.map((regression) =>
      modelComparisons.length === 1
        ? regression
        : `[model ${comparison.model ?? 'unknown'}] ${regression}`
    )
  )
  const tasks = configuredPolicy.strictTaskCoverage || configuredPolicy.requireModelEvidence ? compareTasks(pairs) : undefined
  const regressions = [
    ...modelRegressions,
    ...(configuredPolicy.requireModelEvidence ? evidenceGaps(current, baseline) : []),
    ...(tasks?.regressions ?? []),
    ...metrics.regressions.filter((regression) => regression.startsWith('peak RSS'))
  ]
  return {
    baselineGeneratedAt: baseline.generatedAt,
    ...(onlyModel?.model ? { model: onlyModel.model } : {}),
    policy,
    modelComparisons,
    ...(tasks ? { taskComparisons: tasks.comparisons } : {}),
    ...metrics,
    regressions
  }
}

// Opt-in for A/B runs. The normal comparison still accepts older reports and
// can compare different models when explicitly requested by policy.
function evidenceGaps(current: ReplayReport, baseline: ReplayReport): string[] {
  const gaps = new Set<string>()
  const targets = new Map<string, string>()
  for (const [side, report] of [['before', baseline], ['after', current]] as const) {
    if (!report.suite.definitionHash) gaps.add(`${side}: missing suite definition`)
    for (const run of report.runs) {
      const { taskId, iteration, metrics, status } = run
      const label = `${side} ${taskId}#${iteration}`
      if (status !== 'passed') gaps.add(`${label}: not passed`)
      if (qualityScore(run) === null || !run.quality?.passed) gaps.add(`${label}: missing or failed rubric`)
      if (!metrics.modelRounds) gaps.add(`${label}: missing model sends`)
      if (metrics.ttftMs == null) gaps.add(`${label}: missing first text`)
      if (!metrics.usageObserved || !hasUsage(metrics)) gaps.add(`${label}: incomplete token usage`)
      const target = metrics.observedTargets?.[0]
      if (metrics.routeConfirmed !== true || !target?.model || !target.providerId || !target.reasoningEffort || metrics.observedTargets?.length !== 1 ||
          metrics.routeSwitches !== 0) {
        gaps.add(`${label}: missing or unstable model route`)
      } else {
        const key = targetKey(target)
        if (targets.has(taskId) && targets.get(taskId) !== key) gaps.add(`[task ${taskId}] model route varied`)
        targets.set(taskId, key)
      }
    }
  }
  return [...gaps]
}

// Compare counts across repeats, not individual outcomes: a flaky task may
// pass on different iterations. Fewer handoffs within one run can be a win.
function compareTasks(pairs: ReplayRunPair[]) {
  const tasks = new Map<string, ReplayRunPair[]>()
  for (const pair of pairs) {
    const entries = tasks.get(pair.current.taskId) ?? []
    entries.push(pair)
    tasks.set(pair.current.taskId, entries)
  }
  const regressions: string[] = []
  const comparisons = Array.from(tasks, ([taskId, entries]) => {
    const delta = { passed: 0, handoffs: 0, text: 0, firstTool: 0, usage: 0, cache: 0, cost: 0, quality: 0, dispatch: 0, toolTiming: 0 }
    for (const { baseline, current } of entries) {
      for (const [run, sign] of [[baseline, -1], [current, 1]] as const) {
        if (run.status === 'passed') delta.passed += sign
        if (run.metrics.toolToNextRequestSamplesMs?.length) delta.handoffs += sign
        if (run.metrics.ttftMs != null) delta.text += sign
        if (run.metrics.firstToolMs != null) delta.firstTool += sign
        if (run.metrics.wireAttempts != null) delta.dispatch += sign
        if (run.metrics.toolCalls && run.metrics.toolSamplesMs?.length === run.metrics.toolCalls) delta.toolTiming += sign
        if (hasUsage(run.metrics)) delta.usage += sign
        if (hasCache(run.metrics)) delta.cache += sign
        if (run.metrics.costObserved === true) delta.cost += sign
        if (qualityScore(run) !== null) delta.quality += sign
      }
    }
    for (const [name, change] of Object.entries(delta)) {
      if (change < 0) regressions.push(`[task ${taskId}] ${name} coverage dropped by ${-change} run(s)`)
    }
    const before = summarizeReplayRuns(entries.map(pair => pair.baseline))
    const after = summarizeReplayRuns(entries.map(pair => pair.current))
    if (!delta.quality && before.qualityScoreMean != null && after.qualityScoreMean != null &&
        after.qualityScoreMean + 1e-10 < before.qualityScoreMean) {
      regressions.push(`[task ${taskId}] rubric score dropped`)
    }
    return { taskId, before, after }
  })
  return { comparisons, regressions }
}

export function compareReplaySummaries(
  current: ReplayReportSummary,
  baseline: ReplayReportSummary,
  policy: ReplayComparisonThresholds,
  options: { includePeakRss?: boolean } = {}
): ReplaySummaryComparison {
  const successRateDelta = current.successRate - baseline.successRate
  const ttftP95MsDelta = nullableDelta(current.ttftP95Ms, baseline.ttftP95Ms)
  const totalP95MsDelta = nullableDelta(current.totalP95Ms, baseline.totalP95Ms)
  const currentGap = current.toolToNextRequestP95Ms ?? null
  const baselineGap = baseline.toolToNextRequestP95Ms ?? null
  const toolToNextRequestP95MsDelta = nullableDelta(currentGap, baselineGap)
  const cacheHitRateDelta = nullableDelta(current.cacheHitRate, baseline.cacheHitRate)
  const peakRssBytesDelta = nullableDelta(current.peakRssBytes, baseline.peakRssBytes)
  const regressions: string[] = []
  if (successRateDelta < -policy.maxSuccessRateDrop) {
    regressions.push(`success rate dropped by ${formatPercent(-successRateDelta)}`)
  }
  if (isIncreaseRegression(
    current.ttftP95Ms,
    baseline.ttftP95Ms,
    policy.maxTtftRelativeIncrease,
    policy.maxTtftAbsoluteIncreaseMs
  )) {
    regressions.push(`TTFT p95 increased by ${ttftP95MsDelta}ms`)
  }
  if (isIncreaseRegression(
    current.totalP95Ms,
    baseline.totalP95Ms,
    policy.maxTotalRelativeIncrease,
    policy.maxTotalAbsoluteIncreaseMs
  )) {
    regressions.push(`total latency p95 increased by ${totalP95MsDelta}ms`)
  }
  const gapRatio = policy.maxToolToNextRequestRelativeIncrease
  const gapMs = policy.maxToolToNextRequestAbsoluteIncreaseMs
  if (gapRatio !== undefined || gapMs !== undefined) {
    if (currentGap === null || baselineGap === null) {
      regressions.push('tool to next request p95 unavailable for comparison')
    } else if (isIncreaseRegression(currentGap, baselineGap, gapRatio, gapMs)) {
      regressions.push(`tool to next request p95 increased by ${toolToNextRequestP95MsDelta}ms`)
    }
  }
  if (cacheHitRateDelta !== null && cacheHitRateDelta < -policy.maxCacheHitRateDrop) {
    regressions.push(`cache hit rate dropped by ${formatPercent(-cacheHitRateDelta)}`)
  }
  const costKnown = completeCost(current) && completeCost(baseline)
  if (!costKnown && policy.maxCostAbsoluteIncreaseUsd !== undefined) {
    regressions.push('USD cost unavailable for comparison')
  } else if (costKnown && isIncreaseRegression(
    current.costUsd,
    baseline.costUsd,
    policy.maxCostRelativeIncrease,
    policy.maxCostAbsoluteIncreaseUsd
  )) {
    regressions.push(`cost increased by $${(current.costUsd - baseline.costUsd).toFixed(6)}`)
  }
  const tokensKnown = completeTokens(current) && completeTokens(baseline)
  if (policy.maxPromptTokensRelativeIncrease !== undefined || policy.maxPromptTokensAbsoluteIncrease !== undefined) {
    if (!tokensKnown) regressions.push('prompt tokens unavailable for comparison')
    else if (isIncreaseRegression(current.promptTokens, baseline.promptTokens,
      policy.maxPromptTokensRelativeIncrease, policy.maxPromptTokensAbsoluteIncrease)) {
      regressions.push(`prompt tokens increased by ${current.promptTokens - baseline.promptTokens}`)
    }
  }
  if (
    options.includePeakRss !== false &&
    (policy.maxPeakRssRelativeIncrease !== undefined ||
      policy.maxPeakRssAbsoluteIncreaseBytes !== undefined) &&
    isIncreaseRegression(
      current.peakRssBytes,
      baseline.peakRssBytes,
      policy.maxPeakRssRelativeIncrease,
      policy.maxPeakRssAbsoluteIncreaseBytes
    )
  ) {
    regressions.push(`peak RSS increased by ${formatBytes(peakRssBytesDelta ?? 0)}`)
  }
  return {
    successRateDelta,
    ttftP50MsDelta: nullableDelta(current.ttftP50Ms, baseline.ttftP50Ms),
    ttftP95MsDelta,
    totalP50MsDelta: nullableDelta(current.totalP50Ms, baseline.totalP50Ms),
    totalP95MsDelta,
    toolDurationP95MsDelta: nullableDelta(current.toolDurationP95Ms, baseline.toolDurationP95Ms),
    toolToNextRequestP50MsDelta: nullableDelta(current.toolToNextRequestP50Ms ?? null, baseline.toolToNextRequestP50Ms ?? null),
    toolToNextRequestP95MsDelta,
    sseDelayP95MsDelta: nullableDelta(current.sseDelayP95Ms, baseline.sseDelayP95Ms),
    promptTokensDelta: tokensKnown ? current.promptTokens - baseline.promptTokens : null,
    cacheHitRateDelta,
    costUsdDelta: costKnown ? current.costUsd - baseline.costUsd : null,
    peakRssBytesDelta,
    regressions
  }
}

export type ReplayRunPair = { current: ReplayRunResult; baseline: ReplayRunResult }

export function assertReplayReportsComparable(
  current: ReplayReport,
  baseline: ReplayReport,
  policy: ReplayComparisonPolicy
): ReplayRunPair[] {
  const mismatches: string[] = []
  if (!!current.suite.sameThread !== !!baseline.suite.sameThread) mismatches.push('session mode')
  if (current.suite.name !== baseline.suite.name) mismatches.push('suite name')
  if (current.suite.taskCount !== baseline.suite.taskCount) mismatches.push('task count')
  if (current.suite.repeat !== baseline.suite.repeat) mismatches.push('repeat count')
  if ((current.suite.concurrency ?? 1) !== (baseline.suite.concurrency ?? 1)) mismatches.push('concurrency')
  if ((current.suite.keepThreads ?? false) !== (baseline.suite.keepThreads ?? false)) mismatches.push('thread retention')
  if ((current.suite.tag ?? '') !== (baseline.suite.tag ?? '')) mismatches.push('tag filter')
  if (
    (current.suite.definitionHash || baseline.suite.definitionHash) &&
    current.suite.definitionHash !== baseline.suite.definitionHash
  ) {
    mismatches.push('suite definition')
  }

  const currentByKey = replayRunsByIdentity(current.runs)
  const baselineByKey = replayRunsByIdentity(baseline.runs)
  const currentKeys = [...currentByKey.keys()].sort()
  const baselineKeys = [...baselineByKey.keys()].sort()
  if (currentByKey.size !== current.runs.length || baselineByKey.size !== baseline.runs.length) {
    mismatches.push('duplicate task iterations')
  } else if (currentKeys.length !== baselineKeys.length || currentKeys.some((key, index) => key !== baselineKeys[index])) {
    mismatches.push('task iterations')
  }

  const pairs = currentKeys.flatMap((key): ReplayRunPair[] => {
    const currentRun = currentByKey.get(key)
    const baselineRun = baselineByKey.get(key)
    return currentRun && baselineRun ? [{ current: currentRun, baseline: baselineRun }] : []
  })
  if (!policy.allowModelChange && pairs.some((pair) =>
    effectiveReplayRunModel(pair.current, current) !== effectiveReplayRunModel(pair.baseline, baseline)
  )) {
    mismatches.push('runtime model selection')
  }
  if (!policy.allowModelChange && pairs.some(({ current, baseline }) => {
    const left = current.metrics.observedTargets
    const right = baseline.metrics.observedTargets
    // An old report may have no route telemetry. Never treat missing usage
    // after a failure as a model change; coverage is evaluated independently.
    if (!left?.length || !right?.length) return false
    return JSON.stringify(left.map(targetKey).sort()) !== JSON.stringify(right.map(targetKey).sort()) ||
      (current.metrics.routeSwitches ?? 0) !== (baseline.metrics.routeSwitches ?? 0)
  })) mismatches.push('observed model routes')
  if (mismatches.length > 0) {
    throw new Error(`replay baseline is not comparable: ${mismatches.join(', ')} differ`)
  }
  return pairs
}

export function replayRunsByIdentity(runs: ReplayRunResult[]): Map<string, ReplayRunResult> {
  return new Map(runs.map((run) => [`${run.taskId}\u0000${run.iteration}`, run]))
}

export function effectiveReplayRunModel(run: ReplayRunResult, report: ReplayReport): string | undefined {
  return run.model ?? report.runtime.model
}

export function replayComparisonThresholdsForModel(
  policy: ReplayComparisonPolicy,
  model: string | undefined
): ReplayComparisonThresholds {
  return ReplayComparisonThresholdsSchema.parse({
    ...policy.defaults,
    ...(model ? policy.models[model] : {})
  })
}

export function groupReplayRunPairsByCurrentModel(
  pairs: ReplayRunPair[],
  currentReport: ReplayReport,
  baselineReport: ReplayReport
): Map<string, {
    model?: string
    baselineModels: Set<string>
    currentRuns: ReplayRunResult[]
    baselineRuns: ReplayRunResult[]
  }> {
  const groups = new Map<string, {
    model?: string
    baselineModels: Set<string>
    currentRuns: ReplayRunResult[]
    baselineRuns: ReplayRunResult[]
  }>()
  for (const pair of pairs) {
    const model = effectiveReplayRunModel(pair.current, currentReport)
    const key = model ?? ''
    const group = groups.get(key) ?? {
      ...(model ? { model } : {}),
      baselineModels: new Set<string>(),
      currentRuns: [],
      baselineRuns: []
    }
    group.currentRuns.push(pair.current)
    group.baselineRuns.push(pair.baseline)
    group.baselineModels.add(effectiveReplayRunModel(pair.baseline, baselineReport) ?? 'unknown')
    groups.set(key, group)
  }
  return groups
}

export function replaySuiteDefinitionHash(suite: ReplaySuite, tasks: ReplayTask[]): string {
  const defaultsWithoutModel = { ...suite.defaults }
  delete defaultsWithoutModel.model
  const tasksWithoutModel = tasks.map((task) => {
    const next = { ...task }
    delete next.model
    return next
  })
  return createHash('sha256')
    .update(JSON.stringify(canonicalizeReplayDefinition({
      version: suite.version,
      ...(suite.sameThread ? { sameThread: true } : {}),
      defaults: defaultsWithoutModel,
      tasks: tasksWithoutModel
    })))
    .digest('hex')
}

export function canonicalizeReplayDefinition(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalizeReplayDefinition)
  if (!value || typeof value !== 'object') return value
  const output: Record<string, unknown> = {}
  for (const key of Object.keys(value as Record<string, unknown>).sort()) {
    const child = (value as Record<string, unknown>)[key]
    if (child !== undefined) output[key] = canonicalizeReplayDefinition(child)
  }
  return output
}

export function parseReplayBudget(input: unknown): ReplayBudget {
  return ReplayBudgetSchema.parse(input)
}

export function evaluateReplayBudget(report: ReplayReport, budgetInput: unknown): ReplayBudgetEvaluation {
  const budget = parseReplayBudget(budgetInput)
  const { summary } = report
  const violations: ReplayBudgetViolation[] = []

  addMinimumViolation(violations, 'successRate', summary.successRate, budget.minSuccessRate)
  addMaximumViolation(violations, 'ttftP95Ms', summary.ttftP95Ms, budget.maxTtftP95Ms)
  addMaximumViolation(violations, 'totalP95Ms', summary.totalP95Ms, budget.maxTotalP95Ms)
  addMaximumViolation(violations, 'toolDurationP95Ms', summary.toolDurationP95Ms, budget.maxToolDurationP95Ms)
  addMaximumViolation(violations, 'toolToNextRequestP95Ms', summary.toolToNextRequestP95Ms ?? null, budget.maxToolToNextRequestP95Ms)
  addMaximumViolation(violations, 'sseDelayP95Ms', summary.sseDelayP95Ms, budget.maxSseDelayP95Ms)
  addMaximumViolation(violations, 'promptTokens', completeTokens(summary) ? summary.promptTokens : null, budget.maxPromptTokens)
  addMaximumViolation(violations, 'totalTokens', completeTokens(summary) ? summary.totalTokens : null, budget.maxTotalTokens)
  addMinimumViolation(violations, 'cacheHitRate', summary.cacheHitRate, budget.minCacheHitRate)
  addMinimumViolation(violations, 'cacheableTokenHitRate', summary.cacheableTokenHitRate, budget.minCacheableTokenHitRate)
  addMinimumViolation(violations, 'totalInputTokenHitRate', summary.totalInputTokenHitRate, budget.minTotalInputTokenHitRate)
  addMaximumViolation(violations, 'costUsd', completeCost(summary) ? summary.costUsd : null, budget.maxCostUsd)
  addMaximumViolation(violations, 'peakRssBytes', summary.peakRssBytes, budget.maxPeakRssBytes)

  return { passed: violations.length === 0, violations }
}

export function formatReplayReportMarkdown(report: ReplayReport): string {
  const lines = [
    `# Replay Benchmark Report`,
    '',
    `- Suite: ${report.suite.name}`,
    `- Generated: ${report.generatedAt}`,
    `- Runtime: ${report.runtime.baseUrl}`,
    `- Model: ${report.runtime.model ?? 'n/a'}`,
    `- Runs: ${report.summary.passed}/${report.summary.runCount} passed (${formatPercent(report.summary.successRate)})`,
    `- TTFT p50/p95: ${formatOptionalMs(report.summary.ttftP50Ms)} / ${formatOptionalMs(report.summary.ttftP95Ms)}`,
    `- Total p50/p95: ${formatOptionalMs(report.summary.totalP50Ms)} / ${formatOptionalMs(report.summary.totalP95Ms)}`,
    `- Tool p95: ${formatOptionalMs(report.summary.toolDurationP95Ms)} (n=${report.summary.toolSampleCount ?? 'n/a'})`,
    `- First tool observed p50/p95: ${formatOptionalMs(report.summary.firstToolP50Ms ?? null)} / ${formatOptionalMs(report.summary.firstToolP95Ms ?? null)}`,
    `- Model rounds p50/p95: ${report.summary.modelRoundsP50 ?? 'n/a'} / ${report.summary.modelRoundsP95 ?? 'n/a'}`,
    `- Physical sends p50/p95: ${report.summary.wireAttemptsP50 ?? 'n/a'} / ${report.summary.wireAttemptsP95 ?? 'n/a'}`,
    ...formatWireSummary(report.summary.wire).map(line => `- ${line}`),
    ...formatSessionWindows(report).map(line => `- ${line}`),
    `- Step preparation p50/p95: ${formatOptionalMs(report.summary.preparationP50Ms ?? null)} / ${formatOptionalMs(report.summary.preparationP95Ms ?? null)} (n=${report.summary.preparationSampleCount ?? 'n/a'})`,
    `- Tool to next request (pre_send) p50/p95: ${formatOptionalMs(report.summary.toolToNextRequestP50Ms ?? null)} / ${formatOptionalMs(report.summary.toolToNextRequestP95Ms ?? null)} (n=${report.summary.toolToNextRequestSampleCount ?? 'n/a'})`,
    `- SSE delay p95: ${formatOptionalMs(report.summary.sseDelayP95Ms)}`,
    `- Tokens: ${tokenSummary(report.summary)}`,
    `- Rubric score: ${formatOptionalPercent(report.summary.qualityScoreMean ?? null)} (n=${report.summary.qualitySampleCount ?? 0})`,
    `- Prompt partition changes: ${report.summary.partitionPairs ? `${report.summary.partitionChanges}/${report.summary.partitionPairs} adjacent sends` : 'n/a'}`,
    `- Cache hit: ${formatOptionalPercent(report.summary.cacheHitRate)} (${report.summary.cacheRunCount ?? 'n/a'}/${report.summary.runCount} runs)`,
    `- Cost: ${costSummary(report.summary)}`,
    ...formatReplayContext(report.runs).map(line => `- ${line}`),
    `- Peak RSS: ${report.summary.peakRssBytes === null ? 'n/a' : formatBytes(report.summary.peakRssBytes)}`,
    ''
  ]
  if (report.comparison) {
    lines.push('## Baseline Comparison', '')
    lines.push(`- Baseline: ${report.comparison.baselineGeneratedAt}`)
    lines.push(`- Comparison model: ${report.comparison.model ?? 'n/a'}`)
    lines.push(`- Success rate delta: ${formatSignedPercent(report.comparison.successRateDelta)}`)
    lines.push(`- TTFT p50/p95 delta: ${formatSignedOptionalMs(report.comparison.ttftP50MsDelta ?? null)} / ${formatSignedOptionalMs(report.comparison.ttftP95MsDelta)}`)
    lines.push(`- Total p50/p95 delta: ${formatSignedOptionalMs(report.comparison.totalP50MsDelta ?? null)} / ${formatSignedOptionalMs(report.comparison.totalP95MsDelta)}`)
    lines.push(`- Tool p95 delta: ${formatSignedOptionalMs(report.comparison.toolDurationP95MsDelta ?? null)}`)
    lines.push(`- Tool to next request p50/p95 delta: ${formatSignedOptionalMs(report.comparison.toolToNextRequestP50MsDelta ?? null)} / ${formatSignedOptionalMs(report.comparison.toolToNextRequestP95MsDelta ?? null)}`)
    lines.push(`- SSE delay p95 delta: ${formatSignedOptionalMs(report.comparison.sseDelayP95MsDelta ?? null)}`)
    lines.push(`- Prompt token delta: ${report.comparison.promptTokensDelta == null ? 'n/a' : formatSignedNumber(report.comparison.promptTokensDelta)}`)
    lines.push(`- Cache hit delta: ${formatSignedOptionalPercent(report.comparison.cacheHitRateDelta)}`)
    lines.push(report.comparison.costUsdDelta == null ? '- Cost delta: n/a' : `- Cost delta: $${formatSignedFixed(report.comparison.costUsdDelta, 6)}`)
    lines.push('')
    appendList(lines, 'Regressions', report.comparison.regressions)
  }
  if (report.budget) {
    lines.push('## Budget Gate', '')
    lines.push(`- Result: ${report.budget.passed ? 'passed' : 'failed'}`)
    lines.push('')
    appendList(lines, 'Violations', report.budget.violations.map((violation) => violation.message))
  }
  lines.push('## Failed Runs', '')
  const failedRuns = report.runs.filter((run) => run.status !== 'passed')
  if (failedRuns.length === 0) {
    lines.push('- None')
  } else {
    for (const run of failedRuns) {
      lines.push(`- ${run.id}: ${run.status}${run.failureReasons.length ? ` - ${run.failureReasons.join('; ')}` : ''}`)
    }
  }
  lines.push('')
  return `${lines.join('\n').trimEnd()}\n`
}
