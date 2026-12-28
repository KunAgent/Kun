import { referenceUnchangedItems } from './session-history-rewrite.js'
import { z } from 'zod'
import { HarnessSessionStateEvent } from '../contracts/harness-session-state.js'
import { ContextSnapshotEvent } from '../contracts/context-snapshot.js'
import { ItemHistoryContentSchema } from '../contracts/item-history.js'
import type {
  ArtifactStore,
  PutArtifactInput,
  PutArtifactResult,
  ReadRangeOptions,
  StoredArtifactMeta
} from '../artifacts/artifact-store.js'
import type { AttachmentContent, AttachmentStore } from '../attachments/attachment-store.js'
import type { AttachmentsCapabilityConfig } from '../contracts/capabilities.js'
import type { GraphRuntimeConfig } from '../config/kun-config.js'
import {
  AttachmentDiagnostics,
  AttachmentMetadata,
  AttachmentUploadRequest
} from '../contracts/attachments.js'
import { RuntimeEvent, UsageEvent, type RuntimeEvent as RuntimeEventValue } from '../contracts/events.js'
import {
  GraphCommandResultV1Schema,
  GraphEventEnvelopeV1Schema,
  GraphRunV1Schema
} from '../contracts/graph.js'
import { TurnItem, type TurnItem as TurnItemValue } from '../contracts/items.js'
import type { AgentSession } from '../domain/session.js'
import type {
  AppendGraphEventInput,
  AppendGraphEventResult,
  CreateGraphRunInput,
  GraphEventReplay,
  GraphRunListFilter,
  GraphRunStore,
  GraphStoreDiagnostic
} from '../graph/graph-run-store.js'
import type {
  EventHistoryPage,
  EventHistoryPageOptions,
  ItemHistoryCompactionResult,
  ItemHistoryCommit,
  ItemHistoryPage,
  ItemHistoryPageOptions,
  ItemHistorySnapshot,
  ItemTextSearchOptions,
  SessionLatestUsageSnapshot,
  SessionStore,
  SessionUsageQueryOptions,
  SessionUsageRecord
} from '../ports/session-store.js'
import {
  SessionUsageAggregateResponseSchema,
  type SessionUsageAggregateQuery,
  type SessionUsageAggregateResponse
} from '../contracts/usage-query.js'
import type { ThreadStore } from '../ports/thread-store.js'
import type { ServiceManagerConnection } from './manager-client.js'
import { openManagerRequestSignal } from './manager-client-lifetime.js'
import {
  callManagerStore,
  callManagerStoreWithTransport,
  MANAGER_USAGE_REQUEST_TIMEOUT_MS
} from './remote-data-store-request.js'
import { setBoundedMap } from '../shared/bounded-collection.js'
import { ManagerRemoteThreadStore } from './remote-thread-store.js'
import {
  decodeBinaryAttachmentBuffer,
  encodeBinaryAttachmentFrame,
  resolveInProcessManager
} from './in-process-manager-transport.js'
import { ATTACHMENT_BINARY_CAPABILITY } from './service-manager-router-attachments.js'
import { managerErrorCode, ServiceManagerHttpError } from './usage-errors.js'
export { ManagerRemoteThreadStore } from './remote-thread-store.js'
export { resolveManagerDataRequestTimeoutMs } from './remote-data-store-request.js'

