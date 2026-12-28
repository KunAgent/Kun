// Only synthetic records. Compare digests over exact bytes, not the memory index
// or a retrieval API that is allowed to omit deleted or malformed records.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import Database from 'better-sqlite3'
import { HybridMemoryIndex } from '../../kun/src/adapters/hybrid/hybrid-memory-index.ts'
import { migrateMemoryIndex } from '../../kun/src/adapters/hybrid/hybrid-memory-migrations.ts'
import { canonicalMemoryHash } from '../../kun/src/memory/memory-record-normalizer.ts'
import { MemoryCapabilityConfig } from '../../kun/src/contracts/capabilities.ts'
import { FileMemoryStore } from '../../kun/src/memory/memory-store.ts'
import { readMemoryForgetting } from '../../kun/src/memory/memory-forgetting.ts'
import { readMemoryErasureOperation } from '../../kun/src/memory/memory-erasure-operations.ts'
import { relationBinding } from '../../kun/src/memory/memory-relations.ts'

function openMemory(rootDir) {
  return new FileMemoryStore({ rootDir, config: MemoryCapabilityConfig.parse({ enabled: true }),
    nowIso: () => '2025-01-02T03:04:05.000Z' })
}

export async function exportMemory(root) {
  const rootDir = join(root, 'memory')
  const store = openMemory(rootDir)
  const make = (id, content, options = {}) => store.createWithId(id, { content, scope: 'user', ...options })
  const source = await make('mem_source', 'Database version 17.')
  const target = await make('mem_target', 'Database version 16.')
  const span = { start: 0, end: 8 }
  await store.relations({ action: 'propose', access: {}, proposals: [{ source: relationBinding(source),
    target: relationBinding(target), kind: 'contradicts', sourceEvidence: span, targetEvidence: span }] })
  const soft = await make('mem_soft', '忘记的条目')
  await store.lifecycle(soft.id, { action: 'forget', expectedRevision: soft.revision })
  const old = await make('mem_old', 'irreversible erasure')
  const child = await make('mem_child', 'replacement', { supersedes: old.id })
  const current = await store.getById(old.id)
  const erase = { action: 'erase', expectedRevision: current.revision,
    confirmation: { memoryId: old.id, irreversible: true } }
  const erased = await store.lifecycle(old.id, erase)
  assert.deepEqual(erased.affectedIds.slice().sort(), [child.id, old.id])
  assert.deepEqual(await store.lifecycle(old.id, erase), erased)
  const ledger = await readMemoryForgetting(rootDir)
  assert.equal(ledger.barriers.length, 3)
  const op = ledger.barriers.find(b => b.memoryId === old.id)?.operationId
  assert(op)
  assert.equal((await readMemoryErasureOperation(rootDir, op)).memoryId, old.id)
  assert.equal((await store.get(soft.id)).deletedAt, '2025-01-02T03:04:05.000Z')
  const db = new Database(join(root, 'domains', 'memory-index.sqlite'))
  try {
    migrateMemoryIndex(db)
    const index = new HybridMemoryIndex(db)
    for (const record of [source, target, await store.get(soft.id)]) index.upsert(record, canonicalMemoryHash(record))
    index.integrityCheck()
    assert.equal(db.prepare('SELECT count(*) AS n FROM memory_fts').get().n, 2)
  } finally { db.close() }
  const names = (await readdir(rootDir, { recursive: true })).filter(name => name.endsWith('.json'))
    .map(name => name.replaceAll('\\', '/')).sort()
  assert.equal(names.length, 6)
  const inventory = createHash('sha256')
  for (const name of names) {
    const bytes = await readFile(join(rootDir, name))
    assert(!bytes.includes('irreversible erasure') && !bytes.includes('replacement'))
    const length = Buffer.alloc(8)
    length.writeBigUInt64BE(BigInt(Buffer.byteLength(name)))
    inventory.update(length).update(name).update(createHash('sha256').update(bytes).digest())
  }
  const report = { documents: names.length, records: 3, barriers: 3, erased: 2, receipts: 1, relations: 1,
    digest: inventory.digest('hex') }
  return { report, async checkRestore(archive, dir) {
    // Take names only from the synthetic source, never resolve paths supplied by a database.
    assert.deepEqual(Object.keys(archive).sort(), names)
    await mkdir(dir)
    for (const name of names) {
      const path = join(dir, name)
      assert.equal(archive[name], await readFile(join(rootDir, name), 'utf8'))
      await mkdir(dirname(path), { recursive: true })
      await writeFile(path, archive[name], { flag: 'wx' })
    }
    const restored = openMemory(dir)
    assert.deepEqual(await restored.list({ includeDeleted: true }), await store.list({ includeDeleted: true }))
    const list = { action: 'list', memoryId: source.id, access: {}, limit: 10 }
    const original = await store.relations(list)
    assert.equal(original.relations.length, 1)
    assert.deepEqual(await restored.relations(list), original)
    assert.deepEqual(await readMemoryForgetting(dir), ledger)
    assert.equal((await restored.get(soft.id)).deletedAt, '2025-01-02T03:04:05.000Z')
    for (const record of [old, child]) {
      assert.equal(await restored.get(record.id, true), undefined)
      assert.equal(await restored.isForgotten({ scope: 'user', content: record.content }), true)
    }
    assert.deepEqual(await restored.lifecycle(old.id, erase), erased)
    await assert.rejects(restored.createWithId('mem_recapture', { scope: 'user', content: old.content }), /forgotten/i)
  } }
}
