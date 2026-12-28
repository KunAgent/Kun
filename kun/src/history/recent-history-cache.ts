import { stat } from 'node:fs/promises'
import type { CodexSessionSummary } from '../contracts/history-reference.js'

export async function fileVersion(path: string): Promise<string> {
  const s = await stat(path, { bigint: true })
  return [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].join(':')
}

/** A missing directory means no sessions; a failed read is not a successful empty refresh. */
export function checkDiscoveryError(error: unknown): void {
  const { code, errcode } = error as NodeJS.ErrnoException & { errcode?: number }
  if (['EAGAIN', 'EBUSY', 'EMFILE', 'ENFILE', 'EIO', 'ETIMEDOUT', 'EACCES', 'EPERM'].includes(code ?? '') ||
      (code === 'ERR_SQLITE_ERROR' && [5, 6, 10, 14].includes((errcode ?? 0) & 0xff))) throw error
}

/** SQLite can commit without touching the main file until the next checkpoint. */
export async function databaseVersion(path: string): Promise<string> {
  const wal = await fileVersion(`${path}-wal`).catch(error => {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    return '-'
  })
  return `${await fileVersion(path)}|${wal}`
}

// One shared LRU budget for all automatic discoveries. Never retain a database handle,
// a parsed transcript, or even a substring backed by a large original prompt.
const budget = 1024 * 1024
const cache = new Map<string, { version: string; rows: CodexSessionSummary[]; bytes: number; until: number }>()
let used = 0
export function recentSummaries(key: string, version: string): CodexSessionSummary[] | undefined {
  const hit = cache.get(key)
  if (!hit || hit.version !== version || hit.until <= Date.now()) return undefined
  cache.delete(key)
  cache.set(key, hit)
  return hit.rows.map(row => ({ ...row }))
}

export function rememberSummaries(key: string, version: string, rows: CodexSessionSummary[], maxAgeMs = Infinity): void {
  const json = JSON.stringify(rows)
  const bytes = 256 + 384 * rows.length + 2 * (key.length + version.length + json.length)
  if (bytes > budget) return
  used -= cache.get(key)?.bytes ?? 0
  cache.delete(key)
  cache.set(key, { version, rows: JSON.parse(json), bytes, until: Date.now() + maxAgeMs })
  used += bytes
  while (used > budget || cache.size > 512) {
    const oldest = cache.keys().next().value!
    used -= cache.get(oldest)!.bytes
    cache.delete(oldest)
  }
}
