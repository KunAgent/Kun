import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  applyPromptTagSkillPrefix,
  createPromptTagAttachment,
  DEFAULT_WORKSPACE_SHORTCUT,
  LOCAL_MODEL_PROVIDER_SKILL_ID,
  promptTagFromComposerContext,
  resolveKnownDefaultWorkspaceRoot
} from './prompt-tag-attachment'
import {
  consumePendingLocalProviderSettingsKey,
  launchLocalProviderChat,
  openLocalProviderSettings
} from './launch-local-provider-chat'
import { useChatStore } from '../store/chat-store'

const initialStoreState = useChatStore.getState()

afterEach(() => {
  useChatStore.setState(initialStoreState)
  vi.restoreAllMocks()
})

describe('prompt-tag-attachment', () => {
  it('round-trips prompt-tag composer context attachments cleanly', async () => {
    const attachment = await createPromptTagAttachment({
      workspaceRoot: '/Users/tester/.kun/default_workspace',
      draft: {
        skillId: LOCAL_MODEL_PROVIDER_SKILL_ID,
        label: '接入本地模型供应商',
        summary: '默认目录 · 生成本地扩展包',
        instructionsHint: '自动激活本地供应商扩展规范',
        mode: 'edit',
        targetExtensionId: 'local.my-gateway',
        targetDirectoryName: 'local-providers/my-gateway',
        targetDisplayName: 'My Gateway'
      },
      now: 1_700_000_000_000
    })

    const parsed = promptTagFromComposerContext(attachment)
    expect(parsed).toEqual({
      skillId: 'local-model-provider',
      label: '接入本地模型供应商',
      summary: '默认目录 · 生成本地扩展包',
      instructionsHint: '自动激活本地供应商扩展规范',
      mode: 'edit',
      targetExtensionId: 'local.my-gateway',
      targetDirectoryName: 'local-providers/my-gateway',
      targetDisplayName: 'My Gateway'
    })
  })

  it('prefixes outgoing prompt with /skill:<id> while keeping displayText clean', async () => {
    const attachment = await createPromptTagAttachment({
      workspaceRoot: '/Users/tester/.kun/default_workspace',
      draft: {
        skillId: LOCAL_MODEL_PROVIDER_SKILL_ID,
        label: '接入本地模型供应商',
        summary: '生成本地扩展包'
      }
    })

    const prefixed = applyPromptTagSkillPrefix('帮我接入公司内网模型', undefined, [attachment])
    expect(prefixed).toEqual({
      prompt: '/skill:local-model-provider 帮我接入公司内网模型',
      displayText: '帮我接入公司内网模型'
    })

    const alreadyExplicit = applyPromptTagSkillPrefix(
      '/skill:local-model-provider 帮我接入',
      undefined,
      [attachment]
    )
    expect(alreadyExplicit).toEqual({
      prompt: '/skill:local-model-provider 帮我接入',
      displayText: undefined
    })
  })

  it('resolves known absolute default workspace path when present', () => {
    expect(resolveKnownDefaultWorkspaceRoot({
      workspaceRoot: '/Users/tester/other-project',
      codeWorkspaceRoots: ['/Users/tester/a', '/Users/tester/.kun/default_workspace']
    })).toBe('/Users/tester/.kun/default_workspace')

    expect(resolveKnownDefaultWorkspaceRoot({
      workspaceRoot: '/Users/tester/other-project',
      codeWorkspaceRoots: ['/Users/tester/a']
    })).toBe(DEFAULT_WORKSPACE_SHORTCUT)
  })

  it('closes settings, switches to default workspace, opens fresh chat, and injects prompt tag', async () => {
    const closeSettings = vi.fn()
    const selectWorkspaceRoot = vi.fn(async () => {
      useChatStore.setState({
        route: 'chat',
        activeThreadId: null,
        workspaceRoot: '/Users/tester/.kun/default_workspace'
      })
      return '/Users/tester/.kun/default_workspace'
    })
    const clearActiveThreadSelection = vi.fn()
    const setRoute = vi.fn()
    const attachComposerContext = vi.fn()

    useChatStore.setState({
      route: 'settings',
      runtimeConnection: 'ready',
      activeThreadId: 'thr_existing',
      workspaceRoot: '/Users/tester/some-project',
      codeWorkspaceRoots: ['/Users/tester/.kun/default_workspace'],
      closeSettings,
      selectWorkspaceRoot,
      clearActiveThreadSelection,
      setRoute,
      attachComposerContext
    })

    const ok = await launchLocalProviderChat({ zh: true, mode: 'create' })
    expect(ok).toBe(true)
    expect(closeSettings).toHaveBeenCalledTimes(1)
    expect(selectWorkspaceRoot).toHaveBeenCalledWith('/Users/tester/.kun/default_workspace')
    expect(attachComposerContext).toHaveBeenCalledTimes(1)
    const call = attachComposerContext.mock.calls[0]?.[0]
    expect(call.workspaceRoot).toBe('/Users/tester/.kun/default_workspace')
    expect(promptTagFromComposerContext(call.attachment)?.skillId).toBe(LOCAL_MODEL_PROVIDER_SKILL_ID)
  })

  it('switches external agent back to Kun, preserves troubleshoot diagnostics, and warns on failed workspace switch', async () => {
    const closeSettings = vi.fn()
    const selectWorkspaceRoot = vi.fn(async () => null)
    const clearActiveThreadSelection = vi.fn()
    const setRoute = vi.fn()
    const setComposerHarness = vi.fn()
    const setError = vi.fn()
    const attachComposerContext = vi.fn()

    useChatStore.setState({
      route: 'settings',
      runtimeConnection: 'ready',
      activeThreadId: null,
      composerHarnessId: 'codex',
      error: null,
      workspaceRoot: '/Users/tester/other',
      codeWorkspaceRoots: [],
      closeSettings,
      selectWorkspaceRoot,
      clearActiveThreadSelection,
      setRoute,
      setComposerHarness,
      setError,
      attachComposerContext
    })

    await launchLocalProviderChat({
      zh: true,
      mode: 'troubleshoot',
      extensionId: 'local.qwen-local',
      extensionDisplayName: 'Qwen Local',
      relativeDirectory: 'local-providers/qwen-local',
      diagnosticError: 'ECONNREFUSED 127.0.0.1:8080'
    })

    expect(setComposerHarness).toHaveBeenCalledWith('kun', '')
    expect(setError).toHaveBeenCalledWith(expect.stringContaining('default_workspace'))
    const tag = promptTagFromComposerContext(attachComposerContext.mock.calls[0]?.[0]?.attachment)
    expect(tag?.mode).toBe('troubleshoot')
    expect(tag?.diagnosticError).toBe('ECONNREFUSED 127.0.0.1:8080')
    expect(tag?.securityNote).toContain('仅本机生效')
  })

  it('records and consumes pending local provider selection key when jumping back to Provider Settings', () => {
    const openSettings = vi.fn()
    useChatStore.setState({ openSettings })
    openLocalProviderSettings('candidate:/Users/tester/.kun/default_workspace/local-providers/qwen-local')
    expect(openSettings).toHaveBeenCalledWith('providers')
    expect(consumePendingLocalProviderSettingsKey()).toBe(
      'candidate:/Users/tester/.kun/default_workspace/local-providers/qwen-local'
    )
    expect(consumePendingLocalProviderSettingsKey()).toBeNull()
  })
})
