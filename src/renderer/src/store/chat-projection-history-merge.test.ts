import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { chatBlockFromItem, mergeChatBlocks } from '../agent/kun-mapper'
import type { CoreTurnItemJson } from '../agent/kun-contract'
import type { ChatBlock, NormalizedThread, ThreadDetail } from '../agent/types'
import { groupTurns } from '../components/chat/message-timeline-turns'
import {
  mergePaginatedHistoryBlocks,
  mergeReconciledTurnPage,
  prependOlderHistoryBlocks
} from './chat-projection-history-merge'
import { reconcileSnapshotTurn } from './chat-projection-reducer-support'
import { threadSnapshotNeedsRefresh, THREAD_SNAPSHOT_FRESH_MS } from './thread-snapshot-refresh'
import { createInitialChatStoreState } from './chat-store-initial-state'
import { cacheThreadSnapshot, clearThreadSnapshotCache, type ThreadSnapshot } from './thread-snapshot-cache'
import type { ChatState, ChatStoreGet, ChatStoreSet } from './chat-store-types'

const registry = vi.hoisted(() => ({ getProvider: vi.fn() }))
vi.mock('../agent/registry', () => ({ getProvider: registry.getProvider }))
import { createThreadActions } from './chat-store-thread-actions'
import { reconcileCompletedTurnFromThreadDetail } from './chat-store-runtime-reconcile'

function userBlock(id: string, turnId: string, text: string): ChatBlock {
  return { kind: 'user', id, turnId, text }
}
function assistantBlock(id: string, turnId: string, text: string): ChatBlock {
  return { kind: 'assistant', id, turnId, text }
}
function toolBlock(id: string, turnId: string, summary = id): ChatBlock {
  return { kind: 'tool', id, turnId, summary, status: 'success' }
}

describe('prependOlderHistoryBlocks pin chronology', () => {
  it('restores pinned opening user and mid-turn reply to their true older positions', () => {
    const turnId = 'turn_19'
    const current: ChatBlock[] = [
      userBlock('user_19', turnId, 'Process all 3 batches'),
      assistantBlock('reply_1', turnId, 'Batch 1 done'),
      toolBlock('tool_300', turnId),
      toolBlock('tool_301', turnId)
    ]
    const older: ChatBlock[] = [
      userBlock('user_18', 'turn_18', 'Earlier turn'),
      assistantBlock('reply_18', 'turn_18', 'Earlier answer'),
      userBlock('user_19', turnId, 'Process all 3 batches'),
      assistantBlock('reply_1', turnId, 'Batch 1 done'),
      toolBlock('tool_1', turnId),
      userBlock('user_guided', turnId, 'Also fix edge cases'),
      toolBlock('tool_2', turnId)
    ]

    const merged = prependOlderHistoryBlocks(current, older)
    expect(merged.map((block) => block.id)).toEqual([
      'user_18',
      'reply_18',
      'user_19',
      'reply_1',
      'tool_1',
      'user_guided',
      'tool_2',
      'tool_300',
      'tool_301'
    ])

    const turns = groupTurns(merged)
    expect(turns).toHaveLength(2)
    expect(turns[1]?.user?.id).toBe('user_19')
    expect(turns[1]?.blocks.map((block) => block.id)).toEqual([
      'reply_1',
      'tool_1',
      'user_guided',
      'tool_2',
      'tool_300',
      'tool_301'
    ])
  })
})

