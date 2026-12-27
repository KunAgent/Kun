import { assertLegacyIndex } from '../../shared/native-store-boundary.js'
import { retainNativeFollowUpRequests } from '../../domain/native-followup-requests.js'
import { repairLegacySummaryMetadata } from './hybrid-thread-summary-repair.js'
import { historyReferenceThreadIds, hasThreadHistoryReference } from './hybrid-thread-reference-lookup.js'
import { mkdir, open, rm, stat } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import type { Database as BetterSqliteDatabase, Statement } from 'better-sqlite3'
import { ThreadSchema, type ThreadRecord, type ThreadSummary } from '../../contracts/threads.js'
import type { ThreadIndexStatusInfo } from '../../contracts/thread-index-status.js'
import type { RuntimeEvent } from '../../contracts/events.js'
import type { ThreadStore, ThreadStoreConditionalWrite, ThreadStoreListOptions, ThreadStoreListPage } from '../../ports/thread-store.js'
import type { SessionLatestUsageSnapshot, SessionUsageQueryOptions, SessionUsageRecord } from '../../ports/session-store.js'
import { legacyWorkThreadTitleMatches, resolveThreadAgentSurface } from '../../domain/thread.js'
import { filterThreadSummaries } from '../../domain/thread-list-query.js'
import { assertSafeThreadId, isSafeThreadId } from '../../contracts/thread-id.js'
import { stripThreadItemBodies, type ThreadMetadataLine } from './hybrid-thread-projection.js'
import { HybridThreadDocumentRepository } from './hybrid-thread-documents.js'
import { settledRestartThreadIds } from './hybrid-thread-restart-index.js'
import { HybridFilesystemSummaryCache } from './hybrid-filesystem-summary-cache.js'
import { HybridSqliteDegradedState } from './hybrid-sqlite-degraded-state.js'
import { type ThreadIndexRecord, type ThreadRow } from './hybrid-thread-index-mapping.js'
import { HybridThreadIndexRepository } from './hybrid-thread-index.js'
import { HybridThreadIndexDirtyTracker } from './hybrid-thread-index-dirty.js'
import { ThreadRowReadability } from './hybrid-thread-row-readability.js'
import { hybridThreadStoreListPage, summariesFromRows } from './hybrid-thread-list-page.js'
import { HybridThreadBackfillCoordinator } from './hybrid-thread-backfill.js'
import { readMissingIndexRecords } from './hybrid-thread-backfill-read.js'
import { insertUsageEventsChunked, markUsageBackfilled } from './hybrid-usage-backfill-sqlite.js'
import { scanEventsForUsageBackfill } from './hybrid-thread-usage-scan.js'
import {
  METADATA_COMPACT_MIN_BYTES,
  appendJsonlLine,
  latestUsageSnapshotsFromRows,
  pathExists,
  previewFromItems,
  usageRowFromEvent,
  warnSqlite,
  yieldToEventLoop,
  type UsageRow,
  type UsageRuntimeEvent
} from './hybrid-thread-support.js'
import { iterateIndexedUsageRecords, loadLatestIndexedUsageSnapshots } from './hybrid-usage-query.js'
import type {
  SessionUsageAggregateQuery,
  SessionUsageAggregateResponse
} from '../../contracts/usage-query.js'
import { UsageQueryExecutor } from '../../manager/usage-query-executor.js'
import { UsageIndexUnavailableError } from '../../manager/usage-errors.js'
import { JsonlFileAccessCoordinator } from '../file/jsonl-file-access.js'
import { renameFileWithRetry } from '../file/atomic-write.js'
import { migrateHybridThreadStore } from './hybrid-thread-store-migrations.js'
import { createEventHighWaterApply, EventHighWaterBuffer } from './hybrid-thread-high-water.js'
import { setBoundedMap } from '../../shared/bounded-collection.js'

const METADATA_COMPACT_FLOOR_MAX_THREADS = 1_024

export { describeSqliteAbiMismatch } from './hybrid-thread-support.js'

/**
 * Hybrid store inspired by Codex: JSONL files are canonical and SQLite
 * is a rebuildable index. SQLite writes always happen after metadata
 * JSONL has been appended.
 */
