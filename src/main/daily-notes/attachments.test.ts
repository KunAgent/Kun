import { describe, expect, it } from 'vitest'
import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DAILY_NOTES_CHANNELS as channels } from '../../shared/daily-notes'
import { loadSharp } from '../services/lazy-sharp'
import { registerDailyNoteAttachmentIpc } from './attachment-ipc'
import { DailyNoteAttachmentStore } from './attachments'

async function makeSamplePng(): Promise<Buffer> {
  const sharp = await loadSharp()
  return sharp({
    create: { width: 4, height: 4, channels: 4, background: { r: 35, g: 131, b: 226, alpha: 1 } }
  })
    .png()
    .toBuffer()
}

function toArrayBuffer(bytes: Buffer): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  return copy.buffer
}

describe('DailyNoteAttachmentStore', () => {
  it('stores raster images with WebP previews, full-res data URLs, MIME and SHA-256 while treating SVG as non-raster', async () => {
    const TINY_PNG = await makeSamplePng()
    const dir = await mkdtemp(join(tmpdir(), 'note-att-store-'))
    const store = new DailyNoteAttachmentStore(dir)
    try {
      const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')
      const [pngId, svgId] = await store.add(
        [
          { name: '工单参考图.png', bytes: toArrayBuffer(TINY_PNG) },
          { name: 'vector.svg', bytes: toArrayBuffer(svg) }
        ],
        () => {}
      )

      const pngPreview = await store.read(pngId)
      expect(pngPreview?.name).toBe('工单参考图.png')
      expect(pngPreview?.mimeType).toBe('image/png')
      expect(pngPreview?.size).toBe(TINY_PNG.byteLength)
      expect(pngPreview?.preview).toMatch(/^data:image\/webp;base64,/)

      const pngFull = await store.readFull(pngId)
      expect(pngFull).toEqual({
        name: '工单参考图.png',
        mimeType: 'image/png',
        dataUrl: `data:image/png;base64,${TINY_PNG.toString('base64')}`
      })

      const upload = await store.readForUpload(pngId)
      expect(upload?.attachmentId).toBe(pngId)
      expect(upload?.mimeType).toBe('image/png')
      expect(upload?.sha256).toBe(createHash('sha256').update(TINY_PNG).digest('hex'))
      expect(Buffer.from(upload!.bytes)).toEqual(TINY_PNG)

      const svgPreview = await store.read(svgId)
      expect(svgPreview?.name).toBe('vector.svg')
      expect(svgPreview?.preview).toBeNull()
      expect(await store.readFull(svgId)).toBeNull()
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('verifies SHA-256 on putFromCloud and copies attachments between stores', async () => {
    const TINY_PNG = await makeSamplePng()
    const legacyDir = await mkdtemp(join(tmpdir(), 'note-att-legacy-'))
    const accountDir = await mkdtemp(join(tmpdir(), 'note-att-account-'))
    const legacy = new DailyNoteAttachmentStore(legacyDir)
    const account = new DailyNoteAttachmentStore(accountDir)
    try {
      const id = randomUUID()
      const sha = createHash('sha256').update(TINY_PNG).digest('hex')

      await expect(
        legacy.putFromCloud(
          id,
          { name: 'tampered.png', mimeType: 'image/png', bytes: new Uint8Array(TINY_PNG), sha256: '0'.repeat(64) },
          () => {}
        )
      ).rejects.toThrow('Attachment integrity mismatch')

      await legacy.putFromCloud(
        id,
        { name: 'cloud.png', mimeType: 'image/png', bytes: new Uint8Array(TINY_PNG), sha256: sha },
        () => {}
      )
      // Idempotent second write succeeds without error.
      await legacy.putFromCloud(
        id,
        { name: 'cloud.png', mimeType: 'image/png', bytes: new Uint8Array(TINY_PNG), sha256: sha },
        () => {}
      )

      await legacy.copyTo(account, [id])
      const copied = await account.read(id)
      expect(copied?.name).toBe('cloud.png')
      expect(copied?.preview).toMatch(/^data:image\/webp;base64,/)
      expect((await account.exportFile(id)).bytes).toEqual(TINY_PNG)
    } finally {
      await rm(legacyDir, { recursive: true, force: true })
      await rm(accountDir, { recursive: true, force: true })
    }
  })

  it('hydrates missing local attachments from cloud via IPC read, readFull and saveAs', async () => {
    const TINY_PNG = await makeSamplePng()
    const dir = await mkdtemp(join(tmpdir(), 'note-att-ipc-'))
    const exportDir = await mkdtemp(join(tmpdir(), 'note-att-export-'))
    const store = new DailyNoteAttachmentStore(dir)
    const handlers = new Map<string, (...args: unknown[]) => unknown>()
    const cloudId = randomUUID()
    const sha = createHash('sha256').update(TINY_PNG).digest('hex')
    let fetchCount = 0

    registerDailyNoteAttachmentIpc(
      {
        handle(channel, listener) {
          handlers.set(channel, listener as (...args: unknown[]) => unknown)
        }
      },
      {
        requireSurface: () => {},
        verifyScope: () => {},
        notebook: () => ({ directory: dir }),
        chooseSavePath: async (_event, name) => join(exportDir, name),
        fetchFromCloud: async id => {
          fetchCount++
          if (id !== cloudId) return null
          await store.putFromCloud(
            id,
            { name: 'remote.png', mimeType: 'image/png', bytes: new Uint8Array(TINY_PNG), sha256: sha },
            () => {}
          )
          return store.read(id)
        }
      }
    )

    try {
      const readHandler = handlers.get(channels.attachmentRead)!
      const fullHandler = handlers.get(channels.attachmentReadFull)!
      const saveHandler = handlers.get(channels.attachmentSaveAs)!

      const hydrated = await readHandler({}, 'user:1:account', cloudId)
      expect(fetchCount).toBe(1)
      expect((hydrated as { name: string; preview: string | null }).name).toBe('remote.png')

      // Subsequent readFull hits local disk without re-fetching cloud.
      const full = await fullHandler({}, 'user:1:account', cloudId)
      expect(fetchCount).toBe(1)
      expect((full as { dataUrl: string }).dataUrl).toBe(`data:image/png;base64,${TINY_PNG.toString('base64')}`)

      const saved = await saveHandler({}, 'user:1:account', cloudId)
      expect(saved).toBe(true)
      expect(await readFile(join(exportDir, 'remote.png'))).toEqual(TINY_PNG)

      // Legacy metadata.json without sha256/mimeType still computes upload info cleanly.
      const metaPath = join(dir, 'attachments', cloudId, 'metadata.json')
      await writeFile(metaPath, JSON.stringify({ name: 'remote.png', image: true }))
      const upload = await store.readForUpload(cloudId)
      expect(upload?.sha256).toBe(sha)
      expect(upload?.mimeType).toBe('image/png')
    } finally {
      await rm(dir, { recursive: true, force: true })
      await rm(exportDir, { recursive: true, force: true })
    }
  })
})
