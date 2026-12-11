import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChatState, QueuedUserMessage } from '../../store/chat-store-types'
import { useWorkbenchChatComposerProps } from './useWorkbenchChatComposerProps'

const mock = vi.hoisted(() => {
  const draft = { text: 'initial' }
  const setComposerDraft = vi.fn((update: string | ((current: string) => string)) => {
    draft.text = typeof update === 'function' ? update(draft.text) : update
  })
  return { state: {} as ChatState, draft, setComposerDraft }
})
vi.mock('react', () => ({
  useMemo: (factory: () => unknown) => factory(),
  useRef: (value: unknown) => ({ current: value }),
  useEffect: (effect: () => unknown) => { effect() }
}))
vi.mock('../../store/chat-store', () => ({
  useChatStore: Object.assign((selector: (state: ChatState) => unknown) => selector(mock.state), {
    getState: () => mock.state
  })
}))
vi.mock('../../store/composer-draft-store', () => ({
  setComposerDraft: mock.setComposerDraft,
  readComposerDraft: () => mock.draft.text,
  useComposerDraftText: () => mock.draft.text,
  useComposerDraftStarted: () => mock.draft.text.trim().length > 0
}))

type Input = Parameters<typeof useWorkbenchChatComposerProps>[0]
function ComposerHarness(message: QueuedUserMessage) {
  mock.draft.text = 'initial'
  const restoreAttachments = vi.fn(async () => undefined)
  const setComposerModel = vi.fn()
  const setComposerFastMode = vi.fn()
  mock.state = {
    composerModelGroups: [{ providerId: 'provider', label: 'Provider', modelIds: ['model'], accountId: 'account:provider' }],
    activeThreadId: 'thread', route: 'chat', blocks: [],
    restoreQueuedMessage: async (_id: string, accept?: (message: QueuedUserMessage) => boolean | Promise<boolean>) => {
      mock.draft.text = 'typed while cancelling'
      return await accept?.(message) ? message : null
    }
  } as unknown as ChatState
  const props = useWorkbenchChatComposerProps({
    queuedMessages: [message], route: 'chat', activeThreadId: 'thread',
    taskSurface: 'code', taskSurfaceLocked: false, taskSurfaceTransitioning: false,
    composerMode: 'agent', composerModelGroups: [], composerPickList: [], codeAgentPresets: [],
    restoreComposerAttachments: restoreAttachments, setComposerModel, setComposerFastMode,
    setComposerMode: vi.fn(), setComposerReasoningEffort: vi.fn(), updateComposerExecutionSettings: vi.fn(),
    removeQueuedMessage: vi.fn(), guideQueuedMessage: vi.fn()
  } as unknown as Input)
  return { props, setInput: mock.setComposerDraft, restoreAttachments, setComposerModel, setComposerFastMode, draft: () => mock.draft.text }
}

describe('queue composer asynchronous restore', () => {
  beforeEach(() => vi.clearAllMocks())
  it('merges current typing and restores the frozen provider/service tier', async () => {
    const h = ComposerHarness({ id: 'q', text: 'original', providerId: 'provider', model: 'model', accountId: 'account:provider', serviceTier: 'priority' })
    expect(h.props.queuedMessages[0].composerRestoreEligible).toBe(true)
    await expect(h.props.onRestoreQueuedMessageToComposer!('q')).resolves.toBe(true)
    expect(h.draft()).toBe('typed while cancelling\noriginal')
    expect(h.setComposerModel).toHaveBeenCalledWith('model', 'provider')
    expect(h.setComposerFastMode).toHaveBeenCalledWith(true)
  })
  it('does not inject text or settings into a thread selected during attachment restoration', async () => {
    const h = ComposerHarness({ id: 'q', text: 'original', attachments: [{ id: 'image', kind: 'image', name: 'image.png' }] })
    h.restoreAttachments.mockImplementation(async () => { mock.state.activeThreadId = 'other' })
    await expect(h.props.onRestoreQueuedMessageToComposer!('q')).resolves.toBe(false)
    expect(h.setInput).not.toHaveBeenCalled()
    expect(h.setComposerModel).not.toHaveBeenCalled()
  })
  it('does not confirm attachment failures and preserves the existing draft', async () => {
    const h = ComposerHarness({ id: 'q', text: 'original', attachments: [{ id: 'image', kind: 'image', name: 'image.png' }] })
    h.restoreAttachments.mockRejectedValue(new Error('attachment unavailable'))
    await expect(h.props.onRestoreQueuedMessageToComposer!('q')).rejects.toThrow('attachment unavailable')
    expect(h.setInput).not.toHaveBeenCalled()
  })
})

describe('btw command right-panel reveal', () => {
  beforeEach(() => vi.clearAllMocks())

  it('opens the side conversations tab for both draft /btw and seeded /btw', () => {
    const spawnSideConversation = vi.fn()
    const openSideConversationDraft = vi.fn()
    const openSideConversationsTab = vi.fn()
    mock.state = {
      composerModelGroups: [],
      activeThreadId: 'thread',
      route: 'chat',
      blocks: [],
      restoreQueuedMessage: vi.fn()
    } as unknown as ChatState

    const props = useWorkbenchChatComposerProps({
      queuedMessages: [],
      route: 'chat',
      activeThreadId: 'thread',
      taskSurface: 'code',
      taskSurfaceLocked: false,
      taskSurfaceTransitioning: false,
      composerMode: 'agent',
      composerModelGroups: [],
      composerPickList: [],
      codeAgentPresets: [],
      spawnSideConversation,
      openSideConversationDraft,
      openSideConversationsTab
    } as unknown as Input)

    props.onBtwCommand?.()
    expect(openSideConversationDraft).toHaveBeenCalledTimes(1)
    expect(spawnSideConversation).not.toHaveBeenCalled()
    expect(openSideConversationsTab).toHaveBeenCalledTimes(1)

    props.onBtwCommand?.('check this in parallel')
    expect(spawnSideConversation).toHaveBeenCalledWith('check this in parallel')
    expect(openSideConversationsTab).toHaveBeenCalledTimes(2)
  })

  it('does not open the side conversations tab when no active thread exists', () => {
    const openSideConversationDraft = vi.fn()
    const openSideConversationsTab = vi.fn()
    mock.state = {
      composerModelGroups: [],
      activeThreadId: null,
      route: 'chat',
      blocks: [],
      restoreQueuedMessage: vi.fn()
    } as unknown as ChatState

    const props = useWorkbenchChatComposerProps({
      queuedMessages: [],
      route: 'chat',
      activeThreadId: null,
      taskSurface: 'code',
      taskSurfaceLocked: false,
      taskSurfaceTransitioning: false,
      composerMode: 'agent',
      composerModelGroups: [],
      composerPickList: [],
      codeAgentPresets: [],
      spawnSideConversation: vi.fn(),
      openSideConversationDraft,
      openSideConversationsTab
    } as unknown as Input)

    props.onBtwCommand?.()
    expect(openSideConversationDraft).toHaveBeenCalledTimes(1)
    expect(openSideConversationsTab).not.toHaveBeenCalled()
  })
})