const ItemSnapshotSchema = z.object({
  revision: z.number().int().nonnegative(),
  items: z.array(TurnItem),
  replayAfterSeq: z.number().int().nonnegative().optional()
})
const ItemCommitSchema = z.discriminatedUnion('applied', [
  z.object({ applied: z.literal(true), revision: z.number().int().nonnegative() }),
  z.object({
    applied: z.literal(false),
    reason: z.enum(['conflict', 'closed']),
    revision: z.number().int().nonnegative().optional()
  })
])
const ItemCompactionSchema = z.object({
  compacted: z.boolean(),
  beforeBytes: z.number().int().nonnegative(),
  afterBytes: z.number().int().nonnegative(),
  itemCount: z.number().int().nonnegative()
})
const EventPageSchema = z.object({
  events: z.array(RuntimeEvent),
  nextCursor: z.string().optional(),
  hasMore: z.boolean(),
  eventBytes: z.number().int().nonnegative()
})
const ItemPageSchema = z.object({
  content: ItemHistoryContentSchema.optional(),
  items: z.array(TurnItem),
  nextCursor: z.string().optional(),
  hasMore: z.boolean(),
  itemBytes: z.number().int().nonnegative(),
  replayAfterSeq: z.number().int().nonnegative().optional()
})
const UsageRecordSchema = z.object({
  threadId: z.string(),
  turnId: z.string().optional(),
  model: z.string().optional(),
  providerId: z.string().optional(),
  accountId: z.string().optional(),
  workspace: z.string().optional(),
  completedAt: z.string(),
  usage: z.record(z.string(), z.unknown())
})
const UsageCheckpointRecordSchema = UsageEvent.pick({ seq: true, usage: true, usageCheckpoint: true, providerId: true, accountId: true, harnessId: true })
const LatestUsageSchema = z.object({
  threadId: z.string(),
  seq: z.number().int().nonnegative(),
  usage: z.record(z.string(), z.unknown())
})
const AgentSessionSchema = z.object({
  historyRefId: z.string().min(1).optional(),
  workspace: z.string().min(1).optional(),
  threadId: z.string(),
  turnId: z.string(),
  startedAt: z.string(),
  updatedAt: z.string(),
  items: z.array(TurnItem),
  events: z.array(RuntimeEvent),
  closed: z.boolean()
})
const ArtifactMetaSchema = z.object({
  id: z.string(),
  byteSize: z.number().int().nonnegative(),
  lineCount: z.number().int().nonnegative(),
  mimeType: z.string().optional(),
  source: z.enum(['mcp', 'web', 'bash', 'attachment', 'remote-log', 'tool', 'other']).optional(),
  origin: z.string().optional(),
  origins: z.array(z.string()).optional(),
  originHistoryComplete: z.literal(true).optional(),
  retention: z.literal('linked').optional(),
  linkedOwners: z.array(z.string()).optional(),
  createdAt: z.string()
}).strict()
const ArtifactSummarySchema = z.object({
  artifactId: z.string(),
  byteSize: z.number().int().nonnegative(),
  lineCount: z.number().int().nonnegative(),
  inline: z.string(),
  truncated: z.boolean()
}).strict()
const PutArtifactResultSchema = z.object({
  meta: ArtifactMetaSchema,
  summary: ArtifactSummarySchema,
  deduped: z.boolean()
}).strict()
const AppendGraphEventResultSchema = z.object({
  state: GraphRunV1Schema,
  envelope: GraphEventEnvelopeV1Schema,
  duplicate: z.boolean()
}).strict()
const GraphEventReplaySchema = z.object({
  events: z.array(GraphEventEnvelopeV1Schema),
  replayFloorSeq: z.number().int().nonnegative(),
  currentSeq: z.number().int().nonnegative(),
  snapshotSeq: z.number().int().nonnegative(),
  truncated: z.boolean()
}).strict()
const GraphStoreDiagnosticSchema = z.object({
  runId: z.string(),
  code: z.enum(['corrupt_journal', 'missing_artifact', 'invalid_state']),
  message: z.string(),
  retryable: z.boolean()
}).strict()
const AttachmentContentSchema = AttachmentMetadata.extend({
  dataBase64: z.string()
}).strict()

const EVENT_WATCH_POLL_MS = 250
const EVENT_WATCH_POLL_MAX_MS = 2_000
const MAX_SNAPSHOT_BASELINE_THREADS = 4

export function createManagerRemoteStores(manager: ServiceManagerConnection): {
  threadStore: ThreadStore
  sessionStore: SessionStore
} {
  return {
    threadStore: new ManagerRemoteThreadStore(manager),
    sessionStore: new ManagerRemoteSessionStore(manager)
  }
}

export class ManagerRemoteSessionStore implements SessionStore {
  async itemHistoryVersion(threadId: string): Promise<string> {
    return z.string().parse(await this.call('itemHistoryVersion', { threadId }))
  }
  /** Used by the HTTP SSE route to bridge events emitted by the other flavor. */
  readonly isManagerBacked = true
  private readonly snapshotBaselines = new Map<string, ItemHistorySnapshot>()

  constructor(private readonly manager: ServiceManagerConnection) {}

  private rememberSnapshotBaseline(threadId: string, snapshot: ItemHistorySnapshot): void {
    setBoundedMap(
      this.snapshotBaselines,
      threadId,
      { ...snapshot, items: [...snapshot.items] },
      MAX_SNAPSHOT_BASELINE_THREADS
    )
  }