describe('mergePaginatedHistoryBlocks & mergeReconciledTurnPage', () => {
  it('preserves contiguous earlier blocks of a >1-page turn on completion reconcile', () => {
    const turnId = 'turn_long'
    const current: ChatBlock[] = [
      userBlock('u_1', turnId, 'Go'),
      assistantBlock('batch_1', turnId, 'Batch 1'),
      toolBlock('tool_1', turnId),
      toolBlock('tool_2', turnId),
      assistantBlock('batch_2', turnId, 'Batch 2'),
      toolBlock('tool_3', turnId),
      toolBlock('tool_4', turnId)
    ]
    // Server returns truncated single page (pinned u_1 + batch_1 + batch_2 + tail tool_3..4 + batch_3)
    const persisted: ChatBlock[] = [
      userBlock('u_1', turnId, 'Go'),
      assistantBlock('batch_1', turnId, 'Batch 1'),
      assistantBlock('batch_2', turnId, 'Batch 2'),
      toolBlock('tool_3', turnId),
      toolBlock('tool_4', turnId),
      assistantBlock('batch_3', turnId, 'Batch 3 final')
    ]

    const result = mergeReconciledTurnPage({
      current,
      persisted,
      turnId,
      userBlockId: 'u_1',
      hasMoreHistory: true,
      historyCursor: 'tool_3',
      reconcileTurn: reconcileSnapshotTurn
    })
    expect(result.blocks.map((block) => block.id)).toEqual([
      'u_1',
      'batch_1',
      'tool_1',
      'tool_2',
      'batch_2',
      'tool_3',
      'tool_4',
      'batch_3'
    ])
    expect(result.historyPatch).toEqual({})
  })

  it('exposes hasMoreHistory and historyCursor when a completion reconcile has a gap', () => {
    const turnId = 'turn_gap'
    const current: ChatBlock[] = [
      userBlock('u_1', turnId, 'Go'),
      toolBlock('tool_1', turnId)
    ]
    const persisted: ChatBlock[] = [
      userBlock('u_1', turnId, 'Go'),
      toolBlock('tool_301', turnId),
      assistantBlock('final', turnId, 'Done')
    ]
    const result = mergeReconciledTurnPage({
      current,
      persisted,
      turnId,
      userBlockId: 'u_1',
      hasMoreHistory: true,
      historyCursor: 'tool_301',
      reconcileTurn: reconcileSnapshotTurn
    })
    expect(result.blocks.map((block) => block.id)).toEqual(['u_1', 'tool_301', 'final'])
    expect(result.historyPatch).toEqual({
      threadHasMoreHistory: true,
      threadHistoryCursor: 'tool_301'
    })
  })

  it('preserves contiguous earlier turns during paginated history merge', () => {
    const current: ChatBlock[] = [
      userBlock('u_1', 't1', 'First'),
      assistantBlock('a_1', 't1', 'Answer 1'),
      userBlock('u_2', 't2', 'Second'),
      toolBlock('tool_1', 't2'),
      toolBlock('tool_2', 't2')
    ]
    const incoming: ChatBlock[] = [
      userBlock('u_2', 't2', 'Second'),
      toolBlock('tool_2', 't2'),
      toolBlock('tool_3', 't2')
    ]
    const merged = mergePaginatedHistoryBlocks({
      current,
      currentHasMore: false,
      currentCursor: null,
      incoming,
      incomingHasMore: true,
      incomingCursor: 'tool_2'
    })
    expect(merged.preservedPrefix).toBe(true)
    expect(merged.blocks.map((block) => block.id)).toEqual(['u_1', 'a_1', 'u_2', 'tool_1', 'tool_2', 'tool_3'])
    expect(merged.threadHasMoreHistory).toBe(false)
    expect(merged.threadHistoryCursor).toBeNull()
  })
})

