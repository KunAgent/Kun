import {
  MEMORY_MAX_TRACE_RANKINGS,
  MemoryRetrievalTrace,
  type MemoryRecord,
  type RetrievedMemoryRecord,
  type MemoryRetrievalMode,
  type MemoryRetrievalTrace as MemoryRetrievalTraceValue
} from '../contracts/memory.js'
import { MEMORY_RANKING_WEIGHTS, type RankedMemory } from './memory-ranking.js'
import { appendedMemoryCharacters } from './memory-context-format.js'

export const DEFAULT_MEMORY_PROMPT_CHARACTER_BUDGET = 6_000
const MIN_TRUNCATED_MEMORY_CONTENT_CHARS = 96

export type MemoryContextBudgetResult = {
  records: RetrievedMemoryRecord[]
  selectedCharacters: number
  excludedIds: string[]
  truncatedIds: string[]
}

export function applyMemoryContextBudget(
  ranked: readonly RankedMemory[],
  limit: number,
  characterBudget = DEFAULT_MEMORY_PROMPT_CHARACTER_BUDGET,
  nowMs = Date.now(),
  progressive = false
): MemoryContextBudgetResult {
  const recordLimit = Math.max(0, Math.floor(limit))
  const budget = Math.max(0, Math.floor(characterBudget))
  const records: RetrievedMemoryRecord[] = []
  const excludedIds: string[] = []
  const truncatedIds: string[] = []
  const seenContent = new Set<string>()
  let selectedCharacters = 0

  for (const candidate of ranked) {
    if (records.length >= recordLimit) break
    const duplicateKey = candidate.record.content.normalize('NFKC').trim().toLocaleLowerCase('en-US')
    if (seenContent.has(duplicateKey)) {
      excludedIds.push(candidate.record.id)
      continue
    }
    const fullCharacters = appendedMemoryCharacters(selectedCharacters, candidate.record, nowMs)
    let selectedRecord: RetrievedMemoryRecord = candidate.record
    // A long first hit should not starve the next independent reference. Reserve at most
    // 40% for it; tool reads, directives, and a lone result keep their original limits.
    const next = progressive && !records.length && recordLimit > 1 && budget >= 1800 &&
      candidate.record.content.length > 1600 && fullCharacters > budget * 0.6
      ? ranked.slice(1, 9).find(({ record }) => record.content.normalize('NFKC').trim().toLowerCase() !== duplicateKey)
      : undefined
    const reserve = next ? Math.min(Math.floor(budget * 0.4),
      appendedMemoryCharacters(1, next.record, nowMs) - 1) : 0
    const ceiling = budget - reserve
    if (fullCharacters > ceiling) {
      const content = largestContentWithinBudget(selectedCharacters, candidate.record, ceiling, nowMs)
      if (content.length < MIN_TRUNCATED_MEMORY_CONTENT_CHARS) {
        excludedIds.push(candidate.record.id)
        continue
      }
      selectedRecord = { ...candidate.record, content, previewTruncated: true }
      truncatedIds.push(candidate.record.id)
    }
    records.push(selectedRecord)
    seenContent.add(duplicateKey)
    selectedCharacters = selectedRecord === candidate.record ? fullCharacters
      : appendedMemoryCharacters(selectedCharacters, selectedRecord, nowMs)
  }
  return {
    records,
    selectedCharacters,
    excludedIds: excludedIds.slice(0, MEMORY_MAX_TRACE_RANKINGS),
    truncatedIds: truncatedIds.slice(0, MEMORY_MAX_TRACE_RANKINGS)
  }
}

export function createMemoryRetrievalTrace(input: {
  timestamp: string
  mode: MemoryRetrievalMode
  queryTokenCount: number
  queryTokensTruncated: boolean
  candidateCount: number
  filtered: MemoryRetrievalTraceValue['filtered']
  ranked: readonly RankedMemory[]
  selected: MemoryContextBudgetResult
  recordLimit: number
  promptCharacterBudget: number
}): MemoryRetrievalTraceValue {
  const selectedIds = input.selected.records.map((record) => record.id)
  const selectedSet = new Set(selectedIds)
  return MemoryRetrievalTrace.parse({
    timestamp: input.timestamp,
    mode: input.mode,
    queryTokenCount: input.queryTokenCount,
    queryTokensTruncated: input.queryTokensTruncated,
    candidateCount: input.candidateCount,
    filtered: input.filtered,
    rankings: input.ranked.slice(0, MEMORY_MAX_TRACE_RANKINGS).map((candidate) => ({
      memoryId: candidate.record.id,
      revision: candidate.record.revision,
      channel: candidate.channel,
      features: candidate.features,
      selected: selectedSet.has(candidate.record.id)
    })),
    selectedIds,
    excludedByPromptBudget: input.selected.excludedIds,
    truncatedIds: input.selected.truncatedIds,
    selectedCharacters: input.selected.selectedCharacters,
    recordLimit: input.recordLimit,
    promptCharacterBudget: input.promptCharacterBudget,
    rankingWeights: MEMORY_RANKING_WEIGHTS
  })
}

function largestContentWithinBudget(
  selectedCharacters: number,
  candidate: MemoryRecord,
  budget: number,
  nowMs: number
): string {
  let low = 0
  let high = candidate.content.length
  while (low < high) {
    const middle = Math.ceil((low + high) / 2)
    const content = candidate.content.slice(0, middle).trimEnd()
    const length = appendedMemoryCharacters(selectedCharacters, { ...candidate, content, previewTruncated: true }, nowMs)
    if (length <= budget) low = middle
    else high = middle - 1
  }
  if (low && /[\uD800-\uDBFF]/u.test(candidate.content[low - 1])) low--
  return candidate.content.slice(0, low).trimEnd()
}
