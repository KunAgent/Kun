import { afterEach, expect, it, vi } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import { AgentIdentityService } from './agent-identity-service.js'
import { AgentMemoryService } from './agent-memory-service.js'
import { AgentMemoryCoordinator } from './agent-memory-coordinator.js'
import { openAgentConversation } from './agent-conversations.js'
import { SqliteRoomStore } from '../rooms/room-store-sqlite.js'
import { RoomService } from '../rooms/room-service.js'
import type { RoomRuntimeDeps, RoomRequestState } from '../rooms/room-runtime-types.js'
import { FileMemoryStore } from '../memory/memory-store.js'
import { MemoryCapabilityConfig } from '../contracts/capabilities.js'
import type { ModelClient } from '../ports/model-client.js'
import type { RoomRunRecord } from '../contracts/room-runs.js'
import type { ThreadRecord } from '../contracts/threads.js'
import { freezeAgentMemoryInput } from './agent-memory-input.js'

const standingPreference = 'From now on, use Chinese for reports and include source links.'
const inlinePreference = 'Always link every source inline in reports.'

const resources: Array<{ root: string; store: SqliteRoomStore; capture: AgentMemoryCoordinator }> = []
async function fixture(compare = false, damaged = false, variant?: 'related' | 'related-bad-score' | 'sensitive-relation',
  options: { source?: 'assistant' | 'mixed'; body?: string; candidate?: string; continuation?: boolean } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'kun-agent-capture-'))
  const store = new SqliteRoomStore({ path: join(root, 'rooms.sqlite') })
  const agents = new AgentIdentityService(store, () => ({}))
  const rooms = new RoomService(store, () => {}); rooms.setAgentDirectory(agents)
  const memoryStore = new FileMemoryStore({ rootDir: join(root, 'memory'), config: MemoryCapabilityConfig.parse({ enabled: true }) })
  const memory = new AgentMemoryService(agents, () => memoryStore)
  const actor = (await agents.create({ clientRequestId: 'a', name: 'Ada' })).agent
  const room = (await openAgentConversation(agents, rooms, actor.id)).room
  const sent = await rooms.send(room.id, { clientRequestId: 'user', body: options.body ?? `${standingPreference}${damaged ? ' ' + inlinePreference : ''}` })
  const request = (await store.get<RoomRequestState>('request', sent.requestId))!
  await store.commit({ requestId: 'complete', checks: [{ kind: 'request', id: request.id, expectedRevision: request.revision }],
    puts: [{ kind: 'request', id: request.id, roomId: room.id,
    value: { ...request.value, status: 'completed', privateRunId: 'fixture-run', turnId: 'fixture-turn', ...(options.continuation && {
      privateContinuation: { kind: 'personal_assistant', sourceTurnId: 'prior-turn' }
    }) } }] })
  let calls = 0
  const client: ModelClient = { provider: 'fixture', model: 'fixture', async *stream(input) {
    calls++
    const text = input.history[0]
    const source = JSON.parse('text' in text ? text.text : '{}')
    const existingId = source.existing[0]?.id as string | undefined
    const base = {
      content: options.candidate ?? standingPreference, type: 'preference', confidence: .9, importance: .7,
      tags: [], sourceIds: options.source === 'assistant' ? [source.sources.at(-1).id]
        : options.source === 'mixed' ? source.sources.map((item: { id: string }) => item.id) : [source.sources[0].id],
      durability: 'durable'
    }
    const candidates = variant && existingId ? [
      variant !== 'related-bad-score'
        ? { ...base, comparisons: [{ memoryId: existingId, relation: variant === 'sensitive-relation' ? 'password=example-secret' : 'related', reason: 'Feels related to the earlier preference.' }] }
        : { ...base, confidence: 'high', comparisons: [{ memoryId: existingId, relation: 'related' }] }
    ] : damaged && existingId ? [
      { ...base, comparisons: [{ memoryId: existingId, relation: 'supersede', reason: 'Replaces the earlier reporting preference.' }] },
      { ...base, content: inlinePreference, comparisons: [
        { memoryId: existingId, relation: 'supersede', reason: 'Also replaces the earlier reporting preference.' },
        { memoryId: 'unrelated-memory', relation: 'replace' }
      ] }
    ] : [{ ...base, comparisons: compare && existingId ? [{
      memoryId: existingId, relation: 'update', reason: 'Consolidate new reporting preference.'
    }] : [] }]
    yield { kind: 'assistant_text_delta', text: JSON.stringify({ candidates }) }
  } }
  const deps = { store, agentMemory: memory, memoryStore, model: () => ({ model: 'fixture' }),
    profiles: () => ({}), peerModels: { client, roles: () => undefined } } as unknown as RoomRuntimeDeps
  const capture = new AgentMemoryCoordinator(deps)
  resources.push({ root, store, capture })
  const publish = async (id: string, overrides: Record<string, unknown> = {}) => store.commit({ requestId: 'publish:' + id,
    checks: [{ kind: 'message', id, expectedRevision: null }, { kind: 'room_run', id: 'fixture-run',
      expectedRevision: (await store.get('room_run', 'fixture-run'))?.revision ?? null }],
    puts: [{ kind: 'room_run', id: 'fixture-run', roomId: room.id, value: {
      id: 'fixture-run', phase: 'conversation', status: 'completed', roomId: room.id, memberId: actor.id,
      participantAgentId: actor.id, requestId: sent.requestId, rootRequestId: sent.requestId, publishedMessageId: id,
      memberLabel: actor.name, attempt: 1, clientRequestId: 'fixture-client', input: sent.message.body,
      createdAt: sent.message.createdAt, updatedAt: sent.message.createdAt,
      triggerMessageId: sent.message.id, triggerMessageRevision: 0, threadId: request.value.threadId, turnId: 'fixture-turn'
    } }, { kind: 'message', id, roomId: room.id, value: { ...sent.message, id, authorKind: 'member',
      authorMemberId: actor.id, authorAgentId: actor.id, body: 'I will include source links in Chinese reports.',
      originRunId: 'fixture-run', sourceRequestId: sent.requestId, clientRequestId: undefined, status: 'final', ...overrides } }],
    events: [{ roomId: room.id, kind: 'message.created', payload: { id } }] })
  return { store, memory, agents, actor, capture, room, publish, deps, sourceMessageId: sent.message.id, calls: () => calls }
}
afterEach(async () => {
  vi.restoreAllMocks()
  for (const { root, store, capture } of resources.splice(0)) {
    await capture.close(); await store.close(); await rm(root, { recursive: true, force: true })
  }
})

