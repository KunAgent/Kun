import { writeThreadMetadata } from './thread-metadata-write.js'
import { deleteThreadWithGuard } from './thread-admission-context.js'
import { MemoryRelationCommand } from '../contracts/memory-relations.js'
import { MemoryRelationContextRequest } from '../contracts/memory-working-context.js'
import { rewriteSessionHistory } from './session-history-rewrite.js'
import { executeMemoryLifecycleOperation } from './memory-lifecycle-owner.js'
import { MemoryTimelineInput } from './memory-timeline-input.js'
import { MemoryTimelineUnavailableError } from './manager-memory-errors.js'
import { AgentMemoryAccessSchema } from '../memory/agent-memory-scope.js'
import { PendingMemoryCandidate } from '../contracts/memory-distillation-runtime.js'
import { MemoryDistillationConflictError } from '../memory/memory-distillation-apply.js'
import { z } from 'zod'
import { collectSessionEventsOfKind } from '../adapters/session-event-query.js'
import { HybridSessionStore } from '../adapters/hybrid/hybrid-session-store.js'
import { HybridThreadStore } from '../adapters/hybrid/hybrid-thread-store.js'
import {
  AttachmentsCapabilityConfig,
  MemoryCapabilityConfig
} from '../contracts/capabilities.js'
import { GraphRuntimeConfigSchema } from '../config/kun-config.js'
import { RuntimeEvent } from '../contracts/events.js'
import {
  AttachmentMetadata,
  AttachmentUploadRequest
} from '../contracts/attachments.js'
import {
  GraphDomainEventV1Schema,
  GraphPlanV1Schema,
  GraphRunIdSchema,
  GraphRunStatusSchema
} from '../contracts/graph.js'
import { TurnItem } from '../contracts/items.js'
import {
  MemoryCreateRequest,
  MemoryScope,
  MemoryType,
  MemoryUpdateRequest
} from '../contracts/memory.js'
import { SessionUsageAggregateRequestSchema } from '../contracts/usage-query.js'
import type { AgentSession } from '../domain/session.js'
import type { ItemHistoryPage, ItemHistoryPageOptions } from '../ports/session-store.js'
import { JsonlFileAccessCoordinator } from '../adapters/file/jsonl-file-access.js'
import { buildPublicItemHistoryPage } from '../services/item-history-page.js'
import { ManagerSharedDataStoreCore } from './shared-data-store-core.js'
import { executeArtifactStoreOperation } from './shared-data-store-artifact.js'
import {
  AgentSessionSchema,
  SessionUsageQuerySchema,
  ThreadIdSchema,
  ThreadStoreListOptionsSchema,
  attachmentScopeRequest,
  isSessionMutation,
  isThreadMutation,
  mutationThreadId,
  parseAttachmentId,
  parseGraphRunId,
  parseThreadId
} from './shared-data-store-contracts.js'
import type {
  ManagerArtifactStoreOperation,
  ManagerAttachmentStoreOperation,
  ManagerGraphStoreOperation,
  ManagerMemoryStoreOperation,
  ManagerSessionStoreOperation,
  ManagerThreadStoreOperation
} from './shared-data-store-contracts.js'

export class ManagerSharedDataStore extends ManagerSharedDataStoreCore {
  static async create(
    dataDir: string,
    options: { atomicJsonMaxBytes?: number; now?: () => number } = {}
  ): Promise<ManagerSharedDataStore> {
    const fileAccess = new JsonlFileAccessCoordinator()
    const threadStore = new HybridThreadStore({ dataDir, fileAccess })
    await threadStore.ready()
    return new ManagerSharedDataStore({
      dataDir,
      threadStore,
      sessionStore: new HybridSessionStore({ dataDir, index: threadStore, fileAccess }),
      ...(options.atomicJsonMaxBytes === undefined ? {} : { atomicJsonMaxBytes: options.atomicJsonMaxBytes }),
      ...(options.now === undefined ? {} : { now: options.now })
    })
  }

