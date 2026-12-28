import { assertLegacyStoreRoot } from '../../shared/native-store-boundary.js'
import { appendFile, mkdir, stat } from 'node:fs/promises'
import { bindItemHistoryVersion, advanceItemHistoryVersion } from './file-session-history-version.js'
import type { FileSessionStoreOptions } from './file-session-store-options.js'
import { readLatestContextSnapshot } from './file-session-context-snapshot.js'
import { readLatestHarnessSessionState } from './file-session-harness-state.js'
import { performance } from 'node:perf_hooks'
import { join, resolve } from 'node:path'
import type {
  EventHistoryPage, EventHistoryPageOptions, ItemHistoryPage, ItemHistoryPageOptions,
  ItemHistoryCompactionResult, ItemHistoryCommit, ItemHistorySnapshot, ItemTextSearchOptions,
  LiveItemCheckpoint,
  SessionArchiveInput,
  SessionArchiveResult,
  SessionLatestUsageSnapshot,
  SessionStore,
  SessionUsageQueryOptions,
  SessionUsageRecord
} from '../../ports/session-store.js'
import type { RuntimeEvent } from '../../contracts/events.js'
import type { TurnItem } from '../../contracts/items.js'
import { assertSafeThreadId, isSafeThreadId } from '../../contracts/thread-id.js'
import type { AgentSession } from '../../domain/session.js'
import { DEFAULT_EVENT_REPLAY_MAX_RECORD_BYTES, readLatestItemsFromJsonl, warnUsageCompaction } from './file-session-jsonl.js'
import { ItemsCache, type ItemCacheWrite } from './file-session-items-cache.js'
import { atomicWriteFile } from './atomic-write.js'
import { readSessionSnapshot, writeSessionSnapshot } from './session-snapshot.js'
import { isPathBelowDirectory } from './path-containment.js'
import { SessionCompactionScheduler } from './session-compaction-scheduler.js'
import { searchItemTextFile } from './file-session-text-search.js'
import { writeSessionArchive } from './session-history-archive.js'
import { FileSessionUsageMaintenance, sessionDirectoryExists } from './file-session-usage-compaction.js'
import { FileSessionUsageIndex } from './file-session-usage-index.js'
import { listThreadDirs, loadLatestUsageSnapshotsFromIndex, loadUsageRecordsFromIndex } from './file-session-usage-read.js'
import { JsonlFileAccessCoordinator } from './jsonl-file-access.js'
import { serializeRuntimeEvent } from '../event-serialization.js'
import { loadIndexedLiveItemPageFromStore } from './file-session-page.js'
import { loadSingleDurableTurnProof } from './file-session-native-proof.js'
import { FileSessionLiveItems, overlayLiveItems, readRecoveredLiveItems, readRecoveredLiveSnapshot, serializeItemRecord, serializeItemRecords } from './file-session-live-items.js'
import { FileSessionLiveCheckpointCoordinator } from './file-session-live-checkpoint-coordinator.js'
import { FileSessionItemIndex } from './file-session-item-index.js'
import { readRecentItemForUpdate } from './file-session-item-tail.js'
import { compactFileSessionItems } from './file-session-item-compaction.js'
import { loadFileSessionHighestSeq } from './file-session-highest-seq.js'
import { makeHighestSeqCacheWriter } from './file-session-highest-seq-cache-writer.js'
import { ensureEventTailReady } from './file-session-event-tail.js'
import { FileSessionEventHistory, createFileSessionEventSubsystem, type FileSessionEventSubsystem, type FileSessionEventSubsystemHost } from './file-session-event-replay.js'
import { FileSessionEventRetention } from './file-session-event-retention.js'
import { FileSessionEventsSizeTracker } from './file-session-events-size-tracker.js'
import { UsageCompactionDebtTracker } from './file-session-usage-debt.js'
import {
  clearCursorCheckpointState, loadCursorCheckpoint,
  persistCursorCheckpointEvent, resetCursorCheckpointState
} from './file-session-cursor-checkpoint.js'
import { FileSessionRevisionCache } from './file-session-revision-cache.js'
import { addBoundedSet, type BoundedCacheStats } from '../../shared/bounded-collection.js'
export { DEFAULT_EVENT_REPLAY_MAX_RECORD_BYTES, readLatestItemsFromJsonl } from './file-session-jsonl.js'
const DEFAULT_USAGE_EVENT_COMPACTION_MAX_BYTES = 5 * 1024 * 1024
const DEFAULT_USAGE_EVENT_RETENTION_DAYS = 365
const DEFAULT_EVENT_HISTORY_MAX_BYTES = 64 * 1024 * 1024
const DEFAULT_EVENT_HISTORY_RETAIN_BYTES = 48 * 1024 * 1024
const SLOW_LOAD_ITEMS_LOG_MS = 1_000