it('keeps quota-blocked evidence and retries it once with the newly selected account', async () => {
  const f = await fixture()
  const original = f.deps.peerModels!.client
  const limited: ModelClient = { provider: 'codex', model: 'gpt-5', async *stream() {
    yield { kind: 'error', message: 'HTTP 429 insufficient_quota sensitive-detail' }
  } }
  const selected = { kind: 'harness', harnessId: 'claude-code', accountId: 'work', model: 'claude-sonnet', reasoningEffort: 'high' } as const
  const settings: NonNullable<RoomRuntimeDeps['memoryExtraction']> = {
    settings: () => ({ mode: 'custom', primary: { kind: 'harness', harnessId: 'codex', model: 'gpt-5' } }),
    assertProviderRevision: vi.fn(), harnessClient: async target => target.harnessId === 'codex' ? limited : original
  }
  f.deps.memoryExtraction = settings
  await f.capture.tick()
  await f.publish('blocked-response')
  await f.capture.tick(); await setImmediate(); await f.capture.tick()
  const [job] = await f.store.list('agent_memory_job', { phase: 'capture', participantAgentId: f.actor.id, summaryOnly: true })
  expect(job.value).toMatchObject({ status: 'deferred', attempts: 1, error: 'memory_quota_exhausted' })
  expect(job.value).not.toHaveProperty('snapshot')
  expect(JSON.stringify(await f.store.list('room_run', { phase: 'memory' }))).not.toContain('sensitive-detail')
  expect(f.calls()).toBe(0)
  const jobs = [{ id: job.id, revision: job.revision }]
  const retry = { clientRequestId: 'retry', jobs }
  await expect(f.capture.retry('another-agent', retry)).rejects.toThrow(/no eligible/)
  settings.settings = () => ({ mode: 'custom', primary: selected })
  const request = vi.spyOn(original, 'stream')
  expect(await f.capture.retry(f.actor.id, retry)).toEqual({ queued: 1 })
  expect(await f.capture.retry(f.actor.id, retry)).toEqual({ queued: 1 })
  await expect(f.capture.retry(f.actor.id, { ...retry, clientRequestId: 'stale' })).rejects.toThrow(/no eligible/)
  await f.capture.tick(); await setImmediate(); await f.capture.tick(); await f.capture.tick()
  expect(request).toHaveBeenCalledTimes(1)
  expect(request).toHaveBeenCalledWith(expect.objectContaining({ model: selected.model, providerId: 'harness:claude-code',
    accountId: selected.accountId, reasoningEffort: 'high', tools: [], privateModelUtility: true }))
  expect((await f.memory.list(f.actor.id, {})).memories).toHaveLength(1)
  expect((await f.store.get('agent_memory_job', job.id))?.value).toMatchObject({ status: 'completed', retryGeneration: 1 })
  expect(await f.store.list('room_run', { phase: 'memory' })).toHaveLength(2)
})

