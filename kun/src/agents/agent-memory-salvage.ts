import type { MemoryRecord } from '../contracts/memory.js'

type DecisionSalvageSource = {
  trust?: string
  excerpt?: string
}

type DecisionSalvageCandidate = {
  type: MemoryRecord['type']
  content: string
  sources: readonly DecisionSalvageSource[]
}

/**
 * Deterministic rules matching explicit owner decisions and standing rules
 * (Chinese & English) so durable user preferences are never silently overwritten
 * or dropped during background consolidation.
 */
const EXPLICIT_DECISION_PATTERNS: readonly RegExp[] = [
  /(?:以后都|今后都|以后统一|默认都用|记住[：:]|请记住|别忘了|不要再|永远不要|禁止使用|必须使用|决定采用|拍板|最终决定|一律用)/u,
  /\b(?:owner\s+decided|approved\s+by|always\s+use|never\s+use|do\s+not\s+use|from\s+now\s+on|standing\s+rule|hard\s+rule|we\s+decided\s+to|prefer\s+.{1,60}\s+over)\b/i
]

export type DecisionSalvageCheck = {
  protected: boolean
  reason?: 'explicit_user_decision'
}

export function matchesExplicitDecisionText(text: string): boolean {
  const normalized = text.trim()
  if (!normalized) return false
  return EXPLICIT_DECISION_PATTERNS.some((pattern) => pattern.test(normalized))
}

/**
 * Checks whether an extracted candidate captures an explicit owner decision or
 * standing preference grounded in explicit-user evidence.
 */
export function evaluateDecisionSalvage(
  candidate: DecisionSalvageCandidate
): DecisionSalvageCheck {
  const hasExplicitUserSource = candidate.sources.some((source) => source.trust === 'explicit-user')
  if (!hasExplicitUserSource) return { protected: false }
  if ((candidate.type === 'decision' || candidate.type === 'preference') &&
    (matchesExplicitDecisionText(candidate.content) ||
      candidate.sources.some((source) => source.trust === 'explicit-user' && matchesExplicitDecisionText(source.excerpt ?? '')))) {
    return { protected: true, reason: 'explicit_user_decision' }
  }
  return { protected: false }
}

/** True when an existing memory holds a protected user decision that must require review before replacement. */
export function isProtectedDecisionMemory(record: MemoryRecord | null | undefined): boolean {
  if (!record) return false
  if (record.agentContext?.locked) return true
  if (record.type !== 'decision' && record.type !== 'preference') return false
  return evaluateDecisionSalvage({
    type: record.type,
    content: record.content,
    sources: record.sources
  }).protected
}