  async allocateEventSeq(threadId: string): Promise<number> {
    return z.number().int().positive().parse(await this.call('allocateEventSeq', { threadId }))
  }

  async appendEvent(threadId: string, event: RuntimeEventValue): Promise<void> {
    await this.call('appendEvent', { threadId, event })
  }

  async appendItem(threadId: string, item: TurnItemValue): Promise<void> {
    this.snapshotBaselines.delete(threadId)
    await this.call('appendItem', { threadId, item })
  }

  async checkpointLiveItem(
    threadId: string,
    item: TurnItemValue,
    representedSeq: number
  ): Promise<void> {
    this.snapshotBaselines.delete(threadId)
    await this.call('checkpointLiveItem', { threadId, item, representedSeq })
  }

  async finalizeLiveItem(threadId: string, item: TurnItemValue): Promise<void> {
    this.snapshotBaselines.delete(threadId)
    await this.call('finalizeLiveItem', { threadId, item })
  }

  async rewriteItems(threadId: string, items: TurnItemValue[]): Promise<void> {
    this.snapshotBaselines.delete(threadId)
    await this.call('rewriteItems', { threadId, items })
  }

  async loadItemSnapshot(threadId: string): Promise<ItemHistorySnapshot> {
    const { result, inProcess } = await this.callWithTransport('loadItemSnapshot', { threadId })
    // Same-process dispatch returns canonical SessionStore objects directly;
    // keep full Zod decoding strictly for wire responses crossing HTTP/JSON.
    const snapshot = inProcess
      ? assertInProcessItemSnapshot(result)
      : ItemSnapshotSchema.parse(result)
    this.rememberSnapshotBaseline(threadId, snapshot)
    return snapshot
  }

  async rewriteItemsIfRevision(
    threadId: string,
    expectedRevision: number,
    items: TurnItemValue[]
  ): Promise<ItemHistoryCommit> {
    // Reuse the immediately matching baseline read by this client; the Manager
    // still verifies `expectedRevision` against its authoritative snapshot.
    const cached = this.snapshotBaselines.get(threadId)
    const snapshot = cached && cached.revision === expectedRevision
      ? cached
      : await this.loadItemSnapshot(threadId)
    if (snapshot.revision !== expectedRevision) {
      return { applied: false, reason: 'conflict', revision: snapshot.revision }
    }
    this.snapshotBaselines.delete(threadId)
    const commit = ItemCommitSchema.parse(await this.call('rewriteItemsIfRevision', {
      threadId, expectedRevision, itemReferences: referenceUnchangedItems(snapshot, items)
    }))
    if (commit.applied) {
      this.rememberSnapshotBaseline(threadId, { revision: commit.revision, items })
    }
    return commit
  }

  async updateItem(
    threadId: string,
    itemId: string,
    patch: Partial<TurnItemValue>
  ): Promise<TurnItemValue | null> {
    this.snapshotBaselines.delete(threadId)
    return TurnItem.nullable().parse(await this.call('updateItem', { threadId, itemId, patch }))
  }

  async compactItems(
    threadId: string,
    options?: { force?: boolean }
  ): Promise<ItemHistoryCompactionResult> {
    this.snapshotBaselines.delete(threadId)
    return ItemCompactionSchema.parse(await this.call('compactItems', { threadId, options }))
  }

  scheduleItemHistoryCompaction(threadId: string): void {
    void this.call('scheduleItemHistoryCompaction', { threadId }).catch((error) => {
      console.warn(`[kun] manager item history repair schedule failed: ${
        error instanceof Error ? error.message : String(error)
      }`)
    })
  }

  async loadEventsSince(threadId: string, sinceSeq: number): Promise<RuntimeEventValue[]> {
    return RuntimeEvent.array().parse(await this.call('loadEventsSince', { threadId, sinceSeq }))
  }

  async loadLatestContextSnapshot(threadId: string, maxSeq: number) {
    return ContextSnapshotEvent.nullable().parse(await this.call('loadLatestContextSnapshot', { threadId, maxSeq }))
  }

  async loadLatestHarnessSessionState(threadId: string, maxSeq: number) {
    return HarnessSessionStateEvent.nullable().parse(await this.call('loadLatestHarnessSessionState', { threadId, maxSeq }))
  }

