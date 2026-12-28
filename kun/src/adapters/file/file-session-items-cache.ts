import type { TurnItem } from '../../contracts/items.js'
import { touchBoundedMap } from '../../shared/bounded-collection.js'
import { serializedArrayBytesUpTo, serializedBytes } from './file-session-jsonl.js'

export type ItemCacheWrite =
  /** A durable record: the item keeps its first-log position. */
  | 'durable'
  /** A persisted checkpoint: the item takes the live suffix's tail slot. */
  | 'live-tail'
  /** A throttled checkpoint: content only, the sidecar order did not move. */
  | 'live-content'

/**
 * Small bounded LRU cache for deduped item histories. The agent loop reloads
 * the full item history on every model step, so recently touched threads stay
 * in memory instead of re-reading and re-parsing messages.jsonl each time.
 *
 * The cached array mirrors cold-load order: entries below `canonicalCount` are
 * durable items in first-durable-occurrence order, and the suffix is live
 * checkpoints in checkpoint order (the order `live-items.json` keeps). A hit
 * therefore hashes to the same delegated-session history digest as a cold read.
 */
export class ItemsCache {
  private readonly items = new Map<string, TurnItem[]>()
  private readonly bytes = new Map<string, number>()
  private readonly versions = new Map<string, number>()
  private readonly canonicalCounts = new Map<string, number>()
  private readonly lastAccessedAt = new Map<string, number>()

  constructor(
    private readonly maxThreads: number,
    private readonly maxBytes: number,
    private readonly now: () => number = Date.now
  ) {}

  get(threadId: string): TurnItem[] | undefined {
    const value = this.items.get(threadId)
    if (value !== undefined) this.lastAccessedAt.set(threadId, this.now())
    return value
  }

  versionOf(threadId: string): number {
    return this.versions.get(threadId) ?? 0
  }

  bumpVersion(threadId: string): void {
    this.versions.set(threadId, this.versionOf(threadId) + 1)
  }

  /** A hit only changes recency, never the byte count or durable/live boundary. */
  touch(threadId: string): void {
    if (touchBoundedMap(this.items, threadId)) this.lastAccessedAt.set(threadId, this.now())
  }

  set(threadId: string, items: TurnItem[], canonicalCount?: number): boolean {
    if (canonicalCount === undefined && this.items.get(threadId) === items) {
      this.touch(threadId)
      return true
    }
    this.remove(threadId)
    const bytes = serializedArrayBytesUpTo(items, this.maxBytes / 2)
    return this.admit(threadId, items, bytes, canonicalCount ?? items.length)
  }

  setRewritten(threadId: string, items: TurnItem[], jsonl: string): void {
    this.remove(threadId)
    // Each JSONL newline becomes a comma except the last; add the brackets.
    const bytes = items.length === 0 ? 2 : Buffer.byteLength(jsonl, 'utf8') + 1
    if (bytes > this.maxBytes / 2) return
    this.admit(threadId, [...items], bytes, items.length)
  }

  private admit(threadId: string, items: TurnItem[], bytes: number, canonicalCount: number): boolean {
    if (bytes > this.maxBytes / 2 || bytes > this.maxBytes) return false
    this.items.set(threadId, items)
    this.bytes.set(threadId, bytes)
    this.canonicalCounts.set(threadId, Math.max(0, Math.min(canonicalCount, items.length)))
    this.lastAccessedAt.set(threadId, this.now())
    this.evictOverflow()
    return this.items.has(threadId)
  }

  /** Invalidate before promotion, including an append that succeeds but cleanup fails. */
  beforeDurableWrite(threadId: string, itemId: string): void {
    const index = this.items.get(threadId)?.findIndex((item) => item.id === itemId) ?? -1
    if (index >= 0 && index >= this.canonicalCount(threadId)) this.remove(threadId)
  }

  /**
   * Snapshot and evict before `finalizeLiveItem` writes to disk so a mid-write
   * failure still forces a cold reload, while a clean write can promote in O(N)
   * memory without re-parsing tens of MiB of `messages.jsonl`.
   */
  takePromotionSnapshot(threadId: string): { items: TurnItem[]; canonicalCount: number } | undefined {
    const cached = this.items.get(threadId)
    if (!cached) return undefined
    const snapshot = { items: [...cached], canonicalCount: this.canonicalCount(threadId) }
    this.remove(threadId)
    return snapshot
  }

  completePromotion(
    threadId: string,
    snapshot: { items: TurnItem[]; canonicalCount: number } | undefined,
    item: TurnItem
  ): void {
    if (!snapshot || this.items.has(threadId)) return
    const next = snapshot.items
    let canonicalCount = snapshot.canonicalCount
    const index = next.findIndex((existing) => existing.id === item.id)
    if (index < 0) {
      next.splice(canonicalCount, 0, item)
      canonicalCount += 1
    } else if (index < canonicalCount) {
      next[index] = item
    } else {
      next.splice(index, 1)
      next.splice(canonicalCount, 0, item)
      canonicalCount += 1
    }
    this.set(threadId, next, canonicalCount)
  }

