import { createHash } from 'node:crypto'
import { consolidateMemoryCandidate } from '../memory/memory-consolidation.js'
import { sameAgentFactScope } from '../memory/memory-facts.js'
import { memoryLifecycleState } from '../memory/memory-ranking.js'
import { canonicalMemoryHash } from '../memory/memory-record-normalizer.js'
import { RoomStoreConflictError } from '../rooms/room-store.js'
import { agentStableId } from './agent-identity-service.js'
import type { AgentMemoryCandidate } from './agent-memory-capture-types.js'
import { factScope, newFactSources, planAgentFact } from './agent-memory-facts.js'
import type { AgentMemoryService } from './agent-memory-service.js'
import { assertAgentReviewApproval } from './agent-memory-review-evidence.js'
import { codeMemoryRuntime } from './code-memory-access.js'

export async function approveAgentFact(service: AgentMemoryService, proposal: AgentMemoryCandidate,
  key: string, expectedTargetFingerprint?: string): Promise<string> {
  const { participantAgentId: agentId, candidate, factKey, normalizedValue, changeKind, targetId } = proposal
  const structured = Boolean(changeKind || factKey || normalizedValue || proposal.codeImport)
  const conflict = () => new RoomStoreConflictError('target memory or fact changed or is unavailable; review again')
  if (structured && (!factKey || !normalizedValue || !changeKind || changeKind === 'review' || changeKind === 'noop' ||
    !proposal.captureScope || (changeKind === 'create') !== !targetId)) throw conflict()
  if (targetId && (!expectedTargetFingerprint || proposal.targetFingerprint !== expectedTargetFingerprint)) throw conflict()
  const scope = factScope(proposal)
  const store = service.store()
  const validateReview = () => proposal.tidyUpInputs || proposal.reason?.startsWith('tidy_up:')
    ? assertAgentReviewApproval(codeMemoryRuntime(service).deps, proposal) : undefined
  const target = targetId ? await service.find(agentId, targetId) : undefined
  if (target && (target.factKey !== factKey || !sameAgentFactScope(target, scope))) throw conflict()
  const inPlace = changeKind === 'reinforce' || changeKind === 'correct'
  const memoryId = inPlace ? targetId! : agentStableId('mem-agent-approved', proposal.id)
  const originFingerprint = createHash('sha256').update(proposal.id).digest('hex')
  const existing = inPlace ? target : await store.getById?.(memoryId, { agent: { agentId, manage: true } }).catch(() => undefined)
  // Canonical commit can precede the Room receipt. Never apply a revision twice or retire a changed predecessor.
  if (existing && (!inPlace || existing.agentContext?.lastOperationId === key)) {
    if (existing.deletedAt || existing.agentContext?.lastOperationId !== key || existing.factKey !== factKey ||
      existing.normalizedValue !== normalizedValue || !sameAgentFactScope(existing, scope) ||
      (!inPlace && (existing.agentContext?.originFingerprint !== originFingerprint || existing.supersedes !== targetId ||
        existing.content !== candidate.content))) throw conflict()
    if (!inPlace && target && !target.supersededAt) {
      await validateReview()
      if (!store.createWithId || canonicalMemoryHash(target) !== expectedTargetFingerprint) throw conflict()
      await store.createWithId(memoryId, { ...candidate, factKey, normalizedValue, scope: existing.scope,
        supersedes: target.id, supersedesExpectedRevision: target.revision, agentContext: existing.agentContext,
        provenance: existing.provenance })
    }
    return memoryId
  }
  if (target && (canonicalMemoryHash(target) !== expectedTargetFingerprint || memoryLifecycleState(target, Date.now()) !== 'active')) {
    throw conflict()
  }
  if (structured) {
    const current = await planAgentFact(service, proposal)
    if (current.changeKind !== changeKind || current.targetId !== targetId || current.targetFingerprint !== expectedTargetFingerprint ||
      current.factKey !== factKey || current.normalizedValue !== normalizedValue ||
      (proposal.targetRevision !== undefined && target?.revision !== proposal.targetRevision)) throw conflict()
  }
  if (inPlace && target) {
    const reinforce = changeKind === 'reinforce'
    const sources = reinforce ? [...target.sources, ...newFactSources(target.sources, candidate.sources)] : candidate.sources
    const { consolidation } = consolidateMemoryCandidate({ ...candidate, sources }, [], proposal.reason)
    const observedAt = reinforce && Date.parse(target.observedAt) > Date.parse(candidate.observedAt)
      ? target.observedAt : candidate.observedAt
    await store.update(memoryId, { expectedRevision: target.revision, factKey, normalizedValue, sources, observedAt,
      consolidation: reinforce && target.consolidation && consolidation
        ? { ...consolidation, sourceMemoryIds: target.consolidation.sourceMemoryIds } : consolidation,
      ...(reinforce ? {} : { content: candidate.content }),
      agentContext: { ...target.agentContext!, lastOperationId: key }
    }, { agent: { agentId, manage: true, expectedFingerprint: expectedTargetFingerprint } })
    return memoryId
  }
  await validateReview()
  if (!store.createWithId) throw new Error('idempotent memory storage unavailable')
  // A legacy approval implies a lock. A keyed approval confirms only this change, never future changes.
  await store.createWithId(memoryId, {
    ...candidate, scope: 'user', factKey, normalizedValue,
    supersedes: target?.id, supersedesExpectedRevision: target?.revision,
    ...(changeKind === 'supersede' ? { validFrom: candidate.observedAt } : {}),
    provenance: { kind: 'user', origin: 'agent-memory-candidate:' + proposal.id },
    agentContext: { schemaVersion: 1, ...scope, shared: false, sharedConversationIds: [], sharedProjectRoots: [],
      ...target?.agentContext, sourceRootRequestId: proposal.rootRequestId, locked: !structured, lastOperationId: key, originFingerprint }
  })
  return memoryId
}
