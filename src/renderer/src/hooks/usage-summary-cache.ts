export const USAGE_SUMMARY_FRESH_MS = 30 * 60 * 1000
const USAGE_SUMMARY_CACHE_MAX = 12

type UsageSummaryCacheEntry<T> = {
  value: T
  updatedAt: string
  lastAccessedAt: number
  revision?: number
  invalidated?: boolean
}

export type UsageSummaryCacheResult<T> = {
  value: T
  updatedAt: string
  stale: boolean
}

const entries = new Map<string, UsageSummaryCacheEntry<unknown>>()

/** A render-time lookup must not advance the LRU. Revisions invalidate in place, not by adding keys. */
export function peekUsageSummaryCache<T>(
  path: string,
  now = Date.now(),
  revision?: number
): UsageSummaryCacheResult<T> | null {
  const entry = entries.get(path) as UsageSummaryCacheEntry<T> | undefined
  if (!entry) return null
  const age = now - Date.parse(entry.updatedAt)
  return {
    value: entry.value,
    updatedAt: entry.updatedAt,
    stale: Boolean(entry.invalidated) || !Number.isFinite(age) || age < 0 || age >= USAGE_SUMMARY_FRESH_MS ||
      (revision !== undefined && revision !== (entry.revision ?? 0))
  }
}

export function readUsageSummaryCache<T>(
  path: string,
  now = Date.now(),
  revision?: number
): UsageSummaryCacheResult<T> | null {
  const entry = entries.get(path)
  if (entry) entry.lastAccessedAt = now
  return peekUsageSummaryCache<T>(path, now, revision)
}

export function invalidateUsageSummaryCache(path: string): void {
  const entry = entries.get(path)
  if (entry) entry.invalidated = true
}

export function writeUsageSummaryCache<T>(
  path: string,
  value: T,
  now = Date.now(),
  revision?: number
): UsageSummaryCacheResult<T> {
  const updatedAt = new Date(now).toISOString()
  entries.set(path, { value, updatedAt, lastAccessedAt: now, revision })
  pruneUsageSummaryCache()
  return { value, updatedAt, stale: false }
}

function pruneUsageSummaryCache(): void {
  while (entries.size > USAGE_SUMMARY_CACHE_MAX) {
    let oldestKey: string | undefined
    let oldestAccess = Number.POSITIVE_INFINITY
    for (const [key, entry] of entries) {
      if (entry.lastAccessedAt < oldestAccess) {
        oldestKey = key
        oldestAccess = entry.lastAccessedAt
      }
    }
    if (oldestKey === undefined) break
    entries.delete(oldestKey)
  }
}

export function resetUsageSummaryCacheForTests(): void {
  entries.clear()
}
