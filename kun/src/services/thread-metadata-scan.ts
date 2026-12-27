import type { ThreadRecord, ThreadSummary } from '../contracts/threads.js'
import type { ThreadStore } from '../ports/thread-store.js'

/**
 * Limit concurrent reads of the remaining candidates, including when a
 * previous Manager version does not support the optional prefilter.
 */
export const THREAD_METADATA_SCAN_CONCURRENCY = 16

type MetadataReader = Pick<ThreadStore, 'list' | 'get' | 'getMetadata' | 'settledRestartThreadIds'>

/**
 * One startup snapshot of thread metadata, shared by the restart sweeps.
 * Entries are a prefilter only: a sweep re-reads a thread before acting on
 * it, because an earlier sweep may already have changed that record.
 */
export type ThreadMetadataScan = {
  readonly summaries: readonly ThreadSummary[]
  /** Null when proven settled, missing or unreadable. Keep all IDs for post-recovery queue rechecks. */
  readonly metadata: ReadonlyMap<string, ThreadRecord | null>
}

/** Metadata-only read with the full record as fallback; failures read as null. */
export async function readThreadMetadata(
  store: Pick<ThreadStore, 'get' | 'getMetadata'>,
  threadId: string
): Promise<ThreadRecord | null> {
  try {
    return await (store.getMetadata?.(threadId) ?? store.get(threadId))
  } catch {
    return null
  }
}

/** List every thread (including side threads) and fully read all potential restart candidates. */
export async function scanThreadMetadata(
  store: MetadataReader,
  options: { concurrency?: number } = {}
): Promise<ThreadMetadataScan> {
  const summaries = await store.list({ includeSide: true })
  const metadata = new Map<string, ThreadRecord | null>()
  if (store.settledRestartThreadIds) {
    // Bound request size. A failed batch or an older Manager falls back to
    // the authoritative reads for this and all subsequent batches.
    for (let offset = 0; offset < summaries.length; offset += 512) {
      const ids = summaries.slice(offset, offset + 512).map(({ id }) => id)
      try {
        const settled = new Set(await store.settledRestartThreadIds(ids))
        for (const id of ids) if (settled.has(id)) metadata.set(id, null)
      } catch {
        break
      }
    }
  }
  let next = 0
  const workers = Math.min(
    Math.max(1, options.concurrency ?? THREAD_METADATA_SCAN_CONCURRENCY),
    summaries.length
  )
  await Promise.all(Array.from({ length: workers }, async () => {
    while (next < summaries.length) {
      const summary = summaries[next++]!
      if (metadata.has(summary.id)) continue
      metadata.set(summary.id, await readThreadMetadata(store, summary.id))
    }
  }))
  return { summaries, metadata }
}

/** Snapshot metadata when present in the scan; otherwise read it now. */
export async function scannedThreadMetadata(
  store: Pick<ThreadStore, 'get' | 'getMetadata'>,
  scan: ThreadMetadataScan,
  threadId: string
): Promise<ThreadRecord | null> {
  return scan.metadata.has(threadId)
    ? scan.metadata.get(threadId) ?? null
    : readThreadMetadata(store, threadId)
}