export class HybridThreadStore implements ThreadStore {
  private readonly dataDir: string
  private readonly sqlitePath: string
  private readonly nowIso: () => string
  private readonly readyPromise: Promise<void>
  private readonly metadataQueues = new Map<string, Promise<void>>()
  private backfill: HybridThreadBackfillCoordinator<UsageRuntimeEvent> | null = null
  private db: BetterSqliteDatabase | null = null
  private index: HybridThreadIndexRepository | null = null
  // Prepared-statement cache for the per-event hot paths; better-sqlite3
  // re-compiles the SQL on every prepare() call otherwise.
  private readonly statementCache = new Map<string, Statement>()
  private readonly documents: HybridThreadDocumentRepository
  private readonly rowReadability = new ThreadRowReadability({
    threadDir: (id) => this.threadDir(id), metadataPath: (id) => this.metadataPath(id),
    legacyThreadPath: (id) => this.legacyThreadPath(id), messagesPath: (id) => this.messagesPath(id),
    eventsPath: (id) => this.eventsPath(id)
  }, (id) => this.index?.repairPaths(id))
  // Per-thread floor that keeps metadata compaction from re-running on every
  // append when a single snapshot is already larger than the threshold.
  private readonly metadataCompactFloor = new Map<string, number>()
  private readonly filesystemSummaries: HybridFilesystemSummaryCache
  private readonly sqliteState = new HybridSqliteDegradedState()
  private readonly fileAccess: JsonlFileAccessCoordinator
  private readonly usageQueries: UsageQueryExecutor
  private readonly dirtyIndex: HybridThreadIndexDirtyTracker
  // One transaction per flush window instead of one SQLite commit per event.
  private readonly highWaterBuffer = new EventHighWaterBuffer(
    undefined,
    createEventHighWaterApply(
      () => this.db,
      (sql) => this.cachedStatement(sql)
    ),
    (error) => warnSqlite('flush event seq high water', error)
  )
  constructor(options: {
    dataDir: string
    sqlitePath?: string
    nowIso?: () => string
    fileAccess?: JsonlFileAccessCoordinator
  }) {
    this.dataDir = resolve(options.dataDir, 'threads')
    this.fileAccess = options.fileAccess ?? new JsonlFileAccessCoordinator()
    this.documents = new HybridThreadDocumentRepository(options.dataDir, {
      fileAccess: this.fileAccess
    })
    this.sqlitePath = resolve(options.sqlitePath ?? join(options.dataDir, 'index.sqlite3'))
    assertLegacyIndex(options.dataDir, this.sqlitePath)
    this.dirtyIndex = new HybridThreadIndexDirtyTracker(this.sqlitePath, warnSqlite)
    this.usageQueries = new UsageQueryExecutor(this.sqlitePath)
    this.nowIso = options.nowIso ?? (() => new Date().toISOString())
    this.filesystemSummaries = new HybridFilesystemSummaryCache({
      threadIds: () => this.filesystemThreadIds(),
      readMetadata: (threadId) => this.readThreadMetadataFromDisk(threadId),
      readThread: (threadId) => this.readThreadFromDisk(threadId),
      warn: (threadId, error) => console.warn(
        `[kun] skipping unreadable filesystem thread ${threadId}: ${error instanceof Error ? error.message : String(error)}`
      )
    })
    this.readyPromise = this.initialize()
  }
  async ready(): Promise<void> {
    await this.readyPromise
  }

  close(): void {
    this.backfill?.stop()
    void this.usageQueries.close()
    try {
      this.highWaterBuffer.flush()
      this.db?.close()
    } finally {
      this.db = null
      this.index = null
      this.statementCache.clear()
    }
  }
  async shutdown(): Promise<void> {
    await this.ready()
    this.backfill?.stop()
    await this.backfill?.wait()
    await this.usageQueries.close()
    this.close()
  }
  async waitForBackfill(): Promise<void> {
    await this.ready()
    await this.backfill?.wait()
  }
  private hasDb(): boolean { return this.sqliteState.available(this.db !== null) }

  // SQLite is only a complete list source once startup backfill has finished;
  // a partially populated index must fall back to the canonical JSONL scan
  // instead of silently dropping threads that have not been indexed yet.
  private isIndexReady(): boolean {
    return this.backfill?.isIndexReady() === true
  }

  private markSqliteDegraded(action: string, error: unknown): void {
    this.sqliteState.fail(action, error)
  }

  private markSqliteHealthy(): void {
    this.sqliteState.recover()
  }

