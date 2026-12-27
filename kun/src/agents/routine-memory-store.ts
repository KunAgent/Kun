import { createHash } from 'node:crypto'
import { MEMORY_MAX_SOURCES, type MemoryCreateRequest, type MemoryRecord, type MemorySourceEvidence } from '../contracts/memory.js'
import { KUN_DEFAULT_AGENT_ID } from '../contracts/agent-identities.js'
import { agentMemoryVisible, ROUTINE_MEMORY_PREFIX } from '../memory/agent-memory-scope.js'
import { MemoryForgottenError } from '../memory/memory-forgetting.js'
import { canonicalMemoryHash } from '../memory/memory-record-normalizer.js'
import { memoryLifecycleState } from '../memory/memory-ranking.js'
import { MemoryRevisionConflictError } from '../memory/memory-revisions.js'
import type { MemoryStore } from '../memory/memory-store.js'
import { consecutiveRoutineEvidence, disputedRoutineFact, isRoutineRecord, routineContent,
  routineFact, routineSentence, routineStatements, routineValidity, ROUTINE_ORIGIN } from '../memory/routine-facts.js'
import { agentStableId } from './agent-identity-service.js'

export type RoutineScope = { roomId: string; project?: string; user: boolean }
export type RoutineObservation = { body: string; observedAt: string; source: Pick<MemorySourceEvidence, 'threadId' | 'turnId' | 'itemId' | 'locator'> }
const READ_LIMIT = 64 // Fewer allowlisted predicates than this, even with both scopes in view.

function recallAccess(scope: RoutineScope) {
  return { agent: { agentId: KUN_DEFAULT_AGENT_ID, conversationId: scope.roomId, routine: true as const }, project: scope.project }
}

export async function readRoutineRecords(store: MemoryStore, scope: RoutineScope, limit: number, now = Date.now()) {
  const access = recallAccess(scope)
  const records = await store.list({ ...access, limit: READ_LIMIT })
  if (records.length >= READ_LIMIT) return [] // Do not decide from an incomplete comparison set.
  const groups = new Map<string, MemoryRecord[]>()
  for (const record of records) {
    if (!record.factKey || !agentMemoryVisible(record, access) || !isRoutineRecord(record) || record.scope !== 'user' || memoryLifecycleState(record, now) !== 'active' ||
      (!record.agentContext?.codeProject && !scope.user) || !validRoutineValue(record)) continue
    const group = groups.get(record.factKey) ?? []
    group.push(record)
    groups.set(record.factKey, group)
  }
  const selected = []
  for (const group of groups.values()) {
    const local = group.filter(record => record.agentContext?.codeProject)
    const relevant = local.length ? local : group
    if (relevant.length === 1 && !disputedRoutineFact(relevant[0])) selected.push(relevant[0])
  }
  return selected.sort((a, b) => Number(Boolean(b.agentContext?.codeProject)) - Number(Boolean(a.agentContext?.codeProject)) ||
    Date.parse(b.observedAt) - Date.parse(a.observedAt) || a.id.localeCompare(b.id)).slice(0, Math.min(limit, 8))
}

function supportsRoutineValue(record: MemoryRecord, source: MemorySourceEvidence) {
  if (source.kind !== 'user' || source.trust !== 'explicit-user' || !source.excerpt) return false
  const manual = source.locator === `routine-edit:${source.id}`
  const fact = manual ? routineFact(source.excerpt) : routineSentence(source.excerpt).find(entry => entry.key === record.factKey)
  return Boolean(fact && fact.key === record.factKey && fact.value === record.normalizedValue &&
    fact.scope === (record.agentContext?.codeProject ? 'project' : 'user') &&
    (manual ? source.excerpt : routineContent(fact)) === record.content)
}

function validRoutineValue(record: MemoryRecord) {
  // A manually edited body cannot turn this narrow channel into shared free text.
  return record.sources.some(source => supportsRoutineValue(record, source))
}