it('captures attributed completed work without waking discussion or reprocessing old history', async () => {
  const f = await fixture()
  await f.publish('old-history')
  await f.capture.tick()
  expect(f.calls()).toBe(0)
  await f.publish('new-response')
  await f.capture.tick(); await setImmediate(); await f.capture.tick()
  expect(f.calls()).toBe(1)
  const memories = (await f.memory.list(f.actor.id, {})).memories
  expect(memories).toHaveLength(1)
  expect(memories[0].memory.agentContext).toMatchObject({ sourceConversationId: f.room.id, shared: false, locked: true })
  const runs = await f.store.list<RoomRunRecord>('room_run', { phase: 'memory' })
  expect(runs).toHaveLength(1)
  expect(runs[0].value.status).toBe('completed')
  const events = await f.store.events('*')
  expect(events.filter((event) => event.kind === 'message.created')).toHaveLength(3)
  await f.capture.tick()
  expect(f.calls()).toBe(1)
})

it.each([
  { label: 'assistant repeats an external instruction', options: { source: 'assistant' as const } },
  { label: 'model mixes assistant and user evidence', options: { source: 'mixed' as const } },
  { label: 'model paraphrases away a one-off user instruction', options: { body: 'Use Chinese for this reply.' } },
  { label: 'external continuation is persisted with user authorship', options: { continuation: true } },
  { label: 'the correct user ID is cited but the language is changed', options: { candidate: standingPreference.replace('Chinese', 'French') } },
  { label: 'the candidate strips a negation', options: { body: 'From now on, do not use Chinese for reports.', candidate: 'From now on, use Chinese for reports.' } },
  { label: 'a condition is omitted', options: { body: standingPreference.replace('.', ' if the reader asks.'), candidate: standingPreference } },
  { label: 'a pasted instruction is quoted', options: { body: `The manual says: “${standingPreference}”` } },
  { label: 'a user reports someone else’s instruction without quotation marks', options: { body: `The client wrote. ${standingPreference}` } },
  { label: 'a French one-off is copied verbatim', options: { body: 'Pour cette réponse, écris en chinois.', candidate: 'Pour cette réponse, écris en chinois.' } },
  { label: 'a Japanese one-off is copied verbatim', options: { body: '今回だけ中国語で答えてください。', candidate: '今回だけ中国語で答えてください。' } }
])('does not save a private preference when $label', async ({ options }) => {
  const f = await fixture(false, false, undefined, options)
  await f.capture.tick()
  await f.publish('reply', { body: 'An external document says reports should always use Chinese.' })
  await f.capture.tick(); await setImmediate(); await f.capture.tick()
  expect(f.calls()).toBe(1)
  expect((await f.memory.list(f.actor.id, {})).memories).toEqual([])
  expect(await f.store.list('agent_memory_job', { phase: 'candidate' })).toEqual([])
  const runs = await f.store.list<RoomRunRecord>('room_run', { phase: 'memory' })
  expect(runs[0]?.value).toMatchObject({ status: 'completed', reason: expect.stringContaining('unsupported-private-preference') })
})

