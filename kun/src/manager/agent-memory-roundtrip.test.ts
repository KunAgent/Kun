import { afterEach, expect, it, vi } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { ManagerSharedDataStore } from './shared-data-store.js'
import { ManagerRemoteMemoryStore } from './remote-data-stores.js'
import type { ServiceManagerConnection } from './manager-client.js'
import { MemoryCapabilityConfig } from '../contracts/capabilities.js'
import { AgentMemoryOwnershipSchema } from '../memory/agent-memory-scope.js'
import { z } from 'zod'
import { ServiceManagerHttpError } from './usage-errors.js'
import { AgentMemoryService } from '../agents/agent-memory-service.js'
import { observeRoutineMemory, readRoutineRecords } from '../agents/routine-memory-store.js'
import { KUN_DEFAULT_AGENT_ID } from '../contracts/agent-identities.js'
import type { MemoryCreateRequest, MemorySourceEvidence } from '../contracts/memory.js'

const bridge = vi.hoisted(() => ({ call: vi.fn() }))
vi.mock('./remote-data-store-request.js', () => ({ callManagerStore: bridge.call }))
const roots: string[] = []
afterEach(async () => { bridge.call.mockReset(); vi.restoreAllMocks(); for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }) })

it('preserves Agent visibility across the real Manager store, remote validation and reopening', async () => {
  const root = await mkdtemp(join(tmpdir(), 'kun-manager-agent-memory-')); roots.push(root)
  let shared = await ManagerSharedDataStore.create(root)
  bridge.call.mockImplementation(async (_connection, entity, operation, value) => {
    expect(entity).toBe('memory')
    return shared.executeMemory(operation, value)
  })
  const remote = new ManagerRemoteMemoryStore({} as ServiceManagerConnection,
    MemoryCapabilityConfig.parse({ enabled: true }))
  const owner = AgentMemoryOwnershipSchema.parse({ schemaVersion: 1, agentId: 'agent', sourceConversationId: 'private' })
  try {
    await remote.createWithId('mem_agent', { content: 'Reports need source links.', scope: 'user', agentContext: owner })
    expect(await remote.list({ all: true })).toEqual([])
    await expect(remote.getById('mem_agent')).rejects.toThrow('not found')
    expect((await remote.list({ agent: { agentId: 'agent', conversationId: 'private' }, limit: 1 }))).toHaveLength(1)
    expect(await remote.retrieve({ query: 'Reports source links', agent: { agentId: 'other', conversationId: 'private' }, limit: 8 })).toEqual([])
    const before = bridge.call.mock.calls.length
    await remote.getById('mem_agent', { agent: { agentId: 'agent', manage: true } })
    expect(bridge.call.mock.calls.length - before).toBe(1)
    await remote.update('mem_agent', { agentContext: { ...owner, sharedConversationIds: ['group'] } },
      { agent: { agentId: 'agent', manage: true } })
    await shared.close()
    shared = await ManagerSharedDataStore.create(root)
    expect((await remote.retrieve({ query: 'Reports source links', agent: { agentId: 'agent', conversationId: 'group' }, limit: 8 }))).toHaveLength(1)
    await remote.update('mem_agent', { agentContext: owner }, { agent: { agentId: 'agent', manage: true } })
    expect(await remote.retrieve({ query: 'Reports source links', agent: { agentId: 'agent', conversationId: 'group' }, limit: 8 })).toEqual([])
    await expect(remote.purge('mem_agent')).rejects.toThrow('not found')
    await remote.delete('mem_agent', { agent: { agentId: 'agent', manage: true } })
    expect(await remote.retrieve({ query: 'Reports source links', agent: { agentId: 'agent', conversationId: 'private' }, limit: 8 })).toEqual([])
  } finally { await shared.close() }
})


it('persists a shared fact through Manager validation and restart, without making it visible to any regular memory scope', async () => {
  const root = await mkdtemp(join(tmpdir(), 'kun-manager-routine-memory-')); roots.push(root)
  let shared = await ManagerSharedDataStore.create(root)
  bridge.call.mockImplementation(async (_connection, entity, operation, value) => {
    expect(entity).toBe('memory')
    return shared.executeMemory(operation, value)
  })
  const remote = new ManagerRemoteMemoryStore({} as ServiceManagerConnection, MemoryCapabilityConfig.parse({ enabled: true }))
  const scope = { roomId: 'private-routine', project: root, user: true }
  const observe = (day: number, body: string) => observeRoutineMemory(remote, scope, {
    body, observedAt: `2025-12-0${day}T00:00:00.000Z`, source: { locator: `code:fixture/${day}`, itemId: `msg-${day}` }
  }, async () => true)
  try {
    await observe(1, '项目默认使用 npm')
    await observe(2, '项目改用 pnpm')
    await shared.close()
    shared = await ManagerSharedDataStore.create(root)
    const [record] = await readRoutineRecords(remote, scope, 8)
    expect(record.normalizedValue).toBe('pnpm')
    expect(record.history[0].snapshot.normalizedValue).toBe('npm')
    expect(await remote.list({ agent: { agentId: KUN_DEFAULT_AGENT_ID, conversationId: scope.roomId }, project: root })).toEqual([])
    expect(await remote.list({ all: true })).toEqual([])
    expect(await readRoutineRecords(remote, { ...scope, project: undefined }, 8)).toEqual([])
    expect(await readRoutineRecords(remote, { ...scope, roomId: 'foreign' }, 8)).toEqual([])
    await remote.delete(record.id, { agent: { agentId: KUN_DEFAULT_AGENT_ID, conversationId: scope.roomId, manage: true } })
    await observe(3, 'The project uses pnpm.')
    expect(await readRoutineRecords(remote, scope, 8)).toEqual([])
  } finally { await shared.close() }
})