  async loadEventPage(threadId: string, options: EventHistoryPageOptions): Promise<EventHistoryPage> {
    return EventPageSchema.parse(await this.call('loadEventPage', { threadId, options }))
  }

  async *iterateEventsSince(
    threadId: string,
    sinceSeq: number,
    options?: { maxRecordBytes?: number }
  ): AsyncIterable<RuntimeEventValue> {
    let cursor: string | undefined
    let pageSinceSeq = sinceSeq
    do {
      const page = await this.loadEventPage(threadId, {
        sinceSeq: pageSinceSeq,
        ...(cursor ? { cursor } : {}),
        maxEvents: 256,
        maxBytes: 512 * 1024,
        ...(options?.maxRecordBytes ? { maxRecordBytes: options.maxRecordBytes } : {})
      })
      for (const event of page.events) {
        pageSinceSeq = Math.max(pageSinceSeq, event.seq)
        yield event
      }
      if (!page.hasMore) return
      if (page.events.length === 0 && !page.nextCursor) {
        throw new Error('manager event replay page made no forward progress')
      }
      cursor = page.nextCursor
    } while (true)
  }

  async trimEventsFromSeq(threadId: string, fromSeqInclusive: number): Promise<{ afterBytes: number }> {
    return z.object({ afterBytes: z.number().int().nonnegative() }).parse(
      await this.call('trimEventsFromSeq', { threadId, fromSeqInclusive })
    )
  }

  async eventReplayFloorSeq(threadId: string): Promise<number> {
    return z.number().int().nonnegative().parse(await this.call('eventReplayFloorSeq', { threadId }))
  }

  async *watchEventsSince(
    threadId: string,
    sinceSeq: number | (() => number),
    signal: AbortSignal
  ): AsyncIterable<RuntimeEventValue> {
    let cursor = typeof sinceSeq === 'function' ? sinceSeq() : sinceSeq
    let pollMs = EVENT_WATCH_POLL_MS
    while (!signal.aborted) {
      if (typeof sinceSeq === 'function') {
        cursor = Math.max(cursor, sinceSeq())
      }
      const highest = await this.highestSeq(threadId)
      const progressed = highest > cursor
      if (progressed) {
        for await (const event of this.iterateEventsSince(threadId, cursor)) {
          if (signal.aborted) return
          if (event.seq <= cursor) continue
          cursor = event.seq
          yield event
        }
        // Once the durable tail is drained, advance past non-persisted cursor_checkpoint gaps.
        cursor = Math.max(cursor, highest)
        pollMs = EVENT_WATCH_POLL_MS
      }
      await abortableDelay(pollMs, signal)
      // An idle subscription backs off to a bounded ceiling instead of
      // re-probing the high-water mark every quarter second for its whole
      // lifetime. Observed progress resets the interval immediately.
      if (!progressed) pollMs = Math.min(pollMs * 2, EVENT_WATCH_POLL_MAX_MS)
    }
  }

  async loadItems(threadId: string): Promise<TurnItemValue[]> {
    const { result, inProcess } = await this.callWithTransport('loadItems', { threadId })
    return inProcess
      ? assertInProcessTurnItems(result)
      : TurnItem.array().parse(result)
  }

  async loadItemPage(
    threadId: string,
    options: ItemHistoryPageOptions
  ): Promise<ItemHistoryPage> {
    return ItemPageSchema.parse(await this.call('loadItemPage', { threadId, options }))
  }

  async loadDurableItemPage(threadId: string, options: ItemHistoryPageOptions): Promise<ItemHistoryPage> {
    return this.loadItemPage(threadId, { ...options, durableOnly: true })
  }

  async searchItemText(
    threadId: string,
    query: string,
    options?: ItemTextSearchOptions
  ): Promise<string | null> {
    return z.string().nullable().parse(await this.call('searchItemText', {
      threadId,
      query,
      ...(options?.maxBytes === undefined ? {} : { maxBytes: options.maxBytes }),
      ...(options?.deadlineAtMs === undefined ? {} : { deadlineAtMs: options.deadlineAtMs })
    }))
  }

  async loadSession(threadId: string): Promise<AgentSession | null> {
    return AgentSessionSchema.nullable().parse(await this.call('loadSession', { threadId })) as AgentSession | null
  }

  async upsertSession(session: AgentSession): Promise<void> {
    await this.call('upsertSession', { session })
  }

  async highestSeq(threadId: string): Promise<number> {
    return z.number().int().nonnegative().parse(await this.call('highestSeq', { threadId }))
  }