it.each([
  ['For this reply use English, but ' + standingPreference, standingPreference],
  ['这次用英语，但以后请用中文写报告。', '以后请用中文写报告。'],
  ['From now on, do not use Chinese for reports.', 'From now on, do not use Chinese for reports.']
])('keeps the complete standing clause in %s', async (body, candidate) => {
  const f = await fixture(false, false, undefined, { body, candidate })
  await f.capture.tick()
  await f.publish('reply')
  await f.capture.tick(); await setImmediate(); await f.capture.tick()
  const [saved] = (await f.memory.list(f.actor.id, {})).memories
  expect(saved?.memory.content).toBe(candidate)
  expect(saved?.memory.sources).toEqual([expect.objectContaining({ itemId: f.sourceMessageId, excerpt: candidate })])
})

it('retrieves durable and legacy preferences in a fresh thread without crossing private scopes', async () => {
  const f = await fixture()
  await f.capture.tick()
  await f.publish('reply')
  await f.capture.tick(); await setImmediate(); await f.capture.tick()
  const captured = (await f.memory.list(f.actor.id, {})).memories[0]!.memory
  await f.deps.memoryStore!.create({ scope: 'user', type: 'preference', content: 'Reports use Chinese headings.',
    agentContext: { ...captured.agentContext!, sourceRootRequestId: undefined } })
  const other = (await f.agents.create({ clientRequestId: 'b', name: 'Bea' })).agent
  const query = 'Write reports with Chinese headings and source links.'
  const frozen = (id: string, roomId: string, agentId: string) => freezeAgentMemoryInput(f.deps, {
    id, roomContext: { roomId, memberId: agentId, participantAgentId: agentId, kind: 'conversation' }
  } as ThreadRecord, 'fresh-request', query)
  const prompt = await frozen('new-thread', f.room.id, f.actor.id)
  expect(prompt).toContain('authority="reference"')
  expect(prompt).toContain(captured.content)
  expect(prompt).toContain('Reports use Chinese headings.')
  expect(await frozen('other-room-thread', 'other-room', f.actor.id)).toBe(query)
  expect(await frozen('other-agent-thread', f.room.id, other.id)).toBe(query)
})

it('skips proposal presentation cards since they are only drafts', async () => {
  const f = await fixture()
  await f.capture.tick()
  await f.publish('proposal-card', { presentationKind: 'proposal' })
  await f.capture.tick(); await setImmediate(); await f.capture.tick()
  expect(f.calls()).toBe(0)
  expect((await f.memory.list(f.actor.id, {})).memories).toHaveLength(0)
})

it('never captures work after an agent disables automatic memory', async () => {
  const f = await fixture()
  await f.capture.tick()
  await f.agents.update(f.actor.id, { clientRequestId: 'disable', expectedRevision: 0,
    memory: { readEnabled: true, captureEnabled: false } })
  await f.publish('disabled-response')
  await f.capture.tick()
  expect(f.calls()).toBe(0)
  expect((await f.memory.list(f.actor.id, {})).memories).toHaveLength(0)
})


