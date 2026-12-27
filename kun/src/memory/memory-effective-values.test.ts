import { describe, expect, it } from 'vitest'
import { MemoryTimelineResult, type MemoryChange, type MemoryTimelineRequest } from '../contracts/memory-timeline.js'
import { backends, day, replayFixture, type Backend } from './memory-longitudinal.test-support.js'
import { isHiddenProposal } from './memory-timeline-policy.js'
import { resolveMemoryTurnContext } from './memory-turn-context.js'

const id = 'mem_plan', sibling = 'mem_sibling', query = 'project package manager'
const pnpm = 'Project package manager: pnpm', yarn = 'Project package manager: yarn', bun = 'Project package manager: bun'

async function fixture(backend: Backend) {
  const f = await replayFixture()
  let store = await f.open(backend)
  const run = (request: MemoryTimelineRequest) => store.timeline(id, request, f.access)
  const change = (expectedRevision: number, change: MemoryChange, action: 'commit' | 'propose' = 'commit') => run({
    action, change, expectedRevision, operationId: `op_${expectedRevision}`, reason: 'user review'
  })
  const recall = async () => (await resolveMemoryTurnContext(store, { ...f.access, query }, f.now())).memories.map(m => m.content)
  const forget = () => store.lifecycle(sibling, { action: 'forget', expectedRevision: 1 }, f.access)
  return { ...f, get store() { return store }, run, change, recall, forget,
    restart: async () => { store = await f.open(backend, true) } }
}