  async loadUsageRecords(options: SessionUsageQueryOptions = {}): Promise<SessionUsageRecord[]> {
    return UsageRecordSchema.array().parse(await this.call('loadUsageRecords', options)) as SessionUsageRecord[]
  }

  async aggregateUsage(
    query: SessionUsageAggregateQuery,
    liveRecords: SessionUsageRecord[] = [],
    signal?: AbortSignal
  ): Promise<SessionUsageAggregateResponse> {
    return SessionUsageAggregateResponseSchema.parse(
      await this.call('aggregateUsage', { query, liveRecords }, signal)
    )
  }

  async loadUsageCheckpoints(threadId: string, sinceSeq: number) {
    return UsageCheckpointRecordSchema.array().parse(await this.call('loadUsageCheckpoints', { threadId, sinceSeq }))
  }

  async loadLatestUsageSnapshots(
    options: { threadIds?: string[] } = {}
  ): Promise<SessionLatestUsageSnapshot[]> {
    return LatestUsageSchema.array().parse(
      await this.call('loadLatestUsageSnapshots', options)
    ) as SessionLatestUsageSnapshot[]
  }

  async resetMemory(): Promise<void> {
    this.snapshotBaselines.clear()
    await this.call('resetMemory', {})
  }

  clearThreadMemory(threadId: string): void {
    this.snapshotBaselines.delete(threadId)
    // This operation only invalidates manager-side read caches. Durable delete
    // is awaited separately through ThreadStore.delete.
    void this.call('clearThreadMemory', { threadId }).catch(() => undefined)
  }

  private call(operation: string, value?: unknown, signal?: AbortSignal): Promise<unknown> {
    return callManagerStore(this.manager, 'session', operation, value, signal)
  }

  private callWithTransport(
    operation: string,
    value?: unknown,
    signal?: AbortSignal
  ): Promise<{ result: unknown; inProcess: boolean }> {
    return callManagerStoreWithTransport(this.manager, 'session', operation, value, signal)
  }
}

function assertInProcessTurnItems(value: unknown): TurnItemValue[] {
  if (!Array.isArray(value)) {
    throw new TypeError('in-process session store returned non-array item list')
  }
  return value as TurnItemValue[]
}

function assertInProcessItemSnapshot(value: unknown): ItemHistorySnapshot {
  if (
    !value ||
    typeof value !== 'object' ||
    !Number.isInteger((value as ItemHistorySnapshot).revision) ||
    (value as ItemHistorySnapshot).revision < 0 ||
    !Array.isArray((value as ItemHistorySnapshot).items)
  ) {
    throw new TypeError('in-process session store returned invalid item snapshot')
  }
  return value as ItemHistorySnapshot
}

export class ManagerRemoteArtifactStore implements ArtifactStore {
  constructor(private readonly manager: ServiceManagerConnection) {}

  async put(input: PutArtifactInput): Promise<PutArtifactResult> {
    return PutArtifactResultSchema.parse(await this.call('put', { input })) as PutArtifactResult
  }

  async releaseOwner(ownerId: string): Promise<{ released: number; deleted: number }> {
    return z.object({
      released: z.number().int().nonnegative(),
      deleted: z.number().int().nonnegative()
    }).strict().parse(await this.call('releaseOwner', { ownerId }))
  }

  async releaseOwners(ownerIds: readonly string[]): Promise<{ released: number; deleted: number }> {
    const unique = [...new Set(ownerIds.filter(Boolean))]
    if (unique.length === 0) return { released: 0, deleted: 0 }
    if (unique.length === 1) return this.releaseOwner(unique[0]!)
    const schema = z.object({
      released: z.number().int().nonnegative(),
      deleted: z.number().int().nonnegative()
    }).strict()
    let released = 0
    let deleted = 0
    for (let offset = 0; offset < unique.length; offset += 1_024) {
      const chunk = unique.slice(offset, offset + 1_024)
      try {
        const result = schema.parse(await this.call('releaseOwners', { ownerIds: chunk }))
        released += result.released
        deleted += result.deleted
      } catch (error) {
        if (!(error instanceof Error) || !/invalid artifact-store operation/i.test(error.message)) {
          throw error
        }
        for (const ownerId of chunk) {
          const result = await this.releaseOwner(ownerId)
          released += result.released
          deleted += result.deleted
        }
      }
    }
    return { released, deleted }
  }

