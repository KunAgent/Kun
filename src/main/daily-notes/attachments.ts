import { constants } from 'node:fs'
import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, open, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { extname, join } from 'node:path'
import { DAILY_NOTE_ATTACHMENT_ID } from '../../../kun/src/contracts/daily-notes-attachments'
import {
  MAX_DAILY_NOTE_ATTACHMENT_BATCH_BYTES,
  MAX_DAILY_NOTE_ATTACHMENT_BYTES,
  MAX_DAILY_NOTE_ATTACHMENT_FILES,
  MAX_DAILY_NOTE_ATTACHMENT_NAME,
  type DailyNoteAttachment,
  type DailyNoteAttachmentFull,
  type DailyNoteAttachmentInput
} from '../../shared/daily-notes-attachments'
import { loadSharp } from '../services/lazy-sharp'

const METADATA_LIMIT = 4096
const PREVIEW_LIMIT = 256 * 1024
const READ_FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)
const EXTENSION_MIME: Record<string, string> = {
  '.pdf': 'application/pdf',
  '.txt': 'text/plain',
  '.md': 'text/markdown',
  '.json': 'application/json',
  '.csv': 'text/csv',
  '.zip': 'application/zip'
}

export type DailyNoteUploadAttachment = {
  attachmentId: string
  name: string
  mimeType: string
  size: number
  sha256: string
  bytes: Uint8Array
}

export type DailyNoteCloudAttachmentData = {
  name: string
  mimeType: string
  bytes: Uint8Array
  sha256: string
}

export function validateDailyNoteAttachments(input: unknown): DailyNoteAttachmentInput[] {
  if (!Array.isArray(input) || !input.length || input.length > MAX_DAILY_NOTE_ATTACHMENT_FILES) {
    throw new Error('Invalid attachment batch')
  }
  let bytes = 0
  return input.map(file => {
    if (!file || typeof file.name !== 'string' || !file.name.length ||
      file.name.length > MAX_DAILY_NOTE_ATTACHMENT_NAME || !(file.bytes instanceof ArrayBuffer) ||
      file.bytes.byteLength < 1 || file.bytes.byteLength > MAX_DAILY_NOTE_ATTACHMENT_BYTES) throw new Error('Invalid attachment file')
    bytes += file.bytes.byteLength
    if (bytes > MAX_DAILY_NOTE_ATTACHMENT_BATCH_BYTES) throw new Error('Attachment batch is too large')
    return { name: portableName(file.name), bytes: file.bytes }
  })
}

