import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as files from '../adapters/file/atomic-write.js'
import * as canonical from './memory-canonical-files.js'
import { deleteMemory } from '../server/routes/memory.js'
import { HybridMemoryStore } from '../adapters/hybrid/hybrid-memory-store.js'
import { MemoryCapabilityConfig } from '../contracts/capabilities.js'
import { MemoryErasureIncompleteError } from './memory-erasure-error.js'
import { FileMemoryStore } from './memory-store.js'
import { resolveMemoryTurnContext } from './memory-turn-context.js'

const id = 'mem_pm'
const query = 'project package manager'
const values = { old: `${query}: pnpm`, current: `${query}: yarn`, pending: `${query}: bun` }
const source = { id: 'src_1', kind: 'user', trust: 'explicit-user', itemId: 'item_pm' } as const
const confirmation = { memoryId: id, irreversible: true } as const
const erase = { action: 'erase', expectedRevision: 3, confirmation } as const
const cleanup: (() => Promise<void>)[] = []
afterEach(async () => { vi.restoreAllMocks(); for (const close of cleanup.splice(0)) await close() })

async function fixture(hybrid: boolean) {
  const root = await mkdtemp(join(tmpdir(), 'kun-damaged-memory-'))
  const rootDir = join(root, 'memory'), dir = join(rootDir, 'timelines-v1', id)
  const marker = join(rootDir, `${id}.json`), manifest = join(dir, 'timeline.json')
  const access = { workspace: root }
  let clock = '2026-06-01T00:00:00.000Z'
  const options = { rootDir, dataDir: root, config: MemoryCapabilityConfig.parse({ enabled: true }), nowIso: () => clock }
  const open = () => hybrid ? new HybridMemoryStore(options) : new FileMemoryStore(options)
  let store = open()
  const wait = async () => { if (store instanceof HybridMemoryStore) await store.waitForBackfill() }
  const close = async () => { if (store instanceof HybridMemoryStore) await store.shutdown() }
  cleanup.push(async () => { await close(); await rm(root, { force: true, recursive: true }) })
  await wait()
  const input = (content: string) => ({ ...access, scope: 'workspace' as const, content })
  await store.createWithId(id, { ...input(values.old), sources: [source] })
  clock = '2026-06-02T00:00:00.000Z'
  await store.timeline(id, { action: 'commit', operationId: 'set', expectedRevision: 1,
    change: { kind: 'set', content: values.current }, reason: 'user' }, access)
  await store.timeline(id, { action: 'propose', operationId: 'proposal', expectedRevision: 2,
    change: { kind: 'set', content: values.pending }, reason: 'pending' }, access)
  const data = JSON.parse(await readFile(manifest, 'utf8'))
  const body = (ref: string) => join(dir, 'bodies', `${ref}.md`)
  const paths = { old: body(data.entries[0].content), current: body(data.entries[1].content), pending: body(data.proposals[0].change.content) }
  const ledger = join(rootDir, 'lifecycle', 'barriers.json')
  return { get store() { return store }, access, input, marker, manifest, dir, ledger, paths, wait,
    async restart(rebuild = false) {
      await close()
      if (hybrid && rebuild) await rm(join(root, 'memory-index.sqlite3'))
      store = open(); await wait()
      if (hybrid) expect((await store.diagnostics()).indexState).toBe('ready')
    },
    async hidden() {
      expect(await store.retrieve({ ...access, query, limit: 8 })).toEqual([])
      const context = await resolveMemoryTurnContext(store, { ...access, query }, Date.parse(clock))
      expect(context.referenceBlocks).toEqual([])
      await expect(store.timeline(id, { action: 'query', knownAt: '2026-06-01T00:00:00.000Z' }, access)).rejects.toThrow('not found')
    }
  }
}