  async delete(id: string): Promise<void> {
    await this.call('delete', { id })
  }

  async list(): Promise<StoredArtifactMeta[]> {
    return ArtifactMetaSchema.array().parse(await this.call('list', {})) as StoredArtifactMeta[]
  }

  async get(id: string): Promise<string | null> {
    return z.string().nullable().parse(await this.call('get', { id }))
  }

  async readRange(id: string, options: ReadRangeOptions): Promise<string | null> {
    return z.string().nullable().parse(await this.call('readRange', { id, options }))
  }

  async stat(id: string): Promise<StoredArtifactMeta | null> {
    return ArtifactMetaSchema.nullable().parse(await this.call('stat', { id })) as StoredArtifactMeta | null
  }

  private call(operation: string, value?: unknown): Promise<unknown> {
    return callManagerStore(this.manager, 'artifact', operation, value)
  }
}

export { ManagerRemoteMemoryStore } from './remote-memory-store.js'

export class ManagerRemoteGraphRunStore implements GraphRunStore {
  constructor(
    private readonly manager: ServiceManagerConnection,
    private readonly config: () => GraphRuntimeConfig
  ) {}

  async create(input: CreateGraphRunInput) {
    return GraphCommandResultV1Schema.parse(await this.call('create', input))
  }

  async append(runId: string, input: AppendGraphEventInput): Promise<AppendGraphEventResult> {
    return AppendGraphEventResultSchema.parse(await this.call('append', { runId, input }))
  }

  async get(runId: string) {
    return GraphRunV1Schema.nullable().parse(await this.call('get', { runId }))
  }

  async list(filter: GraphRunListFilter = {}) {
    return GraphRunV1Schema.array().parse(await this.call('list', filter))
  }

  async events(runId: string, sinceSeq = 0) {
    return GraphEventEnvelopeV1Schema.array().parse(await this.call('events', { runId, sinceSeq }))
  }

  async eventReplay(runId: string, sinceSeq = 0): Promise<GraphEventReplay> {
    return GraphEventReplaySchema.parse(await this.call('eventReplay', { runId, sinceSeq }))
  }

  async snapshot(runId: string) {
    return GraphRunV1Schema.parse(await this.call('snapshot', { runId }))
  }

  async remove(runId: string): Promise<void> {
    await this.call('remove', { runId })
  }

  async diagnostics(): Promise<GraphStoreDiagnostic[]> {
    return GraphStoreDiagnosticSchema.array().parse(await this.call('diagnostics', {}))
  }

  private call(operation: string, value?: unknown): Promise<unknown> {
    return callManagerStore(this.manager, 'graph', operation, {
      config: this.config(),
      value: value ?? {}
    })
  }
}

export class ManagerRemoteAttachmentStore implements AttachmentStore {
  constructor(
    private readonly manager: ServiceManagerConnection,
    private readonly config: AttachmentsCapabilityConfig
  ) {}

