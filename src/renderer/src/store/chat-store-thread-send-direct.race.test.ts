import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const runtimeClientMock = vi.hoisted(() => ({
  getSettings: vi.fn(async () => ({}))
}))
const workspaceMock = vi.hoisted(() => ({
  currentCodeWorkspaceRoot: vi.fn(() => '/repo')
}))
const helpersMock = vi.hoisted(() => ({
  activeClawChannel: vi.fn(() => null as null | { id: string }),
  readThreadComposerSelection: vi.fn(() => undefined),
  rememberCodeWorkspaceRoots: vi.fn((roots: string[]) => roots),
  rememberThreadComposerSelection: vi.fn(),
  rememberTurnModel: vi.fn()
}))
const runtimeHelpersMock = vi.hoisted(() => ({
  findReusableEmptyThreadId: vi.fn(async (): Promise<string | null> => null),
  reconcileOptimisticUserBlock: vi.fn((blocks: unknown[]) => blocks)
}))
const runtimeMock = vi.hoisted(() => ({
  armBusyWatchdog: vi.fn(),
  buildThreadEventSink: vi.fn(() => ({})),
  looksLikeActiveTurnError: vi.fn(() => false),
  rememberPendingClawFeishuMirror: vi.fn(),
  runtimeStreamRecoveringMessage: vi.fn(() => 'recovering'),
  shouldOpenSettingsForError: vi.fn(() => false)
}))
const actionHelpersMock = vi.hoisted(() => ({
  ensureRuntimeProviderForSend: vi.fn(async () => undefined),
  subscribeThreadEventsWithRecovery: vi.fn()
}))
const navigationMock = vi.hoisted(() => ({
  settleAcceptedTurnAfterNavigation: vi.fn()
}))
const checkpointMock = vi.hoisted(() => ({
  startWorkspaceCheckpointSnapshot: vi.fn(() => 'req_cp')
}))
const schedulersMock = vi.hoisted(() => ({
  clearBusyWatchdog: vi.fn(),
  resetBusyRecoveryAttempts: vi.fn()
}))
const persistenceMock = vi.hoisted(() => ({
  saveQueuedMessagesForThread: vi.fn(() => true),
  queuedMessagesForThread: vi.fn(() => [])
}))

vi.mock('../agent/runtime-client', () => ({ rendererRuntimeClient: runtimeClientMock }))
vi.mock('./chat-store-current-workspace', () => workspaceMock)
vi.mock('./chat-store-helpers', () => helpersMock)
vi.mock('./chat-store-runtime-helpers', () => runtimeHelpersMock)
vi.mock('./chat-store-runtime', () => runtimeMock)
vi.mock('./chat-store-thread-action-helpers', () => actionHelpersMock)
vi.mock('./chat-store-thread-send-navigation', () => navigationMock)
vi.mock('./chat-store-thread-send-checkpoint', () => checkpointMock)
vi.mock('./chat-store-schedulers', () => schedulersMock)
vi.mock('./queued-message-persistence', () => persistenceMock)
vi.mock('./chat-store-send-prompt', () => ({
  runtimePromptForSurface: ({ prompt }: { prompt: string }) => prompt
}))

import { performPreparedThreadSend } from './chat-store-thread-send-direct'
import type { PreparedThreadSend } from './chat-store-thread-send-direct-types'
import type { ChatState, ChatStoreGet, ChatStoreSet, QueuedUserMessage } from './chat-store-types'

