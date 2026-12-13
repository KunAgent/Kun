import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { makeFakeModel, makeHarness } from '../../tests/loop-test-harness.js'
import { MemoryCapabilityConfig } from '../contracts/capabilities.js'
import { createThreadRecord } from '../domain/thread.js'
import { createTurnRecord } from '../domain/turn.js'
import { FileMemoryStore } from '../memory/memory-store.js'
import { RoomRuntime } from '../rooms/room-runtime.js'
import { SqliteRoomStore } from '../rooms/room-store-sqlite.js'
import { quickCreateAgent } from './agent-chat-entry.js'
import { decideAgentMemoryCandidate, listAgentMemoryCandidates } from './agent-memory-candidates.js'
import { importCodeMemory, listCodeMemoryImports, revokeCodeMemoryImport } from './code-memory-import.js'

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => { for (const cleanup of cleanups.splice(0)) await cleanup() })

async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'kun-code-memory-')))
  const workspace = join(root, 'allowed')
  await mkdir(workspace)
  const h = makeHarness(makeFakeModel([]))
  const store = new SqliteRoomStore({ path: join(root, 'rooms.sqlite') })
  const memoryStore = new FileMemoryStore({ rootDir: join(root, 'memory'), config: MemoryCapabilityConfig.parse({ enabled: true }) })
  const rooms = new RoomRuntime({ store, memoryStore, threads: h.threads, threadStore: h.threadStore,
    turns: h.turns, sessions: h.sessionStore, approvals: h.approvalGate, inputs: h.userInputGate,
    runTurn: (id, turnId) => h.loop.runTurn(id, turnId), dataDir: root, model: () => ({ model: 'fake' }),
    profiles: () => ({}), assertOwnership: async () => {} })
  cleanups.push(async () => { await rooms.close(); await store.close(); await rm(root, { recursive: true, force: true }) })
  const { agentId, roomId: conversationId } = await quickCreateAgent(rooms.agents, { clientRequestId: 'kun' }, true)
  const grant = (codeProjects: string[]) => rooms.workbench.directory.set({ codeProjects, workRoots: [] })
  await grant([workspace])
  async function seed(id: string, text: string, path = workspace) {
    const thread = createThreadRecord({ id, workspace: path, agentSurface: 'code', workspaceMode: 'code', title: 'Build', model: 'fake' })
    const turn = createTurnRecord({ id: 'turn-' + id, threadId: id, prompt: text, status: 'completed' })
    turn.items.push({ id: 'item-' + id, turnId: turn.id, threadId: id, role: 'user', kind: 'user_message',
      status: 'completed', createdAt: turn.createdAt, text })
    thread.turns.push(turn)
    await h.threadStore.upsert(thread)
    return thread
  }
  const list = () => listCodeMemoryImports(rooms, agentId, conversationId, 7)
  const projectId = (await list()).projects[0].id
  const run = (clientRequestId: string, ...threadIds: string[]) => importCodeMemory(rooms, agentId,
    { conversationId, projectId, clientRequestId, threadIds, mode: 'review' })
  const pending = async () => (await listAgentMemoryCandidates(rooms.agentMemory, agentId)).candidates
  const decide = (id: string, decision = 'allow', expectedTargetFingerprint?: string) =>
    decideAgentMemoryCandidate(rooms.agentMemory, agentId, id, { decision, clientRequestId: 'decide-' + id,
      expectedRevision: 0, expectedTargetFingerprint })
  const facts = () => memoryStore.list({ agent: { agentId, conversationId, manage: true } })
  const revoke = (operationId: string) => revokeCodeMemoryImport(rooms, agentId, operationId,
    { conversationId, expectedRevision: 0, clientRequestId: 'revoke-' + operationId })
  return { list, run, pending, decide, seed, facts, revoke, grant, agentId, conversationId, workspace, rooms, root }
}