  async list(options: ThreadStoreListOptions = {}): Promise<ThreadSummary[]> {
    if (options.workbenchScope === 'work') return (await this.listPage(options)).threads
    await this.ready()
    await this.repairDirtyIndexThreads()
    // Activity restoration can race the initial directory enumeration, even
    // on a fully populated index. Reuse the paged reader's index + disk delta
    // merge during that window. Failed or dirty indexes still use JSONL below.
    if (this.hasDb() && this.backfill?.progress().status === 'running' && !this.hasDirtyIndexThreads()) {
      return (await hybridThreadStoreListPage(this, options)).threads
    }
    if (this.hasDb() && this.isIndexReady() && !this.hasDirtyIndexThreads()) {
      try {
        const summaries = await summariesFromRows(this, this.queryThreadRows(options))
        this.markSqliteHealthy()
        return summaries
      } catch (error) {
        this.markSqliteDegraded('list', error)
      }
    }
    return filterThreadSummaries(await this.listFromFilesystem(), options)
  }

  async listPage(options: ThreadStoreListOptions = {}): Promise<ThreadStoreListPage> {
    await this.ready()
    await this.repairDirtyIndexThreads()
    return hybridThreadStoreListPage(this, options)
  }

  async get(threadId: string): Promise<ThreadRecord | null> {
    if (!isSafeThreadId(threadId)) return null
    await this.ready()
    if (this.db) {
      const row = this.findRow(threadId)
      if (row && !(await this.rowHasReadableJsonl(row))) {
        this.deleteIndexRow(threadId)
      }
    }

    const thread = await this.readThreadFromDisk(threadId)
    if (thread && this.db) {
      this.upsertIndexTrackingFailure(this.indexRecordForThread(thread))
    }
    return thread
  }

  async getMetadata(threadId: string): Promise<ThreadRecord | null> {
    if (!isSafeThreadId(threadId)) return null
    await this.ready()
    return this.documents.readMetadata(threadId)
  }

  async settledRestartThreadIds(threadIds: string[]): Promise<string[]> {
    await this.ready()
    if (!this.db || !this.hasDb() || !this.isIndexReady() || this.hasDirtyIndexThreads()) return []
    return settledRestartThreadIds(this.db, this.fileAccess, (id) => this.metadataPath(id), threadIds)
  }

  async touch(threadId: string, updatedAt: string): Promise<boolean> {
    if (!isSafeThreadId(threadId)) return false
    const validatedUpdatedAt = ThreadSchema.shape.updatedAt.parse(updatedAt)
    await this.ready()
    // The append is a full snapshot: even the no-op check must observe prior queued writes.
    return this.withMetadataMutation(threadId, () => this.touchMetadata(threadId, validatedUpdatedAt))
  }

  private async touchMetadata(threadId: string, updatedAt: string): Promise<boolean> {
    const current = await this.documents.readMetadata(threadId)
    if (!current) return false
    if (current.updatedAt === updatedAt) return true
    const next: ThreadRecord = { ...current, updatedAt }
    // `touch` only advances the activity timestamp after session item writes
    // (which already rely on buffered appends). Structural metadata commits in
    // `upsert` / `upsertIfRevision` retain full fsync durability.
    await this.appendMetadataNow(next, { sync: false })
    this.invalidateFilesystemCache()
    if (this.db) {
      try {
        this.cachedStatement(`
          UPDATE threads
          SET updated_at = @updated_at, updated_at_ms = @updated_at_ms
          WHERE id = @id
        `).run({
          id: threadId,
          updated_at: next.updatedAt,
          updated_at_ms: Date.parse(next.updatedAt)
        })
      } catch (error) {
        warnSqlite('touch thread metadata', error)
        this.markSqliteDegraded('touch thread metadata', error)
        this.dirtyIndex.add(threadId)
      }
    }
    return true
  }

  async upsert(thread: ThreadRecord): Promise<ThreadRecord> {
    assertSafeThreadId(thread.id); await this.ready()
    return this.withMetadataMutation(thread.id, async () => {
      const current = await this.documents.readMetadata(thread.id)
      return this.storeRevision(thread, current, current?.revision ?? -1)
    })
  }

  async upsertIfRevision(thread: ThreadRecord, expectedRevision: number): Promise<ThreadStoreConditionalWrite> {
    assertSafeThreadId(thread.id); await this.ready()
    return this.withMetadataMutation(thread.id, async () => {
      const current = await this.documents.readMetadata(thread.id)
      const revision = current?.revision ?? 0
      if (!current || revision !== expectedRevision) return { applied: false, revision }
      const stored = await this.storeRevision(thread, current, revision)
      return { applied: true, thread: stored, revision: stored.revision ?? revision + 1 }
    })
  }

