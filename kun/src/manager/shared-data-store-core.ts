import { ManagerMemoryDistillationPendingOwner } from './memory-distillation-pending-owner.js'
import { SqliteRoomStore } from '../rooms/room-store-sqlite.js'
import { randomUUID } from 'node:crypto'
import { readFile, rm } from 'node:fs/promises'
import { readHistoryReservationKeys } from '../history/history-reference-reservations.js'
import { join, relative, resolve, sep } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { HybridSessionStore } from '../adapters/hybrid/hybrid-session-store.js'
import { HybridMemoryStore } from '../adapters/hybrid/hybrid-memory-store.js'
import { HybridThreadStore } from '../adapters/hybrid/hybrid-thread-store.js'
import {
  FileArtifactStore,
  type ArtifactStore
} from '../artifacts/artifact-store.js'
import { FileAttachmentStore, type AttachmentStore } from '../attachments/attachment-store.js'
import {
  AttachmentsCapabilityConfig,
  MemoryCapabilityConfig
} from '../contracts/capabilities.js'
import { DEFAULT_GRAPH_RUNTIME_CONFIG, type GraphRuntimeConfig } from '../config/kun-config.js'
import { type RuntimeEvent as RuntimeEventValue } from '../contracts/events.js'
import { threadStatusForRecord } from '../domain/queue-execution-state.js'
import type { ThreadExecutionLease } from '../contracts/runtime-flavor.js'
import { makeErrorItem } from '../domain/item.js'
import { finishTurn } from '../domain/turn.js'
import { finalizeTurnItems } from '../domain/turn-item-finalization.js'
import type { MemoryStore } from '../memory/memory-store.js'
import { FileGraphRunStore, type GraphRunStore } from '../graph/graph-run-store.js'
import type { SessionStore } from '../ports/session-store.js'
import type { ThreadStore } from '../ports/thread-store.js'
import { atomicWriteFile } from '../adapters/file/atomic-write.js'
import { RevisionConflictError } from './revisioned-document-store.js'
import { ManagerMemoryFeedbackOwner } from './memory-feedback-owner.js'
import { setBoundedMap, touchBoundedMap, type BoundedCacheStats } from '../shared/bounded-collection.js'

const ATOMIC_JSON_CACHE_MAX_ENTRIES = 64
const ATOMIC_JSON_CACHE_MAX_BYTES = 2 * 1024 * 1024
const SEQ_FLOORS_MAX_THREADS = 1_024
const RESERVED_SEQS_MAX_THREADS = 1_024
const RESERVED_SEQS_MAX_PER_THREAD = 1_024
const CONTROL_THREADS_MAX_ENTRIES = 1_024
const ATTACHMENT_STORES_MAX_ENTRIES = 16

type AtomicJsonDocumentEntry = {
  revision: number
  initialized: boolean
  cached: boolean
  value: unknown | null
  bytes: number
  lastAccessedAt: number
  queue: Promise<unknown>
}

export type ManagerSharedDataMemoryStats = {
  sessionItems: BoundedCacheStats
  itemIndexViews: BoundedCacheStats
  threadRecords: BoundedCacheStats
  threadMetadataMirrors: BoundedCacheStats
  threadItemsMirrors: BoundedCacheStats
  atomicJson: BoundedCacheStats
}

import {
  finishedTurnStatus,
  ownerLeaseExpiredItemId,
  ownerLeaseExpiredMessage
} from './shared-data-store-contracts.js'
import type { ManagerSessionStoreOperation } from './shared-data-store-contracts.js'

export abstract class ManagerSharedDataStoreCore {
  readonly threadStore: ThreadStore
  readonly sessionStore: SessionStore
  readonly roomStore: SqliteRoomStore
  protected readonly hybridThreadStore: HybridThreadStore
  protected readonly artifactStore: ArtifactStore
  protected readonly attachmentStores = new Map<string, AttachmentStore>()
  protected attachmentQueue: Promise<unknown> = Promise.resolve()
  protected readonly graphStore: GraphRunStore
  protected graphConfig: GraphRuntimeConfig = DEFAULT_GRAPH_RUNTIME_CONFIG
  protected graphQueue: Promise<unknown> = Promise.resolve()
  protected memoryRepository: HybridMemoryStore | undefined
  protected readonly memoryDistillationPending: ManagerMemoryDistillationPendingOwner
  protected readonly memoryFeedback: ManagerMemoryFeedbackOwner
  protected memoryQueue: Promise<unknown> = Promise.resolve()
  protected readonly seqFloors = new Map<string, number>()
  protected readonly reservedSeqs = new Map<string, Set<number>>()
  protected readonly seqQueues = new Map<string, Promise<unknown>>()
  protected readonly mutationQueues = new Map<string, Promise<unknown>>()
  protected readonly controlThreads = new Map<string, string>()
  protected readonly dataDir: string
  private readonly atomicJsonEpoch = randomUUID()
  protected readonly atomicJsonDocuments = new Map<string, AtomicJsonDocumentEntry>()
  private readonly atomicJsonCachedKeys = new Set<string>()
  private atomicJsonCachedBytes = 0
  private readonly atomicJsonMaxBytes: number
  private readonly now: () => number

