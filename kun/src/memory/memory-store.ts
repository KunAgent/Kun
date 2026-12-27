import { MemoryTimelineRequest, type MemoryTimelineResult } from '../contracts/memory-timeline.js'
import { memoryErasureOperationId, readMemoryErasureOperation, prepareMemoryErasureOperation, authorizeMemoryErasureRetry, reconcileErasureReceipt } from './memory-erasure-operations.js'
import { MemoryNotFoundError } from './memory-not-found-error.js'
import { MemoryLifecycleRequest, type MemoryLifecycleResult, type MemoryHistoryResult } from '../contracts/memory-lifecycle.js'
import { assertMemoryRevision, reviseMemory, rollbackMemory, MemoryRevisionConflictError } from './memory-revisions.js'
import { assertMemoryNotForgotten, forgottenBodyMatcher, readMemoryForgetting, recordMemoryForgetting, memoryDescendants, memoryBlockedByForgetting } from './memory-forgetting.js'
import { projectIdentityForNewMemory, resolveMemoryProjectAccess } from './memory-project-identity.js'
import { agentMemoryVisible, type AgentMemoryAccess } from './agent-memory-scope.js'
import type { PendingMemoryCandidate } from '../contracts/memory-distillation-runtime.js'
import { commitMemoryDistillationCandidate } from './memory-distillation-apply.js'
import { withMemoryMutation } from './memory-mutation-queue.js'
import { affectedMemories } from './memory-impact.js'
import { rebuildCodeSummary, sameAgentFactScope } from './memory-facts.js'
import { MemoryErasureIncompleteError } from './memory-erasure-error.js'
import { assertNewMemoryPath, restrictTimeline } from './memory-timeline-files.js'
import { editTimeline, operateTimeline } from './memory-timeline-store.js'
import type { MemoryRelationCommand, MemoryRelationResult } from '../contracts/memory-relations.js'
import { executeMemoryRelationCommand, projectMemoryRelations, removeMemoryRelations } from './memory-relation-store.js'
import { localEmptyRelationContext, type MemoryRelationContextRequest, type MemoryRelationContextResult } from '../contracts/memory-working-context.js'
import type { MemoryCapabilityConfig } from '../contracts/capabilities.js'
import {
  MEMORY_DIRECTIVE_MAX_CONTENT_CHARS,
  MemoryDiagnostics,
  MemoryRecord,
  type MemoryAuthority,
  type MemoryCreateRequest,
  type MemoryRetrievalTrace,
  type MemoryType,
  type MemoryUpdateRequest,
  type RetrievedMemoryRecord
} from '../contracts/memory.js'
import {
  memoryRecordPath,
  purgeCanonicalMemoryRecord,
  readCanonicalMemoryDirectory,
  readMemoryImpactRecords,
  recoverForgottenTimelineBodies,
  visibleCanonicalRecords,
  readCanonicalMemoryRecord,
  writeCanonicalMemoryRecord
} from './memory-canonical-files.js'
import {
  canonicalMemoryHash,
  defaultLegacyProvenance,
  defaultMemoryConfidence,
  defaultProvenance,
  normalizeCreateSources,
  normalizeUpdateSources
} from './memory-record-normalizer.js'
import {
  memoryInScope,
  memoryLifecycleState,
  normalizeMemoryScopePath
} from './memory-ranking.js'
import {
  selectMemoryDirectives,
  type MemoryDirectiveResult
} from './memory-directives.js'
import {
  retrieveMemoryRecords,
  type AssessmentWeight,
  type MemoryRetrieveRequest
} from './memory-retrieval.js'

export interface MemoryStore {
  memoryToolPolicy?(): Pick<MemoryCapabilityConfig, 'enabled' | 'scopes'>
  timeline?(id: string, request: MemoryTimelineRequest, access: MemoryAccess, policy?: MemoryCapabilityConfig): Promise<MemoryTimelineResult>
  relationContext?(request: MemoryRelationContextRequest, policy?: MemoryCapabilityConfig): Promise<MemoryRelationContextResult>
  relations?(command: MemoryRelationCommand, signal?: AbortSignal): Promise<MemoryRelationResult>
  erasureReceipt?(operationId: string): Promise<string[]>
  isForgotten?(input: MemoryCreateRequest, id?: string): Promise<boolean>
  history?(id: string, access?: MemoryAccess): Promise<MemoryHistoryResult>
  lifecycle?(id: string, request: MemoryLifecycleRequest, access?: MemoryAccess): Promise<MemoryLifecycleResult>
  getById?(id: string, access?: MemoryAccess): Promise<MemoryRecord>
  create(input: MemoryCreateRequest): Promise<MemoryRecord>
  commitDistillation?(candidate: PendingMemoryCandidate): Promise<MemoryRecord>
  createWithId?(id: string, input: MemoryCreateRequest): Promise<MemoryRecord>
  update(id: string, patch: MemoryUpdateRequest, access?: MemoryAccess): Promise<MemoryRecord>
  delete(id: string, access?: MemoryAccess): Promise<MemoryRecord>
  purge?(id: string, access?: MemoryAccess): Promise<void>
  list(filter?: MemoryListFilter): Promise<MemoryRecord[]>
  /** `policy` overrides the store's own config so shared repositories honor live settings. */
  listDirectives?(access?: MemoryAccess, policy?: MemoryCapabilityConfig): Promise<MemoryDirectiveResult>
  retrieve(input: MemoryRetrieveRequest): Promise<RetrievedMemoryRecord[]>
  diagnostics(policy?: MemoryCapabilityConfig): Promise<MemoryDiagnostics>
  setLastInjected(ids: string[]): void
  bindAssessmentWeight?(read: AssessmentWeight): void
  ready?(): Promise<void>
  shutdown?(): Promise<void>
}

