import { appendFile, mkdtemp, readFile, rename, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ThreadRecord } from '../../contracts/threads.js'
import type { Turn } from '../../contracts/turns.js'
import { createThreadRecord } from '../../domain/thread.js'
import { createTurnRecord } from '../../domain/turn.js'
import { scanThreadMetadata } from '../../services/thread-metadata-scan.js'
import { HybridThreadStore } from './hybrid-thread-store.js'

function record(id: string, overrides: Partial<Turn> = {}): ThreadRecord {
  return {
    ...createThreadRecord({ id, title: id, workspace: '/tmp/workspace', model: 'test' }),
    turns: [{
      ...createTurnRecord({ id: 'first', threadId: id, prompt: '', status: 'completed' }),
      ...overrides
    }]
  }
}

function line(thread: ThreadRecord): string {
  return JSON.stringify({ kind: 'thread_metadata', version: 1, timestamp: thread.updatedAt, thread }) + '\n'
}

describe('restart metadata index', () => {
  let root: string
  let store: HybridThreadStore
  const metadata = (id: string) => join(root, 'threads', id, 'metadata.jsonl')
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'kun-restart-index-'))
    store = new HybridThreadStore({ dataDir: root })
    await store.waitForBackfill()
  })
  afterEach(async () => {
    await store.shutdown()
    await rm(root, { recursive: true, force: true })
  })

  it('merges unindexed side threads without rereading indexed history during startup', async () => {
    await store.upsert(record('indexed'))
    await store.upsert({ ...record('side', { status: 'running' }), relation: 'side' })
    await store.shutdown()
    const db = new Database(join(root, 'index.sqlite3'))
    try {
      db.prepare("DELETE FROM threads WHERE id = 'side'").run()
    } finally {
      db.close()
    }
    store = new HybridThreadStore({ dataDir: root })
    const source = store as unknown as {
      filesystemThreadIds(): Promise<string[]>
      readDeltaSummaries(ids: string[]): Promise<unknown>
      listFromFilesystem(): Promise<unknown>
    }
    const enumerate = source.filesystemThreadIds.bind(source)
    let release!: () => void
    const pause = new Promise<void>((resolve) => { release = resolve })
    vi.spyOn(source, 'filesystemThreadIds').mockImplementationOnce(async () => {
      await pause
      return enumerate()
    })
    const delta = vi.spyOn(source, 'readDeltaSummaries')
    const full = vi.spyOn(source, 'listFromFilesystem')
    try {
      const summaries = await store.list({ includeSide: true })
      expect(summaries.map(({ id }) => id).sort()).toEqual(['indexed', 'side'])
      expect(delta).toHaveBeenCalledWith(['side'])
      expect(full).not.toHaveBeenCalled()
      expect(await store.settledRestartThreadIds(['indexed', 'side'])).toEqual([])
    } finally {
      release()
      await store.waitForBackfill()
    }
    const scan = await scanThreadMetadata(store)
    expect(scan.metadata.get('side')?.turns[0]?.status).toBe('running')
  })

  it('skips only proven settled threads and keeps side, scheduled, paused and undelivered work', async () => {
    const pending = [
      { ...record('side', { status: 'running' }), relation: 'side' as const },
      record('scheduled', { status: 'queued', scheduledFor: '2030-01-01T00:00:00Z' }),
      record('pending', { status: 'queued', admissionPending: true }),
      record('failed', { status: 'failed' }),
      record('settlement', { status: 'failed', managerLeaseSettlement: {
        code: 'owner_lease_expired', settledAt: new Date().toISOString(), ownerFlavor: 'production',
        ownerInstanceId: 'old', fencingToken: 1
      } }),
      record('steer', { steeringDeliveries: [{
        operationId: 'op', itemId: 'item', text: 'continue', createdAt: new Date().toISOString(),
        attachmentIds: [], delivered: false, fingerprint: 'test'
      }] }),
      { ...record('paused', { status: 'queued' }), queueControl: {
        reason: 'user_stop' as const, sourceTurnId: 'first', pausedAt: new Date().toISOString()
      } }
    ]
    for (const thread of [...pending, record('quiet')]) await store.upsert(thread)
    const original = await readFile(metadata('quiet'))
    const spy = vi.spyOn(store, 'getMetadata')
    for (let pass = 0; pass < 2; pass++) {
      spy.mockClear()
      const scan = await scanThreadMetadata(store)
      expect(scan.summaries).toHaveLength(pending.length + 1)
      expect(spy.mock.calls.map(([id]) => id).sort()).toEqual(pending.map(t => t.id).sort())
      expect(scan.metadata.get('quiet')).toBeNull()
      for (const thread of pending) expect(scan.metadata.get(thread.id)?.turns[0]?.status).toBe(thread.turns[0]?.status)
    }
    expect(await readFile(metadata('quiet'))).toEqual(original)
    expect((await store.get('quiet'))?.turns[0]?.status).toBe('completed')
  })

  it('persists only stamps, rechecks appends after a crash, and invalidates equal-length replacements', async () => {
    const quiet = record('history')
    await store.upsert(quiet)
    expect(await store.settledRestartThreadIds(['history'])).toEqual(['history'])
    await store.shutdown()
    const db = new Database(join(root, 'index.sqlite3'), { readonly: true })
    try {
      expect(db.prepare('SELECT * FROM thread_restart_settled').all()).toEqual([
        { thread_id: 'history', metadata_stamp: expect.stringMatching(/^1:/) }
      ])
    } finally {
      db.close()
    }
    // A durable append can precede the corresponding SQLite update.
    const path = metadata('history')
    await appendFile(path, line(record('history', { status: 'running' })))
    store = new HybridThreadStore({ dataDir: root })
    await store.waitForBackfill()
    const scan = await scanThreadMetadata(store)
    expect(scan.metadata.get('history')?.turns[0]?.status).toBe('running')
    await store.upsert(quiet)
    expect(await store.settledRestartThreadIds(['history'])).toEqual(['history'])
    const { size, atime, mtime } = await stat(path)
    const replacement = line(record('history', { status: 'queued' }))
    await writeFile(path + '.next', replacement.padStart(size))
    await utimes(path + '.next', atime, mtime)
    await rename(path + '.next', path)
    expect(await store.settledRestartThreadIds(['history'])).toEqual([])
    expect((await scanThreadMetadata(store)).metadata.get('history')?.turns[0]?.status).toBe('queued')
  })

  it('falls back to canonical reads for torn, invalid, oversized, duplicate and legacy metadata', async () => {
    const cases = ['partial', 'bad', 'huge', 'duplicate', 'legacy']
    for (const id of cases) await store.upsert(record(id, { status: 'running' }))
    await appendFile(metadata('partial'), line(record('partial')).trimEnd())
    await appendFile(metadata('bad'), '{invalid}\n')
    await appendFile(metadata('huge'), line(record('huge', { prompt: 'x'.repeat(150_000) })))
    const duplicate = record('duplicate')
    duplicate.turns.push(duplicate.turns[0]!)
    await appendFile(metadata('duplicate'), line(duplicate))
    await writeFile(join(root, 'threads', 'legacy', 'thread.json'), JSON.stringify(record('legacy')))
    await rm(metadata('legacy'))
    expect(await store.settledRestartThreadIds(cases)).toEqual([])
    for (const id of ['partial', 'bad']) {
      expect((await store.getMetadata(id))?.turns[0]?.status).toBe('running')
    }
    expect((await store.getMetadata('legacy'))?.id).toBe('legacy')
  })
})
