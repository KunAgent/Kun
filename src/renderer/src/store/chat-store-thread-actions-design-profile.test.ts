import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DesignTaskProfileInput } from '../agent/design-task-profile'
import type { AgentProvider, NormalizedThread } from '../agent/types'
import { rendererRuntimeClient } from '../agent/runtime-client'
import type { ChatState, ChatStoreGet, ChatStoreSet } from './chat-store-types'
import { designTurnFixture, workspaceRoot } from '../design/design-turn-admission.test-helpers'
import { buildDesignPreviewSkeleton } from '../design/design-preview-file'
import { buildSvgArtifactSkeleton } from '../design/svg/svg-skeleton'
import { useDesignWorkspaceStore } from '../design/design-workspace-store'
import { flushPendingDocumentsIndexes } from '../design/design-document-persistence'
import { drainBackgroundQueuedMessage } from './chat-store-background-queue'
import { queuedMessagesForThread, saveQueuedMessagesForThread } from './queued-message-persistence'

const registryMock = vi.hoisted(() => ({ getProvider: vi.fn() }))

vi.mock('../agent/registry', () => ({ getProvider: registryMock.getProvider }))

import { createThreadActions } from './chat-store-thread-actions'

function designThread(): NormalizedThread {
  return {
    id: 'thr_design',
    title: 'Design task',
    updatedAt: '2026-08-12T00:00:00.000Z',
    model: 'deepseek-v4-pro',
    mode: 'agent',
    workspace: '/workspace/deepseek-gui',
    status: 'running',
    agentSurface: 'code'
  }
}

function buildHarness(): {
  actions: ReturnType<typeof createThreadActions>
  state: ChatState
  set: ChatStoreSet
  get: ChatStoreGet
} {
  let state = {
    activeThreadId: 'thr_design',
    blocks: [],
    busy: true,
    clawChannels: [],
    codeWorkspaceRoots: [],
    composerModel: 'deepseek-v4-pro',
    composerMode: 'agent',
    composerOrchestration: 'direct',
    composerProviderId: 'deepseek',
    currentTurnId: 'turn_running',
    currentTurnOrchestration: 'direct',
    currentTurnUserId: 'user_running',
    error: null,
    extensionComposerContexts: [],
    lastSeq: 0,
    loadComposerModels: vi.fn(async () => undefined),
    queuedMessages: [],
    recoverActiveTurn: vi.fn(async () => true),
    refreshThreads: vi.fn(async () => undefined),
    route: 'chat',
    runtimeConnection: 'ready',
    turnDurationByUserId: {},
    turnReasoningFirstAtByUserId: {},
    turnReasoningLastAtByUserId: {},
    turnStartedAtByUserId: {},
    threads: [designThread()]
  } as unknown as ChatState
  const set: ChatStoreSet = (partial) => {
    const update = typeof partial === 'function' ? partial(state) : partial
    Object.assign(state, update)
  }
  const get: ChatStoreGet = () => state
  const actions = createThreadActions({ set, get, sseAbortRef: { current: null } })
  state.sendMessage = actions.sendMessage
  return { actions, state, set, get }
}