  private async storeRevision(thread: ThreadRecord, current: ThreadRecord | null, revision: number): Promise<ThreadRecord> {
    const retained = retainNativeFollowUpRequests(current, thread)
    const stored = ThreadSchema.parse({ ...retained, revision: revision + 1 })
    await this.appendMetadataNow(stored)
    this.invalidateFilesystemCache()
    this.upsertIndexTrackingFailure(this.indexRecordForThread(stored))
    return stored
  }

  async delete(threadId: string): Promise<boolean> {
    if (!isSafeThreadId(threadId)) return false
    await this.ready()
    return this.withMetadataMutation(threadId, () => this.deleteThread(threadId))
  }

  private async deleteThread(threadId: string): Promise<boolean> {
    const dir = this.threadDir(threadId)
    const existed = await pathExists(dir)
    if (!existed) {
      this.deleteIndexRow(threadId)
      return false
    }
    await rm(dir, { recursive: true, force: true })
    this.deleteIndexRow(threadId)
    this.documents.invalidate(threadId)
    this.metadataCompactFloor.delete(threadId)
    this.filesystemSummaries.forget(threadId)
    this.usageQueries.invalidate()
    return true
  }



  async noteEventSeq(threadId: string, seq: number): Promise<void> {
    await this.ready()
    this.noteEventHighWaterSync(threadId, seq)
  }

  async noteEvent(event: RuntimeEvent): Promise<void> {
    await this.ready()
    if (!this.db) return
    this.noteEventHighWaterSync(event.threadId, event.seq)
    if (event.kind !== 'usage') return
    try {
      this.cachedStatement(`
        INSERT INTO usage_events (
          thread_id, seq, timestamp, turn_id, model, provider_id, source, harness_id, usage_json
        )
        VALUES (
          @thread_id, @seq, @timestamp, @turn_id, @model, @provider_id, @source, @harness_id, @usage_json
        )
        ON CONFLICT(thread_id, seq) DO UPDATE SET
          timestamp = excluded.timestamp,
          turn_id = excluded.turn_id,
          model = excluded.model, provider_id = excluded.provider_id,
          source = excluded.source, harness_id = excluded.harness_id,
          usage_json = excluded.usage_json
      `).run(usageRowFromEvent(event))
      this.usageQueries.invalidate()
    } catch (error) {
      warnSqlite('record usage event', error)
    }
  }

  async getEventSeqHighWater(threadId: string): Promise<number | null> {
    await this.ready()
    const pending = this.highWaterBuffer.pendingFor(threadId)
    if (!this.db) return pending > 0 ? pending : null
    try {
      const row = this.cachedStatement('SELECT event_seq_high_water FROM threads WHERE id = ?')
        .get(threadId) as { event_seq_high_water?: number } | undefined
      const stored = typeof row?.event_seq_high_water === 'number' ? row.event_seq_high_water : null
      return stored === null ? (pending > 0 ? pending : null) : Math.max(stored, pending)
    } catch (error) {
      warnSqlite('read event high water', error)
      return pending > 0 ? pending : null
    }
  }

