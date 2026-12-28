// node --experimental-transform-types --expose-gc scripts/measure-history-preview.mjs
// Add --intervals to advance the cache clock by a minute per refresh, without sleeping.
// Standalone Node backend, not Electron. Synthetic homes only. No real history or CLI calls.
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { appendFileSync, mkdtempDisposableSync, mkdirSync, writeFileSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'

registerHooks({ resolve(specifier, context, next) {
  try { return next(specifier, context) } catch (error) {
    if (error.code === 'ERR_MODULE_NOT_FOUND' && specifier.startsWith('.') && specifier.endsWith('.js')) {
      return next(specifier.slice(0, -3) + '.ts', context)
    }
    throw error
  }
} })
const { HistoryReferenceService } = await import('../src/history/history-reference-service.ts')
const tmp = mkdtempDisposableSync(join(tmpdir(), 'kun-synthetic-repeated-'))
const home = tmp.path, cwd = join(home, 'demo'), path = join(home, 'opencode.db'), t = 1789257600000
function seed() {
  const dir = join(home, 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'))
  mkdirSync(dir, { recursive: true }); mkdirSync(cwd); mkdirSync(join(home, 'sessions'))
  const c = new DatabaseSync(join(home, 'state_5.sqlite')), o = new DatabaseSync(path)
  try {
    c.exec('CREATE TABLE threads (id TEXT PRIMARY KEY, rollout_path TEXT, cwd TEXT, title TEXT, updated_at_ms INTEGER, archived INTEGER); BEGIN')
    o.exec(`CREATE TABLE session (id TEXT PRIMARY KEY, title TEXT, directory TEXT, parent_id TEXT, time_created INTEGER, time_updated INTEGER, time_archived INTEGER, revert TEXT);
      CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, data TEXT);
      CREATE TABLE part (id TEXT PRIMARY KEY, message_id TEXT, session_id TEXT, data TEXT);
      CREATE INDEX msg_s ON message(session_id,id); CREATE INDEX part_m ON part(session_id,message_id,id); BEGIN`)
    const cs = c.prepare('INSERT INTO threads VALUES(?,?,?,?,?,0)')
    const os = o.prepare('INSERT INTO session(id,title,directory,time_created,time_updated) VALUES(?,?,?,?,?)')
    for (let i = 0; i < 100; i++) {
      const id = 'ses_' + i, title = `模拟任务 ${i} · 修复侧栏搜索高亮`, file = join(home, 'sessions', id + '.jsonl')
      writeFileSync(file, JSON.stringify({ type: 'session_meta', payload: { id, cwd, title } }) + '\n')
      cs.run(id, file, cwd, title, t + i); os.run(id, title, cwd, t, t + i)
      writeFileSync(join(dir, id + '.jsonl'), JSON.stringify({ type: 'user', sessionId: id, cwd, message: { role: 'user', content: title } }) + '\n' +
        JSON.stringify({ type: 'assistant', sessionId: id, cwd, message: { role: 'assistant', content: 'x'.repeat(8192) } }) + '\n')
    }
    const m = o.prepare('INSERT INTO message VALUES(?,?,?)'), p = o.prepare('INSERT INTO part VALUES(?,?,?,?)')
    const pad = i => String(i).padStart(5, '0')
    for (let j = 0; j < 256; j++) {
      const a = j % 2 === 1, id = 'msg_' + pad(j)
      m.run(id, 'ses_99', JSON.stringify({ id, role: a ? 'assistant' : 'user', time: { created: t + j * 1000,
        ...(a ? { completed: t + j * 1000 + 500 } : {}) }, ...(a ? { parentID: `msg_${pad(j - 1)}`, finish: 'stop', path: { cwd } } : {}) }))
      p.run('prt_' + pad(j), id, 'ses_99', JSON.stringify({ type: 'text', text: a ? 'x'.repeat(32768) : `Question ${j}` }))
    }
    o.exec('COMMIT'); c.exec('COMMIT')
  } finally { c.close(); o.close() }
}
const h = new HistoryReferenceService({ dataDir: join(home, 'kun'), codexHome: home, claudeHome: home, opencodeHome: home,
  enabled: () => true, enabledFor: () => true, threadService: {}, defaultModel: () => ({ model: 'test' }) })
let snapshot
async function sample(label) {
  await sleep(8); global.gc(); await sleep(10); global.gc()
  const { heapUsed, heapTotal, rss, external, arrayBuffers } = process.memoryUsage()
  console.log(label, 'heapUsed,heapTotal,rss,external,arrayBuffers MiB:',
    [heapUsed, heapTotal, rss, external, arrayBuffers].map(v => (v / 1048576).toFixed(2)).join(', '))
  assert.ok(rss < 450 * 1048576, 'Stop at soft guard')
}
async function refresh() {
  const res = await Promise.all(['codex', 'claude-code', 'opencode'].map(id => h.discover({ cwd, recent: true, limit: 20 }, id)))
  assert.deepEqual(res.map(a => a.length), [20, 20, 20]); snapshot = JSON.stringify(res)
}
async function preview(cursor, sessionId = 'ses_99') {
  const r = await h.preview({ path, sessionId, sourceKind: 'sqlite', limit: 12, cursor }, 'opencode')
  assert.equal(r.session.sessionId, sessionId)
  assert.equal(r.page.itemCount, 12)
  if (sessionId === 'ses_99') {
    assert.equal(r.cutoffTotal, 128)
    assert.equal(r.cutoffs.length, cursor ? 0 : 40)
  }
  JSON.stringify(r)
  return r.page.nextCursor
}
async function longClaudePreview() {
  const path = join(home, 'large.jsonl'), cwd = '/sample/projects/demo/project'
  const sessionId = 'aabbccdd-1111-1111-1111-222233334444'
  const row = (type, uuid, parentUuid, content) => JSON.stringify({
    type, uuid, parentUuid, sessionId, cwd, timestamp: '2026-11-01T11:11:11.000Z',
    message: { role: type, content, ...(type === 'assistant' ? { stop_reason: 'end_turn' } : {}) }
  }) + '\n'
  const id = (role, i) => `${role}aaaaaaa-1111-1111-1111-${String(i).padStart(12, '0')}`
  for (let i = 0; i < 8000; i++) {
    appendFileSync(path, row('user', id('b', i), i ? id('a', i - 1) : null, '模拟问题'.repeat(40)) +
      row('assistant', id('a', i), id('b', i), 'reply'))
  }
  const read = async (label, options, count) => {
    const result = await h.preview({ path, limit: 12, ...options }, 'claude-code')
    const bytes = Buffer.byteLength(JSON.stringify(result))
    console.log(label, { bytes, cutoffs: result.cutoffs.length, pageItems: result.page.itemCount })
    assert.equal(result.cutoffTotal, 8000)
    assert.equal(result.cutoffs.length, count)
    assert.equal(result.page.itemCount, options.cutoffStart === undefined ? 12 : 0)
    assert.ok(bytes < 64 * 1024)
    return result
  }
  const first = await read('Claude first page', {}, 40)
  const { previewId, page: { nextCursor: cursor } } = first
  assert.ok(cursor && previewId)
  assert.equal(first.cutoffStart, 7960)
  await read('Claude older page', { previewId, cursor }, 0)
  const oldest = await read('Claude first options', { previewId, cutoffStart: 0 }, 40)
  assert.ok(oldest.cutoffs[0].turnId.endsWith(id('b', 0)) && oldest.cutoffs[0].version)
}
try {
  seed(); await sample('setup')
  const now = Date.now
  const intervals = process.argv.includes('--intervals')
  console.log('refresh mode:', intervals ? 'one simulated minute per refresh' : 'burst')
  try {
    for (let i = 1; i <= 500; i++) {
      if (intervals) Date.now = () => now() + i * 60000
      await refresh()
      if ([1, 20, 50, 100, 200, 300, 400, 500].includes(i)) await sample('refresh ' + i)
    }
  } finally { Date.now = now }
  console.log('list bytes', Buffer.byteLength(snapshot)); await sleep(650); await sample('idle')
  let cursor
  for (let i = 1; i <= 20; i++) {
    const next = await preview(cursor)
    assert.ok(next && next !== cursor, 'Each page must advance')
    cursor = next
    if ([1, 5, 10, 15, 20].includes(i)) await sample('page ' + i)
  }
  await sleep(800); await sample('end')
  // Switch between 100 distinct nonempty sessions after the original benchmark.
  const db = new DatabaseSync(path)
  try {
    const msg = db.prepare('INSERT INTO message VALUES(?,?,?)'), part = db.prepare('INSERT INTO part VALUES(?,?,?,?)')
    db.exec('BEGIN')
    for (let n = 0; n < 99; n++) {
      const sid = `ses_${n}`
      for (let j = 0; j < 12; j++) {
        const id = `msg_${n}_${String(j).padStart(2, '0')}`
        msg.run(id, sid, JSON.stringify({ role: j ? 'assistant' : 'user', parentID: `msg_${n}_00`, time: { created: t, completed: t + j }, finish: 'stop' }))
        part.run('part_' + id, id, sid, JSON.stringify({ type: 'text', text: j ? 'y'.repeat(8192) : sid }))
      }
    }
    db.exec('COMMIT')
  } finally { db.close() }
  await sample('switch baseline')
  for (let i = 1; i <= 100; i++) {
    await preview(undefined, 'ses_' + (i - 1))
    if (i % 25 === 0) await sample('switch ' + i)
  }
  await sleep(800); await sample('settled')
  await longClaudePreview()
} finally { h.stopProjectWatch(); tmp.remove() }
