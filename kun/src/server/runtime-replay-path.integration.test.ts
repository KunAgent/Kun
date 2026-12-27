import { createServer } from 'node:http'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { expect, it, vi } from 'vitest'
import { runReplaySuite } from '../benchmark/replay-benchmark.js'
import { createKunServeRuntime } from './runtime-factory.js'
import { startNodeHttpServer } from './node-http-server.js'
import { buildRouter } from './routes/index.js'
import { runtimeMemorySnapshot } from './routes/runtime-memory.js'

// Only the upstream is scripted. Both network hops, the decoder, file tool,
// durable checkpoints, streaming route and CLI report collector are real.
it('streams a read-only tool round trip over loopback and releases the event reader', async () => {
  const root = await mkdtemp(join(tmpdir(), 'kun-wire-replay-'))
  const host = '127.0.0.1'
  const sent: number[] = []
  const visible: number[] = []
  let calls = 0
  let reads = 0
  const soak = process.env.KUN_WIRE_SOAK === '1'
  const steps = soak ? 40 : 1
  const cursors: number[] = []
  const provider = createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(chunk)
    const body = JSON.parse(Buffer.concat(chunks).toString())
    // Earlier turns contain the same proof. Only count a result appended
    // after the most recent user message, never a historical tool item.
    const messages = body.messages as Array<{ role: string; content: unknown }>
    const read = messages.slice(messages.map(m => m.role).lastIndexOf('user') + 1).some(m =>
      m.role === 'tool' && JSON.stringify(m.content).includes('LOCAL_PROOF_842'))
    calls++
    if (read) reads++
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.flushHeaders()
    const frame = (delta: object, finish_reason: string | null = null) => res.write(
      `data: ${JSON.stringify({ id: 'fixture', choices: [{ index: 0, delta, finish_reason }] })}\n\n`)
    await sleep(6)
    if (read || calls % 2 === 0) {
      sent.push(performance.now())
      frame({ role: 'assistant', content: read ? 'REPLAY_OK' : 'missing data' })
      await sleep(70)
      frame({ content: ' complete' })
      frame({}, 'stop')
    } else {
      frame({ role: 'assistant', tool_calls: [{ id: `call_read_${calls}`, index: 0, type: 'function',
        function: { name: 'read', arguments: JSON.stringify({ path: 'sample.txt' }) } }] })
      frame({}, 'tool_calls')
    }
    const usage = { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110,
      prompt_tokens_details: { cached_tokens: read ? 80 : 0 } }
    res.end(`data: ${JSON.stringify({ id: 'fixture', choices: [], usage })}\n\ndata: [DONE]\n\n`)
  })
  let runtime: Awaited<ReturnType<typeof createKunServeRuntime>> | undefined
  let server: Awaited<ReturnType<typeof startNodeHttpServer>> | undefined
  try {
    await writeFile(join(root, 'sample.txt'), 'LOCAL_PROOF_842')
    await new Promise<void>((resolve, reject) => {
      provider.once('error', reject)
      provider.listen(0, host, resolve)
    })
    const address = provider.address()
    if (!address || typeof address === 'string') throw new Error('fixture failed to listen')
    runtime = await createKunServeRuntime({ host, port: 0, dataDir: join(root, 'data'),
      runtimeToken: 'fixture-token', apiKey: 'fixture-key', baseUrl: `http://${host}:${address.port}`,
      model: 'fixture-model', approvalPolicy: 'on-request', sandboxMode: 'read-only',
      tokenEconomyMode: false, insecure: false, storage: { backend: 'file' } })
    server = await startNodeHttpServer({ router: buildRouter(runtime), host, port: 0 })
    const repeat = !soak && process.env.KUN_WIRE_BENCH === '1' ? 12 : 1
    const runs = steps * repeat
    const report = await runReplaySuite({ version: 1, name: 'loopback', sameThread: soak, defaults: { timeoutMs: 10000 },
      tasks: Array.from({ length: steps }, (_, i) => ({ id: `read-${i}`,
        prompt: soak ? `Step ${i}: read sample.txt again and confirm the result.` : 'Read sample.txt and confirm the result.',
        expect: { requiredTools: ['read'], requiredOutputs: ['REPLAY_OK complete'] } })) }, {
      baseUrl: `http://${host}:${server.port}`, workspace: root, token: 'fixture-token', repeat,
      fetchImpl: async (url, init) => {
        const response = await fetch(url, init)
        if (!response.body || !String(url).includes('/events?')) return response
        cursors.push(Number(new URL(String(url)).searchParams.get('since_seq')))
        const decoder = new TextDecoder()
        let buffer = ''
        let found = false
        return new Response(response.body.pipeThrough(new TransformStream({ transform(bytes, controller) {
          if (!found) {
            buffer = buffer.slice(-64) + decoder.decode(bytes, { stream: true })
            if (buffer.includes('REPLAY_OK')) {
              visible.push(performance.now())
              found = true
            }
          }
          controller.enqueue(bytes)
        } })), { headers: response.headers, status: response.status })
      }
    })
    expect(report.runs.flatMap(run => run.failureReasons)).toEqual([])
    expect(calls).toBe(2 * runs)
    expect(reads).toBe(runs)
    expect(visible).toHaveLength(runs)
    expect(new Set(report.runs.map(run => run.threadId)).size).toBe(repeat)
    expect(cursors[0]).toBe(0)
    if (soak) {
      expect(cursors.every((cursor, i) => !i || cursor > cursors[i - 1]!)).toBe(true)
      console.info('wire-soak', JSON.stringify(report.runs.map(({ metrics: m }) => ({
        rss: m.rssBytes, heap: m.heapUsedBytes, first: m.ttftMs, total: m.totalMs, handoff: m.toolToNextRequestP50Ms
      }))))
    }
    if (process.env.KUN_WIRE_BENCH === '1') console.info('wire-fixture', JSON.stringify({
      first: visible.map((at, i) => +(at - sent[i]).toFixed(2)),
      ttft: report.runs.map(run => run.metrics.ttftMs), total: report.runs.map(run => run.metrics.totalMs),
      metrics: report.runs.at(-1)?.metrics
    }))
    expect(report.summary).toMatchObject({ passed: runs, totalTokens: 220 * runs,
      cacheHitRate: 0.4, cacheRunCount: runs, modelRoundsP50: 2, toolToNextRequestSampleCount: runs,
      toolSampleCount: runs, wireAttemptsP50: 2, wire: { preWireMs: { count: runs * 2 },
        wireToResponseMs: { count: runs * 2 }, responseToContentMs: { count: runs * 2 }, textCommitMs: { count: runs } } })
    expect(JSON.stringify(report)).not.toContain('fixture-key')
    await vi.waitFor(() => {
      const idle = runtimeMemorySnapshot(runtime!)
      expect(idle.streams).toBe(0)
      expect(idle.work).toMatchObject({ activeTurns: 0, inflight: 0 })
      expect(idle.bus?.subscriptions).toBe(0)
    })
  } finally {
    await server?.close()
    await runtime?.shutdown?.()
    provider.closeAllConnections()
    await new Promise<void>(resolve => provider.close(() => resolve()))
    await rm(root, { recursive: true, force: true })
  }
}, 60000)