export type MemoryAccess = { mutationOrigin?: 'inference'; workspace?: string; project?: string; projectIdentity?: string; agent?: AgentMemoryAccess }
export type MemoryListFilter = MemoryAccess & {
  includeDeleted?: boolean
  all?: boolean
  limit?: number
  before?: { updatedAt: string; id: string }
  authority?: MemoryAuthority
  scopes?: readonly MemoryRecord['scope'][]
  type?: MemoryType
}
export type { MemoryDirectiveResult }

export class FileMemoryStore implements MemoryStore {
  private assessmentWeight?: AssessmentWeight
  bindAssessmentWeight(read: AssessmentWeight) { this.assessmentWeight = read }
  private lastInjectedIds: string[] = []
  private lastRetrieval: MemoryRetrievalTrace | undefined
  private lastDirectiveInjection: MemoryDirectiveResult | undefined
  private readonly recovery: Promise<void>

  constructor(
    private readonly options: {
      rootDir: string
      config: MemoryCapabilityConfig | (() => MemoryCapabilityConfig)
      nowIso?: () => string
      idGenerator?: () => string
      minConfidence?: number
    }
  ) {
    // Serialize best-effort recovery with all mutations. Reads still validate the
    // ledger themselves, even when startup cleanup cannot open the directory.
    this.recovery = withMemoryMutation(options.rootDir, () => recoverForgottenTimelineBodies(options.rootDir)).catch(() => {})
  }

  ready(): Promise<void> { return this.recovery }

  private async readDirectory() {
    await this.recovery
    return readCanonicalMemoryDirectory(this.options.rootDir, { nowMs: Date.parse(this.now()) })
  }

  async erasureReceipt(operationId: string): Promise<string[]> {
    return withMemoryMutation(this.options.rootDir, async () => {
      const ledger = await readMemoryForgetting(this.options.rootDir)
      const ids = ledger.barriers.filter((entry) => entry.erased && entry.operationId === operationId).map((entry) => entry.memoryId)
      if (!ids.length) return []
      // An operation ID alone cannot authorize new deletions, nor prove the old scan complete.
      const records = await readMemoryImpactRecords(this.options.rootDir, Date.parse(this.now()))
      if (affectedMemories(records, ids[0], 'record_and_descendants', ids).length) {
        throw new MemoryRevisionConflictError('memory impact changed; review derived records before erasing')
      }
      await this.finishErasure(ids)
      return ids
    })
  }

  async isForgotten(input: MemoryCreateRequest, id?: string): Promise<boolean> {
    return memoryBlockedByForgetting(await readMemoryForgetting(this.options.rootDir), input, id)
  }

  async getById(id: string, access?: MemoryAccess): Promise<MemoryRecord> { return this.mustGet(id, access) }

  async relations(command: MemoryRelationCommand, signal?: AbortSignal): Promise<MemoryRelationResult> {
    return withMemoryMutation(this.options.rootDir, () => executeMemoryRelationCommand({
      rootDir: this.options.rootDir, command, now: this.now(), signal,
      authorize: (id, access) => this.mustGet(id, access)
    }))
  }

  async relationContext(request: MemoryRelationContextRequest, policy = this.config()): Promise<MemoryRelationContextResult> {
    const empty = localEmptyRelationContext(request, policy)
    if (empty) return empty
    return withMemoryMutation(this.options.rootDir, () => projectMemoryRelations({
      rootDir: this.options.rootDir, request, now: this.now(),
      enabled: policy.relationContextEnabled === true, memoryEnabled: policy.enabled,
      authorize: (id, access) => this.mustGet(id, access)
    }))
  }