const ITEMS_CACHE_MAX_THREADS = 4
const DEFAULT_ITEMS_CACHE_MAX_BYTES = 16 * 1024 * 1024
const DEFAULT_ITEM_HISTORY_COMPACTION_MIN_BYTES = 4 * 1024 * 1024
// Keep lock-free content-search reads well below the compaction threshold.
const DEFAULT_ITEM_TEXT_SEARCH_MAX_BYTES = 512 * 1024
const ITEM_HISTORY_REVISION_MAX_THREADS = 512
const EVENT_HISTORY_REVISION_MAX_THREADS = 512
const VERIFIED_EVENT_TAILS_MAX_THREADS = 512

/**
 * File-backed session store for per-thread append-only JSONL logs and the
 * canonical small session snapshot.
 */
export class FileSessionStore implements SessionStore {
  readonly itemHistoryVersion = bindItemHistoryVersion((id) => this.messagesPath(id))
  private readonly dataDir: string
  private readonly usageEventCompaction: {
    maxBytes: number
    retentionDays: number
    nowIso: () => string
  }
  private readonly itemsCache: ItemsCache
  private readonly itemHistoryCompactionMinBytes: number
  private readonly itemHistoryRevisions = new FileSessionRevisionCache(ITEM_HISTORY_REVISION_MAX_THREADS)
  private readonly eventHistoryRevisions = new FileSessionRevisionCache(EVENT_HISTORY_REVISION_MAX_THREADS)
  private readonly highestSeqCache = new Map<string, { seq: number; size: number; mtimeMs: number | null }>()
  private readonly cacheHighestSeq = makeHighestSeqCacheWriter(this.highestSeqCache)
  private readonly eventsSizeTracker = new FileSessionEventsSizeTracker((threadId) => this.eventsPath(threadId))
  private readonly writeQueues = new Map<string, Promise<unknown>>()
  private readonly pendingItemReads = new Map<string, Promise<TurnItem[]>>()
  private readonly compactionScheduler: SessionCompactionScheduler
  private readonly usageIndex: FileSessionUsageIndex
  private readonly fileAccess: JsonlFileAccessCoordinator
  readonly liveItems = new FileSessionLiveItems()
  private readonly liveCheckpoints: FileSessionLiveCheckpointCoordinator
  private readonly itemIndex = new FileSessionItemIndex()
  private readonly verifiedEventTails = new Set<string>()
  private readonly eventIndexRebuild: FileSessionEventSubsystem['eventIndexRebuild']
  private readonly eventHistory: FileSessionEventHistory
  private readonly eventRetention: FileSessionEventRetention
  private readonly usageCompactionDebt: UsageCompactionDebtTracker
  private readonly usageMaintenance: FileSessionUsageMaintenance