  async create(input: Parameters<AttachmentStore['create']>[0]) {
    const { data, ...metadata } = input
    const inProcess = resolveInProcessManager(this.manager.discovery)
    if (inProcess) {
      return AttachmentMetadata.parse(await inProcess.createAttachmentBinary({
        config: this.config,
        metadata,
        data
      }))
    }
    if (this.manager.discovery.capabilities?.includes(ATTACHMENT_BINARY_CAPABILITY)) {
      const validatedMeta = AttachmentUploadRequest.omit({ dataBase64: true }).parse(metadata)
      const frame = encodeBinaryAttachmentFrame({ config: this.config, metadata: validatedMeta }, data)
      const request = openManagerRequestSignal(undefined, MANAGER_USAGE_REQUEST_TIMEOUT_MS)
      try {
        const response = await fetch(`${this.manager.discovery.baseUrl}/v1/data/attachment-binary/create`, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${this.manager.discovery.managerToken}`,
            'content-type': 'application/octet-stream'
          },
          body: new Uint8Array(frame.buffer as ArrayBuffer, frame.byteOffset, frame.byteLength),
          signal: request.signal
        })
        if (!response.ok) throw await binaryManagerHttpError(response)
        const payload = z.object({ result: z.unknown() }).strict().parse(await response.json())
        return AttachmentMetadata.parse(payload.result)
      } finally {
        request.dispose()
      }
    }
    const request = AttachmentUploadRequest.parse({
      ...metadata,
      dataBase64: data.toString('base64')
    })
    return AttachmentMetadata.parse(await this.call('create', request))
  }

  async get(id: string) {
    return AttachmentMetadata.nullable().parse(await this.call('get', { id }))
  }

  async bindScope(id: string, scope: { threadId?: string; workspace?: string }) {
    return AttachmentMetadata.parse(await this.call('bindScope', { id, scope }))
  }

  async bindScopes(ids: readonly string[], scope: { threadId?: string; workspace?: string }) {
    return AttachmentMetadata.array().parse(await this.call('bindScopes', { ids, scope }))
  }

  async delete(id: string): Promise<void> {
    await this.call('delete', { id })
  }

  async releaseLease(id: string, leaseId: string, referenced: boolean) {
    return z.boolean().parse(await this.call('releaseLease', { id, leaseId, referenced }))
  }

  async pruneExpiredLeases(referencedIds: ReadonlySet<string>, expiresBeforeIso: string) {
    return z.object({
      deleted: z.number().int().nonnegative(),
      released: z.number().int().nonnegative()
    }).strict().parse(await this.call('pruneExpiredLeases', {
      referencedIds: [...referencedIds],
      expiresBeforeIso
    }))
  }

  async expiredLeaseCandidates(expiresBeforeIso: string) {
    return z.array(z.string()).parse(await this.call('expiredLeaseCandidates', { expiresBeforeIso }))
  }

  async replaceMetadata(metadata: z.infer<typeof AttachmentMetadata>): Promise<void> {
    await this.call('replaceMetadata', metadata)
  }

  async resolveContent(
    id: string,
    scope: { threadId?: string; workspace?: string }
  ): Promise<AttachmentContent> {
    const inProcess = resolveInProcessManager(this.manager.discovery)
    if (inProcess) {
      const content = await inProcess.resolveAttachmentBinary({ config: this.config, id, scope })
      const { data, ...metadata } = content
      return { ...AttachmentMetadata.parse(metadata), data }
    }
    if (this.manager.discovery.capabilities?.includes(ATTACHMENT_BINARY_CAPABILITY)) {
      const request = openManagerRequestSignal(undefined, MANAGER_USAGE_REQUEST_TIMEOUT_MS)
      try {
        const response = await fetch(`${this.manager.discovery.baseUrl}/v1/data/attachment-binary/resolve-content`, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${this.manager.discovery.managerToken}`,
            'content-type': 'application/json'
          },
          body: JSON.stringify({ config: this.config, value: { id, scope } }),
          signal: request.signal
        })
        if (!response.ok) throw await binaryManagerHttpError(response)
        const raw = Buffer.from(await response.arrayBuffer())
        const { meta, data } = decodeBinaryAttachmentBuffer(raw)
        return { ...AttachmentMetadata.parse(meta), data }
      } finally {
        request.dispose()
      }
    }
    const content = AttachmentContentSchema.parse(await this.call('resolveContent', { id, scope }))
    const { dataBase64, ...metadata } = content
    return { ...metadata, data: Buffer.from(dataBase64, 'base64') }
  }

  textFallbackPolicy() {
    return {
      textFallbackMaxBase64Bytes: this.config.textFallbackMaxBase64Bytes,
      textFallbackMaxImageDimension: this.config.textFallbackMaxImageDimension,
      textFallbackPreferredMimeType: this.config.textFallbackPreferredMimeType
    }
  }

  async diagnostics() {
    return AttachmentDiagnostics.parse(await this.call('diagnostics', {}))
  }

  private call(operation: string, value?: unknown): Promise<unknown> {
    return callManagerStore(this.manager, 'attachment', operation, {
      config: this.config,
      value: value ?? {}
    })
  }
}

async function binaryManagerHttpError(response: Response): Promise<ServiceManagerHttpError> {
  const body = await response.text().catch(() => '')
  const detail = body.slice(0, 1_024)
  return new ServiceManagerHttpError(
    response.status,
    managerErrorCode(body),
    `Kun Service Manager request failed with HTTP ${response.status}: ${detail}`,
    detail
  )
}

function abortableDelay(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve()
  return new Promise((resolve) => {
    const timer = setTimeout(done, ms)
    function done() {
      clearTimeout(timer)
      signal.removeEventListener('abort', done)
      resolve()
    }
    signal.addEventListener('abort', done, { once: true })
  })
}
