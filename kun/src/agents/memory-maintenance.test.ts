import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { makeFakeModel, makeHarness } from '../../tests/loop-test-harness.js'
import { MemoryCapabilityConfig } from '../contracts/capabilities.js'
import { createThreadRecord } from '../domain/thread.js'
import { createTurnRecord } from '../domain/turn.js'
import { canonicalMemoryHash } from '../memory/memory-record-normalizer.js'
import { FileMemoryStore } from '../memory/memory-store.js'
import { RoomRuntime } from '../rooms/room-runtime.js'
import { SqliteRoomStore } from '../rooms/room-store-sqlite.js'
import { quickCreateAgent } from './agent-chat-entry.js'
import type { AgentMemoryCandidate } from './agent-memory-capture-types.js'
import { decideAgentMemoryCandidate } from './agent-memory-candidates.js'
import { revokeCodeMemoryImport } from './code-memory-import.js'
import { MemoryMaintenance, listMemoryMaintenance, setMemoryMaintenance } from './memory-maintenance.js'
import { reviewProjectMemories } from './memory-maintenance-review.js'

const cleanup: Array<() => Promise<void>> = []
const minute = 60_000
const now = Date.now()
afterEach(async () => {
  vi.restoreAllMocks()
  for (const close of cleanup.splice(0).reverse()) await close()
})

async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'kun-maintenance-')))
  cleanup.push(() => rm(root, { recursive: true, force: true }))
  const project = join(root, 'a'), other = join(root, 'b')
  await mkdir(project); await mkdir(other)
  const store = new SqliteRoomStore({ path: join(root, 'rooms.sqlite') })
  cleanup.push(() => store.close())
  const memoryStore = new FileMemoryStore({ rootDir: join(root, 'memory'), config: MemoryCapabilityConfig.parse({ enabled: true }) })
  const h = makeHarness(makeFakeModel([]))
  const rooms = new RoomRuntime({ store, memoryStore, dataDir: root, threads: h.threads, threadStore: h.threadStore,
    turns: h.turns, sessions: h.sessionStore, approvals: h.approvalGate, inputs: h.userInputGate,
    runTurn: (id, turnId) => h.loop.runTurn(id, turnId), model: () => ({ model: 'fake' }),
    profiles: () => ({}), assertOwnership: async () => {} })
  cleanup.push(() => rooms.close())
  const { agentId, roomId } = await quickCreateAgent(rooms.agents, { clientRequestId: 'default' }, true)
  await rooms.workbench.directory.set({ codeProjects: [project, other], workRoots: [] })
  const list = () => listMemoryMaintenance(rooms, agentId, roomId)
  const { projectId } = (await list()).policies[0]
  const set = (enabled: boolean, clientRequestId = 'enable') => setMemoryMaintenance(rooms, agentId,
    { conversationId: roomId, projectId, enabled, clientRequestId })
  async function seed(id: string, age = 10, workspace = project) {
    const createdAt = new Date(now - age * minute).toISOString()
    const thread = createThreadRecord({ id, title: id, workspace, model: 'fake', createdAt,
      agentSurface: 'code', mode: 'agent', status: 'idle', relation: 'primary', workspaceMode: 'code' })
    const prompt = '项目默认使用 pnpm'
    const turn = createTurnRecord({ id: 'turn-' + id, threadId: id, prompt, createdAt, status: 'completed' })
    turn.items.push({ id: 'item-' + id, turnId: turn.id, threadId: id, role: 'user', kind: 'user_message',
      text: prompt, status: 'completed', createdAt })
    return h.threadStore.upsert({ ...thread, turns: [turn] })
  }
  const candidates = () => store.list<AgentMemoryCandidate>('agent_memory_job', { phase: 'candidate', roomId })
  const scheduler = () => new MemoryMaintenance(rooms, () => true)
  return { rooms, store, memoryStore, project, other, h, list, set, seed, scheduler, agentId, roomId, projectId, candidates }
}

