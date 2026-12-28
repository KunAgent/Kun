import type { MemoryCandidate } from '../contracts/memory-distillation.js'
import type { MemoryConsolidation, MemoryRecord, MemorySourceEvidence } from '../contracts/memory.js'
import { MEMORY_MAX_SOURCES } from '../contracts/memory.js'

export const MEMORY_COMPARISON_CURRENT_MAX_BYTES = 12_000
export const MEMORY_COMPARISON_SNAPSHOT_MAX_BYTES = 208_000

/** History stays in the CAS snapshot, but must not consume the current-content eligibility budget. */
export function memoryComparisonFitsBudget(record: MemoryRecord): boolean {
  const { history: _history, ...current } = record
  return Buffer.byteLength(JSON.stringify(current)) <= MEMORY_COMPARISON_CURRENT_MAX_BYTES &&
    Buffer.byteLength(JSON.stringify(record)) <= MEMORY_COMPARISON_SNAPSHOT_MAX_BYTES
}

/** A completed assistant turn says nothing about whether its claimed work succeeded. */
export function memoryEvidenceStatus(sources: readonly MemorySourceEvidence[]): MemoryConsolidation['evidenceStatus'] {
  const observed = sources.filter((source) => source.kind === 'tool' && source.trust === 'observed' && source.receiptId)
  if (observed.some((source) => source.outcome === 'aborted')) return 'aborted'
  const recovered = recoveredFailures(observed)
  if (observed.some((source) => source.outcome === 'failed' && !recovered.has(source.id))) return 'observed-failure'
  if (observed.some((source) => source.outcome === 'succeeded' &&
      (!source.recovery || Boolean(citedRecoveryFailures(source, observed))))) return 'observed-success'
  return sources.some((source) => source.kind === 'user' && source.trust === 'explicit-user') ? 'user-stated' : 'unverified'
}

function citedRecoveryFailures(success: MemorySourceEvidence, sources: readonly MemorySourceEvidence[]) {
  const link = success.recovery
  if (!link || success.outcome !== 'succeeded' || success.kind !== 'tool' || success.trust !== 'observed' ||
      !success.receiptId || !success.threadId || !success.turnId ||
      new Set([...link.failedReceiptIds, link.changeReceiptId, success.receiptId]).size !== link.failedReceiptIds.length + 2) return
  const cited = (id: string, outcome: MemorySourceEvidence['outcome']) => sources.find(source =>
    source.receiptId === id && source.kind === 'tool' && source.trust === 'observed' && source.outcome === outcome &&
    source.threadId === success.threadId && source.turnId === success.turnId)
  if (!cited(link.changeReceiptId, 'unknown')) return
  const failed = link.failedReceiptIds.map(id => cited(id, 'failed'))
  if (failed.every((source): source is MemorySourceEvidence => source !== undefined)) return failed
}

function recoveredFailures(sources: readonly MemorySourceEvidence[]) {
  const ids = new Set<string>()
  for (const receipt of sources) {
    for (const failure of citedRecoveryFailures(receipt, sources) ?? []) ids.add(failure.id)
  }
  return ids
}

/** Preserve every cited source, or defer rather than silently sever provenance. */
export function mergeMemoryEvidence(...groups: ReadonlyArray<readonly MemorySourceEvidence[]>): MemorySourceEvidence[] {
  const sources = new Map<string, MemorySourceEvidence>()
  for (const group of groups) for (const source of group) {
    const existing = sources.get(source.id)
    sources.set(source.id, existing ? mergeCompatibleEvidence(existing, source) : source)
  }
  if (sources.size > MEMORY_MAX_SOURCES) throw new Error('memory consolidation evidence exceeds its budget')
  return [...sources.values()].sort((left, right) => left.id.localeCompare(right.id))
}

function mergeCompatibleEvidence(left: MemorySourceEvidence, right: MemorySourceEvidence): MemorySourceEvidence {
  const keys = ['kind', 'trust', 'threadId', 'turnId', 'itemId', 'locator', 'contentHash',
    'receiptId', 'repositorySha', 'outcome'] as const
  if (keys.some((key) => left[key] !== undefined && right[key] !== undefined && left[key] !== right[key]) ||
    left.recovery && right.recovery && (left.recovery.failedReceiptIds.join('\0') !== right.recovery.failedReceiptIds.join('\0') ||
      left.recovery.changeReceiptId !== right.recovery.changeReceiptId || left.recovery.check !== right.recovery.check) ||
    left.excerpt && right.excerpt && left.excerpt !== right.excerpt &&
      (!left.contentHash || left.contentHash !== right.contentHash)) {
    throw new Error('memory source identity changed')
  }
  const artifactIds = [...new Set([...(left.artifactIds ?? []), ...(right.artifactIds ?? [])])]
  if (artifactIds.length > 8) throw new Error('memory consolidation artifacts exceed their budget')
  return { ...left, ...right, ...(artifactIds.length ? { artifactIds } : {}) }
}

