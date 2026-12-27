import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { it, expect } from 'vitest'
import type { RuntimeEvent } from '../contracts/events.js'
import { MODEL_REQUEST_TRACE_SCHEMA_VERSION } from '../contracts/model-request-trace.js'
import { ActivityStore } from './activity-store.js'
import { LlmDebugRecorder } from './llm-debug-recorder.js'
import { ModelRequestTraceStore } from './model-request-trace-store.js'
import { boundedModelTraceText } from './model-request-trace-safety.js'

const stamp = '2026-01-01T00:00:00.000Z'
const MiB = 1024 * 1024

// Build independent, flat strings as a decoded response would. Don't keep
// the events alive in a mock, a fixture array, or an assertion history.
function complete(store: ActivityStore, i: number) {
  const threadId = `memory-${i}`
  store.register({ unitId: threadId, kind: 'thread', threadId, title: 'fixture',
    workspace: { kind: 'local', path: '/ws' }, harnessId: 'kun' })
  const text = Buffer.alloc(MiB / 2, 65 + (i % 26)).toString('ascii')
  store.record({ kind: i % 2 ? 'item_completed' : 'assistant_text_delta',
    seq: 1, threadId, timestamp: stamp, item: { kind: 'assistant_text', text } } as RuntimeEvent)
}

function collectedHeap() {
  if (!global.gc) throw new Error('Run the memory regression in a fork with --expose-gc')
  global.gc()
  return process.memoryUsage().heapUsed
}

// Explicit GC is confined to the standalone regression worker, never Kun.
const memoryTest = it.skipIf(process.env.KUN_MEMORY_SOAK !== '1')

memoryTest('bounds retained previews and trace capture buffers', async () => {
  const store = new ActivityStore({ nowIso: () => stamp })
  const before = collectedHeap()
  for (let i = 0; i < 96; i++) complete(store, i)
  const previewHeap = collectedHeap() - before
  expect(store.memoryStats()).toMatchObject({ rows: 96, pendingPreviews: 0 })
  for (let i = 0; i < 96; i++) {
    expect(store.get(`memory-${i}`)?.lastMessagePreview).toBe(String.fromCharCode(65 + i % 26).repeat(200))
  }
  const text = 'x'.repeat(16 * MiB)
  collectedHeap()
  const initial = process.memoryUsage().arrayBuffers
  const capture = boundedModelTraceText(text, 4096)
  const allocated = process.memoryUsage().arrayBuffers - initial
  expect(capture).toMatchObject({ originalBytes: text.length, capturedBytes: 4096, truncated: true })
  const root = await mkdtemp(join(tmpdir(), 'kun-trace-budget-'))
  const traces = new ModelRequestTraceStore(root, { retention: false })
  try {
    const start = collectedHeap()
    // A store-level stress case, not a claim about production trace size:
    // LlmDebugRecorder normally strips decoded text before persisting it.
    for (let i = 0; i < 96; i++) {
      await traces.append({ schemaVersion: MODEL_REQUEST_TRACE_SCHEMA_VERSION, id: `record-${i}`,
        sequence: i + 1, threadId: `thread-${i % 8}`, turnId: 'fixture', provider: 'fixture',
        model: 'fixture', endpointFormat: 'chat_completions', attempt: 1, attemptReason: 'initial',
        status: 'completed', startedAt: stamp, finishedAt: stamp, durationMs: 0,
        request: { method: 'POST', url: 'http://127.0.0.1', urlRedacted: false,
          headers: { values: {}, redactedNames: [] },
          body: { text: '{}', capturedBytes: 2, originalBytes: 2, truncated: false } },
        decoded: { text: Buffer.alloc(MiB / 4, 120).toString('ascii'), reasoning: '', toolCalls: [] } })
    }
    const traceHeap = collectedHeap() - start
    const pending = traces.memoryStats().pendingRecords
    console.log('retention (bytes)', JSON.stringify({ previewHeap, allocated, traceHeap, pending }))
    const page = await traces.list('thread-0')
    expect(page.warnings).toEqual([])
    expect(page.records).toHaveLength(12)
    expect(page.records[0].decoded?.text).toBe('x'.repeat(MiB / 4))
    expect(previewHeap).toBeLessThan(8 * MiB)
    expect(allocated).toBeLessThan(MiB)
    expect(pending).toBe(0)
    expect(traceHeap).toBeLessThan(8 * MiB)
  } finally {
    await traces.shutdown()
    await rm(root, { recursive: true, force: true })
  }
}, 30_000)