  async loadUsageRecords(options: SessionUsageQueryOptions = {}): Promise<SessionUsageRecord[]> {
    await this.ready()
    if (!this.db) throw new Error('hybrid sqlite unavailable')
    try {
      return Array.from(iterateIndexedUsageRecords(this.db, options))
    } catch (error) {
      warnSqlite('load usage records', error)
      throw error
    }
  }
  async aggregateUsage(
    query: SessionUsageAggregateQuery,
    liveRecords: SessionUsageRecord[] = [],
    signal?: AbortSignal
  ): Promise<SessionUsageAggregateResponse> {
    signal?.throwIfAborted()
    await this.ready()
    signal?.throwIfAborted()
    if (!this.db) {
      throw new UsageIndexUnavailableError('usage_index_unavailable', 'Hybrid SQLite usage index is unavailable')
    }
    const scopedThreadIds = 'threadId' in query && query.threadId ? [query.threadId] : undefined
    if (this.backfill && !this.backfill.isUsageReady(scopedThreadIds)) {
      this.backfill.start()
      throw new UsageIndexUnavailableError(
        'usage_index_unavailable',
        'Usage index backfill is still in progress'
      )
    }
    return this.usageQueries.execute(query, liveRecords, signal)
  }
  async loadLatestUsageSnapshots(options: { threadIds?: string[] } = {}): Promise<SessionLatestUsageSnapshot[]> {
    await this.ready()
    if (!this.db) throw new Error('hybrid sqlite unavailable')
    try {
      const threadIds = [...new Set((options.threadIds ?? []).map((id) => id.trim()).filter(Boolean))]
      if (this.backfill && !this.backfill.isUsageReady(threadIds.length > 0 ? threadIds : undefined)) {
        this.backfill.start()
        throw new Error('usage_index_unavailable: usage backfill is still in progress')
      }
      if (threadIds.length > 0) return loadLatestIndexedUsageSnapshots(this.db, threadIds)
      const rows = this.db
        .prepare(`
          SELECT u.*
          FROM usage_events u
          JOIN (
            SELECT thread_id, MAX(seq) AS seq
            FROM usage_events
            GROUP BY thread_id
          ) latest
            ON latest.thread_id = u.thread_id AND latest.seq = u.seq
          ORDER BY u.thread_id ASC
        `)
        .all() as UsageRow[]
      return latestUsageSnapshotsFromRows(rows)
    } catch (error) {
      warnSqlite('load latest usage snapshots', error)
      throw error
    }
  }

  private async initialize(): Promise<void> {
    await mkdir(this.dataDir, { recursive: true })
    await mkdir(dirname(this.sqlitePath), { recursive: true })
    const sqlite = await import('better-sqlite3').catch((error) => {
      warnSqlite('initialize', error)
      return null
    })
    assertLegacyIndex(dirname(this.dataDir), this.sqlitePath)
    if (!sqlite) return
    try {
      const Database = sqlite.default
      this.db = new Database(this.sqlitePath)
      this.db.pragma('journal_mode = WAL')
      this.db.pragma('busy_timeout = 5000')
      this.db.pragma('foreign_keys = ON')
      this.db.pragma('cache_size = -1024')
      this.db.pragma('temp_store = FILE')
      this.db.pragma('mmap_size = 0')
      migrateHybridThreadStore(this.db)
      this.index = new HybridThreadIndexRepository(this.db, (threadId) => ({
        metadataPath: this.metadataPath(threadId), messagesPath: this.messagesPath(threadId),
        eventsPath: this.eventsPath(threadId)
      }), warnSqlite)
      await this.dirtyIndex.load()
      this.backfill = new HybridThreadBackfillCoordinator({
        indexedRows: () => this.db!.prepare(`
          SELECT id, usage_backfilled, usage_backfill_high_water FROM threads
        `).all() as Array<{
          id: string
          usage_backfilled?: number
          usage_backfill_high_water?: number
        }>,
        filesystemThreadIds: () => this.filesystemThreadIds(),
        readMissingThreads: (ids) => readMissingIndexRecords(
          ids,
          (threadId) => this.readThreadMetadataFromDisk(threadId),
          (thread) => this.indexRecordForThread(thread)
        ),
        scanEvents: (threadId) => this.scanEventsForBackfill(threadId),
        upsertMissingRecords: async (records, highWater) => {
          if (records.length === 0) return
          if (!this.index) throw new Error('sqlite index unavailable during backfill')
          this.index.upsertMany(records.map((record) => ({ ...record, eventSeqHighWater: highWater })))
        },
        noteExistingHighWater: (threadId, highWater) => this.noteEventHighWaterSync(threadId, highWater),
        insertUsage: (threadId, usage, resumeAfterSeq) => insertUsageEventsChunked(
          this.db!, threadId, usage, resumeAfterSeq, yieldToEventLoop
        ),
        markUsageBackfilled: (threadId) => markUsageBackfilled(this.db!, threadId),
        threadDirectoryExists: (threadId) => pathExists(this.threadDir(threadId)),
        deleteIndexRow: (threadId) => this.deleteIndexRow(threadId),
        yieldToEventLoop,
        warn: warnSqlite
      })
      this.backfill.start()
    } catch (error) {
      warnSqlite('initialize', error)
      try {
        this.db?.close()
      } catch {
        // Ignore close errors while falling back to JSONL scanning.
      }
      this.db = null
      this.index = null
      this.backfill = null
    }
  }

  private cachedStatement(sql: string): Statement {
    if (!this.db) throw new Error('sqlite unavailable')
    let statement = this.statementCache.get(sql)
    if (!statement) {
      statement = this.db.prepare(sql)
      this.statementCache.set(sql, statement)
    }
    return statement
  }

