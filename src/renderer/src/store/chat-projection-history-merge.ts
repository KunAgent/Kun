import { isRemoteAnswer } from '../agent/user-input-receipt'
import { reconcileUserInput } from './user-input-resolution'
import { mergeChatBlocks } from '../agent/kun-mapper'
import { orderSourceHistoryBlocks } from '../agent/source-history-order'
import type { ChatBlock } from '../agent/types'

/**
 * Merge an older `/timeline` page in front of the current blocks.
 *
 * Server-side pinning can hoist an earlier non-tool item (e.g. a turn's
 * opening `user_message` or earlier `assistant_text`) to the front of the
 * newest page. When the older page containing that item's real position is
 * later prepended, keeping the item at its chronological slot in `older`
 * (while retaining any fresher client metadata from `current`) prevents
 * guided inputs or mid-turn replies from being reordered around it.
 *
 * Split tool pairs (`tool_call` in `older`, `tool_result` in `current`) keep
 * their existing merge-into-current behavior.
 */
export function prependOlderHistoryBlocks(
  current: readonly ChatBlock[],
  older: readonly ChatBlock[]
): ChatBlock[] {
  const currentToolIds = new Set<string>()
  const currentNonToolById = new Map<string, ChatBlock>()
  for (const block of current) {
    if (block.kind === 'tool') currentToolIds.add(block.id)
    else currentNonToolById.set(block.id, block)
  }

  const olderTools = new Map(
    older.flatMap((block) => block.kind === 'tool' ? [[block.id, block] as const] : [])
  )
  const relocatedNonToolIds = new Set<string>()
  const nextOlder: ChatBlock[] = []
  for (const block of older) {
    if (block.kind === 'tool') {
      if (!currentToolIds.has(block.id)) nextOlder.push(block)
      continue
    }
    const existing = currentNonToolById.get(block.id)
    if (existing) {
      relocatedNonToolIds.add(block.id)
      if (existing.kind === 'user_input' && block.kind === 'user_input') {
        nextOlder.push(reconcileUserInput(block, existing))
      } else if (existing.kind === 'user' && block.kind === 'user' && (
        (block.meta?.turnChangedPaths && !existing.meta?.turnChangedPaths) || (block.meta?.ultra && !existing.meta?.ultra)
      )) {
        const { turnChangedPaths, ultra } = block.meta
        nextOlder.push({ ...existing, meta: {
          ...(turnChangedPaths ? { turnChangedPaths } : {}), ...(ultra ? { ultra } : {}), ...existing.meta
        } })
      } else {
        nextOlder.push(existing)
      }
    } else {
      nextOlder.push(block)
    }
  }

  const mergedCurrent: ChatBlock[] = []
  for (const block of current) {
    if (block.kind !== 'tool') {
      if (!relocatedNonToolIds.has(block.id)) mergedCurrent.push(block)
      continue
    }
    const olderTool = olderTools.get(block.id)
    mergedCurrent.push(olderTool ? mergeChatBlocks([olderTool, block])[0]! : block)
  }

  return orderSourceHistoryBlocks([...nextOlder, ...mergedCurrent])
}

export type MergedPaginatedHistory = {
  blocks: ChatBlock[]
  threadHasMoreHistory: boolean
  threadHistoryCursor: string | null
  preservedPrefix: boolean
}

function isSyntheticOptimisticBlock(block: ChatBlock): boolean {
  if (block.kind === 'user') return block.id.startsWith('u-')
  if (block.kind === 'assistant') return block.id.startsWith('live-assistant-')
  if (block.kind === 'reasoning') return block.id.startsWith('live-reasoning-')
  return false
}

/**
 * Match a server `/timeline` pagination cursor (`TurnItem.id`) against a mapped
 * `ChatBlock`, including tool calls and results coalesced under a single display ID.
 */
export function blockMatchesHistoryCursor(block: ChatBlock, cursor: string): boolean {
  if (!cursor) return false
  if (block.id === cursor || block.sourceItemId === cursor) return true
  if (block.sourceRecords?.some((record) => record.itemId === cursor)) return true
  if (block.kind === 'tool') {
    if (block.meta?.sourceItemId === cursor) return true
    const ids = block.meta?.sourceItemIds
    if (Array.isArray(ids) && ids.includes(cursor)) return true
  }
  return false
}

function continuousWindowStart(
  page: readonly ChatBlock[],
  cursor: string | null | undefined
): number {
  if (!cursor) return 0
  return page.findIndex((block) => blockMatchesHistoryCursor(block, cursor))
}

/**
 * Reconcile a fresh newest `/timeline` page against an already-loaded
 * `current` list without discarding contiguous earlier history.
 *
 * Prefix preservation only triggers when `current` overlaps the incoming
 * page's continuous tail window (proving zero gap between the retained prefix
 * and the new tail). When there is a gap, the incoming page wins and its
 * pagination cursor is exposed so older turns stay reachable.
 */
