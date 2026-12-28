import type { ContextWindowTurnItem, TurnItem } from '../contracts/items.js'
import {
  applyModelContextBaseline,
  squashModelContextHistory
} from './model-context-squash.js'

/**
 * Project the model-facing history after the latest durable cut, whichever
 * kind came last: a summary compaction with replaced tokens or a committed
 * context-window boundary. Everything before the latest cut is excluded from
 * the next request; tool-call/tool-result pairing repair runs downstream on
 * the returned tail, and steering or user input appended after a window
 * boundary stays because the tail is positional, not semantic.
 */
export function effectiveHistoryAfterLatestCompaction(items: readonly TurnItem[]): TurnItem[] {
  return projectHistoryAfterCut(items).history
}

/** Return the actual cut alongside its tail: summary projections can filter
 * markers, so the original boundary cannot be inferred from the tail length. */
export function projectHistoryAfterCut(items: readonly TurnItem[]): {
  history: TurnItem[]; window?: ContextWindowTurnItem
} {
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index]
    // A summary compaction keeps its marker in model history (the model reads
    // the summary); a window boundary contributes no text and is excluded.
    if (item.kind === 'compaction' && item.replacedTokens > 0) {
      return { history: items.slice(index) }
    }
    if (item.kind === 'context_window') {
      // A manual-summary boundary is registered AFTER the summary rewrite, so
      // the summary marker and retained tail precede it in canonical order.
      // The boundary cuts pre-summary history; the summary itself is the new
      // window's initialization and must stay model-visible.
      if (item.reason === 'manual-summary') {
        for (let summaryIndex = index - 1; summaryIndex >= 0; summaryIndex -= 1) {
          const candidate = items[summaryIndex]
          if (candidate?.kind === 'compaction' && candidate.replacedTokens > 0) {
            return { history: items.slice(summaryIndex).filter(entry => entry.kind !== 'context_window') }
          }
        }
      }
      return { history: items.slice(index + 1), window: item }
    }
  }
  return { history: [...items] }
}

/**
 * Replace historical `model_context` deltas that precede the new summary
 * with one canonical baseline. The active turn's capsules (after the
 * summary position) keep their exact bytes for crash/resume replay.
 */
export function insertCompactionIntoVisibleHistory(input: {
  visibleItems: readonly TurnItem[]
  compactedItems: readonly TurnItem[]
  summaryItem: TurnItem
  threadId?: string
  activeTurnId?: string
  nowIso?: () => string
}): TurnItem[] {
  const summaryIndex = input.compactedItems.findIndex((item) => item.id === input.summaryItem.id)
  if (summaryIndex < 0) {
    return replaceOrAppendItem(input.visibleItems, input.summaryItem)
  }

  // Internal model records (goal context and interruption checkpoints) are
  // durable model history. `ContextCompactor` intentionally positions them
  // immediately after the new summary, but the public transcript insertion
  // path otherwise preserves folded items before that summary. Do not let
  // internal records choose the insertion point: doing so would leave folded
  // visible items after the summary and replay them again. Keep visibleItems
  // first so historical `model_context` deltas precede active-turn capsules
  // when squashing and interruption notes retain only the newest checkpoint.
  let internalRecords = uniqueInternalRecords([
    ...input.visibleItems,
    ...input.compactedItems
  ])
  if (input.threadId && input.nowIso) {
    const squash = squashModelContextHistory({
      threadId: input.threadId,
      turnId: input.summaryItem.turnId,
      history: internalRecords,
      ...(input.activeTurnId ? { activeTurnId: input.activeTurnId } : {}),
      nowIso: input.nowIso
    })
    internalRecords = applyModelContextBaseline(internalRecords, squash)
  }
  const tailIds = new Set(
    input.compactedItems
      .slice(summaryIndex + 1)
      .filter((item) => !isInternalRecord(item))
      .map((item) => item.id)
  )
  // A new canonical summary replaces every earlier visible compaction
  // marker in the active window; keeping them nested the transcript and
  // re-fed previous summaries into the next compaction.
  const foldedSummaryIds = new Set<string>()
  for (const item of input.visibleItems) {
    if (item.kind === 'compaction' && item.replacedTokens > 0 && item.id !== input.summaryItem.id) {
      foldedSummaryIds.add(item.id)
    }
  }
  const withoutSummary = input.visibleItems.filter(
    (item) => item.id !== input.summaryItem.id && !isInternalRecord(item) && !foldedSummaryIds.has(item.id)
  )
  if (tailIds.size === 0) return [...withoutSummary, input.summaryItem, ...internalRecords]

  // Active-turn compaction can lift the active user instruction ahead of
  // folded earlier batches of the same turn. Partition around the LAST folded
  // item so lifted tail items move after the summary instead of pulling folded
  // items back into the post-compaction tail.
  let lastFoldedIndex = -1
  for (let index = withoutSummary.length - 1; index >= 0; index -= 1) {
    if (!tailIds.has(withoutSummary[index]!.id)) {
      lastFoldedIndex = index
      break
    }
  }
  if (lastFoldedIndex < 0) {
    return [input.summaryItem, ...internalRecords, ...withoutSummary]
  }
  const foldedHead: TurnItem[] = []
  const liftedItems: TurnItem[] = []
  for (let index = 0; index <= lastFoldedIndex; index += 1) {
    const item = withoutSummary[index]!
    if (tailIds.has(item.id)) liftedItems.push(item)
    else foldedHead.push(item)
  }
  const contiguousTail = withoutSummary.slice(lastFoldedIndex + 1)
  return [
    ...foldedHead,
    input.summaryItem,
    ...internalRecords,
    ...liftedItems,
    ...contiguousTail
  ]
}

