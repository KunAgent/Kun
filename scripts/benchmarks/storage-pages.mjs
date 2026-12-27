// Launched only inside the storage-contract sandbox. Compare complete, unpinned
// history pages, not raw SQL timings. Scope is quiescent data, never a profile.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { statfs } from 'node:fs/promises'
import { Agent, request } from 'node:http'
import { resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { FileSessionStore } from '../../kun/src/adapters/file/file-session-store.ts'
import { FileThreadStore } from '../../kun/src/adapters/file/file-thread-store.ts'
import { TurnItem, isPublicTurnItem } from '../../kun/src/contracts/items.ts'
import { TurnSchema } from '../../kun/src/contracts/turns.ts'
import { makeAssistantTextItem, makeUserItem } from '../../kun/src/domain/item.ts'
import { createThreadRecord } from '../../kun/src/domain/thread.ts'
import { buildPublicItemHistoryPage } from '../../kun/src/services/item-history-page.ts'
import { assertItemHistoryScope } from '../../kun/src/services/item-history-scope.ts'

const stress = process.argv[3] === 'stress'
const count = stress ? 100_000 : 640
const threadId = 'history'
const dataDir = resolve('source')
const createdAt = '2025-01-02T03:04:05.000Z'
const turnId = index => `turn-${Math.floor(index / 100)}`
const prompt = '离线检查 🔎'
const text = '段落 0123456789 🌲 '.repeat(20)
const options = { maxItems: 50, maxBytes: 128 * 1024 }

function itemAt(index) {
  const scope = { threadId, turnId: turnId(index), id: `i-${index}`, createdAt }
  switch (index % 100) {
    case 0: return makeUserItem({ ...scope, text: prompt })
    case 11: return TurnItem.parse({ ...scope, role: 'system', kind: 'goal_context',
      status: 'completed', text: 'private context' })
    case 15: return TurnItem.parse({ ...scope, role: 'tool', kind: 'approval',
      status: 'allowed', approvalId: `approval-${index}`, toolName: 'offline', summary: prompt })
    case 16: return TurnItem.parse({ ...scope, role: 'tool', kind: 'user_input',
      status: 'submitted', inputId: `request-${index}`, prompt, questions: [] })
    case 30: return TurnItem.parse({ ...scope, role: 'tool', kind: 'tool_result',
      status: 'completed', callId: `call-${index}`, toolName: 'offline', toolKind: 'tool_call',
      output: { text: text.repeat(8) } })
    default: return makeAssistantTextItem({ ...scope, status: 'completed', text: `${index}: ${text}` })
  }
}

async function fixture() {
  const disk = await statfs('.')
  assert(disk.bavail * disk.bsize > (stress ? 1024 : 128) * 1024 ** 2, 'insufficient scratch space')
  const turns = Array.from({ length: Math.ceil(count / 100) }, (_, i) => TurnSchema.parse({
    threadId, id: turnId(i * 100), status: 'completed', createdAt, prompt
  }))
  const threads = new FileThreadStore({ dataDir })
  await threads.upsert({ ...createThreadRecord({ id: threadId, workspace: process.cwd(),
    model: 'offline', title: 'history', createdAt }), turns })
  const store = new FileSessionStore({ dataDir })
  try { await store.rewriteItems(threadId, Array.from({ length: count }, (_, i) => itemAt(i))) }
  finally { await store.close() }
}

const nonce = randomBytes(32).toString('hex')
const agent = new Agent({ keepAlive: true, maxSockets: 1, maxFreeSockets: 1 })
function query(body, token = nonce) {
  return new Promise((resolve, reject) => {
    const req = request({ socketPath: './page.sock', method: 'POST', path: '/window', agent,
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }
    }, response => {
      const chunks = []
      let bytes = 0
      response.on('data', chunk => {
        bytes += chunk.length
        if (bytes > 3 * 1024 ** 2) return response.destroy(new Error('oversized window'))
        chunks.push(chunk)
      }).on('error', reject).on('end', () => {
        if (response.statusCode !== 200) return reject(new Error(`HTTP ${response.statusCode}`))
        try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))) } catch (error) { reject(error) }
      })
    })
    req.setTimeout(10_000, () => req.destroy(new Error('page timeout')))
    req.on('error', reject).end(JSON.stringify(body))
  })
}

