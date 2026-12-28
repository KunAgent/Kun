import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createSideActions,
  teardownAllSideSubscriptions
} from './chat-store-side-actions'
import { DEFAULT_KUN_MODEL } from '@shared/app-settings'
import type { ChatState } from './chat-store-types'
import type { AgentProvider, NormalizedThread, ThreadDetail, ThreadEventSink } from '../agent/types'
import { createMessageQuoteAttachment } from '../lib/message-quote'

type Harness = {
  state: ChatState
  set: (partial: Partial<ChatState> | ((s: ChatState) => Partial<ChatState>)) => void
  get: () => ChatState
  provider: FakeProvider
  actions: ReturnType<typeof createSideActions>
}

class FakeProvider implements AgentProvider {
  readonly id = 'kun' as const
  readonly displayName = 'Fake'
  forkMock = vi.fn()
  sendMock = vi.fn()
  sendGate: Promise<void> | null = null
  deleteMock = vi.fn()
  patchMock = vi.fn()
  interruptMock = vi.fn()
  subscribeMock = vi.fn()
  submitUserInputMock = vi.fn()
  cancelUserInputMock = vi.fn()
  refreshThreadsMock = vi.fn()
  closeSideMock = vi.fn()
  forkFailure: Error | null = null
  getCapabilities() {
    return { interrupt: true, stream: true, approvals: true, attachFiles: false }
  }
  async connect() {}
  async listThreads(): Promise<NormalizedThread[]> {
    return []
  }
  async createThread(): Promise<NormalizedThread> {
    throw new Error('not used')
  }
  async getThreadDetail(): Promise<ThreadDetail> {
    return { blocks: [], latestSeq: 0 }
  }
  async getThreadState() {
    return { status: 'idle', updatedAt: '', latestSeq: 0 }
  }
  async sendUserMessage(
    threadId: string,
    text: string,
    options?: {
      model?: string
      providerId?: string
      accountId?: string
      reasoningEffort?: string
      serviceTier?: 'priority' | 'ultrafast'
      attachmentIds?: string[]
      guiDesignCanvas?: boolean
      guiDesignMode?: boolean
      agentSurface?: 'code' | 'write' | 'design'
      designProfile?: import('../agent/design-task-profile').DesignTaskProfileInput
      designDocumentTarget?: import('../agent/design-task-profile').DesignDocumentTarget
    }
  ) {
    this.sendMock(threadId, text, options)
    if (this.sendGate) await this.sendGate
    return { threadId, turnId: `turn_${threadId}_${Date.now()}` }
  }
  async steerUserMessage() {}
  async interruptTurn(threadId: string, turnId: string) {
    this.interruptMock(threadId, turnId)
  }
  async renameThread() {}
  async archiveThread() {}
  async deleteThread(threadId: string) {
    this.deleteMock(threadId)
  }
  async compactThread() {}
  async forkThread(
    threadId: string,
    options?: {
      relation?: 'primary' | 'fork' | 'side'
      title?: string
      designDocumentTarget?: import('../agent/design-task-profile').DesignDocumentTarget
    }
  ) {
    this.forkMock(threadId, options)
    if (this.forkFailure) throw this.forkFailure
    return {
      id: `side_${threadId}`,
      title: options?.title ?? `${threadId} · side`,
      updatedAt: '2026-06-02T00:00:00.000Z',
      model: 'deepseek-chat',
      mode: 'agent',
      workspace: '/tmp',
      status: 'idle',
      relation: 'side' as const,
      parentThreadId: threadId,
      forkedFromThreadId: threadId,
      forkedFromTitle: 'Parent',
      forkedAt: '2026-06-02T00:00:00.000Z',
      ...(options?.designDocumentTarget
        ? {
            agentSurface: 'design' as const,
            designProfile: {
              version: 1 as const,
              documentTarget: options.designDocumentTarget,
              outputMedium: 'html' as const,
              target: 'app' as const,
              preset: 'ios' as const,
              presetSource: 'explicit' as const,
              context: { tone: ['precise'] },
              lockedAtTurnId: 'turn_lock'
            }
          }
        : {})
    }
  }
  async resumeSession() {
    return { threadId: 'resumed', sessionId: 'sid' }
  }
  async subscribeThreadEvents(
    threadId: string,
    sinceSeq: number,
    sink: ThreadEventSink,
    signal: AbortSignal
  ): Promise<void> {
    this.subscribeMock(threadId, sinceSeq, sink, signal)
    signal.addEventListener('abort', () => {
      // simulate cleanup; the real implementation stops the SSE stream
    })
    return new Promise(() => {
      sink.onSeq(0)
    })
  }
  async submitApprovalDecision() {}
  async submitUserInputResponse(inputId: string, answers: unknown[]) {
    this.submitUserInputMock(inputId, answers)
  }
  async cancelUserInput(inputId: string) {
    this.cancelUserInputMock(inputId)
  }
}

