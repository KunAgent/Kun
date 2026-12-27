import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MemoryCapabilityConfig } from '../contracts/capabilities.js'
import { MemoryTimelineResult, type MemoryChange, type MemoryTimelineRequest } from '../contracts/memory-timeline.js'
import { isHiddenProposal } from './memory-timeline-policy.js'
import * as files from '../adapters/file/atomic-write.js'
import { FileMemoryStore } from './memory-store.js'
import { HybridMemoryStore } from '../adapters/hybrid/hybrid-memory-store.js'
import { resolveMemoryTurnContext } from './memory-turn-context.js'

const cleanup: (() => Promise<void>)[] = []
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close() })
const day = (n: number, offset = 0) => new Date(Date.UTC(2026, 3, n) + offset).toISOString()
const id = 'mem_manager'
const query = 'project package manager'
const pnpm = 'Project package manager: **pnpm**'
const npm = 'Project package manager: **npm**'
const bun = 'Project package manager: **bun**'
const config = MemoryCapabilityConfig.parse({ enabled: true })
async function fixture(hybrid: boolean, hooks: { beforeBackfillBatch?: () => void; beforeProject?: () => void } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'kun-memory-timeline-'))
  const rootDir = join(root, 'memory')
  const dir = join(rootDir, 'timelines-v1', id)
  let clock = day(1)
  const opts = { dataDir: root, rootDir, config, nowIso: () => clock }
  const access = { workspace: root }
  const open = () => hybrid ? new HybridMemoryStore({ ...opts, ...hooks }) : new FileMemoryStore(opts)
  let store = open()
  async function close() { if (store instanceof HybridMemoryStore) await store.shutdown() }
  cleanup.push(async () => { await close(); await rm(root, { recursive: true, force: true }) })
  if (store instanceof HybridMemoryStore) await store.waitForBackfill()
  await store.createWithId(id, { ...access, scope: 'workspace', content: pnpm })
  const run = (request: MemoryTimelineRequest) => store.timeline(id, request, access)
  const commit = (expectedRevision: number, change: MemoryChange, operationId = `op_${expectedRevision}`) =>
    run({ action: 'commit', expectedRevision, operationId, reason: 'user requested', change })
  return { rootDir, access, dir, get store() { return store }, run, commit,
    at: (n: number, offset = 0) => { clock = day(n, offset) },
    restart: async (rebuild = false) => {
      await close()
      if (rebuild && hybrid) await rm(join(root, 'memory-index.sqlite3'))
      store = open()
      if (store instanceof HybridMemoryStore) await store.waitForBackfill()
    },
    async injected(expected?: string) {
      const context = await resolveMemoryTurnContext(store, { ...access, query }, Date.parse(clock))
      expect(context.directives).toEqual([])
      expect(context.memories.map(row => row.content)).toEqual(expected ? [expected] : [])
      const text = context.referenceBlocks.join('')
      if (expected) expect(text).toContain(expected)
      else expect(text).toBe('')
      for (const value of [pnpm, npm, bun]) if (value !== expected) expect(text).not.toContain(value)
      expect((await store.diagnostics()).lastRetrieval?.mode).toBe(hybrid ? 'sqlite-fts5' : 'filesystem-fallback')
    }
  }
}

