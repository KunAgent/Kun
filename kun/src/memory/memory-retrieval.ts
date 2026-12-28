import { compareShadow, shadowTopics } from './memory-shadow.js'
import { conceptRelevance, queryConcepts } from './memory-concepts.js'
import { factGroup, recordFact } from './memory-fact-identity.js'
import type { AgentMemoryAccess } from './agent-memory-scope.js'
import type { MemoryCapabilityConfig } from '../contracts/capabilities.js'
import {
  MEMORY_MAX_TRACE_RANKINGS,
  type MemoryAuthority,
  type MemoryRecord,
  type MemoryRetrievalMode,
  type MemoryRetrievalTrace,
  type MemoryScope,
  type MemoryType
} from '../contracts/memory.js'
import {
  compareRankedMemories,
  hasHistoricalPositiveMemoryRelevance,
  hasPositiveMemoryRelevance,
  memoryInScope,
  memoryLifecycleState,
  rankMemory,
  type RankedMemory,
  type MemoryRelevanceMode
} from './memory-ranking.js'
import {
  MEMORY_MAX_QUERY_SEARCH_TOKENS,
  memorySearchTokens,
  type MemorySearchTokenResult
} from './memory-search-tokens.js'
import {
  applyMemoryContextBudget,
  createMemoryRetrievalTrace,
  DEFAULT_MEMORY_PROMPT_CHARACTER_BUDGET
} from './memory-retrieval-trace.js'

export const DEFAULT_MEMORY_RETRIEVAL_CANDIDATE_LIMIT = 64

export type AssessmentWeight = (id: string, revision: number) => number

export type MemoryRetrieveRequest = {
  agent?: AgentMemoryAccess
  query: string
  workspace?: string
  project?: string
  projectIdentity?: string
  limit: number
  promptCharacterBudget?: number
  policy?: MemoryCapabilityConfig
  /** 'tool' lookups keep directives visible and must not overwrite injection diagnostics. */
  purpose?: 'injection' | 'tool' | 'preview'
  filter?: {
    scope?: MemoryScope
    type?: MemoryType
    authority?: MemoryAuthority
  }
}

export type MemoryRetrievalResult = {
  records: MemoryRecord[]
  trace: MemoryRetrievalTrace
}