  constructor(options: FileSessionStoreOptions) {
    assertLegacyStoreRoot(options.dataDir)
    this.dataDir = resolve(options.dataDir, 'threads')
    this.fileAccess = options.fileAccess ?? new JsonlFileAccessCoordinator()
    this.liveCheckpoints = new FileSessionLiveCheckpointCoordinator(this)
    const events = createFileSessionEventSubsystem(this as unknown as FileSessionEventSubsystemHost)
    this.eventHistory = events.eventHistory
    this.eventIndexRebuild = events.eventIndexRebuild
    this.usageIndex = new FileSessionUsageIndex(
      this.dataDir,
      async function* (this: FileSessionStore, threadId: string, sinceSeq: number) {
        for await (const event of this.iterateEventsSince(threadId, sinceSeq)) {
          if (event.kind === 'usage') yield event
        }
      }.bind(this)
    )
    this.itemsCache = new ItemsCache(ITEMS_CACHE_MAX_THREADS, Math.max(1, Math.floor(
      options.itemsCacheMaxBytes ?? DEFAULT_ITEMS_CACHE_MAX_BYTES
    )))
    this.itemHistoryCompactionMinBytes = Math.max(1, Math.floor(
      options.itemHistoryCompactionMinBytes ?? DEFAULT_ITEM_HISTORY_COMPACTION_MIN_BYTES
    ))
    this.eventRetention = new FileSessionEventRetention({
      maxBytes: options.eventHistoryCompaction?.maxBytes ?? DEFAULT_EVENT_HISTORY_MAX_BYTES,
      retainBytes: options.eventHistoryCompaction?.retainBytes ?? DEFAULT_EVENT_HISTORY_RETAIN_BYTES,
      maxRecordBytes: DEFAULT_EVENT_REPLAY_MAX_RECORD_BYTES,
      pathFor: (threadId) => this.eventsPath(threadId),
      trim: (threadId, floor) => this.eventHistory.trim(threadId, floor)
    })
    this.usageEventCompaction = {
      maxBytes: Math.max(1, Math.floor(
        options.usageEventCompaction?.maxBytes ?? DEFAULT_USAGE_EVENT_COMPACTION_MAX_BYTES
      )),
      retentionDays: Math.max(1, Math.floor(
        options.usageEventCompaction?.retentionDays ?? DEFAULT_USAGE_EVENT_RETENTION_DAYS
      )),
      nowIso: options.usageEventCompaction?.nowIso ?? (() => new Date().toISOString())
    }
    this.usageCompactionDebt = new UsageCompactionDebtTracker(this.usageEventCompaction.maxBytes)
    this.usageMaintenance = new FileSessionUsageMaintenance({
      pathFor: (threadId) => this.eventsPath(threadId),
      ...this.usageEventCompaction,
      maxRecordBytes: DEFAULT_EVENT_REPLAY_MAX_RECORD_BYTES,
      readRevision: (threadId) => this.eventHistoryRevision(threadId),
      bumpRevision: (threadId) => this.bumpEventHistoryRevision(threadId),
      withWrite: (threadId, operation) => this.withThreadWrite(threadId, operation),
      withRead: (path, operation) => this.fileAccess.withRead(path, operation),
      withReplacement: (path, operation) => this.fileAccess.withReplacement(path, operation),
      scheduleRetry: (threadId) => this.scheduleUsageEventCompaction(threadId),
      invalidateCache: (threadId) => { this.highestSeqCache.delete(threadId); this.eventsSizeTracker.invalidate(threadId) },
      debt: this.usageCompactionDebt
    })
    this.compactionScheduler = new SessionCompactionScheduler({
      delayMs: options.compactionDelayMs,
      run: async (threadId, kind) => {
        if (kind === 'items') {
          await this.compactItems(threadId)
          return
        }
        if (kind === 'events') {
          await this.eventRetention.compact(threadId)
          return
        }
        await this.usageMaintenance.compact(threadId)
      },
      onError: (threadId, kind, error) => {
        if (kind === 'usage') {
          warnUsageCompaction(threadId, error)
          return
        }
        const message = error instanceof Error ? error.message : String(error)
        console.warn(`[kun] ${kind} compaction skipped for ${threadId}; keeping source log: ${message}`)
      }
    })
  }

  async appendEvent(threadId: string, event: RuntimeEvent): Promise<void> {
    assertSafeThreadId(threadId)
    if (await persistCursorCheckpointEvent(event, this.threadDir(threadId),
      (operation) => this.withThreadWrite(threadId, operation))) {
      // events.cursor is a separate log: the durable high-water cache stays
      // valid and the cursor side is served from memory.
      return
    }
    const path = this.eventsPath(threadId)
    const record = `${serializeRuntimeEvent(event)}\n`
    let usageCompactionDue = false
    await this.withThreadWrite(threadId, () =>
      this.fileAccess.withRead(path, async () => {
        const info = await this.eventHistory.withEventIndexMutation(threadId, async () => {
          await mkdir(this.threadDir(threadId), { recursive: true, mode: 0o700 })
          if (!this.verifiedEventTails.has(threadId)) this.eventsSizeTracker.invalidate(threadId)
          await ensureEventTailReady({
            verified: this.verifiedEventTails, threadId, path,
            evidencePath: join(this.threadDir(threadId), 'events.torn-tail.json')
          })
          try {
            await appendFile(path, record, { encoding: 'utf-8', mode: 0o600 })
          } catch (error) {
            // A rejected append can leave bytes behind. Recheck the tail even
            // if the same Manager survives the outage.
            this.verifiedEventTails.delete(threadId)
            this.eventsSizeTracker.invalidate(threadId)
            this.highestSeqCache.delete(threadId)
            this.bumpEventHistoryRevision(threadId)
            throw error
          }
          addBoundedSet(this.verifiedEventTails, threadId, VERIFIED_EVENT_TAILS_MAX_THREADS)
          this.bumpEventHistoryRevision(threadId)
          const info = await this.eventsSizeTracker.observeAfterAppend(threadId, Buffer.byteLength(record))
          await this.eventHistory.recordAppend(threadId, event.seq, Buffer.byteLength(record), info).catch(() => undefined)
          return info
        })
        this.cacheHighestSeq(threadId, event.seq, { size: info.size, mtimeMs: null }, { preserveHigher: true })
        if (this.eventRetention.shouldSchedule(info.size)) this.compactionScheduler.schedule(threadId, 'events')
        if (event.kind === 'usage') {
          await this.usageIndex.recordUsage(threadId, event)
          usageCompactionDue = this.usageCompactionDebt.record(threadId, event, Buffer.byteLength(record), info.size)
        }
      }))
    // Never await usage compaction on the live append path — a multi-hundred-MB
    // events.jsonl rewrite would starve lease heartbeats (#621 family).
    if (usageCompactionDue) this.scheduleUsageEventCompaction(threadId)
  }