describe('queued Design profile delivery', () => {
  beforeEach(() => {
    rendererRuntimeClient.invalidateSettings()
    registryMock.getProvider.mockReset()
  })

  afterEach(() => {
    rendererRuntimeClient.invalidateSettings()
    vi.unstubAllGlobals()
  })

  it('freezes profile and document target through queueing and retry delivery', async () => {
    const sendUserMessage = vi.fn(async () => ({
      threadId: 'thr_design',
      turnId: 'turn_design',
      userMessageItemId: 'user_design',
      agentSurface: 'design' as const,
      threadAgentSurface: 'code' as const
    }))
    registryMock.getProvider.mockReturnValue({
      connect: vi.fn(async () => undefined),
      sendUserMessage,
      subscribeThreadEvents: vi.fn(async () => undefined)
    })
    vi.stubGlobal('window', {
      kunGui: {
        getSettings: vi.fn(async () => ({
          agents: { kun: { providerId: 'deepseek', model: 'deepseek-v4-pro' } },
          workspaceRoot: '/workspace/deepseek-gui',
          codePromptPrefix: '',
          chatWelcomeMessage: ''
        })),
        workspaceDirectoryExists: vi.fn(async () => true),
        logError: vi.fn(async () => undefined)
      }
    })
    const { actions, state } = buildHarness()
    const designDocumentTarget = { documentId: 'doc_design', boardArtifactId: 'board_design' }
    const designProfile: DesignTaskProfileInput = {
      version: 1,
      documentTarget: { ...designDocumentTarget },
      outputMedium: 'image',
      target: 'app',
      preset: 'ios',
      context: { tone: ['bold'], brandColor: '#ff3366' }
    }
    const designImagePlacementTarget = {
      shapeId: 'hero_holder', expectedHolderKind: 'implicit-rect' as const
    }

    await expect(actions.sendMessage('Generate a poster', 'agent', {
      agentSurface: 'design',
      expectedThreadId: 'thr_design',
      designProfile,
      designDocumentTarget,
      designImagePlacementTarget
    })).resolves.toBe(true)

    expect(state.queuedMessages[0]).toMatchObject({
      designProfile: {
        documentTarget: { documentId: 'doc_design', boardArtifactId: 'board_design' },
        outputMedium: 'image',
        context: { tone: ['bold'] }
      },
      designDocumentTarget: { documentId: 'doc_design', boardArtifactId: 'board_design' },
      designImagePlacementTarget: {
        shapeId: 'hero_holder', expectedHolderKind: 'implicit-rect'
      }
    })

    // The busy send was admitted to the runtime queue in one shot; the
    // frozen design snapshot ships with that single admission request.
    expect(sendUserMessage).toHaveBeenCalledTimes(1)
    expect(sendUserMessage).toHaveBeenCalledWith(
      'thr_design',
      expect.any(String),
      expect.objectContaining({
        agentSurface: 'design',
        enqueueIfBusy: true,
        designProfile: expect.objectContaining({
          outputMedium: 'image',
          documentTarget: { documentId: 'doc_design', boardArtifactId: 'board_design' },
          context: expect.objectContaining({ tone: ['bold'] })
        }),
        designDocumentTarget: { documentId: 'doc_design', boardArtifactId: 'board_design' },
        designImagePlacementTarget: {
          shapeId: 'hero_holder', expectedHolderKind: 'implicit-rect'
        }
      })
    )
    expect(state.threads[0]?.agentSurface).toBe('code')
  })

  it('does not resolve a first Design queue submission before runtime admission', async () => {
    const sendUserMessage = vi.fn(async () => ({
      threadId: 'thr_design',
      turnId: 'turn_design',
      userMessageItemId: 'user_design',
      agentSurface: 'design' as const,
      threadAgentSurface: 'code' as const
    }))
    registryMock.getProvider.mockReturnValue({
      connect: vi.fn(async () => undefined),
      sendUserMessage,
      subscribeThreadEvents: vi.fn(async () => undefined)
    })
    vi.stubGlobal('window', {
      kunGui: {
        getSettings: vi.fn(async () => ({
          agents: { kun: { providerId: 'deepseek', model: 'deepseek-v4-pro' } },
          workspaceRoot: '/workspace/deepseek-gui',
          codePromptPrefix: '',
          chatWelcomeMessage: ''
        })),
        workspaceDirectoryExists: vi.fn(async () => true),
        logError: vi.fn(async () => undefined)
      }
    })
    const { actions, state } = buildHarness()
    const target = { documentId: 'doc_design', boardArtifactId: 'board_design' }
    const sending = actions.sendMessage('Generate a poster', 'agent', {
      agentSurface: 'design',
      expectedThreadId: 'thr_design',
      designProfile: {
        version: 1,
        documentTarget: target,
        outputMedium: 'image',
        target: 'web',
        preset: 'none',
        context: { tone: [] }
      },
      designDocumentTarget: target,
      waitForRuntimeAdmission: true
    })
    let settled = false
    void sending.then(() => { settled = true })

    await vi.waitFor(() => expect(state.queuedMessages).toHaveLength(1))
    expect(settled).toBe(false)
    expect(state.queuedMessages[0]).toMatchObject({ waitForRuntimeAdmission: true })

    state.busy = false
    state.currentTurnId = null
    state.currentTurnUserId = null
    await actions.drainQueuedMessages()

    await expect(sending).resolves.toBe(true)
    expect(sendUserMessage).toHaveBeenCalledOnce()
  })

  it('rejects an admission waiter when its queued first Design send is removed', async () => {
    registryMock.getProvider.mockReturnValue({})
    vi.stubGlobal('window', {
      kunGui: {
        workspaceDirectoryExists: vi.fn(async () => true)
      }
    })
    const { actions, state } = buildHarness()
    const target = { documentId: 'doc_design', boardArtifactId: 'board_design' }
    const sending = actions.sendMessage('Generate a poster', 'agent', {
      agentSurface: 'design',
      expectedThreadId: 'thr_design',
      designProfile: {
        version: 1,
        documentTarget: target,
        outputMedium: 'image',
        target: 'web',
        preset: 'none',
        context: { tone: [] }
      },
      designDocumentTarget: target,
      waitForRuntimeAdmission: true
    })

    await vi.waitFor(() => expect(state.queuedMessages).toHaveLength(1))
    actions.removeQueuedMessage(state.queuedMessages[0]!.id)

    await expect(sending).resolves.toBe(false)
    expect(state.queuedMessages).toEqual([])
  })

  it('rejects and removes a queued first Design send after definitive admission failure', async () => {
    const sendUserMessage = vi.fn(async () => {
      throw new Error('HTTP 409 design_profile_locked')
    })
    registryMock.getProvider.mockReturnValue({
      connect: vi.fn(async () => undefined),
      sendUserMessage
    })
    vi.stubGlobal('window', {
      kunGui: {
        getSettings: vi.fn(async () => ({
          agents: { kun: { providerId: 'deepseek', model: 'deepseek-v4-pro' } },
          workspaceRoot: '/workspace/deepseek-gui',
          codePromptPrefix: '',
          chatWelcomeMessage: ''
        })),
        workspaceDirectoryExists: vi.fn(async () => true),
        logError: vi.fn(async () => undefined)
      }
    })
    const { actions, state } = buildHarness()
    const target = { documentId: 'doc_design', boardArtifactId: 'board_design' }
    const sending = actions.sendMessage('Generate a poster', 'agent', {
      agentSurface: 'design',
      expectedThreadId: 'thr_design',
      designProfile: {
        version: 1,
        documentTarget: target,
        outputMedium: 'image',
        target: 'web',
        preset: 'none',
        context: { tone: [] }
      },
      designDocumentTarget: target,
      waitForRuntimeAdmission: true
    })
    await vi.waitFor(() => expect(state.queuedMessages).toHaveLength(1))

    state.busy = false
    state.currentTurnId = null
    state.currentTurnUserId = null
    await actions.drainQueuedMessages()

    await expect(sending).resolves.toBe(false)
    expect(sendUserMessage).toHaveBeenCalledOnce()
    expect(state.queuedMessages).toEqual([])
  })
})