it('requires a private per-project grant and recovers watermarks without skipping late or tied tasks', async () => {
  const f = await fixture()
  await f.seed('first'); await f.seed('foreign', 15, f.other); await f.seed('recent', 1)
  await f.scheduler().tick(now)
  expect(await f.candidates()).toHaveLength(0)
  expect((await f.list()).policies.map(p => p.enabled)).toEqual([false, false])
  await expect(listMemoryMaintenance(f.rooms, 'other', f.roomId)).rejects.toThrow()
  await expect(listMemoryMaintenance(f.rooms, f.agentId, 'wrong-room')).rejects.toThrow()
  await f.set(true)
  const service = f.scheduler()
  await Promise.all([service.tick(now), service.tick(now)])
  expect((await f.candidates()).map(c => c.value.codeImport?.threadId)).toEqual(['first'])
  await service.close()
  await f.seed('older', 100); await f.seed('tied')
  const read = vi.spyOn(f.h.threadStore, 'get')
  await f.scheduler().tick(now + 11 * minute)
  expect(read).not.toHaveBeenCalledWith('first')
  expect(read).not.toHaveBeenCalledWith('foreign')
  expect((await f.candidates()).map(c => c.value.codeImport?.threadId).sort()).toEqual(['first', 'older', 'recent', 'tied'])
  expect(await f.memoryStore.list({ agent: { agentId: f.agentId, manage: true } })).toHaveLength(0)
})

it('skips mixed workspaces before reading a body, then rechecks scope at approval', async () => {
  const f = await fixture()
  await grantSupport(f)
  await f.seed('mixed'); await f.seed('single')
  const store = f.h.threadStore
  const mixed = (await store.get('mixed'))!, single = (await store.get('single'))!
  await store.upsert({ ...mixed, additionalWorkspaces: [f.other] })
  const read = vi.spyOn(store, 'get')
  await f.scheduler().tick(now)
  expect(read).not.toHaveBeenCalledWith('mixed')
  const jobs = await f.candidates()
  expect(jobs.map(job => job.value.codeImport?.threadId)).toEqual(['single'])
  await store.upsert({ ...single, additionalWorkspaces: [f.other] })
  await expect(decideAgentMemoryCandidate(f.rooms.agentMemory, f.agentId, jobs[0].id,
    { decision: 'allow', clientRequestId: 'stale', expectedRevision: jobs[0].revision })).rejects.toThrow()
  expect(await f.memoryStore.list({ agent: { agentId: f.agentId, manage: true } })).toEqual([])
})

it('limits a pass and survives shutdown while waiting for a page', async () => {
  const f = await fixture()
  for (let i = 0; i < 6; i++) await f.seed('page-' + i, 10 + i)
  await f.set(true)
  const scheduler = f.scheduler()
  const original = f.h.threadStore.list.bind(f.h.threadStore)
  let unblock!: () => void, entered!: () => void
  const ready = new Promise<void>(resolve => { entered = resolve })
  const blocked = new Promise<void>(resolve => { unblock = resolve })
  vi.spyOn(f.h.threadStore, 'list').mockImplementationOnce(async options => {
    entered(); await blocked
    return original(options)
  })
  const pass = scheduler.tick(now)
  await ready
  const stopped = scheduler.close()
  unblock()
  await Promise.all([pass, stopped])
  expect(await f.candidates()).toHaveLength(0)
  await f.scheduler().tick(now)
  expect(await f.candidates()).toHaveLength(4)
  await f.scheduler().tick(now + minute)
  expect(await f.candidates()).toHaveLength(6)
})

it('persists stop even against a delayed duplicate request and refuses key reuse', async () => {
  const f = await fixture()
  await f.set(true); await f.set(false, 'stop')
  expect((await f.set(true)).enabled).toBe(false)
  await expect(f.set(false, 'enable')).rejects.toThrow()
  await f.seed('stopped')
  await f.scheduler().tick(now)
  expect(await f.candidates()).toHaveLength(0)
})