  /** Single pass over events.jsonl: high-water mark plus usage events. */
  private async scanEventsForBackfill(
    threadId: string
  ): Promise<{ highWater: number; usage: UsageRuntimeEvent[] }> {
    const path = this.eventsPath(threadId)
    return this.fileAccess.withRead(path, () => scanEventsForUsageBackfill(path))
  }

  private queryThreadRows(options: ThreadStoreListOptions): ThreadRow[] {
    return this.index?.query(options) ?? []
  }
  private indexCount(options: ThreadStoreListOptions): number | undefined { return this.index?.count(options) }

  private findRow(threadId: string): ThreadRow | null {
    return this.index?.find(threadId) ?? null
  }

  /** Reconcile legacy Work rows even if an older index cached a Code fallback. */
  private async ensureRowAgentSurface(row: ThreadRow): Promise<ThreadRow> {
    row = await repairLegacySummaryMetadata(this, row)
    if (row.agent_surface !== null && (
      row.agent_surface !== 'code' || !legacyWorkThreadTitleMatches(row.title)
    )) return row
    const thread = await this.readThreadFromDisk(row.id)
    const agentSurface = thread ? resolveThreadAgentSurface(thread) : 'code'
    if (row.agent_surface === agentSurface) return row
    if (this.db) {
      try {
        this.cachedStatement('UPDATE threads SET agent_surface = @agent_surface WHERE id = @id')
          .run({ id: row.id, agent_surface: agentSurface })
      } catch (error) {
        warnSqlite('backfill thread agent surface', error)
      }
    }
    return { ...row, agent_surface: agentSurface }
  }

  private upsertIndexTrackingFailure(record: ThreadIndexRecord): void {
    if (!this.index) return
    try {
      this.index.upsert(record)
    } catch (error) {
      warnSqlite('upsert index', error)
      this.markSqliteDegraded('upsert index', error)
      this.dirtyIndex.add(record.thread.id)
    }
  }

  private hasDirtyIndexThreads(): boolean {
    return this.dirtyIndex.size > 0
  }

  private async repairDirtyIndexThreads(): Promise<void> {
    if (!this.db || !this.index || this.dirtyIndex.size === 0) return
    for (const threadId of this.dirtyIndex.ids()) {
      if (!this.db || !this.index) return
      try {
        const thread = await this.readThreadFromDisk(threadId)
        if (!thread) {
          this.deleteIndexRow(threadId)
          this.dirtyIndex.remove(threadId)
          continue
        }
        this.index.upsert(this.indexRecordForThread(thread))
        this.dirtyIndex.remove(threadId)
      } catch (error) {
        warnSqlite('repair dirty index thread', error)
        this.markSqliteDegraded('repair dirty index thread', error)
        return
      }
    }
  }

  private deleteIndexRow(threadId: string): void {
    this.rowReadability.forget(threadId)
    this.index?.delete(threadId)
    this.highWaterBuffer.clearThread(threadId)
  }

  private async appendMetadataNow(thread: ThreadRecord, options?: { sync?: boolean }): Promise<void> {
    await appendJsonlLine(this.metadataPath(thread.id), {
      kind: 'thread_metadata', version: 1, timestamp: this.nowIso(), thread: stripThreadItemBodies(thread)
    }, options)
    await this.maybeCompactMetadata(thread.id)
  }

  private async withMetadataMutation<T>(threadId: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.metadataQueues.get(threadId) ?? Promise.resolve()
    const run = previous.catch(() => undefined).then(operation)
    const guard = run.then(() => undefined, () => undefined)
    this.metadataQueues.set(threadId, guard)
    try { return await run } finally { if (this.metadataQueues.get(threadId) === guard) this.metadataQueues.delete(threadId) }
  }

