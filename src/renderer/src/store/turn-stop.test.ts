import { createStore } from 'zustand/vanilla'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createMaintenanceInteractionActions } from './chat-store-maintenance-actions'
import { maintenanceDeferred } from './chat-store-maintenance-test-support'
import { buildThreadEventSink } from './chat-store-runtime'
import { armBusyWatchdog, clearBusyWatchdog, stopTurnCompletionPoll } from './chat-store-schedulers'
import { createSideActions } from './chat-store-side-actions'
import type { ChatState, SideConversation } from './chat-store-types'
import { STOP_CONFIRMATION_MS } from './turn-stop'
import { turnPhase } from './turn-lifecycle'

const interrupt = vi.hoisted(() => vi.fn())
vi.mock('../agent/registry', () => ({ getProvider: () => ({ interruptTurn: interrupt }) }))

afterEach(() => {
  clearBusyWatchdog()
  stopTurnCompletionPoll()
  vi.unstubAllGlobals()
  vi.useRealTimers()
  interrupt.mockReset()
})

function setup() {
  vi.stubGlobal('window', { kunGui: {} })
  const gate = maintenanceDeferred<void>()
  interrupt.mockReturnValue(gate.promise)
  const stream = new AbortController()
  const store = createStore<ChatState>(() => ({
    activeThreadId: 't', busy: true, runtimeConnection: 'ready', currentTurnId: 'one', currentTurnUserId: 'u',
    liveAssistant: 'partial', liveReasoning: '', lastSeq: 10, usageRefreshKey: 0, blocks: [],
    threads: [{ id: 't', status: 'running', latestTurnId: 'one', latestTurnStatus: 'running', harnessId: 'codex' }],
    turnStartedAtByUserId: {}, turnDurationByUserId: {}, turnReasoningFirstAtByUserId: {}, turnReasoningLastAtByUserId: {},
    queuedMessages: [{ id: 'q', text: 'later', deliveryState: 'in_flight', deliveryTurnId: 'queued' }],
    watchTurnCompletion: {}, unreadThreadIds: {}, awaitingUserInputThreadIds: {}, error: null,
    recoverActiveTurn: vi.fn(), refreshThreads: vi.fn(), drainQueuedMessages: vi.fn()
  } as unknown as ChatState))
  const { getState: get, setState: set, subscribe } = store
  const { interrupt: stop } = createMaintenanceInteractionActions({ get, set, subscribe, sseAbortRef: { current: stream } })
  const sink = buildThreadEventSink(set, get, {
    threadId: 't', signal: stream.signal, getThreadDetail: async () => ({ blocks: [], latestSeq: 0 })
  })
  return { stop, gate, stream, get, set, subscribe, sink, phase: () => turnPhase(get(), 't') }
}