it('retries failed tasks separately and never retries a revoked thread into a candidate', async () => {
  const f = await fixture()
  await f.seed('failed', 10); await f.seed('ok', 20); await f.set(true)
  vi.spyOn(f.h.threadStore, 'get').mockRejectedValueOnce(new Error('transient storage error'))
  await f.scheduler().tick(now)
  expect((await f.list()).policies[0].status).toBe('retrying')
  const [candidate] = await f.candidates()
  expect(candidate.value.codeImport?.threadId).toBe('ok')
  await revokeCodeMemoryImport(f.rooms, f.agentId, candidate.value.rootRequestId,
    { clientRequestId: 'revoke', conversationId: f.roomId, expectedRevision: 0 })
  await f.seed('ok', 8)
  await f.scheduler().tick(now + 2 * minute)
  expect((await f.candidates()).map(c => c.value.codeImport?.threadId)).toEqual(['failed'])
})

it('does not resume after the project disappears and comes back', async () => {
  const f = await fixture()
  await f.set(true); await f.seed('lost')
  await f.rooms.workbench.directory.set({ codeProjects: [f.other], workRoots: [] })
  await f.scheduler().tick(now)
  await f.rooms.workbench.directory.set({ codeProjects: [f.project, f.other], workRoots: [] })
  await f.scheduler().tick(now + 60 * minute)
  expect((await f.list()).policies[0]).toMatchObject({ enabled: false, status: 'revoked' })
  expect(await f.candidates()).toHaveLength(0)
})

it('quarantines only affected summaries, preserving locked records and facts at the expiry boundary', async () => {
  const f = await fixture()
  const owner = { schemaVersion: 1 as const, agentId: f.agentId, sourceConversationId: f.roomId, codeProject: f.project,
    shared: false, sharedConversationIds: [], sharedProjectRoots: [], locked: false }
  const expired = await f.memoryStore.create({ agentContext: owner, content: 'expired', scope: 'user',
    validTo: new Date(now).toISOString(), factKey: 'old' })
  const active = await f.memoryStore.create({ agentContext: owner, content: 'current', scope: 'user', factKey: 'current' })
  const summary = (sourceMemoryIds: string[], locked = false, codeProject = f.project) => f.memoryStore.create({
    agentContext: { ...owner, locked, codeProject }, scope: 'user', content: 'derived ' + sourceMemoryIds.join(','),
    consolidation: { sourceMemoryIds, sourceSessionIds: [], reason: 'summary', evidenceStatus: 'unverified' } })
  const mixed = await summary([expired.id, active.id]), child = await summary([mixed.id])
  const locked = await summary([expired.id], true), foreign = await summary([expired.id], false, f.other)
  const clean = await summary([active.id])
  const conflict = reviewProjectMemories([active, { ...active, id: 'racing' }, clean], now)
  expect(conflict.conflicts).toBe(1)
  expect(conflict.stale.map(r => r.id)).toEqual([clean.id])
  await grantSupport(f); await f.scheduler().tick(now)
  for (const record of [mixed, child]) expect((await f.memoryStore.get(record.id))?.disabledAt).toBeTruthy()
  for (const record of [locked, foreign, clean, active, expired]) expect((await f.memoryStore.get(record.id))?.revision).toBe(record.revision)
})

it('rebuilds a stale summary only from its still-approved project facts without copying old prose', async () => {
  const f = await fixture()
  await grantSupport(f); await f.seed('approved')
  await f.scheduler().tick(now)
  const [job] = await f.candidates()
  await decideAgentMemoryCandidate(f.rooms.agentMemory, f.agentId, job.id,
    { decision: 'allow', clientRequestId: 'approve', expectedRevision: job.revision })
  const [fact] = await f.memoryStore.list({ agent: { agentId: f.agentId, manage: true } })
  const owner = fact.agentContext!
  const expired = await f.memoryStore.create({ agentContext: owner, content: 'obsolete', scope: 'user',
    validTo: new Date(now).toISOString(), factKey: 'retired' })
  const summary = await f.memoryStore.create({ scope: 'user', agentContext: owner, content: 'outdated summary',
    provenance: { kind: 'inference' }, consolidation: { sourceMemoryIds: [expired.id, fact.id],
      sourceSessionIds: [], reason: 'summary', evidenceStatus: 'unverified' } })
  await f.scheduler().tick(now + 61 * minute)
  const rebuilt = await f.memoryStore.get(summary.id)
  expect(rebuilt).toMatchObject({ revision: 2, content: `• ${fact.content}`, sources: [],
    consolidation: { sourceMemoryIds: [fact.id] }, provenance: { kind: 'inference' } })
  expect(rebuilt?.disabledAt).toBeUndefined()
  await f.scheduler().tick(now + 122 * minute)
  expect((await f.memoryStore.get(summary.id))?.revision).toBe(2)
  await revokeCodeMemoryImport(f.rooms, f.agentId, job.value.rootRequestId,
    { clientRequestId: 'withdraw', conversationId: f.roomId, expectedRevision: 0 })
  expect((await f.memoryStore.get(summary.id))?.disabledAt).toBeTruthy()
})