  protected constructor(input: {
    dataDir: string
    threadStore: HybridThreadStore
    sessionStore: HybridSessionStore
    atomicJsonMaxBytes?: number
    now?: () => number
  }) {
    this.dataDir = resolve(input.dataDir)
    this.atomicJsonMaxBytes = Math.max(1, Math.floor(input.atomicJsonMaxBytes ?? ATOMIC_JSON_CACHE_MAX_BYTES))
    this.now = input.now ?? Date.now
    this.roomStore = new SqliteRoomStore({ path: resolve(this.dataDir, 'rooms', 'rooms.sqlite') })
    this.memoryDistillationPending = new ManagerMemoryDistillationPendingOwner(this.dataDir)
    this.memoryFeedback = new ManagerMemoryFeedbackOwner({
      dataDir: this.dataDir,
      memoryStore: (config) => this.memoryStore(config)
    })
    this.hybridThreadStore = input.threadStore
    this.threadStore = input.threadStore
    this.sessionStore = input.sessionStore
    this.artifactStore = new FileArtifactStore(resolve(this.dataDir, 'artifacts'))
    this.graphStore = new FileGraphRunStore({
      rootDir: resolve(this.dataDir, 'graphs'),
      config: () => this.graphConfig,
      artifactStore: this.artifactStore
    })
  }

  protected abstract executeSessionNow(
    operation: ManagerSessionStoreOperation,
    value: unknown
  ): Promise<unknown>

  listHistoryReservationKeys(): Promise<string[]> {
    return readHistoryReservationKeys(this.dataDir)
  }

  async readAtomicJson(path: string): Promise<{ revision: number; value: unknown | null }> {
    const target = this.safeDataPath(path)
    const document = this.atomicJsonDocument(target)
    return this.enqueueAtomicJsonRead(document, async () => {
      const value = await this.loadAtomicJson(target, document)
      return { revision: document.revision, value }
    })
  }

  /**
   * Revisions restart with each Manager process, so the etag carries a
   * per-process epoch: a client can never match a revision of another Manager.
   */
  async readAtomicJsonConditional(path: string, ifNoneMatch?: string): Promise<
    | { revision: number; etag: string; unchanged: true }
    | { revision: number; etag: string; value: unknown | null }
  > {
    const target = this.safeDataPath(path)
    const document = this.atomicJsonDocument(target)
    return this.enqueueAtomicJsonRead(document, async () => {
      if (document.initialized && ifNoneMatch === `${this.atomicJsonEpoch}:${document.revision}`) {
        if (document.cached) await this.loadAtomicJson(target, document)
        return { revision: document.revision, etag: ifNoneMatch, unchanged: true } as const
      }
      const value = await this.loadAtomicJson(target, document)
      const etag = `${this.atomicJsonEpoch}:${document.revision}`
      if (ifNoneMatch === etag) return { revision: document.revision, etag, unchanged: true } as const
      return { revision: document.revision, etag, value }
    })
  }

  private enqueueAtomicJsonRead<T>(document: AtomicJsonDocumentEntry, read: () => Promise<T>): Promise<T> {
    // Hold the document queue through the disk read and capture of its revision.
    const run = document.queue.then(read)
    document.queue = run.then(() => undefined, () => undefined)
    return run
  }