// Exercise submitDesignTurn -> createThreadActions -> the real admission fence.
// Only disk, browser storage and the model provider are replaced.
function designQueue(kind: 'html' | 'svg' = 'html', pending = false) {
  const f = designTurnFixture(kind, pending)
  const { actions, state, set, get } = buildHarness()
  const threadId = state.threads[0].id
  state.threads[0].workspace = workspaceRoot
  const storage = new Map<string, string>()
  Object.assign(window, { localStorage: {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key)
  } })
  Object.assign(f.api, {
    getSettings: async () => ({
      agents: { kun: { providerId: 'deepseek', model: 'deepseek-v4-pro' } },
      workspaceRoot, codePromptPrefix: '', chatWelcomeMessage: '', checkpointCleanup: { createEnabled: false }
    }),
    workspaceDirectoryExists: async () => true,
    logError: vi.fn(async () => undefined)
  })
  const calls: string[] = []
  const provider = {
    connect: vi.fn(), subscribeThreadEvents: vi.fn(async () => undefined),
    sendUserMessage: vi.fn(async (_id: string, _text: string, opts: { guiDesignArtifact: { relativePath: string } }) => {
      calls.push(opts.guiDesignArtifact.relativePath)
      return { threadId, turnId: `turn_${calls.length}`, userMessageItemId: `user_${calls.length}`, agentSurface: 'design' }
    })
  }
  registryMock.getProvider.mockReturnValue(provider)
  const send = (promptText: string) => f.send(actions.sendMessage, {
    expectedThreadId: threadId, promptText, displayText: promptText,
    designTaskProfileForTarget: documentTarget => ({
      version: 1, documentTarget, outputMedium: 'html', target: 'web', preset: 'none', context: { tone: [] }
    })
  })
  const idle = () => {
    state.busy = false
    state.currentTurnId = null
    state.currentTurnUserId = null
    state.blocks = []
    state.queuedMessages = state.queuedMessages.filter(row => row.deliveryState !== 'in_flight')
  }
  async function drain(background = false) {
    idle()
    if (!background) return actions.drainQueuedMessages()
    saveQueuedMessagesForThread(threadId, state.queuedMessages)
    state.activeThreadId = 'other-thread'
    state.queuedMessages = []
    await drainBackgroundQueuedMessage({ threadId, provider: provider as unknown as AgentProvider, set, get })
    expect(state.queuedMessages).toEqual([])
  }
  return { ...f, actions, state, calls, send, idle, drain, threadId }
}