function grantSupport({ rooms, roomId, agentId, projectId }: Awaited<ReturnType<typeof fixture>>) {
  return setMemoryMaintenance(rooms, agentId, { conversationId: roomId, clientRequestId: 'support',
    enabled: true, mode: 'reinforce', projectId })
}

it('starts in review-only mode and can be stopped without revealing a removed directory', async () => {
  const f = await fixture()
  expect(await f.set(true)).toMatchObject({ mode: 'review' })
  await f.seed('a', 30); await f.scheduler().tick(now)
  const [first] = await f.candidates()
  await decideAgentMemoryCandidate(f.rooms.agentMemory, f.agentId, first.id,
    { decision: 'allow', clientRequestId: 'approved', expectedRevision: first.revision })
  await f.seed('b', 15); await f.scheduler().tick(now + 11 * minute)
  expect((await f.candidates()).find(c => c.value.codeImport?.threadId === 'b')?.value).toMatchObject({ status: 'pending', changeKind: 'reinforce' })
  await f.rooms.workbench.directory.set({ codeProjects: [], workRoots: [] })
  expect((await f.list()).stopOnly).toEqual([{ projectId: f.projectId, enabled: true, stopOnly: true }])
  await expect(grantSupport(f)).rejects.toThrow()
  await f.set(false, 'stop')
  expect((await f.list()).stopOnly).toEqual([])
})

it('only auto-reinforces identical approved facts from independent tasks and allows withdrawing that support', async () => {
  const f = await fixture()
  await grantSupport(f); await f.seed('a', 30)
  await f.scheduler().tick(now)
  const [first] = await f.candidates()
  expect(first.value.status).toBe('pending')
  await decideAgentMemoryCandidate(f.rooms.agentMemory, f.agentId, first.id,
    { decision: 'allow', clientRequestId: 'approved', expectedRevision: first.revision })
  const facts = () => f.memoryStore.list({ agent: { agentId: f.agentId, manage: true } })
  const [original] = await facts()
  await f.seed('b', 15)
  await f.scheduler().tick(now + 11 * minute)
  const [reinforced] = await facts()
  expect(reinforced.content).toBe(original.content)
  expect(reinforced.sources.map(source => source.threadId)).toEqual(['a', 'b'])
  const second = (await f.candidates()).find(c => c.value.codeImport?.threadId === 'b')!
  expect(second.value.status).toBe('completed')
  await revokeCodeMemoryImport(f.rooms, f.agentId, second.value.rootRequestId,
    { clientRequestId: 'withdraw', conversationId: f.roomId, expectedRevision: 0 })
  expect((await facts())[0].sources).toEqual(original.sources)
  await f.rooms.agentMemory.edit(f.agentId, original.id, { clientRequestId: 'lock', locked: true,
    expectedFingerprint: canonicalMemoryHash((await facts())[0]) }, f.roomId)
  await f.seed('c')
  await f.scheduler().tick(now + 22 * minute)
  expect((await facts())[0].sources).toEqual(original.sources)
  expect((await f.candidates()).find(c => c.value.codeImport?.threadId === 'c')?.value.status).toBe('pending')
})