  private appendIndexedItem(threadId: string, item: TurnItem, record: string): Promise<void> {
    return this.itemIndex.append({
      sourcePath: this.messagesPath(threadId), indexPath: this.itemIndexPath(threadId),
      statePath: this.itemIndexStatePath(threadId), evidencePath: this.itemTailEvidencePath(threadId),
      threadId, item, record
    }).catch((error) => {
      // A failed append may still have committed a complete record.
      this.itemsCache.remove(threadId)
      throw error
    }).finally(() => {
      // Fence stale snapshots even if subsequent live-sidecar cleanup fails.
      this.bumpItemsVersion(threadId)
      this.bumpItemHistoryRevision(threadId)
    })
  }

  async appendItem(threadId: string, item: TurnItem): Promise<void> {
    assertSafeThreadId(threadId)
    const path = this.messagesPath(threadId)
    const record = serializeItemRecord(item)
    await this.withThreadWrite(threadId, () => this.fileAccess.withRead(path, async () => {
      this.itemsCache.beforeDurableWrite(threadId, item.id)
      await mkdir(this.threadDir(threadId), { recursive: true, mode: 0o700 })
      await this.appendIndexedItem(threadId, item, record)
      this.applyItemToCache(threadId, item)
    }))
  }

  async checkpointLiveItem(threadId: string, item: TurnItem, representedSeq: number): Promise<void> {
    assertSafeThreadId(threadId)
    await this.liveCheckpoints.checkpoint(threadId, item, representedSeq)
  }

  async finalizeLiveItem(threadId: string, item: TurnItem): Promise<void> {
    assertSafeThreadId(threadId)
    await this.liveCheckpoints.remove(threadId, item.id)
    const path = this.messagesPath(threadId)
    const record = serializeItemRecord(item)
    await this.withThreadWrite(threadId, () => this.fileAccess.withRead(path, async () => {
      const snapshot = this.itemsCache.takePromotionSnapshot(threadId)
      await mkdir(this.threadDir(threadId), { recursive: true, mode: 0o700 })
      await this.liveItems.stageFinal(this.liveItemsPath(threadId), threadId, item)
      await this.appendIndexedItem(threadId, item, record)
      await this.liveItems.remove(this.liveItemsPath(threadId), threadId, item.id)
      this.itemsCache.completePromotion(threadId, snapshot, item)
    }))
  }

  async rewriteItems(threadId: string, items: TurnItem[]): Promise<void> {
    assertSafeThreadId(threadId)
    const checkpointGeneration = await this.liveCheckpoints.flushThread(threadId)
    this.liveCheckpoints.clearThread(threadId, checkpointGeneration)
    const path = this.messagesPath(threadId)
    await this.withThreadWrite(threadId, () => this.fileAccess.withReplacement(path, async () => {
      await this.replaceItemsUnlocked(threadId, path, items)
    }))
  }

  private async replaceItemsUnlocked(threadId: string, path: string, items: TurnItem[]): Promise<number> {
    await mkdir(this.threadDir(threadId), { recursive: true, mode: 0o700 })
    await advanceItemHistoryVersion(path)
    const jsonl = serializeItemRecords(items)
    await atomicWriteFile(path, jsonl)
    this.itemsCache.remove(threadId)
    this.bumpItemsVersion(threadId)
    const revision = this.bumpItemHistoryRevision(threadId)
    const hasLive = await this.liveItems.reconcileAfterRewrite(this.liveItemsPath(threadId), threadId, items)
    await this.refreshItemIndex(threadId, items)
    if (!hasLive) this.itemsCache.setRewritten(threadId, items, jsonl)
    return revision
  }

  async loadItemSnapshot(threadId: string): Promise<ItemHistorySnapshot> {
    if (!isSafeThreadId(threadId)) return { revision: 0, items: [] }
    return this.withThreadWrite(threadId, () => this.fileAccess.withRead(this.messagesPath(threadId), async () => {
      const { disk, live, replayAfterSeq } = await readRecoveredLiveSnapshot(
        this.liveItemsPath(threadId), () => this.liveCheckpoints.snapshotThread(threadId),
        (seq) => this.loadEventsSince(threadId, seq)
      )
      return {
        revision: this.itemHistoryRevision(threadId),
        items: overlayLiveItems(await this.loadItemsUnlocked(threadId, disk), live),
        ...(replayAfterSeq === undefined ? {} : { replayAfterSeq })
      }
    }))
  }