memoryTest('keeps the live recorder bounded and reads metadata-only traces back in order', async () => {
  const root = await mkdtemp(join(tmpdir(), 'kun-trace-metadata-'))
  const recorder = new LlmDebugRecorder({ dataDir: root })
  const toolCatalog = Array.from({ length: 128 }, (_, i) => ({
    name: `test_tool_${i}`, providerKind: 'test', providerId: 'fixture'
  }))
  try {
    const start = collectedHeap()
    for (let i = 0; i < 512; i++) {
      const round = recorder.start({
        threadId: `t${i % 32}`, turnId: `turn${i}`, provider: 'compat', model: 'test',
        captureContent: false, toolCatalog
      })
      recorder.beginHttpAttempt(round, {
        endpointFormat: 'chat_completions', attempt: 1, reason: 'initial',
        url: 'http://127.0.0.1', headers: {}, bodyText: '{}'
      })
      recorder.captureChunk(round, { kind: 'assistant_text_delta', text: 'synthetic text' })
      recorder.captureChunk(round, { kind: 'completed', stopReason: 'stop' })
      await recorder.finish(round)
    }
    const heap = collectedHeap() - start
    const stats = recorder.memoryStats()
    expect(stats).toMatchObject({
      activeCaptures: 0, retainedRounds: 25, traceCache: { pendingRecords: 0, cachedThreads: 0 }
    })
    const times: number[] = []
    for (let i = 0; i < 32; i++) {
      const before = performance.now()
      const page = await recorder.listThread(`t${i}`)
      times.push(performance.now() - before)
      expect(page.warnings).toEqual([])
      expect(page.records).toHaveLength(16)
      for (const [j, record] of page.records.entries()) {
        expect(record.turnId).toBe(`turn${i + (15 - j) * 32}`)
        expect(record.status).toBe('completed')
        expect(record.decoded?.text).toBe('')
        expect(record.toolCatalog).toHaveLength(128)
      }
    }
    times.sort((a, b) => a - b)
    console.log('trace-metadata', JSON.stringify({ heap, readP95Ms: times[Math.ceil(times.length * 0.95) - 1], ...stats }))
  } finally {
    await recorder.shutdown()
    await rm(root, { recursive: true, force: true })
  }
}, 60_000)

memoryTest('keeps model-facing tool previews independent of the full artifact', async () => {
  const { summarizeForModel } = await import('../artifacts/artifact-summary.js')
  const make = (i: number) => summarizeForModel({
    content: Buffer.alloc(MiB / 2, 65 + i).toString('ascii'), maxInlineChars: 16_384
  })
  const start = collectedHeap()
  const previews = Array.from({ length: 24 }, (_, i) => make(i))
  const retained = collectedHeap() - start
  console.log('artifact-preview', JSON.stringify({ retained }))
  for (const [i, summary] of previews.entries()) {
    expect(summary.byteSize).toBe(MiB / 2)
    expect(summary.inline.startsWith(String.fromCharCode(65 + i).repeat(100))).toBe(true)
    expect(summary.inline).toContain(summary.artifactId)
  }
  expect(retained).toBeLessThan(4 * MiB)
})

memoryTest('does not keep a path for each invalidated history index', async () => {
  const { ItemIndexViewCache } = await import('../adapters/file/file-session-item-index-view.js')
  const cache = new ItemIndexViewCache()
  const start = collectedHeap()
  for (let i = 0; i < 50_000; i++) cache.clearSource(`/fixture/threads/thread_${i}/messages.jsonl`)
  const retained = collectedHeap() - start
  console.log('history-invalidations', JSON.stringify({ retained }))
  expect(cache.stats().entries).toBe(0)
  expect(retained).toBeLessThan(2 * MiB)
})
