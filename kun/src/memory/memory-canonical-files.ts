import { cleanForgottenTimeline, isTimelineMarker, readTimelineProjection, removeTimeline } from './memory-timeline-files.js'
import { assertLegacyIndex } from '../shared/native-store-boundary.js'
import { lstat, mkdir, readFile, readdir, rm } from 'node:fs/promises'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { atomicWriteFile } from '../adapters/file/atomic-write.js'
import { applyPosixMode } from '../security/posix-permissions.js'
import type { MemoryRecord } from '../contracts/memory.js'
import { applyMemoryForgetting, forgottenBodyMatcher, readMemoryForgetting, type MemoryForgettingLedger } from './memory-forgetting.js'
import { memoryParents } from './memory-impact.js'
import { MemoryRevisionConflictError } from './memory-revisions.js'
import { canonicalMemoryHash, normalizeMemoryRecord } from './memory-record-normalizer.js'

const SAFE_MEMORY_ID = /^[A-Za-z][A-Za-z0-9_-]{0,127}$/u

export type CanonicalMemoryReadResult = {
  records: MemoryRecord[]
  malformedIds: string[]
  totalFiles: number
  truncated: boolean
}

/** Once per owner, under the mutation queue. Don't advance the revision of an
 * interrupted forget: the original CAS must still be usable for explicit retry. */
export async function recoverForgottenTimelineBodies(root: string) {
  const dir = join(root, 'timelines-v1')
  if (!await lstat(dir).then(stat => stat.isDirectory(), () => false)) return
  const ledger = await readMemoryForgetting(root)
  const forgotten = new Set(ledger.barriers.filter(b => !b.erased).map(b => b.memoryId))
  if (!forgotten.size) return
  for (const id of await readdir(dir)) {
    if (!forgotten.has(id)) continue
    try {
      const result = await readCanonicalMemoryRecord(root, id, Date.now())
      if (!result.ok || !result.record.timelineManaged) continue
      const matches = forgottenBodyMatcher(ledger, result.record)
      if (matches) await cleanForgottenTimeline(root, memoryRecordPath(root, id), result.record, matches)
    } catch {
      // Keep the barrier and retry evidence intact. Explicit cleanup reports the error.
    }
  }
}

export async function readCanonicalMemoryDirectory(
  rootDir: string,
  options: { maxFiles?: number; nowMs?: number } = {}
): Promise<CanonicalMemoryReadResult> {
  return scanDirectory(rootDir, options, false)
}

/** Destructive operations need the complete graph, including hidden intermediate nodes. */
export async function readMemoryImpactRecords(rootDir: string, nowMs = Date.now()): Promise<MemoryRecord[]> {
  const scan = await scanDirectory(rootDir, { nowMs }, true)
  if (scan.truncated || scan.malformedIds.length) throw new MemoryRevisionConflictError(
    'memory impact unavailable; cannot verify all derived records. Restore unreadable records and retry.')
  return scan.records
}

async function scanDirectory(rootDir: string, options: { maxFiles?: number; nowMs?: number }, impact: boolean) {
  await ensureMemoryRoot(rootDir)
  const nowMs = options.nowMs ?? Date.now()
  const maxFiles = Math.max(0, Math.floor(options.maxFiles ?? Number.MAX_SAFE_INTEGER))
  const forgetting = await readMemoryForgetting(rootDir)
  // Finish interrupted irreversible erasure before any rebuild can read old content.
  const erased = new Set(forgetting.barriers.filter(b => b.erased).map(b => b.memoryId))
  if (!impact) for (const id of erased) await purgeCanonicalMemoryRecord(rootDir, id)
  const entries = (await readdir(rootDir))
    .filter((entry) => entry.endsWith('.json') && !erased.has(entry.slice(0, -5)))
    .sort((left, right) => left.localeCompare(right))
  const selected = entries.slice(0, maxFiles)
  // Limit I/O concurrency, not the searchable corpus. Filter after collecting all edges.
  const records: MemoryRecord[] = []
  const malformedIds: string[] = []
  for (let offset = 0; offset < selected.length; offset += 64) {
    const parsed = await Promise.all(selected.slice(offset, offset + 64).map(async (entry) => {
      const identifier = entry.slice(0, -'.json'.length)
      try {
        return await readCanonicalMemoryRecord(rootDir, identifier, nowMs)
      } catch {
        return { ok: false as const, identifier, reason: 'invalid-json' }
      }
    }))
    for (const result of parsed) {
      if (!result.ok) {
        if (malformedIds.length < 64) malformedIds.push(result.identifier)
        continue
      }
      records.push(result.record)
    }
  }
  const truncated = entries.length > selected.length
  if (impact) {
    const known = new Set([...records.map(r => r.id), ...forgetting.barriers.map(b => b.memoryId)])
    for (const record of records) {
      if ([...memoryParents(record)].some(id => !known.has(id))) {
        throw new MemoryRevisionConflictError('memory impact unavailable; missing source record')
      }
    }
  }
  return {
    records: impact ? records : await visibleCanonicalRecords(rootDir, forgetting, records, nowMs, !truncated),
    malformedIds,
    totalFiles: entries.length,
    truncated
  }
}