  async rewriteItemsIfRevision(
    threadId: string,
    expectedRevision: number,
    items: TurnItem[]
  ): Promise<ItemHistoryCommit> {
    assertSafeThreadId(threadId)
    const checkpointGeneration = await this.liveCheckpoints.flushThread(threadId)
    this.liveCheckpoints.clearThread(threadId, checkpointGeneration)
    const path = this.messagesPath(threadId)
    return this.withThreadWrite(threadId, () => this.fileAccess.withReplacement(path, async () => {
      const revision = this.itemHistoryRevision(threadId)
      if (revision !== expectedRevision) {
        return { applied: false, reason: 'conflict', revision }
      }
      return { applied: true, revision: await this.replaceItemsUnlocked(threadId, path, items) }
    }))
  }

  async updateItem(threadId: string, itemId: string, patch: Partial<TurnItem>): Promise<TurnItem | null> {
    assertSafeThreadId(threadId)
    await this.liveCheckpoints.remove(threadId, itemId)
    return this.withThreadWrite(threadId, () => this.fileAccess.withRead(this.messagesPath(threadId), async () => {
      const recent = this.itemsCache.get(threadId) ? undefined
        : await readRecentItemForUpdate(this.messagesPath(threadId), itemId)
      const current = recent
        ? overlayLiveItems([recent], await readRecoveredLiveItems(
          this.liveItemsPath(threadId), (seq) => this.loadEventsSince(threadId, seq), itemId
        ))[0]
        : (await this.loadItemsUnlocked(threadId)).find((item) => item.id === itemId)
      if (!current) return null
      const updated = { ...current, ...patch } as TurnItem
      const record = serializeItemRecord(updated)
      this.itemsCache.beforeDurableWrite(threadId, itemId)
      await mkdir(this.threadDir(threadId), { recursive: true, mode: 0o700 })
      await this.appendIndexedItem(threadId, updated, record)
      if (updated.kind === 'assistant_text' || updated.kind === 'assistant_reasoning') {
        await this.liveItems.remove(this.liveItemsPath(threadId), threadId, itemId).catch((error) => {
          this.itemsCache.remove(threadId)
          throw error
        })
      }
      this.applyItemToCache(threadId, updated)
      return updated
    }))
  }

  async compactItems(
    threadId: string,
    options: { force?: boolean } = {}
  ): Promise<ItemHistoryCompactionResult> {
    assertSafeThreadId(threadId)
    const path = this.messagesPath(threadId)
    return compactFileSessionItems({
      path,
      threadId,
      evidencePath: this.itemTailEvidencePath(threadId),
      force: options.force === true,
      minimumBytes: this.itemHistoryCompactionMinBytes,
      cachedItemCount: () => this.itemsCache.get(threadId)?.length ?? 0,
      fileAccess: this.fileAccess,
      readRevision: () => this.itemHistoryRevision(threadId),
      bumpRevision: () => { this.bumpItemHistoryRevision(threadId) },
      bumpItemsVersion: () => this.bumpItemsVersion(threadId),
      invalidateItems: () => this.itemsCache.remove(threadId), // Cold reload also recovers newer durable deltas.
      liveItemsPath: this.liveItemsPath(threadId),
      refreshIndex: (items) => this.refreshItemIndex(threadId, items),
      scheduleRetry: () => this.scheduleItemHistoryCompaction(threadId),
      withThreadWrite: (operation) => this.withThreadWrite(threadId, operation)
    })
  }

  scheduleItemHistoryCompaction(threadId: string): void {
    if (!isSafeThreadId(threadId)) return
    this.compactionScheduler.schedule(threadId, 'items')
  }

  scheduleUsageEventCompaction(threadId: string): void {
    if (!isSafeThreadId(threadId)) return
    this.compactionScheduler.schedule(threadId, 'usage')
  }

  async flushScheduledCompaction(threadId?: string): Promise<void> {
    await this.compactionScheduler.flush(threadId)
  }

  async loadUsageRecords(options: SessionUsageQueryOptions = {}): Promise<SessionUsageRecord[]> {
    return loadUsageRecordsFromIndex(this.usageIndex, () => listThreadDirs(this.dataDir), options)
  }

  loadUsageCheckpoints(threadId: string, sinceSeq: number) {
    return isSafeThreadId(threadId) ? this.usageIndex.loadUsageCheckpoints(threadId, sinceSeq) : Promise.resolve([])
  }

  async loadLatestUsageSnapshots(
    options: { threadIds?: string[] } = {}
  ): Promise<SessionLatestUsageSnapshot[]> {
    return loadLatestUsageSnapshotsFromIndex(this.usageIndex, () => listThreadDirs(this.dataDir), options)
  }