  async writeAtomicJson(input: {
    path: string
    expectedRevision: number
    value: unknown
    beforeCommit?: () => void
  }): Promise<{ revision: number; value: unknown }> {
    const target = this.safeDataPath(input.path)
    const document = this.atomicJsonDocument(target)
    const run = document.queue.catch(() => undefined).then(async () => {
      await this.assertProviderRegistryWritable(target)
      const currentValue = await this.loadAtomicJson(target, document)
      // Treat an already-satisfied JSON write as success even when the caller
      // read an older Manager revision. Runtime initialization and GUI catalog
      // reconciliation can independently converge on the same canonical
      // document; rewriting that identical value only churns the Manager CAS
      // revision and can starve a real startup mutation behind no-op writers.
      if (isDeepStrictEqual(currentValue, input.value)) {
        return { revision: document.revision, value: input.value }
      }
      if (document.revision !== input.expectedRevision) {
        throw new RevisionConflictError(document.revision)
      }
      const serialized = `${JSON.stringify(input.value, null, 2)}\n`
      await atomicWriteFile(target, serialized, {
        beforeCommit: input.beforeCommit,
        allowDirectWriteFallback: !requiresAtomicReplace(this.dataDir, target)
      })
      document.revision += 1
      document.initialized = true
      this.cacheAtomicJsonValue(target, document, input.value, Buffer.byteLength(serialized, 'utf8'))
      return { revision: document.revision, value: input.value }
    })
    document.queue = run.then(() => undefined, () => undefined)
    return run
  }

  async deleteAtomicJson(input: {
    path: string
    expectedRevision: number
    beforeCommit?: () => void
  }): Promise<{ revision: number; value: null }> {
    const target = this.safeDataPath(input.path)
    const document = this.atomicJsonDocument(target)
    const run = document.queue.catch(() => undefined).then(async () => {
      await this.assertProviderRegistryWritable(target)
      await this.loadAtomicJson(target, document)
      if (document.revision !== input.expectedRevision) {
        throw new RevisionConflictError(document.revision)
      }
      input.beforeCommit?.()
      await rm(target, { force: true })
      document.revision += 1
      document.initialized = true
      this.cacheAtomicJsonValue(target, document, null, 0)
      return { revision: document.revision, value: null } as const
    })
    document.queue = run.then(() => undefined, () => undefined)
    return run
  }

  clearAtomicJsonCache(): void {
    for (const key of [...this.atomicJsonCachedKeys]) {
      const document = this.atomicJsonDocuments.get(key)
      if (document) this.evictAtomicJsonValue(key, document)
      else this.atomicJsonCachedKeys.delete(key)
    }
    this.atomicJsonCachedBytes = 0
  }

  evictIdleAtomicJson(maxIdleMs: number, now = this.now()): void {
    if (maxIdleMs <= 0) {
      this.clearAtomicJsonCache()
      return
    }
    for (const key of [...this.atomicJsonCachedKeys]) {
      const document = this.atomicJsonDocuments.get(key)
      if (!document) {
        this.atomicJsonCachedKeys.delete(key)
        continue
      }
      if (now - document.lastAccessedAt >= maxIdleMs) {
        this.evictAtomicJsonValue(key, document)
      }
    }
  }

  shrinkSqliteMemory(options?: { checkpoint?: boolean }): void {
    this.hybridThreadStore.shrinkMemory(options)
    this.memoryRepository?.shrinkMemory?.(options)
    this.roomStore.shrinkMemory(options)
  }

  reclaimMemory(options: { aggressive?: boolean; idleTtlMs?: number; checkpoint?: boolean; now?: number } = {}): void {
    const maxIdleMs = options.aggressive ? 0 : Math.max(0, options.idleTtlMs ?? 120_000)
    const now = options.now ?? this.now()
    ;(this.sessionStore as HybridSessionStore).evictIdleMemory(maxIdleMs, now)
    this.hybridThreadStore.evictIdleMemory(maxIdleMs, now)
    this.evictIdleAtomicJson(maxIdleMs, now)
    this.shrinkSqliteMemory({ checkpoint: options.checkpoint })
  }

  memoryStats(): ManagerSharedDataMemoryStats {
    const session = (this.sessionStore as HybridSessionStore).memoryStats()
    const thread = this.hybridThreadStore.memoryStats()
    return {
      sessionItems: session.items,
      itemIndexViews: session.itemIndexViews,
      threadRecords: thread.records,
      threadMetadataMirrors: thread.metadataMirrors,
      threadItemsMirrors: thread.itemsMirrors,
      atomicJson: {
        entries: this.atomicJsonCachedKeys.size,
        bytes: this.atomicJsonCachedBytes,
        maxBytes: this.atomicJsonMaxBytes
      }
    }
  }