  async executeThread(
    operation: ManagerThreadStoreOperation,
    value: unknown,
    assertCurrent?: () => void
  ): Promise<unknown> {
    const threadId = mutationThreadId(value)
    if (threadId && isThreadMutation(operation)) {
      return this.enqueueMutation(threadId, () => {
        assertCurrent?.()
        return this.executeThreadNow(operation, value, assertCurrent)
      })
    }
    return this.executeThreadNow(operation, value)
  }

  private async executeThreadNow(
    operation: ManagerThreadStoreOperation,
    value: unknown,
    assertCurrent?: () => void
  ): Promise<unknown> {
    switch (operation) {
      case 'list': {
        const options = ThreadStoreListOptionsSchema.parse(value ?? {})
        return this.threadStore.list(options)
      }
      case 'listPage': {
        const options = ThreadStoreListOptionsSchema.parse(value ?? {})
        const listPage = this.threadStore.listPage
        if (!listPage) throw new Error('Manager thread store does not support paginated listing')
        return listPage.call(this.threadStore, options)
      }
      case 'get': {
        const { threadId } = parseThreadId(value)
        return this.threadStore.get(threadId)
      }
      case 'hasHistoryReference': {
        const { referenceId } = z.object({ referenceId: z.string().min(1).max(256) }).strict().parse(value)
        return this.hybridThreadStore.hasHistoryReference(referenceId)
      }
      case 'getMetadata': {
        const { threadId } = parseThreadId(value)
        return this.threadStore.getMetadata?.(threadId) ?? this.threadStore.get(threadId)
      }
      case 'settledRestartThreadIds': {
        const { threadIds } = z.object({ threadIds: ThreadIdSchema.array().max(512) }).strict().parse(value)
        return this.threadStore.settledRestartThreadIds?.(threadIds) ?? []
      }
      case 'touch': {
        const body = z.object({ threadId: ThreadIdSchema, updatedAt: z.string() }).strict().parse(value)
        return this.threadStore.touch?.(body.threadId, body.updatedAt) ?? false
      }
      case 'upsert':
      case 'upsertIfRevision':
        return writeThreadMetadata(
          this.threadStore, this.sessionStore, value, operation === 'upsertIfRevision', assertCurrent
        )
      case 'delete': {
        const { threadId } = parseThreadId(value)
        return deleteThreadWithGuard(this.threadStore, threadId, () => {
          this.seqFloors.delete(threadId)
          this.reservedSeqs.delete(threadId)
        })
      }
      case 'deleteByWorkspace': {
        const body = z.object({ workspace: z.string().min(1) }).strict().parse(value)
        return this.threadStore.deleteByWorkspace?.(body.workspace) ?? []
      }
    }
  }

  async executeSession(
    operation: ManagerSessionStoreOperation,
    value: unknown,
    assertCurrent?: () => void,
    signal?: AbortSignal
  ): Promise<unknown> {
    const threadId = mutationThreadId(value)
    if (threadId && isSessionMutation(operation)) {
      return this.enqueueMutation(threadId, () => {
        assertCurrent?.()
        return this.executeSessionNow(operation, value, assertCurrent)
      })
    }
    return this.executeSessionNow(operation, value, assertCurrent, signal)
  }

  async executeArtifact(operation: ManagerArtifactStoreOperation, value: unknown): Promise<unknown> {
    return executeArtifactStoreOperation(this.artifactStore, operation, value)
  }