  async loadLatestContextSnapshot(threadId: string, maxSeq: number) {
    if (!isSafeThreadId(threadId)) return null
    const path = this.eventsPath(threadId)
    return this.fileAccess.withRead(path, () => readLatestContextSnapshot(path, threadId, maxSeq))
  }

  async loadLatestHarnessSessionState(threadId: string, maxSeq: number) {
    if (!isSafeThreadId(threadId)) return null
    const path = this.eventsPath(threadId)
    return this.fileAccess.withRead(path, () => readLatestHarnessSessionState(path, threadId, maxSeq))
  }

  async loadEventsSince(threadId: string, sinceSeq: number): Promise<RuntimeEvent[]> {
    if (!isSafeThreadId(threadId)) return []
    return this.eventHistory.load(threadId, sinceSeq)
  }

  async loadEventPage(threadId: string, options: EventHistoryPageOptions): Promise<EventHistoryPage> {
    if (!isSafeThreadId(threadId)) return { events: [], hasMore: false, eventBytes: 0 }
    return this.eventHistory.page(threadId, options)
  }

  async *iterateEventsSince(
    threadId: string,
    sinceSeq: number,
    options: { maxRecordBytes?: number } = {}
  ): AsyncIterable<RuntimeEvent> {
    if (!isSafeThreadId(threadId)) return
    const maxRecordBytes = Math.max(
      1,
      Math.floor(options.maxRecordBytes ?? DEFAULT_EVENT_REPLAY_MAX_RECORD_BYTES)
    )
    yield* this.eventHistory.iterate(threadId, sinceSeq, maxRecordBytes)
  }

  async loadItems(threadId: string): Promise<TurnItem[]> {
    if (!isSafeThreadId(threadId)) return []
    // Only adjacent reads can share a scan. Queueing any subsequent write
    // detaches it immediately, even before that write starts running.
    const pending = this.pendingItemReads.get(threadId)
    if (pending) return [...await pending]
    const read = this.withThreadWrite(threadId, () => this.fileAccess.withRead(
      this.messagesPath(threadId), () => this.loadItemsUnlocked(threadId)
    ))
    this.pendingItemReads.set(threadId, read)
    try {
      return await read
    } finally {
      if (this.pendingItemReads.get(threadId) === read) this.pendingItemReads.delete(threadId)
    }
  }

  /**
   * Bounded, lock-free scan for the first item text containing `query`.
   *
   * Deliberately does not reuse `loadItems`: that path takes the per-thread
   * write queue and schedules a rewrite for logs at or above the compaction
   * threshold, so driving it from a search would let a keystroke contend with
   * an in-flight turn and queue a multi-megabyte rewrite (#621). This reads
   * the tail of messages.jsonl directly, biasing toward recent messages, and
   * neither mutates nor schedules anything.
   */
  async searchItemText(
    threadId: string,
    query: string,
    options: ItemTextSearchOptions = {}
  ): Promise<string | null> {
    if (!isSafeThreadId(threadId)) return null
    const maxBytes = Math.max(1, Math.floor(options.maxBytes ?? DEFAULT_ITEM_TEXT_SEARCH_MAX_BYTES))
    const path = this.messagesPath(threadId)
    return this.fileAccess.withRead(path, () => searchItemTextFile({
      path,
      query,
      maxBytes,
      cachedItems: this.itemsCache.get(threadId),
      options
    }))
  }
  async loadItemPage(threadId: string, options: ItemHistoryPageOptions): Promise<ItemHistoryPage> {
    if (!isSafeThreadId(threadId)) return { items: [], hasMore: false, itemBytes: 0 }
    const path = this.messagesPath(threadId)
    const load = () => loadIndexedLiveItemPageFromStore({
      path,
      options,
      fileAccess: this.fileAccess,
      cachedItems: () => this.itemsCache.get(threadId),
      touchCache: () => this.itemsCache.touch(threadId),
      withThreadWrite: (operation) => this.withThreadWrite(threadId, operation),
      scheduleCompaction: () => this.scheduleItemHistoryCompaction(threadId),
      compactionMinBytes: this.itemHistoryCompactionMinBytes,
      itemIndex: this.itemIndex,
      indexPath: this.itemIndexPath(threadId),
      indexStatePath: this.itemIndexStatePath(threadId),
      threadId,
      evidencePath: this.itemTailEvidencePath(threadId),
      liveItemsPath: this.liveItemsPath(threadId), pendingLiveItems: () => this.liveCheckpoints.snapshotThread(threadId)
    })
    return options.exactItemId ? loadSingleDurableTurnProof({
      options, liveItemsPath: this.liveItemsPath(threadId), load,
      flushPending: () => this.liveCheckpoints.flushThread(threadId),
      withThreadWrite: (operation) => this.withThreadWrite(threadId, operation),
      cachedItems: () => this.itemsCache.get(threadId)
    }) : load()
  }
  private async loadItemsUnlocked(threadId: string, recoveredLive?: readonly LiveItemCheckpoint[]): Promise<TurnItem[]> {
    const cached = this.itemsCache.get(threadId)
    if (cached) {
      this.itemsCache.touch(threadId)
      return [...cached]
    }
    const info = await stat(this.messagesPath(threadId)).catch(() => null)
    const startedAt = performance.now()
    const { items: ordered, rawCount, malformedCount, incompleteTrailingRecord } =
      await readLatestItemsFromJsonl(this.messagesPath(threadId))
    const elapsedMs = performance.now() - startedAt
    if (info && info.size >= this.itemHistoryCompactionMinBytes &&
      (rawCount > ordered.length || malformedCount > 0 || incompleteTrailingRecord)) {
      this.scheduleItemHistoryCompaction(threadId)
    }
    if (elapsedMs >= SLOW_LOAD_ITEMS_LOG_MS) {
      // A slow cold read points at an oversized thread log as the likely
      // event-loop staller behind a watchdog restart (#621); counts show the bloat.
      console.warn(
        `[kun] loadItems(${threadId}) took ${Math.round(elapsedMs)}ms ` +
          `for ${rawCount} raw → ${ordered.length} items`
      )
    }
    const live = recoveredLive ?? await readRecoveredLiveItems(
      this.liveItemsPath(threadId), (seq) => this.loadEventsSince(threadId, seq)
    )
    const overlaid = live.length ? overlayLiveItems(ordered, live) : ordered
    return this.itemsCache.set(threadId, overlaid, ordered.length) ? [...overlaid] : overlaid
  }