for (const hybrid of [false, true]) describe(`damaged timeline: ${hybrid ? 'SQLite' : 'files'}`, () => {
  for (const key of ['old', 'current', 'pending'] as const) {
    it.each(['disable', 'forget', 'erase'] as const)('%s works independently with missing ' + key + ' Markdown', async action => {
      const f = await fixture(hybrid)
      await rm(f.paths[key])
      const current = await f.store.getById(id, f.access)
      expect(current.revision).toBe(3)
      if (key === 'current') {
        expect(current.timelineUnresolved).toBe(true)
        expect((await f.store.list(f.access))[0]).toMatchObject({ id, revision: 3, timelineUnresolved: true })
        expect(await f.store.retrieve({ ...f.access, query, limit: 8 })).toEqual([])
      } else {
        expect((await f.store.retrieve({ ...f.access, query, limit: 8 }))[0].content).toBe(values.current)
      }
      await expect(f.store.timeline(id, { action: 'query' }, f.access)).rejects.toThrow('body')
      const result = await f.store.lifecycle(id, action === 'erase' ? erase : { action, expectedRevision: 3 }, f.access)
      expect(result).toMatchObject({ affectedIds: [id], erased: action === 'erase' })
      if (action === 'erase') {
        await expect(readdir(f.dir)).rejects.toMatchObject({ code: 'ENOENT' })
        await expect(readFile(f.marker)).rejects.toMatchObject({ code: 'ENOENT' })
      } else {
        expect(result.memory).toMatchObject({ revision: 4, [action === 'disable' ? 'disabledAt' : 'deletedAt']: expect.any(String) })
        const data = JSON.parse(await readFile(f.manifest, 'utf8'))
        expect(data.proposals).toHaveLength(action === 'disable' ? 1 : 0)
        expect(data.metadata.content).toBeUndefined()
        expect(data.metadata.sources).toEqual([source])
        expect(data.metadata.history).toEqual([])
      }
      await f.hidden(); await f.restart(); await f.hidden(); await f.restart(true); await f.hidden()
      if (action === 'disable') {
        await expect(f.store.lifecycle(id, { action: 'restore', expectedRevision: 4 }, f.access)).rejects.toThrow('body')
        await writeFile(f.paths[key], values[key])
        await f.hidden()
        await f.store.lifecycle(id, { action: 'restore', expectedRevision: 4 }, f.access)
        expect((await f.store.getById(id, f.access)).content).toBe(values.current)
      } else {
        for (const content of Object.values(values)) expect(await f.store.isForgotten(f.input(content))).toBe(true)
        expect(await f.store.isForgotten(f.input('[unresolved]'))).toBe(false)
        expect(await f.store.isForgotten({ ...f.input('rewritten'), sources: [source] })).toBe(true)
        expect(await f.store.isForgotten({ scope: 'user', content: values[key] })).toBe(false)
        const raw = await readFile(f.ledger, 'utf8')
        expect(raw).not.toContain(query)
        if (action === 'forget') {
          await f.store.lifecycle(id, { ...erase, expectedRevision: 4 }, f.access)
          await expect(readdir(f.dir)).rejects.toMatchObject({ code: 'ENOENT' })
        }
      }
    })
  }

  it('does not accept damaged bytes, conflate digests or allow mixed edits under a disable patch', async () => {
    const f = await fixture(hybrid)
    await writeFile(f.paths.current, 'tampered body')
    await expect(f.store.update(id, { disabled: true, tags: ['changed'], expectedRevision: 3 }, f.access)).rejects.toThrow('integrity')
    await expect(f.store.update(id, { disabled: true, expectedRevision: 3 }, f.access)).resolves.toMatchObject({ revision: 4 })
    await f.store.delete(id, f.access)
    await f.restart(true); await f.hidden()
    expect(await f.store.isForgotten(f.input('tampered body'))).toBe(false)
    expect(await f.store.isForgotten(f.input(values.current))).toBe(true)
    expect(await f.store.isForgotten(f.input('  ' + values.current.toUpperCase()))).toBe(false)
    expect(await f.store.isForgotten(f.input('  ' + values.old.toUpperCase()))).toBe(true)
    expect(await f.store.isForgotten(f.input('[unresolved]'))).toBe(false)
  })

  it('checks scope, revision, confirmation and sealed metadata before restricting or removing anything', async () => {
    const f = await fixture(hybrid)
    await rm(f.paths.current)
    const original = await readFile(f.manifest, 'utf8')
    for (const action of ['disable', 'forget', 'erase'] as const) {
      await expect(f.store.lifecycle(id, { ...erase, action }, { workspace: '/elsewhere' })).rejects.toThrow('not found')
      await expect(f.store.lifecycle(id, { ...erase, action, expectedRevision: 1 }, f.access)).rejects.toThrow('changed')
    }
    await expect(f.store.lifecycle(id, { ...erase, confirmation: { ...confirmation, memoryId: 'other' } }, f.access)).rejects.toThrow('exact')
    expect(await readFile(f.manifest, 'utf8')).toBe(original)
    const data = JSON.parse(original)
    data.metadata.revision = 5
    const damaged = JSON.stringify(data)
    await writeFile(f.manifest, damaged)
    await expect(f.store.lifecycle(id, { ...erase, expectedRevision: 5 }, f.access)).rejects.toThrow('integrity')
    expect(await readFile(f.manifest, 'utf8')).toBe(damaged)
    await writeFile(f.manifest, original)
    const marker = JSON.parse(await readFile(f.marker, 'utf8'))
    await writeFile(f.marker, JSON.stringify({ ...marker, workspace: '/other' }))
    await expect(f.store.lifecycle(id, erase, f.access)).rejects.toThrow('scope mismatch')
    await expect(readFile(f.ledger)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await readFile(f.manifest, 'utf8')).toBe(original)
  })

  it('does not follow a replaced body and retains a shared proposal reference on forget', async () => {
    const f = await fixture(hybrid)
    await f.store.timeline(id, { action: 'propose', operationId: 'other', expectedRevision: 3,
      change: { kind: 'set', content: values.old }, reason: 'shared' }, f.access)
    const outside = join(f.access.workspace, 'unrelated.md')
    await writeFile(outside, 'outside content')
    await rm(f.paths.pending); await symlink(outside, f.paths.pending)
    await f.store.lifecycle(id, { action: 'forget', expectedRevision: 4 }, f.access)
    expect(await readFile(f.paths.old, 'utf8')).toBe(values.old)
    expect(await f.store.isForgotten(f.input('outside content'))).toBe(false)
    await f.store.lifecycle(id, { ...erase, expectedRevision: 5 }, f.access)
    expect(await readFile(outside, 'utf8')).toBe('outside content')
  })

  it('replays a confirmed erase without rereading or losing the affected set after a partial purge', async () => {
    const f = await fixture(hybrid)
    await f.store.createWithId('mem_child', { ...f.input('derived fact'), consolidation: {
      sourceMemoryIds: [id], sourceSessionIds: ['thread_a'], evidenceStatus: 'unverified', reason: 'summary'
    } })
    await rm(f.paths.old)
    const interruption = vi.spyOn(canonical, 'purgeCanonicalMemoryRecord').mockRejectedValueOnce(new Error('purge interrupted'))
    await expect(f.store.lifecycle(id, erase, f.access)).rejects.toBeInstanceOf(MemoryErasureIncompleteError)
    interruption.mockRestore()
    expect(await readFile(f.manifest, 'utf8')).toBeTruthy()
    await expect(f.store.getById(id, f.access)).rejects.toThrow('not found')
    await expect(f.store.lifecycle(id, erase, { workspace: '/elsewhere' })).rejects.toThrow('not found')
    await expect(f.store.lifecycle(id, { ...erase, expectedRevision: 2 }, f.access)).rejects.toThrow('not found')
    const result = await f.store.lifecycle(id, erase, f.access)
    expect(result.erased).toBe(true)
    expect(result.affectedIds.sort()).toEqual(['mem_child', id])
    await expect(readdir(f.dir)).rejects.toMatchObject({ code: 'ENOENT' })
    await f.restart(true); await f.hidden()
    expect((await f.store.lifecycle(id, erase, f.access)).affectedIds.sort()).toEqual(result.affectedIds)
  })

  it('reports a committed forget with pending cleanup through the ordinary DELETE route', async () => {
    const f = await fixture(hybrid)
    await rm(f.paths.pending)
    const write = files.atomicWriteFile
    const spy = vi.spyOn(files, 'atomicWriteFile').mockImplementation(async (...args) => {
      if (args[0] === f.manifest) throw new Error('injected write failure')
      return write(...args)
    })
    const url = `http://kun/v1/memory/${id}?workspace=${encodeURIComponent(f.access.workspace)}&expected_revision=3`
    const request = () => deleteMemory(f.store, id, new Request(url, { method: 'DELETE' }))
    const result = await request()
    expect(result.status).toBe(503)
    expect(JSON.stringify(result)).toContain('incomplete')
    expect(JSON.stringify(result)).not.toContain(query)
    spy.mockRestore()
    await f.hidden()
    expect((await request()).status).toBe(200)
    await f.restart(true); await f.hidden()
  })

  it('remains hidden across restart if writing the tombstone fails after the barrier commits', async () => {
    const f = await fixture(hybrid)
    await rm(f.paths.old)
    const write = files.atomicWriteFile
    const spy = vi.spyOn(files, 'atomicWriteFile').mockImplementation(async (...args) => {
      if (args[0] === f.manifest) throw new Error('injected manifest write failure')
      return write(...args)
    })
    await expect(f.store.lifecycle(id, { action: 'forget', expectedRevision: 3 }, f.access)).rejects.toBeInstanceOf(MemoryErasureIncompleteError)
    spy.mockRestore()
    await f.hidden(); await f.restart(true); await f.hidden()
    expect((await f.store.getById(id, f.access)).deletedAt).toBeTruthy()
    await f.store.lifecycle(id, erase, f.access)
    await f.hidden()
  })
})
