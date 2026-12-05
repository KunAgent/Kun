import { mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { TrajectoryContentStore } from './trajectory-content-store.js'

describe('TrajectoryContentStore', () => {
  it('deduplicates prompt parts, removes credentials and binary bodies, and cascades deletion', async () => {
    const dataDir = await mkdtemp(join(tmpdir(), 'kun-trajectory-content-'))
    const store = new TrajectoryContentStore(dataDir)
    const apiKey = 'sk-private-trajectory-secret'
    const body = JSON.stringify({
      system: 'stable system prompt',
      tools: [{ name: 'read', parameters: { type: 'object' } }],
      messages: [{ role: 'user', content: 'hello' }],
      authorization: apiKey,
      image: `data:image/png;base64,${'A'.repeat(8_192)}`,
      temperature: 0
    })
    try {
      const first = await store.captureRequest({
        threadId: 'thread-a', requestId: 'request-a', bodyText: body, secretValues: [apiKey]
      })
      const second = await store.captureRequest({
        threadId: 'thread-a', requestId: 'request-b', bodyText: body, secretValues: [apiKey]
      })
      expect(first.blobs.map((blob) => blob.blobId)).toEqual(second.blobs.map((blob) => blob.blobId))
      const blobRoot = join(dataDir, 'observability', 'trajectory', 'blobs')
      expect(await readdir(blobRoot)).toHaveLength(first.blobs.length)
      expect((await stat(blobRoot)).mode & 0o777).toBe(0o700)

      const loaded = await store.loadManifestContent('thread-a', 'request-a')
      expect(JSON.stringify(loaded)).not.toContain(apiKey)
      expect(JSON.stringify(loaded)).not.toContain('A'.repeat(4_096))
      expect(JSON.stringify(loaded)).toContain('[REDACTED]')
      expect(JSON.stringify(loaded)).toContain('[BINARY OMITTED]')
      for (const name of await readdir(blobRoot)) {
        expect((await readFile(join(blobRoot, name))).toString('utf8')).not.toContain(apiKey)
      }

      await store.deleteThread('thread-a')
      expect(await readdir(blobRoot)).toEqual([])
    } finally {
      await rm(dataDir, { recursive: true, force: true })
    }
  })

  it('defers and coalesces blob GC on deleteThread while keeping surviving thread blobs', async () => {
    const dataDir = await mkdtemp(join(tmpdir(), 'kun-trajectory-content-defer-'))
    const store = new TrajectoryContentStore(dataDir, { blobGcDelayMs: 60_000 })
    try {
      const onlyA = await store.captureRequest({
        threadId: 'thread-a',
        requestId: 'req-a',
        bodyText: JSON.stringify({ system: 'shared-sys', messages: [{ role: 'user', content: 'only-a' }] }),
        secretValues: []
      })
      const onlyB = await store.captureRequest({
        threadId: 'thread-b',
        requestId: 'req-b',
        bodyText: JSON.stringify({ system: 'shared-sys', messages: [{ role: 'user', content: 'only-b' }] }),
        secretValues: []
      })
      const kept = await store.captureRequest({
        threadId: 'thread-keep',
        requestId: 'req-keep',
        bodyText: JSON.stringify({ system: 'shared-sys', messages: [{ role: 'user', content: 'keep-me' }] }),
        secretValues: []
      })
      const blobRoot = join(dataDir, 'observability', 'trajectory', 'blobs')

      await store.deleteThread('thread-missing', { deferBlobGc: true })
      await store.deleteThread('thread-a', { deferBlobGc: true })
      await store.deleteThread('thread-b', { deferBlobGc: true })

      // Thread manifests vanish immediately while blob GC waits to coalesce.
      expect(await store.loadManifest('thread-a', 'req-a')).toBeNull()
      expect(await store.loadManifest('thread-b', 'req-b')).toBeNull()
      expect(await store.loadManifest('thread-keep', 'req-keep')).not.toBeNull()
      expect((await readdir(blobRoot)).length).toBeGreaterThan(kept.blobs.length)

      await store.flushBlobGc()

      const remaining = (await readdir(blobRoot)).sort()
      const expectedKept = kept.blobs.map((blob) => `${blob.blobId}.br`).sort()
      expect(remaining).toEqual(expectedKept)
      expect(onlyA.blobs.some((blob) => !expectedKept.includes(`${blob.blobId}.br`))).toBe(true)
      expect(onlyB.blobs.some((blob) => !expectedKept.includes(`${blob.blobId}.br`))).toBe(true)
    } finally {
      await store.shutdown()
      await rm(dataDir, { recursive: true, force: true })
    }
  })

  it('preserves in-flight captured blobs during concurrent deferred blob GC', async () => {
    const dataDir = await mkdtemp(join(tmpdir(), 'kun-trajectory-content-pin-'))
    const store = new TrajectoryContentStore(dataDir, { blobGcDelayMs: 60_000 })
    try {
      await store.captureRequest({
        threadId: 'thread-old',
        requestId: 'req-old',
        bodyText: JSON.stringify({ messages: [{ role: 'user', content: 'old' }] }),
        secretValues: []
      })
      const blobRoot = join(dataDir, 'observability', 'trajectory', 'blobs')
      const internal = store as unknown as {
        putBlob: (part: { kind: string; value: unknown }, pinnedIds?: string[]) => Promise<{ blobId: string }>
        unpinBlob: (blobId: string) => void
      }
      const pinnedIds: string[] = []
      const inFlightRef = await internal.putBlob(
        { kind: 'message', value: { role: 'user', content: 'in-flight-blob' } },
        pinnedIds
      )
      await store.deleteThread('thread-old', { deferBlobGc: true })
      await store.flushBlobGc()

      expect(await readdir(blobRoot)).toContain(`${inFlightRef.blobId}.br`)
      for (const id of pinnedIds) internal.unpinBlob(id)
    } finally {
      await store.shutdown()
      await rm(dataDir, { recursive: true, force: true })
    }
  })
})
