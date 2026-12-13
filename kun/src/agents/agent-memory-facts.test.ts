import { afterEach, expect, it, vi } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { MemoryCapabilityConfig } from '../contracts/capabilities.js'
import { previewMemoryImpact } from '../memory/memory-impact.js'
import { editAgentMemory } from './agent-memory-edit.js'
import { FileMemoryStore } from '../memory/memory-store.js'
import { canonicalMemoryHash } from '../memory/memory-record-normalizer.js'
import { writeCanonicalMemoryRecord } from '../memory/memory-canonical-files.js'
import { SqliteRoomStore } from '../rooms/room-store-sqlite.js'
import { AgentIdentityService } from './agent-identity-service.js'
import { decideAgentMemoryCandidate } from './agent-memory-candidates.js'
import type { AgentMemoryCandidate } from './agent-memory-capture-types.js'
import { planAgentFact } from './agent-memory-facts.js'
import { AgentMemoryService } from './agent-memory-service.js'

const resources: Array<{ dir: string; store: SqliteRoomStore }> = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const { dir, store } of resources.splice(0)) {
    await store.close()
    await rm(dir, { recursive: true, force: true })
  }
})

async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), 'agent-facts-'))
  const store = new SqliteRoomStore({ path: join(dir, 'rooms.sqlite') })
  resources.push({ dir, store })
  const agents = new AgentIdentityService(store, () => ({}))
  const agentId = (await agents.create({ clientRequestId: 'agent', name: 'A' })).agent.id
  const storage = new FileMemoryStore({ rootDir: join(dir, 'memory'), config: MemoryCapabilityConfig.parse({ enabled: true }) })
  const service = new AgentMemoryService(agents, () => storage)
  const access = { agent: { agentId, manage: true } }
  const records = async () => (await storage.list(access)).filter((record) => !record.supersededAt)
  const plan = (id: string, content: string, overrides: Partial<AgentMemoryCandidate> = {}) => planAgentFact(service, {
    id, participantAgentId: agentId, roomId: 'room', rootRequestId: id, runId: id, sourceMessageIds: [id],
    captureScope: { conversationId: 'room' }, phase: 'candidate', status: 'pending', action: 'create',
    candidate: { content, confidence: .8, importance: .5, type: 'fact', observedAt: new Date().toISOString(), tags: [],
      sources: [{ id, itemId: id, kind: 'user', trust: 'explicit-user', excerpt: content }] }, ...overrides })
  async function stage(value: AgentMemoryCandidate) {
    await store.commit({ requestId: value.id, checks: [{ kind: 'agent_memory_job', id: value.id, expectedRevision: null }],
      puts: [{ kind: 'agent_memory_job', id: value.id, roomId: value.roomId, value }] })
    const input = { clientRequestId: `allow-${value.id}`, decision: 'allow', expectedRevision: 0,
      expectedTargetFingerprint: value.targetFingerprint }
    return (patch: Record<string, unknown> = {}) => decideAgentMemoryCandidate(service, agentId, value.id, { ...input, ...patch })
  }
  async function accept(id: string, content: string, expected: AgentMemoryCandidate['changeKind']) {
    const candidate = await plan(id, content)
    expect(candidate.changeKind).toBe(expected)
    const approve = await stage(candidate)
    await approve()
    return (await records())[0]
  }
  return { dir, service, access, storage, store, plan, stage, records, accept }
}