function buildHarness(
  overrides: Partial<ChatState> = {},
  dependencies: Parameters<typeof createSideActions>[1] = {}
): Harness {
  const state: ChatState = {
    route: 'chat',
    settingsReturnRoute: 'chat',
    pluginHostRoute: 'chat',
    settingsSection: 'general',
    initialSetupOpen: false,
    initialSetupMode: 'required',
    workspaceRoot: '/tmp',
    workspaceLabel: '/tmp',
    runtimeConnection: 'ready',
    codeWorkspaceRoots: [],
    threads: [
      {
        id: 'thr_main',
        title: 'Parent',
        updatedAt: '2026-06-02T00:00:00.000Z',
        model: 'deepseek-chat',
        mode: 'agent',
        status: 'idle'
      }
    ],
    threadSearch: '',
    showArchivedThreads: false,
    activeThreadId: 'thr_main',
    blocks: [],
    liveReasoning: '',
    liveAssistant: '',
    lastSeq: 0,
    usageRefreshKey: 0,
    busy: true,
    error: null,
    runtimeErrorDetail: null,
    currentTurnId: 'turn_main',
    currentTurnUserId: 'item_main',
    turnStartedAtByUserId: {},
    turnDurationByUserId: {},
    turnReasoningFirstAtByUserId: {},
    turnReasoningLastAtByUserId: {},
    inspectorSelectedId: null,
    composerModel: 'deepseek-chat',
    composerProviderId: 'deepseek',
    composerPickList: ['deepseek-chat'],
    composerModelGroups: [],
    queuedMessages: [],
    watchTurnCompletion: {},
    unreadThreadIds: {},
    sideConversations: {},
    sidePanel: { open: false, activeSideId: null },
    clawChannels: [],
    activeClawChannelId: '',
    appendLocalClawTurn: () => undefined,
    setError: () => undefined,
    setComposerModel: () => undefined,
    loadComposerModels: async () => undefined,
    setRoute: () => undefined,
    openWrite: async () => undefined,
    openCode: async () => undefined,
    ensureWriteThreadForWorkspace: async () => null,
    createWriteThread: async () => null,
    selectWriteThread: async () => undefined,
    openSettings: () => undefined,
    closeSettings: () => undefined,
    openPlugins: () => undefined,
    openClaw: () => undefined,
    refreshClawChannels: async () => undefined,
    addClawChannel: async () => undefined,
    selectClawChannel: async () => undefined,
    selectClawConversation: async () => undefined,
    deleteClawChannel: async () => undefined,
    resetClawChannelSession: async () => undefined,
    setClawChannelModel: async () => undefined,
    openInitialSetup: () => undefined,
    closeInitialSetup: () => undefined,
    boot: async () => undefined,
    probeRuntime: async () => undefined,
    chooseWorkspace: async () => null,
    clearWorkspace: async () => undefined,
    removeWorkspace: async () => undefined,
    refreshThreads: async () => {
      provider.refreshThreadsMock()
    },
    setThreadSearch: () => undefined,
    setShowArchivedThreads: () => undefined,
    createThread: async () => undefined,
    selectThread: async () => undefined,
    recoverActiveTurn: async () => false,
    sendMessage: async () => false,
    drainQueuedMessages: async () => undefined,
    removeQueuedMessage: () => undefined,
    rewindAndResend: async () => undefined,
    interrupt: async () => undefined,
    renameActiveThread: async () => undefined,
    renameThread: async () => undefined,
    archiveThread: async () => undefined,
    compactActiveThread: async () => undefined,
    forkActiveThread: async () => undefined,
    forkThreadFromTurn: async () => undefined,
    spawnSideConversation: async () => null,
    openSideConversationDraft: () => undefined,
    sendSideMessage: async () => false,
    interruptSide: async () => undefined,
    resolveSideUserInput: async () => undefined,
    setSideInput: () => undefined,
    setSideModel: () => undefined,
    setSideReasoningEffort: () => undefined,
    setSideFastMode: () => undefined,
    setSideAttachments: () => undefined,
    selectSideConversation: () => undefined,
    setSidePanelOpen: () => undefined,
    closeSideConversation: async () => undefined,
    discardSideConversation: async () => undefined,
    promoteSideConversation: async () => undefined,
    resumeSessionIntoThread: async () => null,
    deleteThread: async () => undefined,
    resolveApproval: async () => undefined,
    resolveUserInput: async () => undefined,
    selectInspectorItem: () => undefined,
    applyI18nFromSettings: async () => undefined,
    reloadUiSettings: async () => undefined,
    ...overrides
  } as ChatState
  const set: Harness['set'] = (partial) => {
    const update = typeof partial === 'function' ? partial(state) : partial
    Object.assign(state, update)
  }
  const get: Harness['get'] = () => state
  const provider = new FakeProvider()
  const actions = createSideActions({
    set,
    get,
    getProvider: () => provider,
    t: (key) => key,
    formatRuntimeError: (e) => (e instanceof Error ? e.message : String(e ?? '')),
    shouldOpenSettingsForError: () => false
  }, dependencies)
  return { state, set, get, provider, actions }
}