for (const hybrid of [false, true]) describe(`memory timeline: ${hybrid ? 'SQLite' : 'files'}`, () => {
  it('uses effective and knowledge times independently, reuses Markdown and appends reversals', async () => {
    const f = await fixture(hybrid)
    const path = join(f.rootDir, `${id}.json`)
    const old = await readFile(path, 'utf8')
    expect(await f.run({ action: 'query', effectiveAt: day(0) })).toMatchObject({ managed: false, status: 'unknown' })
    expect(await readFile(path, 'utf8')).toBe(old)
    expect(await readdir(f.rootDir)).not.toContain('timelines-v1')
    f.at(2)
    await f.commit(1, { kind: 'override', content: npm, effectiveFrom: '2026-04-03T08:00:00+08:00', effectiveTo: day(4) })
    expect(JSON.parse(await readFile(path, 'utf8'))).toMatchObject({ disabledAt: day(2), deletedAt: day(2) })
    f.at(3, -1); await f.injected(pnpm)
    f.at(3); await f.injected(npm)
    f.at(4, -1); await f.injected(npm)
    f.at(4); await f.injected(pnpm)
    f.at(5)
    await f.commit(2, { kind: 'set', content: bun, effectiveFrom: day(10) })
    await f.injected(pnpm)
    f.at(10, -1); await f.injected(pnpm)
    f.at(10); await f.injected(bun)
    expect((await f.store.retrieve({ ...f.access, query: 'bun', limit: 1 }))[0].content).toBe(bun)
    f.at(12)
    await f.commit(3, { kind: 'correct', target: 3, effectiveFrom: day(8) })
    const bodies = join(f.dir, 'bodies')
    expect((await readdir(bodies)).filter(s => s.endsWith('.md'))).toHaveLength(3)
    expect(await readFile(join(f.dir, 'timeline.json'), 'utf8')).not.toContain(bun)
    const inspect = (n: number) => f.run({ action: 'query', effectiveAt: day(9), knownAt: day(n) })
    expect(await inspect(9)).toMatchObject({ selectedRevision: 1, content: pnpm, entries: expect.any(Array) })
    expect((await inspect(9)).entries).toHaveLength(3)
    expect(await inspect(12)).toMatchObject({ selectedRevision: 4, content: bun })
    await f.restart(true); await f.injected(bun)
    f.at(13)
    await f.commit(4, { kind: 'cancel', target: 4 })
    expect((await inspect(13)).content).toBe(pnpm)
    expect((await inspect(12)).content).toBe(bun)
    await f.injected(bun)
    f.at(14)
    await f.commit(5, { kind: 'revert', target: 1 })
    await f.injected(pnpm)
    expect((await f.run({ action: 'query' })).entries.at(-1)).toMatchObject({ parent: 5, revision: 6, target: 1 })
  })

  it('keeps the whole correction chain retired and undoes only one correction at a time', async () => {
    const f = await fixture(hybrid)
    f.at(2); await f.commit(1, { kind: 'set', content: npm, effectiveFrom: day(5) })
    f.at(3); await f.commit(2, { kind: 'correct', target: 2, content: bun, effectiveFrom: day(6) })
    f.at(4); await f.commit(3, { kind: 'correct', target: 3, effectiveFrom: day(7) })
    f.at(5); await f.injected(pnpm)
    f.at(6); await f.restart(true); await f.injected(pnpm)
    const asOf = (n: number) => f.run({ action: 'query', effectiveAt: day(6), knownAt: day(n) })
    expect((await asOf(2)).content).toBe(npm)
    expect((await asOf(3)).content).toBe(bun)
    expect((await asOf(4)).content).toBe(pnpm)
    await expect(f.commit(4, { kind: 'cancel', target: 2 })).rejects.toThrow('retired')
    await f.commit(4, { kind: 'cancel', target: 4 }); await f.injected(bun)
    await f.commit(5, { kind: 'cancel', target: 3 }); await f.injected(npm)
    expect((await asOf(4)).content).toBe(pnpm)
  })

  it('recomputes the new default after expiry, clock reversal, ambiguous overlaps and restart', async () => {
    const f = await fixture(hybrid)
    f.at(2)
    await f.commit(1, { kind: 'override', content: npm, effectiveFrom: day(3), effectiveTo: day(6) })
    await f.commit(2, { kind: 'set', content: bun, effectiveFrom: day(5) })
    await f.commit(3, { kind: 'override', content: pnpm, effectiveFrom: day(3), effectiveTo: day(4) })
    f.at(3); expect((await f.run({ action: 'query' })).status).toBe('conflict'); await f.injected()
    f.at(5); await f.injected(npm)
    f.at(6); await f.restart(); await f.injected(bun)
    f.at(4); await f.injected(npm)
    f.at(6); await f.injected(bun)
  })

  it('queues stale edits, keeps proposals out of answers, fences decisions and handles replay', async () => {
    const f = await fixture(hybrid)
    f.at(2)
    const a = { kind: 'set', content: bun } as const, b = { kind: 'set', content: npm } as const
    const pair = await Promise.all([f.commit(1, a, 'edit_a'), f.commit(1, b, 'edit_b')])
    expect(pair.map(r => r.outcome)).toEqual(['committed', 'pending'])
    expect(pair[1].proposals[0]).toMatchObject({ source: 'stale', base: 1 })
    await f.injected(bun)
    await f.restart()
    expect((await f.commit(1, b, 'edit_b')).outcome).toBe('replay')
    await expect(f.commit(1, a, 'edit_b')).rejects.toThrow('operation id')
    const accept = { action: 'accept', expectedRevision: 3, proposalId: 'edit_b', operationId: 'decision' } as const
    await expect(f.run({ ...accept, expectedRevision: 2 })).rejects.toThrow('refresh')
    f.at(3); await f.run(accept); await f.injected(npm)
    expect((await f.run(accept)).outcome).toBe('replay')
    const result = await f.run({ action: 'propose', operationId: 'agent', expectedRevision: 4, change: a, reason: 'suggestion' })
    expect(result.outcome).toBe('pending')
    expect((await f.run({ action: 'query', knownAt: day(3) })).proposals).toEqual([])
    await f.run({ action: 'reject', proposalId: 'agent', operationId: 'decision2', expectedRevision: 5 })
    await f.injected(npm)
    await expect(f.run({ ...accept, operationId: 'twice', expectedRevision: 6 })).rejects.toThrow('already decided')
  })

  it('enforces current permission, disable, forgetting and erasure for all versions and pending bodies', async () => {
    const f = await fixture(hybrid)
    f.at(2); await f.commit(1, { kind: 'set', content: bun })
    const request = { action: 'query', knownAt: day(1) } as const
    await expect(f.store.timeline(id, request, {}, config)).rejects.toThrow('not found')
    await expect(f.store.timeline(id, request, f.access, { ...config, scopes: ['user'] })).rejects.toThrow('not found')
    await expect(f.store.timeline(id, request, f.access, { ...config, enabled: false })).rejects.toThrow('not found')
    await f.store.lifecycle(id, { action: 'disable', expectedRevision: 2 }, f.access)
    await expect(f.run(request)).rejects.toThrow('not found')
    await f.store.lifecycle(id, { action: 'restore', expectedRevision: 3 }, f.access)
    await f.run({ action: 'propose', operationId: 'agent', expectedRevision: 4, change: { kind: 'set', content: npm }, reason: 'test' })
    await f.store.lifecycle(id, { action: 'forget', expectedRevision: 5 }, f.access)
    await expect(f.run(request)).rejects.toThrow('not found')
    await expect(f.store.history(id, f.access)).rejects.toThrow('not found')
    await expect(f.commit(1, { kind: 'set', content: bun })).rejects.toThrow('not found')
    await f.store.lifecycle(id, { action: 'erase', expectedRevision: 6, confirmation: { memoryId: id, irreversible: true } }, f.access)
    await expect(readdir(f.dir)).rejects.toThrow('ENOENT')
    await f.restart()
    for (const content of [pnpm, npm, bun]) await expect(f.store.createWithId('mem_new', {
      ...f.access, scope: 'workspace', content
    })).rejects.toThrow('forgotten')
    await f.injected()
  })

  it('retains old history and records subsequent edits without allowing lifetime or authority bypass', async () => {
    const f = await fixture(hybrid)
    f.at(2); await f.store.update(id, { expectedRevision: 1, content: npm }, f.access)
    f.at(3); await f.commit(2, { kind: 'set', content: bun })
    expect((await f.store.history(id, f.access)).history[0].snapshot.content).toBe(pnpm)
    await expect(f.store.lifecycle(id, { action: 'rollback', expectedRevision: 3, targetRevision: 1 }, f.access)).rejects.toThrow('timeline')
    await expect(f.store.update(id, { expectedRevision: 3, authority: 'directive' }, f.access)).rejects.toThrow('timeline')
    await expect(f.store.update(id, { expectedRevision: 3, validFrom: day(10) }, f.access)).rejects.toThrow('timeline')
    f.at(4); await f.store.update(id, { expectedRevision: 3, content: pnpm }, f.access)
    const data = await f.run({ action: 'query' })
    expect(data.entries.at(-1)).toMatchObject({ source: 'edit', revision: 4, content: pnpm })
    await f.injected(pnpm)
  })

  async function interrupted(stage: 'baseline' | 'marker') {
    const f = await fixture(hybrid)
    const write = files.atomicWriteFile
    const stop = stage === 'marker' ? join(f.rootDir, `${id}.json`) : join(f.dir, 'timeline.json')
    const spy = vi.spyOn(files, 'atomicWriteFile').mockImplementation(async (...args) => {
      await write(...args)
      if (args[0] === stop) throw new Error('interrupted activation')
    })
    const change = { kind: 'set', content: bun } as const
    f.at(2)
    try { await expect(f.commit(1, change)).rejects.toThrow('interrupted activation') }
    finally { spy.mockRestore() }
    return { f, change }
  }

  it.each(['baseline', 'marker'] as const)('can retry after a crash just after the first %s write', async stage => {
    const { f, change } = await interrupted(stage)
    f.at(3); await f.restart()
    expect(await f.run({ action: 'query' })).toMatchObject({ revision: 1, content: pnpm, proposals: [] })
    await f.injected(pnpm)
    const result = await f.commit(1, change)
    expect(result.entries).toHaveLength(2)
    expect(result.entries[1]).toMatchObject({ revision: 2, recordedAt: day(3), effectiveFrom: day(3) })
    expect((await f.commit(1, change)).outcome).toBe('replay')
    await f.injected(bun)
  })

  it('rebases an interrupted prepare on retained ordinary edits and keeps the stale retry pending', async () => {
    const { f, change } = await interrupted('baseline')
    f.at(3); await f.store.update(id, { content: npm, expectedRevision: 1 }, f.access)
    f.at(4); await f.store.update(id, { tags: ['edited'], expectedRevision: 2 }, f.access)
    await f.restart(true)
    expect(await f.run({ action: 'query' })).toMatchObject({ managed: false, revision: 3, content: npm })
    f.at(5)
    expect(await f.commit(1, change)).toMatchObject({ outcome: 'pending', revision: 4, content: npm,
      entries: [{ kind: 'base', revision: 3, content: npm, recordedAt: day(4) }], proposals: [{ base: 1, change }] })
    await f.restart(true); await f.injected(npm)
    expect(await f.store.list(f.access)).toMatchObject([{ tags: ['edited'], timelinePending: 1 }])
    expect((await f.store.history(id, f.access)).history.map(item => item.snapshot.content)).toEqual([pnpm, npm])
    expect((await f.commit(1, change)).outcome).toBe('replay')
  })

  it('does not mistake a sealed published branch for an old prepare when the marker is lost', async () => {
    const f = await fixture(hybrid)
    const path = join(f.rootDir, `${id}.json`), file = join(f.dir, 'timeline.json')
    const legacy = await readFile(path, 'utf8')
    f.at(2); await f.run({ action: 'propose', expectedRevision: 1, operationId: 'existing', reason: 'review',
      change: { kind: 'set', content: bun } })
    const published = await readFile(file, 'utf8')
    await writeFile(path, legacy)
    f.at(3); await f.store.update(id, { content: npm, expectedRevision: 1 }, f.access)
    f.at(4); await f.store.update(id, { tags: ['user'], expectedRevision: 2 }, f.access)
    const edited = await readFile(path, 'utf8')
    await f.restart()
    await expect(f.commit(3, { kind: 'set', content: pnpm })).rejects.toThrow('recovery')
    expect(await readFile(file, 'utf8')).toBe(published)
    expect(await readFile(path, 'utf8')).toBe(edited)
  })

  it('never replaces an unproven prepare, damaged body or unreadable manifest after a legacy edit', async () => {
    const { f, change } = await interrupted('baseline')
    f.at(3); await f.store.update(id, { content: npm, expectedRevision: 1 }, f.access)
    const path = join(f.rootDir, `${id}.json`), file = join(f.dir, 'timeline.json')
    const original = await readFile(path, 'utf8'), raw = await readFile(file, 'utf8')
    const body = join(f.dir, 'bodies', `${JSON.parse(raw).entries[0].content}.md`)
    const unrelated = JSON.parse(original)
    unrelated.history[0].snapshot.content = 'different owner'
    await writeFile(path, JSON.stringify(unrelated))
    await expect(f.commit(2, change)).rejects.toThrow('recovery')
    await writeFile(path, original); await writeFile(body, 'damaged')
    await expect(f.commit(2, change)).rejects.toThrow('integrity')
    expect(await readFile(body, 'utf8')).toBe('damaged')
    expect(await readFile(file, 'utf8')).toBe(raw)
    await writeFile(body, pnpm); await writeFile(file, '{broken')
    await expect(f.commit(2, change)).rejects.toThrow()
    expect(await readFile(file, 'utf8')).toBe('{broken')
    expect(await readFile(path, 'utf8')).toBe(original)
  })

  it('redacts forgotten sibling proposals but keeps the current fact and fenced rejection usable', async () => {
    const f = await fixture(hybrid)
    await f.store.createWithId('mem_b', { ...f.access, content: bun })
    f.at(2)
    const propose = (operationId: string, expectedRevision: number, content: string) => f.run({ action: 'propose',
      operationId, expectedRevision, change: { kind: 'set', content }, reason: `Review: ${content}` })
    await propose('blocked', 1, bun)
    await propose('shared', 2, bun)
    await f.store.lifecycle('mem_b', { action: 'forget', expectedRevision: 1 }, f.access)
    await f.restart(true); await f.injected(pnpm)
    const query = MemoryTimelineResult.parse(await f.run({ action: 'query' }))
    expect(query).toMatchObject({ content: pnpm, revision: 3, proposals: [{ id: 'blocked' }, { id: 'shared' }] })
    expect(query.proposals.every(isHiddenProposal)).toBe(true)
    expect(JSON.stringify(query)).not.toContain(bun)
    expect((await f.run({ action: 'query', effectiveAt: day(2) })).proposals).toEqual([])
    const reject = { action: 'reject', proposalId: 'blocked', operationId: 'decision', expectedRevision: 3 } as const
    await expect(f.run({ ...reject, action: 'accept' })).rejects.toThrow('forgotten')
    await expect(f.run({ ...reject, expectedRevision: 2 })).rejects.toThrow('refresh')
    await expect(f.run({ ...reject, proposalId: 'missing' })).rejects.toThrow('unavailable')
    const decision = await f.run(reject)
    expect(decision).toMatchObject({ outcome: 'rejected', revision: 4, content: pnpm, proposals: [{ id: 'shared' }] })
    expect(JSON.stringify(decision)).not.toContain(bun)
    expect(JSON.stringify(await f.run(reject))).not.toContain(bun)
    expect(JSON.stringify(await propose('safe', 4, npm))).not.toContain(bun)
    await f.restart()
    await expect(f.run({ ...reject, action: 'accept', operationId: 'accept', proposalId: 'shared', expectedRevision: 5 })).rejects.toThrow('forgotten')
    await f.run({ ...reject, operationId: 'reject2', proposalId: 'shared', expectedRevision: 5 })
    expect(await readdir(join(f.dir, 'bodies'))).toHaveLength(2)
    await f.run({ action: 'accept', operationId: 'approve', proposalId: 'safe', expectedRevision: 6 })
    await f.restart(true); await f.injected(npm)
  })

  it('supports extracted reference facts without admitting derived or non-fact consolidation', async () => {
    const f = await fixture(hybrid)
    const consolidation = { sourceMemoryIds: [], sourceSessionIds: ['session'], evidenceStatus: 'user-stated' as const, reason: 'extracted' }
    const input = { ...f.access, content: 'Extracted fact', authority: 'reference', type: 'fact',
      provenance: { kind: 'inference' }, consolidation } as const
    await f.store.createWithId('mem_fact', input)
    const run = (key: string, request: MemoryTimelineRequest) => f.store.timeline(key, request, f.access)
    const change = { action: 'commit', operationId: 'op', expectedRevision: 1, reason: 'update', change: { kind: 'set', content: 'new fact' } } as const
    expect(await run('mem_fact', { action: 'query' })).toMatchObject({ managed: false, content: input.content })
    f.at(2); await run('mem_fact', change); await f.restart(true)
    expect((await f.store.list(f.access)).find(row => row.id === 'mem_fact')).toMatchObject({
      timelineManaged: true, content: 'new fact', consolidation
    })
    await expect(f.store.update('mem_fact', { type: 'insight', expectedRevision: 2 }, f.access)).rejects.toThrow('timeline')
    await f.store.update('mem_fact', { content: 'edited fact', expectedRevision: 2 }, f.access)
    expect(await run('mem_fact', { action: 'query' })).toMatchObject({ revision: 3, content: 'edited fact' })
    await f.store.createWithId('mem_summary', { ...input, consolidation: { ...consolidation, sourceMemoryIds: [id] } })
    await f.store.createWithId('mem_insight', { ...input, type: 'insight' })
    for (const key of ['mem_summary', 'mem_insight']) {
      await expect(run(key, { action: 'query' })).rejects.toThrow('cannot use')
      await expect(run(key, change)).rejects.toThrow('cannot use')
    }
    expect(await readdir(join(f.rootDir, 'timelines-v1'))).toEqual(['mem_fact'])
  })

  it('blocks recapture by the original source even after a later value has become active', async () => {
    const f = await fixture(hybrid)
    const source = { id: 'src_1', kind: 'user', trust: 'explicit-user', itemId: 'item_pm' } as const
    await f.store.update(id, { expectedRevision: 1, sources: [source] }, f.access)
    f.at(2); await f.commit(2, { kind: 'set', content: bun })
    await f.store.lifecycle(id, { action: 'erase', expectedRevision: 3, confirmation: { memoryId: id, irreversible: true } }, f.access)
    await f.restart()
    await expect(f.store.createWithId('mem_again', { ...f.access, scope: 'workspace', content: 'Reworded toolchain',
      sources: [{ ...source, id: 'different' }] })).rejects.toThrow('forgotten')
  })

  it('rejects invalid proposals before activation and detects edits to scope or effective dates', async () => {
    const f = await fixture(hybrid)
    const path = join(f.rootDir, `${id}.json`)
    const original = await readFile(path, 'utf8')
    await expect(f.run({ action: 'propose', expectedRevision: 1, operationId: 'bad', reason: 'invalid',
      change: { kind: 'set', content: npm, effectiveFrom: day(0) } })).rejects.toThrow('baseline')
    expect(await readFile(path, 'utf8')).toBe(original)
    expect(await readdir(f.rootDir)).not.toContain('timelines-v1')
    f.at(2); await f.commit(1, { kind: 'set', content: bun, effectiveFrom: day(5) })
    const marker = await readFile(path, 'utf8')
    await writeFile(path, JSON.stringify({ ...JSON.parse(marker), scope: 'user' }))
    await expect(f.run({ action: 'query' })).rejects.toThrow('scope mismatch')
    await writeFile(path, marker)
    const manifest = join(f.dir, 'timeline.json')
    const data = JSON.parse(await readFile(manifest, 'utf8'))
    data.entries[1].effectiveFrom = day(2)
    await writeFile(manifest, JSON.stringify(data))
    await expect(f.run({ action: 'query' })).rejects.toThrow('integrity')
    expect(await f.store.retrieve({ ...f.access, query, limit: 8 })).toEqual([])
  })

  it('does not trust modified Markdown, change future formats or clobber an unreadable file on retry', async () => {
    const f = await fixture(hybrid)
    f.at(2); await f.commit(1, { kind: 'set', content: bun })
    const manifest = join(f.dir, 'timeline.json')
    const data = JSON.parse(await readFile(manifest, 'utf8'))
    await writeFile(join(f.dir, 'bodies', `${data.entries[1].content}.md`), 'not trusted')
    await expect(f.run({ action: 'query' })).rejects.toThrow('integrity')
    expect((await f.store.retrieve({ ...f.access, query, limit: 8 }))).toEqual([])
    const future = JSON.stringify({ ...data, version: 999 })
    await writeFile(manifest, future)
    await expect(f.store.createWithId(id, { scope: 'workspace', ...f.access, content: 'unsafe' })).rejects.toThrow()
    expect(await readFile(manifest, 'utf8')).toBe(future)
    const path = join(f.rootDir, 'mem_other.json')
    await writeFile(path, '{broken')
    await expect(f.store.createWithId('mem_other', { scope: 'user', content: 'unsafe' })).rejects.toThrow('reserved')
    expect(await readFile(path, 'utf8')).toBe('{broken')
  })
})

it('keeps the indexed interval when restart crosses the boundary during the deletion scan', async () => {
  let cross: (() => void) | undefined
  const f = await fixture(true, { beforeBackfillBatch: () => cross?.() })
  f.at(2); await f.commit(1, { kind: 'set', content: bun, effectiveFrom: day(3) })
  cross = () => f.at(3)
  await f.restart()
  expect((await f.store.retrieve({ ...f.access, query: 'bun', limit: 1 })).map(row => row.content)).toEqual([bun])
  expect((await f.store.diagnostics()).lastRetrieval?.mode).toBe('sqlite-fts5')
})

it('falls back to the committed answer, never the old SQLite row, on first projection failure', async () => {
  let fail = false
  const f = await fixture(true, { beforeProject: () => { if (fail) throw new Error('test projection failure') } })
  f.at(2); fail = true
  await f.commit(1, { kind: 'set', content: bun })
  const context = await resolveMemoryTurnContext(f.store, { ...f.access, query }, Date.parse(day(2)))
  expect(context.memories.map(row => row.content)).toEqual([bun])
  expect(context.referenceBlocks.join('')).not.toContain(pnpm)
  fail = false
  await f.restart(); await f.injected(bun)
})
