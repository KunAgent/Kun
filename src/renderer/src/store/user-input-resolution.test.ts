import { describe, expect, it } from 'vitest'
import { chatBlockFromItem, dispatchKunRuntimeEvent } from '../agent/kun-mapper'
import type { CoreTurnItemJson } from '../agent/kun-contract-runtime'
import { selectLivePendingUserInput } from '../components/chat/user-input-panel-logic'
import { mergePaginatedHistoryBlocks } from './chat-projection-history-merge'
import { reconcileSnapshotBlocks, reconcileSnapshotTurn } from './chat-projection-reducer-support'
import { buildThreadEventSink } from './chat-store-runtime'
import type { ChatState, ChatStoreSet } from './chat-store-types'

const createdAt = '2026-12-26T09:35:00.000Z'
const finishedAt = '2026-12-26T09:36:04.000Z'
const item: CoreTurnItemJson = {
  kind: 'user_input', role: 'tool', id: 'item', inputId: 'gate', threadId: 'thread', turnId: 'turn',
  createdAt, finishedAt, status: 'submitted',
  questions: [{ id: 'market', header: 'Input', question: 'Which market?', options: [] }],
  answers: [{ id: 'market', label: 'Overseas', value: 'Overseas' }]
}

function harness() {
  let state = { blocks: [], activeThreadId: 'thread', currentTurnId: 'turn', busy: false,
    awaitingUserInputThreadIds: { other: true }, error: null, lastSeq: 0 } as unknown as ChatState
  const set: ChatStoreSet = patch => { state = { ...state, ...(typeof patch === 'function' ? patch(state) : patch) } }
  const get = () => state
  const sink = buildThreadEventSink(set, get, { threadId: 'thread' })
  const ask = () => dispatchKunRuntimeEvent({ kind: 'user_input_requested', timestamp: createdAt,
    turnId: 'turn', inputId: 'gate', itemId: 'item', questions: item.questions }, sink, async () => undefined)
  return { ask, get, sink }
}

describe('desktop answer receipts', () => {
  it('uses the explicit gate even when an earlier question matches the item id', async () => {
    const { ask, get, sink } = harness()
    await ask()
    await dispatchKunRuntimeEvent({ kind: 'user_input_requested', timestamp: createdAt,
      turnId: 'turn', inputId: 'second', itemId: 'item2', questions: item.questions }, sink, async () => undefined)
    sink.onUserInputStatus({ itemId: 'item', requestId: 'second', status: 'submitted', answeredBy: 'mobile' })
    expect(get().blocks).toMatchObject([{ requestId: 'gate', status: 'pending' },
      { requestId: 'second', status: 'submitted', answeredBy: 'mobile' }])
    sink.onUserInputStatus({ itemId: 'item', requestId: 'unknown', status: 'submitted', answeredBy: 'remote' })
    expect(selectLivePendingUserInput(get().blocks)?.requestId).toBe('gate')
    expect(get().awaitingUserInputThreadIds.thread).toBe(true)
  })

  it('keeps sidebar waiting state for an unrelated resolution before history loads', () => {
    const { get, sink } = harness()
    Object.assign(get().awaitingUserInputThreadIds, { thread: true })
    sink.onUserInputStatus({ itemId: 'unknown', status: 'submitted' })
    expect(get().awaitingUserInputThreadIds.thread).toBe(true)
  })

  it.each(['mobile', 'remote'] as const)('settles only the addressed gate and restores %s from history', async answeredBy => {
    const { ask, get, sink } = harness()
    await ask()
    const pending = get().blocks
    expect(selectLivePendingUserInput(pending)?.requestId).toBe('gate')
    expect(get().awaitingUserInputThreadIds).toEqual({ thread: true, other: true })
    sink.onUserInputStatus({ itemId: 'different', status: 'submitted' })
    expect(get().awaitingUserInputThreadIds.thread).toBe(true)
    await dispatchKunRuntimeEvent({ kind: 'user_input_resolved', inputId: 'gate', status: 'submitted',
      answers: item.answers, answeredBy, timestamp: finishedAt }, sink, async () => undefined)
    await ask()
    sink.onUserInputStatus({ itemId: 'item', status: 'submitted', answers: [] })
    sink.onUserInputStatus({ itemId: 'item', status: 'timeout' })
    const expected = { kind: 'user_input', status: 'submitted', answeredBy, createdAt,
      answeredAt: finishedAt, answers: item.answers }
    expect(get().blocks).toMatchObject([{ ...expected, live: false }])
    expect(get().awaitingUserInputThreadIds).toEqual({ other: true })
    expect(selectLivePendingUserInput(get().blocks)).toBeNull()
    expect(chatBlockFromItem({ ...item, answeredBy })).toMatchObject(expected)
    expect(reconcileSnapshotBlocks(get().blocks, pending)).toMatchObject([expected])
    expect(reconcileSnapshotTurn(get().blocks, pending, 'turn')).toMatchObject([expected])
    expect(mergePaginatedHistoryBlocks({ current: get().blocks, incoming: pending, currentCursor: null,
      incomingCursor: null, currentHasMore: false, incomingHasMore: false }).blocks).toMatchObject([expected])
  })

  it('recovers an answer when the stream starts with the resolution and the request is replayed later', async () => {
    const { ask, get, sink } = harness()
    await dispatchKunRuntimeEvent({ kind: 'user_input_resolved', inputId: 'gate', itemId: 'item', turnId: 'turn',
      questions: item.questions, status: 'submitted', answers: item.answers, answeredBy: 'remote', timestamp: finishedAt
    }, sink, async () => undefined)
    await ask()
    expect(get().blocks).toMatchObject([{ kind: 'user_input', id: 'item', turnId: 'turn', status: 'submitted',
      live: false, answeredBy: 'remote', answeredAt: finishedAt, answers: item.answers, questions: item.questions }])
    expect(get().awaitingUserInputThreadIds).toEqual({ other: true })
    expect(chatBlockFromItem({ ...item, status: 'completed', answeredBy: 'remote' }))
      .toMatchObject({ status: 'submitted', answeredBy: 'remote', answeredAt: finishedAt })
  })

  it('does not infer a device or use the request time for a missing receipt timestamp', () => {
    const history = chatBlockFromItem({ ...item, answeredBy: 'phone' as never, finishedAt: 'invalid' })
    expect(history).not.toHaveProperty('answeredBy')
    expect(history).not.toHaveProperty('answeredAt')
    expect(chatBlockFromItem({ ...item, status: 'cancelled', answeredBy: 'mobile' })).not.toHaveProperty('answeredBy')
  })
})