  async create(input: MemoryCreateRequest): Promise<MemoryRecord> {
    return withMemoryMutation(this.options.rootDir, () => this.createRecord(
      this.options.idGenerator?.() ?? `mem_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
      input
    ))
  }

  async createWithId(id: string, input: MemoryCreateRequest): Promise<MemoryRecord> {
    return withMemoryMutation(this.options.rootDir, () => this.createWithIdNow(id, input))
  }

  private async createWithIdNow(id: string, input: MemoryCreateRequest): Promise<MemoryRecord> {
    const existing = await this.get(id)
    if (existing) {
      await assertMemoryNotForgotten(this.options.rootDir, existing, id)
      if (existing.agentContext?.agentId !== input.agentContext?.agentId || existing.agentContext?.sourceConversationId !== input.agentContext?.sourceConversationId || existing.agentContext?.originFingerprint !== input.agentContext?.originFingerprint || existing.agentContext?.sourceTaskId !== input.agentContext?.sourceTaskId || existing.agentContext?.sourceHandoffId !== input.agentContext?.sourceHandoffId) throw new Error('memory identity belongs to another scope')
      if (existing.agentContext?.codeProject !== input.agentContext?.codeProject ||
        ((existing.factKey || input.factKey) && (existing.factKey !== input.factKey || existing.supersedes !== input.supersedes))) {
        throw new MemoryRevisionConflictError('memory fact identity changed')
      }
      if (input.supersedes && existing.supersedes === input.supersedes) {
        const older = await this.mustGet(input.supersedes, {
          workspace: existing.workspace,
          project: existing.project, ...(existing.agentContext ? { agent: { agentId: existing.agentContext.agentId, manage: true } } : {})
        })
        if (!older.supersededAt) {
          if (older.timelineManaged) throw new MemoryRevisionConflictError('use a timeline change instead of supersession')
          assertMemoryRevision(older, input.supersedesExpectedRevision)
          if (existing.factKey && (older.factKey !== existing.factKey || input.supersedesExpectedRevision === undefined ||
            existing.content !== input.content || memoryLifecycleState(older, Date.parse(this.now())) !== 'active' ||
            memoryLifecycleState(existing, Date.parse(this.now())) !== 'active' ||
            existing.normalizedValue !== input.normalizedValue || existing.agentContext?.lastOperationId !== input.agentContext?.lastOperationId)) {
            throw new MemoryRevisionConflictError('cannot verify interrupted fact supersession')
          }
          const now = this.now()
          await this.write(reviseMemory(older, MemoryRecord.parse({ ...older, supersededAt: now, updatedAt: now }), 'supersede'))
        }
      }
      return existing
    }
    return this.createRecord(id, input)
  }

  async get(id: string): Promise<MemoryRecord | undefined> {
    await this.recovery
    memoryRecordPath(this.options.rootDir, id) // reject invalid IDs even when missing
    const result = await readCanonicalMemoryRecord(this.options.rootDir, id, () => Date.parse(this.now())).catch(error => {
      if (error instanceof SyntaxError || (error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
      throw error
    })
    if (!result?.ok) return undefined
    const { rootDir } = this.options
    return (await visibleCanonicalRecords(rootDir, await readMemoryForgetting(rootDir), [result.record], () => Date.parse(this.now())))[0]
  }

  async timeline(id: string, request: MemoryTimelineRequest, access: MemoryAccess, policy = this.config()): Promise<MemoryTimelineResult> {
    return withMemoryMutation(this.options.rootDir, async () => {
      if (!policy.enabled || access.agent) throw new MemoryNotFoundError()
      const current = await this.mustGet(id, access)
      if (!policy.scopes.includes(current.scope) || current.deletedAt || current.disabledAt || current.supersededAt ||
          current.agentContext || current.authority !== 'reference') throw new MemoryNotFoundError()
      const root = this.options.rootDir
      const result = await operateTimeline(root, memoryRecordPath(root, id), current, request, this.now())
      if (request.action !== 'query') { this.lastRetrieval = undefined; this.lastInjectedIds = [] }
      return result
    })
  }

  private async createRecord(id: string, input: MemoryCreateRequest): Promise<MemoryRecord> {
    await assertMemoryNotForgotten(this.options.rootDir, input, id)
    const now = this.now()
    const scope = input.scope ?? 'workspace'
    const workspace = normalizeMemoryScopePath(input.workspace)
    const project = normalizeMemoryScopePath(input.project ?? (scope === 'project' ? input.workspace : undefined))
    const provenance = input.provenance ?? defaultProvenance(input)
    const older = input.supersedes
      ? await this.mustGet(input.supersedes, { workspace, project, ...(input.agentContext ? { agent: { agentId: input.agentContext.agentId, manage: true } } : {}) })
      : undefined
    const projectIdentity = await projectIdentityForNewMemory(input, older)
    const parsed = MemoryRecord.parse({
      id,
      ...(projectIdentity ? { projectIdentity } : {}),
      content: input.content,
      factKey: input.factKey, normalizedValue: input.normalizedValue,
      scope,
      ...(scope !== 'user' && workspace ? { workspace } : {}),
      ...(scope === 'project' && project ? { project } : {}),
      agentContext: input.agentContext,
      sourceThreadId: input.sourceThreadId,
      sourceTurnId: input.sourceTurnId,
      provenance,
      tags: input.tags ?? [],
      confidence: input.confidence ?? defaultMemoryConfidence(provenance.kind),
      createdAt: now,
      updatedAt: now,
      type: input.type,
      authority: input.authority,
      importance: input.importance,
      observedAt: input.observedAt ?? now,
      validFrom: input.validFrom,
      validTo: input.validTo,
      sources: normalizeCreateSources(input),
      consolidation: input.consolidation,
      ...(input.expiresAt
        ? { expiresAt: input.expiresAt }
        : input.ttlMs
          ? { expiresAt: new Date(Date.parse(now) + input.ttlMs).toISOString() }
          : {}),
      ...(input.disabled ? { disabledAt: now } : {}),
      ...(input.supersedes ? { supersedes: input.supersedes } : {})
    })
    await assertMemoryNotForgotten(this.options.rootDir, parsed, id)
    assertValidInterval(parsed)
    assertDirectiveConstraints(parsed)
    if (older) {
      if (older.timelineManaged) throw new MemoryRevisionConflictError('use a timeline change instead of supersession')
      assertMemoryRevision(older, input.supersedesExpectedRevision)
      if (older.agentContext?.codeProject !== parsed.agentContext?.codeProject ||
        older.agentContext?.sourceConversationId !== parsed.agentContext?.sourceConversationId ||
        older.agentContext?.sourceTaskId !== parsed.agentContext?.sourceTaskId || older.agentContext?.sourceHandoffId !== parsed.agentContext?.sourceHandoffId) throw new Error('memory supersession cannot change visibility scope')
      if (older.scope !== parsed.scope) {
        throw new Error('a memory can only supersede another memory in the same scope')
      }
    }
    if (older?.agentContext && older.factKey !== parsed.factKey) throw new MemoryRevisionConflictError('fact key changed')
    if (parsed.agentContext && parsed.factKey) {
      if (older && (older.agentContext?.locked || input.supersedesExpectedRevision === undefined ||
        memoryLifecycleState(older, Date.parse(now)) !== 'active' || memoryLifecycleState(parsed, Date.parse(now)) !== 'active')) {
        throw new MemoryRevisionConflictError('fact supersession requires two currently valid values')
      }
      await this.assertFactHead(parsed, older?.id)
    }
    await assertNewMemoryPath(this.options.rootDir, id, memoryRecordPath(this.options.rootDir, id))
    await this.write(parsed)
    if (older) {
      await this.write(reviseMemory(older, MemoryRecord.parse({ ...older, supersededAt: now, updatedAt: now }), 'supersede'))
    }
    return parsed
  }

  // Run under the existing canonical mutation queue: a pre-approval list alone races two creates.
  private async assertFactHead(record: MemoryRecord, replacing?: string): Promise<void> {
    const owner = record.agentContext
    if (!owner || !record.factKey) return
    const { records } = await this.readDirectory()
    if (records.some((other) => other.id !== replacing && !other.deletedAt && !other.supersededAt &&
      other.factKey === record.factKey && sameAgentFactScope(other, owner))) {
      throw new MemoryRevisionConflictError('current memory fact changed; review again')
    }
  }

  async update(id: string, patch: MemoryUpdateRequest, access?: MemoryAccess): Promise<MemoryRecord> {
    return withMemoryMutation(this.options.rootDir, () => this.updateNow(id, patch, access))
  }

  private async updateNow(id: string, patch: MemoryUpdateRequest, access?: MemoryAccess): Promise<MemoryRecord> {
    const current = await this.mustGet(id, access)
    assertMemoryRevision(current, patch.expectedRevision)
    if (current.deletedAt) throw new MemoryRevisionConflictError('forgotten memories cannot be edited')
    if (patch.agentContext && (!current.agentContext || patch.agentContext.agentId !== current.agentContext.agentId || patch.agentContext.sourceConversationId !== current.agentContext.sourceConversationId || !access?.agent?.manage)) throw new Error('memory ownership cannot change')
    const now = this.now()
    if (patch.agentContext && (patch.agentContext.codeProject !== current.agentContext?.codeProject ||
      patch.agentContext.sourceTaskId !== current.agentContext?.sourceTaskId ||
      patch.agentContext.sourceHandoffId !== current.agentContext?.sourceHandoffId)) throw new Error('memory origin cannot change')
    if (current.agentContext && patch.factKey !== undefined && current.factKey && current.factKey !== patch.factKey) {
      throw new MemoryRevisionConflictError('fact key changed')
    }
    // Resolve all inputs under the same canonical mutation lock as the summary write.
    if (access?.agent?.rebuildCodeSummary) {
      const owner = current.agentContext
      if (!access.agent.manage || !access.agent.expectedFingerprint || !owner?.codeProject || owner.locked ||
        owner.sourceConversationId !== access.agent.conversationId || owner.sourceTaskId || owner.sourceHandoffId ||
        current.factKey || current.supersedes || current.authority !== 'reference' || !current.consolidation?.sourceMemoryIds.length ||
        memoryLifecycleState(current, Date.parse(now)) !== 'active') throw new MemoryRevisionConflictError()
      const { records, malformedIds } = await this.readDirectory()
      const ledger = await readMemoryForgetting(this.options.rootDir)
      const available = records.filter(record => !memoryBlockedByForgetting(ledger, record, record.id))
      patch = malformedIds.length ? { disabled: true } : rebuildCodeSummary(current, available, Date.parse(now))
    }
    const corrected = patch.content !== undefined && patch.content !== current.content
    const next = MemoryRecord.parse({
      ...current,
      ...(patch.agentContext ? { agentContext: patch.agentContext } : {}),
      ...(patch.content !== undefined ? { content: patch.content } : {}),
      factKey: patch.factKey ?? current.factKey,
      normalizedValue: patch.normalizedValue ?? (corrected ? undefined : current.normalizedValue),
      ...(patch.tags !== undefined ? { tags: patch.tags } : {}),
      ...(patch.confidence !== undefined ? { confidence: patch.confidence } : corrected ? { confidence: 1 } : {}),
      ...(patch.importance !== undefined ? { importance: patch.importance } : {}),
      ...(patch.type !== undefined ? { type: patch.type } : {}),
      ...(patch.authority !== undefined ? { authority: patch.authority } : {}),
      ...(patch.observedAt !== undefined ? { observedAt: patch.observedAt } : {}),
      ...(patch.sources !== undefined ? { sources: normalizeUpdateSources(patch.sources) } : {}),
      ...(patch.consolidation !== undefined ? { consolidation: patch.consolidation } : {}),
      ...(access?.agent?.rebuildCodeSummary && patch.content ? {
        provenance: { kind: 'inference', origin: 'code_fact_summary' }
      } : corrected ? {
        correctedFrom: current.correctedFrom ?? current.content,
        provenance: access?.mutationOrigin === 'inference' ? current.provenance : { ...(current.provenance ?? defaultLegacyProvenance(current)), kind: 'user' }
      } : {}),
      ...(patch.validFrom !== undefined ? { validFrom: patch.validFrom ?? undefined } : {}),
      ...(patch.validTo !== undefined ? { validTo: patch.validTo ?? undefined } : {}),
      ...(patch.expiresAt !== undefined ? { expiresAt: patch.expiresAt ?? undefined } : {}),
      ...(patch.disabled === true ? { disabledAt: current.disabledAt ?? now } : {}),
      ...(patch.disabled === false ? { disabledAt: undefined } : {}),
      updatedAt: now
    })
    assertValidInterval(next)
    assertDirectiveConstraints(next)
    if (patch.factKey && current.agentContext) {
      if (current.agentContext.locked && (corrected || current.normalizedValue !== next.normalizedValue)) {
        throw new MemoryRevisionConflictError('memory fact is locked')
      }
      if (memoryLifecycleState(current, Date.parse(now)) !== 'active') throw new MemoryRevisionConflictError('fact is not active')
      await this.assertFactHead(next, id)
    }
    // Disabling alone only narrows access. Mixed edits and restores must still validate every body.
    if (current.timelineManaged && patch.disabled === true && access?.mutationOrigin !== 'inference' &&
        Object.keys(patch).every(key => key === 'disabled' || key === 'expectedRevision')) {
      const disabled = await restrictTimeline(this.options.rootDir, memoryRecordPath(this.options.rootDir, id), current, 'disable', now)
      this.setLastInjected([])
      this.lastRetrieval = undefined
      return disabled
    }
    await assertMemoryNotForgotten(this.options.rootDir, next, id)
    if (current.timelineManaged) return editTimeline(this.options.rootDir, memoryRecordPath(this.options.rootDir, id),
      current, next, patch, access?.mutationOrigin === 'inference')
    const revised = reviseMemory(current, next, patch.disabled === true ? 'disable' : patch.disabled === false ? 'restore' : 'update')
    await this.write(revised)
    return revised
  }

  async delete(id: string, access?: MemoryAccess): Promise<MemoryRecord> {
    return withMemoryMutation(this.options.rootDir, async () => (await this.forget(await this.mustGet(id, access), access)).memory)
  }

  private async forget(current: MemoryRecord, access?: MemoryAccess) {
    const { rootDir } = this.options
    const now = this.now()
    const records = await readMemoryImpactRecords(rootDir, Date.parse(now))
    const conversationOnly = access?.agent?.manage === true && access.agent.conversationId !== undefined
    const others = records.filter(record => record.id !== current.id && (!conversationOnly || agentMemoryVisible(record, access)))
    const affected = memoryDescendants([current, ...others], current.id)
    const affectedIds = affected.map(record => record.id)
    const ledger = await recordMemoryForgetting(rootDir, affected, false, now, undefined, conversationOnly)
    this.setLastInjected([])
    this.lastRetrieval = undefined
    this.lastDirectiveInjection = undefined
    // The barrier is durable. Failure below means cleanup pending, not a failed isolation.
    let memory: MemoryRecord | undefined
    try {
      for (const record of affected) {
        let revised: MemoryRecord
        if (record.timelineManaged) {
          revised = await restrictTimeline(rootDir, memoryRecordPath(rootDir, record.id), record, 'forget', now,
            forgottenBodyMatcher(ledger, record))
        } else {
          const operationId = record.id === current.id && access?.agent?.manage && access.agent.operationId
          revised = reviseMemory(record, MemoryRecord.parse({ ...record, deletedAt: record.deletedAt ?? now, updatedAt: now,
            ...(record.agentContext && operationId ? { agentContext: { ...record.agentContext, lastOperationId: operationId } } : {})
          }), 'forget')
          await this.write(revised)
        }
        if (record.id === current.id) memory = revised
      }
      if (!memory) throw new MemoryNotFoundError()
      await removeMemoryRelations(rootDir, affectedIds)
      return { memory, erased: false, affectedIds }
    } catch (error) { throw new MemoryErasureIncompleteError(error, affectedIds) }
  }

  async history(id: string, access?: MemoryAccess): Promise<MemoryHistoryResult> {
    const memory = await this.mustGet(id, access)
    if (memory.deletedAt) throw new MemoryNotFoundError()
    return { memoryId: id, revision: memory.revision, history: memory.history }
  }

  async lifecycle(id: string, raw: MemoryLifecycleRequest, access?: MemoryAccess): Promise<MemoryLifecycleResult> {
    const request = MemoryLifecycleRequest.parse(raw)
    return withMemoryMutation(this.options.rootDir, async () => {
      if (access) access = await resolveMemoryProjectAccess(access)
      const operationId = memoryErasureOperationId(id, request.expectedRevision, access)
      let current: MemoryRecord
      // A committed barrier must win even if cleanup left the marker and manifest on disk.
      // Replaying by receipt keeps the original affected IDs instead of recomputing a partial set.
      try { current = await this.mustGet(id, access) }
      catch (error) {
        if (request.action !== 'erase') throw error
        const receipt = await readMemoryErasureOperation(this.options.rootDir, operationId)
        if (!receipt || receipt.operationId !== operationId) throw error
        authorizeMemoryErasureRetry(receipt, id, request, access)
        const ledger = await readMemoryForgetting(this.options.rootDir)
        const approved = new Set(ledger.barriers.filter((entry) => entry.erased && entry.operationId === operationId).map((entry) => entry.memoryId))
        if (!approved.has(id) || receipt.affectedIds.some((affectedId) => !approved.has(affectedId))) throw error
        const affectedIds = await reconcileErasureReceipt(this.options.rootDir, receipt, approved, this.now())
        await this.finishErasure(affectedIds)
        return { erased: true, affectedIds }
      }
      assertMemoryRevision(current, request.expectedRevision)
      if (request.action === 'disable' || request.action === 'restore') {
        return { memory: await this.updateNow(id, { disabled: request.action === 'disable',
          expectedRevision: request.expectedRevision }, access), erased: false, affectedIds: [id] }
      }
      if (request.action === 'rollback') {
        if (current.timelineManaged) throw new MemoryRevisionConflictError('restore a timeline entry as a new change instead')
        const rolledBack = rollbackMemory(current, request.targetRevision!, this.now())
        const memory = MemoryRecord.parse({ ...rolledBack, ...(rolledBack.agentContext && access?.agent?.operationId ? {
          agentContext: { ...rolledBack.agentContext, lastOperationId: access.agent.operationId }
        } : {}) })
        await assertMemoryNotForgotten(this.options.rootDir, memory, id)
        assertDirectiveConstraints(memory)
        await this.write(memory)
        return { memory, erased: false, affectedIds: [id] }
      }
      if (request.action === 'forget') return this.forget(current, access)
      if (request.confirmation?.memoryId !== id || !request.confirmation.irreversible) {
        throw new MemoryRevisionConflictError('confirm the exact memory before irreversible erasure')
      }
      const records = await readMemoryImpactRecords(this.options.rootDir, Date.parse(this.now()))
      const affected = memoryDescendants([...records.filter((record) => record.id !== id), current], id)
      const affectedIds = affected.map(record => record.id)
      await prepareMemoryErasureOperation(this.options.rootDir, operationId, current, affectedIds, this.now())
      await recordMemoryForgetting(this.options.rootDir, affected, true, this.now(), operationId)
      this.setLastInjected([])
      this.lastRetrieval = undefined
      this.lastDirectiveInjection = undefined
      await this.finishErasure(affectedIds)
      return { erased: true, affectedIds }
    })
  }

  private async finishErasure(ids: string[]): Promise<void> {
    try {
      for (const id of ids) await purgeCanonicalMemoryRecord(this.options.rootDir, id)
      await removeMemoryRelations(this.options.rootDir, ids)
    } catch (error) { throw new MemoryErasureIncompleteError(error, ids) }
  }

  async purge(id: string, access?: MemoryAccess): Promise<void> {
    await withMemoryMutation(this.options.rootDir, async () => {
      const record = await this.get(id)
      if (record && !agentMemoryVisible(record, access ?? {})) throw new MemoryNotFoundError()
      await purgeCanonicalMemoryRecord(this.options.rootDir, id)
      await removeMemoryRelations(this.options.rootDir, [id])
    })
  }

  async commitDistillation(candidate: PendingMemoryCandidate): Promise<MemoryRecord> {
    return withMemoryMutation(this.options.rootDir, () => commitMemoryDistillationCandidate({
      list: (filter) => this.list(filter),
      update: (id, patch, access) => this.updateNow(id, patch, { ...access, mutationOrigin: 'inference' }),
      createWithId: (id, input) => this.createWithIdNow(id, input)
    }, candidate, Date.parse(this.now())))
  }

  async list(filter: MemoryListFilter = {}): Promise<MemoryRecord[]> {
    filter = await resolveMemoryProjectAccess(filter)
    const { records } = await this.readDirectory()
    return records
      .filter((record) => filter.includeDeleted || !record.deletedAt)
      .filter((record) => !filter.authority || record.authority === filter.authority)
      .filter((record) => !filter.type || record.type === filter.type)
      .filter((record) => !filter.scopes || filter.scopes.includes(record.scope))
      .filter((record) => agentMemoryVisible(record, filter) && (filter.all || memoryInScope(record, filter)))
      .filter((record) => !filter.before || record.updatedAt < filter.before.updatedAt || record.updatedAt === filter.before.updatedAt && record.id > filter.before.id)
      // Match SQLite BINARY ordering and the keyset predicate even for mixed-case IDs.
      .sort((left, right) => left.updatedAt === right.updatedAt
        ? left.id < right.id ? -1 : left.id > right.id ? 1 : 0
        : left.updatedAt > right.updatedAt ? -1 : 1)
      .slice(0, filter.limit ?? Infinity)
  }

  async listDirectives(
    access: MemoryAccess = {},
    policy: MemoryCapabilityConfig = this.config()
  ): Promise<MemoryDirectiveResult> {
    if (!policy.enabled || policy.directives?.enabled === false) {
      const empty = selectMemoryDirectives({ records: [], policy })
      this.lastDirectiveInjection = empty
      return empty
    }
    access = await resolveMemoryProjectAccess(access)
    const { records } = await this.readDirectory()
    return this.projectDirectives(records, access, policy)
  }

  // One fresh canonical snapshot per injection. No data is shared across
  // turns: erasure barriers, access and relevance are rechecked every time.
  async readTurnMemory(input: { query: string; workspace: string; limit: number }) {
    const access = await resolveMemoryProjectAccess({ workspace: input.workspace })
    const { records } = await this.readDirectory()
    const policy = this.config()
    return {
      memories: this.projectReferences(records, { ...access, query: input.query, limit: input.limit, policy }),
      directiveResult: this.projectDirectives(records, access, policy)
    }
  }

  private projectDirectives(records: MemoryRecord[], access: MemoryAccess, policy: MemoryCapabilityConfig) {
    const result = selectMemoryDirectives({
      records,
      access,
      policy,
      nowMs: Date.parse(this.now())
    })
    this.lastDirectiveInjection = result
    return result
  }

  async retrieve(input: MemoryRetrieveRequest): Promise<RetrievedMemoryRecord[]> {
    input = await resolveMemoryProjectAccess(input)
    const { records } = await this.readDirectory()
    return this.projectReferences(records, input)
  }

  private projectReferences(records: MemoryRecord[], input: MemoryRetrieveRequest) {
    const result = retrieveMemoryRecords({
      records,
      assessmentWeight: this.assessmentWeight,
      request: input,
      policy: input.policy ?? this.config(),
      mode: 'filesystem-fallback',
      nowIso: this.now(),
      minConfidence: this.options.minConfidence
    })
    if (!input.purpose || input.purpose === 'injection') {
      this.lastRetrieval = result.trace
      this.lastInjectedIds = [...result.trace.selectedIds]
    }
    return result.records
  }

  async diagnostics(policy = this.config()): Promise<MemoryDiagnostics> {
    const canonical = await this.readDirectory()
    const nowMs = Date.parse(this.now())
    return MemoryDiagnostics.parse({
      enabled: policy.enabled,
      rootDir: this.options.rootDir,
      activeCount: canonical.records.filter((record) =>
        memoryLifecycleState(record, nowMs) === 'active' && record.confidence >= (this.options.minConfidence ?? 0)
      ).length,
      tombstoneCount: canonical.records.filter((record) => Boolean(record.deletedAt)).length,
      lastInjectedIds: this.lastInjectedIds,
      canonicalCount: canonical.records.length,
      malformedCount: canonical.malformedIds.length,
      indexState: policy.enabled ? 'filesystem' : 'disabled',
      indexSchemaVersion: 0,
      indexedCount: 0,
      staleCount: 0,
      backfill: { running: false, scanned: canonical.records.length, remaining: 0 },
      lastRetrieval: this.lastRetrieval,
      directiveCount: canonical.records.filter((record) =>
        record.authority === 'directive' && memoryLifecycleState(record, nowMs) === 'active'
      ).length,
      ...(this.lastDirectiveInjection ? {
        lastDirectiveInjection: {
          ids: this.lastDirectiveInjection.records.map((record) => record.id),
          excludedByBudget: this.lastDirectiveInjection.excludedByBudget,
          truncatedIds: this.lastDirectiveInjection.truncatedIds,
          characters: this.lastDirectiveInjection.characters
        }
      } : {})
    })
  }

  setLastInjected(ids: string[]): void {
    this.lastInjectedIds = [...ids]
    if (this.lastRetrieval) {
      const selected = new Set(ids)
      this.lastRetrieval = {
        ...this.lastRetrieval,
        selectedIds: [...ids],
        rankings: this.lastRetrieval.rankings.map((ranking) => ({
          ...ranking,
          selected: selected.has(ranking.memoryId)
        }))
      }
    }
  }

  private async mustGet(id: string, access?: MemoryAccess): Promise<MemoryRecord> {
    if (access) access = await resolveMemoryProjectAccess(access)
    const record = await this.get(id)
    if (!record || !agentMemoryVisible(record, access ?? {}) || (access && !memoryInScope(record, access))) throw new MemoryNotFoundError()
    if (access?.agent?.expectedFingerprint && canonicalMemoryHash(record) !== access.agent.expectedFingerprint) throw new MemoryRevisionConflictError()
    return record
  }

  private write(record: MemoryRecord): Promise<void> {
    return writeCanonicalMemoryRecord(this.options.rootDir, record)
  }

  memoryToolPolicy() {
    const { enabled, scopes } = this.config()
    return { enabled, scopes: [...scopes] }
  }

  private config(): MemoryCapabilityConfig {
    return typeof this.options.config === 'function' ? this.options.config() : this.options.config
  }

  private now(): string {
    return this.options.nowIso?.() ?? new Date().toISOString()
  }
}

export function isMemoryActive(record: MemoryRecord, nowMs: number, minConfidence = 0): boolean {
  return memoryLifecycleState(record, nowMs) === 'active' && record.confidence >= minConfidence
}

/** @deprecated Confidence no longer decays with age; use memoryFreshness separately. */
export function effectiveMemoryConfidence(record: MemoryRecord, _nowMs?: number, _halfLifeMs?: number): number {
  return record.confidence
}

function assertValidInterval(record: MemoryRecord): void {
  if (record.validFrom && record.validTo && Date.parse(record.validFrom) > Date.parse(record.validTo)) {
    throw new Error('memory validFrom must not be after validTo')
  }
}

/** Re-validates the merged record so a patch cannot smuggle in a bad directive. */
function assertDirectiveConstraints(record: MemoryRecord): void {
  if (record.authority !== 'directive') return
  if (record.agentContext) throw new Error('agent-scoped memories cannot become directives')
  if (record.scope === 'project') throw new Error('project-scoped memories cannot become directives')
  if (record.content.length > MEMORY_DIRECTIVE_MAX_CONTENT_CHARS) {
    throw new Error(`directive content must be at most ${MEMORY_DIRECTIVE_MAX_CONTENT_CHARS} characters`)
  }
}
