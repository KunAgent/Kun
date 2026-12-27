import { writeFile } from 'node:fs/promises'
import { expect, it } from 'vitest'
import { MemoryRecord } from '../contracts/memory.js'
import { backends, day, replayFixture } from './memory-longitudinal.test-support.js'

const count = 10_000
// Fixed one-based positions: don't move the goalposts if the scan cap changes.
const probes = [1, 5_000, 5_001, count]
const suffix = (n: number) => String(n).padStart(5, '0')
const id = (n: number) => `mem_${suffix(n)}`
const token = (n: number) => `modulefixture${suffix(n)}`
const scale = process.env.KUN_MEMORY_SCALE

it.runIf(scale === '1' || scale === 'strict')('10k: checks storage and reports exact top-5 recall across the scan boundary', async () => {
  const f = await replayFixture()
  const template = MemoryRecord.parse({
    id: id(1), scope: 'workspace', ...f.access, content: token(1), provenance: { kind: 'user' },
    createdAt: day(0), updatedAt: day(0)
  })
  for (let start = 1; start <= count; start += 32) {
    const batch = []
    for (let n = start; n < start + 32 && n <= count; n++) {
      const row = { ...template, id: id(n), content: `Release checklist for ${token(n)} requires review` }
      batch.push(writeFile(f.path(row.id), JSON.stringify(row)))
    }
    await Promise.all(batch)
  }

  for (const backend of backends) {
    const started = performance.now()
    const store = await f.open(backend)
    const openMs = Math.round(performance.now() - started)
    const samples = []
    for (const n of probes) {
      const expected = id(n)
      expect((await store.getById(expected, f.access)).content).toContain(token(n))
      const before = performance.now()
      const rows = await store.retrieve({ ...f.access, query: token(n), limit: 5 })
      const ms = Math.round(performance.now() - before)
      expect(rows.length).toBeLessThanOrEqual(5)
      const rank = rows.findIndex(row => row.id === expected && row.content.includes(token(n))) + 1
      samples.push({ position: n, rank: rank || null, ms })
    }
    const d = await store.diagnostics()
    const missed = samples.filter(s => !s.rank).map(s => s.position)
    console.log('memory-10k', JSON.stringify({ backend, openMs, canonical: d.canonicalCount, indexed: d.indexedCount,
      mode: d.lastRetrieval?.mode, tailCandidates: d.lastRetrieval?.candidateCount, samples,
      hitsAt5: probes.length - missed.length, queries: probes.length, missed, fullRecall: !missed.length }))
    expect(d).toMatchObject({ canonicalCount: count, activeCount: count, malformedCount: 0, staleCount: 0,
      ...(backend === 'Hybrid'
        ? { indexState: 'ready', indexedCount: count, lastRetrieval: { mode: 'sqlite-fts5' } }
        : { indexState: 'filesystem', lastRetrieval: { mode: 'filesystem-fallback' } }) })
    // Report both stores even when one fails the full gate.
    expect.soft(missed, `${backend} missing positions`).toEqual([])
  }

  // Reconcile one canonical edit into the existing 10k projection on restart.
  const writer = await f.open('File')
  f.at(1)
  const content = 'Marigold changelog'
  await writer.update(id(count), { content, expectedRevision: 1 }, f.access)
  const reopened = await f.open('Hybrid')
  const rows = await reopened.retrieve({ ...f.access, query: 'Marigold', limit: 5 })
  expect(rows.map(row => [row.id, row.content, row.revision])).toEqual([[id(count), content, 2]])
  expect(await reopened.diagnostics()).toMatchObject({ indexState: 'ready', indexedCount: count,
    staleCount: 0, lastRetrieval: { mode: 'sqlite-fts5' } })
}, 180_000)
