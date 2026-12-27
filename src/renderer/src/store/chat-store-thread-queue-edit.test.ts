import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { queuedMessagesForThread, reconcileQueuedMessages, isPendingQueuedMessage, saveQueuedMessagesForThread } from './queued-message-persistence'
import type { ChatState, ChatStoreGet, ChatStoreSet } from './chat-store-types'
import { createThreadQueueActions } from './chat-store-thread-queue-actions'
import type {
  StoreActionContext,
  ThreadActionRuntime
} from './chat-store-thread-actions-support'

const registryMock = vi.hoisted(() => ({
  getProvider: vi.fn()
}))

vi.mock('../agent/registry', () => ({
  getProvider: registryMock.getProvider
}))

type Harness = {
  set: ChatStoreSet
  get: ChatStoreGet
  persistActiveQueuedMessages: ReturnType<typeof vi.fn>
}

function makeHarness(
  queuedMessages: ChatState['queuedMessages'],
  extra: Partial<ChatState> = {}
): Harness {
  let state = { activeThreadId: 'thr-1', queuedMessages, ...extra } as ChatState
  const set: ChatStoreSet = (partial) => {
    const update = typeof partial === 'function' ? partial(state) : partial
    state = { ...state, ...update }
  }
  const get: ChatStoreGet = () => state
  const persistActiveQueuedMessages = vi.fn()
  return { set, get, persistActiveQueuedMessages }
}

function makeActions(harness: Harness) {
  return createThreadQueueActions(
    { set: harness.set, get: harness.get, sseAbortRef: { current: null } } as StoreActionContext,
    { persistActiveQueuedMessages: harness.persistActiveQueuedMessages } as unknown as ThreadActionRuntime
  )
}

