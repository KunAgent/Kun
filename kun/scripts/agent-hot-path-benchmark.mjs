// Run from kun/: node scripts/agent-hot-path-benchmark.mjs
// In-process CPU microbenchmark. No provider access, thread data or workspace scans.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { performance } from 'node:perf_hooks'
import { resolve } from 'node:path'
import { runnerImport } from 'vite'

const load = async path => (await runnerImport(path, { configFile: false })).module
const { ContextEstimator } = await load('./src/loop/context-estimator.ts')
const { snapshotTool, toolCatalogDigest } = await load('./src/cache/tool-catalog-fingerprint.ts')

const { executableHistory } = await load('./src/loop/executable-history.ts')
const { composeModelRequest } = await load('./src/loop/model-request-composer.ts')
const { estimateModelRequestInputTokenBreakdown } = await load('./src/loop/model-request-estimator.ts')

function quantiles(times) {
  times.sort((a, b) => a - b)
  return { p50_ms: +times[49].toFixed(4), p95_ms: +times[94].toFixed(4) }
}

// Alternate the order to avoid favoring a particular arm. Compare results
// after both clocks stop. Load only a trusted local baseline, never a URL.
function paired(before, after, check) {
  const samples = [[], []]
  const arms = [before, after]
  for (let i = 0; i < 120; i++) {
    const results = []
    for (const arm of i % 2 ? [0, 1] : [1, 0]) {
      const start = performance.now()
      results[arm] = arms[arm](i)
      const elapsed = performance.now() - start
      if (i >= 20) samples[arm].push(elapsed)
    }
    check(results[0], results[1], i)
  }
  return samples.map(quantiles)
}

function measure(label, control, reuse) {
  const [fresh, reused] = paired(control, reuse, (a, b, i) => assert.equal(a, b, `${label} sample ${i}`))
  return { label, n: 100, fresh, reused }
}

const message = (i, text) => ({ kind: 'assistant_text', id: `m_${i}`, threadId: 't', turnId: 'u',
  createdAt: '2026-01-01T00:00:00Z', role: 'assistant', status: 'completed', text })
const history = Array.from({ length: 100 }, (_, i) => message(i, String(i).padEnd(4096, 'a')))
const pages = Array.from({ length: 120 }, (_, i) => [...history, message(100, `${i} 新增`.repeat(256))])
const hot = new ContextEstimator()
const text = measure('100 x 4096 ASCII characters + 1 new mixed-language message',
  i => new ContextEstimator().estimateItems(pages[i]), i => hot.estimateItems(pages[i]))
const live = Array.from({ length: 100 }, (_, i) => ({ name: `tool_${i}`, description: `fixture ${i}`,
  inputSchema: { type: 'object', properties: Object.fromEntries(Array.from({ length: 12 }, (_, j) =>
    [`arg${j}`, { type: 'string', description: `parameter ${j}` }])) } }))
const frozen = live.map(snapshotTool)
const schemas = measure('100 tool fingerprints: live vs owned snapshot',
  () => toolCatalogDigest(live), () => toolCatalogDigest(frozen))

// Compare these single-path fixtures across revisions of the runtime using
// the same script. Include an output digest; verification is outside the timer.
function sample(label, action, expected) {
  const times = []
  const reference = JSON.stringify(expected)
  for (let i = 0; i < 120; i++) {
    const start = performance.now()
    const result = action()
    const elapsed = performance.now() - start
    if (i >= 20) times.push(elapsed)
    assert.ok(JSON.stringify(result) === reference, `${label} sample ${i} changed output`)
  }
  return { label, n: times.length, ...quantiles(times),
    digest: createHash('sha256').update(reference).digest('hex').slice(0, 16) }
}

const turns = Array.from({ length: 150 }, (_, i) => ({
  id: `t${i}`, status: 'completed', queueExecutionAnchorItemId: `end-${i}`
}))
const blocks = turns.map(({ id }, i) => [
  { kind: 'user_message', turnId: id, id: `first-${i}` },
  ...Array.from({ length: 8 }, (_, j) => ({ kind: 'assistant_text', id: `${id}-${j}`, turnId: id })),
  { kind: 'assistant_text', id: `end-${i}`, turnId: `prev${i}` }
])
const records = blocks.flat()
const queue = sample('150 independent promotions in 1500 records',
  () => executableHistory(records, { turns }), blocks.flatMap(([user, ...rest]) => [...rest, user]))

const input = {
  threadId: 'thread', turnId: 't', model: 'fixture', signal: new AbortController().signal,
  contextInstructions: [], immutablePrefix: { systemPrompt: 'fixture', fewShots: [] },
  attachments: { imageAttachments: [], textFallbacks: [], documents: [] }, tools: [],
  history: Array.from({ length: 80 }, (_, i) => ({
    ...message(i, ''), kind: 'tool_result', toolName: 'bash', turnId: `turn_${i}`, callId: `c_${i}`,
    output: { output: `build #${i} OK\n` + 'running tests ...\n'.repeat(260), exit_code: 0 }
  })),
  tokenEconomy: { historyHygiene: { maxCumulativeToolResultTokens: 24000 } }
}
const reference = composeModelRequest(input).request
const compose = sample('compose 80 turns of command output with a 24000-token history budget', () => {
  const { request, breakdown } = composeModelRequest(input)
  return [request.history, breakdown]
}, [reference.history, estimateModelRequestInputTokenBreakdown(reference)])
const report = { node: process.version, platform: process.platform, arch: process.arch, text, schemas, queue, compose }
if (process.argv.length > 2) {
  if (process.argv.length !== 4 || process.argv[2] !== '--baseline') {
    throw new Error('Usage: node scripts/agent-hot-path-benchmark.mjs [--baseline /trusted/older/kun]')
  }
  const older = path => load(resolve(process.argv[3], 'src', path))
  const oldQueue = await older('loop/executable-history.ts')
  const oldComposer = await older('loop/model-request-composer.ts')
  const oldCatalog = await older('cache/tool-catalog-fingerprint.ts')
  const oldFrozen = live.map(oldCatalog.snapshotTool)
  function compare(before, after) {
    const [baseline, current] = paired(before, after, (a, b, i) =>
      assert.ok(JSON.stringify(a) === JSON.stringify(b), `different output on sample ${i}`))
    return { n: 100, baseline, current }
  }
  function project(composer) {
    const { request, breakdown } = composer(input)
    return [request.history, breakdown]
  }
  report.paired = {
    queue: compare(() => oldQueue.executableHistory(records, { turns }), () => executableHistory(records, { turns })),
    compose: compare(() => project(oldComposer.composeModelRequest), () => project(composeModelRequest)),
    schemas: compare(() => oldCatalog.toolCatalogDigest(oldFrozen), () => toolCatalogDigest(frozen))
  }
}
console.log(JSON.stringify(report, null, 2))