export async function readCanonicalMemoryRecord(rootDir: string, id: string, nowMs: number | (() => number)) {
  const value = JSON.parse(await readFile(memoryRecordPath(rootDir, id), 'utf8')) as unknown
  const result = normalizeMemoryRecord(value, id)
  if (!result.ok) return result
  if (result.record.id !== id || result.record.timelineManaged || result.record.timelineUnresolved || result.record.timelineBodyUnavailable ||
      result.record.timelineFrom !== undefined || result.record.timelineUntil !== undefined || result.record.timelinePending !== undefined) {
    return { ok: false as const, identifier: id, reason: 'invalid canonical record' }
  }
  if (!isTimelineMarker(result.record)) return result
  return { ok: true as const, record: await readTimelineProjection(rootDir, result.record, typeof nowMs === 'function' ? nowMs() : nowMs) }
}

/** Follow only explicit lineage, never text matches. Pre-fix ledgers can omit a whole
 * branch. A candidate read (SQLite, by-ID, relation) may not include its parents. */
export async function visibleCanonicalRecords(root: string, ledger: MemoryForgettingLedger,
  records: MemoryRecord[], nowMs: number | (() => number), complete = false): Promise<MemoryRecord[]> {
  if (!ledger.barriers.length) return records
  const fenced = new Set(ledger.barriers.map(b => b.memoryId))
  const nodes = new Map(records.map(r => [r.id, r]))
  const descendants = new Map<string, string[]>()
  const hidden = new Set<string>()
  // Map iteration also visits ancestors added during traversal; cycles terminate by ID.
  for (const record of nodes.values()) {
    if (fenced.has(record.id)) continue
    if (!applyMemoryForgetting(ledger, record)) { hidden.add(record.id); continue }
    for (const parent of memoryParents(record)) {
      if (fenced.has(parent)) continue // already checked the conversation-scoped barrier
      if (!nodes.has(parent) && !hidden.has(parent)) {
        const loaded = !complete && await readCanonicalMemoryRecord(root, parent, nowMs).catch(() => undefined)
        if (loaded && loaded.ok) nodes.set(parent, loaded.record)
        else hidden.add(parent)
      }
      const children = descendants.get(parent) ?? []
      children.push(record.id)
      descendants.set(parent, children)
    }
  }
  for (const id of hidden) for (const child of descendants.get(id) ?? []) hidden.add(child)
  return records.flatMap(record => {
    if (hidden.has(record.id)) return []
    const visible = fenced.has(record.id) ? applyMemoryForgetting(ledger, record) : record
    return visible ? [visible] : []
  })
}

export async function readCanonicalMemoryRecordHashes(
  rootDir: string,
  ids: readonly string[], nowMs = Date.now()
): Promise<Map<string, string>> {
  const hashes = new Map<string, string>()
  // Compare the same logical tombstones as the snapshot, even after an interrupted cleanup.
  const forgetting = await readMemoryForgetting(rootDir)
  const records: MemoryRecord[] = []
  await Promise.all(ids.map(async (id) => {
    try {
      const normalized = await readCanonicalMemoryRecord(rootDir, id, nowMs)
      if (normalized.ok) records.push(normalized.record)
    } catch {
      // Missing, malformed, or unsafe id: omit from the map so the caller skips the record.
    }
  }))
  for (const record of await visibleCanonicalRecords(rootDir, forgetting, records, nowMs)) {
    hashes.set(record.id, canonicalMemoryHash(record))
  }
  return hashes
}

export async function writeCanonicalMemoryRecord(rootDir: string, record: MemoryRecord): Promise<void> {
  await ensureMemoryRoot(rootDir)
  if (record.timelineManaged) throw new Error('cannot persist a memory timeline projection')
  await atomicWriteFile(memoryRecordPath(rootDir, record.id), JSON.stringify(record, null, 2))
}

export async function purgeCanonicalMemoryRecord(rootDir: string, id: string): Promise<void> {
  const path = memoryRecordPath(rootDir, id)
  await removeTimeline(rootDir, id)
  await rm(path, { force: true })
}

export function memoryRecordPath(rootDir: string, id: string): string {
  if (!SAFE_MEMORY_ID.test(id)) throw new Error(`invalid memory id: ${id}`)
  const root = resolve(rootDir)
  const target = resolve(root, `${id}.json`)
  const pathRelative = relative(root, target)
  if (!pathRelative || pathRelative === '.' || pathRelative === '..' || pathRelative.startsWith(`..${sep}`)) {
    throw new Error('memory record path must stay below the canonical memory directory')
  }
  return target
}

export function assertSafeMemoryIndexPath(dataDir: string, sqlitePath: string): string {
  const root = resolve(dataDir)
  const target = resolve(sqlitePath)
  const pathRelative = relative(root, target)
  if (!pathRelative || pathRelative === '.' || pathRelative === '..' || pathRelative.startsWith(`..${sep}`)) {
    throw new Error('memory index path must stay below the configured data directory')
  }
  if (dirname(target) !== root || !target.endsWith('.sqlite3')) {
    throw new Error('memory index must be a .sqlite3 file directly below the configured data directory')
  }
  assertLegacyIndex(root, target)
  return target
}

async function ensureMemoryRoot(rootDir: string): Promise<void> {
  await mkdir(rootDir, { recursive: true, mode: 0o700 })
  await applyPosixMode(rootDir, 0o700)
}