describe('design reservations with the actual message queue', () => {
  beforeEach(() => { rendererRuntimeClient.invalidateSettings() })
  afterEach(async () => {
    await flushPendingDocumentsIndexes(workspaceRoot)
    useDesignWorkspaceStore.setState(useDesignWorkspaceStore.getInitialState(), true)
    rendererRuntimeClient.invalidateSettings()
    registryMock.getProvider.mockReset()
    vi.unstubAllGlobals()
  })

  it.each(['html', 'svg'] as const)('leases %s V1 once and refreshes V2 from completed V1 at dispatch', async kind => {
    const q = designQueue(kind, true)
    q.files.set(q.path(1), kind === 'html' ? buildDesignPreviewSkeleton(q.path(1))
      : buildSvgArtifactSkeleton({ title: 'Mark', width: 320, height: 240 }))
    q.idle()
    expect((await q.send('First')).status).toBe('sent')
    expect(q.live().versions[0].initialClaimed).toBe(true)
    const second = q.send('Second')
    await vi.waitFor(() => expect(q.state.queuedMessages[0]?.guiDesignArtifact?.relativePath).toBe(q.path(2)))
    expect(q.calls).toEqual([q.path(1)])
    expect(q.state.queuedMessages[0]).not.toHaveProperty('beforeRuntimeAdmission')
    q.files.set(q.path(1), q.source)
    await q.drain()
    expect((await second).status).toBe('sent')
    expect(q.calls).toEqual([q.path(1), q.path(2)])
    expect(q.files.get(q.path(1))).toBe(q.source)
    expect(q.files.get(q.path(2))).toBe(q.source)
    expect(q.live().versions.map(v => v.summary)).toEqual(['Second', 'First'])
  })

  it.each([false, true])('cancels both private copies without touching the brief (reverse=%s)', async reverse => {
    const q = designQueue()
    q.files.set(q.notes, 'Original')
    const first = q.send('First')
    await vi.waitFor(() => expect(q.state.queuedMessages).toHaveLength(1))
    const second = q.send('Second')
    await vi.waitFor(() => expect(q.state.queuedMessages).toHaveLength(2))
    expect(q.state.queuedMessages.map(row => row.guiDesignArtifact?.relativePath)).toEqual([q.path(3), q.path(4)])
    const ids = q.state.queuedMessages.map(row => row.id)
    for (const id of reverse ? ids.reverse() : ids) {
      expect(q.files.get(q.notes)).toBe('Original')
      await q.actions.removeQueuedMessage(id)
    }
    expect((await Promise.all([first, second])).map(row => row.status)).toEqual(['file-error', 'file-error'])
    expect(q.files.get(q.notes)).toBe('Original')
    expect(q.files.has(q.path(3)) || q.files.has(q.path(4))).toBe(false)
    expect(q.calls).toEqual([])
    expect(q.state.queuedMessages).toEqual([])
  })

  describe.each([false, true])('background=%s', background => {
    it('preserves a replacement with identical bytes, even on failed dispatch', async () => {
      const q = designQueue()
      const pending = q.send('Refine')
      await vi.waitFor(() => expect(q.state.queuedMessages).toHaveLength(1))
      q.modified.set(q.path(3), 2)
      await q.drain(background)
      expect((await pending).status).toBe('file-error')
      expect(q.calls).toEqual([])
      expect(q.files.get(q.path(3))).toBe(q.source)
      expect(q.live().versions).toHaveLength(2)
    })

    it('stops an edit if its accepted reference vanished while waiting', async () => {
      const q = designQueue()
      const reference = { ...q.frame, id: 'reference', name: 'Reference',
        embeddedArtifact: { kind: 'html' as const, id: 'page', versionId: 'page-v2' },
        reviewVersions: [{ id: 'page-v2', status: 'accepted' as const }] }
      q.canvas.objects[reference.id] = reference
      q.canvas.objects[q.canvas.rootId].children.push(reference.id)
      const pending = q.send('Refine')
      await vi.waitFor(() => expect(q.state.queuedMessages).toHaveLength(1))
      expect(q.state.queuedMessages[0].text).toContain(q.path(2))
      q.files.delete(q.path(2))
      await q.drain(background)
      expect((await pending).status).toBe('file-error')
      expect(q.calls).toEqual([])
      expect(q.files.has(q.path(3))).toBe(false)
      expect(q.files.get(q.path(1))).toBe(q.source)
    })

    it.each(['deleted source', 'changed source', 'changed copy', 'manual notes'])(
      'checks files immediately before admission: %s', async scenario => {
        const q = designQueue()
        q.files.set(q.notes, 'Original')
        const pending = q.send('Refine')
        await vi.waitFor(() => expect(q.state.queuedMessages).toHaveLength(1))
        if (scenario === 'deleted source') q.files.delete(q.path(1))
        if (scenario === 'changed source') q.files.set(q.path(1), '<html><body>Changed</body></html>')
        if (scenario === 'changed copy') q.files.set(q.path(3), 'Other editor')
        if (scenario === 'manual notes') q.files.set(q.notes, 'Handwritten')
        await q.drain(background)
        const accepted = scenario === 'manual notes'
        expect((await pending).status).toBe(accepted ? 'sent' : 'file-error')
        expect(q.calls).toEqual(accepted ? [q.path(3)] : [])
        expect(q.live().relativePath).toBe(q.path(accepted ? 3 : 2))
        expect(q.files.get(q.notes)).toBe(accepted ? 'Handwritten' : 'Original')
        if (!accepted) {
          expect(q.files.get(q.path(3))).toBe(scenario === 'changed copy' ? 'Other editor' : undefined)
          expect(q.state.queuedMessages).toEqual([])
          expect(queuedMessagesForThread(q.threadId)).toEqual([])
        }
      }
    )
  })
})
