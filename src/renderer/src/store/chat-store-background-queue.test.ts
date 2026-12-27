import { stubTermReference } from '../term-learning/term-reference.test-helpers'
import { createPaperTurnContext } from '@shared/paper/paper-turn-context'
import { webcrypto } from 'node:crypto'
import { setProductCapture } from '../product-analytics/client'
import { beginWorkSubmission, clearWorkAnalytics, noteWorkTurnCompleted, noteWorkVisibleFeedback } from '../product-analytics/work'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defaultClawSettings } from '@shared/app-settings'
import type { AgentProvider } from '../agent/types'
import { rendererRuntimeClient } from '../agent/runtime-client'
import type { ChatState } from './chat-store-types'
import { drainBackgroundQueuedMessage } from './chat-store-background-queue'
import { queuedMessagesForThread, saveQueuedMessagesForThread } from './queued-message-persistence'
import { threadActionSharedState } from './chat-store-thread-actions-support'

class MemoryStorage {
  private readonly values = new Map<string, string>()
  getItem(key: string): string | null { return this.values.get(key) ?? null }
  setItem(key: string, value: string): void { this.values.set(key, value) }
  removeItem(key: string): void { this.values.delete(key) }
}

function harness() {
  let state = {
    activeThreadId: 'thread-b',
    busy: true,
    blocks: [{ kind: 'assistant', id: 'b-live', text: 'working in B' }],
    queuedMessages: [{ id: 'b-queued', text: 'B follow-up', deliveryState: 'pending' }],
    threads: [
      { id: 'thread-a', title: 'A', updatedAt: '', model: 'auto', mode: 'agent', status: 'idle' },
      { id: 'thread-b', title: 'B', updatedAt: '', model: 'auto', mode: 'agent', status: 'running' }
    ],
    clawChannels: []
  } as unknown as ChatState
  return {
    get: () => state,
    set: (partial: Partial<ChatState> | ((current: ChatState) => Partial<ChatState>)) => {
      const patch = typeof partial === 'function' ? partial(state) : partial
      state = { ...state, ...patch }
    }
  }
}

function provider(sendUserMessage: AgentProvider['sendUserMessage']): AgentProvider {
  return {
    sendUserMessage,
    getThreadDetail: vi.fn(),
    getThreadState: vi.fn(async () => ({ status: 'idle', updatedAt: '', latestSeq: 1 }))
  } as unknown as AgentProvider
}

