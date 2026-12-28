import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { stat, statfs } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, resolve } from 'node:path'
import { FileSessionStore } from '../../kun/src/adapters/file/file-session-store.ts'
import { makeUserItem } from '../../kun/src/domain/item.ts'
import { OwnedStdioClientTransport } from '../../kun/src/adapters/tool/mcp-owned-stdio.ts'
import { OutputAccumulator } from '../../kun/src/adapters/tool/output-accumulator.ts'
import { runManagerLeaseRenewalBenchmark } from '../../kun/src/benchmark/manager-lease-renewal.ts'

const MiB = 1024 * 1024
const stress = process.argv[3] === 'stress'
const workloads = {
  async history() {
    const store = new FileSessionStore({ dataDir: tmpdir(), itemsCacheMaxBytes: 32 * MiB })
    const items = Array.from({ length: stress ? 8192 : 1024 }, (_, i) => makeUserItem({
      id: `m-${i}`, threadId: 'fixture', turnId: `t-${i}`, text: `${i}:` + 'x'.repeat(1024),
      createdAt: '2025-01-01T00:00:00.000Z'
    }))
    try {
      await store.rewriteItems('fixture', items)
      assert.deepEqual(await store.loadItems('fixture'), items)
      assert.equal(store.itemCacheStats().entries, 1)
      const times = []
      for (let i = 0; i < 100; i++) {
        const before = performance.now()
        const loaded = await store.loadItems('fixture')
        times.push(performance.now() - before)
        assert.equal(loaded.length, items.length)
        assert.equal(loaded[i].id, items[i].id)
      }
      times.sort((a, b) => a - b)
      return { items: items.length, cacheBytes: store.itemCacheStats().bytes, hits: times.length,
        hitP50Ms: times[49], hitP95Ms: times[94], hitMaxMs: times.at(-1) }
    } finally { await store.close() }
  },
  async leases() {
    const [metrics] = await runManagerLeaseRenewalBenchmark([stress ? 256 : 32])
    assert.ok(metrics.renewals > 0 && metrics.durableWrites > 0)
    return metrics
  },
  async mcp() {
    const stderrBytes = 10 * MiB
    const transport = new OwnedStdioClientTransport({ command: process.execPath, stderr: 'pipe', args: ['-e', `
      process.stdin.once('data', () => process.stderr.write(Buffer.alloc(${stderrBytes}, 120), () => {
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: 1, result: {} }) + '\\n')
      }))`] })
    let timer
    try {
      await transport.start()
      const result = new Promise((resolve, reject) => {
        transport.onmessage = resolve
        transport.onerror = reject
        timer = setTimeout(() => reject(new Error('MCP_REPLY_TIMEOUT')), 5000)
      })
      const [reply] = await Promise.all([result, transport.send({ jsonrpc: '2.0', id: 1, method: 'ping' })])
      assert.equal(reply.id, 1)
      const tailBytes = Buffer.byteLength(transport.stderrTail ?? '')
      assert.ok(tailBytes > 0 && tailBytes <= 16384)
      return { stderrBytes, tailBytes, responses: 1 }
    } finally {
      clearTimeout(timer)
      await transport.close()
    }
  },
  async shell() {
    const bytes = (stress ? 500 : 8) * MiB
    const fs = await statfs(tmpdir())
    assert.ok(fs.bavail * fs.bsize > bytes + 768 * MiB, 'insufficient scratch space')
    const capture = new OutputAccumulator({ maxLines: 500, maxBytes: 32768, tempFilePrefix: 'fixture' })
    let drains = 0
    const expected = createHash('sha256')
    try {
      for (let offset = 0; offset < bytes; offset += 65536) {
        const chunk = Buffer.alloc(65536, 97 + (offset / 65536) % 26)
        chunk[65535] = 10
        expected.update(chunk)
        const drain = capture.append(chunk)
        if (drain) { drains++; await drain }
      }
      capture.finish()
    } finally { await capture.closeTempFile() }
    const { fullOutputPath, outputError, truncation } = capture.snapshot()
    assert.ok(fullOutputPath && !outputError, outputError)
    assert.equal(resolve(dirname(fullOutputPath)), resolve(tmpdir()))
    assert.equal((await stat(fullOutputPath)).size, bytes)
    assert.equal(truncation.totalBytes, bytes)
    const actual = createHash('sha256')
    for await (const chunk of createReadStream(fullOutputPath)) actual.update(chunk)
    assert.equal(actual.digest('hex'), expected.digest('hex'))
    return { bytes, drains, verifiedBytes: bytes }
  }
}
const before = performance.now()
const cpu = process.cpuUsage()
try {
  const metrics = await workloads[process.argv[2]]()
  console.log(JSON.stringify({ ok: true, elapsedMs: performance.now() - before, cpuUs: process.cpuUsage(cpu),
    maxRssKiB: process.resourceUsage().maxRSS, metrics }))
} catch (error) {
  console.error(error)
  console.log(JSON.stringify({ ok: false, error: error.code || error.message, elapsedMs: performance.now() - before }))
  process.exitCode = 1
}
