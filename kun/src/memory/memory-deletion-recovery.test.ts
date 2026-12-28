import { createHash } from 'node:crypto'
import { readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { memoryLifecycle } from '../server/routes/memory-lifecycle.js'
import { memoryErasureOperationId, prepareMemoryErasureOperation, readMemoryErasureOperation } from './memory-erasure-operations.js'
import { readMemoryForgetting, recordMemoryForgetting } from './memory-forgetting.js'
import { backends, day, replayFixture, type Backend } from './memory-longitudinal.test-support.js'
import { resolveMemoryTurnContext } from './memory-turn-context.js'

const fault = vi.hoisted(() => ({ read: '', remove: '' }))
vi.mock('node:fs/promises', async importOriginal => {
  const fs = await importOriginal<typeof import('node:fs/promises')>()
  const once = (op: keyof typeof fault, path: unknown) => {
    if (!fault[op] || path !== fault[op]) return
    fault[op] = ''
    throw Object.assign(new Error('injected temporary I/O error'), { code: 'EIO' })
  }
  return { ...fs,
    readFile: async (...args: Parameters<typeof fs.readFile>) => { once('read', args[0]); return fs.readFile(...args) },
    rm: async (...args: Parameters<typeof fs.rm>) => { once('remove', args[0]); return fs.rm(...args) }
  }
})

const id = 'mem_source', middle = 'mem_middle', leaf = 'mem_leaf', other = 'mem_unrelated'
const ids = [id, middle, leaf].sort()
const erase = { action: 'erase', expectedRevision: 1, confirmation: { memoryId: id, irreversible: true } } as const
const forget = { action: 'forget', expectedRevision: 1 } as const
const receiptId = memoryErasureOperationId(id, 1)

async function chain(backend: Backend, foreign = false) {
  const f = await replayFixture()
  let store = await f.open(backend)
  const root = dirname(f.path(id))
  const derived = (source: string) => ({ sourceMemoryIds: [source], sourceSessionIds: ['session'],
    reason: 'summary', evidenceStatus: 'user-stated' as const })
  const source = await store.createWithId(id, { ...f.access, content: 'Original convention' })
  await store.createWithId(middle, { ...f.access, content: 'Intermediate summary', consolidation: derived(id) })
  await store.createWithId(leaf, { ...foreign ? f.foreign : f.access, content: 'Build with quartzrunner', consolidation: derived(middle) })
  await store.createWithId(other, { ...f.access, content: 'Independent record' })
  const turn = async () => (await resolveMemoryTurnContext(store, { ...f.access, query: 'quartzrunner' }, f.now())).memories.map(m => m.id)
  const route = (body: typeof erase | typeof forget) => memoryLifecycle(store, id,
    new Request(`http://kun/memory/${id}/lifecycle?workspace=${encodeURIComponent(f.access.workspace)}`,
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }))
  return { ...f, root, get store() { return store }, turn, route,
    restart: async () => { store = await f.open(backend, true) },
    async partial(erased: boolean) {
      if (erased) await prepareMemoryErasureOperation(root, receiptId, source, [id], day(1))
      await recordMemoryForgetting(root, [source], erased, day(1), erased ? receiptId : undefined)
      f.at(2)
    } }
}