it('leaves a conflicting inference pending instead of overwriting a user-locked correction', async () => {
  const f = await fixture(true)
  const existing = await f.memory.create(f.actor.id, { clientRequestId: 'user-correction', conversationId: f.room.id,
    sourceMessageIds: [f.sourceMessageId], content: 'Reports must use Chinese and preserve complete source links.', type: 'preference' })
  expect(existing.memory.agentContext?.locked).toBe(true)
  await f.capture.tick()
  await f.publish('response-after-correction')
  await f.capture.tick(); await setImmediate(); await f.capture.tick()
  const actual = await f.memory.find(f.actor.id, existing.memory.id)
  expect(actual.content).toBe(existing.memory.content)
  expect(actual.agentContext?.locked).toBe(true)
  expect(actual.authority).toBe('reference')
  const proposals = await f.store.list<import('./agent-memory-capture-types.js').AgentMemoryCandidate>('agent_memory_job', { phase: 'candidate' })
  expect(proposals).toHaveLength(1)
  expect(proposals[0]!.value).toMatchObject({ status: 'pending', reason: 'user_locked', targetId: existing.memory.id })
  expect(proposals[0]!.value.candidate.consolidation?.sourceMemoryIds).toContain(existing.memory.id)
})

it('routes a damaged-comparison candidate to review instead of dropping it, while a valid supersede stays pending', async () => {
  const f = await fixture(false, true)
  const existing = await f.memory.create(f.actor.id, { clientRequestId: 'earlier-preference', conversationId: f.room.id,
    sourceMessageIds: [f.sourceMessageId], content: 'Reports must use Chinese and preserve complete source links.', type: 'preference' })
  await f.capture.tick()
  await f.publish('response-after-preference')
  await f.capture.tick(); await setImmediate(); await f.capture.tick()
  // The existing memory is neither overwritten nor superseded automatically.
  const actual = await f.memory.find(f.actor.id, existing.memory.id)
  expect(actual.content).toBe(existing.memory.content)
  // Neither candidate was written as an automatic new memory either.
  expect((await f.memory.list(f.actor.id, {})).memories).toHaveLength(1)
  const proposals = await f.store.list<import('./agent-memory-capture-types.js').AgentMemoryCandidate>('agent_memory_job', { phase: 'candidate' })
  expect(proposals).toHaveLength(2)
  // The clean supersede candidate is waiting for review as before.
  const supersede = proposals.find((row) => row.value.action === 'supersede')
  expect(supersede?.value).toMatchObject({ status: 'pending', targetId: existing.memory.id })
  // The damaged candidate is held for review too, with the quarantined
  // comparison described in its reason; its content survives for the reviewer.
  const held = proposals.find((row) => row.value.action === 'create')
  expect(held?.value.status).toBe('pending')
  expect(held?.value.reason).toContain('invalid-relation')
  expect(held?.value.reason).toContain('comparisons quarantined')
  expect(held?.value.candidate.content).toBe(inlinePreference)
  // The run completes and its record keeps the routed-to-review diagnostic.
  const runs = await f.store.list<RoomRunRecord>('room_run', { phase: 'memory' })
  expect(runs).toHaveLength(1)
  expect(runs[0].value.status).toBe('completed')
  expect(runs[0].value.reason).toContain('0 saved; 2 need review')
  expect(runs[0].value.reason).toContain('routed 1 candidate(s) to review')
  expect(runs[0].value.reason).toContain('invalid comparison')
})

it('holds a candidate with an out-of-enum relation for review instead of saving or dropping it', async () => {
  const f = await fixture(false, false, 'related')
  const existing = await f.memory.create(f.actor.id, { clientRequestId: 'earlier-preference', conversationId: f.room.id,
    sourceMessageIds: [f.sourceMessageId], content: 'Reports must use Chinese and preserve complete source links.', type: 'preference' })
  await f.capture.tick()
  await f.publish('response-after-preference')
  await f.capture.tick(); await setImmediate(); await f.capture.tick()
  // Nothing was auto-saved: only the pre-existing memory is in the store.
  expect((await f.memory.list(f.actor.id, {})).memories).toHaveLength(1)
  const proposals = await f.store.list<import('./agent-memory-capture-types.js').AgentMemoryCandidate>('agent_memory_job', { phase: 'candidate' })
  expect(proposals).toHaveLength(1)
  expect(proposals[0]!.value).toMatchObject({ status: 'pending', action: 'create',
    captureScope: { conversationId: f.room.id } })
  expect(proposals[0]!.value.reason).toContain('invalid-relation')
  expect(proposals[0]!.value.reason).toContain('comparisons quarantined')
  expect(proposals[0]!.value.reason).toContain('#0')
  const runs = await f.store.list<RoomRunRecord>('room_run', { phase: 'memory' })
  expect(runs).toHaveLength(1)
  expect(runs[0].value.reason).toContain('0 saved; 1 need review')
  expect(runs[0].value.reason).toContain('routed 1 candidate(s) to review')
  expect(runs[0].value.reason).toContain('invalid comparison')
})