  async executeMemory(operation: ManagerMemoryStoreOperation, value: unknown, signal?: AbortSignal): Promise<unknown> {
    if (operation === 'distillationPending') {
      const body = z.object({ value: z.unknown() }).strict().parse(value)
      const run = this.memoryQueue.catch(() => undefined)
        .then(() => this.memoryDistillationPending.execute(body.value))
      this.memoryQueue = run.then(() => undefined, () => undefined)
      return run
    }
    if (operation.startsWith('feedback')) {
      const run = this.memoryQueue.catch(() => undefined)
        .then(() => this.memoryFeedback.execute(operation, value))
      this.memoryQueue = run.then(() => undefined, () => undefined)
      return run
    }
    const body = z.object({ config: MemoryCapabilityConfig, value: z.unknown().optional() })
      .strict()
      .parse(value)
    const store = this.memoryStore(body.config)
    const run = this.memoryQueue.catch(() => undefined).then(async () => {
      switch (operation) {
        case 'relationContext':
          if (!store.relationContext) throw new Error('Memory relation context is unavailable')
          return store.relationContext(MemoryRelationContextRequest.parse(body.value), body.config)
        case 'relations':
          if (!store.relations) throw new Error('Memory relations are unavailable')
          return store.relations(MemoryRelationCommand.parse(body.value), signal)
        case 'previewImpact':
        case 'erasureReceipt':
        case 'history':
        case 'isForgotten': return executeMemoryLifecycleOperation(store, operation, body.value)
        case 'timeline': {
          const { id, request, access } = MemoryTimelineInput.parse(body.value)
          if (!store.timeline) throw new MemoryTimelineUnavailableError()
          return store.timeline(id, request, access, body.config)
        }
        case 'lifecycle': {
          const result = await executeMemoryLifecycleOperation(store, operation, body.value)
          await this.memoryDistillationPending.scrubForgotten()
          await this.memoryFeedback.scrubForgotten()
          return result
        }
        case 'commitDistillation': {
          const candidate = PendingMemoryCandidate.parse(body.value)
          if (!store.commitDistillation) throw new Error('atomic memory distillation is unavailable')
          try {
            return { ok: true, record: await store.commitDistillation(candidate) }
          } catch (error) {
            if (error instanceof MemoryDistillationConflictError) {
              return { ok: false, conflict: error.message }
            }
            throw error
          }
        }
        case 'getById': {
          const request = z.object({ id: z.string().min(1), access: z.object({ mutationOrigin: z.literal('inference').optional(), workspace: z.string().optional(), project: z.string().optional(), projectIdentity: z.string().optional(), agent: AgentMemoryAccessSchema.optional() }).strict().optional() }).strict().parse(body.value)
          if (!store.getById) throw new Error('scoped memory lookup unavailable')
          return store.getById(request.id, request.access)
        }
        case 'create':
          return store.create(MemoryCreateRequest.parse(body.value))
        case 'createWithId': {
          const request = z.object({ id: z.string().min(1), input: MemoryCreateRequest }).strict().parse(body.value)
          return store.createWithId?.(request.id, request.input) ?? store.create(request.input)
        }
        case 'update': {
          const request = z.object({
            id: z.string().min(1),
            patch: MemoryUpdateRequest,
            access: z.object({ mutationOrigin: z.literal('inference').optional(), workspace: z.string().optional(), project: z.string().optional(), projectIdentity: z.string().optional(), agent: AgentMemoryAccessSchema.optional() }).strict().optional()
          }).strict().parse(body.value)
          return store.update(request.id, request.patch, request.access)
        }
        case 'delete': {
          const request = z.object({
            id: z.string().min(1),
            access: z.object({ mutationOrigin: z.literal('inference').optional(), workspace: z.string().optional(), project: z.string().optional(), projectIdentity: z.string().optional(), agent: AgentMemoryAccessSchema.optional() }).strict().optional()
          }).strict().parse(body.value)
          return store.delete(request.id, request.access)
        }
        case 'purge': {
          const request = z.object({ id: z.string().min(1), access: z.object({ agent: AgentMemoryAccessSchema.optional() }).strict().optional() }).strict().parse(body.value)
          await store.purge?.(request.id, request.access)
          return null
        }
        case 'list': {
          const filter = z.object({
            workspace: z.string().optional(),
            project: z.string().optional(), projectIdentity: z.string().optional(),
            includeDeleted: z.boolean().optional(),
            all: z.boolean().optional(), agent: AgentMemoryAccessSchema.optional(),
            authority: z.enum(['reference', 'directive']).optional(),
            scopes: z.array(MemoryScope).max(3).optional(),
            type: MemoryType.optional(),
            limit: z.number().int().min(1).max(1000).optional(),
            before: z.object({ updatedAt: z.string(), id: z.string() }).strict().optional()
          }).strict().parse(body.value ?? {})
          return store.list(filter)
        }
        case 'listDirectives': {
          const access = z.object({
            workspace: z.string().optional(),
            project: z.string().optional(), projectIdentity: z.string().optional(),
            agent: AgentMemoryAccessSchema.optional()
          }).strict().parse(body.value ?? {})
          if (!store.listDirectives) throw new Error('memory directive listing is unavailable')
          return store.listDirectives(access, body.config)
        }
        case 'retrieve': {
          const { includePreviewMetadata, ...request } = z.object({
            includePreviewMetadata: z.boolean().optional(),
            query: z.string(),
            workspace: z.string().optional(),
            project: z.string().optional(), projectIdentity: z.string().optional(),
            limit: z.number().int().positive(),
            promptCharacterBudget: z.number().int().nonnegative().optional(), agent: AgentMemoryAccessSchema.optional(),
            purpose: z.enum(['injection', 'tool', 'preview']).optional(),
            filter: z.object({
              scope: MemoryScope.optional(),
              type: MemoryType.optional(),
              authority: z.enum(['reference', 'directive']).optional()
            }).strict().optional()
          }).strict().parse(body.value)
          const records = await store.retrieve({ ...request, policy: body.config })
          // Earlier runtimes validate this wire response as strict canonical records.
          return includePreviewMetadata ? records : records.map(({ previewTruncated: _, ...record }) => record)
        }
        case 'diagnostics':
          return store.diagnostics(body.config)
      }
    })
    this.memoryQueue = run.then(() => undefined, () => undefined)
    return run
  }

