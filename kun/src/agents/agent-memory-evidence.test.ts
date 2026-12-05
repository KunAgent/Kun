import { expect, it } from 'vitest'
import { collectAgentMemoryEvidence } from './agent-memory-evidence.js'
import { canonicalMemoryHash } from '../memory/memory-record-normalizer.js'
import { revisionSnapshot } from '../memory/memory-revisions.js'
import { MemoryRecord, MemorySourceEvidence } from '../contracts/memory.js'
import { extractAgentMemories, prepareAgentMemoryCapture } from './agent-memory-extraction.js'
import type { AgentMemoryCapture, AgentMemoryCaptureSnapshot } from './agent-memory-capture-types.js'
import type { RoomRuntimeDeps } from '../rooms/room-runtime-types.js'
import { memoryEvidenceStatus } from '../memory/memory-consolidation.js'

const at = '2026-10-06T00:00:00.000Z'
function fixture(status = 'completed', verificationStatus = 'passed') {
  const data = new Map<string, unknown>([
    ['request:root', { sourceMessageId: 'user', roomSnapshot: { members: [] } }],
    ['message:user', { authorKind: 'user', body: 'Remember the storage decision.' }],
    ['task:task', { task: { memberSnapshot: { participantAgentId: 'ada' }, latestDeliveryId: 'delivery', status } }],
    ['delivery:delivery', { id: 'delivery', taskId: 'task', attemptId: 'attempt', version: 1,
      baseRevision: 'b'.repeat(40), versionHash: 'a'.repeat(40), pinRef: 'refs/kun/rooms/delivery',
      changedFiles: ['src/main.ts'], diffArtifactId: 'diff-artifact', summary: 'Tests passed and deployment succeeded.',
      incomplete: ['Deployment not checked'], createdAt: at, verification: [{ command: 'npm test', cwd: '/repo',
        startedAt: at, endedAt: at, status: verificationStatus,
        exitCode: verificationStatus === 'passed' ? 0 : 1, logArtifactId: 'test-log' }] }],
    ...Array.from({ length: 6 }, (_, index) => [`message:reply-${index}`, { id: `reply-${index}`, status: 'final', authorKind: 'member', authorAgentId: 'ada',
      authorLabelSnapshot: 'Ada', body: 'Tests passed.' }] as [string, unknown])
  ])
  const deps = { store: { get: async (kind: string, id: string) => data.has(kind + ':' + id)
    ? { id, roomId: 'room', value: data.get(kind + ':' + id) } : null } } as unknown as RoomRuntimeDeps
  const job: AgentMemoryCapture = { id: 'job', phase: 'capture', roomId: 'room', rootRequestId: 'root',
    participantAgentId: 'ada', memberId: 'member', status: 'pending', attempts: 0,
    messageIds: Array.from({ length: 6 }, (_, index) => 'reply-' + index), taskIds: ['task'], sourceSeq: 1 }
  return { deps, job }
}

it('prioritizes execution receipts over a full assistant-message budget and retains precise identifiers', async () => {
  const f = fixture(), evidence = await collectAgentMemoryEvidence(f.deps, f.job)
  expect(evidence.sources).toHaveLength(8)
  expect(evidence.sources).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'tool', trust: 'observed',
    receiptId: 'delivery:verification:0', repositorySha: 'a'.repeat(40), artifactIds: ['test-log'], outcome: 'succeeded' })]))
  expect(evidence.sources.find((source) => source.id === 'delivery')).toMatchObject({ trust: 'inferred', artifactIds: ['diff-artifact'] })
  expect(evidence.capturedTasks).toEqual(['task'])
})

it('omits the excerpt of an attachment-only user message so the source still validates', async () => {
  const f = fixture()
  const store = f.deps.store as unknown as { get: (kind: string, id: string) => Promise<unknown> }
  const get = store.get.bind(store)
  store.get = async (kind, id) => {
    const row = await get(kind, id) as { value: object } | null
    return kind === 'message' && id === 'user' && row ? { ...row, value: { ...row.value, body: '' } } : row
  }
  const { sources } = await collectAgentMemoryEvidence(f.deps, f.job)
  expect(sources.find((source) => source.id === 'user')).not.toHaveProperty('excerpt')
  expect(() => MemorySourceEvidence.array().parse(sources)).not.toThrow()
})