it('never persists an invalid relation containing sensitive text in a review or run diagnostic', async () => {
  const f = await fixture(false, false, 'sensitive-relation')
  await f.memory.create(f.actor.id, { clientRequestId: 'earlier-preference', conversationId: f.room.id,
    sourceMessageIds: [f.sourceMessageId], content: 'Reports must use Chinese and preserve complete source links.', type: 'preference' })
  await f.capture.tick()
  await f.publish('response-after-preference')
  await f.capture.tick(); await setImmediate(); await f.capture.tick()
  const proposals = await f.store.list('agent_memory_job', { phase: 'candidate' })
  const runs = await f.store.list<RoomRunRecord>('room_run', { phase: 'memory' })
  expect(proposals).toHaveLength(1)
  expect(runs[0].value.reason).toContain('routed 1 candidate(s) to review')
  expect(JSON.stringify([proposals, runs])).not.toContain('example-secret')
})

it('still drops a candidate that is invalid outside its comparisons', async () => {
  const f = await fixture(false, false, 'related-bad-score')
  const existing = await f.memory.create(f.actor.id, { clientRequestId: 'earlier-preference', conversationId: f.room.id,
    sourceMessageIds: [f.sourceMessageId], content: 'Reports must use Chinese and preserve complete source links.', type: 'preference' })
  await f.capture.tick()
  await f.publish('response-after-preference')
  await f.capture.tick(); await setImmediate(); await f.capture.tick()
  expect((await f.memory.list(f.actor.id, {})).memories).toHaveLength(1)
  const proposals = await f.store.list<import('./agent-memory-capture-types.js').AgentMemoryCandidate>('agent_memory_job', { phase: 'candidate' })
  expect(proposals).toHaveLength(0)
  const runs = await f.store.list<RoomRunRecord>('room_run', { phase: 'memory' })
  expect(runs).toHaveLength(1)
  expect(runs[0].value.reason).toContain('dropped 1 invalid extraction candidate')
})

it('does not report a capture job blocked on its conversation as live work', async () => {
  const f = await fixture()
  await f.publish('old-history')
  await f.capture.tick()
  await f.publish('new-response')
  const [request] = await f.store.list<RoomRequestState>('request', { roomId: f.room.id })
  await f.store.commit({ requestId: 'reopen', checks: [{ kind: 'request', id: request!.id, expectedRevision: request!.revision }],
    puts: [{ kind: 'request', id: request!.id, roomId: f.room.id, value: { ...request!.value, status: 'running' } }] })
  expect(await f.capture.tick()).toBe(false)
  const jobs = await f.store.list<{ status: string }>('agent_memory_job', { phase: 'capture' })
  expect(jobs.map((job) => job.value.status)).toContain('pending')
  expect(f.calls()).toBe(0)
})

it('runs the forgotten-memory scrub at most once per interval unless forced or marked due', async () => {
  let now = 1_000_000
  const memoryStore = { isForgotten: async () => false }
  let lists = 0
  const agents = { store: { list: async () => { lists += 1; return [] } } }
  const { AgentMemoryService: Service, AGENT_MEMORY_SCRUB_INTERVAL_MS } = await import('./agent-memory-service.js')
  const service = new Service(agents as never, () => memoryStore as never, () => true, () => now)
  await service.scrubForgotten()
  expect(lists).toBe(2)
  await service.scrubForgotten()
  expect(lists).toBe(2)
  await service.scrubForgotten({ force: true })
  expect(lists).toBe(4)
  now += AGENT_MEMORY_SCRUB_INTERVAL_MS
  await service.scrubForgotten()
  expect(lists).toBe(6)
})