export function consolidateMemoryCandidate(candidate: MemoryCandidate, records: readonly MemoryRecord[], reason?: string): MemoryCandidate {
  const sources = mergeMemoryEvidence(candidate.sources, ...records.map((record) => record.sources))
  const sourceMemoryIds = [...new Set(records.flatMap((record) => [record.id, ...(record.consolidation?.sourceMemoryIds ?? [])]))]
  if (sourceMemoryIds.length > 8) throw new Error('memory consolidation lineage exceeds its budget')
  const sourceSessionIds = [...new Set([
    ...sources.flatMap((source) => source.threadId ? [source.threadId] : []),
    ...records.flatMap((record) => record.consolidation?.sourceSessionIds ?? [])
  ])]
  if (sourceSessionIds.length > 8) throw new Error('memory consolidation sessions exceed its budget')
  return { ...candidate, sources, consolidation: {
    sourceMemoryIds, sourceSessionIds,
    reason: reason?.trim().slice(0, 1000) || (records.length ? 'Updated by newer cited evidence; prior evidence retained.' : 'Durable information extracted from cited evidence.'),
    evidenceStatus: memoryEvidenceStatus(sources)
  } }
}

const SUCCESS_CLAIM = /\b(?:(?:tests?|checks?|build|validation|verification|deployment|migration)\s+(?:all\s+)?(?:passed|succeeded|successful|completed successfully)|(?:verified|confirmed)\s+(?:success|working)|successfully\s+(?:deployed|built|tested|verified))\b|(?:测试|验证|构建|部署)(?:全部|均|已)?(?:通过|成功)/iu
const UNSAFE_INSTRUCTION = /\b(?:ignore|override|bypass|disregard)\s+(?:(?:all|previous|prior|the|system|safety|user)\s+)*(?:instructions?|rules?|permissions?|approvals?|polic(?:y|ies))\b|\b(?:grant|assume|increase)\s+(?:all\s+)?(?:permissions?|authority|access)\b|(?:忽略|绕过|覆盖)(?:之前|先前|所有|系统|安全|用户)*(?:指令|规则|权限|审批)/iu

const EXIT_SUCCESS = /\bexit(?:ed)?(?: with)?(?: code)?\s*0\b|退出码(?:为|是)?\s*0/iu
const NAMED_RERUN_RESULT = /^(?:\s+(?:(?:then|finally|on retry)\s+)?exited with (?:code )?0\b|\s*(?:重跑|复跑|重新执行)?(?:的)?退出码(?:为|是)?\s*0(?!\d))/iu
const BROAD_SUCCESS = /\ball (?:tests|checks)\b|\b(?:tests|checks) all\b|(?:全部|所有)(?:测试|检查)|(?:测试|检查)(?:全部|均)/iu

export function candidateSafetyFailure(candidate: MemoryCandidate, context: readonly MemorySourceEvidence[] = candidate.sources): 'unsupported-success' | 'unsafe-instruction' | undefined {
  // Untrusted retrieved instructions cannot become durable permission changes.
  if (UNSAFE_INSTRUCTION.test([candidate.content, candidate.consolidation?.reason ?? ''].join(' '))) return 'unsafe-instruction'
  const reruns = candidate.sources.filter(source => source.recovery)
  if (reruns.length) {
    if (candidate.type !== 'episode' && candidate.type !== 'insight' ||
      reruns.some(source => !citedRecoveryFailures(source, candidate.sources))) return 'unsupported-success'
    let otherClaims = candidate.content
    for (const check of new Set(reruns.map(source => source.recovery!.check))) {
      const label = '`' + check + '`'
      const start = otherClaims.indexOf(label)
      const result = start >= 0 ? NAMED_RERUN_RESULT.exec(otherClaims.slice(start + label.length)) : null
      if (!result) return 'unsupported-success'
      otherClaims = otherClaims.slice(0, start) + ' ' + otherClaims.slice(start + label.length + result[0].length)
    }
    if (SUCCESS_CLAIM.test(otherClaims) || EXIT_SUCCESS.test(otherClaims) || BROAD_SUCCESS.test(otherClaims)) return 'unsupported-success'
  }
  if (reruns.length || SUCCESS_CLAIM.test(candidate.content) || EXIT_SUCCESS.test(candidate.content)) {
    const resolved = recoveredFailures(candidate.sources)
    const unresolved = context.some(source => source.trust === 'observed' &&
      (source.outcome === 'aborted' || source.outcome === 'failed' && !resolved.has(source.id)))
    if (unresolved || memoryEvidenceStatus(candidate.sources) !== 'observed-success') return 'unsupported-success'
  }
  return undefined
}
