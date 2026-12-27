// Compare saved v1 reports without building dist, starting a runtime or calling a provider.
import { readFile } from 'node:fs/promises'
import { runnerImport } from 'vite'

const [before, after, ...extra] = process.argv.slice(2)
const requireModelEvidence = extra.length === 1 && extra[0] === '--require-evidence'
if (!before || !after || (extra.length && !requireModelEvidence)) {
  console.error('Usage (from kun): node src/benchmark/replay-compare.mjs BEFORE.json AFTER.json [--require-evidence]')
  process.exit(2)
}

const { module: { summarizeReplayRuns, compareReplayReports } } = await runnerImport(
  './src/benchmark/replay-benchmark.ts', { configFile: false }
)

async function load(path) {
  const report = JSON.parse(await readFile(path, 'utf8'))
  const { suite, runs } = report
  if (report.version !== 1 || !Number.isSafeInteger(suite?.repeat) || suite.repeat < 1 ||
      !Number.isSafeInteger(suite.taskCount) || !Array.isArray(runs) || !runs.length ||
      runs.length !== suite.taskCount * suite.repeat ||
      new Set(runs.map(run => run.taskId)).size !== suite.taskCount) {
    throw new Error(`${path}: expected a complete v1 replay report`)
  }
  for (const { taskId, iteration, status, metrics, quality } of runs) {
    const samples = [metrics?.toolToNextRequestSamplesMs, metrics?.preparationSamplesMs, metrics?.toolSamplesMs]
    if (typeof taskId !== 'string' || !taskId || !Number.isInteger(iteration) || iteration < 1 || iteration > suite.repeat ||
        !['passed', 'failed', 'timeout', 'error'].includes(status) ||
        !Number.isFinite(metrics?.totalMs) || metrics.totalMs < 0 ||
        (metrics.ttftMs != null && (!Number.isFinite(metrics.ttftMs) || metrics.ttftMs < 0)) ||
        [metrics.promptTokens, metrics.completionTokens, metrics.totalTokens].some(n => !Number.isSafeInteger(n) || n < 0) ||
        [metrics.routeSwitches, metrics.partitionPairs, metrics.partitionChanges].some(n => n !== undefined &&
          (!Number.isSafeInteger(n) || n < 0)) ||
        (metrics.partitionChanges ?? 0) > (metrics.partitionPairs ?? 0) ||
        (metrics.cacheObserved !== undefined && typeof metrics.cacheObserved !== 'boolean') ||
      [metrics.cacheHitTokens, metrics.cacheMissTokens, metrics.rssBytes, metrics.heapUsedBytes].some(n =>
        n != null && (!Number.isFinite(n) || n < 0)) ||
      (metrics.wireAttempts != null && (!Number.isSafeInteger(metrics.wireAttempts) || metrics.wireAttempts < 1)) ||
      (metrics.wireSamples !== undefined && (!Array.isArray(metrics.wireSamples) || metrics.wireSamples.some(sample =>
        !sample || typeof sample !== 'object' || Array.isArray(sample) ||
        Object.values(sample).some(n => !Number.isFinite(n) || n < 0)))) ||
      (metrics.routeConfirmed !== undefined && typeof metrics.routeConfirmed !== 'boolean') ||
        (metrics.usageObserved !== undefined && typeof metrics.usageObserved !== 'boolean') ||
        (metrics.observedTargets !== undefined && (!Array.isArray(metrics.observedTargets) ||
          metrics.observedTargets.some(t => typeof t?.model !== 'string' || !t.model ||
            [t.providerId, t.serviceTier, t.reasoningEffort].some(v => v !== undefined && typeof v !== 'string')))) ||
        (quality !== undefined && (!Array.isArray(quality?.breakdown) || typeof quality.passed !== 'boolean' || !Number.isFinite(quality.score) ||
          quality.score < 0 || quality.score > 1)) ||
        (metrics.firstToolMs != null && (!Number.isFinite(metrics.firstToolMs) || metrics.firstToolMs < 0)) ||
        (metrics.modelRounds != null && (!Number.isInteger(metrics.modelRounds) || metrics.modelRounds < 0)) ||
        samples.some(list => list !== undefined &&
          (!Array.isArray(list) || list.some(ms => !Number.isFinite(ms) || ms < 0)))) {
      throw new Error(`${path}: invalid replay run ${taskId}#${iteration}`)
    }
  }
  // Do not trust a stale success rate or a comparison against some other baseline.
  return { ...report, summary: summarizeReplayRuns(runs) }
}

const baseline = await load(before)
const current = await load(after)
const comparison = compareReplayReports(current, baseline, {
  strictTaskCoverage: true, requireModelEvidence,
  defaults: { maxSuccessRateDrop: 0, maxToolToNextRequestAbsoluteIncreaseMs: 0 }
})
console.log(JSON.stringify({ before: baseline.summary, after: current.summary, comparison }, null, 2))
if (comparison.regressions.length) process.exitCode = 1
