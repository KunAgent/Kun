import { MEMORY_MAX_SOURCES, type MemoryRecord, type MemorySourceEvidence } from '../contracts/memory.js'
import { inferPreferenceOrStack } from '../contracts/memory-patterns.js'
import { normalizeCodeProject } from '../memory/agent-memory-scope.js'
import { sameAgentFactScope } from '../memory/memory-facts.js'
import { memoryLifecycleState } from '../memory/memory-ranking.js'
import { canonicalMemoryHash } from '../memory/memory-record-normalizer.js'
import type { AgentMemoryCandidate } from './agent-memory-capture-types.js'
import type { AgentMemoryService } from './agent-memory-service.js'
import { evaluateDecisionSalvage, isProtectedDecisionMemory } from './agent-memory-salvage.js'

const temporary = /这次|本次|这一轮|本轮|临时|暂时|仅此一次|\b(?:this time|for this (?:example|run|turn)|temporarily|just once)\b/iu
const conditional = /如果|除非|分支|仅在|只在|\b(?:branch|unless|only (?:in|for)|if)\b/iu
const future = /下周|下个?月|明天|后天|计划|将于|将来|\d{4}[-年/]\d{1,2}|\b(?:next (?:week|month|year)|tomorrow|will (?:switch|move)|plan to|starting (?!now))\b/iu
const correction = /说错|记错|写错|更正|纠正|纠错|其实一直|一直用的?是|\b(?:correction|was wrong|misspoke|meant to say|always (?:used|been))\b/iu
const replacement = /改用|换用|改成|改为|切换到|迁到|迁移到|从现在起|现在(?:开始)?(?:默认)?用|以后(?:都)?用|\b(?:switch(?:ed|ing)? to|migrat(?:e|ed|ing) to|now use|from now on|instead of)\b/iu
const negative = /不要|不用|并非|不再|不是|禁止|\b(?:not|never|avoid|don't|no longer)\b/iu

/** Only map unambiguous, single-predicate statements. Do not assign keys to old records by similarity. */
export function extractAgentFact(content: string) {
  const fact = inferPreferenceOrStack(content)
  if (fact) return { factKey: fact.key.replaceAll('-', '_'), normalizedValue: fact.value }
  const text = content.normalize('NFKC').trim().toLowerCase()
  const packages = [...new Set(text.match(/\b(?:npm|pnpm|yarn|bun)\b/g) ?? [])]
  const languages = /报告|汇报|\breports?\b/u.test(text)
    ? [...new Set((text.match(/中文|汉语|英文|英语|\b(?:chinese|english)\b/gu) ?? [])
      .map((value) => /中文|汉语|chinese/u.test(value) ? 'zh' : 'en'))] : []
  if (packages.length + languages.length !== 1) return
  if (packages.length && /用|包管理|依赖|默认|改为|迁到|迁移到|更正|纠正|\b(?:use[ds]?|switch|manager|default|migrate|dependencies|instead|prefer|correction)\b/u.test(text)) {
    return { factKey: 'package_manager', normalizedValue: packages[0] }
  }
  if (languages.length && !negative.test(text) && !/并且|同时|以及|\band\b/u.test(text)) {
    return { factKey: 'report_language', normalizedValue: languages[0] }
  }
}

export function factScope(candidate: AgentMemoryCandidate) {
  const scope = candidate.captureScope
  return { agentId: candidate.participantAgentId, sourceConversationId: scope?.conversationId ?? candidate.roomId,
    sourceTaskId: scope?.taskId, sourceHandoffId: scope?.handoffId,
    codeProject: normalizeCodeProject(candidate.codeImport?.project) }
}

function sameSource(a: MemorySourceEvidence, b: MemorySourceEvidence) {
  return a.id === b.id || (a.itemId && a.itemId === b.itemId && a.threadId === b.threadId && a.turnId === b.turnId) ||
    (a.receiptId && a.receiptId === b.receiptId) || (a.locator && a.locator === b.locator)
}

export function newFactSources(current: MemorySourceEvidence[], incoming: MemorySourceEvidence[]) {
  return incoming.filter((source, index) => !current.some((old) => sameSource(source, old)) &&
    !incoming.slice(0, index).some((other) => sameSource(source, other)))
}

export async function planAgentFact(service: AgentMemoryService, candidate: AgentMemoryCandidate): Promise<AgentMemoryCandidate> {
  const { content, sources, observedAt } = candidate.candidate
  const identity = candidate.factKey || candidate.normalizedValue ? candidate : extractAgentFact(content)
  const factKey = identity?.factKey?.trim(), normalizedValue = identity?.normalizedValue?.trim()
  const scope = factScope(candidate)
  const plan = (changeKind: AgentMemoryCandidate['changeKind'], reason: string, target?: MemoryRecord): AgentMemoryCandidate => ({
    ...candidate, factKey, normalizedValue, changeKind, reason,
    action: target ? changeKind === 'supersede' ? 'supersede' : 'update' : 'create',
    targetId: target?.id, targetRevision: target?.revision, targetFingerprint: target && canonicalMemoryHash(target)
  })
  if (!candidate.captureScope?.conversationId || (candidate.codeImport && !scope.codeProject)) return plan('review', 'missing_scope')
  if (temporary.test(content)) return plan('noop', 'context_only')
  if (!factKey || !normalizedValue || factKey.length > 512 || normalizedValue.length > 4000) return plan('review', 'missing_fact_identity')
  const now = Date.now()
  const statements = sources.filter((source) => source.trust === 'explicit-user' || candidate.codeImport && source.kind === 'imported')
    .map((source) => source.excerpt || content)
  const evidence = [content, ...statements].join('\n')
  if (temporary.test(evidence)) return plan('noop', 'context_only')
  const scoped = (await service.store().list({ agent: { agentId: scope.agentId, conversationId: scope.sourceConversationId, manage: true } }))
    .filter((record) => !record.deletedAt && sameAgentFactScope(record, scope))
  const records = scoped.filter((record) => record.factKey === factKey)
  const heads = records.filter((record) => !record.supersededAt)
  if (heads.length > 1) return plan('review', 'multiple_fact_heads')
  const target = heads[0]
  if (candidate.targetId && (!target || candidate.targetId !== target.id || candidate.targetFingerprint !== canonicalMemoryHash(target))) {
    return plan('review', 'source_changed', target)
  }
  if (!Number.isFinite(Date.parse(observedAt)) || Date.parse(observedAt) > now || future.test(evidence)) return plan('review', 'future_or_unknown_time', target)
  if (conditional.test(evidence)) return plan('review', 'conditional_scope', target)
  if (negative.test(evidence)) return plan('review', 'ambiguous_negation', target)
  if (!statements.length) return plan('review', 'missing_direct_evidence', target)
  // A legacy match can veto a blind create but cannot become a writable target by inference.
  if (scoped.some((record) => !record.factKey && !record.supersededAt && extractAgentFact(record.content)?.factKey === factKey)) {
    return plan('review', 'unkeyed_comparison', target)
  }
  if (!target) return records.length ? plan('review', 'no_current_value') : plan('create', 'new_fact')
  if (memoryLifecycleState(target, now) !== 'active') return plan('review', 'inactive_fact', target)
  if (target.agentContext?.locked && target.normalizedValue !== normalizedValue) {
    const decisionProtected = (target.type === 'decision' || target.type === 'preference') &&
      evaluateDecisionSalvage({ type: target.type, content: target.content, sources: target.sources }).protected
    return plan('review', decisionProtected ? 'decision_protected' : 'user_locked', target)
  }
  if (!target.normalizedValue || target.agentContext?.shared || target.agentContext?.sharedConversationIds.length ||
    target.agentContext?.sharedProjectRoots.length) return plan('review', 'protected_scope_or_value', target)
  const prior = records.flatMap((record) => [...record.sources, ...record.history.flatMap((entry) => entry.snapshot.sources)])
  const added = newFactSources(prior, sources)
  if (target.normalizedValue === normalizedValue) {
    if (!added.length) return plan('noop', 'same_statement', target)
    if (added.length !== sources.length) return plan('review', 'previous_statement', target)
    if (target.sources.length + added.length > MEMORY_MAX_SOURCES) return plan('review', 'evidence_limit', target)
    return plan('reinforce', 'independent_evidence', target)
  }
  if (isProtectedDecisionMemory(target)) return plan('review', 'decision_protected', target)
  if (Date.parse(observedAt) < Date.parse(target.observedAt)) return plan('review', 'older_observation', target)
  if (added.length !== sources.length || !sources.length) return plan('review', 'previous_statement', target)
  const correct = statements.some((text) => correction.test(text)), replace = statements.some((text) => replacement.test(text))
  if (correct === replace) return plan('review', 'conflicting_memory', target)
  return correct ? plan('correct', 'explicit_correction', target) : plan('supersede', 'explicit_change', target)
}