  /**
   * Apply a durably persisted item. Its canonical position is the first time
   * the log saw its id, so an already-canonical item is replaced in place. A
   * live-only item just gained that position at the log tail, which an in-place
   * update cannot express: drop the cache and let the next load rebuild order.
   */
  applyItem(threadId: string, item: TurnItem): void {
    const cached = this.items.get(threadId)
    if (!cached) return
    const index = cached.findIndex((existing) => existing.id === item.id)
    if (index >= 0 && index >= this.canonicalCount(threadId)) {
      this.remove(threadId)
      return
    }
    if (index < 0) {
      // Canonical items stay a prefix: insert before any live suffix.
      const at = this.canonicalCount(threadId)
      this.replaceOrAppend(threadId, cached, -1, item)
      if (this.items.get(threadId) !== cached) return
      if (at < cached.length - 1) {
        cached.pop()
        cached.splice(at, 0, item)
      }
      this.canonicalCounts.set(threadId, at + 1)
      return
    }
    this.replaceOrAppend(threadId, cached, index, item)
  }

  /**
   * Apply a streaming checkpoint. Cold reads overlay the live suffix in
   * `live-items.json` order, replacing a canonical item in place unless it is
   * already terminal, so the warm cache must follow the same rule.
   */
  applyLiveItem(threadId: string, item: TurnItem, mode: ItemCacheWrite = 'live-tail'): void {
    const cached = this.items.get(threadId)
    if (!cached) return
    const index = cached.findIndex((existing) => existing.id === item.id)
    if (index < 0) {
      this.replaceOrAppend(threadId, cached, -1, item)
      return
    }
    if (index < this.canonicalCount(threadId)) {
      const status = cached[index]!.status
      if (status === 'completed' || status === 'failed' || status === 'aborted') return
      this.replaceOrAppend(threadId, cached, index, item)
      return
    }
    if (mode === 'live-content' || index === cached.length - 1) {
      this.replaceOrAppend(threadId, cached, index, item)
      return
    }
    // A persisted checkpoint rewrites the sidecar with filter-then-push.
    this.replaceOrAppend(threadId, cached, index, item)
    if (this.items.get(threadId) !== cached) return
    cached.splice(index, 1)
    cached.push(item)
  }

  remove(threadId: string): void {
    this.items.delete(threadId)
    this.bytes.delete(threadId)
    this.canonicalCounts.delete(threadId)
    this.lastAccessedAt.delete(threadId)
  }

  removeAll(threadId: string): void {
    this.remove(threadId)
    this.versions.delete(threadId)
  }

  evictIdle(maxIdleMs: number, now = this.now()): void {
    for (const [threadId, accessedAt] of [...this.lastAccessedAt]) {
      if (maxIdleMs <= 0 || now - accessedAt >= maxIdleMs) this.remove(threadId)
    }
  }

  clear(): void {
    this.items.clear()
    this.bytes.clear()
    this.versions.clear()
    this.canonicalCounts.clear()
    this.lastAccessedAt.clear()
  }

  stats(): { entries: number; bytes: number; maxBytes: number } {
    return { entries: this.items.size, bytes: this.totalBytes(), maxBytes: this.maxBytes }
  }

  private canonicalCount(threadId: string): number {
    return this.canonicalCounts.get(threadId) ?? 0
  }

  private replaceOrAppend(
    threadId: string,
    cached: TurnItem[],
    index: number,
    item: TurnItem
  ): void {
    const previousBytes = this.bytes.get(threadId) ?? 0
    const nextBytes = index >= 0
      ? previousBytes - serializedBytes(cached[index]) + serializedBytes(item)
      : previousBytes + serializedBytes(item) + (cached.length > 0 ? 1 : 0)
    if (nextBytes > this.maxBytes / 2 || nextBytes > this.maxBytes) {
      this.remove(threadId)
      return
    }
    if (index >= 0) cached[index] = item
    else cached.push(item)
    this.bytes.set(threadId, nextBytes)
    this.touch(threadId)
    this.evictOverflow()
  }

  private totalBytes(): number {
    let total = 0
    for (const bytes of this.bytes.values()) total += bytes
    return total
  }

  private evictOverflow(): void {
    while (this.items.size > this.maxThreads || this.totalBytes() > this.maxBytes) {
      const oldest = this.items.keys().next().value
      if (oldest === undefined) break
      this.remove(oldest)
    }
  }
}
