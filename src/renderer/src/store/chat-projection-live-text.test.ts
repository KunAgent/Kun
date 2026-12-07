import { describe, expect, it, vi } from 'vitest'
import type { ChatState } from './chat-store-types'
import { reduceChatProjection } from './chat-projection-reducer'
import { liveProjectionIsCoherent } from './chat-store-live-projection'
import { reconcileCompletedTurnFromThreadDetail } from './chat-store-runtime-reconcile'

const NOW = Date.parse('2026-07-11T00:00:00.000Z')
const context = {
  now: NOW,
  clearRecoveringError: (error: string | null) => error === 'recovering' ? null : error,
  goalTimelineText: () => '',
  runtimeStatusText: () => '',
  runtimeErrorView: (event: { message: string; code?: string }) => ({
    summary: event.message,
    message: event.message,
    ...(event.code ? { code: event.code } : {})
  }),
  upsertRuntimeError: (blocks: ChatState['blocks'], block: ChatState['blocks'][number]) => [...blocks, block],
  formatRuntimeError: (error: unknown) => error instanceof Error ? error.message : String(error),
  runtimeErrorDetail: () => '',
  isInterruptSettledError: () => false,
  settlePendingRuntimeWork: (blocks: ChatState['blocks']) => blocks,
  threadSnapshotLooksRunning: () => false
}

function baseState(overrides: Partial<ChatState> = {}): ChatState {
  return {
    activeThreadId: 'thread_1',
    blocks: [],
    busy: true,
    busyUnconfirmed: false,
    currentTurnId: 'turn_1',
    currentTurnUserId: 'user_1',
    lastSeq: 10,
    liveDeltaSeqFloor: 10,
    liveReasoning: '',
    liveAssistant: '',
    threads: [{
      id: 'thread_1',
      title: 'Thread',
      updatedAt: '2026-07-10T00:00:00.000Z',
      model: 'model',
      mode: 'agent',
      status: 'running',
      latestTurnId: 'turn_1',
      latestTurnStatus: 'running'
    }],
    adeThreads: [],
    usageRefreshKey: 0,
    error: null,
    ...overrides
  } as unknown as ChatState
}

describe('live text projection resilience', () => {
  it('preserves repeated prefix tokens like markdown headings, bullets, and repeated opening characters', () => {
    const chunks = ['#', '#', '#', ' Plan\n', '- ', 'Step 1\n', '- ', 'Step 2']
    let offset = 0
    const deltas = chunks.map((text, index) => {
      const delta = {
        seq: 11 + index,
        deltaOffset: offset,
        threadId: 'thread_1',
        turnId: 'turn_1',
        itemId: 'assistant_md',
        kind: 'agent_message' as const,
        text
      }
      offset += text.length
      return delta
    })

    const next = {
      ...baseState(),
      ...reduceChatProjection(baseState(), { type: 'deltas_received', deltas }, context)
    }

    expect(next.liveAssistant).toBe('### Plan\n- Step 1\n- Step 2')
    expect(next.liveAssistantItemId).toBe('assistant_md')
  })

  it('treats whitespace-only opening delta chunks as coherent live buffers', () => {
    const initial = baseState()
    const afterWhitespace = {
      ...initial,
      ...reduceChatProjection(initial, {
        type: 'deltas_received',
        deltas: [{
          seq: 11,
          deltaOffset: 0,
          threadId: 'thread_1',
          turnId: 'turn_1',
          itemId: 'assistant_ws',
          kind: 'agent_message',
          text: '\n'
        }]
      }, context)
    }

    expect(afterWhitespace.liveAssistant).toBe('\n')
    expect(afterWhitespace.liveAssistantItemId).toBe('assistant_ws')
    expect(liveProjectionIsCoherent(afterWhitespace)).toBe(true)

    const afterText = {
      ...afterWhitespace,
      ...reduceChatProjection(afterWhitespace, {
        type: 'deltas_received',
        deltas: [{
          seq: 12,
          deltaOffset: 1,
          threadId: 'thread_1',
          turnId: 'turn_1',
          itemId: 'assistant_ws',
          kind: 'agent_message',
          text: 'Hello'
        }]
      }, context)
    }

    expect(afterText.liveAssistant).toBe('\nHello')
  })

  it('restores liveProjection instead of blanking live text when reconciling a still-running turn', async () => {
    let state = baseState({
      liveAssistant: 'Old partial',
      liveAssistantItemId: 'assistant_live',
      liveAssistantTurnId: 'turn_1'
    })
    const set = (partial: Partial<ChatState> | ((s: ChatState) => Partial<ChatState>)) => {
      const patch = typeof partial === 'function' ? partial(state) : partial
      state = { ...state, ...patch }
    }
    const loadThreadDetail = vi.fn(async () => ({
      blocks: [{ kind: 'user' as const, id: 'user_1', turnId: 'turn_1', text: 'Work' }],
      latestSeq: 25,
      activeTurn: { id: 'turn_1', status: 'running', orchestration: 'direct' as const },
      threadStatus: 'running',
      latestTurnId: 'turn_1',
      latestTurnStatus: 'running',
      liveProjection: {
        assistant: {
          text: 'Server live accumulated answer',
          itemId: 'assistant_live',
          turnId: 'turn_1'
        },
        reasoning: {
          text: 'Server live reasoning',
          itemId: 'reasoning_live',
          turnId: 'turn_1'
        }
      }
    }))

    await reconcileCompletedTurnFromThreadDetail({
      threadId: 'thread_1',
      turnId: 'turn_1',
      userBlockId: 'user_1',
      loadThreadDetail,
      set,
      get: () => state
    })

    expect(state.busy).toBe(true)
    expect(state.liveAssistant).toBe('Server live accumulated answer')
    expect(state.liveAssistantItemId).toBe('assistant_live')
    expect(state.liveReasoning).toBe('Server live reasoning')
    expect(state.liveReasoningItemId).toBe('reasoning_live')
    expect(state.liveDeltaSeqFloor).toBe(25)
  })
})
