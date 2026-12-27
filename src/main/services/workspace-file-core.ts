import {
  mkdir,
  open as openFile,
  readFile,
  readdir,
  rename,
  stat,
  unlink,
  writeFile
} from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join } from 'node:path'
import type {
  WorkspaceDirectoryCreatePayload,
  WorkspaceDirectoryCreateResult,
  WorkspaceDirectoryListResult,
  WorkspaceDirectoryTarget,
  WorkspaceFileCreatePayload,
  WorkspaceFileCreateResult,
  WorkspaceFileReadPayload,
  WorkspaceFileReadResult,
  WorkspaceFileTarget,
  WorkspaceFileWritePayload,
  WorkspaceFileWriteResult,
  WorkspaceImageReadResult,
  WorkspacePdfReadTarget,
  WorkspacePdfReadResult
} from '../../shared/workspace-file'
import {
  WORKSPACE_TEXT_PREVIEW_HEAD_BYTES,
  WORKSPACE_TEXT_PREVIEW_MAX_BYTES
} from '../../shared/workspace-file'
import {
  CONVERTED_IMAGE_EXTENSIONS,
  MAX_CONVERTED_IMAGE_SOURCE_BYTES,
  convertImageToPng
} from './workspace-image-conversion'
import { decodeWorkspaceText, detectTextBom, encodeCheckedWorkspaceText } from './workspace-text-decoding'
import { sessionEncodingHints, type WorkspaceEncodingHints } from './workspace-encoding-hints'
import type { WorkspaceTextEncoding } from '../../shared/workspace-file'
import {
  compareWorkspaceEntries,
  expandHomePath,
  extensionFromName,
  pathExists,
  resolveOpenTargetPath,
  resolveTargetPathWithinWorkspace,
  resolveWorkspaceDirectory
} from './workspace-paths'

export const MAX_FILE_PREVIEW_BYTES = WORKSPACE_TEXT_PREVIEW_HEAD_BYTES

const BINARY_HEAD_BYTES = 4096

export const MAX_IMAGE_PREVIEW_BYTES = 40 * 1024 * 1024

export const MAX_PDF_PREVIEW_BYTES = 64 * 1024 * 1024

export const WORKSPACE_IMAGE_DIR = 'img'

export const CLIPBOARD_TEMP_DIR = join(tmpdir(), 'kun')

export const WORKSPACE_IMAGE_MIME_BY_EXT = new Map([
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.gif', 'image/gif'],
  ['.webp', 'image/webp'],
  ['.svg', 'image/svg+xml'],
  ['.bmp', 'image/bmp'],
  ['.avif', 'image/avif'],
  ['.ico', 'image/x-icon']
])

export function decodeWorkspaceTextPreview(bytes: Buffer): string | null {
  return decodeWorkspaceText(bytes)?.text ?? null
}

function readFailureCode(error: unknown): 'not_found' | undefined {
  const code = (error as NodeJS.ErrnoException | null)?.code
  return code === 'ENOENT' || code === 'ENOTDIR' ? 'not_found' : undefined
}

export async function listWorkspaceDirectory(
  payload: WorkspaceDirectoryTarget
): Promise<WorkspaceDirectoryListResult> {
  try {
    const root = await resolveWorkspaceDirectory(payload)
    const entries = await readdir(root, { withFileTypes: true })
    const normalized = await Promise.all(entries
      .filter((entry) => entry.name !== '.DS_Store')
      .map(async (entry) => {
        const entryPath = join(root, entry.name)
        const metadata = await stat(entryPath).catch(() => null)
        return {
        name: entry.name,
        path: entryPath,
        type: entry.isDirectory() ? ('directory' as const) : ('file' as const),
        ext: entry.isDirectory() ? '' : extensionFromName(entry.name),
        ...(metadata ? { mtimeMs: metadata.mtimeMs } : {}),
        ...(metadata?.isFile() ? { size: metadata.size } : {})
        }
      }))
    normalized.sort(compareWorkspaceEntries)

    return { ok: true, root, entries: normalized }
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : String(error)
    }
  }
}