describe('selectThread refresh, reconcile, and recoverActiveTurn history retention', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-10-11T00:00:00Z'))
    clearThreadSnapshotCache()
    vi.stubGlobal('localStorage', { getItem: vi.fn(() => null), setItem: vi.fn(), removeItem: vi.fn() })
    registry.getProvider.mockReset()
  })
  afterEach(() => {
    clearThreadSnapshotCache()
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  function runningThread(id: string, seq: number): NormalizedThread {
    return {
      id, title: id, workspace: '/workspace', mode: 'agent', model: 'model',
      updatedAt: '2026-10-11T00:00:00Z', status: 'running', latestSeq: seq,
      latestTurnId: `${id}-turn`, latestTurnStatus: 'running'
    }
  }

  function makeHarness(threads: NormalizedThread[]) {
    let state = {
      ...createInitialChatStoreState('/workspace'),
      activeThreadId: threads[0]!.id,
      runtimeConnection: 'ready',
      threads,
      recoverActiveTurn: vi.fn(async () => false),
      refreshThreads: vi.fn(async () => undefined)
    } as unknown as ChatState
    const set: ChatStoreSet = (patch) => {
      state = { ...state, ...(typeof patch === 'function' ? patch(state) : patch) }
    }
    const get: ChatStoreGet = () => state
    const sseAbortRef = { current: null as AbortController | null }
    const actions = createThreadActions({ set, get, sseAbortRef })
    state = { ...state, ...actions }
    return { get, set, actions }
  }

  it('reuses a confirmed running snapshot within 30s without refetching /timeline', () => {
    const t = runningThread('b', 20)
    const snap = { busy: true, lastSeq: 10, capturedAt: Date.now() - 10_000 } as ThreadSnapshot
    expect(THREAD_SNAPSHOT_FRESH_MS).toBeGreaterThanOrEqual(30_000)
    expect(threadSnapshotNeedsRefresh(t, snap)).toBe(false)
  })

  it('preserves earlier turns and confirmed busy state on aged refreshCached selectThread', async () => {
    const h = makeHarness([runningThread('a', 1), runningThread('b', 200)])
    const cachedBlocks: ChatBlock[] = [
      userBlock('u_1', 't_old', 'Turn 1'),
      assistantBlock('a_1', 't_old', 'Answer 1'),
      userBlock('u_2', 'b-turn', 'Run 3 batches'),
      toolBlock('tool_1', 'b-turn'),
      toolBlock('tool_2', 'b-turn')
    ]
    const detail: ThreadDetail = {
      blocks: [
        userBlock('u_2', 'b-turn', 'Run 3 batches'),
        toolBlock('tool_2', 'b-turn'),
        toolBlock('tool_3', 'b-turn')
      ],
      latestSeq: 200,
      hasMoreHistory: true,
      historyCursor: 'tool_2',
      activeTurn: { id: 'b-turn', status: 'running', orchestration: 'direct' },
      latestTurnId: 'b-turn',
      latestTurnStatus: 'running',
      threadStatus: 'running'
    }
    const getThreadDetail = vi.fn(async () => detail)
    registry.getProvider.mockReturnValue({
      getThreadDetail,
      subscribeThreadEvents: vi.fn(async () => undefined)
    })

    cacheThreadSnapshot({
      threadId: 'b',
      fingerprint: JSON.stringify(['b', 'running', 200, 'b-turn', 'running', 'primary', null, '']),
      blocks: cachedBlocks,
      lastSeq: 10,
      threadHistoryCursor: null,
      threadHasMoreHistory: false,
      busy: true,
      busyUnconfirmed: false,
      currentTurnId: 'b-turn',
      currentTurnOrchestration: 'direct',
      currentTurnUserId: 'u_2',
      currentTurnStartedAtMs: 1_000,
      turnStartedAtByUserId: {},
      turnDurationByUserId: {},
      turnReasoningFirstAtByUserId: {},
      turnReasoningLastAtByUserId: {},
      activeThreadRelation: 'primary',
      activeThreadParentId: null,
      activeThreadGoal: null,
      activeThreadTodos: null,
      queuedMessages: [],
      payloadBytes: 1024,
      liveReasoning: '',
      liveAssistant: '',
      liveDeltaSeqFloor: 10,
      capturedAt: Date.now() - 60_000
    })

    await h.actions.selectThread('b')
    expect(getThreadDetail).toHaveBeenCalledOnce()
    expect(h.get().blocks.map((block) => block.id)).toEqual(['u_1', 'a_1', 'u_2', 'tool_1', 'tool_2', 'tool_3'])
    expect(h.get().threadHasMoreHistory).toBe(false)
    expect(h.get().busy).toBe(true)
    expect(h.get().busyUnconfirmed).toBe(false)
  })

  it('reconcileCompletedTurnFromThreadDetail preserves contiguous live blocks and recoverActiveTurn preserves earlier turns', async () => {
    const h = makeHarness([runningThread('a', 50)])
    h.set({
      busy: true,
      currentTurnId: 'a-turn',
      currentTurnUserId: 'u_2',
      threadHasMoreHistory: false,
      threadHistoryCursor: null,
      blocks: [
        userBlock('u_1', 't_old', 'Turn 1'),
        assistantBlock('a_1', 't_old', 'Answer 1'),
        userBlock('u_2', 'a-turn', 'Turn 2'),
        toolBlock('tool_1', 'a-turn'),
        toolBlock('tool_2', 'a-turn')
      ]
    })

    const truncatedDetail: ThreadDetail = {
      blocks: [
        userBlock('u_2', 'a-turn', 'Turn 2'),
        toolBlock('tool_2', 'a-turn'),
        assistantBlock('a_2', 'a-turn', 'Done')
      ],
      latestSeq: 60,
      hasMoreHistory: true,
      historyCursor: 'tool_2',
      activeTurn: null,
      latestTurnId: 'a-turn',
      latestTurnStatus: 'completed',
      threadStatus: 'idle'
    }
    await reconcileCompletedTurnFromThreadDetail({
      threadId: 'a',
      turnId: 'a-turn',
      userBlockId: 'u_2',
      loadThreadDetail: async () => truncatedDetail,
      set: h.set,
      get: h.get
    })
    expect(h.get().blocks.map((block) => block.id)).toEqual(['u_1', 'a_1', 'u_2', 'tool_1', 'tool_2', 'a_2'])
    expect(h.get().threadHasMoreHistory).toBe(false)

    // recoverActiveTurn also retains contiguous earlier turns
    registry.getProvider.mockReturnValue({
      getThreadDetail: vi.fn(async () => ({
        ...truncatedDetail,
        activeTurn: { id: 'a-turn', status: 'running', orchestration: 'direct' },
        latestTurnStatus: 'running',
        threadStatus: 'running'
      })),
      subscribeThreadEvents: vi.fn(async () => undefined)
    })
    h.set({ busy: true, currentTurnId: 'a-turn', lastSeq: 50 })
    await h.actions.recoverActiveTurn({ forceTimeline: true })
    expect(h.get().blocks.map((block) => block.id)).toEqual(['u_1', 'a_1', 'u_2', 'tool_1', 'tool_2', 'a_2'])
    expect(h.get().threadHasMoreHistory).toBe(false)
  })

  it('matches server nextCursor item IDs against coalesced tool_${callId} blocks on reconcile and gap-guarded merge', () => {
    const turnId = 'turn_mapped'
    const makeToolPair = (index: number): CoreTurnItemJson[] => [
      {
        id: `item_tool_${index}`,
        turnId,
        threadId: 'thr_map',
        role: 'tool',
        status: 'completed',
        createdAt: `2026-10-11T00:00:0${index}.000Z`,
        kind: 'tool_call',
        toolName: 'acp:edit',
        callId: `call_${index}`,
        arguments: { title: `Edit ${index}` }
      },
      {
        id: `item_toolresult_${index}`,
        turnId,
        threadId: 'thr_map',
        role: 'tool',
        status: 'completed',
        createdAt: `2026-10-11T00:00:0${index}.500Z`,
        kind: 'tool_result',
        toolName: 'acp:edit',
        callId: `call_${index}`,
        output: 'ok'
      }
    ]
    const mapItems = (items: CoreTurnItemJson[]): ChatBlock[] =>
      mergeChatBlocks(
        items.map((item) => chatBlockFromItem(item)).filter((block): block is ChatBlock => Boolean(block))
      )

    const current = mapItems([
      { id: 'u_prev', turnId: 'turn_prev', threadId: 'thr_map', role: 'user', status: 'completed', createdAt: '2026-10-11T00:00:00.000Z', kind: 'user_message', text: 'Prev turn' },
      { id: 'a_prev', turnId: 'turn_prev', threadId: 'thr_map', role: 'assistant', status: 'completed', createdAt: '2026-10-11T00:00:00.500Z', kind: 'assistant_text', text: 'Prev answer' },
      { id: 'u_open', turnId, threadId: 'thr_map', role: 'user', status: 'completed', createdAt: '2026-10-11T00:00:01.000Z', kind: 'user_message', text: 'Run edits' },
      ...makeToolPair(1),
      ...makeToolPair(2),
      ...makeToolPair(3)
    ])

    // Server returns pinned u_open + continuous tail starting at item_tool_3 (mapped to block.id === 'tool_call_3').
    const contiguousPersisted = mapItems([
      { id: 'u_open', turnId, threadId: 'thr_map', role: 'user', status: 'completed', createdAt: '2026-10-11T00:00:01.000Z', kind: 'user_message', text: 'Run edits' },
      ...makeToolPair(3),
      { id: 'a_done', turnId, threadId: 'thr_map', role: 'assistant', status: 'completed', createdAt: '2026-10-11T00:00:04.000Z', kind: 'assistant_text', text: 'All done' }
    ])

    const contiguous = mergeReconciledTurnPage({
      current,
      persisted: contiguousPersisted,
      turnId,
      userBlockId: 'u_open',
      hasMoreHistory: true,
      historyCursor: 'item_tool_3',
      reconcileTurn: reconcileSnapshotTurn
    })
    expect(contiguous.blocks.map((block) => block.id)).toEqual([
      'u_prev',
      'a_prev',
      'u_open',
      'tool_call_1',
      'tool_call_2',
      'tool_call_3',
      'a_done'
    ])
    expect(contiguous.historyPatch).toEqual({})

    // When there is a real gap (tool_call_1..3 in current vs tool_call_9 in persisted),
    // the pinned u_open must NOT trigger a false stitch across the missing middle.
    const gappedPersisted = mapItems([
      { id: 'u_open', turnId, threadId: 'thr_map', role: 'user', status: 'completed', createdAt: '2026-10-11T00:00:01.000Z', kind: 'user_message', text: 'Run edits' },
      ...makeToolPair(9),
      { id: 'a_done', turnId, threadId: 'thr_map', role: 'assistant', status: 'completed', createdAt: '2026-10-11T00:00:09.000Z', kind: 'assistant_text', text: 'All done' }
    ])
    const gappedReconcile = mergeReconciledTurnPage({
      current,
      persisted: gappedPersisted,
      turnId,
      userBlockId: 'u_open',
      hasMoreHistory: true,
      historyCursor: 'item_toolresult_9',
      reconcileTurn: reconcileSnapshotTurn
    })
    expect(gappedReconcile.historyPatch).toEqual({
      threadHasMoreHistory: true,
      threadHistoryCursor: 'item_toolresult_9'
    })

    const gappedPaginated = mergePaginatedHistoryBlocks({
      current,
      currentHasMore: false,
      currentCursor: null,
      incoming: gappedPersisted,
      incomingHasMore: true,
      incomingCursor: 'item_tool_9'
    })
    expect(gappedPaginated.preservedPrefix).toBe(false)
    expect(gappedPaginated.threadHasMoreHistory).toBe(true)
    expect(gappedPaginated.threadHistoryCursor).toBe('item_tool_9')
  })
})