  /** Compacts append-only metadata snapshots inside the per-thread queue. */
  private async maybeCompactMetadata(threadId: string): Promise<void> {
    const path = this.metadataPath(threadId)
    const tmpPath = `${path}.compact.tmp`
    try {
      const stats = await stat(path)
      const floor = this.metadataCompactFloor.get(threadId) ?? METADATA_COMPACT_MIN_BYTES
      if (stats.size < floor) return
      const record = await this.readLatestMetadata(threadId)
      if (!record) return
      const line: ThreadMetadataLine = {
        kind: 'thread_metadata',
        version: 1,
        timestamp: this.nowIso(),
        thread: stripThreadItemBodies(record)
      }
      const handle = await open(tmpPath, 'w')
      try {
        await handle.writeFile(`${JSON.stringify(line)}\n`, 'utf-8')
        await handle.sync()
      } finally {
        await handle.close()
      }
      await this.fileAccess.withReplacement(path, () => renameFileWithRetry(tmpPath, path))
      const compacted = await stat(path)
      setBoundedMap(
        this.metadataCompactFloor,
        threadId,
        Math.max(METADATA_COMPACT_MIN_BYTES, compacted.size * 4),
        METADATA_COMPACT_FLOOR_MAX_THREADS
      )
    } catch (error) {
      // On Windows the atomic rename can fail with EPERM while another
      // handle has the file open; the next append over the threshold simply
      // retries. Drop the temp file so failures do not accumulate litter.
      await rm(tmpPath, { force: true }).catch(() => undefined)
      console.warn(
        `[kun] metadata compaction skipped for ${threadId}: ${error instanceof Error ? error.message : String(error)}`
      )
    }
  }

  private indexRecordForThread(thread: ThreadRecord): ThreadIndexRecord {
    const itemSource = thread.turns.flatMap((turn) => turn.items)
    return {
      thread,
      messageCount: itemSource.length,
      eventSeqHighWater: 0,
      preview: previewFromItems(itemSource)
    }
  }

  private async readThreadFromDisk(threadId: string): Promise<ThreadRecord | null> {
    return this.documents.readThread(threadId)
  }

  private async readThreadMetadataFromDisk(threadId: string): Promise<ThreadRecord | null> {
    return this.documents.readMetadata(threadId)
  }

  private async readLatestMetadata(threadId: string): Promise<ThreadRecord | null> {
    return this.documents.readLatestMetadata(threadId)
  }

  private noteEventHighWaterSync(threadId: string, seq: number): void {
    if (!this.hasDb()) return
    this.highWaterBuffer.note(threadId, seq)
  }

  private invalidateFilesystemCache(): void {
    this.filesystemSummaries.invalidate()
  }

  private listFromFilesystem(): Promise<ThreadSummary[]> {
    return this.filesystemSummaries.list()
  }

  clearMemory(): void {
    this.documents.clear()
    this.filesystemSummaries.invalidate()
  }

  clearThreadMemory(threadId: string): void {
    this.documents.invalidate(threadId)
  }

  evictIdleMemory(maxIdleMs: number, now = Date.now()): void {
    this.documents.evictIdle(maxIdleMs, now)
    if (maxIdleMs <= 0) this.filesystemSummaries.invalidate()
  }

  memoryStats() {
    return this.documents.memoryStats()
  }

  shrinkMemory(options?: { checkpoint?: boolean }): void {
    if (!this.db) return
    try {
      if (options?.checkpoint) this.db.pragma('wal_checkpoint(PASSIVE)')
      this.db.pragma('shrink_memory')
    } catch {
      // Best-effort release of SQLite page cache must never mark the index degraded.
    }
  }

  indexStatus(): ThreadIndexStatusInfo {
    return this.hasDb() && this.backfill
      ? this.backfill.progress()
      : { status: 'unavailable', indexed: 0, total: 0 }
  }

  async hasHistoryReference(referenceId: string): Promise<boolean> {
    await this.ready()
    return hasThreadHistoryReference(this.dataDir, referenceId, (id) => this.getMetadata(id))
  }

  filesystemThreadIds(): Promise<string[]> {
    return historyReferenceThreadIds(this.dataDir)
  }

  readDeltaSummaries(ids: string[]): Promise<ThreadSummary[]> {
    return this.filesystemSummaries.readByIds(ids)
  }

  private rowHasReadableJsonl(row: ThreadRow): Promise<boolean> {
    return this.rowReadability.check(row)
  }

  private threadDir(threadId: string): string {
    assertSafeThreadId(threadId)
    return this.documents.threadDir(threadId)
  }

  private metadataPath(threadId: string): string {
    return this.documents.metadataPath(threadId)
  }

  private legacyThreadPath(threadId: string): string {
    return this.documents.legacyThreadPath(threadId)
  }

  private messagesPath(threadId: string): string {
    return this.documents.messagesPath(threadId)
  }

  private eventsPath(threadId: string): string {
    return this.documents.eventsPath(threadId)
  }
}