describe.each(backends)('%s memory effective values', backend => {
  it('redacts a matching future event, blocks implicit copies and still lets the owner cancel by revision', async () => {
    const f = await fixture(backend)
    await f.store.createWithId(id, { ...f.access, content: pnpm })
    await f.store.createWithId(sibling, { ...f.access, content: yarn })
    f.at(1)
    await f.change(1, { kind: 'set', effectiveFrom: day(5), content: yarn })
    await f.change(2, { kind: 'revert', target: 2 }, 'propose')
    f.at(2); await f.forget(); await f.restart()
    const data = MemoryTimelineResult.parse(await f.run({ action: 'query' }))
    expect(data.content).toBe(pnpm)
    expect(data.entries[1]).toMatchObject({ revision: 2, effectiveFrom: day(5) })
    expect(isHiddenProposal(data.proposals[0])).toBe(true)
    expect(JSON.stringify(data)).not.toContain(yarn)
    const future = await f.run({ action: 'query', effectiveAt: day(5) })
    expect(future.status).toBe('unknown')
    expect(future.selectedRevision).toBeUndefined()
    expect(JSON.stringify(future)).not.toContain(yarn)
    const decision = { operationId: 'review', proposalId: 'op_2', expectedRevision: 3 }
    await expect(f.run({ ...decision, action: 'accept' })).rejects.toThrow('forgotten')
    await expect(f.change(3, { kind: 'revert', target: 2 })).rejects.toThrow('forgotten')
    await expect(f.change(3, { kind: 'correct', target: 2, effectiveFrom: day(4) })).rejects.toThrow('forgotten')
    await expect(f.change(3, { kind: 'set', content: yarn })).rejects.toThrow('forgotten')
    expect((await f.run({ ...decision, action: 'reject' })).outcome).toBe('rejected')
    const result = await f.change(4, { kind: 'cancel', target: 2 })
    expect(result.outcome).toBe('committed')
    expect(JSON.stringify(result)).not.toContain(yarn)
    f.at(5); await f.restart()
    expect(await f.recall()).toEqual([pnpm])
    expect((await f.store.getById(id, f.access)).content).toBe(pnpm)
    expect((await f.run({ action: 'query', effectiveAt: day(5) })).content).toBe(pnpm)
  })

  it('keeps an independent confirmed value readable and editable, without reusing a forgotten historical value', async () => {
    const f = await fixture(backend)
    await f.store.createWithId(id, { ...f.access, content: pnpm })
    await f.store.createWithId(sibling, { ...f.access, content: pnpm })
    f.at(1); await f.change(1, { kind: 'set', effectiveFrom: day(3), content: yarn })
    f.at(2); await f.forget(); await f.restart()
    expect(await f.recall()).toEqual([pnpm])
    expect((await f.run({ action: 'query' })).content).toBe(pnpm)
    f.at(3)
    expect(await f.recall()).toEqual([yarn])
    const current = await f.run({ action: 'query' })
    expect(current.content).toBe(yarn)
    expect(JSON.stringify(current)).not.toContain(pnpm)
    expect((await f.run({ action: 'query', effectiveAt: day(1) })).content).toBeUndefined()
    await expect(f.change(2, { kind: 'revert', target: 1 })).rejects.toThrow('forgotten')
    await f.change(2, { kind: 'set', content: bun })
    await f.restart(); expect(await f.recall()).toEqual([bun])
    await expect(f.store.createWithId('mem_copy', { ...f.access, content: pnpm })).rejects.toThrow('forgotten')
  })

  it('requires a fresh explicit restore after a proposal target was withdrawn, without consuming a failed decision', async () => {
    const f = await fixture(backend)
    await f.store.createWithId(id, { ...f.access, content: pnpm })
    f.at(1); await f.change(1, { kind: 'set', content: yarn })
    f.at(2); await f.change(2, { kind: 'set', content: bun })
    f.at(3); await f.change(3, { kind: 'revert', target: 2 }, 'propose')
    f.at(4); await f.change(4, { kind: 'cancel', target: 2 })
    await f.restart(); f.at(5)
    const decision = { expectedRevision: 5, operationId: 'decision', proposalId: 'op_3' }
    await expect(f.run({ ...decision, action: 'accept' })).rejects.toThrow('retired')
    expect(await f.run({ action: 'query' })).toMatchObject({ revision: 5, content: bun, proposals: [{ id: 'op_3' }] })
    expect(await f.recall()).toEqual([bun])
    await f.run({ ...decision, action: 'reject' })
    expect(await f.change(6, { kind: 'revert', target: 2 })).toMatchObject({ revision: 7, content: yarn })
    await f.restart(); expect(await f.recall()).toEqual([yarn])
  })

  it('restores absent bounds in both directions and respects disabled and expired snapshots', async () => {
    const f = await fixture(backend)
    const rollback = async (expectedRevision: number, targetRevision: number) => (await f.store.lifecycle(id,
      { action: 'rollback', expectedRevision, targetRevision }, f.access)).memory!
    await f.store.createWithId(id, { ...f.access, content: pnpm, validFrom: day(4) })
    f.at(1)
    await f.store.update(id, { expectedRevision: 1, content: yarn, validFrom: null, validTo: day(3), expiresAt: day(2) }, f.access)
    await f.restart()
    const first = await rollback(2, 1)
    expect(first).toMatchObject({ revision: 3, content: pnpm, validFrom: day(4) })
    expect(first.validTo).toBeUndefined()
    expect(first.expiresAt).toBeUndefined()
    expect(await f.recall()).toEqual([])
    f.at(5); await f.restart(); expect(await f.recall()).toEqual([pnpm])
    const expired = await rollback(3, 2)
    expect(expired).toMatchObject({ revision: 4, content: yarn, validTo: day(3), expiresAt: day(2) })
    expect(expired.validFrom).toBeUndefined()
    expect(expired.history.at(-1)?.operation).toBe('rollback')
    expect(await f.recall()).toEqual([])
    await f.store.lifecycle(id, { action: 'disable', expectedRevision: 4 }, f.access)
    expect((await rollback(5, 3)).disabledAt).toBe(day(5))
    await f.restart(); expect(await f.recall()).toEqual([])
  })

  it('compares only the current value of a keyed fact, deduplicating until the next disagreement', async () => {
    const f = await fixture(backend)
    const fields = { ...f.access, type: 'fact' as const, factKey: 'package-manager' }
    await f.store.createWithId(id, { ...fields, content: pnpm, normalizedValue: 'pnpm' })
    await f.store.createWithId(sibling, { ...fields, content: yarn, normalizedValue: 'yarn' })
    f.at(1); await f.change(1, { kind: 'set', content: yarn, effectiveFrom: day(2) })
    await f.change(2, { kind: 'set', content: bun, effectiveFrom: day(3) })
    expect(await f.recall()).toEqual([])
    expect((await f.store.diagnostics()).lastRetrieval?.filtered.conflicting).toBe(2)
    f.at(2); expect(await f.recall()).toEqual([yarn])
    expect((await f.store.getById(id, f.access)).normalizedValue).toBeUndefined()
    await f.restart(); expect(await f.recall()).toEqual([yarn])
    expect((await f.store.diagnostics()).lastRetrieval?.filtered.duplicate).toBe(1)
    f.at(3); expect(await f.recall()).toEqual([])
    expect((await f.store.diagnostics()).lastRetrieval?.filtered.conflicting).toBe(2)
  })

  it('compares seconds, fractional seconds, starts, ends and expirations at the same millisecond', async () => {
    const f = await fixture(backend)
    const second = day(1).replace('.000Z', 'Z'), half = second.replace('Z', '.5Z')
    await f.store.createWithId(id, { ...f.access, content: pnpm })
    await f.store.createWithId(sibling, { ...f.access, content: yarn, validFrom: second, validTo: day(2).replace('.000Z', 'Z') })
    await f.store.createWithId('mem_extra', { ...f.access, content: bun, validFrom: day(1), expiresAt: half })
    await f.restart()
    for (const [clock, conflicting] of [
      [new Date(Date.parse(day(1)) - 1).toISOString(), 0], [day(1), 3], [second, 3],
      [day(1).replace('.000Z', '.499Z'), 3], [day(1).replace('.000Z', '.500Z'), 2],
      [new Date(Date.parse(day(2)) - 1).toISOString(), 2], [day(2), 0], [day(0), 0]
    ] as const) {
      f.atTime(clock)
      expect(await f.recall(), clock).toEqual(conflicting ? [] : [pnpm])
      const trace = (await f.store.diagnostics()).lastRetrieval!
      expect(trace.filtered.conflicting ?? 0, clock).toBe(conflicting)
      if (backend === 'Hybrid') {
        expect(trace.mode).toBe('sqlite-fts5')
        expect(trace.filtered.lifecycle).toBe(conflicting === 3 ? 0 : conflicting === 2 ? 1 : 2)
      }
    }
  })
})