function makeHarness(initial?: Partial<ChatState>) {
  const persistActiveQueuedMessages = vi.fn()
  const recoverActiveTurn = vi.fn(async () => false)
  const refreshThreads = vi.fn(async () => undefined)
  const sseAbortRef = { current: null as AbortController | null }
  const state = {
    route: 'chat',
    workspaceRoot: '/repo',
    activeThreadId: 'thr_a',
    threads: [
      { id: 'thr_a', title: 'A', status: 'idle' },
      { id: 'thr_b', title: 'B', status: 'idle' }
    ],
    adeThreads: [],
    blocks: [{ kind: 'user', id: 'u_a_0', text: 'old A' }],
    liveDeltaSeqFloor: 0,
    liveReasoning: '',
    liveAssistant: '',
    busy: false,
    busyUnconfirmed: false,
    currentTurnId: null,
    currentTurnOrchestration: null,
    currentTurnUserId: null,
    queuedMessages: [] as QueuedUserMessage[],
    extensionComposerContexts: [],
    lastSeq: 10,
    codeWorkspaceRoots: ['/repo'],
    clawChannels: [],
    turnStartedAtByUserId: {},
    turnDurationByUserId: {},
    turnReasoningFirstAtByUserId: {},
    turnReasoningLastAtByUserId: {},
    refreshThreads,
    recoverActiveTurn,
    drainQueuedMessages: vi.fn(async () => undefined),
    error: null,
    runtimeErrorDetail: null,
    ...initial
  } as unknown as ChatState
  const set: ChatStoreSet = (partial) => {
    const patch = typeof partial === 'function' ? partial(state) : partial
    Object.assign(state, patch)
  }
  const get: ChatStoreGet = () => state
  return { state, set, get, sseAbortRef, persistActiveQueuedMessages, recoverActiveTurn, refreshThreads }
}

function makeInput(
  harness: ReturnType<typeof makeHarness>,
  provider: Record<string, unknown>,
  overrides: Partial<PreparedThreadSend> = {}
): PreparedThreadSend {
  const submittedMessageForQueue: QueuedUserMessage = {
    id: 'q_1',
    text: 'hello A',
    deliveryState: 'pending',
    clientRequestId: 'req_1'
  }
  return {
    activeThreadId: 'thr_a',
    shouldRenameThreadAfterSend: false,
    context: { set: harness.set, get: harness.get, sseAbortRef: harness.sseAbortRef } as never,
    runtime: {
      fenceThreadMutation: vi.fn(),
      persistActiveQueuedMessages: harness.persistActiveQueuedMessages
    } as never,
    provider: provider as never,
    trimmedText: 'hello A',
    mode: 'agent',
    clientRequestId: 'req_1',
    expectedThreadStillActive: () => true,
    now: 1000,
    userBlockId: 'u_a_1',
    attachmentIds: [],
    attachments: [],
    fileReferences: [],
    composerContexts: [],
    displayText: 'hello A',
    generatedTitle: 'hello A',
    shouldAutoRenameForRoute: false,
    composerModel: 'deepseek-chat',
    composerProviderId: 'deepseek',
    composerAccountId: '',
    composerHarnessId: 'kun',
    reasoningEffort: '',
    serviceTier: undefined,
    guiDesignCanvas: false,
    guiExcalidrawCanvas: false,
    guiDesignMode: false,
    orchestration: 'direct',
    submittedMessageForQueue,
    ...overrides
  } as PreparedThreadSend
}