describe('turn lifecycle on the store and event sink', () => {
  it('projects admission, execution, live questions, approval priority and disconnection', () => {
    const { set, phase } = setup()
    expect(phase()).toBe('running')
    set({ currentTurnId: null })
    expect(phase()).toBe('starting')
    const question = { kind: 'user_input', id: 'i', requestId: 'r', status: 'pending', live: true, questions: [] } as const
    set({ currentTurnId: 'one', blocks: [{ ...question, questions: [] }] })
    expect(phase()).toBe('question')
    set((s) => ({ blocks: [...s.blocks, { kind: 'approval', id: 'a', approvalId: 'a', status: 'pending', summary: 'approve' }] }))
    expect(phase()).toBe('approval')
    set({ runtimeConnection: 'offline' })
    expect(phase()).toBe('unknown')
  })

  it('waits for the actual admitted id even on first send and coalesces clicks', async () => {
    const { stop, gate, get, set, stream } = setup()
    set({ currentTurnId: null, activeThreadId: null })
    const pending = stop({ discard: true })
    set({ activeThreadId: 't' })
    expect(interrupt).not.toHaveBeenCalled()
    set({ currentTurnId: 'accepted' })
    expect(stop()).toBe(pending)
    expect(interrupt).toHaveBeenCalledExactlyOnceWith('t', 'accepted', { discard: true })
    expect(stream.signal.aborted).toBe(false)
    gate.resolve()
    await pending
    expect(stream.signal.aborted).toBe(true)
    expect(get().lastSettledTurnId).toBe('t:accepted')
    expect(get().queuedMessages[0]).toMatchObject({ deliveryTurnId: 'queued', deliveryState: 'paused' })
  })

  it.each(['completed', 'aborted'] as const)('lets %s SSE win while the RPC is pending', async (status) => {
    const { stop, sink, gate, get, phase, stream } = setup()
    const pending = stop()
    expect(phase()).toBe('stopping')
    expect(get().busy).toBe(true)
    sink.onTurnComplete({ threadId: 't', turnId: 'old', status })
    expect(phase()).toBe('stopping')
    sink.onTurnComplete({ threadId: 't', turnId: 'one', status })
    await pending
    gate.reject(new Error('already finished'))
    await Promise.resolve()
    expect(phase()).toBe('ended')
    expect(get().threads[0]?.latestTurnStatus).toBe(status)
    expect(get().error).toBeNull()
    expect(stream.signal.aborted).toBe(false)
    expect(get().recoverActiveTurn).not.toHaveBeenCalled()
    if (status === 'aborted') expect(get().queuedMessages[0]?.deliveryState).toBe('paused')
  })

  it('does not convert transport abort, watchdog silence or a late RPC into a stop', async () => {
    vi.useFakeTimers()
    const { stop, sink, gate, get, set, phase, stream } = setup()
    const queue = get().queuedMessages
    const pending = stop()
    sink.onError(new Error('request aborted'))
    await vi.advanceTimersByTimeAsync(STOP_CONFIRMATION_MS)
    await pending
    expect(phase()).toBe('unconfirmed')
    armBusyWatchdog(set, get, { timeoutMs: 1, maxAttempts: 0, finalizeBusyState: vi.fn(), flushLiveBlocks: vi.fn(), busyTimeoutMessage: () => 'timeout' })
    await vi.advanceTimersByTimeAsync(1)
    gate.resolve()
    await Promise.resolve()
    expect(get()).toMatchObject({ busy: true, currentTurnId: 'one', liveAssistant: 'partial' })
    expect(get().queuedMessages).toBe(queue)
    expect(stream.signal.aborted).toBe(false)
    expect(get().drainQueuedMessages).not.toHaveBeenCalled()
  })

  it('ignores a receipt after a replacement or thread switch', async () => {
    const { stop, set, get, gate, stream } = setup()
    const pending = stop()
    set({ currentTurnId: 'new', activeThreadId: 'other' })
    gate.resolve()
    await pending
    expect(get()).toMatchObject({ busy: true, currentTurnId: 'new' })
    expect(stream.signal.aborted).toBe(false)
  })

  it('keeps a branch locked on rejection without changing the parent', async () => {
    const { get, set, subscribe, gate } = setup()
    set({ sideConversations: { b: { threadId: 'b', busy: true, turnId: 'branch', blocks: [] } as unknown as SideConversation } })
    const actions = createSideActions({ get, set, subscribe, getProvider: vi.fn(() => ({ interruptTurn: interrupt })) as never,
      t: String, formatRuntimeError: String, shouldOpenSettingsForError: () => false })
    const first = actions.interruptSide('b')
    expect(actions.interruptSide('b')).toBe(first)
    expect(turnPhase(get(), 'b', true)).toBe('stopping')
    gate.reject(new Error('refused'))
    await first
    expect(turnPhase(get(), 'b', true)).toBe('unconfirmed')
    expect(await actions.sendSideMessage('b', 'replacement')).toBe(false)
    expect(get().currentTurnId).toBe('one')
    expect(interrupt).toHaveBeenCalledExactlyOnceWith('b', 'branch')
  })
})