it('deduplicates the same statement, reinforces independent evidence and replaces support on correction', async () => {
  const f = await fixture()
  const original = await f.accept('first', '这个项目默认用 npm', 'create')
  expect(original).toMatchObject({ revision: 1, factKey: 'package_manager', normalizedValue: 'npm' })
  expect((await f.plan('first', '用 npm 管理依赖')).changeKind).toBe('noop')
  const reinforced = await f.accept('other', '用 npm 管理依赖', 'reinforce')
  expect(reinforced).toMatchObject({ id: original.id, content: original.content, revision: 2 })
  expect(reinforced.sources.map((source) => source.id)).toEqual(['first', 'other'])
  const approve = await f.stage(await f.plan('fixed', '刚才说错了，一直用的是 pnpm'))
  vi.spyOn(f.store, 'commit').mockRejectedValueOnce(new Error('ack lost'))
  await expect(approve()).rejects.toThrow('ack lost')
  const [first, second] = await Promise.all([approve(), approve()])
  expect(first).toEqual(second)
  const [corrected] = await f.records()
  expect(corrected).toMatchObject({ id: original.id, revision: 3, normalizedValue: 'pnpm' })
  expect(corrected.sources.map((source) => source.id)).toEqual(['fixed'])
  expect(corrected.history.at(-1)?.snapshot.normalizedValue).toBe('npm')
  expect((await f.plan('first', '现在用 npm')).changeKind).toBe('review')
  const rollback = await f.storage.lifecycle(original.id, { action: 'rollback', expectedRevision: 3, targetRevision: 2 }, f.access)
  expect(rollback.memory).toMatchObject({ revision: 4, normalizedValue: 'npm' })
})

it('preserves A → B → C without resurrecting a predecessor on acknowledgement retry', async () => {
  const f = await fixture()
  const a = await f.accept('a', '默认用 npm', 'create')
  const approveB = await f.stage(await f.plan('b', '现在改用 pnpm'))
  vi.spyOn(f.store, 'commit').mockRejectedValueOnce(new Error('ack lost'))
  await expect(approveB()).rejects.toThrow('ack lost')
  const [b] = await f.records()
  expect(b.supersedes).toBe(a.id)
  const c = await f.accept('c', '现在改用 bun', 'supersede')
  expect(c.supersedes).toBe(b.id)
  await approveB()
  expect(await f.records()).toEqual([c])
  expect(await f.storage.list(f.access)).toHaveLength(3)
})

it.each([false, true])('repairs a missing predecessor marker only with the original fingerprint (edited: %s)', async (edited) => {
  const f = await fixture()
  const a = await f.accept('a', '默认用 npm', 'create')
  const b = await f.stage(await f.plan('b', '现在改用 pnpm'))
  vi.spyOn(f.store, 'commit').mockRejectedValueOnce(new Error('ack lost'))
  await expect(b()).rejects.toThrow('ack lost')
  // Reproduce the two-file crash point with canonical B present but A still unmarked.
  await writeCanonicalMemoryRecord(join(f.dir, 'memory'), a)
  if (edited) {
    await f.storage.update(a.id, { expectedRevision: 1, content: '手动修改' }, f.access)
    await expect(b()).rejects.toThrow('changed')
    expect((await f.storage.getById(a.id, f.access)).supersededAt).toBeUndefined()
  } else {
    await b()
    expect((await f.storage.getById(a.id, f.access)).supersededAt).toBeTruthy()
    expect(await f.records()).toHaveLength(1)
  }
})

it('compares project-bound statements only against the same project and conversation', async () => {
  const f = await fixture()
  const project = join(f.dir, 'project')
  await f.storage.create({ scope: 'user', factKey: 'package_manager', normalizedValue: 'npm', content: '默认用 npm',
    agentContext: { schemaVersion: 1, agentId: f.access.agent.agentId, sourceConversationId: 'room', codeProject: project } })
  const codeImport = { id: 'op', project, threadId: 't', turnId: 'r', itemId: 'i', digest: 'hash' }
  expect((await f.plan('new', '默认用 npm', { codeImport })).changeKind).toBe('reinforce')
  expect((await f.plan('new', '默认用 npm', { codeImport: { ...codeImport, project: join(f.dir, 'other') } })).changeKind).toBe('create')
  expect((await f.plan('new', '默认用 npm')).changeKind).toBe('create')
})