it('filters foreign and unfinished tasks; fails closed at selection and again at approval', async () => {
  const f = await fixture()
  await f.seed('good', '项目默认使用 pnpm')
  await f.seed('foreign', '项目默认使用 npm', f.root)
  const busy = await f.seed('unfinished', '项目默认使用 yarn')
  busy.turns[0].status = 'running'
  await f.rooms.deps.threadStore.upsert(busy)
  expect((await f.list()).threads.map(({ id }) => id)).toEqual(['good'])
  await expect(listCodeMemoryImports(f.rooms, 'other', f.conversationId)).rejects.toThrow()
  await expect(listCodeMemoryImports(f.rooms, f.agentId, 'foreign-chat')).rejects.toThrow()
  await expect(f.run('invalid', 'good', 'foreign')).rejects.toThrow()
  expect(await f.pending()).toEqual([])
  expect((await f.run('go', 'good')).count).toBe(1)
  const id = (await f.pending())[0].candidate.id
  await f.grant([])
  await expect(f.decide(id)).rejects.toThrow()
  await f.grant([f.workspace])
  await f.seed('good', '项目默认使用 bun')
  await expect(f.decide(id)).rejects.toThrow()
  expect(await f.facts()).toHaveLength(0)
})

it('only publishes atomic proposals, deduplicates retries and preserves a skipped statement across rewrites', async () => {
  const f = await fixture()
  await f.seed('a', '项目默认使用 pnpm，报告用中文；这次用 yarn；密码是 secret-value')
  const result = await f.run('one', 'a', 'a')
  expect(result.count).toBe(2)
  expect(await f.run('one', 'a')).toEqual(result)
  await expect(f.run('one', 'b')).rejects.toThrow()
  const pending = await f.pending()
  expect(JSON.stringify(pending)).not.toMatch(/secret-value|yarn/)
  expect(await f.facts()).toHaveLength(0)
  for (const { candidate } of pending) await f.decide(candidate.id, 'skip')
  await f.seed('a', '这个项目使用 pnpm。报告使用中文。')
  expect((await f.run('two', 'a')).count).toBe(0)
  expect(await f.pending()).toEqual([])
})

it('revokes only imported support, freezes rescans and never deletes Code history', async () => {
  const f = await fixture()
  await f.seed('a', '项目默认使用 pnpm')
  const first = await f.run('first', 'a')
  await f.decide((await f.pending())[0].candidate.id)
  await f.seed('b', '这个项目使用 pnpm')
  const second = await f.run('second', 'b')
  const { candidate } = (await f.pending())[0]
  await f.decide(candidate.id, 'allow', candidate.targetFingerprint)
  expect((await f.facts())[0].sources).toHaveLength(2)
  const receipt = await f.revoke(first.operationId)
  expect(await f.revoke(first.operationId)).toEqual(receipt)
  const survivor = (await f.facts())[0]
  expect(survivor.sources.map(({ threadId }) => threadId)).toEqual(['b'])
  expect(survivor.disabledAt).toBeUndefined()
  await expect(f.run('again', 'a')).rejects.toThrow()
  await f.revoke(second.operationId)
  expect((await f.facts())[0].disabledAt).toBeTruthy()
  expect(await f.rooms.deps.threadStore.get('a')).toBeTruthy()
})

it('recalls an approved fact only in its authorized private project and stops immediately on withdrawal', async () => {
  const f = await fixture()
  await f.seed('a', '项目默认使用 pnpm')
  const receipt = await f.run('first', 'a')
  await f.decide((await f.pending())[0].candidate.id)
  const [record] = await f.facts()
  expect(record.agentContext?.codeProject).toBe(f.workspace)
  const recall = async (project?: string) => (await f.rooms.agentMemory.context(f.agentId, f.conversationId, 'pnpm', project)).records.map(r => r.id)
  expect(await recall(f.workspace)).toEqual([record.id])
  expect(await recall()).toEqual([])
  expect(await recall(f.root)).toEqual([])
  await f.grant([])
  expect(await recall(f.workspace)).toEqual([])
  await f.grant([f.workspace])
  await f.revoke(receipt.operationId)
  expect(await recall(f.workspace)).toEqual([])
})