  async executeGraph(operation: ManagerGraphStoreOperation, value: unknown): Promise<unknown> {
    const body = z.object({ config: GraphRuntimeConfigSchema, value: z.unknown().optional() })
      .strict()
      .parse(value)
    const run = this.graphQueue.catch(() => undefined).then(async () => {
      this.graphConfig = body.config
      switch (operation) {
        case 'create': {
          const input = z.object({
            runId: GraphRunIdSchema,
            threadId: z.string().min(1),
            projectId: z.string().min(1),
            sourceTurnId: z.string().min(1),
            plan: GraphPlanV1Schema,
            commandId: z.string().min(1),
            idempotencyKey: z.string().min(1)
          }).strict().parse(body.value)
          return this.graphStore.create(input)
        }
        case 'append': {
          const request = z.object({
            runId: GraphRunIdSchema,
            input: z.object({
              expectedSeq: z.number().int().nonnegative(),
              graphRevision: z.number().int().positive(),
              eventId: z.string().min(1).optional(),
              commandId: z.string().min(1).optional(),
              idempotencyKey: z.string().min(1).optional(),
              timestamp: z.string().optional(),
              event: GraphDomainEventV1Schema
            }).strict()
          }).strict().parse(body.value)
          return this.graphStore.append(request.runId, request.input)
        }
        case 'get': {
          const { runId } = parseGraphRunId(body.value)
          return this.graphStore.get(runId)
        }
        case 'list': {
          const filter = z.object({
            threadId: z.string().min(1).optional(),
            projectId: z.string().min(1).optional(),
            statuses: z.array(GraphRunStatusSchema).optional()
          }).strict().parse(body.value ?? {})
          return this.graphStore.list(filter)
        }
        case 'events':
        case 'eventReplay': {
          const request = z.object({
            runId: GraphRunIdSchema,
            sinceSeq: z.number().int().nonnegative().optional()
          }).strict().parse(body.value)
          return operation === 'events'
            ? this.graphStore.events(request.runId, request.sinceSeq)
            : this.graphStore.eventReplay?.(request.runId, request.sinceSeq)
        }
        case 'snapshot':
          return this.graphStore.snapshot(parseGraphRunId(body.value).runId)
        case 'remove': {
          await this.graphStore.remove(parseGraphRunId(body.value).runId)
          return null
        }
        case 'diagnostics':
          return this.graphStore.diagnostics?.() ?? []
      }
    })
    this.graphQueue = run.then(() => undefined, () => undefined)
    return run
  }