  loadSession(threadId: string): Promise<AgentSession | null> {
    return readSessionSnapshot(this.threadDir(threadId))
  }

  async upsertSession(session: AgentSession): Promise<void> {
    assertSafeThreadId(session.threadId)
    await this.withThreadWrite(session.threadId, () =>
      writeSessionSnapshot(this.threadDir(session.threadId), session)
    )
  }

  async highestSeq(threadId: string): Promise<number> {
    if (!isSafeThreadId(threadId)) return 0
    const path = this.eventsPath(threadId)
    const durable = await loadFileSessionHighestSeq({
      path,
      fileAccess: this.fileAccess,
      cached: () => this.highestSeqCache.get(threadId),
      clearCached: () => { this.highestSeqCache.delete(threadId) },
      cache: (seq, info) => this.cacheHighestSeq(threadId, seq, info),
      iterate: () => this.iterateEventsSince(threadId, -1)
    })
    return Math.max(durable, await loadCursorCheckpoint(this.threadDir(threadId)))
  }

  async resetMemory(): Promise<void> {
    this.pendingItemReads.clear()
    await this.compactionScheduler.cancelPending().catch(() => undefined)
    this.itemsCache.clear()
    this.itemHistoryRevisions.clear()
    this.eventHistoryRevisions.clear()
    this.highestSeqCache.clear()
    resetCursorCheckpointState()
    this.eventsSizeTracker.clear()
    this.usageIndex.resetMemory()
    this.usageCompactionDebt.clear()
    this.liveItems.clear()
    this.itemIndex.clear()
    this.eventHistory.eventIndex.clearMemory()
    this.verifiedEventTails.clear()
  }

  clearThreadMemory(threadId: string): void {
    this.pendingItemReads.delete(threadId)
    this.itemsCache.removeAll(threadId)
    this.itemHistoryRevisions.clear(threadId)
    this.eventHistoryRevisions.clear(threadId)
    this.highestSeqCache.delete(threadId)
    clearCursorCheckpointState(this.threadDir(threadId))
    this.eventsSizeTracker.invalidate(threadId)
    this.usageIndex.clearThreadMemory(threadId)
    this.usageCompactionDebt.clear(threadId)
    this.liveItems.clearThread(threadId)
    this.itemIndex.clearSource(this.messagesPath(threadId))
    this.eventHistory.eventIndex.clearMemory(threadId)
    this.verifiedEventTails.delete(threadId)
  }

  /** Drops only rebuildable read caches without disturbing revision counters or scheduled compactions. */
  evictIdleMemory(maxIdleMs: number, now = Date.now()): void {
    this.itemsCache.evictIdle(maxIdleMs, now)
    this.itemIndex.evictIdle(maxIdleMs, now)
    if (maxIdleMs <= 0) {
      this.eventHistory.eventIndex.clearMemory()
      this.usageIndex.resetMemory()
    }
  }