async function candidate(opts) {
  assertItemHistoryScope(opts)
  const { maxItems, before, turnId, callId } = opts
  const records = await query({ maxItems, before, turnId, callId })
  assert.equal(typeof records.hasOlder, 'boolean')
  const items = records.items.map(row => TurnItem.parse(row))
  assert(items.length <= maxItems && items.every(i => i.threadId === threadId && isPublicTurnItem(i)))
  const page = buildPublicItemHistoryPage(items, opts)
  if (!records.hasOlder || page.hasMore) return page
  assert.equal(items.length, maxItems, 'raw budget too small to compare this projection')
  return { ...page, hasMore: true, nextCursor: page.items[0].id }
}

const timed = async callback => {
  const start = performance.now()
  const result = await callback()
  return { result, ms: performance.now() - start }
}
function stats(values) {
  const sorted = [...values].sort((a, b) => a - b)
  return { totalMs: values.reduce((a, b) => a + b, 0), p50Ms: sorted[Math.ceil(values.length / 2) - 1],
    p95Ms: sorted[Math.ceil(values.length * 0.95) - 1] }
}

async function compare(store) {
  const file = opts => store.loadItemPage(threadId, opts)
  await assert.rejects(query({ maxItems: 1 }, 'invalid'), /HTTP 403/)
  await assert.rejects(query({ maxItems: 501 }), /HTTP 400/)
  await assert.rejects(query({ maxItems: 1, sql: 'forbidden' }), /HTTP 400/)
  const probes = [{}, { before: 'i-0' }, { before: 'missing' }, { before: 'i-11' },
    { before: 'i-31', maxBytes: 1024 }, { turnId: 'missing' },
    { turnId: turnId(0), before: 'i-50', maxItems: 7 },
    { turnId: turnId(0), callId: 'call-30', before: 'i-29' }]
  for (const probe of probes) {
    const opts = { ...options, ...probe }
    assert.deepEqual(await candidate(opts), await file(opts))
  }
  const old = [], native = [], seen = new Set()
  let before, bytes = 0
  for (let i = 0; i < 100; i++) {
    const opts = { ...options, before }
    let a, b
    if (i % 2 === 0) {
      a = await timed(() => file(opts))
      b = await timed(() => candidate(opts))
    } else {
      b = await timed(() => candidate(opts))
      a = await timed(() => file(opts))
    }
    assert.deepEqual(b.result, a.result)
    old.push(a.ms)
    native.push(b.ms)
    bytes += a.result.itemBytes
    for (const item of a.result.items) {
      assert(!seen.has(item.id), 'duplicate item')
      seen.add(item.id)
    }
    before = a.result.nextCursor
    if (!a.result.hasMore) break
    assert(before)
  }
  assert.equal(seen.size, stress ? 5000 : count - Math.ceil(count / 100))
  const fileStore = stats(old), nativeUds = stats(native)
  return { records: count, pages: old.length, items: seen.size, bytes, scopeProbes: probes.length,
    fileStore, nativeUds, totalSpeedup: fileStore.totalMs / nativeUds.totalMs,
    p95Speedup: fileStore.p95Ms / nativeUds.p95Ms, retained: store.memoryStats(),
    platform: process.platform, arch: process.arch, node: process.version }
}

await fixture()
// Keep the exported files quiescent during both reads; ordinary index and cache budgets.
const store = new FileSessionStore({ dataDir, itemHistoryCompactionMinBytes: Number.MAX_SAFE_INTEGER })
const child = spawn(process.argv[2], [], { stdio: ['pipe', 'pipe', 'inherit'], timeout: 480_000 })
const exited = once(child, 'close')
const lines = createInterface({ input: child.stdout })
child.stdin.end(nonce)
try {
  const first = await Promise.race([once(lines, 'line'), exited.then(() => [])])
  assert.equal(Number(first[0]), count, 'candidate did not report the full history')
  const report = await compare(store)
  agent.destroy()
  assert.deepEqual(await exited, [0, null])
  console.log(JSON.stringify(report))
} finally {
  agent.destroy()
  if (child.exitCode === null && child.signalCode === null) child.kill()
  await exited
  await store.close()
}