it('serializes competing targetless approvals and rejects stale previews even with a refreshed fingerprint', async () => {
  const f = await fixture()
  const a = await f.stage(await f.plan('a', '默认用 npm'))
  const b = await f.stage(await f.plan('b', '默认用 pnpm'))
  const outcomes = await Promise.allSettled([a(), b()])
  expect(outcomes.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(1)
  const heads = await f.records()
  expect(heads).toHaveLength(1)
  const stale = await f.stage(await f.plan('c', '现在改用 bun'))
  const edited = await f.storage.update(heads[0].id, { content: '用户手工纠正', expectedRevision: 1,
    agentContext: { ...heads[0].agentContext!, locked: true } }, f.access)
  expect(edited.normalizedValue).toBeUndefined()
  await expect(stale({ expectedTargetFingerprint: canonicalMemoryHash(edited) })).rejects.toThrow('changed')
  await expect(stale()).rejects.toThrow('changed')
  expect((await f.plan('d', '现在改用 bun')).changeKind).toBe('review')
  expect(await f.records()).toEqual([edited])
})

it('does not apply ambiguous, locked, temporary, scheduled, or expired facts or cross origin scopes', async () => {
  const f = await fixture()
  const a = await f.accept('a', '默认用 npm', 'create')
  expect((await f.plan('temp', '这次示例用 yarn')).changeKind).toBe('noop')
  for (const [id, text] of [['ambiguous', '默认用 yarn'], ['future', '下周改用 bun'], ['negative', '不再用 npm']]) {
    const review = await f.plan(id, text)
    expect(review.changeKind).toBe('review')
    await expect((await f.stage(review))()).rejects.toThrow('review')
  }
  for (const captureScope of [{ conversationId: 'room', taskId: 'task' }, { conversationId: 'room', handoffId: 'handoff' },
    { conversationId: 'other' }]) {
    expect((await f.plan('new', '默认用 npm', { captureScope })).changeKind).toBe('create')
  }
  const owner = a.agentContext!
  await f.storage.update(a.id, { agentContext: { ...owner, locked: true } }, f.access)
  expect(await f.plan('lock', '说错了，改用 bun')).toMatchObject({ changeKind: 'review', reason: 'user_locked' })
  await f.storage.update(a.id, { expiresAt: '2020-01-01T00:00:00.000Z' }, f.access)
  expect(await f.plan('expired', '改用 yarn')).toMatchObject({ changeKind: 'review', reason: 'inactive_fact' })
})

it('previews the entire replacement chain from its tail and rejects changes outside the target', async () => {
  const f = await fixture()
  const a = await f.accept('a', '默认用 npm', 'create')
  const b = await f.accept('b', '现在改用 pnpm', 'supersede')
  const c = await f.accept('c', '现在改用 bun', 'supersede')
  const query = { ...f.access, id: c.id, extent: 'fact_chain' as const }
  const preview = () => previewMemoryImpact(f.storage, query)
  expect((await preview()).affectedIds).toEqual([a.id, b.id, c.id].sort())
  expect((await previewMemoryImpact(f.storage, { ...query, extent: 'record_and_descendants' })).affectedIds).toEqual([c.id])
  query.id = b.id
  const stale = await preview()
  const confirm = (snapshot: typeof stale, clientRequestId: string) => editAgentMemory(f.service, query.agent.agentId, query.id,
    { clientRequestId, expectedFingerprint: snapshot.targetFingerprint, forget: true }, undefined,
    { snapshot, extent: query.extent, requestHash: snapshot.fingerprint })
  const d = await f.accept('d', '现在改用 yarn', 'supersede')
  await expect(confirm(stale, 'stale')).rejects.toThrow(/impact changed/)
  expect(await f.records()).toEqual([d])
  const fresh = await preview()
  expect(fresh.affectedIds).toEqual([a.id, b.id, c.id, d.id].sort())
  await confirm(fresh, 'fresh')
  expect(await f.storage.list(f.access)).toEqual([])
})