export async function readWorkspaceFile(
  payload: WorkspaceFileReadPayload,
  hints: WorkspaceEncodingHints = sessionEncodingHints,
  preferredEncoding?: WorkspaceTextEncoding
): Promise<WorkspaceFileReadResult> {
  try {
    const targetPath = await resolveOpenTargetPath(payload.path, payload.workspaceRoot)
    const fileInfo = await stat(targetPath)
    if (fileInfo.isDirectory()) {
      return { ok: false, code: 'directory', message: 'Cannot preview a directory.', path: targetPath }
    }

    const limit = Math.min(
      Math.max(1, Math.trunc(payload.maxBytes ?? MAX_FILE_PREVIEW_BYTES)),
      WORKSPACE_TEXT_PREVIEW_MAX_BYTES
    )
    const maxBytes = Math.min(fileInfo.size, limit)
    const handle = await openFile(targetPath, 'r')
    try {
      const buffer = Buffer.alloc(maxBytes)
      const { bytesRead } = await handle.read(buffer, 0, maxBytes, 0)
      const bytes = buffer.subarray(0, bytesRead)
      const truncated = fileInfo.size > bytesRead
      const forced = payload.encoding ?? (truncated ? undefined : await hints.get(targetPath, bytes))
      const decoded = decodeWorkspaceText(bytes, { forced, preferred: preferredEncoding, truncated })
      if (!decoded) {
        return {
          ok: false,
          code: 'binary',
          message: 'This file appears to be binary and cannot be previewed.',
          path: targetPath,
          size: fileInfo.size,
          mtimeMs: fileInfo.mtimeMs,
          headBase64: bytes.subarray(0, BINARY_HEAD_BYTES).toString('base64')
        }
      }

      if (payload.rememberEncoding && payload.encoding) {
        const checked = truncated ? null : encodeCheckedWorkspaceText(bytes, decoded.text, decoded.text, payload.encoding)
        if (!checked || typeof checked === 'string' || !checked.bytes.equals(bytes)) {
          return { ok: false, path: targetPath, message: 'Cannot reopen the complete file losslessly using this encoding.' }
        }
        await hints.remember(targetPath, bytes, detectTextBom(bytes) ? undefined : payload.encoding)
      }
      return {
        ok: true,
        path: targetPath,
        content: decoded.text,
        size: fileInfo.size,
        mtimeMs: fileInfo.mtimeMs,
        truncated,
        encoding: decoded.encoding,
        bytesRead,
        ...(payload.line ? { line: payload.line } : {}),
        ...(payload.column ? { column: payload.column } : {})
      }
    } finally {
      await handle.close()
    }
  } catch (error) {
    const code = readFailureCode(error)
    return {
      ok: false,
      ...(code ? { code } : {}),
      message: error instanceof Error ? error.message : String(error)
    }
  }
}

function isUncOrDevicePath(raw: string): boolean {
  const cleaned = raw.trim().replace(/\0/g, '')
  const unquoted =
    (cleaned.startsWith('"') && cleaned.endsWith('"')) ||
    (cleaned.startsWith("'") && cleaned.endsWith("'")) ||
    (cleaned.startsWith('`') && cleaned.endsWith('`'))
      ? cleaned.slice(1, -1).trim()
      : cleaned
  return /^[\\/]{2}/.test(unquoted)
}

export async function readWorkspaceImage(
  payload: WorkspaceFileTarget
): Promise<WorkspaceImageReadResult> {
  try {
    const workspaceRoot = payload.workspaceRoot?.trim()
    if (!workspaceRoot) {
      return { ok: false, message: 'Workspace root is required to read workspace images.' }
    }
    if (isUncOrDevicePath(payload.path) || isUncOrDevicePath(workspaceRoot)) {
      return { ok: false, message: 'UNC network paths are not allowed for workspace images.' }
    }
    const targetPath = await resolveOpenTargetPath(payload.path, workspaceRoot)
    return await readResolvedImage(targetPath)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code === 'OUTSIDE_WORKSPACE'
      ? 'outside_workspace'
      : readFailureCode(error)
    return {
      ok: false,
      ...(code ? { code } : {}),
      message: error instanceof Error ? error.message : String(error)
    }
  }
}

function hasAsciiControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code <= 0x1f || code === 0x7f) return true
  }
  return false
}

export function isLocalImagePreviewPath(path: string): boolean {
  if (isUncOrDevicePath(path) || hasAsciiControlChar(path) || /[\u202a-\u202e\u2066-\u2069]/.test(path)) return false
  if (!isAbsolute(path) || path.split(/[\\/]/).includes('..')) return false
  if (process.platform === 'win32' && !/^[a-z]:[\\/][^:]*$/i.test(path)) return false
  const ext = extensionFromName(path)
  return ext !== '.svg' && (WORKSPACE_IMAGE_MIME_BY_EXT.has(ext) || CONVERTED_IMAGE_EXTENSIONS.has(ext))
}

export function expandLocalImagePreviewPath(path: string): string | null {
  if (path.split(/[\\/]/).includes('..')) return null
  const expanded = expandHomePath(path)
  return isLocalImagePreviewPath(expanded) ? expanded : null
}