function portableName(name: string): string {
  const withoutControls = Array.from(name, ch => {
    const code = ch.charCodeAt(0)
    return code < 0x20 || code === 0x7f ? '_' : ch
  }).join('')
  const compact = withoutControls
    .replace(/[<>:"/\\|?*\s\u202a-\u202e\u2066-\u2069]+/g, (text) => text === ' ' ? text : '_')
    .trim()
    .replace(/[. ]+$/, '')
  if (!compact || compact === '..') return 'attachment'
  return /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(compact) ? `_${compact}` : compact
}

function detectRasterMime(bytes: Buffer): 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp' | null {
  if (bytes.length >= 8 && bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') return 'image/png'
  if (bytes.length >= 3 && bytes.subarray(0, 3).toString('hex') === 'ffd8ff') return 'image/jpeg'
  if (bytes.length >= 6 && /^GIF8[79]a$/.test(bytes.toString('ascii', 0, 6))) return 'image/gif'
  if (bytes.length >= 12 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') {
    return 'image/webp'
  }
  return null
}

function detectAttachmentMime(name: string, bytes: Buffer): string {
  const raster = detectRasterMime(bytes)
  if (raster) return raster
  return EXTENSION_MIME[extname(name).toLowerCase()] ?? 'application/octet-stream'
}

function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

async function directoryChild(parent: string, name: string, create = false): Promise<string> {
  const path = join(parent, name)
  if (create) await mkdir(path, { mode: 0o700 }).catch(error => {
    if (error.code !== 'EEXIST') throw error
  })
  if (!(await lstat(path)).isDirectory() || await realpath(path) !== path) throw new Error('Invalid attachment directory')
  return path
}

async function readFileBounded(path: string, max: number): Promise<Buffer> {
  if (!(await lstat(path)).isFile()) throw new Error('Invalid attachment data')
  const file = await open(path, READ_FLAGS)
  try {
    const details = await file.stat()
    if (!details.isFile() || details.size > max) throw new Error('Invalid attachment data')
    const bytes = Buffer.alloc(details.size)
    const { bytesRead } = await file.read({ buffer: bytes, position: 0 })
    if (bytesRead !== details.size || (await file.stat()).size !== details.size) throw new Error('Attachment changed')
    return bytes
  } finally {
    await file.close()
  }
}

async function imagePreview(bytes: Buffer): Promise<Buffer | null> {
  // Only decode common raster formats, not active SVG, documents, or arbitrary file types.
  if (!detectRasterMime(bytes)) return null
  try {
    const sharp = await loadSharp()
    const preview = await sharp(bytes, { limitInputPixels: 40_000_000 })
      .rotate().resize({ width: 640, height: 640, fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 76 }).toBuffer()
    return preview.length <= PREVIEW_LIMIT ? preview : null
  } catch {
    return null // An unsupported or damaged image is still a file attachment.
  }
}

export class DailyNoteAttachmentStore {
  constructor(private readonly notebook: string) {}

  async add(files: DailyNoteAttachmentInput[], verifyScope: () => void): Promise<string[]> {
    verifyScope()
    await mkdir(this.notebook, { recursive: true, mode: 0o700 })
    const root = await directoryChild(await realpath(this.notebook), 'attachments', true)
    const entries: { id: string; directory: string }[] = []
    try {
      for (const file of files) {
        verifyScope()
        const id = randomUUID()
        const directory = join(root, id)
        await mkdir(directory, { mode: 0o700 })
        entries.push({ id, directory })
        const bytes = Buffer.from(file.bytes)
        const preview = await imagePreview(bytes)
        const mimeType = detectAttachmentMime(file.name, bytes)
        const sha256 = sha256Hex(bytes)
        verifyScope()
        const options = { flag: 'wx', mode: 0o600 }
        await writeFile(join(directory, 'content'), bytes, options)
        if (preview) await writeFile(join(directory, 'preview.webp'), preview, options)
        // Metadata is written last: unfinished imports are not readable attachments.
        await writeFile(
          join(directory, 'metadata.json'),
          JSON.stringify({ name: file.name, image: Boolean(preview), mimeType, size: bytes.byteLength, sha256 }),
          options
        )
      }
      verifyScope()
      return entries.map(entry => entry.id)
    } catch (error) {
      await Promise.allSettled(entries.map(entry => rm(entry.directory, { recursive: true, force: true })))
      throw error
    }
  }

  private async locate(id: string) {
    if (!DAILY_NOTE_ATTACHMENT_ID.test(id)) throw new Error('Invalid attachment id')
    const root = await directoryChild(await realpath(this.notebook), 'attachments')
    const directory = await directoryChild(root, id)
    const metadata = JSON.parse((await readFileBounded(join(directory, 'metadata.json'), METADATA_LIMIT)).toString('utf8'))
    if (typeof metadata?.name !== 'string' || !metadata.name || metadata.name.length > MAX_DAILY_NOTE_ATTACHMENT_NAME + 1 ||
      typeof metadata.image !== 'boolean') throw new Error('Invalid attachment metadata')
    return {
      directory,
      name: portableName(metadata.name),
      image: metadata.image as boolean,
      mimeType: typeof metadata.mimeType === 'string' && metadata.mimeType ? metadata.mimeType : undefined,
      size: typeof metadata.size === 'number' && Number.isFinite(metadata.size) ? metadata.size : undefined,
      sha256: typeof metadata.sha256 === 'string' && /^[0-9a-f]{64}$/.test(metadata.sha256) ? metadata.sha256 : undefined
    }
  }

  async read(id: string): Promise<DailyNoteAttachment | null> {
    try {
      const { directory, name, image, mimeType, size } = await this.locate(id)
      const preview = image ? await readFileBounded(join(directory, 'preview.webp'), PREVIEW_LIMIT).catch(() => null) : null
      return {
        name,
        preview: preview ? `data:image/webp;base64,${preview.toString('base64')}` : null,
        ...(mimeType ? { mimeType } : {}),
        ...(size !== undefined ? { size } : {})
      }
    } catch {
      return null
    }
  }

  async readFull(id: string): Promise<DailyNoteAttachmentFull | null> {
    try {
      const { directory, name } = await this.locate(id)
      const bytes = await readFileBounded(join(directory, 'content'), MAX_DAILY_NOTE_ATTACHMENT_BYTES)
      const mimeType = detectRasterMime(bytes)
      if (!mimeType) return null
      return { name, mimeType, dataUrl: `data:${mimeType};base64,${bytes.toString('base64')}` }
    } catch {
      return null
    }
  }

  async readForUpload(id: string): Promise<DailyNoteUploadAttachment | null> {
    try {
      const { directory, name, mimeType } = await this.locate(id)
      const bytes = await readFileBounded(join(directory, 'content'), MAX_DAILY_NOTE_ATTACHMENT_BYTES)
      return {
        attachmentId: id,
        name,
        mimeType: mimeType ?? detectAttachmentMime(name, bytes),
        size: bytes.byteLength,
        sha256: sha256Hex(bytes),
        bytes: new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)
      }
    } catch {
      return null
    }
  }

  async putFromCloud(id: string, data: DailyNoteCloudAttachmentData, verifyScope: () => void): Promise<void> {
    verifyScope()
    if (!DAILY_NOTE_ATTACHMENT_ID.test(id)) throw new Error('Invalid attachment id')
    if (data.bytes.byteLength > MAX_DAILY_NOTE_ATTACHMENT_BYTES) throw new Error('Attachment too large')
    const actualSha = sha256Hex(data.bytes)
    if (actualSha !== data.sha256.toLowerCase()) throw new Error('Attachment integrity mismatch')
    if (await this.locate(id).catch(() => null)) return

    await mkdir(this.notebook, { recursive: true, mode: 0o700 })
    const root = await directoryChild(await realpath(this.notebook), 'attachments', true)
    const tmpDir = join(root, `.tmp-${id}-${randomUUID()}`)
    const finalDir = join(root, id)
    await mkdir(tmpDir, { mode: 0o700 })
    try {
      const bytes = Buffer.from(data.bytes.buffer, data.bytes.byteOffset, data.bytes.byteLength)
      const safeName = portableName(data.name || 'attachment')
      const preview = await imagePreview(bytes)
      const mimeType = detectRasterMime(bytes) ?? (data.mimeType || detectAttachmentMime(safeName, bytes))
      verifyScope()
      const options = { flag: 'wx', mode: 0o600 }
      await writeFile(join(tmpDir, 'content'), bytes, options)
      if (preview) await writeFile(join(tmpDir, 'preview.webp'), preview, options)
      await writeFile(
        join(tmpDir, 'metadata.json'),
        JSON.stringify({ name: safeName, image: Boolean(preview), mimeType, size: bytes.byteLength, sha256: actualSha }),
        options
      )
      verifyScope()
      try {
        await rename(tmpDir, finalDir)
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code
        if (code === 'EEXIST' || code === 'ENOTEMPTY') {
          await rm(tmpDir, { recursive: true, force: true })
          await this.locate(id)
          return
        }
        throw error
      }
    } catch (error) {
      await rm(tmpDir, { recursive: true, force: true })
      throw error
    }
  }

  async copyTo(target: DailyNoteAttachmentStore, ids: readonly string[]): Promise<void> {
    for (const id of new Set(ids)) {
      if (!DAILY_NOTE_ATTACHMENT_ID.test(id)) continue
      if (await target.locate(id).catch(() => null)) continue
      const local = await this.readForUpload(id)
      if (!local) continue
      await target.putFromCloud(
        id,
        { name: local.name, mimeType: local.mimeType, bytes: local.bytes, sha256: local.sha256 },
        () => {}
      )
    }
  }

  async exportFile(id: string): Promise<{ name: string; bytes: Buffer }> {
    const { directory, name } = await this.locate(id)
    return { name, bytes: await readFileBounded(join(directory, 'content'), MAX_DAILY_NOTE_ATTACHMENT_BYTES) }
  }
}