describe('chat store queued message edit', () => {
  beforeEach(() => {
    registryMock.getProvider.mockReset()
    registryMock.getProvider.mockReturnValue({})
    const values = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => { values.set(key, value) }
    })
  })
  afterEach(() => vi.unstubAllGlobals())

  it.each(['matched', 'refresh', 'missing', 'rebound', 'refresh-error', 'switch', 'cancel-rebound'] as const)(
    'handles account route %s without losing or misrouting the queue', async (scenario) => {
      const row = { id: 'account-q', text: '你是谁', deliveryState: 'in_flight' as const,
        deliveryTurnId: 'turn-account', providerId: 'zhipu', model: 'glm-5.3', accountId: 'account:zhipu' }
      const groups = [{ providerId: 'zhipu', label: 'Zhipu', modelIds: ['glm-5.3'], accountId: 'account:zhipu' }]
      const harness = makeHarness([row], { composerModelGroups: scenario === 'matched' || scenario === 'cancel-rebound' ? groups : [] })
      const load = vi.fn(async () => {
        if (scenario === 'refresh-error') throw new Error('catalog unavailable')
        if (scenario === 'switch') harness.set({ activeThreadId: 'other', queuedMessages: [] })
        if (scenario === 'refresh') harness.set({ composerModelGroups: groups })
        if (scenario === 'rebound') harness.set({ composerModelGroups: [{ ...groups[0]!, accountId: 'other' }] })
      })
      harness.set({ loadComposerModels: load })
      const cancel = vi.fn(async () => {
        if (scenario === 'cancel-rebound') harness.set({ composerModelGroups: [] })
      })
      registryMock.getProvider.mockReturnValue({ cancelQueuedTurn: cancel })
      const accept = vi.fn(() => true)
      const result = await makeActions(harness).restoreQueuedMessage(row.id, accept)
      if (scenario === 'matched' || scenario === 'refresh') {
        expect(result?.accountId).toBe(row.accountId)
        expect(cancel).toHaveBeenCalledWith('thr-1', row.deliveryTurnId)
        expect(accept).toHaveBeenCalledOnce()
        expect(harness.get().queuedMessages).toEqual([])
      } else {
        expect(result).toBeNull()
        expect(accept).not.toHaveBeenCalled()
        if (scenario === 'cancel-rebound') {
          expect(queuedMessagesForThread('thr-1')[0]?.editIntent).toBe('restoring')
        } else expect(cancel).not.toHaveBeenCalled()
        if (scenario !== 'switch') expect(harness.get().queuedMessages).toHaveLength(1)
      }
      expect(load).toHaveBeenCalledTimes(scenario === 'matched' || scenario === 'cancel-rebound' ? 0 : 1)
    }
  )

  it('restores plain pending and plan messages, persisting the queue, and rejects missing rows', async () => {
    const harness = makeHarness([
      { id: 'q-plain', text: 'before', deliveryState: 'pending' as const },
      { id: 'q-plan', text: 'internal', displayText: 'visible', mode: 'plan' }
    ])
    const actions = makeActions(harness)

    await expect(actions.restoreQueuedMessage('q-plain', () => true)).resolves.toEqual(
      expect.objectContaining({ id: 'q-plain', text: 'before' })
    )
    expect(harness.get().queuedMessages).toEqual([
      { id: 'q-plan', text: 'internal', displayText: 'visible', mode: 'plan' }
    ])
    expect(queuedMessagesForThread('thr-1')).toMatchObject(harness.get().queuedMessages)

    await expect(actions.restoreQueuedMessage('q-plan', () => true)).resolves.toEqual(
      expect.objectContaining({ id: 'q-plan', text: 'internal', mode: 'plan' })
    )
    expect(harness.get().queuedMessages).toEqual([])
    expect(queuedMessagesForThread('thr-1')).toEqual([])

    await expect(actions.restoreQueuedMessage('missing')).resolves.toBeNull()
    expect(queuedMessagesForThread('thr-1')).toEqual([])
  })

  it('restores an image-bearing queued message, persists the queue, and rejects missing rows', async () => {
    const imageMessage = {
      id: 'q-image',
      text: 'inspect the screenshot',
      deliveryState: 'pending' as const,
      attachmentIds: ['attachment-1'],
      attachments: [{ id: 'attachment-1', kind: 'image' as const, name: 'shot.png' }]
    }
    const harness = makeHarness([imageMessage])
    const actions = makeActions(harness)

    await expect(actions.restoreQueuedMessage('q-image', () => true)).resolves.toEqual({ ...imageMessage, deliveryState: 'paused', editIntent: 'restoring' })
    expect(harness.get().queuedMessages).toEqual([])
    expect(queuedMessagesForThread('thr-1')).toEqual([])

    await expect(actions.restoreQueuedMessage('missing')).resolves.toBeNull()
    expect(queuedMessagesForThread('thr-1')).toEqual([])
  })

  it('cancels the server-side queued turn when restoring an in-flight message', async () => {
    const cancelQueuedTurn = vi.fn().mockResolvedValue(undefined)
    registryMock.getProvider.mockReturnValue({ cancelQueuedTurn })

    const harness = makeHarness([
      {
        id: 'q-flight',
        text: 'in flight',
        deliveryState: 'in_flight' as const,
        deliveryTurnId: 'turn-1',
        deliveryUserMessageItemId: 'item-1'
      }
    ], { activeThreadId: 'thr-1' })
    const actions = makeActions(harness)

    await expect(actions.restoreQueuedMessage('q-flight', () => true)).resolves.toEqual(
      expect.objectContaining({ id: 'q-flight', deliveryTurnId: 'turn-1' })
    )
    expect(cancelQueuedTurn).toHaveBeenCalledWith('thr-1', 'turn-1')
    expect(harness.get().queuedMessages).toEqual([])
  })

  const admitted = {
    id: 'q-recovery', text: 'revise this', deliveryState: 'in_flight' as const,
    deliveryTurnId: 'turn-old', deliveryUserMessageItemId: 'item-old', clientRequestId: 'req-old'
  }
  const failedReceipt = {
    turnId: 'turn-old', clientRequestId: 'req-old', status: 'failed', terminalCode: 'owner_lease_expired'
  }

  it.each(['in_flight', 'cancelling'] as const)('edits a failed turn after restart without cancelling it (%s)', async (state) => {
    const cancelQueuedTurn = vi.fn().mockRejectedValue(new Error('turn is not queued: turn-old'))
    registryMock.getProvider.mockReturnValue({ cancelQueuedTurn })
    const row = state === 'cancelling'
      ? { ...admitted, deliveryState: 'paused' as const, editIntent: 'cancelling' as const }
      : admitted
    const runtime = { busy: true, turnId: 'turn-new' }
    const recovered = reconcileQueuedMessages([row], runtime, [failedReceipt])
    expect(recovered[0]).toMatchObject({ errorCode: 'owner_lease_expired', clientRequestId: 'req-old' })
    expect(recovered[0]?.deliveryState).toBe(state === 'cancelling' ? 'paused' : 'failed')
    expect(recovered[0]?.editIntent).toBe(state === 'cancelling' ? 'restoring' : undefined)
    expect(recovered[0]?.deliveryTurnId).toBeUndefined()
    expect(isPendingQueuedMessage(recovered[0]!)).toBe(false)
    saveQueuedMessagesForThread('thr-1', recovered)
    const harness = makeHarness(recovered, { busy: true, currentTurnId: 'turn-new' })
    const actions = makeActions(harness)
    await expect(actions.restoreQueuedMessage(row.id, () => false)).resolves.toBeNull()
    const saved = queuedMessagesForThread('thr-1')
    expect(saved[0]).toMatchObject({ text: row.text, editIntent: 'restoring' })
    harness.set({ queuedMessages: reconcileQueuedMessages(saved, runtime, [failedReceipt]) })
    const accept = vi.fn(() => true)
    await expect(actions.restoreQueuedMessage(row.id, accept)).resolves.toMatchObject({ text: row.text })
    expect(accept).toHaveBeenCalledOnce()
    expect(cancelQueuedTurn).not.toHaveBeenCalled()
    expect(queuedMessagesForThread('thr-1')).toEqual([])
    expect(harness.get()).toMatchObject({ busy: true, currentTurnId: 'turn-new', queuedMessages: [] })
  })

  it('removes only the local failed draft, leaving the live queue intact', async () => {
    const cancelQueuedTurn = vi.fn().mockRejectedValue(new Error('turn is not queued: turn-old'))
    registryMock.getProvider.mockReturnValue({ cancelQueuedTurn })
    const other = { id: 'other', text: 'keep', deliveryState: 'in_flight' as const, deliveryTurnId: 'turn-other' }
    const harness = makeHarness(reconcileQueuedMessages([admitted, other], { busy: true }, [failedReceipt, { turnId: 'turn-other' }]))
    await makeActions(harness).removeQueuedMessage(admitted.id)
    expect(cancelQueuedTurn).not.toHaveBeenCalled()
    expect(harness.get().queuedMessages).toEqual([other])
  })

  it.each([failedReceipt, { ...failedReceipt, status: 'aborted', terminalCode: 'queue_cancelled' }])(
    'finishes the edit when cancellation races with a confirmed $terminalCode receipt', async (receipt) => {
      const getQueuedTurns = vi.fn(async () => ({ queuedTurns: [], settledTurns: [receipt] }))
      registryMock.getProvider.mockReturnValue({ getQueuedTurns,
        cancelQueuedTurn: vi.fn().mockRejectedValue(new Error('turn is not queued: turn-old')) })
      const harness = makeHarness([admitted])
      const accept = vi.fn(() => true)
      await expect(makeActions(harness).restoreQueuedMessage(admitted.id, accept)).resolves.toMatchObject({ text: admitted.text })
      expect(getQueuedTurns).toHaveBeenCalledWith('thr-1')
      expect(accept).toHaveBeenCalledOnce()
      expect(harness.get().queuedMessages).toEqual([])
      expect(queuedMessagesForThread('thr-1')).toEqual([])
    }
  )

  it.each(['running', 'completed', 'aborted'])('retires a stale queue entry without copying the %s turn back into the composer', async (status) => {
    registryMock.getProvider.mockReturnValue({
      cancelQueuedTurn: vi.fn().mockRejectedValue(new Error('turn is not queued: turn-old')),
      getQueuedTurns: async () => ({ queuedTurns: [], settledTurns: [{ turnId: 'turn-old', status }] })
    })
    const other = { id: 'other', text: 'keep', deliveryState: 'pending' as const }
    const harness = makeHarness([admitted, other])
    const accept = vi.fn(() => true)
    await expect(makeActions(harness).restoreQueuedMessage(admitted.id, accept)).resolves.toBeNull()
    expect(accept).not.toHaveBeenCalled()
    expect(harness.get().queuedMessages).toEqual([other])
    expect(queuedMessagesForThread('thr-1')).toEqual([other])
    expect(harness.get().error).not.toContain('turn-old')
  })

  it('does not infer withdrawal from a conflict or a different failed turn', async () => {
    registryMock.getProvider.mockReturnValue({
      cancelQueuedTurn: vi.fn().mockRejectedValue(new Error('turn is not queued: turn-old')),
      getQueuedTurns: async () => ({ queuedTurns: [], settledTurns: [{ ...failedReceipt, turnId: 'wrong' }] })
    })
    const harness = makeHarness([admitted])
    const accept = vi.fn(() => true)
    await expect(makeActions(harness).restoreQueuedMessage(admitted.id, accept)).resolves.toBeNull()
    expect(accept).not.toHaveBeenCalled()
    expect(queuedMessagesForThread('thr-1')[0]).toMatchObject({ text: admitted.text, editIntent: 'cancelling' })
    expect(harness.get().error).not.toContain('turn-old')
  })

  it('keeps an unconfirmed draft offline and lets the next edit finish the withdrawal', async () => {
    const cancelQueuedTurn = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(undefined)
    registryMock.getProvider.mockReturnValue({ cancelQueuedTurn, getQueuedTurns: vi.fn().mockRejectedValue(new Error('offline')) })
    const harness = makeHarness([admitted])
    const accept = vi.fn(() => true)
    const actions = makeActions(harness)
    await expect(actions.restoreQueuedMessage(admitted.id, accept)).resolves.toBeNull()
    expect(accept).not.toHaveBeenCalled()
    const saved = queuedMessagesForThread('thr-1')
    expect(saved[0]).toMatchObject({ deliveryTurnId: admitted.deliveryTurnId, text: admitted.text, editIntent: 'cancelling' })
    expect(isPendingQueuedMessage(saved[0]!)).toBe(false)
    harness.set({ queuedMessages: saved })
    await expect(actions.restoreQueuedMessage(admitted.id, accept)).resolves.toMatchObject({ text: admitted.text })
    expect(accept).toHaveBeenCalledOnce()
    expect(queuedMessagesForThread('thr-1')).toEqual([])
  })

  it('requires withdrawal if a locally failed submission was actually admitted', async () => {
    const cancelQueuedTurn = vi.fn(async () => undefined)
    registryMock.getProvider.mockReturnValue({ cancelQueuedTurn })
    const local = { id: admitted.id, text: admitted.text, clientRequestId: 'req-old', deliveryState: 'failed' as const }
    const recovered = reconcileQueuedMessages([local], { busy: true }, [{ turnId: 'turn-old', clientRequestId: 'req-old' }])
    const harness = makeHarness(recovered)
    await makeActions(harness).restoreQueuedMessage(local.id, () => true)
    expect(cancelQueuedTurn).toHaveBeenCalledWith('thr-1', 'turn-old')
  })

  it('does not restore a message whose runtime cancellation was not confirmed', async () => {
    registryMock.getProvider.mockReturnValue({
      cancelQueuedTurn: vi.fn().mockRejectedValue(new Error('queued turn not found'))
    })

    const harness = makeHarness([
      {
        id: 'q-flight',
        text: 'in flight',
        deliveryState: 'in_flight' as const,
        deliveryTurnId: 'turn-1'
      }
    ], { activeThreadId: 'thr-1' })
    const actions = makeActions(harness)

    await expect(actions.restoreQueuedMessage('q-flight')).resolves.toBeNull()
    expect(harness.get().error).toBe('queued turn not found')
    expect(harness.get().queuedMessages).toHaveLength(1)
  })

  it('surfaces a non-not-found cancel failure', async () => {
    registryMock.getProvider.mockReturnValue({
      cancelQueuedTurn: vi.fn().mockRejectedValue(new Error('boom'))
    })

    const harness = makeHarness([
      {
        id: 'q-flight',
        text: 'in flight',
        deliveryState: 'in_flight' as const,
        deliveryTurnId: 'turn-1'
      }
    ], { activeThreadId: 'thr-1' })
    const actions = makeActions(harness)

    await expect(actions.restoreQueuedMessage('q-flight')).resolves.toBeNull()
    expect(harness.get().error).toBe('boom')
    expect(harness.get().queuedMessages).toHaveLength(1)
  })

  it('retains cancelled payload until composer accepts, including after reconciliation', async () => {
    const cancelQueuedTurn = vi.fn(async () => undefined)
    registryMock.getProvider.mockReturnValue({ cancelQueuedTurn })
    const harness = makeHarness([{ id: 'edit', text: 'keep', deliveryState: 'in_flight', deliveryTurnId: 'turn-1' }])
    const actions = makeActions(harness)
    await expect(actions.restoreQueuedMessage('edit', () => false)).resolves.toBeNull()
    const saved = queuedMessagesForThread('thr-1')
    expect(saved[0]?.editIntent).toBe('restoring')
    expect(isPendingQueuedMessage(saved[0]!)).toBe(false)
    const recovered = reconcileQueuedMessages(saved, { busy: false }, [
      { turnId: 'turn-1', status: 'aborted', terminalCode: 'queue_cancelled' }
    ])
    expect(recovered).toHaveLength(1)
    harness.set({ queuedMessages: recovered })
    await expect(actions.restoreQueuedMessage('edit', () => true)).resolves.toBeTruthy()
    expect(cancelQueuedTurn).toHaveBeenCalledOnce()
    expect(queuedMessagesForThread('thr-1')).toEqual([])
  })

  it('does not cancel when durable handoff storage fails', async () => {
    const cancelQueuedTurn = vi.fn(async () => undefined)
    registryMock.getProvider.mockReturnValue({ cancelQueuedTurn })
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => { throw new Error('quota') } })
    const harness = makeHarness([{ id: 'edit', text: 'keep', deliveryState: 'in_flight', deliveryTurnId: 'turn-1' }])
    await expect(makeActions(harness).restoreQueuedMessage('edit', () => true)).resolves.toBeNull()
    expect(cancelQueuedTurn).not.toHaveBeenCalled()
    expect(harness.get().queuedMessages).toHaveLength(1)
  })

  it('keeps a thread-scoped restore when the user switches threads during cancel', async () => {
    const harness = makeHarness([{ id: 'edit', text: 'keep', deliveryState: 'in_flight', deliveryTurnId: 'turn-1' }])
    registryMock.getProvider.mockReturnValue({ cancelQueuedTurn: async () => {
      harness.set({ activeThreadId: 'thr-2', queuedMessages: [] })
    } })
    const accept = vi.fn(() => true)
    await expect(makeActions(harness).restoreQueuedMessage('edit', accept)).resolves.toBeNull()
    expect(accept).not.toHaveBeenCalled()
    expect(queuedMessagesForThread('thr-1')[0]?.editIntent).toBe('restoring')
    expect(harness.get().queuedMessages).toEqual([])
  })

  it('cancels the server-side queued turn when removing a runtime-owned paused message', async () => {
    const cancelQueuedTurn = vi.fn().mockResolvedValue(undefined)
    registryMock.getProvider.mockReturnValue({ cancelQueuedTurn })

    const harness = makeHarness([
      {
        id: 'q-paused',
        text: 'paused follow-up',
        deliveryState: 'paused' as const,
        deliveryTurnId: 'turn-1',
        clientRequestId: 'req-1'
      }
    ], { activeThreadId: 'thr-1' })
    const actions = makeActions(harness)

    await actions.removeQueuedMessage('q-paused')
    expect(cancelQueuedTurn).toHaveBeenCalledWith('thr-1', 'turn-1')
    expect(harness.get().queuedMessages).toEqual([])
  })

  it('cancels a just-admitted turn when the row was removed mid-drain', async () => {
    const cancelQueuedTurn = vi.fn().mockResolvedValue(undefined)
    registryMock.getProvider.mockReturnValue({ cancelQueuedTurn })

    const harness = makeHarness(
      [{ id: 'q-race', text: 'race row', deliveryState: 'pending' as const }],
      { activeThreadId: 'thr-1' }
    )
    const actions = makeActions(harness)
    const send = vi.fn(async () => {
      // Mid-send the user removes the row; the submission path re-adds it
      // with the admitted turn marker (upsert by id).
      await actions.removeQueuedMessage('q-race')
      harness.set({
        queuedMessages: [{
          id: 'q-race',
          text: 'race row',
          deliveryState: 'in_flight' as const,
          deliveryTurnId: 'turn-admitted',
          deliveryUserMessageItemId: 'item-1'
        }]
      })
      return true
    })
    harness.get().sendMessage = send

    await actions.drainQueuedMessages()
    expect(cancelQueuedTurn).toHaveBeenCalledWith('thr-1', 'turn-admitted')
    expect(harness.get().queuedMessages).toEqual([])
  })

  it('retains a failed provisional admission instead of retrying it into deletion', async () => {
    let state = {
      busy: false,
      error: null,
      queuedMessages: [{
        id: 'q-provisional',
        text: 'create the first design document',
        clientRequestId: 'request-settled',
        waitForRuntimeAdmission: true,
        deliveryState: 'failed' as const
      }]
    } as ChatState
    const set: ChatStoreSet = (partial) => {
      const update = typeof partial === 'function' ? partial(state) : partial
      state = { ...state, ...update }
    }
    const get: ChatStoreGet = () => state
    const persistActiveQueuedMessages = vi.fn()
    const actions = createThreadQueueActions(
      { set, get, sseAbortRef: { current: null } } as StoreActionContext,
      { persistActiveQueuedMessages } as unknown as ThreadActionRuntime
    )

    await expect(actions.guideQueuedMessage('q-provisional')).resolves.toBe(false)
    expect(state.queuedMessages).toEqual([
      expect.objectContaining({
        id: 'q-provisional',
        deliveryState: 'failed',
        waitForRuntimeAdmission: true
      })
    ])
    expect(state.error).toBeTruthy()
    expect(persistActiveQueuedMessages).not.toHaveBeenCalled()
  })
})