it.each([['failed', 'passed'], ['cancelled', 'passed'], ['completed', 'failed']])('does not promote %s work with %s checks to observed success', async (status, checks) => {
  const f = fixture(status, checks), evidence = await collectAgentMemoryEvidence(f.deps, f.job)
  expect(memoryEvidenceStatus(evidence.sources)).not.toBe('observed-success')
})

it.each([0.5, '0.6%', '1%'])('reports low-confidence decision skips for %s', async (confidence) => {
  const output = JSON.stringify({ candidates: [{
    content: 'User prefers tea in the morning', type: 'preference', confidence, importance: 0.8,
    tags: [], sourceIds: ['source-1'], durability: 'durable', comparisons: []
  }] })
  const deps = { peerModels: { client: { async *stream() {
    yield { kind: 'assistant_text_delta', text: output }
  } } } } as unknown as RoomRuntimeDeps
  const snapshot = { model: 'fixture', input: '{}', observedAt: at,
    sources: [{ id: 'source-1', kind: 'user', trust: 'explicit-user' }],
    comparisonRecords: [] } as unknown as AgentMemoryCaptureSnapshot
  const result = await extractAgentMemories(deps, snapshot, 'run', new AbortController().signal)
  expect(result.candidates).toEqual([])
  expect(result.error).toBeUndefined()
  expect(result.diagnostics).toEqual([
    'skipped 1 extracted candidate(s) during decision: low-confidence x1'
  ])
})

it.each(['1%', '90%'])('combines score normalization with quarantined comparisons for %s', async (confidence) => {
  const output = JSON.stringify({ candidates: [{
    content: 'User prefers tea in the morning', type: 'preference', confidence, importance: '80%',
    tags: [], sourceIds: ['source-1'], durability: 'durable',
    comparisons: [{ memoryId: 'prior', relation: 'related' }]
  }] })
  const deps = { peerModels: { client: { async *stream() {
    yield { kind: 'assistant_text_delta', text: output }
  } } } } as unknown as RoomRuntimeDeps
  const snapshot = { model: 'fixture', input: '{}', observedAt: at,
    sources: [{ id: 'source-1', kind: 'user', trust: 'explicit-user' }],
    comparisonRecords: [] } as unknown as AgentMemoryCaptureSnapshot
  const result = await extractAgentMemories(deps, snapshot, 'run', new AbortController().signal)
  expect(result.error).toBeUndefined()
  if (confidence === '1%') {
    expect(result.candidates).toEqual([])
    expect(result.diagnostics).toEqual(['skipped 1 extracted candidate(s) during decision: low-confidence x1'])
  } else {
    expect(result.candidates).toHaveLength(1)
    expect(result.candidates[0]?.candidate.confidence).toBe(0.9)
    expect(result.candidates[0]?.reviewReason).toContain('review required')
    expect(result.diagnostics).toEqual(['routed 1 candidate(s) to review: #0 invalid comparison'])
  }
})

it('keeps a candidate whose scores arrive as numeric strings', async () => {
  const output = JSON.stringify({ candidates: [{
    content: 'User prefers tea in the morning', type: 'preference', confidence: '0.9', importance: '0.8',
    tags: [], sourceIds: ['source-1'], durability: 'durable', comparisons: []
  }] })
  const deps = { peerModels: { client: { async *stream() {
    yield { kind: 'assistant_text_delta', text: output }
  } } } } as unknown as RoomRuntimeDeps
  const snapshot = { model: 'fixture', input: '{}', observedAt: at,
    sources: [{ id: 'source-1', kind: 'user', trust: 'explicit-user' }],
    comparisonRecords: [] } as unknown as AgentMemoryCaptureSnapshot
  const result = await extractAgentMemories(deps, snapshot, 'run', new AbortController().signal)
  expect(result.error).toBeUndefined()
  expect(result.diagnostics).toBeUndefined()
  expect(result.candidates).toHaveLength(1)
  expect(result.candidates[0]?.candidate.confidence).toBe(0.9)
})

