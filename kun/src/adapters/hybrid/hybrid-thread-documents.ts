import { readFile, stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import type { ThreadRecord } from '../../contracts/threads.js'
import { ThreadSchemaReadable } from '../../contracts/threads.js'
import type { TurnItem } from '../../contracts/items.js'
import { forEachJsonlTailLine, serializedArrayBytesUpTo, serializedBytes } from '../file/file-session-jsonl.js'
import { JsonlFileAccessCoordinator } from '../file/jsonl-file-access.js'
import { touchBoundedMap, type BoundedCacheStats } from '../../shared/bounded-collection.js'
import {
  accumulateTurnMetadata,
  hydrateThreadItems,
  normalizeThreadMetadataFromRecovered,
  type RecoveredTurnMetadata,
  type ThreadMetadataLine
} from './hybrid-thread-projection.js'

const THREAD_RECORD_CACHE_LIMIT = 64
const DEFAULT_THREAD_RECORD_CACHE_MAX_BYTES = 8 * 1024 * 1024
// Mirrors keep incremental read state per thread under explicit entry and byte
// budgets so oversized or long-idle histories cannot accumulate unbounded heap.
const METADATA_MIRROR_LIMIT = 128
const DEFAULT_METADATA_MIRROR_MAX_BYTES = 4 * 1024 * 1024
const ITEMS_MIRROR_LIMIT = 8
const DEFAULT_ITEMS_MIRROR_MAX_BYTES = 8 * 1024 * 1024

type FileMark = {
  ino: number | null
  byteOffset: number
  mtimeMs: number
  ctimeMs: number
}

type MetadataMirror = FileMark & {
  recovered: Map<string, RecoveredTurnMetadata>
  latest: ThreadRecord | null
  record: ThreadRecord | null
  oversizedItemsSig?: string
  bytes: number
  lastAccessedAt: number
}

type ItemsMirror = FileMark & {
  byId: Map<string, TurnItem>
  itemBytes: Map<string, number>
  order: string[]
  bytes: number
  lastAccessedAt: number
}

/** Owns canonical JSONL/legacy reads, recovery precedence, and record caching. */
export class HybridThreadDocumentRepository {
  private readonly dataDir: string
  private readonly cacheMaxBytes: number
  private readonly metadataMirrorMaxBytes: number
  private readonly itemsMirrorMaxBytes: number
  private readonly now: () => number
  private readonly fileAccess: JsonlFileAccessCoordinator
  private cacheBytes = 0
  private metadataMirrorBytes = 0
  private itemsMirrorBytes = 0
  private readonly cache = new Map<string, {
    metadataSig: string
    itemsSig: string
    record: ThreadRecord
    bytes: number
    lastAccessedAt: number
  }>()
  // Both logs are append-only between compaction rewrites. Mirrors fold only
  // the appended tail so per-item mutations no longer re-parse full history.
  private readonly metadataMirrors = new Map<string, MetadataMirror>()
  private readonly itemsMirrors = new Map<string, ItemsMirror>()

  constructor(dataDir: string, options: {
    cacheMaxBytes?: number
    metadataMirrorMaxBytes?: number
    itemsMirrorMaxBytes?: number
    now?: () => number
    fileAccess?: JsonlFileAccessCoordinator
  } = {}) {
    this.dataDir = resolve(dataDir, 'threads')
    this.fileAccess = options.fileAccess ?? new JsonlFileAccessCoordinator()
    this.cacheMaxBytes = Math.max(
      1,
      Math.floor(options.cacheMaxBytes ?? DEFAULT_THREAD_RECORD_CACHE_MAX_BYTES)
    )
    this.metadataMirrorMaxBytes = Math.max(
      1,
      Math.floor(options.metadataMirrorMaxBytes ?? DEFAULT_METADATA_MIRROR_MAX_BYTES)
    )
    this.itemsMirrorMaxBytes = Math.max(
      1,
      Math.floor(options.itemsMirrorMaxBytes ?? DEFAULT_ITEMS_MIRROR_MAX_BYTES)
    )
    this.now = options.now ?? Date.now
  }

  invalidate(threadId: string): void {
    this.removeCachedRecord(threadId)
    this.removeMetadataMirror(threadId)
    this.removeItemsMirror(threadId)
  }

  clear(): void {
    this.cache.clear()
    this.cacheBytes = 0
    this.metadataMirrors.clear()
    this.metadataMirrorBytes = 0
    this.itemsMirrors.clear()
    this.itemsMirrorBytes = 0
  }

  evictIdle(maxIdleMs: number, now = this.now()): void {
    if (maxIdleMs <= 0) {
      this.clear()
      return
    }
    for (const [threadId, entry] of [...this.cache]) {
      if (now - entry.lastAccessedAt >= maxIdleMs) this.removeCachedRecord(threadId)
    }
    for (const [threadId, entry] of [...this.metadataMirrors]) {
      if (now - entry.lastAccessedAt >= maxIdleMs) this.removeMetadataMirror(threadId)
    }
    for (const [threadId, entry] of [...this.itemsMirrors]) {
      if (now - entry.lastAccessedAt >= maxIdleMs) this.removeItemsMirror(threadId)
    }
  }
  threadDir(threadId: string): string { return join(this.dataDir, threadId) }
  metadataPath(threadId: string): string { return join(this.threadDir(threadId), 'metadata.jsonl') }
  legacyThreadPath(threadId: string): string { return join(this.threadDir(threadId), 'thread.json') }
  messagesPath(threadId: string): string { return join(this.threadDir(threadId), 'messages.jsonl') }
  eventsPath(threadId: string): string { return join(this.threadDir(threadId), 'events.jsonl') }

  async readThread(threadId: string): Promise<ThreadRecord | null> {
    const [metadataSig, itemsSig] = await Promise.all([
      fileSignature(this.metadataPath(threadId)), fileSignature(this.messagesPath(threadId))
    ])
    const cached = this.cache.get(threadId)
    if (cached && cached.metadataSig === metadataSig && cached.itemsSig === itemsSig) {
      cached.lastAccessedAt = this.now()
      this.cache.delete(threadId)
      this.cache.set(threadId, cached)
      return cached.record
    }
    const metadata = await this.readLatestMetadata(threadId)
    const legacy = metadata ? null : await this.readLegacyThread(threadId)
    const source = metadata ?? legacy
    if (!source) return null
    const record = hydrateThreadItems(source, await this.loadItems(threadId), {
      preserveExistingItemsWhenNoFileItems: Boolean(legacy)
    })
    // Remember a rejected admission only for this exact pair of snapshots.
    // The hint lives and expires with the existing bounded metadata mirror.
    const mirror = this.metadataMirrors.get(threadId)
    if (mirror && metadata && mirror.record === metadata) {
      if (mirror.oversizedItemsSig === itemsSig) return record
      mirror.oversizedItemsSig = this.cacheRecord(threadId, { metadataSig, itemsSig, record })
        ? undefined : itemsSig
    } else {
      this.cacheRecord(threadId, { metadataSig, itemsSig, record })
    }
    return record
  }

  async readLatestMetadata(threadId: string): Promise<ThreadRecord | null> {
    const path = this.metadataPath(threadId)
    return this.fileAccess.withRead(path, async () => {
      const info = await stat(path).catch(() => null)
      if (!info) {
        this.removeMetadataMirror(threadId)
        return null
      }
      const mark = fileMark(info)
      const now = this.now()
      const mirror = touchBoundedMap(this.metadataMirrors, threadId)
      if (mirror && isContinuation(mirror, mark)) {
        mirror.lastAccessedAt = now
        if (mark.byteOffset === mirror.byteOffset) return mirror.record
        // Detach before mutating so accounting subtracts the prior byte total
        // and a mid-stream failure never leaves a half-folded mirror cached.
        this.removeMetadataMirror(threadId)
        const endOffset = await forEachJsonlTailLine(path, mirror.byteOffset, (line) => {
          foldMetadataLine(threadId, mirror, line)
        })
        finalizeMetadataMirror(mirror)
        mirror.oversizedItemsSig = undefined
        mirror.byteOffset = endOffset
        mirror.mtimeMs = mark.mtimeMs
        mirror.ctimeMs = mark.ctimeMs
        this.storeMetadataMirror(threadId, mirror)
        return mirror.record
      }
      const fresh: MetadataMirror = {
        ...mark,
        byteOffset: 0,
        recovered: new Map(),
        latest: null,
        record: null,
        bytes: 0,
        lastAccessedAt: now
      }
      const endOffset = await forEachJsonlTailLine(path, 0, (line) => {
        foldMetadataLine(threadId, fresh, line)
      })
      finalizeMetadataMirror(fresh)
      fresh.byteOffset = endOffset
      this.storeMetadataMirror(threadId, fresh)
      return fresh.record
    })
  }

  async readMetadata(threadId: string): Promise<ThreadRecord | null> {
    return (await this.readLatestMetadata(threadId)) ?? this.readLegacyThread(threadId)
  }

  cacheStats(): { entries: number; bytes: number; maxBytes: number } {
    return {
      entries: this.cache.size,
      bytes: this.cacheBytes,
      maxBytes: this.cacheMaxBytes
    }
  }

  memoryStats(): {
    records: BoundedCacheStats
    metadataMirrors: BoundedCacheStats
    itemsMirrors: BoundedCacheStats
  } {
    return {
      records: this.cacheStats(),
      metadataMirrors: {
        entries: this.metadataMirrors.size,
        bytes: this.metadataMirrorBytes,
        maxBytes: this.metadataMirrorMaxBytes
      },
      itemsMirrors: {
        entries: this.itemsMirrors.size,
        bytes: this.itemsMirrorBytes,
        maxBytes: this.itemsMirrorMaxBytes
      }
    }
  }

  private async readLegacyThread(threadId: string): Promise<ThreadRecord | null> {
    try {
      const parsed = ThreadSchemaReadable.safeParse(JSON.parse(await readFile(this.legacyThreadPath(threadId), 'utf-8')))
      return parsed.success ? parsed.data : null
    } catch { return null }
  }

  private async loadItems(threadId: string): Promise<TurnItem[]> {
    const path = this.messagesPath(threadId)
    return this.fileAccess.withRead(path, async () => {
      const info = await stat(path).catch(() => null)
      if (!info) {
        this.removeItemsMirror(threadId)
        return []
      }
      const mark = fileMark(info)
      const now = this.now()
      const mirror = touchBoundedMap(this.itemsMirrors, threadId)
      if (mirror && isContinuation(mirror, mark)) {
        mirror.lastAccessedAt = now
        if (mark.byteOffset === mirror.byteOffset) return materializeItems(mirror)
        this.removeItemsMirror(threadId)
        const endOffset = await forEachJsonlTailLine(path, mirror.byteOffset, (line, lineBytes) => {
          foldItemLine(mirror, line, lineBytes)
        })
        mirror.byteOffset = endOffset
        mirror.mtimeMs = mark.mtimeMs
        mirror.ctimeMs = mark.ctimeMs
        this.storeItemsMirror(threadId, mirror)
        return materializeItems(mirror)
      }
      const fresh: ItemsMirror = {
        ...mark,
        byteOffset: 0,
        byId: new Map(),
        itemBytes: new Map(),
        order: [],
        bytes: 0,
        lastAccessedAt: now
      }
      const endOffset = await forEachJsonlTailLine(path, 0, (line, lineBytes) => {
        foldItemLine(fresh, line, lineBytes)
      })
      fresh.byteOffset = endOffset
      this.storeItemsMirror(threadId, fresh)
      return materializeItems(fresh)
    })
  }

  private cacheRecord(
    threadId: string,
    entry: { metadataSig: string; itemsSig: string; record: ThreadRecord }
  ): boolean {
    // Replacing the hydrated record must preserve the incremental JSONL mirrors
    // just read, otherwise oversized threads (>cacheMaxBytes/2) thrash full
    // from-zero reparses on every read.
    this.removeCachedRecord(threadId)
    const bytes = threadRecordBytesUpTo(entry.record, this.cacheMaxBytes / 2)
    if (bytes > this.cacheMaxBytes / 2 || bytes > this.cacheMaxBytes) return false
    this.cache.set(threadId, { ...entry, bytes, lastAccessedAt: this.now() })
    this.cacheBytes += bytes
    while (
      this.cache.size > THREAD_RECORD_CACHE_LIMIT ||
      this.cacheBytes > this.cacheMaxBytes
    ) {
      const oldest = this.cache.keys().next().value
      if (oldest === undefined) break
      this.removeCachedRecord(oldest)
    }
    return true
  }

  private removeCachedRecord(threadId: string): void {
    const cached = this.cache.get(threadId)
    if (cached) this.cacheBytes = Math.max(0, this.cacheBytes - cached.bytes)
    this.cache.delete(threadId)
  }

  private storeMetadataMirror(threadId: string, mirror: MetadataMirror): void {
    this.removeMetadataMirror(threadId)
    mirror.bytes = mirror.record ? serializedBytes(mirror.record) : 0
    if (mirror.bytes > this.metadataMirrorMaxBytes) return
    this.metadataMirrors.set(threadId, mirror)
    this.metadataMirrorBytes += mirror.bytes
    while (
      this.metadataMirrors.size > METADATA_MIRROR_LIMIT ||
      this.metadataMirrorBytes > this.metadataMirrorMaxBytes
    ) {
      const oldest = this.metadataMirrors.keys().next().value
      if (oldest === undefined) break
      this.removeMetadataMirror(oldest)
    }
  }

  private removeMetadataMirror(threadId: string): void {
    const existing = this.metadataMirrors.get(threadId)
    if (existing) this.metadataMirrorBytes = Math.max(0, this.metadataMirrorBytes - existing.bytes)
    this.metadataMirrors.delete(threadId)
  }

  private storeItemsMirror(threadId: string, mirror: ItemsMirror): void {
    this.removeItemsMirror(threadId)
    if (mirror.bytes > this.itemsMirrorMaxBytes) return
    this.itemsMirrors.set(threadId, mirror)
    this.itemsMirrorBytes += mirror.bytes
    while (
      this.itemsMirrors.size > ITEMS_MIRROR_LIMIT ||
      this.itemsMirrorBytes > this.itemsMirrorMaxBytes
    ) {
      const oldest = this.itemsMirrors.keys().next().value
      if (oldest === undefined) break
      this.removeItemsMirror(oldest)
    }
  }

  private removeItemsMirror(threadId: string): void {
    const existing = this.itemsMirrors.get(threadId)
    if (existing) this.itemsMirrorBytes = Math.max(0, this.itemsMirrorBytes - existing.bytes)
    this.itemsMirrors.delete(threadId)
  }
}

/** JSON byte size, exact while within `limit`; stops early on a large hydrated history. */
export function threadRecordBytesUpTo(record: ThreadRecord, limit: number): number {
  let bytes = serializedBytes({ ...record, turns: record.turns.map((turn) => ({ ...turn, items: [] })) })
  for (const turn of record.turns) {
    if (bytes > limit) return bytes
    // The skeleton already counted this turn's empty `[]`.
    bytes += serializedArrayBytesUpTo(turn.items, limit - bytes) - 2
  }
  return bytes
}

function fileMark(info: { size: number; mtimeMs: number; ctimeMs: number; ino: number }): FileMark {
  return { ino: info.ino > 0 ? info.ino : null, byteOffset: info.size, mtimeMs: info.mtimeMs, ctimeMs: info.ctimeMs }
}

/**
 * True when the file can be read as a tail continuation of the mirror: same
 * inode (or inode unavailable) and grown-or-equal size. A shrunken file or an
 * inode swap (atomic compaction rename) forces a full re-read.
 */
function isContinuation(mirror: FileMark, mark: FileMark): boolean {
  if (mirror.ino !== null && mark.ino !== null && mirror.ino !== mark.ino) return false
  if (mark.byteOffset < mirror.byteOffset) return false
  // A same-size rewrite can even restore mtime. Check the change time as well.
  if (mark.byteOffset === mirror.byteOffset &&
    (mark.mtimeMs !== mirror.mtimeMs || mark.ctimeMs !== mirror.ctimeMs)) return false
  return true
}

function foldMetadataLine(
  threadId: string,
  mirror: MetadataMirror,
  line: string
): void {
  const trimmed = line.trim()
  if (!trimmed) return
  let entry: ThreadMetadataLine | undefined
  try {
    entry = JSON.parse(trimmed) as ThreadMetadataLine
  } catch {
    return
  }
  if (entry?.kind !== 'thread_metadata' || entry.thread?.id !== threadId) return
  const parsed = ThreadSchemaReadable.safeParse(entry.thread)
  if (!parsed.success) return
  accumulateTurnMetadata(mirror.recovered, parsed.data)
  mirror.latest = parsed.data
}

function finalizeMetadataMirror(mirror: MetadataMirror): void {
  mirror.record = mirror.latest
    ? normalizeThreadMetadataFromRecovered(mirror.latest, mirror.recovered)
    : null
}

function foldItemLine(mirror: ItemsMirror, line: string, lineBytes: number): void {
  const trimmed = line.trim()
  if (!trimmed) return
  try {
    const item = JSON.parse(trimmed) as TurnItem
    if (!item || typeof item !== 'object' || typeof item.id !== 'string' || !item.id) return
    if (!mirror.byId.has(item.id)) mirror.order.push(item.id)
    const previousBytes = mirror.itemBytes.get(item.id) ?? 0
    mirror.byId.set(item.id, item)
    mirror.itemBytes.set(item.id, lineBytes)
    mirror.bytes = Math.max(0, mirror.bytes - previousBytes + lineBytes)
  } catch {
    // A malformed complete line is skipped exactly like a full scan does;
    // an in-flight partial line is never consumed past its newline anyway.
  }
}

function materializeItems(mirror: ItemsMirror): TurnItem[] {
  return mirror.order.map((id) => mirror.byId.get(id)!)
}

async function fileSignature(path: string): Promise<string> {
  try {
    const info = await stat(path)
    return `${info.dev}:${info.ino}:${info.size}:${info.mtimeMs}:${info.ctimeMs}`
  } catch { return 'missing' }
}