  memoryStats(): { items: BoundedCacheStats; itemIndexViews: BoundedCacheStats } {
    const viewStats = this.itemIndex.cacheStats()
    return {
      items: this.itemsCache.stats(),
      itemIndexViews: {
        entries: viewStats.entries,
        bytes: viewStats.estimatedBytes,
        maxBytes: viewStats.maxBytes
      }
    }
  }

  itemCacheStats(): { entries: number; bytes: number; maxBytes: number } {
    return this.itemsCache.stats()
  }

  bumpItemsVersion(threadId: string): void {
    this.itemsCache.bumpVersion(threadId)
  }

  private itemHistoryRevision(threadId: string): number {
    return this.itemHistoryRevisions.read(threadId)
  }

  bumpItemHistoryRevision(threadId: string): number {
    return this.itemHistoryRevisions.bump(threadId)
  }

  private eventHistoryRevision(threadId: string): number {
    return this.eventHistoryRevisions.read(threadId)
  }

  private bumpEventHistoryRevision(threadId: string): number {
    return this.eventHistoryRevisions.bump(threadId)
  }

  async archiveItems(input: SessionArchiveInput): Promise<SessionArchiveResult> {
    assertSafeThreadId(input.threadId)
    return writeSessionArchive(this.threadDir(input.threadId), input)
  }

  applyItemToCache(threadId: string, item: TurnItem, write: ItemCacheWrite = 'durable'): void {
    if (write === 'durable') this.itemsCache.applyItem(threadId, item)
    else this.itemsCache.applyLiveItem(threadId, item, write)
  }

  threadDir(threadId: string): string {
    assertSafeThreadId(threadId)
    const path = resolve(this.dataDir, threadId)
    if (!isPathBelowDirectory(this.dataDir, path)) {
      throw new Error(`thread path escapes data directory: ${threadId}`)
    }
    return path
  }

  // Acquire the thread queue before any JSONL lease or event-index mutation.
  // Release event-index mutation before waiting on usage queues: cold usage
  // recovery needs that lock to replay events while it holds its own queue.
  async withThreadWrite<T>(threadId: string, operation: () => Promise<T>): Promise<T> {
    this.pendingItemReads.delete(threadId)
    const previous = this.writeQueues.get(threadId) ?? Promise.resolve()
    const run = previous.catch(() => undefined).then(operation)
    const guard = run.then(() => undefined, () => undefined)
    this.writeQueues.set(threadId, guard)
    try {
      return await run
    } finally {
      if (this.writeQueues.get(threadId) === guard) this.writeQueues.delete(threadId)
    }
  }

  private eventsPath(threadId: string): string {
    return join(this.threadDir(threadId), 'events.jsonl')
  }

  private messagesPath(threadId: string): string {
    return join(this.threadDir(threadId), 'messages.jsonl')
  }

  liveItemsPath(threadId: string): string {
    return join(this.threadDir(threadId), 'live-items.json')
  }

  private itemTailEvidencePath(threadId: string): string {
    return join(this.threadDir(threadId), 'messages.torn-tail.json')
  }

  private itemIndexPath(threadId: string): string {
    return join(this.threadDir(threadId), 'messages-index.jsonl')
  }

  private itemIndexStatePath(threadId: string): string {
    return join(this.threadDir(threadId), 'messages-index.state.json')
  }

  private async refreshItemIndex(threadId: string, items: readonly TurnItem[]): Promise<void> {
    await this.itemIndex.replaceForItems({
      sourcePath: this.messagesPath(threadId),
      indexPath: this.itemIndexPath(threadId),
      statePath: this.itemIndexStatePath(threadId),
      items
    }).catch((error) => {
      console.warn(`[kun] item history index refresh deferred: ${
        error instanceof Error ? error.message : String(error)
      }`)
    })
  }

  async trimEventsFromSeq(threadId: string, fromSeqInclusive: number): Promise<{ afterBytes: number }> {
    assertSafeThreadId(threadId)
    this.eventsSizeTracker.invalidate(threadId)
    return this.eventHistory.trim(threadId, fromSeqInclusive)
  }

  async eventReplayFloorSeq(threadId: string): Promise<number> {
    if (!isSafeThreadId(threadId)) return 0
    return this.eventHistory.floor(threadId)
  }

  async runEventIndexRebuildSlice(): Promise<boolean> {
    return this.eventIndexRebuild.runSlice()
  }

  setEventIndexRebuildWake(wake: () => void): void {
    this.eventIndexRebuild.setWake(wake)
  }

  async close(): Promise<void> {
    await this.liveCheckpoints.close()
    await this.compactionScheduler.close()
  }

  /** Used by the loop during shutdown to verify the file actually exists. */
  async exists(threadId: string): Promise<boolean> {
    return sessionDirectoryExists(this.threadDir(threadId))
  }
}
