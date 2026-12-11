import { createWriteStream } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { dirname, join, resolve, sep } from 'node:path'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { Entry, ZipFile } from 'yauzl'

export const MAX_SKILL_ARCHIVE_ENTRIES = 2000
export const MAX_SKILL_UNPACKED_BYTES = 100 * 1024 * 1024

const SYMLINK_MODE = 0o120000
const FILE_TYPE_MASK = 0o170000

function isSymlinkEntry(entry: Entry): boolean {
  return ((entry.externalFileAttributes >>> 16) & FILE_TYPE_MASK) === SYMLINK_MODE
}

type ListedEntry = { entry: Entry; path: string; isDirectory: boolean }

async function openZip(buffer: Buffer): Promise<ZipFile> {
  const yauzlModule = await import('yauzl')
  const yauzl = yauzlModule.default ?? yauzlModule
  return new Promise<ZipFile>((resolveZip, reject) => {
    yauzl.fromBuffer(buffer, { lazyEntries: true }, (error, zip) => {
      if (error || !zip) reject(error ?? new Error('Could not open the skill archive.'))
      else resolveZip(zip)
    })
  })
}

/**
 * Normalizes a zip entry name to a clean relative POSIX path, or `null` when
 * it is unusable (absolute, drive-qualified or climbing out via `..`) or is
 * archive junk Finder adds (`__MACOSX/`, `.DS_Store`, `._*` resource forks).
 */
export function normalizeArchiveEntryPath(name: string): string | null {
  const unified = name.replace(/\\/g, '/')
  if (unified.startsWith('/') || /^[A-Za-z]:/.test(unified)) return null
  const segments = unified.split('/').filter((segment) => segment !== '' && segment !== '.')
  if (segments.length === 0 || segments.includes('..')) return null
  const last = segments[segments.length - 1] as string
  if (segments[0] === '__MACOSX' || last === '.DS_Store' || last.startsWith('._')) return null
  return segments.join('/')
}

async function listEntries(zip: ZipFile): Promise<ListedEntry[]> {
  return new Promise<ListedEntry[]>((resolveList, reject) => {
    const entries: ListedEntry[] = []
    const seenRaw = new Set<string>()
    const seenNormalized = new Set<string>()
    let settled = false
    const fail = (error: unknown): void => {
      if (settled) return
      settled = true
      reject(error)
      zip.close()
    }
    zip.on('error', (error) => {
      if (settled) return
      settled = true
      reject(error)
    })
    zip.on('end', () => {
      if (settled) return
      settled = true
      resolveList(entries)
    })
    zip.on('entry', (entry: Entry) => {
      if (entries.length >= MAX_SKILL_ARCHIVE_ENTRIES) {
        fail(new Error('The skill archive has too many files.'))
        return
      }
      const raw = entry.fileName
      const path = normalizeArchiveEntryPath(raw)
      if (path === null) {
        // Junk entries are skipped; escaping/absolute names fail the whole archive.
        const unified = raw.replace(/\\/g, '/')
        if (unified.startsWith('/') || /^[A-Za-z]:/.test(unified) || unified.split('/').includes('..')) {
          fail(new Error(`Unsafe path in skill archive: ${raw}`))
          return
        }
      } else {
        const rawKey = raw.replace(/\\/g, '/').toLowerCase()
        const normalizedKey = path.toLowerCase()
        if (seenRaw.has(rawKey) || seenNormalized.has(normalizedKey)) {
          fail(new Error(`Duplicate path in skill archive: ${raw}`))
          return
        }
        seenRaw.add(rawKey)
        seenNormalized.add(normalizedKey)
        entries.push({ entry, path, isDirectory: raw.endsWith('/') })
      }
      zip.readEntry()
    })
    zip.readEntry()
  })
}

/** The folder inside the archive that holds `SKILL.md` ('' = archive root). */
export function findSkillPrefix(paths: readonly string[]): string {
  const files = new Set(paths)
  if (files.has('SKILL.md')) return ''
  const candidates = new Set<string>()
  for (const path of files) {
    const [top, second, ...rest] = path.split('/')
    if (top && second === 'SKILL.md' && rest.length === 0) candidates.add(top)
  }
  if (candidates.size === 1) return `${[...candidates][0]}/`
  throw new Error(
    candidates.size === 0
      ? 'The archive does not contain a SKILL.md.'
      : 'The archive contains more than one skill.'
  )
}

/**
 * Unpacks the skill inside `buffer` into `destDir` (which must be new/empty).
 * Refuses path traversal, skips symlinks and bounds entry count and size.
 */
export async function extractSkillArchive(
  buffer: Buffer,
  destDir: string,
  options?: { maxUnpackedBytes?: number }
): Promise<{ fileCount: number }> {
  const maxUnpackedBytes = options?.maxUnpackedBytes ?? MAX_SKILL_UNPACKED_BYTES
  const listing = await listEntries(await openZip(buffer))
  const prefix = findSkillPrefix(listing.filter((item) => !item.isDirectory).map((item) => item.path))
  const selected = listing.filter((item) =>
    !item.isDirectory &&
    item.path.startsWith(prefix) &&
    !isSymlinkEntry(item.entry)
  )
  const declaredBytes = selected.reduce((sum, item) => sum + item.entry.uncompressedSize, 0)
  if (!Number.isFinite(declaredBytes) || declaredBytes < 0 || declaredBytes > maxUnpackedBytes) {
    throw new Error('The skill archive is too large once unpacked.')
  }
  const root = resolve(destDir)
  const wanted = new Map(selected.map((item) => [item.entry.fileName, item]))
  let extractedBytes = 0
  const zip = await openZip(buffer)
  await new Promise<void>((resolveAll, reject) => {
    let settled = false
    const fail = (error: unknown): void => {
      if (settled) return
      settled = true
      reject(error)
      zip.close()
    }
    zip.on('error', (error) => {
      if (settled) return
      settled = true
      reject(error)
    })
    zip.on('end', () => {
      if (settled) return
      settled = true
      resolveAll()
    })
    zip.on('entry', (entry: Entry) => {
      if (isSymlinkEntry(entry)) {
        zip.readEntry()
        return
      }
      const item = wanted.get(entry.fileName)
      if (!item) {
        zip.readEntry()
        return
      }
      wanted.delete(entry.fileName)
      const target = resolve(join(root, item.path.slice(prefix.length)))
      if (!target.startsWith(root + sep)) {
        fail(new Error(`Unsafe path in skill archive: ${entry.fileName}`))
        return
      }
      const executable = ((entry.externalFileAttributes >>> 16) & 0o111) !== 0
      mkdir(dirname(target), { recursive: true })
        .then(() => new Promise<void>((resolveEntry, rejectEntry) => {
          zip.openReadStream(entry, (error, stream) => {
            if (error || !stream) {
              rejectEntry(error ?? new Error(`Could not read ${entry.fileName}`))
              return
            }
            const limiter = new Transform({
              transform(chunk: Buffer, _encoding, callback) {
                extractedBytes += chunk.length
                if (extractedBytes > maxUnpackedBytes) {
                  callback(new Error('The skill archive is too large once unpacked.'))
                  return
                }
                callback(null, chunk)
              }
            })
            pipeline(stream, limiter, createWriteStream(target, { mode: executable ? 0o755 : 0o644 }))
              .then(resolveEntry, rejectEntry)
          })
        }))
        .then(() => zip.readEntry())
        .catch(fail)
    })
    zip.readEntry()
  })
  return { fileCount: selected.length }
}
