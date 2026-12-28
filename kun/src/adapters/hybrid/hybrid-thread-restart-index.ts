import { open, stat } from 'node:fs/promises'
import type { BigIntStats } from 'node:fs'
import type { Database } from 'better-sqlite3'
import { isSafeThreadId } from '../../contracts/thread-id.js'
import { ThreadSchemaReadable } from '../../contracts/threads.js'
import { latestExecutedTurn } from '../../domain/queue-execution-state.js'
import type { JsonlFileAccessCoordinator } from '../file/jsonl-file-access.js'

const TAIL_BYTES = 128 * 1024
const READ_CONCURRENCY = 16

// A cache hit can only rule out work. Never cache positive decisions, time
// windows, or thread bodies. Bump the prefix when recovery predicates change.
function stamp(info: BigIntStats): string {
  return `1:${info.dev}:${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`
}

/**
 * The last complete snapshot owns turn membership, status and steering.
 * Older snapshots supply missing model/attachment details during full reads,
 * never those recovery fields. Only use an unambiguous, validated last line
 * to rule out work. All other cases go through the normal folding reader.
 */
async function settledTail(path: string, id: string, size: number): Promise<boolean> {
  const handle = await open(path, 'r')
  try {
    const length = Math.min(size, TAIL_BYTES)
    const tail = Buffer.allocUnsafe(length)
    const { bytesRead } = await handle.read(tail, 0, length, size - length)
    if (bytesRead !== length || tail[length - 1] !== 10) return false
    const start = tail.lastIndexOf(10, length - 2) + 1
    if (start === 0 && length !== size) return false
    const entry = JSON.parse(tail.toString('utf8', start, length - 1))
    if (entry?.kind !== 'thread_metadata' || entry.version !== 1 || entry.thread?.id !== id) return false
    const parsed = ThreadSchemaReadable.safeParse(entry.thread)
    if (!parsed.success) return false
    const thread = parsed.data
    if (thread.status === 'running' || latestExecutedTurn(thread)?.status === 'failed') return false
    const seen = new Set<string>()
    for (const turn of thread.turns) {
      if (seen.has(turn.id) || turn.status === 'running' || turn.status === 'queued' ||
          turn.admissionPending || turn.steeringDeliveries?.some((entry) => !entry.delivered)) return false
      seen.add(turn.id)
    }
    return true
  } finally {
    await handle.close()
  }
}

/** The Manager owns the cache. No SQLite transaction spans asynchronous file reads. */
export async function settledRestartThreadIds(
  db: Database,
  access: JsonlFileAccessCoordinator,
  metadataPath: (id: string) => string,
  ids: string[]
): Promise<string[]> {
  const lookup = db.prepare('SELECT metadata_stamp FROM thread_restart_settled WHERE thread_id = ?').pluck()
  const settled: string[] = []
  const updates = new Map<string, string>()
  let next = 0
  await Promise.all(Array.from({ length: Math.min(ids.length, READ_CONCURRENCY) }, async () => {
    while (next < ids.length) {
      const id = ids[next++]!
      if (!isSafeThreadId(id)) continue
      const path = metadataPath(id)
      try {
        await access.withRead(path, async () => {
          const info = await stat(path, { bigint: true })
          if (!info.isFile() || info.size < 2n || info.size > Number.MAX_SAFE_INTEGER) return
          const current = stamp(info)
          if (info.ino === 0n || lookup.get(id) !== current) {
            if (!await settledTail(path, id, Number(info.size))) return
            if (stamp(await stat(path, { bigint: true })) !== current) return
            if (info.ino !== 0n) updates.set(id, current)
          }
          settled.push(id)
        })
      } catch {
        // Includes legacy thread.json, malformed tails and concurrent replacement.
      }
    }
  }))
  if (updates.size) {
    const write = db.prepare(`INSERT INTO thread_restart_settled(thread_id, metadata_stamp)
      SELECT id, ? FROM threads WHERE id = ?
      ON CONFLICT(thread_id) DO UPDATE SET metadata_stamp = excluded.metadata_stamp`)
    db.transaction(() => {
      for (const [id, value] of updates) write.run(value, id)
    })()
  }
  return settled
}
