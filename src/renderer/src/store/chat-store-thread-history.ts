import { getProvider } from '../agent/registry'
import { codexReferenceRevision } from '../history-reference/codex-reference-state'
import { formatRuntimeError } from '../lib/format-runtime-error'
import { hydrateBlockModelLabels } from './chat-store-helpers'
import { prependOlderHistoryBlocks, threadActionSharedState } from './chat-store-thread-actions-support'
import { canParkExpandedHistoryBlocks, invalidateThreadSnapshot } from './thread-snapshot-cache'
import type { ChatStoreGet, ChatStoreSet } from './chat-store-types'

export async function loadEarlierThreadHistory(set: ChatStoreSet, get: ChatStoreGet, prependToken?: symbol): Promise<boolean> {
  const state = get()
  const threadId = state.activeThreadId
  const cursor = state.threadHistoryCursor
  if (
    !threadId ||
    !cursor ||
    !state.threadHasMoreHistory ||
    state.threadHistoryLoading
  ) return false
  const historyRevision = codexReferenceRevision()
  set({ threadHistoryLoading: true })
  try {
    const detail = await getProvider().getThreadDetail(threadId, { before: cursor })
    if (get().activeThreadId !== threadId || historyRevision !== codexReferenceRevision()) return false
    const olderBlocks = hydrateBlockModelLabels(threadId, detail.blocks)
    if (
      detail.hasMoreHistory === true &&
      (!detail.historyCursor || detail.historyCursor === cursor)
    ) {
      throw new Error('thread history cursor did not advance')
    }
    set((current) => {
      if (current.activeThreadId !== threadId) return { threadHistoryLoading: false }
      return {
        blocks: prependOlderHistoryBlocks(current.blocks, olderBlocks),
        threadHistoryPrependToken: prependToken,
        threadHistoryCursor: detail.historyCursor ?? null,
        threadHasMoreHistory: detail.hasMoreHistory === true,
        threadHistoryLoading: false,
        turnDurationByUserId: {
          ...current.turnDurationByUserId,
          ...(detail.turnDurationByUserId ?? {})
        }
      }
    })
    if (!canParkExpandedHistoryBlocks(get().blocks)) {
      threadActionSharedState.expandedHistoryThreadIds.add(threadId)
    }
    // Expanded history is parked across switches up to the per-thread byte cap;
    // invalidate any stale pre-expansion snapshot now.
    invalidateThreadSnapshot(threadId)
    return true
  } catch (error) {
    if (get().activeThreadId !== threadId || historyRevision !== codexReferenceRevision()) return false
    set({
      threadHistoryLoading: false,
      error: formatRuntimeError(error)
    })
    return false
  }
}