  async createAttachmentBinary(input: {
    config: z.infer<typeof AttachmentsCapabilityConfig>
    metadata: unknown
    data: Buffer
  }): Promise<unknown> {
    const config = AttachmentsCapabilityConfig.parse(input.config)
    const metadata = AttachmentUploadRequest.omit({ dataBase64: true }).parse(input.metadata)
    if (input.data.byteLength === 0) {
      throw new z.ZodError([{ code: 'custom', path: ['data'], message: 'attachment payload must not be empty' }])
    }
    const store = this.attachmentStore(config)
    const run = this.attachmentQueue.catch(() => undefined).then(() => store.create({
      ...metadata,
      data: input.data
    }))
    this.attachmentQueue = run.then(() => undefined, () => undefined)
    return run
  }

  async resolveAttachmentBinary(input: {
    config: z.infer<typeof AttachmentsCapabilityConfig>
    id: string
    scope: { threadId?: string; workspace?: string }
  }) {
    const config = AttachmentsCapabilityConfig.parse(input.config)
    const store = this.attachmentStore(config)
    const run = this.attachmentQueue.catch(() => undefined).then(() => store.resolveContent(input.id, input.scope))
    this.attachmentQueue = run.then(() => undefined, () => undefined)
    return run
  }

  async executeAttachment(
    operation: ManagerAttachmentStoreOperation,
    value: unknown
  ): Promise<unknown> {
    const body = z.object({ config: AttachmentsCapabilityConfig, value: z.unknown().optional() })
      .strict()
      .parse(value)
    const store = this.attachmentStore(body.config)
    const run = this.attachmentQueue.catch(() => undefined).then(async () => {
      switch (operation) {
        case 'create': {
          const request = AttachmentUploadRequest.parse(body.value)
          const { dataBase64, ...input } = request
          return store.create({
            ...input,
            data: Buffer.from(dataBase64, 'base64')
          })
        }
        case 'get':
          return store.get(parseAttachmentId(body.value).id)
        case 'bindScope': {
          const request = attachmentScopeRequest(body.value)
          return store.bindScope(request.id, request.scope)
        }
        case 'bindScopes': {
          const request = z.object({
            ids: z.array(z.string().min(1)),
            scope: z.object({ threadId: z.string().optional(), workspace: z.string().optional() }).strict()
          }).strict().parse(body.value)
          return store.bindScopes(request.ids, request.scope)
        }
        case 'delete':
          await store.delete?.(parseAttachmentId(body.value).id)
          return null
        case 'releaseLease': {
          const request = z.object({
            id: z.string().min(1),
            leaseId: z.string().min(1),
            referenced: z.boolean()
          }).strict().parse(body.value)
          return store.releaseLease?.(request.id, request.leaseId, request.referenced) ?? false
        }
        case 'pruneExpiredLeases': {
          const request = z.object({
            referencedIds: z.array(z.string().min(1)),
            expiresBeforeIso: z.string()
          }).strict().parse(body.value)
          return store.pruneExpiredLeases?.(
            new Set(request.referencedIds),
            request.expiresBeforeIso
          ) ?? { deleted: 0, released: 0 }
        }
        case 'expiredLeaseCandidates':
          return store.expiredLeaseCandidates?.(z.object({ expiresBeforeIso: z.string() }).strict()
            .parse(body.value).expiresBeforeIso) ?? []
        case 'replaceMetadata': {
          await store.replaceMetadata?.(AttachmentMetadata.parse(body.value))
          return null
        }
        case 'resolveContent': {
          const request = attachmentScopeRequest(body.value)
          const content = await store.resolveContent(request.id, request.scope)
          const { data, ...metadata } = content
          return { ...metadata, dataBase64: data.toString('base64') }
        }
        case 'diagnostics':
          return store.diagnostics()
      }
    })
    this.attachmentQueue = run.then(() => undefined, () => undefined)
    return run
  }

