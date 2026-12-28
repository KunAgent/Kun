import { readFile, writeFile } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'
import type { MemoryChange } from '../contracts/memory-timeline.js'
import { MemoryForgottenError } from './memory-forgetting.js'
import { backends, day, replayFixture } from './memory-longitudinal.test-support.js'
import { MemoryNotFoundError } from './memory-not-found-error.js'
import { MemoryRevisionConflictError } from './memory-revisions.js'
import { resolveMemoryTurnContext } from './memory-turn-context.js'

describe.each(backends)('%s longitudinal memory', backend => {
  const mode = backend === 'Hybrid' ? 'sqlite-fts5' : 'filesystem-fallback'

  it('replays a year of scheduled changes, reversals, access revocation and forgetting', async () => {
    const f = await replayFixture()
    let store = await f.open(backend)
    const id = 'mem_dispatch'
    const query = 'dispatch beacon'
    const input = (content: string) => ({ ...f.access, scope: 'workspace' as const, content })
    const initial = 'dispatch beacon: harbor'
    await store.createWithId(id, input(initial))
    await store.createWithId('mem_foreign', { ...input('dispatch beacon: foreign'), ...f.foreign })
    const values = new Set([initial, 'dispatch beacon: foreign'])
    let revision = 1
    async function commit(change: MemoryChange) {
      const result = await store.timeline(id, {
        action: 'commit', expectedRevision: revision, operationId: `edit_${revision}`, change, reason: 'schedule review'
      }, f.access)
      revision++
      expect(result).toMatchObject({ revision, outcome: 'committed' })
      if ('content' in change && change.content) values.add(change.content)
    }
    async function check(expected?: string) {
      const turn = await resolveMemoryTurnContext(store, { ...f.access, query }, f.now())
      const label = `${new Date(f.now()).toISOString()} r${revision}`
      expect(turn.memories.map(row => [row.id, row.content]), label).toEqual(expected ? [[id, expected]] : [])
      expect(turn.directiveBlocks).toEqual([])
      const rendered = turn.referenceBlocks.join('')
      if (expected) expect(rendered, label).toContain(expected)
      else expect(rendered, label).toBe('')
      for (const value of values) if (value !== expected) expect(rendered, label).not.toContain(value)
      expect((await store.diagnostics()).lastRetrieval?.mode, label).toBe(mode)
    }
    const asOf = (effective: number, known: number) => store.timeline(id, {
      action: 'query', effectiveAt: day(effective), knownAt: day(known)
    }, f.access)

    await check(initial)
    let previous = initial
    for (let cycle = 0; cycle < 12; cycle++) {
      const start = 1 + cycle * 30
      const normal = `dispatch beacon: station-${String(cycle).padStart(2, '0')}`
      const temporary = `dispatch beacon: outage-${String(cycle).padStart(2, '0')}`
      f.at(start)
      await commit({ kind: 'set', content: normal, effectiveFrom: day(start + 7) })
      await commit({ kind: 'override', content: temporary, effectiveFrom: day(start + 4), effectiveTo: day(start + 10) })
      await check(previous)
      f.at(start + 4); await check(temporary)
      f.at(start + 7)
      if (cycle % 3 === 2) store = await f.open(backend, cycle === 5)
      await check(temporary)
      f.at(start + 10); await check(normal)
      if (cycle === 5) {
        f.at(start + 9); await check(temporary)
        f.at(start + 11); await check(normal)
      }
      previous = normal
    }

    // Correct the last default retroactively and then revoke the correction.
    const corrected = 'dispatch beacon: alternate'
    f.at(361)
    await commit({ kind: 'correct', target: revision - 1, content: corrected, effectiveFrom: day(338) })
    await check(corrected)
    f.at(362)
    await commit({ kind: 'cancel', target: revision })
    store = await f.open(backend, true)
    await check(previous)
    expect((await asOf(350, 360)).content).toBe(previous)
    expect((await asOf(350, 361)).content).toBe(corrected)
    expect((await asOf(350, 362)).content).toBe(previous)
    expect((await asOf(5, 362)).content).toBe('dispatch beacon: outage-00')

    f.allowWorkspace(false)
    await check()
    await expect(asOf(350, 361)).rejects.toBeInstanceOf(MemoryNotFoundError)
    store = await f.open(backend)
    await check()
    f.allowWorkspace(true)
    await check(previous)
    f.at(363)
    await store.lifecycle(id, { action: 'disable', expectedRevision: revision }, f.access)
    revision++
    store = await f.open(backend, true)
    await check()
    await expect(asOf(5, 362)).rejects.toBeInstanceOf(MemoryNotFoundError)
    f.at(364)
    await store.lifecycle(id, { action: 'restore', expectedRevision: revision }, f.access)
    revision++
    store = await f.open(backend)
    await check(previous)
    f.at(365)
    await store.lifecycle(id, { action: 'forget', expectedRevision: revision }, f.access)
    revision++
    for (const rebuild of [false, true]) {
      // Neither rolling back to the first override nor jumping ahead undoes forgetting.
      f.at(rebuild ? 730 : 5)
      store = await f.open(backend, rebuild)
      await check()
      await expect(asOf(350, 361)).rejects.toBeInstanceOf(MemoryNotFoundError)
      expect(await store.list(f.access)).toEqual([])
      for (const content of [initial, 'dispatch beacon: outage-00', corrected, previous]) {
        await expect(store.createWithId('mem_retry', input(content))).rejects.toBeInstanceOf(MemoryForgottenError)
      }
      expect((await store.getById('mem_foreign', f.foreign)).content).toBe('dispatch beacon: foreign')
    }
  }, 60_000)

  it('upgrades unversioned JSON on edit only and survives a fresh projection', async () => {
    const f = await replayFixture()
    // Literal disk shapes, not normalized through the current writer or schema.
    const legacy = (id: string, content: string) => ({ id, ...f.access, scope: 'workspace', content,
      tags: ['preference'], confidence: 0.9, createdAt: day(0), updatedAt: day(1) })
    const style = legacy('mem_style', 'Formatter uses tabs')
    const keep = legacy('mem_keep', 'Tea kettle uses brass')
    const tombstone = { ...legacy('mem_deleted', 'retired weather balloon'), deletedAt: day(2) }
    const erase = { ...legacy('mem_erase', 'Lantern color violet'), schemaVersion: 2, revision: 3 }
    const seed = [style, keep, tombstone, erase]
    for (const row of seed) await writeFile(f.path(row.id), JSON.stringify(row))
    f.at(30)
    let store = await f.open(backend)
    expect((await store.list(f.access)).map(row => row.id).sort()).toEqual([erase.id, keep.id, style.id])
    expect(await store.getById(style.id, f.access)).toMatchObject({ ...style, schemaVersion: 2,
      revision: 1, authority: 'reference', type: 'preference', observedAt: day(1) })
    expect(await store.retrieve({ ...f.access, query: 'retired weather balloon', limit: 5 })).toEqual([])
    for (const row of seed) expect(await readFile(f.path(row.id), 'utf8')).toBe(JSON.stringify(row))

    const content = 'Formatter uses spaces'
    await store.update(style.id, { expectedRevision: 1, content }, f.access)
    expect(JSON.parse(await readFile(f.path(style.id), 'utf8'))).toMatchObject({ schemaVersion: 2, revision: 2, content })
    await store.lifecycle(erase.id, { action: 'erase', expectedRevision: 3,
      confirmation: { memoryId: erase.id, irreversible: true } }, f.access)
    f.at(31)
    store = await f.open(backend, true)
    await expect(readFile(f.path(erase.id))).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(store.createWithId('mem_recapture', { ...f.access, scope: 'workspace', content: erase.content }))
      .rejects.toBeInstanceOf(MemoryForgottenError)
    expect((await store.list(f.access)).map(row => row.id).sort()).toEqual([keep.id, style.id])
    await expect(store.update(style.id, { expectedRevision: 1, content: style.content }, f.access))
      .rejects.toBeInstanceOf(MemoryRevisionConflictError)
    expect((await store.history(style.id, f.access)).history[0].snapshot.content).toBe(style.content)
    expect((await store.retrieve({ ...f.access, query: 'Formatter', limit: 5 })).map(row => row.content)).toEqual([content])
    expect(await store.diagnostics()).toMatchObject({ tombstoneCount: 1, malformedCount: 0, lastRetrieval: { mode } })
    expect(await store.list(f.foreign)).toEqual([])
    for (const row of [keep, tombstone]) expect(await readFile(f.path(row.id), 'utf8')).toBe(JSON.stringify(row))
  })

  it('preserves unknown and truncated files on read, same-ID retries and rebuild', async () => {
    const f = await replayFixture()
    const record = { ...f.access, scope: 'workspace', content: 'quartz signal', createdAt: day(0), updatedAt: day(0) }
    const unknown = Object.entries({
      mem_future: JSON.stringify({ ...record, id: 'mem_future', schemaVersion: 999 }),
      mem_extension: JSON.stringify({ ...record, id: 'mem_extension', schemaVersion: 2, unknownField: true }),
      mem_truncated: '{"id":"mem_truncated","content":'
    })
    for (const [id, raw] of unknown) await writeFile(f.path(id), raw)
    for (const rebuild of [false, true]) {
      const store = await f.open(backend, rebuild)
      if (!rebuild) await store.createWithId('mem_valid', { ...f.access, scope: 'workspace', content: 'copper beacon' })
      expect((await store.list(f.access)).map(row => row.id)).toEqual(['mem_valid'])
      expect(await store.retrieve({ ...f.access, query: 'quartz signal', limit: 5 })).toEqual([])
      expect(await store.diagnostics()).toMatchObject({ malformedCount: unknown.length, lastRetrieval: { mode } })
      for (const [id, raw] of unknown) {
        await expect(store.getById(id, f.access)).rejects.toBeInstanceOf(MemoryNotFoundError)
        expect(await readFile(f.path(id))).toEqual(Buffer.from(raw))
        await expect(store.createWithId(id, { ...f.access, scope: 'workspace', content: 'replacement' }))
          .rejects.toBeInstanceOf(MemoryRevisionConflictError)
        expect(await readFile(f.path(id))).toEqual(Buffer.from(raw))
      }
    }
  })
})