describe.each(backends)('%s deletion impact and recovery', backend => {
  for (const request of [erase, forget]) {
    it(`${request.action}: does not report isolation on a single EIO; the same request recovers after restart`, async () => {
      const f = await chain(backend)
      fault.read = f.path(middle)
      const response = await f.route(request)
      expect(fault.read).toBe('')
      expect(response.status).toBe(409)
      expect(JSON.stringify(response.body)).not.toMatch(/hidden|incomplete|erased":true/)
      expect((await readMemoryForgetting(f.root)).barriers).toEqual([])
      expect(await readMemoryErasureOperation(f.root, receiptId)).toBeUndefined()
      await f.restart()
      expect(await f.turn()).toContain(leaf)
      const result = await f.store.lifecycle(id, request, f.access)
      expect(result.affectedIds.sort()).toEqual(ids)
      await f.restart()
      expect(await f.turn()).not.toContain(leaf)
      expect((await f.store.list(f.access)).map(m => m.id)).toEqual([other])
    })

    it(`${request.action}: rejects incomplete scans before writing a barrier, then retries the full chain`, async () => {
      const f = await chain(backend)
      expect(await f.turn()).toContain(leaf)
      const raw = await readFile(f.path(middle))
      await writeFile(f.path(middle), '{broken')
      expect((await f.route(request)).status).toBe(409)
      await rm(f.path(middle))
      expect((await f.route(request)).status).toBe(409)
      expect((await readMemoryForgetting(f.root)).barriers).toEqual([])
      expect(await readMemoryErasureOperation(f.root, receiptId)).toBeUndefined()
      await writeFile(f.path(middle), raw)
      expect((await f.route(request)).status).toBe(200)
      expect((await readMemoryForgetting(f.root)).barriers.map(b => b.memoryId).sort()).toEqual(ids)
      await f.restart()
      expect(await f.turn()).not.toContain(leaf)
      expect((await f.store.list(f.access)).map(m => m.id)).toEqual([other])
      if (request.action === 'erase') expect((await readdir(f.root)).filter(name => name.endsWith('.json'))).toEqual([`${other}.json`])
    })

    it(`${request.action}: fences a legacy partial chain on every read and repairs only confirmed descendants`, async () => {
      const f = await chain(backend)
      await f.partial(request.action === 'erase')
      if (request.action === 'erase') await expect(f.store.erasureReceipt(receiptId)).rejects.toThrow('impact changed')
      await expect(f.store.getById(leaf, f.access)).rejects.toThrow('not found')
      expect(await f.turn()).not.toContain(leaf)
      await f.restart()
      expect(await f.turn()).not.toContain(leaf)
      await expect(f.store.lifecycle(id, request, f.foreign)).rejects.toThrow('not found')
      expect((await readMemoryForgetting(f.root)).barriers).toHaveLength(1)
      const result = await f.store.lifecycle(id, request, f.access)
      expect([...result.affectedIds].sort()).toEqual(ids)
      if (request.action === 'erase') {
        expect((await readMemoryErasureOperation(f.root, receiptId))?.affectedIds.sort()).toEqual(ids)
        expect((await f.store.lifecycle(id, request, f.access)).affectedIds.sort()).toEqual(ids)
        for (const key of ids) await expect(readFile(f.path(key))).rejects.toMatchObject({ code: 'ENOENT' })
      }
      await f.restart()
      expect((await f.store.list(f.access)).map(m => m.id)).toEqual([other])
    })
  }

  it('does not automatically add a newly edited descendant to an old erasure receipt', async () => {
    const f = await chain(backend)
    await f.partial(true)
    const file = f.path(leaf)
    const changed = { ...JSON.parse(await readFile(file, 'utf8')), revision: 2, updatedAt: day(2) }
    await writeFile(file, JSON.stringify(changed))
    await expect(f.store.lifecycle(id, erase, f.access)).rejects.toThrow('impact changed')
    expect(await f.turn()).not.toContain(leaf)
    expect((await readMemoryForgetting(f.root)).barriers).toHaveLength(1)
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual(changed)
  })

  it.each(['retry', 'restart', 'legacy'] as const)('cleans only proposal-exclusive Markdown on %s', async mode => {
    const f = await replayFixture()
    let store = await f.open(backend)
    const shared = 'Confirmed baseline', pending = 'Proposal only', unrelated = 'Unowned file'
    const dir = join(dirname(f.path(id)), 'timelines-v1', id)
    const body = (s: string) => join(dir, 'bodies', createHash('sha256').update(s).digest('hex') + '.md')
    const manifest = async () => JSON.parse(await readFile(join(dir, 'timeline.json'), 'utf8'))
    await store.createWithId(id, { ...f.access, content: shared })
    for (const [i, content] of [shared, pending, pending].entries()) {
      await store.timeline(id, { action: 'propose', expectedRevision: i + 1, operationId: `op_${i}`,
        reason: 'review', change: { kind: 'set', content } }, f.access)
    }
    await writeFile(body(unrelated), unrelated)
    const run = (expectedRevision: number) => store.lifecycle(id, { action: 'forget', expectedRevision }, f.access)
    if (mode === 'legacy') {
      await run(4)
      // Previous implementation published a cleared manifest before removing the body.
      await writeFile(body(pending), pending)
    } else {
      fault.remove = body(pending)
      await expect(run(4)).rejects.toThrow('incomplete')
      expect(fault.remove).toBe('')
      expect(await readFile(body(pending), 'utf8')).toBe(pending)
      expect((await manifest()).proposals).toHaveLength(3)
      expect(await store.list(f.access)).toEqual([])
    }
    if (mode !== 'retry') {
      store = await f.open(backend, true)
      await store.ready()
      await expect(readFile(body(pending))).rejects.toMatchObject({ code: 'ENOENT' })
    }
    if (mode === 'legacy') await writeFile(body(pending), pending)
    await run(mode === 'legacy' ? 5 : 4)
    expect((await manifest()).proposals).toEqual([])
    await expect(readFile(body(pending))).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await readFile(body(shared), 'utf8')).toBe(shared)
    expect(await readFile(body(unrelated), 'utf8')).toBe(unrelated)
    expect(await store.isForgotten({ ...f.access, content: pending })).toBe(true)
  })

  it('never expands a legacy receipt into another workspace', async () => {
    const f = await chain(backend, true)
    await f.partial(true)
    await expect(f.store.lifecycle(id, erase, f.access)).rejects.toThrow('impact changed')
    expect((await readMemoryForgetting(f.root)).barriers).toHaveLength(1)
    expect(await readFile(f.path(leaf), 'utf8')).toContain('quartzrunner')
  })
})