function isInternalRecord(item: TurnItem): boolean {
  return item.kind === 'goal_context' || item.kind === 'model_context' ||
    item.kind === 'runtime_context_source' || item.kind === 'interruption_note'
}

function uniqueInternalRecords(items: readonly TurnItem[]): TurnItem[] {
  const seen = new Set<string>()
  const contexts: TurnItem[] = []
  let latestInterruptionIndex = -1
  for (const item of items) {
    if (!isInternalRecord(item) || seen.has(item.id)) continue
    seen.add(item.id)
    if (item.kind === 'interruption_note') {
      latestInterruptionIndex = contexts.length
    }
    contexts.push(item)
  }
  if (latestInterruptionIndex < 0) return contexts
  return contexts.filter(
    (item, index) => item.kind !== 'interruption_note' || index === latestInterruptionIndex
  )
}

function replaceOrAppendItem(items: readonly TurnItem[], item: TurnItem): TurnItem[] {
  const index = items.findIndex((existing) => existing.id === item.id)
  if (index < 0) return [...items, item]
  return items.map((existing) => (existing.id === item.id ? item : existing))
}

/**
 * Restore compaction markers to their chronological position for a
 * renderer-facing turn bucket.
 *
 * The canonical session layout intentionally inserts a compaction summary
 * before the retained model-history tail. The UI mirror must not reuse that
 * model-facing order or force the marker to the end of the turn: either choice
 * can put work performed after compaction above the marker. Only compaction
 * items move here; every other item keeps its established relative order.
 */
export function placeCompactionsChronologically(items: readonly TurnItem[]): TurnItem[] {
  const indexed = items.map((item, sourceIndex) => ({ item, sourceIndex }))
  const compactions = indexed.filter(({ item }) => isVisibleCompaction(item))
  if (compactions.length === 0) return [...items]

  const timeline = indexed.filter(({ item }) => !isVisibleCompaction(item))
  const turnOwnerItemIds = new Map<string, string>()
  for (const { item } of indexed) {
    if (item.kind === 'user_message' && !turnOwnerItemIds.has(item.turnId)) {
      turnOwnerItemIds.set(item.turnId, item.id)
    }
  }
  compactions.sort(compareTimelineEntries)

  for (const compaction of compactions) {
    const insertIndex = timeline.findIndex((candidate) =>
      timelineEntryFollowsCompaction(
        candidate,
        compaction,
        turnOwnerItemIds.get(compaction.item.turnId)
      )
    )
    timeline.splice(insertIndex < 0 ? timeline.length : insertIndex, 0, compaction)
  }
  return timeline.map(({ item }) => item)
}

type TimelineEntry = {
  item: TurnItem
  sourceIndex: number
}

function timelineTimestamp(value: string): number | null {
  const timestamp = Date.parse(value)
  return Number.isFinite(timestamp) ? timestamp : null
}

function compareTimelineEntries(left: TimelineEntry, right: TimelineEntry): number {
  const leftTimestamp = timelineTimestamp(left.item.createdAt)
  const rightTimestamp = timelineTimestamp(right.item.createdAt)
  if (leftTimestamp !== null && rightTimestamp !== null && leftTimestamp !== rightTimestamp) {
    return leftTimestamp - rightTimestamp
  }
  return left.sourceIndex - right.sourceIndex
}

function timelineEntryFollowsCompaction(
  candidate: TimelineEntry,
  compaction: TimelineEntry,
  turnOwnerItemId: string | undefined
): boolean {
  const candidateTimestamp = timelineTimestamp(candidate.item.createdAt)
  const compactionTimestamp = timelineTimestamp(compaction.item.createdAt)
  if (
    candidateTimestamp !== null &&
    compactionTimestamp !== null &&
    candidateTimestamp !== compactionTimestamp
  ) {
    return candidateTimestamp > compactionTimestamp
  }

  // The model-facing insertion can place the summary immediately before the
  // retained user message. At an equal/invalid timestamp, keep that turn owner
  // before the UI marker and use stable source order for every other item.
  if (
    candidate.item.kind === 'user_message' &&
    candidate.item.id === turnOwnerItemId
  ) {
    return false
  }
  return candidate.sourceIndex > compaction.sourceIndex
}

function isVisibleCompaction(item: TurnItem): boolean {
  return item.kind === 'compaction' && item.replacedTokens > 0
}