  async close(): Promise<void> {
    await this.memoryQueue.catch(() => undefined)
    try {
      await (this.sessionStore as HybridSessionStore).close()
    } finally {
      try {
        await this.memoryRepository?.shutdown?.()
      } finally {
        try {
          await this.hybridThreadStore.shutdown()
        } finally {
          await this.roomStore.close()
        }
      }
    }
  }

  /**
   * Manager-owned orphan settlement. A Runtime may never sweep another
   * Runtime's live turn; only an expired owner lease reaches this path.
   */
  async reconcileExpiredLease(lease: ThreadExecutionLease): Promise<boolean> {
    return this.enqueueMutation(lease.threadId, async () => {
      const thread = await this.threadStore.get(lease.threadId)
      if (!thread) return false
      const target = thread.turns.find((turn) => turn.id === lease.turnId)
      if (!target) return false
      const wasActive = target.status === 'queued' || target.status === 'running'
      const terminalStatus = wasActive
        ? 'failed' as const
        : finishedTurnStatus(target.status)
      // A second reconciliation after a partial write must still settle the
      // session, but a lease that expired after a healthy completion must not
      // manufacture a new failure.
      if (!terminalStatus) return false
      const now = new Date().toISOString()
      const currentTurnIds = new Set(thread.turns.map((turn) => turn.id))
      // A pre-fix rewind could leave a live-only running checkpoint whose turn
      // no longer exists. Do not canonize that ghost while settling a different
      // lease; the authoritative rewrite below retires its live checkpoint.
      const sessionItems = (await this.sessionStore.loadItems(lease.threadId)).filter((item) =>
        (item.status !== 'pending' && item.status !== 'running') || currentTurnIds.has(item.turnId)
      )
      let nextItems = finalizeTurnItems(sessionItems, {
        turnId: lease.turnId,
        status: terminalStatus,
        finishedAt: target.finishedAt ?? now
      })
      const shouldRecordLeaseFailure = wasActive || (
        target.status === 'failed' &&
        target.error === ownerLeaseExpiredMessage(lease)
      )
      const errorItemId = ownerLeaseExpiredItemId(lease.turnId)
      if (shouldRecordLeaseFailure && !nextItems.some((item) => item.id === errorItemId)) {
        nextItems = [...nextItems, makeErrorItem({
          id: errorItemId,
          turnId: lease.turnId,
          threadId: lease.threadId,
          message: 'Turn owner stopped heartbeating.',
          code: 'owner_lease_expired',
          severity: 'warning'
        })]
      }
      if (nextItems !== sessionItems) {
        await this.executeSessionNow('rewriteItems', {
          threadId: lease.threadId,
          items: nextItems
        })
      }

      if (!wasActive) return nextItems !== sessionItems
      const turns = thread.turns.map((turn) => turn.id === lease.turnId
        ? {
            ...finishTurn(turn, 'failed', now),
            terminalCode: 'owner_lease_expired',
            managerLeaseSettlement: {
              code: 'owner_lease_expired' as const,
              ownerFlavor: lease.ownerFlavor,
              ownerInstanceId: lease.ownerInstanceId,
              fencingToken: lease.fencingToken,
              settledAt: now
            },
            error: ownerLeaseExpiredMessage(lease)
          }
        : turn)
      const hasQueuedTurns = turns.some((turn) => turn.status === 'queued')
      const nextQueueControl = hasQueuedTurns && thread.queueControl?.reason !== 'user_stop'
        ? { reason: 'restart_recovery' as const, sourceTurnId: lease.turnId, pausedAt: now }
        : thread.queueControl
      const nextThread = {
        ...thread,
        turns,
        ...(nextQueueControl ? { queueControl: nextQueueControl } : {}),
        status: thread.status,
        updatedAt: now
      }
      nextThread.status = threadStatusForRecord(nextThread)
      await this.threadStore.upsert(nextThread)
      const seq = await this.allocateEventSeq(lease.threadId)
      await this.executeSessionNow('appendEvent', {
        threadId: lease.threadId,
        event: {
          kind: 'turn_failed',
          threadId: lease.threadId,
          turnId: lease.turnId,
          seq,
          timestamp: now,
          message: 'Turn owner stopped heartbeating.',
          code: 'owner_lease_expired',
          severity: 'warning'
        }
      })
      return true
    })
  }

