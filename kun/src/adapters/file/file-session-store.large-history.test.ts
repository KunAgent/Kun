import { appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { makeAssistantTextItem, makeToolCallItem, makeUserItem } from '../../domain/item.js'
import { FileSessionStore } from './file-session-store.js'
import { serializeItemRecords, serializeLiveItems } from './file-session-live-items.js'
import * as jsonl from './file-session-jsonl.js'

const threadId = 'thread_long'
const turnId = 'turn_long'
const older = makeUserItem({ threadId, turnId, id: 'older', text: 'prompt' })
const large = makeUserItem({ threadId, turnId, id: 'large', text: '中文🙂'.repeat(30_000) })
const call = makeToolCallItem({
  id: 'tool', threadId, turnId, callId: 'call', toolName: 'read', arguments: { path: '中文.md' }
})

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'kun-long-history-'))
  const store = new FileSessionStore({
    dataDir: root, itemsCacheMaxBytes: 1024, itemHistoryCompactionMinBytes: 1024, compactionDelayMs: 60_000
  })
  const directory = store.threadDir(threadId)
  const path = join(directory, 'messages.jsonl')
  await mkdir(directory, { recursive: true })
  await writeFile(path, serializeItemRecords([older, large, call]))
  return { root, path, store, scan: vi.spyOn(jsonl, 'readLatestItemsFromJsonl') }
}

let current: Awaited<ReturnType<typeof fixture>>
afterEach(async () => {
  vi.restoreAllMocks()
  await current.store.close()
  await rm(current.root, { recursive: true, force: true })
})

it('patches the newest complete record without loading the entire conversation', async () => {
  current = await fixture()
  const { store, scan } = current
  const replay = vi.spyOn(store, 'loadEventsSince')
  const item = makeAssistantTextItem({ threadId, turnId, id: 'other', text: 'live', status: 'running' })
  await writeFile(store.liveItemsPath(threadId), serializeLiveItems([{ item, representedSeq: 1 }]))
  await store.updateItem(threadId, call.id, { summary: 'first update' })
  await store.appendItem(threadId, { ...older, id: 'next' })
  const updated = await store.updateItem(threadId, call.id, { status: 'completed' })
  expect(updated).toMatchObject({
    arguments: { path: '中文.md' }, summary: 'first update', status: 'completed'
  })
  expect(scan).not.toHaveBeenCalled()
  expect(replay).not.toHaveBeenCalled()
  expect((await store.loadItems(threadId)).map(item => item.id)).toEqual(['older', 'large', 'tool', 'next', 'other'])
  expect((await store.loadItems(threadId))[2]).toEqual(updated)
})

it('falls back for records before or across the byte boundary and missing IDs', async () => {
  current = await fixture()
  const { store, scan } = current
  expect(await store.updateItem(threadId, older.id, { status: 'completed' })).toMatchObject({ text: 'prompt' })
  expect(await store.updateItem(threadId, large.id, { status: 'completed' })).toMatchObject({ text: '中文🙂'.repeat(30_000) })
  expect(await store.updateItem(threadId, 'missing', {})).toBeNull()
  expect(scan).toHaveBeenCalledTimes(3)
})

it.each(['running', 'completed'] as const)('preserves live overlay precedence for a %s durable item', async status => {
  current = await fixture()
  const { store, path, scan } = current
  const item = makeAssistantTextItem({ threadId, turnId, id: 'answer', text: 'durable', status })
  await appendFile(path, serializeItemRecords([item]))
  const live = makeAssistantTextItem({ threadId, turnId, id: 'answer', text: 'live', status: 'running' })
  await writeFile(store.liveItemsPath(threadId), serializeLiveItems([{ item: live, representedSeq: 1 }]))
  const updated = await store.updateItem(threadId, item.id, { status: 'completed' })
  expect(scan).not.toHaveBeenCalled()
  expect(updated).toMatchObject({ text: status === 'running' ? 'live' : 'durable' })
  expect((await store.loadItems(threadId)).at(-1)).toEqual(updated)
})

it('defers to existing tail repair when the last version has no newline', async () => {
  current = await fixture()
  const { store, path, scan } = current
  await appendFile(path, JSON.stringify({ ...call, summary: 'last version' }))
  expect(await store.updateItem(threadId, call.id, { status: 'completed' })).toMatchObject({ summary: 'last version' })
  expect(scan).toHaveBeenCalledOnce()
  expect((await readFile(path, 'utf8')).trim().split('\n')).toHaveLength(5)
})

it('shares adjacent reads only, preserves the write boundary, and skips background rescans of clean logs', async () => {
  current = await fixture()
  const { store, scan } = current
  const a = store.loadItems(threadId)
  const b = store.loadItems(threadId)
  const write = store.appendItem(threadId, { ...older, id: 'new' })
  const c = store.loadItems(threadId)
  const d = store.loadItems(threadId)
  const [first, second, , third, fourth] = await Promise.all([a, b, write, c, d])
  expect(first.pop()?.id).toBe(call.id)
  expect(second).toHaveLength(3)
  expect(third.at(-1)?.id).toBe('new')
  expect(fourth).not.toBe(third)
  await store.flushScheduledCompaction(threadId)
  expect(scan).toHaveBeenCalledTimes(2)
  await store.loadItems(threadId)
  expect(scan).toHaveBeenCalledTimes(3)
})

it('releases a rejected shared read and retries the next one', async () => {
  current = await fixture()
  const { store, scan } = current
  scan.mockRejectedValueOnce(new Error('read failed'))
  const results = await Promise.allSettled([store.loadItems(threadId), store.loadItems(threadId)])
  expect(results.map(r => r.status)).toEqual(['rejected', 'rejected'])
  await expect(store.loadItems(threadId)).resolves.toHaveLength(3)
  expect(scan).toHaveBeenCalledTimes(2)
})