it('carries lifecycle revisions, forgetting checks, and erasure through the real Manager', async () => {
  const root = await mkdtemp(join(tmpdir(), 'kun-manager-memory-lifecycle-')); roots.push(root)
  const shared = await ManagerSharedDataStore.create(root)
  bridge.call.mockImplementation(async (_connection, entity, operation, value) => {
    expect(entity).toBe('memory')
    return shared.executeMemory(operation, value)
  })
  const remote = new ManagerRemoteMemoryStore({} as ServiceManagerConnection,
    MemoryCapabilityConfig.parse({ enabled: true }))
  const access = { workspace: '/project' }
  try {
    const memory = await remote.createWithId('mem_revision', { content: 'Private remembered finding', scope: 'workspace', ...access })
    expect(await remote.isForgotten(memory, memory.id)).toBe(false)
    const edited = await remote.update(memory.id, { content: 'Corrected finding', expectedRevision: memory.revision }, access)
    expect((await remote.history(memory.id, access)).history).toHaveLength(1)
    await expect(remote.lifecycle(memory.id, { action: 'disable', expectedRevision: memory.revision }, access)).rejects.toThrow('changed')
    const forgotten = await remote.lifecycle(memory.id, { action: 'forget', expectedRevision: edited.revision }, access)
    expect(await remote.isForgotten(memory, memory.id)).toBe(true)
    await expect(remote.create({ content: memory.content, scope: 'workspace', ...access })).rejects.toThrow('forgotten')
    await remote.lifecycle(memory.id, { action: 'erase', expectedRevision: forgotten.memory!.revision,
      confirmation: { memoryId: memory.id, irreversible: true } }, access)
    await expect(remote.getById(memory.id, access)).rejects.toThrow('not found')
    expect(await remote.list({ ...access, includeDeleted: true })).toEqual([])
  } finally { await shared.close() }
})

it('scrubs a legacy empty-excerpt snapshot through Manager validation and skips a rejected job', async () => {
  const root = await mkdtemp(join(tmpdir(), 'kun-manager-agent-memory-scrub-')); roots.push(root)
  const shared = await ManagerSharedDataStore.create(root)
  bridge.call.mockImplementation(async (_connection, _entity, operation, value) => {
    try { return await shared.executeMemory(operation, value) }
    catch (error) {
      // The Manager route answers request validation failures with HTTP 400.
      if (error instanceof z.ZodError) throw new ServiceManagerHttpError(400, 'validation_error', 'invalid memory-store request')
      throw error
    }
  })
  const remote = new ManagerRemoteMemoryStore({} as ServiceManagerConnection,
    MemoryCapabilityConfig.parse({ enabled: true }))
  const checked: MemoryCreateRequest[] = []
  const isForgotten = remote.isForgotten.bind(remote)
  vi.spyOn(remote, 'isForgotten').mockImplementation(async (input, id) => { checked.push(input); return isForgotten(input, id) })
  const at = '2026-10-21T06:13:19.000Z'
  const job = (id: string, source: MemorySourceEvidence, seq: number) => ({ id, roomId: 'room', revision: 1, seq, value: {
    id, phase: 'capture', roomId: 'room', rootRequestId: 'root', participantAgentId: 'agent', memberId: 'member',
    status: 'deferred', attempts: 2, messageIds: [], taskIds: [], sourceSeq: 1, snapshot: { sources: [source],
      comparisonRecords: [], input: 'Capture input for ' + id, messageIds: [], taskIds: [], model: 'fixture', observedAt: at, sourceSeq: 1 } } })
  const rows = [
    job('legacy', { id: 'image-only', kind: 'user', locator: 'room:room/message:image-only', excerpt: '', trust: 'explicit-user' }, 1),
    job('invalid', { id: '', kind: 'user', trust: 'explicit-user' }, 2),
    job('later', { id: 'reply', kind: 'inference', excerpt: 'Reports use Chinese.', trust: 'inferred' }, 3)
  ]
  const values = new Map(rows.map((row) => [row.id, row]))
  const agents = { store: {
    list: async (_kind: string, filter: { phase: string; afterSeq?: number }) =>
      [...values.values()].filter((row) => row.value.phase === filter.phase && row.seq > (filter.afterSeq ?? 0))
        .sort((a, b) => a.seq - b.seq),
    get: async (_kind: string, id: string) => values.get(id) ?? null,
    commit: async (request: { puts: Array<{ id: string; value: unknown }> }) => {
      for (const put of request.puts) {
        const current = values.get(put.id)!
        values.set(put.id, { ...current, revision: current.revision + 1, value: put.value as typeof current.value })
      }
    } } }
  const service = new AgentMemoryService(agents as never, () => remote)
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  try {
    await service.scrubForgotten()
    expect(checked.map((input) => input.content)).toEqual(rows.map((row) => row.value.snapshot.input))
    expect(checked[0]!.sources?.[0]).not.toHaveProperty('excerpt', '')
    const skipped = warn.mock.calls.filter((call) => String(call[0]) === '[kun] agent memory scrub:')
    expect(skipped).toHaveLength(1)
    expect(skipped[0]![1]).toMatchObject({ roomId: 'room', requestId: 'root', jobId: 'invalid', stopped: true })
    expect((values.get('invalid')!.value as { scrubFailure?: { attempts: number } }).scrubFailure?.attempts).toBe(1)
  } finally { await shared.close() }
})