/** The caller must resolve the exact path and obtain consent before reading. */
export async function readResolvedImage(targetPath: string): Promise<WorkspaceImageReadResult> {
  try {
    const fileInfo = await stat(targetPath)
    if (!fileInfo.isFile()) {
      return { ok: false, message: 'Path must point to a regular image file.' }
    }

    const ext = extensionFromName(targetPath)
    if (CONVERTED_IMAGE_EXTENSIONS.has(ext)) {
      if (fileInfo.size > MAX_CONVERTED_IMAGE_SOURCE_BYTES) {
        return { ok: false, code: 'too_large', message: 'This image is too large to preview.' }
      }
      const png = await convertImageToPng(targetPath)
      if (!png) {
        return { ok: false, code: 'unsupported', message: 'This image format cannot be previewed on this system.' }
      }
      return {
        ok: true,
        path: targetPath,
        dataUrl: `data:image/png;base64,${png.toString('base64')}`,
        mimeType: 'image/png',
        size: fileInfo.size,
        convertedFrom: ext.slice(1).toUpperCase()
      }
    }
    if (fileInfo.size > MAX_IMAGE_PREVIEW_BYTES) {
      return { ok: false, code: 'too_large', message: 'This image is too large to preview.' }
    }
    const mimeType = WORKSPACE_IMAGE_MIME_BY_EXT.get(ext)
    if (!mimeType) {
      return { ok: false, code: 'unsupported', message: 'This image type is not supported in Work.' }
    }

    const bytes = await readFile(targetPath)
    return {
      ok: true,
      path: targetPath,
      dataUrl: `data:${mimeType};base64,${bytes.toString('base64')}`,
      mimeType,
      size: fileInfo.size
    }
  } catch (error) {
    const code = readFailureCode(error)
    return {
      ok: false,
      ...(code ? { code } : {}),
      message: error instanceof Error ? error.message : String(error)
    }
  }
}

export async function readWorkspacePdf(
  payload: WorkspacePdfReadTarget
): Promise<WorkspacePdfReadResult> {
  try {
    const targetPath = await resolveOpenTargetPath(payload.path, payload.workspaceRoot)
    const fileInfo = await stat(targetPath)
    if (fileInfo.isDirectory()) {
      return { ok: false, message: 'Cannot preview a directory.' }
    }
    const limit = Math.min(payload.maxBytes ?? MAX_PDF_PREVIEW_BYTES, MAX_PDF_PREVIEW_BYTES)
    if (fileInfo.size > limit) {
      return { ok: false, message: 'This PDF is too large to preview in Work.' }
    }

    const ext = extensionFromName(targetPath).toLowerCase()
    if (ext !== '.pdf') {
      return { ok: false, message: 'This file is not a PDF document.' }
    }

    const bytes = await readFile(targetPath)
    return {
      ok: true,
      path: targetPath,
      dataBase64: bytes.toString('base64'),
      mimeType: 'application/pdf',
      size: fileInfo.size,
      mtimeMs: fileInfo.mtimeMs
    }
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : String(error)
    }
  }
}

// Separate renderers have separate persistence queues. Serialize each target’s
// check + rename in the shared main process, so two simultaneous optimistic
// writes cannot both pass the same mtime check and lose one window's changes.
const workspaceWrites = new Map<string, Promise<WorkspaceFileWriteResult>>()

export async function writeWorkspaceFile(
  payload: WorkspaceFileWritePayload,
  hints: WorkspaceEncodingHints = sessionEncodingHints
): Promise<WorkspaceFileWriteResult> {
  try {
    const target = await resolveTargetPathWithinWorkspace(payload.path, payload.workspaceRoot)
    const previous = workspaceWrites.get(target)
    const write = (async () => {
      if (previous) await previous.catch(() => undefined)
      return writeResolvedWorkspaceFile(target, payload, hints)
    })()
    workspaceWrites.set(target, write)
    try {
      return await write
    } finally {
      if (workspaceWrites.get(target) === write) workspaceWrites.delete(target)
    }
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : String(error)
    }
  }
}