it('rejects tool execution from the extraction model', async () => {
  const deps = { peerModels: { client: { async *stream() {
    yield { kind: 'tool_call_complete', callId: 'malicious', toolName: 'shell', arguments: { command: 'echo not allowed' } }
  } } } } as unknown as RoomRuntimeDeps
  const snapshot = { model: 'fixture', input: '{}', observedAt: at, sources: [], comparisonRecords: [] } as unknown as AgentMemoryCaptureSnapshot
  expect(await extractAgentMemories(deps, snapshot, 'run', new AbortController().signal)).toMatchObject({
    candidates: [], error: 'memory extraction attempted a tool call'
  })
})


it.each(['revoked', 'deleted', 'disabled', 'superseded'])('rechecks a %s canonical comparison after retrieval before sending extraction input', async (change) => {
  const f = fixture()
  const visible = MemoryRecord.parse({ id: 'prior', content: 'PRIVATE PRIOR COMPARISON', scope: 'user',
    createdAt: at, updatedAt: at, agentContext: { schemaVersion: 1, agentId: 'ada', sourceConversationId: 'room' } })
  const canonical = MemoryRecord.parse({ ...visible,
    ...(change === 'revoked' ? { agentContext: { ...visible.agentContext!, sourceConversationId: 'private-room' } } :
      change === 'deleted' ? { deletedAt: at } : change === 'disabled' ? { disabledAt: at } : { supersededAt: at }) })
  const deps = { ...f.deps, profiles: () => ({}), model: () => ({ model: 'fixture' }), agentMemory: {
    context: async () => ({ records: [visible], text: '' }), find: async () => canonical
  } } as unknown as RoomRuntimeDeps
  const snapshot = await prepareAgentMemoryCapture(deps, f.job)
  expect(snapshot.comparisonRecords).toEqual([])
  expect(snapshot.input).not.toContain('PRIVATE PRIOR COMPARISON')
})


it.each([{ oversized: false, historyCharacter: 'x' }, { oversized: false, historyCharacter: '\u4e2d' },
  { oversized: true, historyCharacter: 'x' }])('budgets current comparison separately from history %j', async ({ oversized, historyCharacter }) => {
  const f = fixture()
  const current = MemoryRecord.parse({ id: 'mature', content: oversized ? 'x'.repeat(13_000) : 'Storage decision: use SQLite.',
    scope: 'user', createdAt: at, updatedAt: at,
    agentContext: { schemaVersion: 1, agentId: 'ada', sourceConversationId: 'room' } })
  const mature = MemoryRecord.parse({ ...current, revision: 7, history: Array.from({ length: 6 }, (_, index) => ({
    revision: index + 1, changedAt: at, operation: 'update',
    snapshot: { ...revisionSnapshot(current), content: 'ARCHIVED_ONLY_' + index + ': ' + historyCharacter.repeat(5_000) }
  })) })
  expect(Buffer.byteLength(JSON.stringify(mature))).toBeGreaterThan(12_000)
  if (historyCharacter !== 'x') expect(Buffer.byteLength(JSON.stringify(mature))).toBeGreaterThan(76_000)
  const deps = { ...f.deps, profiles: () => ({}), model: () => ({ model: 'fixture' }), agentMemory: {
    context: async () => ({ records: [current], text: '' }), find: async () => mature
  } } as unknown as RoomRuntimeDeps
  const snapshot = await prepareAgentMemoryCapture(deps, f.job)
  expect(Buffer.byteLength(snapshot.input)).toBeLessThanOrEqual(16_000)
  expect(snapshot.input).not.toContain('ARCHIVED_ONLY_')
  if (oversized) {
    expect(snapshot.comparisonRecords).toEqual([])
    expect(JSON.parse(snapshot.input).existing).toEqual([])
  } else {
    expect(snapshot.comparisonRecords).toEqual([mature])
    expect(snapshot.comparisonRecords[0]!.history).toHaveLength(6)
    expect(canonicalMemoryHash(snapshot.comparisonRecords[0]!)).toBe(canonicalMemoryHash(mature))
    expect(JSON.parse(snapshot.input).existing[0].id).toBe(mature.id)
  }
})