describe('chat-store-side-actions', () => {
  beforeEach(() => {
    ;(globalThis as { window?: unknown }).window = {
      kunGui: {
        runtimeRequest: vi.fn(async () => ({ ok: true, status: 200, body: '{}' }))
      }
    }
  })
  afterEach(() => {
    teardownAllSideSubscriptions()
    vi.unstubAllGlobals()
    delete (globalThis as { window?: unknown }).window
  })

  it('spawnSideConversation does not change activeThreadId or main busy, even when main is running', async () => {
    const { actions, state, provider } = buildHarness()
    expect(state.activeThreadId).toBe('thr_main')
    expect(state.busy).toBe(true)

    const id = await actions.spawnSideConversation()

    expect(id).toBe('side_thr_main')
    expect(state.activeThreadId).toBe('thr_main')
    expect(state.busy).toBe(true)
    expect(state.sideConversations[id!]).toBeDefined()
    expect(state.sideConversations[id!].parentThreadId).toBe('thr_main')
    expect(state.sidePanel.open).toBe(true)
    expect(state.sidePanel.activeSideId).toBe(id)
    expect(provider.forkMock).toHaveBeenCalledWith('thr_main', { relation: 'side', title: 'Paren · side' })
    // A dedicated subscription was started for the side thread.
    expect(provider.subscribeMock).toHaveBeenCalledWith('side_thr_main', 0, expect.anything(), expect.anything())
  })

  it('preserves the complete approval action and summary in side conversations', async () => {
    const { actions, state, provider } = buildHarness()
    const sideId = await actions.spawnSideConversation()
    const sink = provider.subscribeMock.mock.calls.at(-1)?.[2] as ThreadEventSink
    const action = { toolName: 'send_message', arguments: {
      body: { bcc: ['hidden@example.com'], text: 'Full approved body' }
    } }
    const summary = 'Full approved body including hidden@example.com'
    sink.onApproval({ approvalId: 'message-side', toolName: 'send_message', summary, action })
    expect(state.sideConversations[sideId!].blocks).toContainEqual(expect.objectContaining({
      kind: 'approval', approvalId: 'message-side', summary, action
    }))
  })

  it('openSideConversationDraft opens the side surface without forking a thread', () => {
    const { actions, state, provider } = buildHarness()

    actions.openSideConversationDraft()

    expect(state.sidePanel.open).toBe(true)
    expect(state.sidePanel.activeSideId).toBeNull()
    expect(state.sideConversations).toEqual({})
    expect(provider.forkMock).not.toHaveBeenCalled()
  })

  it('keeps side user input live and resolves it against the side block', async () => {
    const { actions, state, provider } = buildHarness()
    const sideId = await actions.spawnSideConversation()
    const sink = provider.subscribeMock.mock.calls.at(-1)?.[2] as ThreadEventSink

    sink.onUserInput({
      requestId: 'request-side-1',
      itemId: 'item-side-1',
      turnId: 'turn-side-1',
      questions: [{
        id: 'scope',
        header: 'Scope',
        question: 'Where should this be available?',
        options: [
          { label: 'Side only', description: 'Keep it in the side conversation.' },
          { label: 'Everywhere', description: 'Share it with the main conversation.' }
        ]
      }]
    })

    expect(state.sideConversations[sideId!].blocks).toContainEqual(
      expect.objectContaining({
        kind: 'user_input',
        id: 'item-side-1',
        requestId: 'request-side-1',
        status: 'pending',
        live: true
      })
    )

    await actions.resolveSideUserInput(sideId!, 'item-side-1', {
      kind: 'submit',
      answers: [{ id: 'scope', label: 'Side only', value: 'Side only' }]
    })

    expect(provider.submitUserInputMock).toHaveBeenCalledWith(
      'request-side-1',
      [{ id: 'scope', label: 'Side only', value: 'Side only' }]
    )
    expect(state.sideConversations[sideId!].blocks).toContainEqual(
      expect.objectContaining({
        kind: 'user_input',
        id: 'item-side-1',
        status: 'submitted',
        live: false,
        answers: [{ id: 'scope', label: 'Side only', value: 'Side only' }]
      })
    )
  })

  it('spawnSideConversation with seedText immediately sends the first turn', async () => {
    const { actions, state, provider } = buildHarness()
    const id = await actions.spawnSideConversation('what is the dependency tree?')
    expect(id).toBe('side_thr_main')
    expect(provider.sendMock).toHaveBeenCalledWith(
      'side_thr_main',
      'what is the dependency tree?',
      expect.objectContaining({ model: 'deepseek-chat', reasoningEffort: 'max' })
    )
    const side = state.sideConversations[id!]
    expect(side.busy).toBe(true)
    expect(side.turnId).toMatch(/^turn_side_thr_main_/)
    expect(side.input).toBe('')
  })

  it('does not copy Fast from a parent chat to a new side conversation', async () => {
    const { actions, state } = buildHarness({ composerFastMode: true, composerSpeedTier: 'priority' })
    const id = await actions.spawnSideConversation('')
    expect(state.sideConversations[id!].fastMode).toBe(false)
    expect(state.composerFastMode).toBe(true)
  })

  it('sends Fast mode as priority service tier for eligible Codex branch turns', async () => {
    const modelGroup = {
      providerId: 'codex-2',
      presetSource: 'codex' as const,
      label: 'ChatGPT subscription 2',
      modelIds: ['gpt-5.4'],
      modelProfiles: {
        'gpt-5.4': {
          inputModalities: ['text' as const],
          outputModalities: ['text' as const],
          supportsToolCalling: true,
          messageParts: ['text' as const],
          serviceTiers: ['priority' as const]
        }
      }
    }
    const { actions, state, provider } = buildHarness({
      composerModel: 'gpt-5.4',
      composerProviderId: 'codex-2',
      composerFastMode: true,
      composerPickList: ['gpt-5.4'],
      composerModelGroups: [modelGroup]
    })

    const id = await actions.spawnSideConversation('send the first turn fast', {
      model: 'gpt-5.4',
      providerId: 'codex-2',
      fastMode: true
    })

    expect(id).toBe('side_thr_main')
    expect(state.sideConversations[id!].fastMode).toBe(true)
    expect(provider.sendMock).toHaveBeenLastCalledWith(
      id,
      'send the first turn fast',
      expect.objectContaining({ serviceTier: 'priority' })
    )

    state.sideConversations[id!].busy = false
    actions.setSideFastMode(id!, false)
    await actions.sendSideMessage(id!, 'send the next turn normally')
    expect(provider.sendMock).toHaveBeenLastCalledWith(
      id,
      'send the next turn normally',
      expect.not.objectContaining({ serviceTier: 'priority' })
    )
  })

  it('starts an attachment-only first branch turn', async () => {
    const { actions, state, provider } = buildHarness()

    const id = await actions.spawnSideConversation('', {
      attachments: [{ id: 'att-only', kind: 'image' }]
    })

    expect(provider.sendMock).toHaveBeenCalledWith(
      id,
      '',
      expect.objectContaining({ attachmentIds: ['att-only'] })
    )
    expect(state.sideConversations[id!].attachments).toEqual([])
    expect(state.sideConversations[id!].busy).toBe(true)
  })

  it('sends branch attachments, clears them only after success, and keeps Fast mode', async () => {
    const modelGroup = {
      providerId: 'codex-2',
      presetSource: 'codex' as const,
      label: 'ChatGPT subscription 2',
      modelIds: ['gpt-5.4'],
      modelProfiles: {
        'gpt-5.4': {
          inputModalities: ['text' as const, 'image' as const],
          outputModalities: ['text' as const],
          supportsToolCalling: true,
          messageParts: ['text' as const, 'image_url' as const],
          serviceTiers: ['priority' as const]
        }
      }
    }
    const { actions, state, provider } = buildHarness({
      composerModel: 'gpt-5.4',
      composerProviderId: 'codex-2',
      composerFastMode: true,
      composerPickList: ['gpt-5.4'],
      composerModelGroups: [modelGroup]
    })
    const id = await actions.spawnSideConversation(undefined, {
      model: 'gpt-5.4',
      providerId: 'codex-2',
      fastMode: true
    })
    actions.setSideAttachments(id!, [
      { id: 'att-side', kind: 'image', previewUrl: 'data:image/png;base64,preview' }
    ])

    await actions.sendSideMessage(id!, 'inspect this image')

    expect(provider.sendMock).toHaveBeenLastCalledWith(
      id,
      'inspect this image',
      expect.objectContaining({
        serviceTier: 'priority',
        attachmentIds: ['att-side']
      })
    )
    expect(state.sideConversations[id!].attachments).toEqual([])
  })

  it('preserves attachments added while turn admission is pending', async () => {
    const { actions, state, provider } = buildHarness()
    const id = (await actions.spawnSideConversation())!
    actions.setSideAttachments(id, [{ id: 'att-submitted', kind: 'image' }])
    let releaseSend!: () => void
    provider.sendGate = new Promise<void>((resolve) => {
      releaseSend = resolve
    })

    const sending = actions.sendSideMessage(id, 'inspect the first image')
    await vi.waitFor(() => expect(provider.sendMock).toHaveBeenCalled())
    actions.setSideAttachments(id, [
      { id: 'att-submitted', kind: 'image' },
      { id: 'att-uploaded-later', kind: 'image' }
    ])
    releaseSend()
    await sending

    expect(state.sideConversations[id].attachments).toEqual([
      expect.objectContaining({ id: 'att-uploaded-later' })
    ])
  })

  it('sends draft attachments on the first branch turn and retains them when admission fails', async () => {
    const { actions, state, provider } = buildHarness()
    provider.sendMock.mockImplementationOnce(() => {
      throw new Error('turn admission failed')
    })

    const id = await actions.spawnSideConversation('inspect draft image', {
      attachments: [{ id: 'att-draft', kind: 'image' }]
    })

    expect(id).toBe('side_thr_main')
    expect(provider.sendMock).toHaveBeenCalledWith(
      id,
      'inspect draft image',
      expect.objectContaining({ attachmentIds: ['att-draft'] })
    )
    expect(state.sideConversations[id!].attachments).toEqual([
      expect.objectContaining({ id: 'att-draft' })
    ])
    expect(state.sideConversations[id!].error).toBe('turn admission failed')
  })

  it('keeps attachments isolated between side conversations and the main composer', async () => {
    const { actions, state } = buildHarness()
    const firstId = (await actions.spawnSideConversation())!
    state.sideConversations['side-other'] = {
      ...state.sideConversations[firstId],
      threadId: 'side-other',
      attachments: [{ id: 'att-other', kind: 'image' }]
    }

    actions.setSideAttachments(firstId, [{ id: 'att-first', kind: 'image' }])

    expect(state.sideConversations[firstId].attachments).toEqual([
      expect.objectContaining({ id: 'att-first' })
    ])
    expect(state.sideConversations['side-other'].attachments).toEqual([
      expect.objectContaining({ id: 'att-other' })
    ])
    expect(state.queuedMessages).toEqual([])
  })

  it('applies draft model and reasoning controls before sending the first side turn', async () => {
    const { actions, state, provider } = buildHarness()
    const id = await actions.spawnSideConversation('use the draft controls', {
      model: 'custom-side-model',
      providerId: 'custom-side-provider',
      reasoningEffort: 'low'
    })

    expect(id).toBe('side_thr_main')
    expect(state.sideConversations[id!]).toMatchObject({
      model: 'custom-side-model',
      providerId: 'custom-side-provider',
      reasoningEffort: 'low'
    })
    expect(provider.sendMock).toHaveBeenCalledWith(
      id,
      'use the draft controls',
      expect.objectContaining({
        model: 'custom-side-model',
        providerId: 'custom-side-provider',
        reasoningEffort: 'low'
      })
    )
  })

  it('keeps the selected provider bound to the side model without changing the main composer', async () => {
    const { actions, state, provider } = buildHarness({
      composerModel: 'gpt-5.6-sol',
      composerProviderId: 'codex',
      composerPickList: ['gpt-5.6-sol', 'composer-2.5'],
      composerModelGroups: [{
        providerId: 'cursor-subscription',
        accountId: 'cursor-account',
        label: 'Cursor subscription',
        modelIds: ['composer-2.5']
      }]
    })

    const id = await actions.spawnSideConversation()
    actions.setSideModel(id!, 'composer-2.5', 'cursor-subscription')
    const sent = await actions.sendSideMessage(id!, 'route through Cursor')

    expect(id).toBe('side_thr_main')
    expect(sent).toBe(true)
    expect(state.sideConversations[id!]).toMatchObject({
      model: 'composer-2.5',
      providerId: 'cursor-subscription'
    })
    expect(state.composerModel).toBe('gpt-5.6-sol')
    expect(state.composerProviderId).toBe('codex')
    expect(provider.sendMock).toHaveBeenCalledWith(
      id,
      'route through Cursor',
      expect.objectContaining({
        model: 'composer-2.5',
        providerId: 'cursor-subscription',
        accountId: 'cursor-account'
      })
    )
  })

  it('sends the selected side reasoning effort with side turns', async () => {
    const { actions, state, provider } = buildHarness()
    const id = (await actions.spawnSideConversation())!

    actions.setSideReasoningEffort(id, 'low')
    const sent = await actions.sendSideMessage(id, 'use less reasoning')

    expect(sent).toBe(true)
    expect(state.sideConversations[id].reasoningEffort).toBe('low')
    expect(provider.sendMock).toHaveBeenLastCalledWith(
      id,
      'use less reasoning',
      expect.objectContaining({
        model: 'deepseek-chat',
        reasoningEffort: 'low'
      })
    )
  })

  it('sends quoted composer contexts with the turn they were attached to only', async () => {
    const { actions, provider, set } = buildHarness()
    const quote = await createMessageQuoteAttachment({
      workspaceRoot: '/tmp',
      quote: { id: 'q', text: 'host scheduling', role: 'assistant', charCount: 15, truncated: false }
    })
    const id = await actions.spawnSideConversation('why is this risky?', { composerContexts: [quote] })
    expect(provider.sendMock).toHaveBeenLastCalledWith(id, 'why is this risky?',
      expect.objectContaining({ composerContexts: [quote] }))
    set((s) => ({ sideConversations: { ...s.sideConversations, [id!]: { ...s.sideConversations[id!]!, busy: false } } }))
    await actions.sendSideMessage(id!, 'and then?')
    expect(provider.sendMock.mock.lastCall?.[2]).not.toHaveProperty('composerContexts')
  })

  it('uses the Kun default model when side creation has no parent or composer model to inherit', async () => {
    const { actions, state } = buildHarness({
      threads: [],
      activeThreadId: 'thr_missing',
      composerModel: '',
      composerPickList: []
    })

    const id = await actions.spawnSideConversation()

    expect(id).toBe('side_thr_missing')
    expect(state.sideConversations[id!].model).toBe(DEFAULT_KUN_MODEL)
  })

  it('keeps a disconnected branch locked until a manual check confirms idle', async () => {
    const { actions, state, provider } = buildHarness()
    const id = (await actions.spawnSideConversation())!
    await actions.sendSideMessage(id, 'run')
    const turnId = state.sideConversations[id].turnId
    const sink = provider.subscribeMock.mock.calls.at(-1)?.[2] as ThreadEventSink
    sink.onError(new Error('stream lost'))
    expect(state.sideConversations[id]).toMatchObject({ busy: true, disconnected: true, turnId })
    vi.spyOn(provider, 'interruptTurn').mockRejectedValueOnce(new Error('denied'))
    await actions.interruptSide(id)
    expect(await actions.sendSideMessage(id, 'replacement')).toBe(false)
    vi.spyOn(provider, 'getThreadDetail').mockResolvedValueOnce({ blocks: [], latestSeq: 40, activeTurn: null })
    await actions.checkSideTurn?.(id)
    expect(state.sideConversations[id]).toMatchObject({ busy: false, disconnected: false, turnStop: null, turnId: null })
    expect(state.busy).toBe(true)
  })

  it('a side turn updates only its own blocks/busy and tears down its subscription on close', async () => {
    const { actions, state, provider } = buildHarness()
    const id = (await actions.spawnSideConversation())!

    // The main thread is still untouched.
    expect(state.blocks).toEqual([])
    expect(state.busy).toBe(true)

    // Send a side message; only the side slice's busy flips.
    const sent = await actions.sendSideMessage(id, 'hi from side')
    expect(sent).toBe(true)
    expect(state.sideConversations[id].busy).toBe(true)
    expect(state.busy).toBe(true)

    // Close tears the subscription (abort() called on the controller).
    const lastCall = provider.subscribeMock.mock.calls.at(-1) as
      | [string, number, ThreadEventSink, AbortSignal]
      | undefined
    const signal = lastCall?.[3]
    expect(signal?.aborted).toBe(false)
    await actions.closeSideConversation(id)
    expect(state.sideConversations[id]).toBeUndefined()
    expect(signal?.aborted).toBe(true)
    expect(state.busy).toBe(true)
  })

  it('marks a hidden side completion unread and clears it when the side is opened', async () => {
    vi.stubGlobal('document', {
      visibilityState: 'hidden',
      hasFocus: () => false
    })
    const { actions, state, provider } = buildHarness()
    const id = (await actions.spawnSideConversation())!
    const sink = provider.subscribeMock.mock.calls.at(-1)?.[2] as ThreadEventSink

    sink.onTurnComplete()
    sink.onTurnComplete()
    expect(state.unreadThreadIds).toEqual({ [id]: 'completed' })

    actions.selectSideConversation(id)
    expect(state.unreadThreadIds).toEqual({})
  })

  it('keeps the focused selected side completion read', async () => {
    vi.stubGlobal('document', {
      visibilityState: 'visible',
      hasFocus: () => true
    })
    const { actions, state, provider } = buildHarness()
    const id = (await actions.spawnSideConversation())!
    const sink = provider.subscribeMock.mock.calls.at(-1)?.[2] as ThreadEventSink

    sink.onTurnComplete()

    expect(state.unreadThreadIds).toEqual({})
  })

  it('deduplicates replayed compaction lifecycle events by item id', async () => {
    const { actions, state, provider } = buildHarness()
    const id = (await actions.spawnSideConversation())!
    const sink = provider.subscribeMock.mock.calls.at(-1)?.[2] as ThreadEventSink

    sink.onCompaction({
      itemId: 'compaction_side_1',
      summary: 'Compacting context',
      status: 'running',
      createdAt: '2026-06-02T00:00:00.000Z'
    })
    sink.onCompaction({
      itemId: 'compaction_side_1',
      summary: 'Compacted context',
      status: 'success',
      createdAt: '2026-06-02T00:00:01.000Z',
      messagesBefore: 120
    })

    const blocks = state.sideConversations[id].blocks.filter((block) => block.kind === 'compaction')
    expect(blocks).toHaveLength(1)
    expect(blocks[0]).toMatchObject({
      id: 'compaction_side_1',
      status: 'success',
      summary: 'Compacted context',
      messagesBefore: 120,
      createdAt: '2026-06-02T00:00:00.000Z'
    })
  })

  it('keeps side assistant text intact across tools and replaces it from the authoritative snapshot', async () => {
    const { actions, state, provider } = buildHarness()
    const id = (await actions.spawnSideConversation())!
    const sink = provider.subscribeMock.mock.calls.at(-1)?.[2] as ThreadEventSink

    sink.onDeltas([{
      seq: 1,
      threadId: id,
      turnId: 'turn_side_1',
      itemId: 'assistant_side_1',
      createdAt: '2026-06-02T00:00:00.000Z',
      kind: 'agent_message',
      text: 'partial '
    }])
    sink.onTool({
      itemId: 'tool_side_1',
      turnId: 'turn_side_1',
      summary: 'read',
      status: 'running'
    })
    sink.onDeltas([{
      seq: 2,
      threadId: id,
      turnId: 'turn_side_1',
      itemId: 'assistant_side_1',
      kind: 'agent_message',
      text: 'text'
    }])

    expect(state.sideConversations[id].liveAssistant).toBe('partial text')
    expect(state.sideConversations[id].blocks.filter((block) => block.kind === 'assistant')).toEqual([])

    sink.onAssistantItem?.({
      itemId: 'assistant_side_1',
      threadId: id,
      turnId: 'turn_side_1',
      kind: 'agent_message',
      status: 'completed',
      createdAt: '2026-06-02T00:00:00.000Z',
      text: 'partial missing middle text'
    })

    expect(state.sideConversations[id].liveAssistant).toBe('')
    expect(state.sideConversations[id].blocks).toContainEqual({
      kind: 'assistant',
      id: 'assistant_side_1',
      turnId: 'turn_side_1',
      createdAt: '2026-06-02T00:00:00.000Z',
      text: 'partial missing middle text'
    })
  })

  it('updates approval resolution inside the matching side conversation', async () => {
    const { actions, state, provider } = buildHarness()
    const id = (await actions.spawnSideConversation())!
    const lastCall = provider.subscribeMock.mock.calls.at(-1) as
      | [string, number, ThreadEventSink, AbortSignal]
      | undefined
    const sink = lastCall?.[2]
    sink?.onApproval({ approvalId: 'appr_side', summary: 'Run remote command' })
    sink?.onApprovalStatus?.({ approvalId: 'appr_side', status: 'expired' })

    expect(state.sideConversations[id].blocks).toContainEqual(expect.objectContaining({
      kind: 'approval',
      approvalId: 'appr_side',
      status: 'expired'
    }))
    expect(state.blocks).toEqual([])
  })

  it('promoteSideConversation clears the relation by PATCH /v1/threads/{id} and refreshes the thread list', async () => {
    const { actions, state } = buildHarness()
    const id = (await actions.spawnSideConversation())!
    const runtimeRequest = globalThis.window.kunGui.runtimeRequest as ReturnType<typeof vi.fn>
    runtimeRequest.mockClear()

    await actions.promoteSideConversation(id)

    expect(runtimeRequest).toHaveBeenCalledWith(
      `/v1/threads/${id}`,
      'PATCH',
      JSON.stringify({ relation: 'primary' })
    )
    expect(state.sideConversations[id]).toBeUndefined()
  })

  it('discardSideConversation deletes the underlying thread and tears down the subscription', async () => {
    const { actions, state, provider } = buildHarness()
    const id = (await actions.spawnSideConversation())!
    const lastCall = provider.subscribeMock.mock.calls.at(-1) as
      | [string, number, ThreadEventSink, AbortSignal]
      | undefined
    const signal = lastCall?.[3]

    await actions.discardSideConversation(id)
    expect(provider.deleteMock).toHaveBeenCalledWith(id)
    expect(state.sideConversations[id]).toBeUndefined()
    expect(signal?.aborted).toBe(true)
  })

  it('clones Design metadata but starts side turns fail-closed as Code', async () => {
    const cleanup = vi.fn(async () => undefined)
    const cloneDesignDocument = vi.fn(async () => ({
      designDocumentTarget: { documentId: 'doc_side_clone', boardArtifactId: 'board_source' },
      operationId: 'design-clone-side-test',
      cleanup
    }))
    const designProfile = {
      version: 1 as const,
      documentTarget: { documentId: 'doc_source', boardArtifactId: 'board_source' },
      outputMedium: 'html' as const,
      target: 'app' as const,
      preset: 'ios' as const,
      presetSource: 'explicit' as const,
      context: { tone: ['precise'] },
      lockedAtTurnId: 'turn_lock'
    }
    const { actions, state, provider } = buildHarness({
      threads: [{
        id: 'thr_main', title: 'Parent', updatedAt: '', model: 'deepseek-chat', mode: 'agent',
        workspace: '/tmp', agentSurface: 'design', designProfile
      }]
    }, { cloneDesignDocument })

    const id = await actions.spawnSideConversation('Refine the mobile layout')

    expect(cloneDesignDocument).toHaveBeenCalledWith({
      workspaceRoot: '/tmp', sourceTarget: designProfile.documentTarget,
      operation: { kind: 'fork', sourceId: 'thr_main', relation: 'side' }
    })
    expect(provider.forkMock).toHaveBeenCalledWith('thr_main', expect.objectContaining({
      relation: 'side',
      designDocumentTarget: { documentId: 'doc_side_clone', boardArtifactId: 'board_source' },
      designCloneOperationId: 'design-clone-side-test'
    }))
    expect(state.sideConversations[id!].designProfile?.documentTarget.documentId).toBe('doc_side_clone')
    expect(provider.sendMock).toHaveBeenCalledWith(id, 'Refine the mobile layout', expect.objectContaining({
      agentSurface: 'code'
    }))
    const sideOptions = provider.sendMock.mock.calls.at(-1)?.[2]
    expect(sideOptions).not.toHaveProperty('guiDesignCanvas')
    expect(sideOptions).not.toHaveProperty('guiDesignMode')
    expect(sideOptions).not.toHaveProperty('designDocumentTarget')
    expect(sideOptions).not.toHaveProperty('designProfile')
    expect(cleanup).not.toHaveBeenCalled()
  })

  it('cleans a prepared Design side clone when runtime fork admission fails', async () => {
    const cleanup = vi.fn(async () => undefined)
    const cloneDesignDocument = vi.fn(async () => ({
      designDocumentTarget: { documentId: 'doc_side_clone', boardArtifactId: 'board_source' },
      cleanup
    }))
    const designProfile = {
      version: 1 as const,
      documentTarget: { documentId: 'doc_source', boardArtifactId: 'board_source' },
      outputMedium: 'html' as const,
      target: 'web' as const,
      preset: 'none' as const,
      presetSource: 'none' as const,
      context: { tone: [] },
      lockedAtTurnId: 'turn_lock'
    }
    const harness = buildHarness({
      threads: [{
        id: 'thr_main', title: 'Parent', updatedAt: '', model: 'deepseek-chat', mode: 'agent',
        workspace: '/tmp', agentSurface: 'design', designProfile
      }]
    }, { cloneDesignDocument })
    harness.provider.forkFailure = new Error('HTTP 409 fork rejected')

    await expect(harness.actions.spawnSideConversation()).resolves.toBeNull()
    expect(cleanup).toHaveBeenCalledOnce()
    expect(harness.state.error).toContain('fork rejected')
  })

  it('recovers a committed Design side clone after its response is lost', async () => {
    const cleanup = vi.fn(async () => undefined)
    const commit = vi.fn(async () => undefined)
    const clonedTarget = { documentId: 'doc_side_recovered', boardArtifactId: 'board_source' }
    const cloneDesignDocument = vi.fn(async () => ({
      designDocumentTarget: clonedTarget, cleanup, commit
    }))
    const designProfile = {
      version: 1 as const,
      documentTarget: { documentId: 'doc_source', boardArtifactId: 'board_source' },
      outputMedium: 'html' as const, target: 'web' as const, preset: 'none' as const,
      context: { tone: [] }, lockedAtTurnId: 'turn_lock'
    }
    const harness = buildHarness({
      threads: [{
        id: 'thr_main', title: 'Parent', updatedAt: '', model: 'deepseek-chat',
        mode: 'agent', workspace: '/tmp', agentSurface: 'code', designProfile
      }]
    }, { cloneDesignDocument })
    const recovered = {
      id: 'side_recovered', title: 'Recovered side', updatedAt: '', model: 'deepseek-chat',
      mode: 'agent' as const, workspace: '/tmp', status: 'idle', relation: 'side' as const,
      parentThreadId: 'thr_main', agentSurface: 'code' as const,
      designProfile: { ...designProfile, documentTarget: clonedTarget }
    }
    harness.provider.forkFailure = new Error('network response lost after commit')
    vi.spyOn(harness.provider, 'listThreads').mockResolvedValueOnce([recovered])

    await expect(harness.actions.spawnSideConversation()).resolves.toBe('side_recovered')
    expect(commit).toHaveBeenCalledOnce()
    expect(cleanup).not.toHaveBeenCalled()
    expect(harness.state.sideConversations.side_recovered).toBeDefined()
  })

  it('side state survives a main-thread switch: closing/discarding the side does not change activeThreadId', async () => {
    const { actions, state, provider } = buildHarness()
    const id = (await actions.spawnSideConversation())!
    // Simulate the user picking a different main thread mid-side.
    state.activeThreadId = 'thr_other'
    state.busy = false
    await actions.closeSideConversation(id)
    expect(state.activeThreadId).toBe('thr_other')
    expect(state.busy).toBe(false)
  })

  it('recovers side conversation on replay_stream_error by rehydrating detail and resubscribing', async () => {
    const { actions, state, provider } = buildHarness()
    const id = (await actions.spawnSideConversation())!
    const detailSpy = vi.spyOn(provider, 'getThreadDetail').mockResolvedValueOnce({
      blocks: [{ kind: 'assistant' as const, id: 'side_a_1', turnId: 'turn_side_1', text: 'Recovered reply' }],
      latestSeq: 88
    })
    const sink = provider.subscribeMock.mock.calls.at(-1)?.[2] as ThreadEventSink
    const err = Object.assign(new Error('frame too large'), { code: 'replay_stream_error', threadId: id })

    sink.onError(err)
    await vi.waitFor(() => {
      expect(detailSpy).toHaveBeenCalledWith(id)
      expect(state.sideConversations[id].lastSeq).toBe(88)
    })

    expect(state.sideConversations[id].error).toBeNull()
    expect(state.sideConversations[id].blocks).toEqual([
      { kind: 'assistant', id: 'side_a_1', turnId: 'turn_side_1', text: 'Recovered reply' }
    ])
    expect(provider.subscribeMock.mock.calls.at(-1)?.[1]).toBe(88)
  })

  it('isolates side live buffers across turn boundaries and ignores whitespace-only opening deltas', async () => {
    const { actions, state, provider } = buildHarness()
    const id = (await actions.spawnSideConversation())!
    const sink = provider.subscribeMock.mock.calls.at(-1)?.[2] as ThreadEventSink

    sink.onDeltas([
      { seq: 1, threadId: id, turnId: 'turn_1', itemId: 'a_1', kind: 'agent_message', text: '\n\n' },
      { seq: 2, threadId: id, turnId: 'turn_1', itemId: 'a_1', kind: 'agent_message', text: 'Turn 1 answer' }
    ])
    expect(state.sideConversations[id].liveAssistant).toBe('Turn 1 answer')

    sink.onDeltas([
      { seq: 3, threadId: id, turnId: 'turn_2', itemId: 'a_2', kind: 'agent_message', text: 'Turn 2 answer' }
    ])
    expect(state.sideConversations[id].liveAssistant).toBe('Turn 2 answer')
    expect(state.sideConversations[id].liveAssistantTurnId).toBe('turn_2')
    expect(state.sideConversations[id].blocks).toContainEqual(
      expect.objectContaining({ kind: 'assistant', id: 'a_1', turnId: 'turn_1', text: 'Turn 1 answer' })
    )
  })

  it('does not resurrect a closed side SSE stream when replay_reset_required getThreadDetail resolves or rejects (H46e)', async () => {
    const { actions, state, provider } = buildHarness()
    const id = (await actions.spawnSideConversation())!
    let resolveDetail!: (detail: ThreadDetail) => void
    vi.spyOn(provider, 'getThreadDetail').mockImplementationOnce(
      () => new Promise<ThreadDetail>((resolve) => { resolveDetail = resolve })
    )
    const sink = provider.subscribeMock.mock.calls.at(-1)?.[2] as ThreadEventSink
    const subscribeCountBefore = provider.subscribeMock.mock.calls.length

    sink.onError(Object.assign(new Error('reset'), {
      code: 'replay_reset_required',
      threadId: id,
      floorSeq: 50
    }))
    await actions.closeSideConversation(id)
    resolveDetail({ blocks: [], latestSeq: 55, activeTurn: null })
    await Promise.resolve()
    await Promise.resolve()

    expect(provider.subscribeMock).toHaveBeenCalledTimes(subscribeCountBefore)
    expect(state.sideConversations[id]).toBeUndefined()
  })

  it('updates side busy and turnId from detail.activeTurn on replay_reset_required recovery (H46e)', async () => {
    const { actions, state, provider } = buildHarness()
    const id = (await actions.spawnSideConversation())!
    state.sideConversations[id].busy = true
    state.sideConversations[id].turnId = 'turn_old'
    vi.spyOn(provider, 'getThreadDetail')
      .mockResolvedValueOnce({ blocks: [], latestSeq: 40, activeTurn: null })
      .mockResolvedValueOnce({
        blocks: [],
        latestSeq: 45,
        activeTurn: { id: 'turn_live', status: 'running', orchestration: 'direct' }
      })

    const sink1 = provider.subscribeMock.mock.calls.at(-1)?.[2] as ThreadEventSink
    sink1.onError(Object.assign(new Error('reset'), {
      code: 'replay_reset_required',
      threadId: id,
      floorSeq: 30
    }))
    await vi.waitFor(() => expect(state.sideConversations[id].lastSeq).toBe(40))
    expect(state.sideConversations[id].busy).toBe(false)
    expect(state.sideConversations[id].turnId).toBeNull()

    const sink2 = provider.subscribeMock.mock.calls.at(-1)?.[2] as ThreadEventSink
    sink2.onError(Object.assign(new Error('stream error'), {
      code: 'replay_stream_error',
      threadId: id
    }))
    await vi.waitFor(() => expect(state.sideConversations[id].lastSeq).toBe(45))
    expect(state.sideConversations[id].busy).toBe(true)
    expect(state.sideConversations[id].turnId).toBe('turn_live')
  })

  it('applies bounded exponential backoff for remote transport reconnects and cancels timer on close (H46e)', async () => {
    vi.useFakeTimers()
    try {
      const { actions, provider } = buildHarness()
      const id = (await actions.spawnSideConversation())!
      expect(provider.subscribeMock).toHaveBeenCalledTimes(1)

      const sink1 = provider.subscribeMock.mock.calls.at(-1)?.[2] as ThreadEventSink
      sink1.onError(Object.assign(new Error('expired'), { code: 'remote_client_expired' }))
      expect(provider.subscribeMock).toHaveBeenCalledTimes(1)
      vi.advanceTimersByTime(249)
      expect(provider.subscribeMock).toHaveBeenCalledTimes(1)
      vi.advanceTimersByTime(1)
      expect(provider.subscribeMock).toHaveBeenCalledTimes(2)

      const sink2 = provider.subscribeMock.mock.calls.at(-1)?.[2] as ThreadEventSink
      sink2.onError(Object.assign(new Error('overflow'), { code: 'remote_buffer_overflow' }))
      vi.advanceTimersByTime(499)
      expect(provider.subscribeMock).toHaveBeenCalledTimes(2)
      vi.advanceTimersByTime(1)
      expect(provider.subscribeMock).toHaveBeenCalledTimes(3)

      const sink3 = provider.subscribeMock.mock.calls.at(-1)?.[2] as ThreadEventSink
      sink3.onError(Object.assign(new Error('ack timeout'), { code: 'renderer_ack_timeout' }))
      await actions.closeSideConversation(id)
      vi.advanceTimersByTime(30_000)
      expect(provider.subscribeMock).toHaveBeenCalledTimes(3)
    } finally {
      vi.useRealTimers()
    }
  })

  it('reconciles side conversation on graceful EOF when still busy (H46e)', async () => {
    const { actions, state, provider } = buildHarness()
    let resolveStream!: () => void
    vi.spyOn(provider, 'subscribeThreadEvents').mockImplementationOnce(
      async (threadId, sinceSeq, sink, signal) => {
        provider.subscribeMock(threadId, sinceSeq, sink, signal)
        await new Promise<void>((resolve) => { resolveStream = resolve })
      }
    )
    const detailSpy = vi.spyOn(provider, 'getThreadDetail').mockResolvedValueOnce({
      blocks: [{ kind: 'assistant', id: 'eof_a1', turnId: 'turn_eof', text: 'Done before EOF' }],
      latestSeq: 77,
      activeTurn: null
    })

    const id = (await actions.spawnSideConversation())!
    state.sideConversations[id].busy = true
    state.sideConversations[id].turnId = 'turn_eof'
    resolveStream()

    await vi.waitFor(() => expect(state.sideConversations[id].busy).toBe(false))
    expect(detailSpy).toHaveBeenCalledWith(id)
    expect(state.sideConversations[id].turnId).toBeNull()
    expect(state.sideConversations[id].lastSeq).toBe(77)
    expect(state.sideConversations[id].blocks).toContainEqual(
      expect.objectContaining({ id: 'eof_a1', text: 'Done before EOF' })
    )
  })

  it('handles sendSideMessage when closed mid-send, already completed via SSE, or seq advanced (H46e)', async () => {
    // 1. Closed during sendUserMessage
    const h1 = buildHarness()
    const id1 = (await h1.actions.spawnSideConversation())!
    let release1!: () => void
    h1.provider.sendGate = new Promise<void>((resolve) => { release1 = resolve })
    const subCount1 = h1.provider.subscribeMock.mock.calls.length
    const p1 = h1.actions.sendSideMessage(id1, 'hello')
    await h1.actions.closeSideConversation(id1)
    release1()
    await expect(p1).resolves.toBe(false)
    expect(h1.provider.subscribeMock).toHaveBeenCalledTimes(subCount1)

    // 2. Turn completes via SSE before sendUserMessage resolves
    const h2 = buildHarness()
    const id2 = (await h2.actions.spawnSideConversation())!
    const sink2 = h2.provider.subscribeMock.mock.calls.at(-1)?.[2] as ThreadEventSink
    let resolveSend2!: (value: { threadId: string; turnId: string }) => void
    vi.spyOn(h2.provider, 'sendUserMessage').mockImplementationOnce(
      () => new Promise((resolve) => { resolveSend2 = resolve })
    )
    const subCount2 = h2.provider.subscribeMock.mock.calls.length
    const p2 = h2.actions.sendSideMessage(id2, 'fast')
    sink2.onSeq(12)
    sink2.onTurnComplete({ status: 'completed', threadId: id2, turnId: 'turn_fast' })
    resolveSend2({ threadId: id2, turnId: 'turn_fast' })
    await expect(p2).resolves.toBe(true)
    expect(h2.state.sideConversations[id2].busy).toBe(false)
    expect(h2.state.sideConversations[id2].turnId).toBeNull()
    expect(h2.provider.subscribeMock).toHaveBeenCalledTimes(subCount2)

    // 3. Seq advances via SSE while turn is still running -> uses latest lastSeq
    const h3 = buildHarness()
    const id3 = (await h3.actions.spawnSideConversation())!
    const sink3 = h3.provider.subscribeMock.mock.calls.at(-1)?.[2] as ThreadEventSink
    let resolveSend3!: (value: { threadId: string; turnId: string }) => void
    vi.spyOn(h3.provider, 'sendUserMessage').mockImplementationOnce(
      () => new Promise((resolve) => { resolveSend3 = resolve })
    )
    const p3 = h3.actions.sendSideMessage(id3, 'streaming')
    sink3.onSeq(19)
    resolveSend3({ threadId: id3, turnId: 'turn_running' })
    await expect(p3).resolves.toBe(true)
    expect(h3.provider.subscribeMock.mock.calls.at(-1)?.[1]).toBe(19)
    expect(h3.state.sideConversations[id3].busy).toBe(true)
  })

  it('deduplicates replayed onApproval and onUserInput blocks without losing resolution status (H46e)', async () => {
    const { actions, state, provider } = buildHarness()
    const id = (await actions.spawnSideConversation())!
    const sink = provider.subscribeMock.mock.calls.at(-1)?.[2] as ThreadEventSink

    sink.onApproval({ approvalId: 'appr_dup', summary: 'Run ls' })
    sink.onApprovalStatus?.({ approvalId: 'appr_dup', status: 'allowed' })
    sink.onApproval({ approvalId: 'appr_dup', summary: 'Run ls' })
    const approvals = state.sideConversations[id].blocks.filter((b) => b.kind === 'approval')
    expect(approvals).toHaveLength(1)
    expect(approvals[0]).toMatchObject({ approvalId: 'appr_dup', status: 'allowed' })

    const question = { id: 'q1', header: 'Choice', question: 'Pick one', options: [{ label: 'A', description: '' }] }
    sink.onUserInput({ itemId: 'ui_1', requestId: 'req_dup', questions: [question] })
    const answeredAt = '2026-12-26T09:36:04Z'
    sink.onUserInputStatus({ itemId: 'ui_1', status: 'submitted', answeredBy: 'remote', answeredAt,
      answers: [{ id: 'q1', label: 'A', value: 'A' }] })
    sink.onUserInput({ itemId: 'ui_1', requestId: 'req_dup', questions: [question] })
    const inputs = state.sideConversations[id].blocks.filter((b) => b.kind === 'user_input')
    expect(inputs).toHaveLength(1)
    expect(inputs[0]).toMatchObject({ requestId: 'req_dup', status: 'submitted', live: false,
      answeredBy: 'remote', answeredAt, answers: [{ id: 'q1', value: 'A' }] })
  })

  it('does not reset reconnect backoff on onConnected alone and backs off repeated replay_reset errors', async () => {
    vi.useFakeTimers()
    try {
      const { actions, provider } = buildHarness()
      const id = (await actions.spawnSideConversation())!
      vi.spyOn(provider, 'getThreadDetail').mockResolvedValue({ blocks: [], latestSeq: 10, activeTurn: null })

      // First remote transport failure schedules 250ms retry.
      const sink1 = provider.subscribeMock.mock.calls.at(-1)?.[2] as ThreadEventSink
      sink1.onError(Object.assign(new Error('expired'), { code: 'remote_client_expired' }))
      vi.advanceTimersByTime(250)
      expect(provider.subscribeMock).toHaveBeenCalledTimes(2)

      // Bare open without progress must not reset backoff back to 250ms.
      const sink2 = provider.subscribeMock.mock.calls.at(-1)?.[2] as ThreadEventSink
      sink2.onConnected?.()
      sink2.onError(Object.assign(new Error('expired again'), { code: 'remote_client_expired' }))
      vi.advanceTimersByTime(499)
      expect(provider.subscribeMock).toHaveBeenCalledTimes(2)
      vi.advanceTimersByTime(1)
      expect(provider.subscribeMock).toHaveBeenCalledTimes(3)

      // Subsequent replay_reset also backs off (1000ms) instead of spinning immediately.
      const sink3 = provider.subscribeMock.mock.calls.at(-1)?.[2] as ThreadEventSink
      sink3.onError(Object.assign(new Error('reset'), { code: 'replay_reset_required', threadId: id, floorSeq: 5 }))
      await Promise.resolve()
      await Promise.resolve()
      expect(provider.subscribeMock).toHaveBeenCalledTimes(3)
      vi.advanceTimersByTime(999)
      expect(provider.subscribeMock).toHaveBeenCalledTimes(3)
      vi.advanceTimersByTime(1)
      expect(provider.subscribeMock).toHaveBeenCalledTimes(4)

      await actions.closeSideConversation(id)
    } finally {
      vi.useRealTimers()
    }
  })

  it('records detail.latestTurnId when EOF fires while sendSideMessage is still submitting a fast turn', async () => {
    const { actions, state, provider } = buildHarness()
    let resolveStream!: () => void
    vi.spyOn(provider, 'subscribeThreadEvents').mockImplementationOnce(
      async (threadId, sinceSeq, sink, signal) => {
        provider.subscribeMock(threadId, sinceSeq, sink, signal)
        await new Promise<void>((resolve) => { resolveStream = resolve })
      }
    )
    vi.spyOn(provider, 'getThreadDetail').mockResolvedValueOnce({
      blocks: [{ kind: 'assistant', id: 'fast_a', turnId: 'turn_fast_eof', text: 'quick reply' }],
      latestSeq: 22,
      latestTurnId: 'turn_fast_eof',
      latestTurnStatus: 'completed',
      activeTurn: null
    })
    let resolveSend!: (value: { threadId: string; turnId: string }) => void
    vi.spyOn(provider, 'sendUserMessage').mockImplementationOnce(
      () => new Promise((resolve) => { resolveSend = resolve })
    )

    const id = (await actions.spawnSideConversation())!
    const sendPromise = actions.sendSideMessage(id, 'fast')
    resolveStream()
    await vi.waitFor(() => expect(state.sideConversations[id].lastSeq).toBe(22))

    resolveSend({ threadId: id, turnId: 'turn_fast_eof' })
    await expect(sendPromise).resolves.toBe(true)
    expect(state.sideConversations[id].busy).toBe(false)
    expect(state.sideConversations[id].turnId).toBeNull()
  })
})
