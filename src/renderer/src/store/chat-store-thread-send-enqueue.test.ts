import { stubTermReference } from '../term-learning/term-reference.test-helpers'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const runtimeClientMock = vi.hoisted(() => ({
  getSettings: vi.fn()
}))
const actionHelpersMock = vi.hoisted(() => ({
  ensureRuntimeProviderForSend: vi.fn()
}))
const sendPromptMock = vi.hoisted(() => ({
  runtimePromptForSurface: vi.fn()
}))
const checkpointMock = vi.hoisted(() => ({
  startWorkspaceCheckpointSnapshot: vi.fn()
}))
const helpersMock = vi.hoisted(() => ({
  activeClawChannel: vi.fn(),
  rememberTurnModel: vi.fn(),
  toWriteTurnContext: vi.fn()
}))
const notificationsMock = vi.hoisted(() => ({
  rememberPendingClawFeishuMirror: vi.fn()
}))

vi.mock('../agent/runtime-client', () => ({
  rendererRuntimeClient: { getSettings: runtimeClientMock.getSettings }
}))
vi.mock('./chat-store-thread-action-helpers', () => ({
  ensureRuntimeProviderForSend: actionHelpersMock.ensureRuntimeProviderForSend
}))
vi.mock('./chat-store-send-prompt', () => ({
  runtimePromptForSurface: sendPromptMock.runtimePromptForSurface
}))
vi.mock('./chat-store-thread-send-checkpoint', () => ({
  startWorkspaceCheckpointSnapshot: checkpointMock.startWorkspaceCheckpointSnapshot
}))
vi.mock('./chat-store-helpers', () => ({
  activeClawChannel: helpersMock.activeClawChannel,
  rememberTurnModel: helpersMock.rememberTurnModel,
  toWriteTurnContext: helpersMock.toWriteTurnContext
}))
vi.mock('./chat-store-runtime-notifications', () => ({
  rememberPendingClawFeishuMirror: notificationsMock.rememberPendingClawFeishuMirror
}))

import { canRestoreQueuedMessageToComposer } from './queued-message-edit'
import { submitToRuntimeQueue } from './chat-store-thread-send-enqueue'
import type { ChatState, ChatStoreGet, ChatStoreSet } from './chat-store-types'
import type { AttachmentReference } from '../agent/types'

function buildHarness(initial?: Partial<ChatState>): {
  state: ChatState
  set: ChatStoreSet
  get: ChatStoreGet
} {
  const state = {
    activeThreadId: 'thr_1',
    blocks: [],
    busy: true,
    queuedMessages: [],
    route: 'chat',
    composerModel: 'deepseek-v4-pro',
    extensionComposerContexts: [],
    ...initial
  } as unknown as ChatState
  const set: ChatStoreSet = (partial) => {
    const update = typeof partial === 'function' ? partial(state) : partial
    Object.assign(state, update)
  }
  const get: ChatStoreGet = () => state
  return { state, set, get }
}

const attachment: AttachmentReference = {
  id: 'att_1',
  kind: 'image',
  name: 'shot.png',
  mimeType: 'image/png',
  previewUrl: 'data:image/png;base64,AAAA'
}

beforeEach(() => {
  runtimeClientMock.getSettings.mockReset()
  runtimeClientMock.getSettings.mockResolvedValue({ workspaceRoot: '' })
  actionHelpersMock.ensureRuntimeProviderForSend.mockReset()
  actionHelpersMock.ensureRuntimeProviderForSend.mockImplementation(async () => undefined)
  sendPromptMock.runtimePromptForSurface.mockReset()
  sendPromptMock.runtimePromptForSurface.mockImplementation((input: { prompt: string }) => input.prompt)
  checkpointMock.startWorkspaceCheckpointSnapshot.mockReset()
  checkpointMock.startWorkspaceCheckpointSnapshot.mockReturnValue(undefined)
  helpersMock.activeClawChannel.mockReset()
  helpersMock.activeClawChannel.mockReturnValue(null)
  helpersMock.rememberTurnModel.mockReset()
  helpersMock.toWriteTurnContext.mockReset()
  helpersMock.toWriteTurnContext.mockImplementation((context: unknown) => context)
  notificationsMock.rememberPendingClawFeishuMirror.mockReset()
})

