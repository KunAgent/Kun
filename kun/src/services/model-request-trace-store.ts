import { createReadStream } from 'node:fs'
import { appendFile, mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { applyPosixMode } from '../security/posix-permissions.js'
import {
  MODEL_REQUEST_TRACE_SCHEMA_VERSION,
  ModelRequestTraceRecordSchema,
  type ModelRequestTraceRecord
} from '../contracts/model-request-trace.js'
import {
  ModelRequestTraceRetention,
  type ModelRequestTraceRetentionOptions
} from './model-request-trace-retention.js'

export const DEFAULT_MODEL_REQUEST_TRACE_PAGE_SIZE = 50
export const MAX_MODEL_REQUEST_TRACE_PAGE_SIZE = 200

export type ModelRequestTraceStorePage = {
  records: ModelRequestTraceRecord[]
  nextCursor?: string
  warnings: string[]
}

export type ModelRequestTraceStoreOptions = ModelRequestTraceRetentionOptions & {
  maxCachedThreads?: number
  /** Retention is on by default; `false` keeps every trace (tests only). */
  retention?: boolean
  /** Delay before the first maintenance pass of an otherwise idle store. */
  startupMaintenanceDelayMs?: number
}

const DEFAULT_STARTUP_MAINTENANCE_DELAY_MS = 2 * 60_000

const DEFAULT_MAX_CACHED_TRACE_THREADS = 64

/** Private, append-only, per-thread JSONL storage for completed model transports. */
export class ModelRequestTraceStore {
  private readonly root: string
  private readonly legacyRoot: string
  private readonly writes = new Map<string, Promise<void>>()
  private readonly pathLocks = new Map<string, Promise<void>>()
  private readonly recent = new Map<string, { records: ModelRequestTraceRecord[]; hasMore: boolean }>()
  private readonly recentLoads = new Map<string, Promise<void>>()
  private readonly pendingRecent = new Map<string, ModelRequestTraceRecord[]>()
  private readonly cacheLru = new Map<string, true>()
  private readonly warningSet = new Set<string>()
  private readonly retention?: ModelRequestTraceRetention
  private readonly maxCachedThreads: number
  private maintenanceTail: Promise<void> = Promise.resolve()
  private startupTimer: ReturnType<typeof setTimeout> | null = null
  private ready: Promise<void> | undefined

  constructor(dataDir: string, options: ModelRequestTraceStoreOptions = {}) {
    this.root = join(dataDir, 'observability', 'trajectory', 'records')
    this.legacyRoot = join(dataDir, 'observability', 'model-http')
    // Traces were unbounded in production (single files reached 300 MB and
    // the directory several GB). Retention now applies by default to both the
    // current and the legacy directory.
    if (options.retention !== false) {
      this.retention = new ModelRequestTraceRetention(
        this.root,
        options,
        [this.legacyRoot],
        (path, operation) => this.withPathLock(path, operation)
      )
      const delay = options.startupMaintenanceDelayMs ?? DEFAULT_STARTUP_MAINTENANCE_DELAY_MS
      this.startupTimer = setTimeout(() => {
        this.startupTimer = null
        void this.runMaintenance()
      }, delay)
      this.startupTimer.unref?.()
    }
    this.maxCachedThreads = normalizeCachedThreadLimit(options.maxCachedThreads)
  }

  memoryStats() {
    let cachedRecords = 0
    let pendingRecords = 0
    for (const page of this.recent.values()) cachedRecords += page.records.length
    for (const records of this.pendingRecent.values()) pendingRecords += records.length
    return {
      cachedThreads: this.recent.size, cachedRecords, pendingRecords,
      loadingThreads: this.recentLoads.size, writingThreads: this.writes.size
    }
  }

  /** Bounded maintenance pass serialized with other sweeps via per-file locks. */
  runMaintenance(): Promise<void> {
    const retention = this.retention
    if (!retention) return Promise.resolve()
    return this.enqueueMaintenance(() => retention.sweepNow())
  }

  append(record: ModelRequestTraceRecord): Promise<void> {
    const threadId = record.threadId
    const previous = this.writes.get(threadId) ?? Promise.resolve()
    const writeDone = previous
      .catch(() => undefined)
      .then(async () => {
        try {
          await this.ensureReady()
          const path = this.pathForThread(threadId)
          const trimmed = await this.withPathLock(path, async () => {
            await appendFile(path, `${JSON.stringify(record)}\n`, { encoding: 'utf8', mode: 0o600 })
            await applyPosixMode(path, 0o600)
            this.rememberRecent(threadId, record)
            return Boolean(await this.retention?.trimPathUnlocked(path))
          })
          if (trimmed) this.invalidateThreadRecentCache(threadId)
        } catch (error) {
          this.rememberWarning(classifyTracePersistenceError(error))
        }
      })
    this.writes.set(threadId, writeDone)
    void writeDone.finally(() => {
      if (this.writes.get(threadId) === writeDone) this.writes.delete(threadId)
    })
    const retention = this.retention
    if (!retention) return writeDone
    // Keep global maintenance outside per-thread `writes` so deleting this
    // thread never stalls behind an active global retention sweep.
    return writeDone.then(() =>
      retention.shouldSweepNow()
        ? this.enqueueMaintenance(() => retention.sweepIfDue())
        : undefined
    )
  }

  async list(
    threadId: string,
    options: { limit?: number; cursor?: string } = {}
  ): Promise<ModelRequestTraceStorePage> {
    await this.flushThread(threadId)
    const limit = normalizePageSize(options.limit)
    if (!options.cursor) {
      await this.ensureRecent(threadId)
      const recent = this.recent.get(threadId)
      // A trim or LRU eviction can race the scan. Re-read the durable page
      // once rather than returning an empty history or re-caching stale data.
      if (!recent) return this.scan(threadId, { limit })
      const records = recent.records.slice(0, limit)
      const hasMore = recent.hasMore || recent.records.length > limit
      return {
        records,
        ...(hasMore && records.length
          ? { nextCursor: encodeCursor(traceKey(records.at(-1)!)) }
          : {}),
        warnings: this.warnings()
      }
    }
    return this.scan(threadId, { limit, cursor: options.cursor })
  }

  private async scan(
    threadId: string,
    options: { limit: number; cursor?: string }
  ): Promise<ModelRequestTraceStorePage> {
    const before = decodeCursor(options.cursor)
    const retainedById = new Map<string, ModelRequestTraceRecord>()
    for (const path of this.pathsForThread(threadId)) try {
      const input = createReadStream(path, { encoding: 'utf8' })
      const lines = createInterface({ input, crlfDelay: Infinity })
      for await (const line of lines) {
        if (!line.trim()) continue
        let value: unknown
        try {
          value = JSON.parse(line)
        } catch {
          this.rememberWarning('one malformed trace record was ignored')
          continue
        }
        const parsed = ModelRequestTraceRecordSchema.safeParse(value)
        if (!parsed.success || parsed.data.threadId !== threadId) {
          this.rememberWarning('one invalid trace record was ignored')
          continue
        }
        if (before && compareTraceKey(traceKey(parsed.data), before) >= 0) continue
        retainedById.set(parsed.data.id, parsed.data)
      }
    } catch (error) {
      if (!isMissingFileError(error)) this.rememberWarning(`trace read failed: ${safeError(error)}`)
    }
    const retained = [...retainedById.values()]
      .sort((left, right) => compareTraceKey(traceKey(right), traceKey(left)))
      .slice(0, options.limit + 1)
    const hasMore = retained.length > options.limit
    const records = retained.slice(0, options.limit)
    return {
      records,
      ...(hasMore && records.length ? { nextCursor: encodeCursor(traceKey(records.at(-1)!)) } : {}),
      warnings: this.warnings()
    }
  }

  async deleteThread(threadId: string): Promise<void> {
    await this.flushThread(threadId)
    this.invalidateThreadRecentCache(threadId)
    const removals = await Promise.allSettled(
      this.pathsForThread(threadId).map((path) =>
        this.withPathLock(path, () => rm(path, { force: true }))
      )
    )
    // A reader can open the old file while either removal waits for a lock.
    // Retire that page and any in-flight scan after both paths have settled.
    this.invalidateThreadRecentCache(threadId)
    for (const removal of removals) {
      if (removal.status === 'rejected') {
        this.rememberWarning(`trace deletion failed: ${safeError(removal.reason)}`)
      }
    }
  }

  async shutdown(): Promise<void> {
    if (this.startupTimer) {
      clearTimeout(this.startupTimer)
      this.startupTimer = null
    }
    await Promise.all([
      ...[...this.writes.values()].map((write) => write.catch(() => undefined)),
      this.maintenanceTail.catch(() => undefined),
      ...[...this.pathLocks.values()].map((lock) => lock.catch(() => undefined))
    ])
  }

  warnings(): string[] {
    return [...this.warningSet]
  }

  private async ensureReady(): Promise<void> {
    this.ready ??= mkdir(this.root, { recursive: true, mode: 0o700 })
      .then(async () => { await applyPosixMode(this.root, 0o700) })
    await this.ready
  }

  private async flushThread(threadId: string): Promise<void> {
    await this.writes.get(threadId)?.catch(() => undefined)
  }

  private enqueueMaintenance(sweep: () => Promise<boolean>): Promise<void> {
    const queued = this.maintenanceTail
      .catch(() => undefined)
      .then(async () => {
        try {
          if (await sweep()) this.invalidateRecentCaches()
        } catch (error) {
          this.rememberWarning(`trace retention failed: ${safeError(error)}`)
        }
      })
    this.maintenanceTail = queued
    return queued
  }

  private async withPathLock<T>(path: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.pathLocks.get(path) ?? Promise.resolve()
    const run = previous.catch(() => undefined).then(operation)
    const guard = run.then(() => undefined, () => undefined)
    this.pathLocks.set(path, guard)
    try {
      return await run
    } finally {
      if (this.pathLocks.get(path) === guard) this.pathLocks.delete(path)
    }
  }

  private invalidateThreadRecentCache(threadId: string): void {
    this.recent.delete(threadId)
    this.recentLoads.delete(threadId)
    this.pendingRecent.delete(threadId)
    this.cacheLru.delete(threadId)
  }

  private async ensureRecent(threadId: string): Promise<void> {
    if (this.recent.has(threadId)) {
      this.touchCacheThread(threadId)
      return
    }
    let load = this.recentLoads.get(threadId)
    if (!load) {
      load = this.scan(threadId, { limit: MAX_MODEL_REQUEST_TRACE_PAGE_SIZE })
        .then((page) => {
          // A deletion or retention trim can invalidate this scan while it
          // waits on I/O. Never reinstall its stale page or take a new overlay.
          if (this.recentLoads.get(threadId) !== load) return
          const pending = this.pendingRecent.get(threadId) ?? []
          const byId = new Map(page.records.map((record) => [record.id, record]))
          for (const record of pending) byId.set(record.id, record)
          const records = [...byId.values()]
            .sort((left, right) => compareTraceKey(traceKey(right), traceKey(left)))
            .slice(0, MAX_MODEL_REQUEST_TRACE_PAGE_SIZE)
          this.touchCacheThread(threadId)
          this.recent.set(threadId, {
            records,
            hasMore: Boolean(page.nextCursor) ||
              byId.size > MAX_MODEL_REQUEST_TRACE_PAGE_SIZE
          })
          this.pendingRecent.delete(threadId)
        })
        .finally(() => {
          if (this.recentLoads.get(threadId) === load) {
            this.recentLoads.delete(threadId)
            this.pendingRecent.delete(threadId)
          }
        })
      this.recentLoads.set(threadId, load)
    }
    await load
  }

  private rememberRecent(threadId: string, record: ModelRequestTraceRecord): void {
    const recent = this.recent.get(threadId)
    if (!recent) {
      // The append is durable. A future first read scans the log anyway;
      // only writes racing an in-progress scan need a temporary overlay.
      if (!this.recentLoads.has(threadId)) return
      const pending = this.pendingRecent.get(threadId) ?? []
      pending.push(record)
      if (pending.length > MAX_MODEL_REQUEST_TRACE_PAGE_SIZE + 1) pending.shift()
      this.pendingRecent.set(threadId, pending)
      return
    }
    this.touchCacheThread(threadId)
    const records = [record, ...recent.records.filter((candidate) => candidate.id !== record.id)]
      .sort((left, right) => compareTraceKey(traceKey(right), traceKey(left)))
    const overflow = records.length > MAX_MODEL_REQUEST_TRACE_PAGE_SIZE
    this.recent.set(threadId, {
      records: records.slice(0, MAX_MODEL_REQUEST_TRACE_PAGE_SIZE),
      hasMore: recent.hasMore || overflow
    })
  }

  private pathForThread(threadId: string): string {
    return this.pathInRoot(this.root, threadId)
  }

  private pathsForThread(threadId: string): string[] {
    return [this.pathInRoot(this.legacyRoot, threadId), this.pathInRoot(this.root, threadId)]
  }

  private pathInRoot(root: string, threadId: string): string {
    const name = Buffer.from(threadId, 'utf8').toString('base64url') || 'empty'
    return join(root, `${name}.jsonl`)
  }

  private touchCacheThread(threadId: string): void {
    this.cacheLru.delete(threadId)
    this.cacheLru.set(threadId, true)
    while (this.cacheLru.size > this.maxCachedThreads) {
      const oldest = this.cacheLru.keys().next().value as string | undefined
      if (!oldest) break
      this.cacheLru.delete(oldest)
      this.recent.delete(oldest)
      this.pendingRecent.delete(oldest)
    }
  }

  private invalidateRecentCaches(): void {
    this.recent.clear()
    this.recentLoads.clear()
    this.pendingRecent.clear()
    this.cacheLru.clear()
  }

  private rememberWarning(value: string): void {
    if (this.warningSet.size >= 8 && !this.warningSet.has(value)) return
    this.warningSet.add(value.slice(0, 512))
  }
}

type TraceKey = { startedAt: string; sequence: number; id: string }

function traceKey(record: ModelRequestTraceRecord): TraceKey {
  return { startedAt: record.startedAt, sequence: record.sequence, id: record.id }
}

function compareTraceKey(left: TraceKey, right: TraceKey): number {
  const timestamp = left.startedAt.localeCompare(right.startedAt)
  if (timestamp !== 0) return timestamp
  const sequence = left.sequence - right.sequence
  return sequence === 0 ? left.id.localeCompare(right.id) : sequence
}

function encodeCursor(key: TraceKey): string {
  return Buffer.from(JSON.stringify({ v: MODEL_REQUEST_TRACE_SCHEMA_VERSION, ...key }), 'utf8').toString('base64url')
}

function decodeCursor(value: string | undefined): TraceKey | undefined {
  if (!value) return undefined
  try {
    const parsed = JSON.parse(Buffer.from(value, 'base64url').toString('utf8')) as Record<string, unknown>
    if (
      parsed.v !== MODEL_REQUEST_TRACE_SCHEMA_VERSION ||
      typeof parsed.startedAt !== 'string' ||
      typeof parsed.sequence !== 'number' ||
      typeof parsed.id !== 'string'
    ) return undefined
    return { startedAt: parsed.startedAt, sequence: parsed.sequence, id: parsed.id }
  } catch {
    return undefined
  }
}

function normalizePageSize(value: number | undefined): number {
  if (!Number.isFinite(value) || value === undefined) return DEFAULT_MODEL_REQUEST_TRACE_PAGE_SIZE
  return Math.min(MAX_MODEL_REQUEST_TRACE_PAGE_SIZE, Math.max(1, Math.floor(value)))
}

function normalizeCachedThreadLimit(value: number | undefined): number {
  if (!Number.isFinite(value) || value === undefined || value <= 0) {
    return DEFAULT_MAX_CACHED_TRACE_THREADS
  }
  return Math.max(1, Math.floor(value))
}

function isMissingFileError(error: unknown): boolean {
  return Boolean(error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT')
}

function safeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Classifies a trace-persistence failure so operators can distinguish disk
 * exhaustion from other write errors without parsing generic "fetch failed"
 * / "Internal server error" responses. Keeps the code path free of retry loops:
 * a failed append is reported once through the bounded warning set and the
 * in-memory active record remains servable.
 */
export function classifyTracePersistenceError(error: unknown): string {
  const code = String((error as { code?: unknown })?.code ?? '')
  const message = safeError(error)
  if (code === 'ENOSPC') {
    return `storage exhausted (ENOSPC); trace persistence degraded, in-memory records retained: ${message}`
  }
  if (code === 'EACCES' || code === 'EPERM') {
    return `trace persistence permission denied (${code}): ${message}`
  }
  return `trace persistence failed: ${message}`
}
