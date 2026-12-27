import { createServer } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { expect, it, vi } from 'vitest'
import { isPublicRuntimeEvent } from '../contracts/events.js'
import { createKunServeRuntime } from './runtime-factory.js'
import { buildEventStreamResponse } from './routes/events.js'
import { runtimeMemorySnapshot } from './routes/runtime-memory.js'
import type { ServerRuntime } from './routes/server-runtime.js'
import { encodeSseEvent } from './sse.js'

// No real provider, user data, or production GC hooks. Default: a short CI run.
const enabled = process.env.KUN_MEMORY_SOAK === '1'
const minutes = Number(process.env.KUN_MEMORY_SOAK_MINUTES ?? 0)
const duration = Number.isFinite(minutes) && minutes >= 0 && minutes <= 1440 ? minutes * 60_000 : 0
const reply = 'fixture response 你好🙂 ' + 'abc '.repeat(1024)
const concurrency = 4

async function checkReplay(runtime: ServerRuntime, threadId: string, sinceSeq: number) {
  const expected = (await runtime.sessionStore.loadEventsSince(threadId, sinceSeq)).filter(isPublicRuntimeEvent)
  expect(expected.length).toBeGreaterThan(1)
  const open = (cursor: number) => buildEventStreamResponse({
    request: new Request('http://127.0.0.1/events'), threadId, sinceSeq: cursor,
    sessionStore: runtime.sessionStore, eventBus: runtime.eventBus, streamRegistry: runtime.eventStreamRegistry
  }).body!.getReader()
  const decoder = new TextDecoder()
  const reader = open(sinceSeq)
  try {
    expect(decoder.decode((await reader.read()).value)).toBe(encodeSseEvent(expected[0]))
    expect(runtime.eventStreamRegistry?.streamCount).toBe(1)
  } finally {
    await reader.cancel()
  }
  // Disconnect after the first frame. Check every public frame, not just
  // increasing cursors: a sequence gap can also represent a hidden event.
  const resumed = open(expected[0].seq)
  try {
    for (const event of expected.slice(1)) {
      expect(decoder.decode((await resumed.read()).value)).toBe(encodeSseEvent(event))
    }
    const cursor = await runtime.sessionStore.highestSeq(threadId)
    const marker = decoder.decode((await resumed.read()).value)
    expect(marker).toContain('event: replay_synchronized\n')
    expect(JSON.parse(marker.split('data: ')[1])).toMatchObject({ threadId, cursor })
    return cursor
  } finally {
    await resumed.cancel()
  }
}

// Observe both sides: settling the turn alone does not prove the model HTTP
// connection was released. Hold the response open after the first SSE chunk.
const held = { enabled: false, connections: 0 }

async function runCycle(runtime: ServerRuntime, root: string, cycle: number) {
  const threads = []
  for (let n = 0; n < concurrency; n++) {
    const thread = await runtime.threadService.create({
      workspace: root, model: 'fixture-model', harnessId: 'kun', mode: 'agent', workspaceMode: 'code',
      modelRequestCaptureEnabled: n === 0
    })
    threads.push({ id: thread.id, cursor: 0 })
  }
  for (let i = -1; i < 2; i++) {
    const interrupt = i === -1
    const turns: { turnId: string }[] = []
    for (const thread of threads) {
      turns.push(await runtime.turnService.startTurn({ threadId: thread.id, request: {
        prompt: `fixture-${cycle}-${i}`, clientSurface: 'gui', mode: 'agent', orchestration: 'direct'
      } }))
    }
    held.enabled = interrupt
    const runs = threads.map((thread, index) => runtime.runTurn(thread.id, turns[index].turnId))
    const active = runtimeMemorySnapshot(runtime).work.activeTurns
    const settledRuns = Promise.allSettled(runs)
    if (interrupt) {
      await vi.waitFor(() => expect(held.connections).toBe(concurrency), { timeout: 15_000, interval: 20 })
      await Promise.all(threads.map((thread, index) => runtime.turnService.interruptTurn({
        threadId: thread.id, turnId: turns[index].turnId
      })))
    }
    for (const result of await settledRuns) {
      if (result.status === 'rejected') throw result.reason
      expect(result.value).toBe(interrupt ? 'aborted' : 'completed')
    }
    if (interrupt) await vi.waitFor(() => expect(held.connections).toBe(0), { timeout: 5_000 })
    expect(active).toBe(concurrency)
    // Verify release *before* removing the disposable histories. Deleting a
    // thread should not be necessary to release active work or an SSE reader.
    for (const thread of threads) {
      // Evict on one pass only, and require disk history to survive a stop.
      if (i === 0) runtime.sessionStore.clearThreadMemory(thread.id)
      const items = await runtime.sessionStore.loadItems(thread.id)
      expect(items.filter(item => item.kind === 'assistant_text' && item.text === reply)).toHaveLength(i + 1)
      thread.cursor = await checkReplay(runtime, thread.id, thread.cursor)
    }
    const settled = runtimeMemorySnapshot(runtime)
    expect(settled.work).toMatchObject({ activeTurns: 0, inflight: 0 })
    expect(settled.streams).toBe(0)
    expect(settled.bus?.subscriptions).toBe(0)
    expect(settled.model?.activeCaptures).toBe(0)
    expect(settled.model?.traceCache?.pendingRecords).toBe(0)
  }
  const traces = await runtime.llmDebug?.listThread(threads[0].id)
  expect(traces?.warnings).toEqual([])
  expect(traces?.records.length).toBeGreaterThanOrEqual(2)
  for (const thread of threads) expect(await runtime.threadService.delete(thread.id)).toBe(true)
}