describe('submitToRuntimeQueue', () => {
  it('drops a revoked reference on admission retry, keeping the original text and request id', async () => {
    const { text, reference, disable } = stubTermReference('/repo')
    const { state, set, get } = buildHarness({ workspaceRoot: '/repo', threads: [] })
    const sendUserMessage = vi.fn().mockImplementationOnce(async () => {
      disable()
      throw new Error('HTTP 500')
    }).mockResolvedValue({ turnId: 't1', userMessageItemId: 'u1' })
    try {
      const result = await submitToRuntimeQueue({
        provider: { sendUserMessage, getQueuedTurns: vi.fn(async () => []) } as never,
        activeThreadId: 'thr_1', trimmedText: text, displayText: text, clientRequestId: 'term-retry',
        orchestration: 'direct', composerModel: 'test', composerProviderId: 'deepseek',
        overrides: { termReference: reference }, composerContexts: [], set, get, persistActiveQueuedMessages: vi.fn()
      } as unknown as Parameters<typeof submitToRuntimeQueue>[0])
      expect(result).toBe(true)
      const options = expect.objectContaining({ displayText: text, clientRequestId: 'term-retry' })
      expect(sendUserMessage).toHaveBeenNthCalledWith(1, 'thr_1', expect.stringContaining('圆角半径'), options)
      expect(sendUserMessage).toHaveBeenNthCalledWith(2, 'thr_1', text, options)
      expect(state.queuedMessages[0]).toMatchObject({ text, termReference: reference })
      expect(JSON.stringify(state.queuedMessages)).not.toContain('圆角半径')
    } finally { vi.unstubAllGlobals() }
  })

  it.each(['provider', 'settings'])('rechecks the target after awaiting %s preparation', async (stage) => {
    const { state, set, get } = buildHarness()
    const otherRows = [{ id: 'other', text: 'other thread' }]
    const switchTarget = async () => {
      state.activeThreadId = 'thr_other'
      state.queuedMessages = otherRows
      return { workspaceRoot: '' }
    }
    if (stage === 'provider') actionHelpersMock.ensureRuntimeProviderForSend.mockImplementation(switchTarget)
    else runtimeClientMock.getSettings.mockImplementation(switchTarget)
    const sendUserMessage = vi.fn()
    const persistActiveQueuedMessages = vi.fn()
    const result = await submitToRuntimeQueue({
      provider: { sendUserMessage } as never,
      activeThreadId: 'thr_1', trimmedText: 'follow up', clientRequestId: 'guarded-request',
      orchestration: 'direct', composerModel: 'test', composerProviderId: 'deepseek',
      composerContexts: [], ackNoticeIds: undefined, set, get, persistActiveQueuedMessages,
      submissionGuard: () => state.activeThreadId === 'thr_1'
    } as unknown as Parameters<typeof submitToRuntimeQueue>[0])
    expect(result).toBe(false)
    expect(sendUserMessage).not.toHaveBeenCalled()
    expect(checkpointMock.startWorkspaceCheckpointSnapshot).not.toHaveBeenCalled()
    expect(persistActiveQueuedMessages).not.toHaveBeenCalled()
    expect(state.queuedMessages).toBe(otherRows)
  })

  it.each([true, false])('preserves the original preference for busy admission and its local fallback (%s)', async guiCodeLearning => {
    const { state, set, get } = buildHarness()
    const sendUserMessage = vi.fn(async () => ({ turnId: 'turn_new', userMessageItemId: 'user_new' }))
    await submitToRuntimeQueue({
      provider: { sendUserMessage } as never,
      activeThreadId: 'thr_1', trimmedText: 'hello', clientRequestId: 'snapshot',
      orchestration: 'direct', composerModel: 'test', composerProviderId: 'deepseek',
      queued: { id: 'original', guiCodeLearning }, overrides: { guiCodeLearning: !guiCodeLearning },
      composerContexts: [], ackNoticeIds: undefined, set, get, persistActiveQueuedMessages: vi.fn()
    } as unknown as Parameters<typeof submitToRuntimeQueue>[0])
    expect(sendUserMessage).toHaveBeenCalledWith('thr_1', 'hello', expect.objectContaining({ guiCodeLearning }))
    expect(state.queuedMessages[0]).toMatchObject({ guiCodeLearning })
  })

  it.each(['default', 'named-native-account'])('forwards the explicit native profile %s to queued admission', async (providerId) => {
    const { state, set, get } = buildHarness()
    const sendUserMessage = vi.fn(async () => ({ turnId: 'turn_new', userMessageItemId: 'user_new' }))
    const result = await submitToRuntimeQueue({
      provider: { sendUserMessage } as never,
      activeThreadId: 'thr_1', trimmedText: 'hello', clientRequestId: 'native-request',
      orchestration: 'direct', composerModel: 'sonnet', composerProviderId: providerId,
      composerHarnessId: 'claude-code', composerCredentialMode: 'native-login',
      composerContexts: [], ackNoticeIds: undefined, set, get, persistActiveQueuedMessages: vi.fn()
    } as unknown as Parameters<typeof submitToRuntimeQueue>[0])
    expect(result).toBe(true)
    expect(sendUserMessage).toHaveBeenCalledWith('thr_1', 'hello', expect.objectContaining({
      providerId, harnessId: 'claude-code', credentialMode: 'native-login'
    }))
    expect(state.queuedMessages[0]).toMatchObject({ providerId, harnessId: 'claude-code', credentialMode: 'native-login' })
  })

  it('does not write a late admission into the newly selected thread', async () => {
    const { state, set, get } = buildHarness()
    const sendUserMessage = vi.fn(async () => {
      state.activeThreadId = 'thr_other'
      state.queuedMessages = [{ id: 'other', text: 'other thread' }]
      return { turnId: 'turn_new', userMessageItemId: 'user_new' }
    })
    const result = await submitToRuntimeQueue({
      provider: { sendUserMessage } as never,
      activeThreadId: 'thr_1', trimmedText: 'original', clientRequestId: 'switch-request',
      orchestration: 'direct', composerModel: 'test', composerProviderId: 'deepseek',
      composerContexts: [], ackNoticeIds: undefined, set, get, persistActiveQueuedMessages: vi.fn()
    } as unknown as Parameters<typeof submitToRuntimeQueue>[0])
    expect(result).toBe(true)
    expect(state.queuedMessages).toEqual([{ id: 'other', text: 'other thread' }])
  })

  it('preserves the full attachment snapshot on an admitted busy-thread send', async () => {
    const sendUserMessage = vi.fn(async () => ({
      turnId: 'turn_new',
      userMessageItemId: 'user_new'
    }))
    const persistActiveQueuedMessages = vi.fn()
    const { state, set, get } = buildHarness()

    const result = await submitToRuntimeQueue({
      provider: { sendUserMessage } as never,
      activeThreadId: 'thr_1',
      trimmedText: 'look at this image',
      clientRequestId: 'turn_req_1',
      orchestration: 'direct',
      requestedAgentSurface: undefined,
      writeContext: undefined,
      composerModel: 'deepseek-v4-pro',
      composerProviderId: 'deepseek',
      composerAccountId: 'account:deepseek',
      composerHarnessId: '',
      composerCredentialMode: '',
      userModelChip: undefined,
      displayText: undefined,
      reasoningEffort: undefined,
      serviceTier: undefined,
      subagentResume: undefined,
      messageSource: undefined,
      persona: undefined,
      designProfile: undefined,
      designDocumentTarget: undefined,
      designImagePlacementTarget: undefined,
      attachmentIds: ['att_1'],
      attachments: [attachment],
      fileReferences: undefined,
      composerContexts: [], ackNoticeIds: undefined,
      queued: undefined,
      overrides: undefined,
      set,
      get,
      persistActiveQueuedMessages
    })

    expect(result).toBe(true)
    expect(sendUserMessage).toHaveBeenCalledWith(
      'thr_1',
      'look at this image',
      expect.objectContaining({
        enqueueIfBusy: true,
        attachmentIds: ['att_1']
      })
    )
    expect(state.queuedMessages).toHaveLength(1)
    expect(state.queuedMessages[0]).toMatchObject({
      deliveryState: 'in_flight',
      deliveryTurnId: 'turn_new',
      deliveryUserMessageItemId: 'user_new',
      attachmentIds: ['att_1'],
      accountId: 'account:deepseek'
    })
    expect(canRestoreQueuedMessageToComposer(state.queuedMessages[0])).toBe(true)
    expect(state.queuedMessages[0].attachments).toEqual([attachment])
    expect(persistActiveQueuedMessages).toHaveBeenCalled()
  })

  it('falls back to the store workspaceRoot for checkpoints, not the host setting', async () => {
    // Remote mobile picked /local/picked with persist: false — the host still
    // owns /host/project. A checkpoint must follow the store's selection.
    runtimeClientMock.getSettings.mockResolvedValue({ workspaceRoot: '/host/project' })
    const sendUserMessage = vi.fn(async () => ({
      turnId: 'turn_new', userMessageItemId: 'user_new'
    }))
    const { state, set, get } = buildHarness({ workspaceRoot: '/local/picked' })

    const result = await submitToRuntimeQueue({
      provider: { sendUserMessage } as never,
      activeThreadId: 'thr_1', trimmedText: 'hi', clientRequestId: 'req-local',
      orchestration: 'direct', composerModel: 'm', composerProviderId: 'p',
      composerContexts: [], ackNoticeIds: undefined, set, get, persistActiveQueuedMessages: vi.fn()
    } as unknown as Parameters<typeof submitToRuntimeQueue>[0])

    expect(result).toBe(true)
    expect(checkpointMock.startWorkspaceCheckpointSnapshot).toHaveBeenCalledWith(
      expect.objectContaining({ fallbackWorkspaceRoot: '/local/picked' })
    )
  })

  it('keeps the runtime request scoped to attachment ids while persisting renderer attachments', async () => {
    let capturedOptions: Record<string, unknown> | undefined
    const sendUserMessage = vi.fn(async (
      _threadId: string,
      _text: string,
      options?: Record<string, unknown>
    ) => {
      capturedOptions = options
      return { turnId: 'turn_new' }
    })
    const persistActiveQueuedMessages = vi.fn()
    const { state, set, get } = buildHarness()

    await submitToRuntimeQueue({
      provider: { sendUserMessage } as never,
      activeThreadId: 'thr_1',
      trimmedText: 'use this doc',
      clientRequestId: 'turn_req_2',
      orchestration: 'direct',
      requestedAgentSurface: undefined,
      writeContext: undefined,
      composerModel: 'deepseek-v4-pro',
      composerProviderId: 'deepseek',
      composerAccountId: undefined,
      composerHarnessId: '',
      composerCredentialMode: '',
      userModelChip: undefined,
      displayText: undefined,
      reasoningEffort: undefined,
      serviceTier: undefined,
      subagentResume: undefined,
      messageSource: undefined,
      persona: undefined,
      designProfile: undefined,
      designDocumentTarget: undefined,
      designImagePlacementTarget: undefined,
      attachmentIds: ['att_1'],
      attachments: [attachment],
      fileReferences: undefined,
      composerContexts: [], ackNoticeIds: undefined,
      queued: undefined,
      overrides: undefined,
      set,
      get,
      persistActiveQueuedMessages
    })

    expect(capturedOptions?.attachmentIds).toEqual(['att_1'])
    expect(capturedOptions).not.toHaveProperty('attachments')
    expect(state.queuedMessages[0].attachments).toEqual([attachment])
    expect(persistActiveQueuedMessages).toHaveBeenCalled()
  })
})
