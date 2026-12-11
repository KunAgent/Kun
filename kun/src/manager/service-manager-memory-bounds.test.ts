import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createThreadRecord } from '../domain/thread.js'
import { makeAssistantTextItem } from '../domain/item.js'
import { ItemsCache } from '../adapters/file/file-session-items-cache.js'
import { ItemIndexView, ItemIndexViewCache } from '../adapters/file/file-session-item-index-view.js'
import { RevisionConflictError } from './revisioned-document-store.js'
import { ManagerSharedDataStore } from './shared-data-store.js'
import { startServiceManager } from './service-manager-startup.js'

const roots: string[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

describe('service manager phase 0/1 memory bounds', () => {
  it('evicts atomic JSON bodies under the byte cap while keeping monotonic CAS revisions', async () => {
    const root = await mkdtemp(join(tmpdir(), 'kun-atomic-lru-'))
    roots.push(root)
    const store = await ManagerSharedDataStore.create(root, { atomicJsonMaxBytes: 128 })
    try {
      const first = await store.writeAtomicJson({ path: 'a.json', expectedRevision: 0, value: { text: 'a'.repeat(80) } })
      const second = await store.writeAtomicJson({ path: 'b.json', expectedRevision: 0, value: { text: 'b'.repeat(80) } })
      expect(first.revision).toBe(1)
      expect(second.revision).toBe(1)
      expect(store.memoryStats().atomicJson.entries).toBe(1)
      expect(store.memoryStats().atomicJson.bytes).toBeLessThanOrEqual(128)

      // Oversized writes succeed without entering the cache.
      const large = await store.writeAtomicJson({ path: 'big.json', expectedRevision: 0, value: { text: 'x'.repeat(256) } })
      expect(large.revision).toBe(1)
      expect(store.memoryStats().atomicJson.bytes).toBeLessThanOrEqual(128)
      expect((await store.readAtomicJson('big.json')).value).toEqual({ text: 'x'.repeat(256) })

      // Reloading an evicted document preserves its revision and rejects stale CAS writes.
      const reloaded = await store.readAtomicJsonConditional('a.json')
      expect(reloaded.revision).toBe(1)
      const conditional = await store.readAtomicJsonConditional('a.json', reloaded.etag)
      expect(conditional).toEqual({ revision: 1, etag: reloaded.etag, unchanged: true })
      const updated = await store.writeAtomicJson({ path: 'a.json', expectedRevision: 1, value: { text: 'next' } })
      expect(updated.revision).toBe(2)
      store.clearAtomicJsonCache()
      await expect(store.writeAtomicJson({ path: 'a.json', expectedRevision: 1, value: { text: 'stale' } }))
        .rejects.toBeInstanceOf(RevisionConflictError)
      const afterClear = await store.readAtomicJson('a.json')
      expect(afterClear).toEqual({ revision: 2, value: { text: 'next' } })
    } finally {
      await store.close()
    }
  })

  it('keeps the revision and value together across a paused disk read and concurrent write', async () => {
    const root = await mkdtemp(join(tmpdir(), 'kun-atomic-race-'))
    roots.push(root)
    const store = await ManagerSharedDataStore.create(root)
    await store.writeAtomicJson({ path: 'race.json', expectedRevision: 0, value: { old: true } })
    store.clearAtomicJsonCache()
    const internal = store as unknown as { loadAtomicJson(path: string, entry: unknown): Promise<unknown> }
    const original = internal.loadAtomicJson.bind(store)
    let paused!: () => void
    let release!: () => void
    const pausedRead = new Promise<void>((resolve) => { paused = resolve })
    const releaseRead = new Promise<void>((resolve) => { release = resolve })
    const spy = vi.spyOn(internal, 'loadAtomicJson').mockImplementationOnce(async (path, entry) => {
      const value = await original(path, entry)
      paused()
      await releaseRead
      return value
    })
    try {
      const read = store.readAtomicJsonConditional('race.json')
      await pausedRead
      const write = store.writeAtomicJson({ path: 'race.json', expectedRevision: 1, value: { new: true } })
      await new Promise<void>((done) => setImmediate(done))
      expect(spy).toHaveBeenCalledTimes(1)
      release()
      await expect(read).resolves.toMatchObject({ revision: 1, value: { old: true } })
      await expect(write).resolves.toEqual({ revision: 2, value: { new: true } })
      await expect(store.readAtomicJson('race.json')).resolves.toEqual({ revision: 2, value: { new: true } })
    } finally {
      release()
      spy.mockRestore()
      await store.close()
    }
  })

  it('clears thread document mirrors and atomic JSON cache on resetMemory and clearThreadMemory', async () => {
    const root = await mkdtemp(join(tmpdir(), 'kun-manager-reset-'))
    roots.push(root)
    const store = await ManagerSharedDataStore.create(root)
    try {
      const thread = createThreadRecord({ id: 'thread_mem', title: 'mem', workspace: '/tmp', model: 'test' })
      await store.executeThread('upsert', { thread })
      await store.executeSession('appendItem', {
        threadId: thread.id,
        item: makeAssistantTextItem({ id: 'item_1', threadId: thread.id, turnId: 'turn_1', text: 'hello', status: 'completed' })
      })
      await store.executeThread('get', { threadId: thread.id })
      await store.executeSession('loadItems', { threadId: thread.id })
      await store.writeAtomicJson({ path: 'config.json', expectedRevision: 0, value: { ok: true } })

      expect(store.memoryStats().sessionItems.entries).toBe(1)
      expect(store.memoryStats().threadRecords.entries).toBe(1)
      expect(store.memoryStats().threadItemsMirrors.entries).toBe(1)
      expect(store.memoryStats().atomicJson.entries).toBe(1)

      await store.executeSession('clearThreadMemory', { threadId: thread.id })
      expect(store.memoryStats().sessionItems.entries).toBe(0)
      expect(store.memoryStats().threadRecords.entries).toBe(0)
      expect(store.memoryStats().threadItemsMirrors.entries).toBe(0)
      expect(store.memoryStats().atomicJson.entries).toBe(1)

      await store.executeThread('get', { threadId: thread.id })
      await store.executeSession('loadItems', { threadId: thread.id })
      await store.executeSession('resetMemory', {})
      expect(store.memoryStats().sessionItems.entries).toBe(0)
      expect(store.memoryStats().threadRecords.entries).toBe(0)
      expect(store.memoryStats().threadMetadataMirrors.entries).toBe(0)
      expect(store.memoryStats().threadItemsMirrors.entries).toBe(0)
      expect(store.memoryStats().atomicJson.entries).toBe(0)
      // Reclaim/reset must never lazily materialize rooms.sqlite when unused.
      expect(existsSync(join(root, 'rooms', 'rooms.sqlite'))).toBe(false)
    } finally {
      await store.close()
    }
  })

  it('reports memory and cache stats on /v1/manager/status and reclaims caches above the soft watermark', async () => {
    const root = await mkdtemp(join(tmpdir(), 'kun-manager-status-mem-'))
    roots.push(root)
    let fakeRss = 100 * 1024 * 1024
    const dataDir = join(root, 'data')
    const sharedData = await ManagerSharedDataStore.create(dataDir)
    const handle = await startServiceManager({
      controlDir: join(root, 'control'),
      dataDir,
      settingsPath: join(root, 'settings.json'),
      managerToken: 'secret-token',
      instanceId: 'mgr-mem-1',
      startedAt: new Date().toISOString(),
      sharedData,
      memorySweep: {
        intervalMs: 25,
        idleTtlMs: 60_000,
        softReclaimRssBytes: 256 * 1024 * 1024,
        readRssBytes: () => fakeRss
      }
    })
    try {
      await sharedData.writeAtomicJson({ path: 'doc.json', expectedRevision: 0, value: { hello: 'world' } })
      const fetchStatus = async () => {
        const response = await fetch(`${handle.discovery.baseUrl}/v1/manager/status`, {
          headers: { authorization: 'Bearer secret-token' }
        })
        expect(response.status).toBe(200)
        return response.json() as Promise<{
          memory: {
            rssBytes: number
            heapUsedBytes: number
            mutationReplay: { entries: number; bytes: number; maxBytes: number }
            caches: {
              sessionItems: { entries: number; bytes: number; maxBytes: number }
              itemIndexViews: { entries: number; bytes: number; maxBytes: number }
              atomicJson: { entries: number; bytes: number; maxBytes: number }
            }
          }
        }>
      }
      const before = await fetchStatus()
      expect(before.memory.rssBytes).toBeGreaterThan(0)
      expect(before.memory.heapUsedBytes).toBeGreaterThan(0)
      expect(before.memory.mutationReplay.maxBytes).toBe(4 * 1024 * 1024)
      expect(before.memory.caches.sessionItems.maxBytes).toBe(16 * 1024 * 1024)
      expect(before.memory.caches.itemIndexViews.maxBytes).toBe(16 * 1024 * 1024)
      expect(before.memory.caches.atomicJson.entries).toBe(1)

      fakeRss = 512 * 1024 * 1024
      await new Promise((resolve) => setTimeout(resolve, 100))
      const after = await fetchStatus()
      expect(after.memory.caches.atomicJson.entries).toBe(0)
      expect(existsSync(join(dataDir, 'rooms', 'rooms.sqlite'))).toBe(false)
    } finally {
      await handle.close()
    }
  })

  it('evicts idle entries from ItemsCache and ItemIndexViewCache', () => {
    let now = 5_000
    const itemsCache = new ItemsCache(4, 1024 * 1024, () => now)
    itemsCache.set('t1', [makeAssistantTextItem({ id: 'i1', threadId: 't1', turnId: 'turn_1', text: 'hi', status: 'completed' })])
    now = 10_000
    itemsCache.evictIdle(10_000)
    expect(itemsCache.stats().entries).toBe(1)
    now = 15_000
    itemsCache.evictIdle(10_000)
    expect(itemsCache.stats().entries).toBe(0)

    const viewCache = new ItemIndexViewCache(4, 1024 * 1024, () => now)
    const view = new ItemIndexView()
    view.applyRow({ itemId: 'i1', turnId: 'turn_1', kind: 'assistant_text', isPublic: true, baseline: true, offset: 0, recordBytes: 10 })
    viewCache.publish('/tmp/messages.jsonl', { size: 10, mtimeMs: 1, dev: 1, ino: 1 }, view)
    expect(viewCache.stats().entries).toBe(1)
    now = 25_000
    viewCache.evictIdle(10_000)
    expect(viewCache.stats().entries).toBe(0)
  })
})