  protected async allocateEventSeq(
    threadId: string,
    assertCurrent?: () => void
  ): Promise<number> {
    return this.enqueueSeq(threadId, async () => {
      assertCurrent?.()
      let floor = touchBoundedMap(this.seqFloors, threadId)
      if (floor === undefined) {
        floor = await this.sessionStore.highestSeq(threadId)
        assertCurrent?.()
        floor = Math.max(floor, this.reservedEventSeqFloor(threadId))
      }
      const reserved = this.reservedSeqs.get(threadId)
      // Outstanding allocations are promises to the caller, not evictable hints.
      if (reserved ? reserved.size >= RESERVED_SEQS_MAX_PER_THREAD : this.reservedSeqs.size >= RESERVED_SEQS_MAX_THREADS) {
        throw new Error('Manager event sequence reservation capacity exhausted')
      }
      const next = floor + 1
      setBoundedMap(this.seqFloors, threadId, next, SEQ_FLOORS_MAX_THREADS)
      if (reserved) reserved.add(next)
      else this.reservedSeqs.set(threadId, new Set([next]))
      return next
    })
  }

  protected reservedEventSeqFloor(threadId: string): number {
    let floor = 0
    for (const seq of this.reservedSeqs.get(threadId) ?? []) floor = Math.max(floor, seq)
    return floor
  }

  protected noteEventSeq(threadId: string, seq: number): void {
    const current = Math.max(seq, this.seqFloors.get(threadId) ?? 0, this.reservedEventSeqFloor(threadId))
    setBoundedMap(this.seqFloors, threadId, current, SEQ_FLOORS_MAX_THREADS)
  }

  controlThread(kind: 'approval' | 'user-input', id: string): string | null {
    return touchBoundedMap(this.controlThreads, `${kind}:${id}`) ?? null
  }

  protected noteControlEvent(event: RuntimeEventValue): void {
    if (event.kind === 'approval_requested') {
      setBoundedMap(this.controlThreads, `approval:${event.approvalId}`, event.threadId, CONTROL_THREADS_MAX_ENTRIES)
    } else if (event.kind === 'approval_resolved') {
      this.controlThreads.delete(`approval:${event.approvalId}`)
    } else if (event.kind === 'user_input_requested') {
      setBoundedMap(this.controlThreads, `user-input:${event.inputId}`, event.threadId, CONTROL_THREADS_MAX_ENTRIES)
    } else if (event.kind === 'user_input_resolved') {
      this.controlThreads.delete(`user-input:${event.inputId}`)
    }
  }

  protected async enqueueSeq<T>(threadId: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.seqQueues.get(threadId) ?? Promise.resolve()
    const current = previous.catch(() => undefined).then(operation)
    const guard = current.then(() => undefined, () => undefined)
    this.seqQueues.set(threadId, guard)
    try {
      return await current
    } finally {
      if (this.seqQueues.get(threadId) === guard) this.seqQueues.delete(threadId)
    }
  }

  protected async enqueueMutation<T>(threadId: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.mutationQueues.get(threadId) ?? Promise.resolve()
    const current = previous.catch(() => undefined).then(operation)
    const guard = current.then(() => undefined, () => undefined)
    this.mutationQueues.set(threadId, guard)
    try {
      return await current
    } finally {
      if (this.mutationQueues.get(threadId) === guard) this.mutationQueues.delete(threadId)
    }
  }

  protected safeDataPath(path: string): string {
    const target = resolve(this.dataDir, path)
    const pathRelative = relative(this.dataDir, target)
    const sharedMcpPath = resolve(this.dataDir, '..', 'mcp.json')
    if (target !== sharedMcpPath && (
      !pathRelative ||
      pathRelative === '.' ||
      pathRelative.startsWith(`..${sep}`) ||
      pathRelative === '..'
    )) {
      throw new Error('atomic JSON path must be a file below the canonical data directory')
    }
    if (!/\.json$/iu.test(target)) throw new Error('manager atomic document must use a .json filename')
    return target
  }

  protected atomicJsonDocument(path: string): AtomicJsonDocumentEntry {
    let document = this.atomicJsonDocuments.get(path)
    if (!document) {
      document = { revision: 0, initialized: false, cached: false, value: null, bytes: 0, lastAccessedAt: 0, queue: Promise.resolve() }
      this.atomicJsonDocuments.set(path, document)
    }
    return document
  }