it.skipIf(!enabled)('returns to idle after concurrent conversations and SSE reconnects', async () => {
  if (!duration && minutes !== 0) throw new Error('KUN_MEMORY_SOAK_MINUTES must be between 0 and 1440')
  const root = await mkdtemp(join(tmpdir(), 'kun-runtime-soak-'))
  const model = createServer(async (req, res) => {
    for await (const _chunk of req) { /* drain without retaining request bodies */ }
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    if (held.enabled) {
      held.connections++
      res.once('close', () => { held.connections-- })
      res.write('data: {"id":"fixture","choices":[{"index":0,"delta":{"role":"assistant","content":"partial"}}]}\n\n')
      return
    }
    for (const content of [reply.slice(0, 64), reply.slice(64)]) {
      res.write(`data: ${JSON.stringify({ id: 'fixture', choices: [{ index: 0, delta: { role: 'assistant', content } }] })}\n\n`)
    }
    res.end('data: {"id":"fixture","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n')
  })
  let runtime: ServerRuntime | undefined
  try {
    await new Promise<void>((resolve, reject) => {
      model.once('error', reject)
      model.listen(0, '127.0.0.1', resolve)
    })
    const address = model.address()
    if (!address || typeof address === 'string') throw new Error('fixture failed to listen')
    runtime = await createKunServeRuntime({
      host: '127.0.0.1', port: 0, dataDir: join(root, 'data'), runtimeToken: 'fixture', apiKey: 'fixture',
      baseUrl: `http://127.0.0.1:${address.port}`, model: 'fixture-model',
      approvalPolicy: 'on-request', sandboxMode: 'workspace-write', tokenEconomyMode: false,
      insecure: false, storage: { backend: 'file' }
    })
    const initial = runtimeMemorySnapshot(runtime)
    console.log('runtime-soak-start', JSON.stringify({
      platform: process.platform, arch: process.arch, node: process.version, concurrency, minutes, ...initial
    }))
    const started = performance.now()
    let cycle = 0
    let lastLog = 0
    const cycleTimes: number[] = []
    const hours: { hour: number; samples: number; minHeapBytes: number; minRssBytes: number }[] = []
    do {
      const start = performance.now()
      await runCycle(runtime, root, cycle)
      const finished = performance.now()
      cycleTimes.push(finished - start)
      if (duration > 0) await sleep(Math.min(10_000, Math.max(0, started + duration - finished)))
      // Sample *after* resting, including any delayed callbacks. Attribute the
      // last sample to the interval just ended, not a one-sample extra hour.
      const now = performance.now()
      const idle = runtimeMemorySnapshot(runtime)
      expect(idle.streams).toBe(initial.streams)
      expect(idle.bus).toEqual(initial.bus)
      expect(idle.work).toEqual(initial.work)
      expect(idle.model).toEqual(initial.model)
      expect(idle.events).toEqual(initial.events)
      expect(idle.shells).toEqual(initial.shells)
      expect(idle.sessionCache).toEqual(initial.sessionCache)
      // Only the bounded change journal should still remember earlier activity.
      expect(idle.activity).toEqual({ ...initial.activity, changes: expect.any(Number) })
      expect(idle.activity?.changes).toBeLessThanOrEqual(4096)
      cycle++
      // Exclude startup and compare natural idle low-water marks, not peaks.
      if (cycle > 3) {
        const hour = Math.ceil(Math.min(now - started, duration) / 3_600_000) - 1
        if (hours.at(-1)?.hour !== hour) {
          if (hours.length) console.log('runtime-soak-hour', JSON.stringify(hours.at(-1)))
          hours.push({ hour, samples: 0, minHeapBytes: Infinity, minRssBytes: Infinity })
        }
        const bucket = hours.at(-1)!
        bucket.samples++
        bucket.minHeapBytes = Math.min(bucket.minHeapBytes, idle.process.heapUsedBytes)
        bucket.minRssBytes = Math.min(bucket.minRssBytes, idle.process.rssBytes)
      }
      if (cycle <= 3 || now - lastLog >= 60_000) {
        console.log('runtime-soak', JSON.stringify({ cycle, cycleMs: finished - start, idleMs: now - finished, ...idle }))
        lastLog = now
      }
    } while (cycle < 3 || performance.now() - started < duration)
    cycleTimes.sort((a, b) => a - b)
    console.log('runtime-soak-end', JSON.stringify({
      cycle, turns: cycle * concurrency * 3, cancelled: cycle * concurrency, hours,
      cycleP95Ms: cycleTimes[Math.ceil(cycle * 0.95) - 1],
      elapsedMs: performance.now() - started, ...runtimeMemorySnapshot(runtime)
    }))
  } finally {
    try {
      await runtime?.shutdown?.()
    } finally {
      model.closeAllConnections()
      await new Promise<void>(resolve => model.close(() => resolve()))
      await rm(root, { recursive: true, force: true })
    }
  }
}, duration + 120_000)
