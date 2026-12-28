import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { copyFile, mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { FileSessionStore } from '../../kun/src/adapters/file/file-session-store.ts'
import { readSessionSnapshot } from '../../kun/src/adapters/file/session-snapshot.ts'
import { HybridThreadDocumentRepository } from '../../kun/src/adapters/hybrid/hybrid-thread-documents.ts'
import { stripThreadItemBodies } from '../../kun/src/adapters/hybrid/hybrid-thread-projection.ts'
import { FileThreadStore } from '../../kun/src/adapters/file/file-thread-store.ts'
import { makeUserItem, makeAssistantTextItem } from '../../kun/src/domain/item.ts'
import { createThreadRecord } from '../../kun/src/domain/thread.ts'
import { createAgentSession } from '../../kun/src/domain/session.ts'
import { TurnSchema } from '../../kun/src/contracts/turns.ts'
import { ThreadSchema } from '../../kun/src/contracts/threads.ts'
import { TurnItem } from '../../kun/src/contracts/items.ts'
import { RuntimeEvent } from '../../kun/src/contracts/events.ts'
import { isQueueExecutionBlocked, threadStatusForRecord } from '../../kun/src/domain/queue-execution-state.ts'

import { FileAttachmentStore } from '../../kun/src/attachments/attachment-store.ts'
import { FileArtifactStore } from '../../kun/src/artifacts/artifact-store.ts'
import { DEFAULT_KUN_CAPABILITIES_CONFIG } from '../../kun/src/contracts/capabilities.ts'
import { ThreadSnapshotStore } from '../../kun/src/services/thread-snapshot-store.ts'
import { assertLegacyIndex } from '../../kun/src/shared/native-store-boundary.ts'
import { exportHistory } from './storage-history.mjs'
import { exportManager } from './storage-manager.mjs'
import { exportMemory } from './storage-memory.mjs'
import { exportDomains } from './storage-domains.mjs'

const temp = await mkdtemp(join(tmpdir(), '离线 演练-'))
const dataDir = join(temp, 'source')
const dir = join(dataDir, 'threads/history')
const createdAt = '2025-01-02T03:04:05.000Z'
const threads = new FileThreadStore({ dataDir })
const base = id => createThreadRecord({ id, workspace: temp, model: 'example', title: '离线', createdAt })
const threadId = 'history', turnId = 'one'
const scope = { threadId, turnId, createdAt }
const turn = TurnSchema.parse({ id: turnId, threadId, status: 'completed', createdAt, prompt: '你好' })
const history = await exportHistory(dataDir, temp, createdAt)
await threads.upsert({ ...base(threadId), historyRefId: history.id, turns: [turn] })
await threads.upsert(base('empty'))
// Hybrid metadata must win over a stale thread.json, including settings present
// only before compaction. Session history includes records never exposed by Thread.
await threads.upsert({ ...base('hybrid'), title: 'obsolete' })
await exportDomains(dataDir, temp)
const memory = await exportMemory(dataDir)
const nowIso = () => createdAt
const attachments = new FileAttachmentStore({ rootDir: join(dataDir, 'attachments'),
  config: DEFAULT_KUN_CAPABILITIES_CONFIG.attachments, nowIso })
const att = await attachments.create({ name: '文档.txt', threadId: 'hybrid', mimeType: 'text/plain',
  data: Buffer.from('测试内容\n') })
const artifacts = new FileArtifactStore(join(dataDir, 'artifacts'), nowIso)
const { meta: art } = await artifacts.put({ content: 'result\n', linkedOwners: ['fixture'] })
const hybridTurn = { ...turn, threadId: 'hybrid' }
const hybrid = { ...base('hybrid'), turns: [hybridTurn] }
const historical = { ...hybrid, turns: [{ ...hybridTurn, attachmentIds: [att.id], model: 'prior-model',
  sandboxMode: 'read-only', approvalPolicy: 'on-request' }] }
await writeFile(join(dataDir, 'threads/hybrid/metadata.jsonl'), [historical, { ...hybrid, revision: 1 }]
  .map(t => JSON.stringify({ kind: 'thread_metadata', version: 1, timestamp: createdAt,
    thread: stripThreadItemBodies(ThreadSchema.parse(t)) }) + '\n').join(''), { flag: 'wx' })
const store = new FileSessionStore({ dataDir })
const user = { ...makeUserItem({ ...scope, id: 'u', text: turn.prompt }), historyRefId: history.id }
const assistant = (id, text, status = 'running') => makeAssistantTextItem({ ...scope, id, text, status })
const usage = { promptTokens: 4, completionTokens: 7, totalTokens: 11, cacheHitRate: null, turns: 1 }
const events = [
  { kind: 'item_created', itemId: user.id, item: user },
  { kind: 'assistant_text_delta', itemId: 'b', item: assistant('b', '🚀中'), deltaOffset: 0 },
  { kind: 'assistant_text_delta', itemId: 'b', item: assistant('b', '中文'), deltaOffset: 2 },
  { kind: 'assistant_text_delta', itemId: 'b', item: assistant('b', '🚀中文好') },
  { kind: 'usage', usage, usageCheckpoint: { id: 'response', mode: 'response-snapshot', counters: usage } }
].map((event, i) => RuntimeEvent.parse({ threadId, turnId, seq: i + 1, timestamp: createdAt, ...event }))
try {
  await store.rewriteItems('hybrid', [
    TurnItem.parse({ ...scope, threadId: 'hybrid', id: 'private', role: 'system', kind: 'goal_context',
      status: 'completed', text: 'fixture-private' }),
    makeUserItem({ ...scope, id: 'u', text: turn.prompt, threadId: 'hybrid', attachmentIds: [att.id] }),
    TurnItem.parse({ ...scope, threadId: 'hybrid', id: 'result', kind: 'tool_result', role: 'tool',
      toolName: 'offline', toolKind: 'tool_call', callId: 'call', status: 'completed',
      output: { artifactId: art.id } }), { ...assistant('a', 'ok', 'completed'), threadId: 'hybrid' }
  ])
  await store.rewriteItems(threadId, [user, assistant('a', 'pre')])
  await store.appendItem(threadId, assistant('a', 'done', 'completed'))
  await store.checkpointLiveItem(threadId, assistant('b', '🚀中'), 2)
  for (const event of events) await store.appendEvent(threadId, event)
  await store.appendEvent(threadId, { kind: 'cursor_checkpoint', seq: 41, threadId, turnId, timestamp: createdAt })
  await store.upsertSession({ ...createAgentSession({ threadId, turnId, startedAt: createdAt }),
    historyRefId: history.id, workspace: temp, closed: true, items: [user], events: events.slice(0, 1) })
} finally { await store.close() }
const cold = new FileSessionStore({ dataDir })
const snapshots = new ThreadSnapshotStore({ dataDir, nowIso })
const manifest = await snapshots.capture({ threadId: 'hybrid', reason: 'manual', threadRevision: 1,
  itemRevision: 0, eventHighWaterSeq: 0 })
assert.equal(await snapshots.verify('hybrid', manifest.snapshotId), true)
await writeFile(join(temp, 'ids.json'), JSON.stringify({ snapshot: manifest.snapshotId, attachment: att.id, artifact: art.id }), { flag: 'wx' })
const expected = { manifest, attachment: att, artifact: art, manager: await exportManager(dataDir, createdAt) }
try {
  expected.hybrid = await new HybridThreadDocumentRepository(dataDir).readThread('hybrid')
  expected.hybridItems = await cold.loadItems('hybrid')
  assert.equal(expected.hybrid.turns[0].sandboxMode, 'read-only')
  assert.equal(expected.hybrid.turns[0].model, 'prior-model')
  assert.equal(expected.hybrid.turns[0].prompt, turn.prompt)
  assert.deepEqual(expected.hybrid.turns[0].attachmentIds, [att.id])
  assert.equal(expected.hybrid.turns[0].items.length, 3)
  assert.equal(expected.hybridItems.length, 4)
  expected.highestSeq = await cold.highestSeq(threadId)
  expected.thread = await threads.get(threadId)
  expected.turns = expected.thread.turns
  expected.generation = await cold.itemHistoryVersion(threadId)
  expected.session = await readSessionSnapshot(dir)
  expected.items = await cold.loadItems(threadId)
  expected.events = await cold.loadEventsSince(threadId, 0)
  expected.usage = expected.events.filter(e => e.kind === 'usage')
} finally { await cold.close() }
assert.deepEqual(expected.items.map(i => i.text), ['你好', 'done', '🚀中文好'])
assert.equal(expected.events.length, 5)
assert.equal(expected.highestSeq, 41)
const queued = TurnSchema.parse({ threadId: 'empty', id: 'reply', prompt: 'hello', createdAt,
  status: 'queued', clientRequestId: 'request-0' })
const target = { threadId: 'empty', turnId: 'reply', createdAt }
const answer = makeAssistantTextItem({ ...target, id: 'out', status: 'completed', text: 'ok' })
await writeFile(join(temp, 'input.json'), JSON.stringify([
  { Enqueue: { turn: queued, item: makeUserItem({ ...target, id: 'in', text: queued.prompt }) } },
  { Promote: { turn: 'reply', revision: 1 } },
  { Checkpoint: { item: { ...answer, text: 'o', status: 'running' } } },
  { Usage: { event: { ...events.at(-1), threadId: 'empty', turnId: 'reply' } } },
  { Finish: { turn: 'reply', status: 'completed', item: answer } }
]), { flag: 'wx' })
const snapshot = async () => Promise.all((await readdir(dataDir, { recursive: true, withFileTypes: true }))
  .filter(e => e.isFile()).map(async e => [join(e.parentPath, e.name), await readFile(join(e.parentPath, e.name), 'hex')]))
const before = await snapshot()
const { read, written, report, archive, historyArchive, manager } = JSON.parse(execFileSync(process.argv[2], [temp], { encoding: 'utf8', timeout: 30_000 }))
assert.deepEqual(await snapshot(), before)
// Test the real writer/reader boundary, not merely a hand-built header.
const stage = join(temp, 'stage')
assert.equal(await readFile(join(stage, '.kun-native-store'), 'utf8'), report.id)
assert.throws(() => new FileThreadStore({ dataDir: stage }), /native storage/i)
const renamed = join(temp, 'renamed.sqlite3')
await copyFile(join(stage, 'core.sqlite3'), renamed)
assert.throws(() => assertLegacyIndex(temp, renamed), /native storage/i)
assert.equal(read.thread.historyRefId, history.id)
assert.equal(read.session.historyRefId, history.id)
assert.equal(read.items[0].historyRefId, history.id)
assert.deepEqual(report.history, { references: 2, completed: 1, pending: 1, deleted: 1, branches: 1 })
await history.checkRestore(historyArchive, join(temp, 'restored-history'))
assert.deepEqual(report.memory, memory.report)
await memory.checkRestore(archive, join(temp, 'restored-memory'))
assert.equal(report.domains, 4)
assert.equal(report.snapshots, 1)
assert.equal(report.blobs, 2)
assert.equal(report.blob_references, 2)
for (const file of ['rooms.sqlite', 'todos.sqlite', 'sync.sqlite', 'memory-index.sqlite']) {
  assert.deepEqual(await readFile(join(temp, 'stage/domains', file)), await readFile(join(dataDir, 'domains', file)))
}
assert.deepEqual(read, JSON.parse(JSON.stringify(expected)))
// Different initial floors catch accidental mixing of lease domains.
assert.deepEqual(manager, { version: 5, threadTokens: [3, 4], resourceTokens: [4, 5],
  powerReceipts: [0, 1, 0, 0, 1], staleRenewalsRejected: 2 })
const thread = ThreadSchema.parse(written.thread)
assert.equal(thread.turns.length, 1)
assert.equal(thread.turns[0].status, 'completed')
assert.equal(thread.status, threadStatusForRecord(thread))
assert.equal(isQueueExecutionBlocked(thread), false)
assert.deepEqual(written.items.map(i => TurnItem.parse(i).text), ['hello', 'ok'])
assert.deepEqual(written.events.map(e => RuntimeEvent.parse(e).kind),
  ['turn_started', 'item_created', 'item_updated', 'usage', 'item_completed', 'turn_completed'])
console.log(JSON.stringify({ manager, matched: Object.keys(read), sourceFilesUnchanged: before.length,
  history: report.history, historyRestored: true, memory: report.memory, memoryRestored: true, domainCopies: report.domains, checkedEvents: written.events.length, checkedItems: written.items.length }))
