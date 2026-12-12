import { mkdir, readFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { z } from 'zod'
import { atomicWriteFile } from '../adapters/file/atomic-write.js'
import { withManagerDataMutex } from '../manager/data-mutex.js'
import { applyPosixMode } from '../security/posix-permissions.js'

/**
 * Shared helpers for the per-team ADE JSON files. Reads are schema-validated;
 * a corrupt file is logged and treated as absent so a damaged control-plane
 * file can never wedge the manager thread itself (acceptance). Destructive
 * operations use strict reads: a failed read is not proof of an empty store.
 */
export async function readAdeJson<S extends z.ZodType, F = null>(
  path: string,
  schema: S,
  fallback: () => z.infer<S> | F,
  strict = false
): Promise<z.infer<S> | F> {
  let contents: string
  try {
    contents = await readFile(path, 'utf8')
  } catch (error) {
    if (isMissingFile(error)) return fallback()
    if (strict) throw error
    console.warn(`[kun] ade store read failed path=${path}:`, error)
    return fallback()
  }
  try {
    return schema.parse(JSON.parse(contents) as unknown)
  } catch (error) {
    if (strict) throw error
    console.warn(`[kun] ade store discarded corrupt file path=${path}:`, error)
    return fallback()
  }
}

export async function writeAdeJson(path: string, value: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 })
  await applyPosixMode(dirname(path), 0o700)
  await atomicWriteFile(path, `${JSON.stringify(value, null, 2)}\n`, {
    durable: true,
    allowDirectWriteFallback: false
  })
}

/** Serialize mutations for one manager's team data across Runtime processes. */
export function withAdeTeamMutex<T>(teamId: string, operation: () => Promise<T>): Promise<T> {
  return withManagerDataMutex(`ade-team:${teamId}`, () => operation())
}

function isMissingFile(error: unknown): boolean {
  return Boolean(error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT')
}

/** Creation owns capacity until persistence; never acquire this from the team mutex. */
export function withAdeCreationMutex<T>(teamId: string, operation: () => Promise<T>): Promise<T> {
  return withManagerDataMutex(`ade-create:${teamId}`, () => operation())
}

/** Serialize admission for one worker, independently of team control/notice writes. */
export function withAdeDeliveryMutex<T>(teamId: string, workerId: string, operation: () => Promise<T>): Promise<T> {
  return withManagerDataMutex(`ade-deliver:${teamId}:${workerId}`, () => operation())
}

/**
 * Keep an ADE JSON array within its Zod `.max(...)` schema bound so long
 * sessions never grow past the limit and trigger `readAdeJson` corrupt-file
 * wipes. Drops only the oldest prunable (terminal/released/acked) entries
 * first so live work is preserved.
 */
export function pruneBoundedAdeRecords<T>(
  records: readonly T[],
  max: number,
  isPrunable: (record: T) => boolean,
  sortTimestamp: (record: T) => string,
  options?: { enforceHardCap?: boolean }
): T[] {
  if (records.length <= max) return [...records]
  const excess = records.length - max
  const candidates = records
    .map((record, index) => ({ record, index }))
    .filter(({ record }) => isPrunable(record))
    .sort((left, right) => {
      const cmp = sortTimestamp(left.record).localeCompare(sortTimestamp(right.record))
      return cmp !== 0 ? cmp : left.index - right.index
    })
  const drop = new Set(candidates.slice(0, excess).map((entry) => entry.index))
  const kept = records.filter((_, index) => !drop.has(index))
  if (kept.length <= max || options?.enforceHardCap === false) return kept
  const overflow = kept.length - max
  const fallbackDrop = new Set(
    kept
      .map((record, index) => ({ record, index }))
      .sort((left, right) => {
        const cmp = sortTimestamp(left.record).localeCompare(sortTimestamp(right.record))
        return cmp !== 0 ? cmp : left.index - right.index
      })
      .slice(0, overflow)
      .map((entry) => entry.index)
  )
  return kept.filter((_, index) => !fallbackDrop.has(index))
}