  protected async executeSessionNow(
    operation: ManagerSessionStoreOperation,
    value: unknown,
    assertCurrent?: () => void,
    signal?: AbortSignal
  ): Promise<unknown> {
    switch (operation) {
      case 'appendEvent': {
        const body = z.object({ threadId: ThreadIdSchema, event: RuntimeEvent }).strict().parse(value)
        if (body.event.threadId !== body.threadId) throw new Error('event threadId does not match request')
        return this.enqueueSeq(body.threadId, async () => {
          const reserved = this.reservedSeqs.get(body.threadId)
          if (!reserved?.has(body.event.seq)) {
            const persisted = await this.sessionStore.highestSeq(body.threadId)
            const highest = Math.max(persisted, this.seqFloors.get(body.threadId) ?? 0, this.reservedEventSeqFloor(body.threadId))
            if (body.event.seq <= highest) {
              throw new Error(
                `event sequence ${body.event.seq} is not newer than manager high-water ${highest}`
              )
            }
          }
          assertCurrent?.()
          await this.sessionStore.appendEvent(body.threadId, body.event)
          reserved?.delete(body.event.seq)
          if (reserved?.size === 0) this.reservedSeqs.delete(body.threadId)
          this.noteEventSeq(body.threadId, body.event.seq)
          this.noteControlEvent(body.event)
          return null
        })
      }
      case 'appendItem': {
        const body = z.object({ threadId: ThreadIdSchema, item: TurnItem }).strict().parse(value)
        if (body.item.threadId !== body.threadId) throw new Error('item threadId does not match request')
        await this.sessionStore.appendItem(body.threadId, body.item)
        return null
      }
      case 'checkpointLiveItem': {
        const body = z.object({
          threadId: ThreadIdSchema,
          item: TurnItem,
          representedSeq: z.number().int().nonnegative()
        }).strict().parse(value)
        if (body.item.threadId !== body.threadId) throw new Error('item threadId does not match request')
        if (this.sessionStore.checkpointLiveItem) {
          await this.sessionStore.checkpointLiveItem(body.threadId, body.item, body.representedSeq)
        } else {
          await this.sessionStore.appendItem(body.threadId, body.item)
        }
        return null
      }
      case 'finalizeLiveItem': {
        const body = z.object({ threadId: ThreadIdSchema, item: TurnItem }).strict().parse(value)
        if (body.item.threadId !== body.threadId) throw new Error('item threadId does not match request')
        if (this.sessionStore.finalizeLiveItem) {
          await this.sessionStore.finalizeLiveItem(body.threadId, body.item)
        } else {
          await this.sessionStore.appendItem(body.threadId, body.item)
        }
        return null
      }
      case 'rewriteItems': {
        const body = z.object({ threadId: ThreadIdSchema, items: z.array(TurnItem) }).strict().parse(value)
        await this.sessionStore.rewriteItems(body.threadId, body.items)
        return null
      }
      case 'itemHistoryVersion': {
        const { threadId } = parseThreadId(value)
        return this.sessionStore.itemHistoryVersion?.(threadId) ?? 'legacy'
      }
      case 'loadItemSnapshot': {
        const { threadId } = parseThreadId(value)
        return this.sessionStore.loadItemSnapshot(threadId)
      }
      case 'rewriteItemsIfRevision':
        return rewriteSessionHistory(this.sessionStore, value, assertCurrent)
      case 'updateItem': {
        const body = z.object({
          threadId: ThreadIdSchema,
          itemId: z.string().min(1).max(256),
          patch: z.record(z.string(), z.unknown())
        }).strict().parse(value)
        return this.sessionStore.updateItem(body.threadId, body.itemId, body.patch)
      }
      case 'compactItems': {
        const body = z.object({
          threadId: ThreadIdSchema,
          options: z.object({ force: z.boolean().optional() }).strict().optional()
        }).strict().parse(value)
        return this.sessionStore.compactItems?.(body.threadId, body.options) ?? {
          compacted: false,
          beforeBytes: 0,
          afterBytes: 0,
          itemCount: (await this.sessionStore.loadItems(body.threadId)).length
        }
      }
      case 'scheduleItemHistoryCompaction': {
        const { threadId } = parseThreadId(value)
        this.sessionStore.scheduleItemHistoryCompaction?.(threadId)
        return null
      }
      case 'loadEventsSince': {
        const body = z.object({
          threadId: ThreadIdSchema,
          sinceSeq: z.number().int().min(-1)
        }).strict().parse(value)
        return this.sessionStore.loadEventsSince(body.threadId, body.sinceSeq)
      }
      case 'loadLatestContextSnapshot': {
        const body = z.object({ threadId: ThreadIdSchema, maxSeq: z.number().int().nonnegative() }).strict().parse(value)
        return this.sessionStore.loadLatestContextSnapshot?.(body.threadId, body.maxSeq) ?? null
      }
      case 'loadLatestHarnessSessionState': {
        const body = z.object({ threadId: ThreadIdSchema, maxSeq: z.number().int().nonnegative() }).strict().parse(value)
        return this.sessionStore.loadLatestHarnessSessionState?.(body.threadId, body.maxSeq) ?? null
      }
      case 'loadEventPage': {
        const body = z.object({
          threadId: ThreadIdSchema,
          options: z.object({
            sinceSeq: z.number().int().min(-1),
            cursor: z.string().max(256).optional(),
            maxEvents: z.number().int().positive().max(4_096).optional(),
            maxBytes: z.number().int().positive().max(16 * 1024 * 1024).optional(),
            maxRecordBytes: z.number().int().positive().max(16 * 1024 * 1024).optional()
          }).strict()
        }).strict().parse(value)
        if (this.sessionStore.loadEventPage) {
          return this.sessionStore.loadEventPage(body.threadId, body.options)
        }
        const events = await this.sessionStore.loadEventsSince(body.threadId, body.options.sinceSeq)
        const maxEvents = body.options.maxEvents ?? 256
        const page = events.slice(0, maxEvents)
        return { events: page, eventBytes: Buffer.byteLength(JSON.stringify(page)), hasMore: events.length > page.length }
      }
      case 'trimEventsFromSeq': {
        const body = z.object({
          threadId: ThreadIdSchema,
          fromSeqInclusive: z.number().int().nonnegative()
        }).strict().parse(value)
        return this.sessionStore.trimEventsFromSeq?.(body.threadId, body.fromSeqInclusive) ?? { afterBytes: 0 }
      }
      case 'eventReplayFloorSeq': {
        const { threadId } = parseThreadId(value)
        return this.sessionStore.eventReplayFloorSeq?.(threadId) ?? 0
      }
      case 'loadItems': {
        const { threadId } = parseThreadId(value)
        return this.sessionStore.loadItems(threadId)
      }
      case 'searchItemText': {
        const body = z.object({
          threadId: ThreadIdSchema,
          query: z.string(),
          maxBytes: z.number().int().positive().optional(),
          deadlineAtMs: z.number().int().nonnegative().optional()
        }).strict().parse(value)
        // The owning store keeps the lock-free guarantee; a manager-backed
        // runtime without it reports no match rather than falling back to the
        // blocking item-load path.
        if (!this.sessionStore.searchItemText) return null
        return this.sessionStore.searchItemText(
          body.threadId,
          body.query,
          {
            ...(body.maxBytes === undefined ? {} : { maxBytes: body.maxBytes }),
            ...(body.deadlineAtMs === undefined ? {} : { deadlineAtMs: body.deadlineAtMs })
          }
        )
      }
      case 'loadItemPage': {
        const body = z.object({
          threadId: ThreadIdSchema,
          options: z.object({
            before: z.string().min(1).max(256).optional(),
            anchorTurnId: z.string().min(1).max(256).optional(),
            turnId: z.string().min(1).max(256).optional(),
            durableOnly: z.literal(true).optional(),
            callId: z.string().min(1).max(256).optional(),
            itemId: z.string().min(1).max(256).optional(),
            contentOffset: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
            maxItems: z.number().int().positive().max(1_000),
            maxBytes: z.number().int().positive().max(16 * 1024 * 1024)
          }).strict().refine((options) => !(options.itemId || options.contentOffset !== undefined) || Boolean(options.turnId && options.itemId), {
            message: 'item content requires turnId and itemId'
          }).refine((options) => !options.callId || Boolean(options.turnId), {
            message: 'tool call history requires turnId'
          })
        }).strict().parse(value) as { threadId: string; options: ItemHistoryPageOptions }
        if (body.options.durableOnly) {
          const { turnId, anchorTurnId, itemId, callId } = body.options
          if (!turnId || anchorTurnId || itemId || callId || !this.sessionStore.loadDurableItemPage) {
            throw new Error('durable item paging requires an exact turnId')
          }
          return this.sessionStore.loadDurableItemPage(body.threadId, body.options)
        }
        if (this.sessionStore.loadItemPage) {
          return this.sessionStore.loadItemPage(body.threadId, body.options)
        }
        if (body.options.turnId) throw new Error('exact-turn item paging unavailable')
        const page: ItemHistoryPage = buildPublicItemHistoryPage(
          await this.sessionStore.loadItems(body.threadId),
          body.options
        )
        return page
      }
      case 'loadSession': {
        const { threadId } = parseThreadId(value)
        return this.sessionStore.loadSession(threadId)
      }
      case 'upsertSession': {
        const session = AgentSessionSchema.parse(
          z.object({ session: z.unknown() }).strict().parse(value).session
        ) as AgentSession
        await this.sessionStore.upsertSession(session)
        return null
      }
      case 'highestSeq': {
        const { threadId } = parseThreadId(value)
        return this.sessionStore.highestSeq(threadId)
      }
      case 'allocateEventSeq': {
        const { threadId } = parseThreadId(value)
        return this.allocateEventSeq(threadId, assertCurrent)
      }
      case 'loadUsageRecords': {
        const body = SessionUsageQuerySchema.parse(value ?? {})
        return this.sessionStore.loadUsageRecords?.(body) ?? []
      }
      case 'aggregateUsage': {
        const request = SessionUsageAggregateRequestSchema.parse(value)
        if (!this.sessionStore.aggregateUsage) {
          throw new Error('usage_index_unavailable: aggregate usage is unsupported')
        }
        return this.sessionStore.aggregateUsage(request.query, request.liveRecords, signal)
      }
      case 'loadUsageCheckpoints': {
        const { threadId, sinceSeq } = z.object({ threadId: ThreadIdSchema, sinceSeq: z.number().int().nonnegative() }).strict().parse(value)
        if (this.sessionStore.loadUsageCheckpoints) return this.sessionStore.loadUsageCheckpoints(threadId, sinceSeq)
        const events = await collectSessionEventsOfKind(this.sessionStore, threadId, 'usage', sinceSeq)
        return events.map(({ seq, providerId, accountId, harnessId, usageCheckpoint, usage }) =>
          ({ seq, providerId, accountId, harnessId, usageCheckpoint, usage }))
      }
      case 'loadLatestUsageSnapshots': {
        const body = z.object({ threadIds: z.array(ThreadIdSchema).optional() }).strict().parse(value ?? {})
        return this.sessionStore.loadLatestUsageSnapshots?.(body) ?? []
      }
      case 'resetMemory':
        await this.sessionStore.resetMemory()
        this.hybridThreadStore.clearMemory()
        this.clearAtomicJsonCache()
        this.shrinkSqliteMemory()
        return null
      case 'clearThreadMemory': {
        const { threadId } = parseThreadId(value)
        this.sessionStore.clearThreadMemory(threadId)
        this.hybridThreadStore.clearThreadMemory(threadId)
        this.seqFloors.delete(threadId)
        this.reservedSeqs.delete(threadId)
        return null
      }
    }
  }

}