export function retrieveMemoryRecords(input: {
  records: readonly MemoryRecord[]
  shadowLane?: { records: readonly MemoryRecord[]; elapsedMs: number }
  assessmentWeight?: AssessmentWeight
  request: MemoryRetrieveRequest
  policy: MemoryCapabilityConfig
  mode: MemoryRetrievalMode
  nowIso: string
  minConfidence?: number
  queryTokens?: MemorySearchTokenResult
  lexicalScores?: ReadonlyMap<string, number>
  channels?: ReadonlyMap<string, RankedMemory['channel']>
  preFiltered?: { scope: number; lifecycle: number }
  relevanceMode?: MemoryRelevanceMode
}): MemoryRetrievalResult {
  const queryTokens = input.queryTokens ?? memorySearchTokens(
    input.request.query,
    MEMORY_MAX_QUERY_SEARCH_TOKENS
  )
  const nowMs = Date.parse(input.nowIso)
  const allowedScopes = input.policy.scopes
  const scoped = input.records.filter((record) => memoryInScope(record, input.request, allowedScopes))
  const lifecycleEligible = scoped.filter((record) =>
    memoryLifecycleState(record, nowMs) === 'active' && record.confidence >= (input.minConfidence ?? 0)
  )
  const supersededIds = new Set(lifecycleEligible.flatMap((record) => record.supersedes ? [record.supersedes] : []))
  const lifecycleActive = lifecycleEligible.filter((record) => !supersededIds.has(record.id))
  // Directives are injected through their own authoritative channel every turn;
  // they must never double as untrusted reference evidence in the memory block.
  const purposeEligible = input.request.purpose === 'tool'
    ? lifecycleActive
    : lifecycleActive.filter((record) => record.authority !== 'directive')
  const requested = requestFilterEligible(purposeEligible, input.request.filter)
  const concepts = input.relevanceMode ? [] : queryConcepts(input.request.query)
  const ranked = requested
    .map((record) => rankMemory({
      record,
      concepts,
      query: input.request.query,
      queryTokens: queryTokens.tokens,
      nowMs,
      lexicalOverride: input.lexicalScores?.get(record.id),
      channel: input.channels?.get(record.id) ?? (input.mode === 'sqlite-fts5' ? 'fts5' : 'filesystem')
    }))
  const relevancePredicate = input.relevanceMode === 'historical-v1'
    ? hasHistoricalPositiveMemoryRelevance
    : (candidate: RankedMemory) => hasPositiveMemoryRelevance(candidate, input.request.query, !concepts.length)
  const matches = ranked.filter(relevancePredicate)
  // Opt-in, revision-specific tie adjustment only after the relevance gate.
  if (input.policy.feedback?.enabled && input.assessmentWeight && input.request.purpose !== 'tool' &&
      !input.request.agent && !input.relevanceMode) {
    for (const { record, features } of matches) {
      const delta = input.assessmentWeight(record.id, record.revision)
      if (delta) features.finalScore = Math.min(1, Math.max(0, features.finalScore + delta))
    }
  }
  matches.sort(compareRankedMemories)
  // A search tool is also a way to inspect conflicting IDs. Never guess which claim
  // is true, and never mutate the source records to resolve a ranking ambiguity.
  const resolution = input.request.purpose === 'tool' || input.relevanceMode
    ? { relevant: matches, conflicting: 0, duplicate: 0 }
    : resolveFactMatches(matches, purposeEligible)
  const { relevant, conflicting, duplicate } = resolution
  const requestedLimit = Math.max(0, Math.floor(input.request.limit))
  const recordLimit = input.policy.enabled
    ? Math.min(requestedLimit, input.policy.maxInjectedRecords, MEMORY_MAX_TRACE_RANKINGS)
    : 0
  const promptCharacterBudget = Math.max(
    0,
    Math.floor(input.request.promptCharacterBudget ?? DEFAULT_MEMORY_PROMPT_CHARACTER_BUDGET)
  )
  const progressive = input.request.purpose !== 'tool' && !input.relevanceMode
  const selected = applyMemoryContextBudget(relevant, recordLimit, promptCharacterBudget, nowMs, progressive)
  const filtered = {
    scope: (input.preFiltered?.scope ?? 0) + input.records.length - scoped.length,
    lifecycle: (input.preFiltered?.lifecycle ?? 0) + scoped.length - requested.length,
    irrelevant: ranked.length - matches.length,
    ...(conflicting ? { conflicting } : {}),
    ...(duplicate ? { duplicate } : {})
  }
  const trace = createMemoryRetrievalTrace({
      timestamp: input.nowIso,
      mode: input.mode,
      queryTokenCount: queryTokens.tokens.length,
      queryTokensTruncated: queryTokens.truncated,
      candidateCount: requested.length,
      filtered,
      ranked: relevant,
      selected,
      recordLimit,
      promptCharacterBudget
    })
  if (progressive && !input.request.agent && input.request.purpose !== 'preview' && recordLimit && promptCharacterBudget) {
    const started = performance.now() - (input.shadowLane?.elapsedMs ?? 0)
    const topics = shadowTopics(input.request.query)
    let extra: RankedMemory[] = []
    if (topics.length) {
      // Fallback already has the complete in-scope corpus. Never feed the extra
      // candidates back into baseline resolution, trace rankings or feedback.
      const active = input.shadowLane ? filterActiveMemories(input.shadowLane.records.filter(record =>
        memoryInScope(record, input.request, allowedScopes) && record.confidence >= (input.minConfidence ?? 0)
      ), nowMs).filter(record => record.authority === 'reference') : purposeEligible
      const live = new Set(relevant.map(item => item.record.id))
      const groups = new Set(relevant.map(item => factGroup(item.record)).filter(Boolean))
      for (const record of requestFilterEligible(active, input.request.filter)) {
        if (live.has(record.id) || groups.has(factGroup(record)) || !conceptRelevance(topics, record.content)) continue
        extra.push(rankMemory({ record, query: input.request.query, queryTokens: queryTokens.tokens, concepts: topics, nowMs }))
        if (extra.length === 16) break
      }
      extra = resolveFactMatches(extra, active).relevant
    }
    const shadow = compareShadow(input.request.query, relevant, selected, recordLimit, promptCharacterBudget, nowMs, extra, started)
    if (shadow) trace.shadow = shadow
  }
  return { records: selected.records, trace }
}

/**
 * Lifecycle + supersede visibility shared by retrieval and the model-facing
 * memory_list tool so both hide disabled/superseded/expired/future records.
 */
export function filterActiveMemories(
  records: readonly MemoryRecord[],
  nowMs: number
): MemoryRecord[] {
  const eligible = records.filter((record) => memoryLifecycleState(record, nowMs) === 'active')
  const supersededIds = new Set(eligible.flatMap((record) => record.supersedes ? [record.supersedes] : []))
  return eligible.filter((record) => !supersededIds.has(record.id))
}

function requestFilterEligible(
  records: readonly MemoryRecord[],
  filter: MemoryRetrieveRequest['filter']
): MemoryRecord[] {
  if (!filter) return [...records]
  return records.filter((record) =>
    (filter.scope === undefined || record.scope === filter.scope) &&
    (filter.type === undefined || record.type === filter.type) &&
    (filter.authority === undefined || record.authority === filter.authority)
  )
}

function resolveFactMatches(matches: RankedMemory[], active: readonly MemoryRecord[]) {
  const relevant: RankedMemory[] = []
  const groups = new Map<string, Set<string>>()
  const seen = new Set<string>()
  let conflicting = 0, duplicate = 0
  for (const match of matches) {
    const group = factGroup(match.record)
    if (group) groups.set(group, new Set())
  }
  if (!groups.size) return { relevant: matches, conflicting, duplicate }
  // A conflicting value may have zero lexical overlap with the query.
  for (const record of active) {
    const fact = recordFact(record)
    if (fact) groups.get(factGroup(record, fact)!)?.add(fact.value)
  }
  for (const match of matches) {
    const group = factGroup(match.record)
    if (group) {
      if (groups.get(group)!.size > 1) { conflicting++; continue }
      if (seen.has(group)) { duplicate++; continue }
      seen.add(group)
    }
    relevant.push(match)
  }
  return { relevant, conflicting, duplicate }
}