describe('performPreparedThreadSend cross-thread races (H46a)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    helpersMock.activeClawChannel.mockReturnValue(null)
    vi.stubGlobal('window', {
      kunGui: {
        logError: vi.fn(async () => undefined)
      }
    })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('does not touch thread B UI or sseAbortRef when activeThreadId changes during mirrorClawChannelMessage', async () => {
    let resolveMirror!: (value: { ok: boolean }) => void
    const mirrorClawChannelMessage = vi.fn(
      () => new Promise<{ ok: boolean }>((resolve) => { resolveMirror = resolve })
    )
    vi.stubGlobal('window', {
      kunGui: {
        logError: vi.fn(async () => undefined),
        mirrorClawChannelMessage
      }
    })
    helpersMock.activeClawChannel.mockReturnValue({ id: 'ch_1' })
    const harness = makeHarness({ route: 'claw' as ChatState['route'] })
    const provider = {
      sendUserMessage: vi.fn(async () => ({ turnId: 'turn_a_1', userMessageItemId: 'u_a_1' }))
    }

    const sendPromise = performPreparedThreadSend(makeInput(harness, provider))
    await vi.waitFor(() => expect(mirrorClawChannelMessage).toHaveBeenCalledOnce())

    const threadBStream = new AbortController()
    harness.state.activeThreadId = 'thr_b'
    harness.state.currentTurnId = 'turn_b_1'
    harness.state.liveDeltaSeqFloor = 99
    harness.sseAbortRef.current = threadBStream

    resolveMirror({ ok: true })
    await expect(sendPromise).resolves.toBe(true)

    expect(harness.state.currentTurnId).toBe('turn_b_1')
    expect(harness.state.liveDeltaSeqFloor).toBe(99)
    expect(harness.sseAbortRef.current).toBe(threadBStream)
    expect(actionHelpersMock.subscribeThreadEventsWithRecovery).not.toHaveBeenCalled()
    expect(runtimeMock.armBusyWatchdog).not.toHaveBeenCalled()
  })

  it('persists thread A queue without clobbering thread B when thread_busy or failure occurs after switching away', async () => {
    let rejectSend!: (err: Error) => void
    const harness = makeHarness()
    const provider = {
      sendUserMessage: vi.fn(() => new Promise((_, reject) => { rejectSend = reject }))
    }

    const sendPromise = performPreparedThreadSend(makeInput(harness, provider))
    await vi.waitFor(() => expect(provider.sendUserMessage).toHaveBeenCalledOnce())
    schedulersMock.clearBusyWatchdog.mockClear()
    persistenceMock.saveQueuedMessagesForThread.mockClear()

    const threadBBlocks = [{ kind: 'user' as const, id: 'u_b_1', text: 'B prompt' }]
    const threadBQueue: QueuedUserMessage[] = [{ id: 'q_b', text: 'keep B', deliveryState: 'pending' }]
    harness.state.activeThreadId = 'thr_b'
    harness.state.busy = true
    harness.state.currentTurnId = 'turn_b_running'
    harness.state.blocks = threadBBlocks
    harness.state.queuedMessages = threadBQueue
    harness.state.error = null

    rejectSend(new Error(JSON.stringify({ code: 'thread_busy', message: 'busy' })))
    await expect(sendPromise).resolves.toBe(true)

    expect(schedulersMock.clearBusyWatchdog).not.toHaveBeenCalled()
    expect(harness.persistActiveQueuedMessages).not.toHaveBeenCalled()
    expect(harness.recoverActiveTurn).not.toHaveBeenCalled()
    expect(harness.state.blocks).toBe(threadBBlocks)
    expect(harness.state.queuedMessages).toBe(threadBQueue)
    expect(harness.state.currentTurnId).toBe('turn_b_running')
    expect(harness.state.error).toBeNull()
    expect(persistenceMock.saveQueuedMessagesForThread).toHaveBeenCalledWith(
      'thr_a',
      expect.arrayContaining([expect.objectContaining({ id: 'q_1', text: 'hello A' })])
    )
  })

  it('keeps thread B intact when an unknown-outcome (5xx) error rejects after thread switch', async () => {
    let rejectSend!: (err: Error) => void
    const harness = makeHarness()
    const provider = {
      sendUserMessage: vi.fn(() => new Promise((_, reject) => { rejectSend = reject }))
    }

    const sendPromise = performPreparedThreadSend(makeInput(harness, provider))
    await vi.waitFor(() => expect(provider.sendUserMessage).toHaveBeenCalledOnce())
    schedulersMock.clearBusyWatchdog.mockClear()
    persistenceMock.saveQueuedMessagesForThread.mockClear()

    const threadBBlocks = [{ kind: 'user' as const, id: 'u_b_1', text: 'B prompt' }]
    harness.state.activeThreadId = 'thr_b'
    harness.state.busy = true
    harness.state.currentTurnId = 'turn_b_running'
    harness.state.blocks = threadBBlocks
    harness.state.queuedMessages = []

    rejectSend(new Error('HTTP 500 internal error'))
    await expect(sendPromise).resolves.toBe(true)

    expect(schedulersMock.clearBusyWatchdog).not.toHaveBeenCalled()
    expect(harness.persistActiveQueuedMessages).not.toHaveBeenCalled()
    expect(harness.recoverActiveTurn).not.toHaveBeenCalled()
    expect(harness.state.busy).toBe(true)
    expect(harness.state.currentTurnId).toBe('turn_b_running')
    expect(harness.state.blocks).toBe(threadBBlocks)
    expect(harness.state.error).toBeNull()
    expect(persistenceMock.saveQueuedMessagesForThread).toHaveBeenCalledWith(
      'thr_a',
      expect.arrayContaining([expect.objectContaining({ id: 'q_1', deliveryState: 'starting' })])
    )
  })

  it('keeps thread B intact when a definite (4xx) send failure rejects after thread switch', async () => {
    let rejectSend!: (err: Error) => void
    const harness = makeHarness()
    const provider = {
      sendUserMessage: vi.fn(() => new Promise((_, reject) => { rejectSend = reject }))
    }

    const sendPromise = performPreparedThreadSend(makeInput(harness, provider))
    await vi.waitFor(() => expect(provider.sendUserMessage).toHaveBeenCalledOnce())
    schedulersMock.clearBusyWatchdog.mockClear()
    persistenceMock.saveQueuedMessagesForThread.mockClear()

    const threadBBlocks = [{ kind: 'user' as const, id: 'u_b_1', text: 'B prompt' }]
    harness.state.activeThreadId = 'thr_b'
    harness.state.busy = true
    harness.state.currentTurnId = 'turn_b_running'
    harness.state.blocks = threadBBlocks
    harness.state.queuedMessages = []

    rejectSend(new Error(JSON.stringify({ code: 'invalid_request', status: 400, message: 'bad prompt' })))
    await expect(sendPromise).resolves.toBe(false)

    expect(schedulersMock.clearBusyWatchdog).not.toHaveBeenCalled()
    expect(harness.persistActiveQueuedMessages).not.toHaveBeenCalled()
    expect(harness.state.busy).toBe(true)
    expect(harness.state.currentTurnId).toBe('turn_b_running')
    expect(harness.state.blocks).toBe(threadBBlocks)
    expect(harness.state.error).toBeNull()
    expect(persistenceMock.saveQueuedMessagesForThread).toHaveBeenCalledWith('thr_a', expect.any(Array))
  })

  it('does not clear busy or currentTurnId when a post-accept step throws after sendUserMessage succeeds', async () => {
    const mirrorClawChannelMessage = vi.fn(async () => {
      throw new Error('feishu mirror offline')
    })
    vi.stubGlobal('window', {
      kunGui: {
        logError: vi.fn(async () => undefined),
        mirrorClawChannelMessage
      }
    })
    helpersMock.activeClawChannel.mockReturnValue({ id: 'ch_1' })
    const harness = makeHarness({ route: 'claw' as ChatState['route'] })
    const provider = {
      sendUserMessage: vi.fn(async () => ({ turnId: 'turn_accepted', userMessageItemId: 'u_a_1' }))
    }

    const result = await performPreparedThreadSend(makeInput(harness, provider))
    expect(result).toBe(false)
    expect(harness.state.busy).toBe(true)
    expect(harness.state.currentTurnId).toBe('turn_accepted')
    expect(actionHelpersMock.subscribeThreadEventsWithRecovery).toHaveBeenCalledOnce()
    expect(runtimeMock.armBusyWatchdog).toHaveBeenCalledOnce()
  })

  it('does not clear busy or currentTurnId when refreshThreads throws after turn acceptance', async () => {
    const harness = makeHarness()
    harness.refreshThreads.mockRejectedValueOnce(new Error('list threads timed out'))
    const provider = {
      sendUserMessage: vi.fn(async () => ({ turnId: 'turn_accepted_2', userMessageItemId: 'u_a_1' }))
    }

    schedulersMock.clearBusyWatchdog.mockClear()
    const result = await performPreparedThreadSend(makeInput(harness, provider))
    expect(result).toBe(false)
    expect(harness.state.busy).toBe(true)
    expect(harness.state.currentTurnId).toBe('turn_accepted_2')
    // clearBusyWatchdog ran once pre-send (line 289), never after turn acceptance.
    expect(schedulersMock.clearBusyWatchdog).toHaveBeenCalledTimes(1)
  })

  it('preserves messages queued mid-flight when a send fails with thread_busy', async () => {
    let rejectSend!: (err: Error) => void
    const harness = makeHarness()
    const provider = {
      sendUserMessage: vi.fn(() => new Promise((_, reject) => { rejectSend = reject }))
    }

    const sendPromise = performPreparedThreadSend(makeInput(harness, provider))
    await vi.waitFor(() => expect(provider.sendUserMessage).toHaveBeenCalledOnce())

    const addedLater: QueuedUserMessage = { id: 'q_later', text: 'queued later', deliveryState: 'pending' }
    harness.state.queuedMessages = [addedLater]

    rejectSend(new Error(JSON.stringify({ code: 'thread_busy', message: 'busy' })))
    await expect(sendPromise).resolves.toBe(true)

    expect(harness.state.queuedMessages.map((m) => m.id)).toEqual(['q_later', 'q_1'])
  })

  it('does not resurrect SSE on post-accept error after the user stops the turn', async () => {
    let rejectMirror!: (err: Error) => void
    const mirrorClawChannelMessage = vi.fn(
      () => new Promise<{ ok: boolean }>((_, reject) => { rejectMirror = reject })
    )
    vi.stubGlobal('window', {
      kunGui: {
        logError: vi.fn(async () => undefined),
        mirrorClawChannelMessage
      }
    })
    helpersMock.activeClawChannel.mockReturnValue({ id: 'ch_1' })
    const harness = makeHarness({ route: 'claw' as ChatState['route'] })
    const provider = {
      sendUserMessage: vi.fn(async () => ({ turnId: 'turn_stopped', userMessageItemId: 'u_a_1' }))
    }

    const sendPromise = performPreparedThreadSend(makeInput(harness, provider))
    await vi.waitFor(() => expect(mirrorClawChannelMessage).toHaveBeenCalledOnce())

    // Simulate user stopping the turn while mirrorClawChannelMessage is awaiting.
    harness.state.busy = false
    rejectMirror(new Error('mirror failed'))
    await expect(sendPromise).resolves.toBe(false)

    expect(actionHelpersMock.subscribeThreadEventsWithRecovery).not.toHaveBeenCalled()
    expect(harness.state.currentTurnId).toBeNull()
  })

  it('does not clobber a newer turn on thread A after A->B->A navigation', async () => {
    let rejectSend!: (err: Error) => void
    const harness = makeHarness()
    const provider = {
      sendUserMessage: vi.fn(() => new Promise((_, reject) => { rejectSend = reject }))
    }

    const sendPromise = performPreparedThreadSend(makeInput(harness, provider))
    await vi.waitFor(() => expect(provider.sendUserMessage).toHaveBeenCalledOnce())
    schedulersMock.clearBusyWatchdog.mockClear()

    // User switched away to B and returned to A where a different turn is now active.
    harness.state.activeThreadId = 'thr_a'
    harness.state.currentTurnUserId = 'u_a_newer'
    harness.state.currentTurnId = 'turn_a_newer'
    harness.state.busy = true
    const newerBlocks = [{ kind: 'user' as const, id: 'u_a_newer', text: 'newer prompt' }]
    harness.state.blocks = newerBlocks

    rejectSend(new Error(JSON.stringify({ code: 'invalid_request', status: 400, message: 'bad' })))
    await expect(sendPromise).resolves.toBe(false)

    expect(schedulersMock.clearBusyWatchdog).not.toHaveBeenCalled()
    expect(harness.state.blocks).toBe(newerBlocks)
    expect(harness.state.currentTurnId).toBe('turn_a_newer')
    expect(harness.state.busy).toBe(true)
  })
})