export function mergePaginatedHistoryBlocks(input: {
  current: readonly ChatBlock[]
  currentHasMore: boolean
  currentCursor: string | null
  incoming: readonly ChatBlock[]
  incomingHasMore: boolean
  incomingCursor: string | null | undefined
}): MergedPaginatedHistory {
  const receipts = new Map(input.current.filter(isRemoteAnswer).map((block) => [block.id, block]))
  if (receipts.size) {
    input = { ...input, incoming: input.incoming.map((block) => {
      const current = receipts.get(block.id)
      return current?.kind === 'user_input' && block.kind === 'user_input'
        ? reconcileUserInput(current, block) : block
    }) }
  }
  const incomingCursor = input.incomingCursor ?? null
  if (!input.incomingHasMore || input.current.length === 0 || input.incoming.length === 0) {
    return {
      blocks: [...input.incoming],
      threadHasMoreHistory: input.incomingHasMore,
      threadHistoryCursor: incomingCursor,
      preservedPrefix: false
    }
  }

  const windowStart = continuousWindowStart(input.incoming, incomingCursor)
  if (windowStart < 0) {
    return {
      blocks: [...input.incoming],
      threadHasMoreHistory: input.incomingHasMore,
      threadHistoryCursor: incomingCursor,
      preservedPrefix: false
    }
  }
  const tailIds = new Set(input.incoming.slice(windowStart).map((block) => block.id))
  const overlapIndex = input.current.findIndex((block) => tailIds.has(block.id))
  if (overlapIndex <= 0) {
    return {
      blocks: [...input.incoming],
      threadHasMoreHistory: input.incomingHasMore,
      threadHistoryCursor: incomingCursor,
      preservedPrefix: false
    }
  }

  const incomingById = new Map(input.incoming.map((block) => [block.id, block]))
  const incomingUserTurns = new Set(
    input.incoming.flatMap((block) => block.kind === 'user' && block.turnId ? [block.turnId] : [])
  )
  const prefix = input.current.slice(0, overlapIndex).filter((block) => {
    if (incomingById.has(block.id)) return true
    if (isSyntheticOptimisticBlock(block)) {
      if (block.kind === 'user' && block.turnId && incomingUserTurns.has(block.turnId)) return false
      if (block.kind !== 'user') return false
    }
    return true
  })

  return {
    blocks: prependOlderHistoryBlocks(input.incoming, prefix),
    threadHasMoreHistory: input.currentHasMore,
    threadHistoryCursor: input.currentCursor,
    preservedPrefix: true
  }
}

/**
 * Reconcile a single turn from a possibly truncated `/timeline` page.
 *
 * When a long turn spans more than one page and `current` already holds
 * earlier durable blocks of that same turn contiguous with the persisted tail
 * window, keep those earlier blocks in place instead of wiping them on turn
 * completion. When there is a gap, surface `hasMoreHistory` / `historyCursor`
 * so the missing earlier part of the turn stays loadable.
 */
export function mergeReconciledTurnPage(input: {
  current: readonly ChatBlock[]
  persisted: readonly ChatBlock[]
  turnId: string
  userBlockId?: string | null
  hasMoreHistory?: boolean
  historyCursor?: string | null
  reconcileTurn: (
    current: ChatBlock[],
    persisted: ChatBlock[],
    turnId: string,
    userBlockId?: string | null
  ) => ChatBlock[]
}): {
  blocks: ChatBlock[]
  historyPatch: Partial<{ threadHasMoreHistory: boolean; threadHistoryCursor: string | null }>
} {
  const current = [...input.current]
  const persisted = [...input.persisted]
  if (input.hasMoreHistory !== true) {
    return {
      blocks: input.reconcileTurn(current, persisted, input.turnId, input.userBlockId),
      historyPatch: {}
    }
  }

  const belongsToTurn = (block: ChatBlock): boolean =>
    block.turnId === input.turnId || Boolean(input.userBlockId && block.id === input.userBlockId)

  const persistedTurn = persisted.filter(belongsToTurn)
  if (persistedTurn.length === 0) {
    return { blocks: current, historyPatch: {} }
  }

  const windowStart = continuousWindowStart(persisted, input.historyCursor)
  if (windowStart >= 0) {
    const tailIds = new Set(persisted.slice(windowStart).map((block) => block.id))
    const currentTurnBlocks = current.filter(belongsToTurn)
    const overlapInTurn = currentTurnBlocks.findIndex((block) => tailIds.has(block.id))

    if (overlapInTurn > 0) {
      const persistedIds = new Set(persistedTurn.map((block) => block.id))
      const preservedEarlier = currentTurnBlocks
        .slice(0, overlapInTurn)
        .filter((block) => persistedIds.has(block.id) || !isSyntheticOptimisticBlock(block))
      const mergedTurn = prependOlderHistoryBlocks(persistedTurn, preservedEarlier)
      return {
        blocks: input.reconcileTurn(current, mergedTurn, input.turnId, input.userBlockId),
        historyPatch: {}
      }
    }
  }

  const reconciled = input.reconcileTurn(current, persisted, input.turnId, input.userBlockId)
  const cursorBlock = input.historyCursor
    ? persisted.find((block) => blockMatchesHistoryCursor(block, input.historyCursor!))
    : undefined
  const turnWasTruncated = Boolean(
    input.historyCursor && (
      (cursorBlock && belongsToTurn(cursorBlock)) ||
      persisted.every(belongsToTurn) ||
      !current.some((block) => !belongsToTurn(block))
    )
  )
  return {
    blocks: reconciled,
    historyPatch: turnWasTruncated
      ? {
          threadHasMoreHistory: true,
          threadHistoryCursor: input.historyCursor ?? null
        }
      : {}
  }
}