describe('background queued message delivery', () => {
  beforeEach(() => {
    rendererRuntimeClient.invalidateSettings()
    const storage = new MemoryStorage()
    vi.stubGlobal('window', {
      localStorage: storage,
      kunGui: {
        getSettings: vi.fn(async () => ({
          workspaceRoot: '/workspace/project',
          checkpointCleanup: { createEnabled: false },
          claw: defaultClawSettings()
        }))
      }
    })
    threadActionSharedState.drainingQueuedMessageThreadIds.clear()
  })

  afterEach(() => {
    setProductCapture(false); clearWorkAnalytics()
    rendererRuntimeClient.invalidateSettings()
    vi.unstubAllGlobals()
    threadActionSharedState.drainingQueuedMessageThreadIds.clear()
  })

  it.each([false, true])('rechecks the inactive project’s glossary without freezing it in the queue (off=%s)', async off => {
    const h = harness()
    const { text, reference, disable } = stubTermReference('/projects/a')
    h.get().threads[0].workspace = '/projects/a'
    h.get().workspaceRoot = '/projects/b'
    saveQueuedMessagesForThread('thread-a', [{ id: 'q-term', text, deliveryState: 'pending', termReference: reference }])
    if (off) disable()
    const sendUserMessage = vi.fn(async () => ({ threadId: 'thread-a', turnId: 'term-turn' }))
    await drainBackgroundQueuedMessage({ threadId: 'thread-a', provider: provider(sendUserMessage), set: h.set, get: h.get })
    expect(sendUserMessage).toHaveBeenCalledWith('thread-a', off ? text : expect.stringContaining('圆角半径'),
      expect.objectContaining({ displayText: text, enqueueIfBusy: true }))
    expect(JSON.stringify(queuedMessagesForThread('thread-a'))).not.toContain('圆角半径')
  })

  it('keeps Work request attribution on the admitted background thread after navigation', async () => {
    const track = vi.fn(async (_event: unknown, _epoch?: string) => {})
    Object.assign(window.kunGui!, { productAnalytics: { track } })
    vi.stubGlobal('crypto', webcrypto)
    setProductCapture(true, '0a937dda-cee5-462d-9fca-5abc6f514efd')
    const submission = beginWorkSubmission()!
    saveQueuedMessagesForThread('thread-a', [{ id: 'q-work', text: 'Private prompt', deliveryState: 'pending',
      agentSurface: 'write', clientRequestId: submission.clientRequestId }])
    const h = harness()
    const sendUserMessage = vi.fn(async () => ({ threadId: 'thread-a', turnId: 'work-turn' }))
    await drainBackgroundQueuedMessage({ threadId: 'thread-a', provider: provider(sendUserMessage), set: h.set, get: h.get })
    noteWorkVisibleFeedback('thread-b', 'work-turn', 'text', true)
    noteWorkTurnCompleted('thread-a', 'work-turn')
    noteWorkVisibleFeedback('thread-a', 'work-turn', 'text', true)
    await vi.waitFor(() => expect(track).toHaveBeenCalledTimes(4))
    expect(sendUserMessage).toHaveBeenCalledWith('thread-a', 'Private prompt', expect.objectContaining({ clientRequestId: submission.clientRequestId }))
    expect(h.get().activeThreadId).toBe('thread-b')
    expect(track.mock.calls.map(([event]) => (event as { name: string }).name)).toEqual(['work_task_submitted', 'work_submission_finished', 'work_feedback_presented', 'result_presented'])
    expect(JSON.stringify(track.mock.calls)).not.toContain('Private prompt')
  })

  it('keeps frozen paper policy when draining an inactive conversation', async () => {
    const paperContext = createPaperTurnContext({ version: 1, scope: 'current-paper', privacy: 'model-provider',
      purpose: 'Explain', providerId: 'api', model: 'model', maxModelRequests: 1,
      sources: [{ paperId: 'p1', title: 'Frozen', text: 'Evidence' }] })
    saveQueuedMessagesForThread('thread-a', [{ id: 'q-paper', text: 'Question', deliveryState: 'pending',
      agentSurface: 'write', model: 'model', providerId: 'api', paperContext }])
    const h = harness()
    const sendUserMessage = vi.fn(async () => ({ threadId: 'thread-a', turnId: 'paper-turn' }))
    await drainBackgroundQueuedMessage({ threadId: 'thread-a', provider: provider(sendUserMessage),
      set: h.set, get: h.get, onTurnStarted: vi.fn() })
    expect(sendUserMessage).toHaveBeenCalledWith('thread-a', 'Question', expect.objectContaining({ paperContext }))
    expect((sendUserMessage.mock.calls[0] as unknown as [string, string, object])?.[2]).not.toHaveProperty('workspaceCheckpointRequestId')
    expect(h.get().activeThreadId).toBe('thread-b')
  })

  it('sends A next queued message after A completes without mutating active B', async () => {
    saveQueuedMessagesForThread('thread-a', [
      {
        id: 'q-finished',
        text: 'already sent',
        deliveryState: 'in_flight',
        deliveryTurnId: 'turn-a-1'
      },
      {
        id: 'q-next',
        text: 'send this next',
        clientRequestId: 'turn-client-next',
        guiCodeLearning: false,
        deliveryState: 'pending',
        mode: 'agent',
        orchestration: 'direct',
        model: 'model-a',
        providerId: 'provider-a',
        reasoningEffort: 'high',
        approvalPolicy: 'on-request',
        sandboxMode: 'workspace-write',
        approvalReviewer: 'agent',
        attachmentIds: ['att-a']
      }
    ])
    const h = harness()
    const before = {
      activeThreadId: h.get().activeThreadId,
      busy: h.get().busy,
      blocks: h.get().blocks,
      queuedMessages: h.get().queuedMessages
    }
    const sendUserMessage = vi.fn(async () => ({
      threadId: 'thread-a',
      turnId: 'turn-a-2',
      userMessageItemId: 'user-a-2'
    }))
    const onTurnStarted = vi.fn()

    const result = await drainBackgroundQueuedMessage({
      threadId: 'thread-a',
      completedTurnId: 'turn-a-1',
      provider: provider(sendUserMessage),
      set: h.set,
      get: h.get,
      onTurnStarted
    })

    expect(result).toEqual({ status: 'accepted', turnId: 'turn-a-2' })
    expect(sendUserMessage).toHaveBeenCalledWith(
      'thread-a',
      expect.stringContaining('send this next'),
      expect.objectContaining({
        clientRequestId: 'turn-client-next',
        guiCodeLearning: false,
        model: 'model-a',
        providerId: 'provider-a',
        reasoningEffort: 'high',
        approvalPolicy: 'on-request',
        sandboxMode: 'workspace-write',
        approvalReviewer: 'agent',
        attachmentIds: ['att-a']
      })
    )
    expect(onTurnStarted).toHaveBeenCalledWith('turn-a-2')
    expect(h.get()).toMatchObject(before)
    expect(queuedMessagesForThread('thread-a')).toEqual([
      expect.objectContaining({
        id: 'q-next',
        deliveryState: 'in_flight',
        deliveryTurnId: 'turn-a-2',
        deliveryUserMessageItemId: 'user-a-2'
      })
    ])
  })

  it('preserves messages added while the background admission request is in flight', async () => {
    saveQueuedMessagesForThread('thread-a', [
      { id: 'q-1', text: 'first', clientRequestId: 'turn-first', deliveryState: 'pending' }
    ])
    const h = harness()
    let resolveSend!: (value: { threadId: string; turnId: string }) => void
    const sendUserMessage = vi.fn(() => new Promise<{ threadId: string; turnId: string }>((resolve) => {
      resolveSend = resolve
    }))
    const sending = drainBackgroundQueuedMessage({
      threadId: 'thread-a',
      provider: provider(sendUserMessage),
      set: h.set,
      get: h.get
    })
    await vi.waitFor(() => expect(sendUserMessage).toHaveBeenCalledOnce())
    saveQueuedMessagesForThread('thread-a', [
      ...queuedMessagesForThread('thread-a'),
      { id: 'q-2', text: 'second', deliveryState: 'pending' }
    ])
    resolveSend({ threadId: 'thread-a', turnId: 'turn-a-1' })
    await sending

    expect(queuedMessagesForThread('thread-a').map((message) => [message.id, message.deliveryState])).toEqual([
      ['q-1', 'in_flight'],
      ['q-2', 'pending']
    ])
  })

  it('marks deterministic preparation failures instead of leaving starting items stuck', async () => {
    saveQueuedMessagesForThread('thread-a', [
      { id: 'q-settings', text: 'later', deliveryState: 'pending' }
    ])
    const h = harness()
    rendererRuntimeClient.invalidateSettings()
    vi.mocked(window.kunGui.getSettings).mockResolvedValueOnce({
      workspaceRoot: '/workspace/project',
      checkpointCleanup: { createEnabled: true },
      claw: defaultClawSettings()
    } as never)
    window.kunGui.createGitCheckpoint = vi.fn(() => {
      throw new Error(JSON.stringify({ code: 'task_surface_locked', message: 'bad checkpoint' }))
    }) as never

    const result = await drainBackgroundQueuedMessage({
      threadId: 'thread-a',
      provider: provider(vi.fn()),
      set: h.set,
      get: h.get
    })

    expect(result).toEqual({ status: 'failed' })
    expect(queuedMessagesForThread('thread-a')).toEqual([
      expect.objectContaining({ id: 'q-settings', deliveryState: 'failed' })
    ])
  })

  it('sends only one pending item per completed background turn', async () => {
    saveQueuedMessagesForThread('thread-a', [
      { id: 'q-1', text: 'first', deliveryState: 'pending' },
      { id: 'q-2', text: 'second', deliveryState: 'pending' }
    ])
    const h = harness()
    const sendUserMessage = vi.fn(async () => ({ threadId: 'thread-a', turnId: 'turn-a-1' }))

    await drainBackgroundQueuedMessage({
      threadId: 'thread-a',
      provider: provider(sendUserMessage),
      set: h.set,
      get: h.get
    })

    expect(sendUserMessage).toHaveBeenCalledOnce()
    expect(queuedMessagesForThread('thread-a').map((message) => [message.id, message.deliveryState])).toEqual([
      ['q-1', 'in_flight'],
      ['q-2', 'pending']
    ])
  })

  it('returns a busy rejection to pending and keeps it durable', async () => {
    saveQueuedMessagesForThread('thread-a', [
      { id: 'q-busy', text: 'later', clientRequestId: 'turn-busy', deliveryState: 'pending' }
    ])
    const h = harness()
    const busyProvider = provider(vi.fn(async () => {
      throw new Error(JSON.stringify({ code: 'thread_busy', message: 'busy' }))
    }))
    vi.mocked(busyProvider.getThreadState).mockResolvedValue({
      status: 'running', updatedAt: '', latestSeq: 2, latestTurnId: 'turn-live', latestTurnStatus: 'running'
    })
    const onTurnStarted = vi.fn()

    const result = await drainBackgroundQueuedMessage({
      threadId: 'thread-a',
      provider: busyProvider,
      set: h.set,
      get: h.get,
      onTurnStarted
    })

    expect(result).toEqual({ status: 'busy' })
    expect(queuedMessagesForThread('thread-a')).toEqual([
      expect.objectContaining({ id: 'q-busy', deliveryState: 'pending' })
    ])
    expect(onTurnStarted).toHaveBeenCalledWith('turn-live')
  })
})