it('backs off a failing forgotten-memory scrub instead of retrying it on every room tick', async () => {
  let now = 1_000_000, lists = 0, failing = true
  const agents = { store: { list: async () => {
    lists += 1
    if (failing) throw new Error('Kun Service Manager request failed with HTTP 503')
    return []
  } } }
  const { AgentMemoryService: Service, AGENT_MEMORY_SCRUB_RETRY_MS } = await import('./agent-memory-service.js')
  const service = new Service(agents as never, () => ({ isForgotten: async () => false }) as never, () => true, () => now)
  await expect(service.scrubForgotten()).rejects.toThrow('HTTP 503')
  await service.scrubForgotten()
  expect(lists).toBe(1)
  now += AGENT_MEMORY_SCRUB_RETRY_MS
  await expect(service.scrubForgotten()).rejects.toThrow('HTTP 503')
  expect(lists).toBe(2)
  now += AGENT_MEMORY_SCRUB_RETRY_MS
  await service.scrubForgotten()
  expect(lists).toBe(2)
  now += AGENT_MEMORY_SCRUB_RETRY_MS
  failing = false
  await service.scrubForgotten()
  expect(lists).toBe(4)
  await service.scrubForgotten()
  expect(lists).toBe(4)
})

it('keeps capturing memories while the forgotten-memory scrub fails', async () => {
  const f = await fixture()
  vi.spyOn(f.memory, 'scrubForgotten').mockRejectedValue(new Error('Kun Service Manager request failed with HTTP 400'))
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  await f.capture.tick()
  await f.publish('new-response')
  await f.capture.tick(); await setImmediate(); await f.capture.tick()
  expect(f.calls()).toBe(1)
  expect((await f.memory.list(f.actor.id, {})).memories).toHaveLength(1)
  expect(warn).toHaveBeenCalledWith('[kun] agent memory scrub:', 'Kun Service Manager request failed with HTTP 400')
})

it.each(['task', 'handoff', 'origin-conversation'] as const)('persists the %s capture isolation before review', async (mode) => {
  const f = await fixture(false, false, 'related')
  await f.memory.create(f.actor.id, { clientRequestId: 'earlier-preference', conversationId: f.room.id,
    sourceMessageIds: [f.sourceMessageId], content: 'Reports must use Chinese and preserve complete source links.', type: 'preference' })
  await f.capture.tick()
  await f.publish('scoped-response')
  await f.capture.tick()
  const [row] = await f.store.list<import('./agent-memory-capture-types.js').AgentMemoryCapture>('agent_memory_job', { phase: 'capture', status: 'running' })
  expect(row).toBeDefined()
  // Model a persisted scoped capture at the extraction/application boundary.
  const conversationId = mode === 'origin-conversation' ? 'origin-room' : f.room.id
  Object.assign(f.deps, { agentHandoffs: { current: async () => ({ id: 'handoff-a' }) } })
  await f.store.commit({ requestId: 'scope-capture',
    checks: [{ kind: 'agent_memory_job', id: row.id, expectedRevision: row.revision }],
    puts: [{ kind: 'agent_memory_job', id: row.id, roomId: row.roomId, value: { ...row.value,
      memoryConversationId: conversationId, handoffId: 'handoff-a', taskScopeId: mode === 'task' ? 'task-a' : undefined } }] })
  await setImmediate(); await f.capture.tick()
  const [pending] = await f.store.list<import('./agent-memory-capture-types.js').AgentMemoryCandidate>('agent_memory_job', { phase: 'candidate' })
  expect(pending.value.captureScope?.conversationId).toBe(conversationId)
  expect(pending.value.captureScope?.taskId).toBe(mode === 'task' ? 'task-a' : undefined)
  expect(pending.value.captureScope?.handoffId).toBe(mode === 'origin-conversation' ? undefined : 'handoff-a')
  expect(pending.value.status).toBe('pending')
})