async function writeResolvedWorkspaceFile(
  targetPath: string, payload: WorkspaceFileWritePayload, hints: WorkspaceEncodingHints
): Promise<WorkspaceFileWriteResult> {
  // Atomic write: stage into a sibling `.tmp` then `rename` over the target.
  // On POSIX (and NTFS via Win32 MoveFileEx with REPLACE_EXISTING, which Node uses)
  // this is atomic within a single filesystem, so a crash mid-write leaves the
  // previous version intact rather than producing a half-written file.
  if (payload.expectedMtimeMs !== undefined && payload.force !== true) {
    const current = await stat(targetPath).catch(() => null)
    if (!current || current.mtimeMs !== payload.expectedMtimeMs) {
      return {
        ok: false,
        code: 'modified_on_disk',
        message: 'This file changed on disk after it was opened.',
        ...(current ? { mtimeMs: current.mtimeMs } : {})
      }
    }
  }
  // Work only replaces a document with a matching, losslessly encodable baseline.
  // Comparing the bytes catches same-size external edits even with coarse mtimes.
  const expected = payload.expectedContent
  const changed = { ok: false, code: 'modified_on_disk', message: 'The file changed on disk. Review both versions before saving.' } as const
  const before = expected === undefined ? null : await stat(targetPath).catch(() => null)
  let output: string | Buffer = payload.content
  let hint: WorkspaceTextEncoding | undefined
  if (payload.convertToUtf8 && expected === undefined) return changed
  if (expected !== undefined) {
    if (!before?.isFile() || before.size > WORKSPACE_TEXT_PREVIEW_MAX_BYTES) return changed
    const bytes = await readFile(targetPath).catch(() => null)
    if (!bytes) return changed
    const baseline = payload.expectedEncoding ?? await hints.get(targetPath, bytes)
    const encoded = encodeCheckedWorkspaceText(bytes, expected, payload.content, baseline, payload.convertToUtf8)
    if (encoded === 'modified_on_disk') return changed
    if (encoded === 'encoding_error') {
      return {
        ok: false, code: 'encoding_error',
        message: 'Cannot save without losing characters in the original encoding. Save a UTF-8 copy instead. The file was not changed.'
      }
    }
    output = encoded.bytes
    if (!detectTextBom(output) && (encoded.encoding !== 'utf-8' || payload.convertToUtf8)) hint = encoded.encoding
  } else {
    await mkdir(dirname(targetPath), { recursive: true })
  }
  const tmpPath = `${targetPath}.${randomUUID()}.tmp`
  try {
    await writeFile(tmpPath, output, { flag: 'wx', mode: before?.mode })
    // Publish the revision's decoder before rename can fire a watcher. If the
    // preference cannot be persisted, leave the original file untouched.
    if (Buffer.isBuffer(output)) await hints.remember(targetPath, output, hint)
    if (before) {
      const now = await stat(targetPath).catch(() => null)
      if (!now || before.dev !== now.dev || before.ino !== now.ino || before.size !== now.size ||
          before.mtimeMs !== now.mtimeMs || before.ctimeMs !== now.ctimeMs) {
        await unlink(tmpPath)
        return changed
      }
    }
    await rename(tmpPath, targetPath)
  } catch (writeError) {
    // Best-effort cleanup; ignore if the tmp file isn't there.
    await unlink(tmpPath).catch(() => undefined)
    throw writeError
  }
  const saved = await stat(targetPath)
  return {
    ok: true,
    path: targetPath,
    savedAt: new Date().toISOString(),
    mtimeMs: saved.mtimeMs
  }
}

export async function createWorkspaceFile(
  payload: WorkspaceFileCreatePayload
): Promise<WorkspaceFileCreateResult> {
  try {
    const targetPath = await resolveTargetPathWithinWorkspace(payload.path, payload.workspaceRoot)
    if (!payload.requireExistingParent) await mkdir(dirname(targetPath), { recursive: true })
    if (await pathExists(targetPath)) return { ok: false, code: 'already_exists', message: 'File already exists.' }
    await writeFile(targetPath, payload.content ?? '', { encoding: 'utf8', flag: 'wx' })
    return {
      ok: true,
      path: targetPath,
      createdAt: new Date().toISOString()
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'EEXIST') return { ok: false, code: 'already_exists', message: 'File already exists.' }
    return { ok: false, message: error instanceof Error ? error.message : String(error) }
  }
}

export async function createWorkspaceDirectory(
  payload: WorkspaceDirectoryCreatePayload
): Promise<WorkspaceDirectoryCreateResult> {
  try {
    const targetPath = await resolveTargetPathWithinWorkspace(payload.path, payload.workspaceRoot)
    if (await pathExists(targetPath)) {
      return { ok: false, code: 'already_exists', message: 'Directory already exists.' }
    }
    await mkdir(targetPath)
    return {
      ok: true,
      path: targetPath,
      createdAt: new Date().toISOString()
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'EEXIST') return { ok: false, code: 'already_exists', message: 'Directory already exists.' }
    return { ok: false, message: error instanceof Error ? error.message : String(error) }
  }
}

export function buildWorkspaceImageName(now = new Date()): string {
  const iso = now.toISOString().replace(/[-:]/g, '').replace(/\..+$/, '').replace('T', '-')
  return `pasted-image-${iso}-${randomUUID().slice(0, 8)}.png`
}

export function buildPickedImageName(ext: string, now = new Date()): string {
  const iso = now.toISOString().replace(/[-:]/g, '').replace(/\..+$/, '').replace('T', '-')
  const safeExt = /^\.[a-z0-9]{1,8}$/i.test(ext) ? ext.toLowerCase() : '.png'
  return `image-${iso}-${randomUUID().slice(0, 8)}${safeExt}`
}

export function buildAnnotatedImageName(now = new Date()): string {
  const iso = now.toISOString().replace(/[-:]/g, '').replace(/\..+$/, '').replace('T', '-')
  return `annotated-${iso}-${randomUUID().slice(0, 8)}.png`
}
