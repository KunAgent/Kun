import { MemoryRelationResult, type MemoryRelationCommand } from '../contracts/memory-relations.js'
import { MemoryRelationContextResult, localEmptyRelationContext, type MemoryRelationContextRequest } from '../contracts/memory-working-context.js'
import { MemoryErasureIncompleteError } from '../memory/memory-erasure-error.js'
import { MemoryTimelineResult, type MemoryTimelineRequest } from '../contracts/memory-timeline.js'
import { MemoryLifecycleResult, MemoryHistoryResult, type MemoryLifecycleRequest } from '../contracts/memory-lifecycle.js'
import { ImpactSnapshot, type ImpactQuery } from '../memory/memory-impact.js'
import { MemoryRevisionConflictError } from '../memory/memory-revisions.js'
import type { PendingMemoryCandidate } from '../contracts/memory-distillation-runtime.js'
import { MemoryDistillationCommitResult } from '../contracts/memory-distillation-storage.js'
import { MemoryDistillationConflictError } from '../memory/memory-distillation-apply.js'
import { z } from 'zod'
import type { MemoryCapabilityConfig } from '../contracts/capabilities.js'
import {
  MemoryDiagnostics,
  MemoryRecord,
  RetrievedMemoryRecord,
  type MemoryCreateRequest,
  type MemoryUpdateRequest
} from '../contracts/memory.js'
import type { MemoryAccess, MemoryListFilter, MemoryStore } from '../memory/memory-store.js'
import type { MemoryRetrieveRequest } from '../memory/memory-retrieval.js'
import type { ServiceManagerConnection } from './manager-client.js'
import { intersectMemoryPolicy } from '../ports/memory-tool-policy.js'
import { callManagerStore } from './remote-data-store-request.js'

const MemoryDirectiveResultSchema = z.object({
  records: z.array(MemoryRecord),
  excludedByBudget: z.array(z.string()),
  truncatedIds: z.array(z.string()),
  characters: z.number().int().nonnegative()
}).strict()

export class ManagerRemoteMemoryStore implements MemoryStore {
  private lastInjectedIds: string[] = []

  async relationContext(request: MemoryRelationContextRequest): Promise<MemoryRelationContextResult> {
    const empty = localEmptyRelationContext(request, this.config)
    if (empty) return empty
    return MemoryRelationContextResult.parse(await this.call('relationContext', request))
  }

  async relations(command: MemoryRelationCommand, signal?: AbortSignal): Promise<MemoryRelationResult> {
    return MemoryRelationResult.parse(await this.call('relations', command, signal))
  }

  constructor(
    private readonly manager: ServiceManagerConnection,
    private readonly config: MemoryCapabilityConfig
  ) {}

  memoryToolPolicy() {
    return { enabled: this.config.enabled, scopes: [...this.config.scopes] }
  }

  private scopedConfig(policy?: MemoryCapabilityConfig): MemoryCapabilityConfig {
    if (!policy) return this.config
    return { ...policy, ...intersectMemoryPolicy(this.config, policy) }
  }

  async commitDistillation(candidate: PendingMemoryCandidate): Promise<MemoryRecord> {
    const result = MemoryDistillationCommitResult.parse(await this.call('commitDistillation', candidate))
    if (!result.ok) throw new MemoryDistillationConflictError(result.conflict)
    return result.record
  }

  async previewImpact(query: ImpactQuery): Promise<ImpactSnapshot> {
    return ImpactSnapshot.parse(await this.call('previewImpact', query))
  }

  async erasureReceipt(operationId: string): Promise<string[]> {
    return z.array(z.string()).parse(await this.call('erasureReceipt', { operationId }))
  }

  async isForgotten(input: MemoryCreateRequest, id?: string): Promise<boolean> {
    return z.boolean().parse(await this.call('isForgotten', { input: {
      content: input.content, scope: input.scope, workspace: input.workspace, project: input.project,
      agentContext: input.agentContext, sources: input.sources, consolidation: input.consolidation, supersedes: input.supersedes
    }, id }))
  }

  async history(id: string, access?: MemoryAccess) {
    return MemoryHistoryResult.parse(await this.call('history', { id, access }))
  }

  async timeline(id: string, request: MemoryTimelineRequest, access: MemoryAccess, policy?: MemoryCapabilityConfig): Promise<MemoryTimelineResult> {
    return MemoryTimelineResult.parse(await callManagerStore(this.manager, 'memory', 'timeline', {
      config: this.scopedConfig(policy),
      value: { id, request, access }
    }))
  }

  async lifecycle(id: string, request: MemoryLifecycleRequest, access?: MemoryAccess) {
    const result = z.discriminatedUnion('ok', [
      z.object({ ok: z.literal(true), result: MemoryLifecycleResult }),
      z.object({ ok: z.literal(false), conflict: z.string(), incomplete: z.boolean().optional() })
    ]).parse(await this.call('lifecycle', { id, request, access }))
    if (!result.ok) {
      if (result.incomplete) throw new MemoryErasureIncompleteError()
      throw new MemoryRevisionConflictError(result.conflict)
    }
    return result.result
  }

  async getById(id: string, access?: MemoryAccess): Promise<MemoryRecord> {
    return MemoryRecord.parse(await this.call('getById', { id, access }))
  }

  async create(input: MemoryCreateRequest) {
    return MemoryRecord.parse(await this.call('create', input))
  }

  async createWithId(id: string, input: MemoryCreateRequest) {
    return MemoryRecord.parse(await this.call('createWithId', { id, input }))
  }

  async update(id: string, patch: MemoryUpdateRequest, access?: MemoryAccess) {
    return MemoryRecord.parse(await this.call('update', { id, patch, access }))
  }

  async delete(id: string, access?: MemoryAccess) {
    return MemoryRecord.parse(await this.call('delete', { id, access }))
  }

  async purge(id: string, access?: MemoryAccess): Promise<void> {
    await this.call('purge', { id, access })
  }

  async list(filter: MemoryListFilter = {}) {
    return MemoryRecord.array().parse(await this.call('list', filter))
  }

  async listDirectives(access: MemoryAccess = {}) {
    return MemoryDirectiveResultSchema.parse(await this.call('listDirectives', access))
  }

  async retrieve(input: MemoryRetrieveRequest) {
    // The Manager accepts retrieval policy in the config envelope, not value.
    // Preserve per-call tool scopes and caps instead of substituting injection defaults.
    const { policy, ...value } = input
    return RetrievedMemoryRecord.array().parse(await callManagerStore(this.manager, 'memory', 'retrieve', {
      config: this.scopedConfig(policy),
      value: { ...value, includePreviewMetadata: true }
    }))
  }

  async diagnostics() {
    const diagnostics = MemoryDiagnostics.parse(await this.call('diagnostics', {}))
    return diagnostics.lastInjectedIds.length > 0 || this.lastInjectedIds.length === 0
      ? diagnostics
      : { ...diagnostics, lastInjectedIds: [...this.lastInjectedIds] }
  }

  setLastInjected(ids: string[]): void {
    this.lastInjectedIds = [...ids]
  }

  private call(operation: string, value?: unknown, signal?: AbortSignal): Promise<unknown> {
    return callManagerStore(this.manager, 'memory', operation, {
      config: this.config,
      value: value ?? {}
    }, signal)
  }
}