  protected memoryStore(config: z.infer<typeof MemoryCapabilityConfig>): MemoryStore {
    if (!this.memoryRepository) {
      this.memoryRepository = new HybridMemoryStore({
        dataDir: this.dataDir,
        config
      })
    }
    return this.memoryRepository
  }

  protected attachmentStore(config: z.infer<typeof AttachmentsCapabilityConfig>): AttachmentStore {
    const key = JSON.stringify(config)
    let store = touchBoundedMap(this.attachmentStores, key)
    if (!store) {
      store = new FileAttachmentStore({
        rootDir: resolve(this.dataDir, 'attachments'),
        config,
        isRetained: (id) => this.roomStore.isAttachmentReferenced(id)
      })
      setBoundedMap(this.attachmentStores, key, store, ATTACHMENT_STORES_MAX_ENTRIES)
    }
    return store
  }

  private async assertProviderRegistryWritable(target: string): Promise<void> {
    if (relative(this.dataDir, target).split(sep).join('/') !== 'model-connections.v1.json') return
    const current = await this.readAtomicJson(join(this.dataDir, 'model-connections.v2.json'))
    if (current.value && typeof current.value === 'object' &&
        (current.value as { schemaVersion?: unknown }).schemaVersion === 2) {
      throw new Error('Provider configuration was upgraded to v2; the v1 recovery file is read-only')
    }
  }

  protected async loadAtomicJson(
    path: string,
    document: AtomicJsonDocumentEntry
  ): Promise<unknown | null> {
    if (document.initialized && document.cached) {
      document.lastAccessedAt = this.now()
      this.atomicJsonCachedKeys.delete(path)
      this.atomicJsonCachedKeys.add(path)
      return document.value
    }
    let value: unknown | null
    let bytes = 0
    try {
      const raw = await readFile(path, 'utf8')
      bytes = Buffer.byteLength(raw, 'utf8')
      value = JSON.parse(raw) as unknown
      if (!document.initialized) document.revision = 1
    } catch (error) {
      if (String((error as { code?: unknown })?.code ?? '') !== 'ENOENT') throw error
      value = null
      if (!document.initialized) document.revision = 0
    }
    document.initialized = true
    this.cacheAtomicJsonValue(path, document, value, bytes)
    return value
  }

  private cacheAtomicJsonValue(
    path: string,
    document: AtomicJsonDocumentEntry,
    value: unknown | null,
    bytes: number
  ): void {
    this.evictAtomicJsonValue(path, document)
    if (bytes > this.atomicJsonMaxBytes) return
    document.cached = true
    document.value = value
    document.bytes = bytes
    document.lastAccessedAt = this.now()
    this.atomicJsonCachedKeys.add(path)
    this.atomicJsonCachedBytes += bytes
    while (
      this.atomicJsonCachedKeys.size > ATOMIC_JSON_CACHE_MAX_ENTRIES ||
      this.atomicJsonCachedBytes > this.atomicJsonMaxBytes
    ) {
      const oldest = this.atomicJsonCachedKeys.values().next().value
      if (oldest === undefined) break
      const target = this.atomicJsonDocuments.get(oldest)
      if (target) this.evictAtomicJsonValue(oldest, target)
      else this.atomicJsonCachedKeys.delete(oldest)
    }
  }

  private evictAtomicJsonValue(path: string, document: AtomicJsonDocumentEntry): void {
    if (document.cached) {
      this.atomicJsonCachedBytes = Math.max(0, this.atomicJsonCachedBytes - document.bytes)
    }
    document.cached = false
    document.value = null
    document.bytes = 0
    this.atomicJsonCachedKeys.delete(path)
  }
}

const ATOMIC_REPLACE_PATHS = new Set([
  'agent-dispatch/intents.json',
  'model-connections.v1.json',
  'model-connections.v2.json',
  'model-metadata-v1-backup.json',
  'model-catalog/revision.json',
  'provider-header-migration.v1.json',
  'model-gateway/gateway-token-budget.v1.json',
  'model-gateway/api-key.enc.json',
  'model-gateway/clients.enc.json',
  'credentials/credentials.enc.json',
  'extensions/accounts.json',
  'extensions/provider-bindings.json'
])

export function requiresAtomicReplace(dataDir: string, path: string): boolean {
  const normalized = relative(resolve(dataDir), resolve(path)).split(sep).join('/')
  return ATOMIC_REPLACE_PATHS.has(normalized)
}
