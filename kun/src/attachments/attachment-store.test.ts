import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { DEFAULT_KUN_CAPABILITIES_CONFIG } from '../contracts/capabilities.js'
import { FileAttachmentStore } from './attachment-store.js'

const roots: string[] = []
const config = DEFAULT_KUN_CAPABILITIES_CONFIG.attachments

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

async function makeRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'kun-attachment-store-'))
  roots.push(root)
  return root
}

// Minimal valid 24-byte PNG header (1x1 RGBA) for binary round-trip verification.
function samplePng(): Buffer {
  const buf = Buffer.alloc(32)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0)
  buf.writeUInt32BE(13, 8)
  buf.write('IHDR', 12, 'ascii')
  buf.writeUInt32BE(1, 16)
  buf.writeUInt32BE(1, 20)
  buf[24] = 8
  buf[25] = 6
  buf[31] = 0xff
  return buf
}

describe('FileAttachmentStore', () => {
  it('does not flip a permanent attachment to leaseManaged when deduped with a draft leaseId', async () => {
    const rootDir = await makeRoot()
    const store = new FileAttachmentStore({
      rootDir,
      config,
      nowIso: () => '2026-12-08T00:00:00.000Z'
    })
    const payload = Buffer.from('permanent attachment body', 'utf8')
    const permanent = await store.create({
      name: 'permanent.txt',
      mimeType: 'text/plain',
      data: payload
    })
    const deduped = await store.create({
      name: 'draft-copy.txt',
      mimeType: 'text/plain',
      data: payload,
      leaseId: 'draft-lease-0001'
    })
    expect(deduped.id).toBe(permanent.id)

    const stored = JSON.parse(await readFile(join(rootDir, `${permanent.id}.json`), 'utf8'))
    expect(stored.leaseManaged).toBe(false)
    expect(stored.pendingLeases).toEqual([])

    expect(await store.releaseLease(permanent.id, 'draft-lease-0001', false)).toBe(false)
    expect(await store.pruneExpiredLeases(new Set(), '2999-01-01T00:00:00.000Z')).toEqual({
      deleted: 0,
      released: 0
    })
    expect(await store.get(permanent.id)).toMatchObject({ id: permanent.id })
  })

  it('promotes a lease-managed attachment to permanent when deduped without a leaseId', async () => {
    const rootDir = await makeRoot()
    const store = new FileAttachmentStore({
      rootDir,
      config,
      nowIso: () => '2026-12-08T00:00:00.000Z'
    })
    const payload = Buffer.from('draft turned permanent', 'utf8')
    const leased = await store.create({
      name: 'draft.txt',
      mimeType: 'text/plain',
      data: payload,
      leaseId: 'draft-lease-0002'
    })
    await store.create({
      name: 'promoted.txt',
      mimeType: 'text/plain',
      data: payload
    })

    const stored = JSON.parse(await readFile(join(rootDir, `${leased.id}.json`), 'utf8'))
    expect(stored.leaseManaged).toBe(false)
    expect(stored.pendingLeases).toEqual([])

    expect(await store.releaseLease(leased.id, 'draft-lease-0002', false)).toBe(false)
    expect(await store.pruneExpiredLeases(new Set(), '2999-01-01T00:00:00.000Z')).toEqual({
      deleted: 0,
      released: 0
    })
    expect(await store.get(leased.id)).toMatchObject({ id: leased.id })
  })

  it('serializes bindScopes and lease/create mutations across instances sharing rootDir', async () => {
    const rootDir = await makeRoot()
    const storeA = new FileAttachmentStore({ rootDir, config })
    const storeB = new FileAttachmentStore({ rootDir, config })
    const payload = Buffer.from('concurrent content', 'utf8')
    const created = await storeA.create({
      name: 'shared.txt',
      mimeType: 'text/plain',
      data: payload,
      leaseId: 'lease-alpha-0001'
    })

    await Promise.all([
      storeA.bindScopes([created.id], { threadId: 'thr_1' }),
      storeB.create({
        name: 'shared.txt',
        mimeType: 'text/plain',
        data: payload,
        leaseId: 'lease-beta-0002',
        threadId: 'thr_2'
      }),
      storeA.releaseLease(created.id, 'lease-alpha-0001', true)
    ])

    const finalMeta = await storeA.get(created.id)
    expect(finalMeta?.threadIds.sort()).toEqual(['thr_1', 'thr_2'])
  })

  it('writes binary images and metadata atomically with no leftover temp files', async () => {
    const rootDir = await makeRoot()
    const store = new FileAttachmentStore({ rootDir, config })
    const png = samplePng()
    const created = await store.create({
      name: 'pixel.png',
      mimeType: 'image/png',
      data: png
    })
    const resolved = await store.resolveContent(created.id, {})
    expect(resolved.data.equals(png)).toBe(true)
    const files = await readdir(rootDir)
    expect(files.some((entry) => entry.endsWith('.tmp'))).toBe(false)
  })
})