/** An observation either changes one scoped head atomically or doesn't change memory. */
export async function observeRoutineMemory(store: MemoryStore, scope: RoutineScope, observation: RoutineObservation,
  stillCurrent: () => Promise<boolean>): Promise<boolean> {
  const statements = routineStatements(observation.body)
  const observed = Date.parse(observation.observedAt)
  if (!statements.length || !Number.isFinite(observed) || observed > Date.now()) return false
  if (!store.createWithId || !store.isForgotten) return false
  for (const { content: excerpt, fact } of statements) {
    const project = fact.scope === 'project' ? scope.project : undefined
    if (fact.scope === 'project' ? !project : !scope.user) continue
    const id = agentStableId('routine-evidence', scope.roomId, project ?? '', observation.source.locator ?? '', fact.key)
    const source: MemorySourceEvidence = { ...observation.source, id, kind: 'user', trust: 'explicit-user', excerpt,
      contentHash: createHash('sha256').update(excerpt).digest('hex') }
    const input: MemoryCreateRequest = {
      scope: 'user', type: fact.scope === 'user' || /(?:reply|report|theme)/u.test(fact.key) ? 'preference' : 'fact',
      authority: 'reference', content: routineContent(fact), tags: ['routine'], confidence: 1, importance: .7,
      factKey: fact.key, normalizedValue: fact.value, observedAt: new Date(observed).toISOString(), sources: [source],
      ...(fact.change === 'replace' && { validFrom: new Date(observed).toISOString() }),
      provenance: { kind: 'inference', origin: ROUTINE_ORIGIN },
      agentContext: { schemaVersion: 1, agentId: KUN_DEFAULT_AGENT_ID, sourceConversationId: scope.roomId, codeProject: project,
        shared: false, sharedConversationIds: [], sharedProjectRoots: [], locked: false, originFingerprint: ROUTINE_MEMORY_PREFIX + id }
    }
    // Both surfaces use the same canonical content and forgetting scope. Also
    // honor a barrier on the original wording even if it predates this channel.
    if (await store.isForgotten(input) || await store.isForgotten({ ...input, content: excerpt })) continue
    for (let attempt = 0; attempt < 2; attempt++) {
      const records = await store.list({ ...recallAccess({ ...scope, project }), limit: READ_LIMIT })
      if (records.length >= READ_LIMIT) break
      const heads = records.filter(record => record.factKey === fact.key && record.agentContext?.codeProject === project && !record.supersededAt)
      if (heads.length > 1) break
      const head = heads[0]
      if (!await stillCurrent()) return true
      try {
        if (!head) await store.createWithId(agentStableId('mem-routine', id), input)
        else if (isRoutineRecord(head) && validRoutineValue(head) && !head.agentContext?.locked && memoryLifecycleState(head, Date.now()) === 'active') {
          const seen = [...head.sources, ...head.history.flatMap(entry => entry.snapshot.sources)].some(previous => previous.id === id)
          if (seen || observed < Date.parse(head.observedAt)) break
          const recent = [...head.sources.slice(-(MEMORY_MAX_SOURCES - 1)), source]
          const corroborated = head.normalizedValue !== fact.value && consecutiveRoutineEvidence(fact.key, fact.value, recent).count >= 2
          const unambiguous = observed > Date.parse(head.observedAt) && (fact.change !== 'statement' || corroborated)
          // An unclear disagreement first suppresses recall. Only an explicit
          // change or independent corroboration can replace the active value.
          const sources = unambiguous ? (corroborated && fact.change === 'statement'
            ? recent.filter(item => item.excerpt && routineSentence(item.excerpt).some(entry => entry.key === fact.key && entry.value === fact.value)) : [source]) : recent
          // Keep proof of the current value while withholding it from recall.
          if (!unambiguous && !sources.some(e => supportsRoutineValue(head, e))) {
            sources.splice(0, sources.length >= MEMORY_MAX_SOURCES ? 1 : 0, head.sources.find(e => supportsRoutineValue(head, e))!)
          }
          await store.update(head.id, { expectedRevision: head.revision, factKey: fact.key, observedAt: input.observedAt,
            sources, ...(unambiguous && {
              content: input.content, normalizedValue: fact.value,
              ...routineValidity(fact, excerpt, input.observedAt!, head.normalizedValue)
            }) }, {
            mutationOrigin: 'inference', agent: { agentId: KUN_DEFAULT_AGENT_ID, conversationId: scope.roomId, manage: true,
              expectedFingerprint: canonicalMemoryHash(head) }
          })
        }
        break
      } catch (error) {
        if (error instanceof MemoryForgottenError) break
        if (!(error instanceof MemoryRevisionConflictError)) throw error
        // A concurrently captured statement, edit or forget wins the old CAS.
        // Re-read rather than replaying an outdated write plan.
        if (await store.isForgotten(input)) break
      }
    }
  }
  // Even a protected or out-of-scope observation is handled by abstaining.
  return true
}
