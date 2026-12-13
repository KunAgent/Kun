import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ClawImChannelV1 } from '@shared/app-settings'
import type { ModelProviderModelGroup } from '@shared/kun-gui-api'
import { CLAW_MANAGED_INSTRUCTIONS_HEADING, TurnReasoningEffortSchema } from '@shared/app-settings'
import {
  MAX_COMPOSER_REASONING_EFFORTS,
  MAX_TURN_MODEL_LABELS,
  MAX_THREAD_COMPOSER_SELECTIONS,
  MAX_CODE_WORKSPACE_ROOTS,
  DEFAULT_COMPOSER_CONTEXT_WINDOW_TOKENS,
  clawThreadIdsFromChannels,
  clawThreadTitleLooksManaged,
  compactCodeWorkspaceRoots,
  fallbackComposerModel,
  hydrateBlockModelLabels,
  isClawThread,
  mergeComposerPickList,
  newClawChannel,
  normalizeThreadComposerSelectionMap,
  normalizeTurnModelMap,
  readThreadComposerSelection,
  reconcileCodeWorkspaceRoots,
  composerModeForThread,
  composerReasoningEffortForSelection,
  isNativeAgentRoute,
  normalizeComposerReasoningEffortMap,
  persistComposerReasoningEffort,
  readStoredComposerReasoningEffort,
  rememberThreadComposerHarness,
  rememberThreadComposerMode,
  readThreadComposerMode,
  rememberThreadComposerSelection,
  rememberTurnModel,
  resolveComposerContextWindowTokens
} from './chat-store-helpers'

const TURN_MODEL_STORAGE_KEY = 'kun.turnModelLabel'
const THREAD_COMPOSER_SELECTION_STORAGE_KEY = 'kun.threadComposerSelection.v1'
const COMPOSER_REASONING_EFFORT_STORAGE_KEY = 'kun.composerReasoningEffortByModel.v1'

function createMemoryStorage(): Storage {
  const items = new Map<string, string>()
  return {
    get length() {
      return items.size
    },
    clear: () => items.clear(),
    getItem: (key) => items.get(key) ?? null,
    key: (index) => [...items.keys()][index] ?? null,
    removeItem: (key) => {
      items.delete(key)
    },
    setItem: (key, value) => {
      items.set(key, value)
    }
  }
}

function clawChannel(): ClawImChannelV1 {
  const now = '2026-06-01T00:00:00.000Z'
  return {
    id: 'channel-1',
    provider: 'feishu',
    label: 'Feishu Agent',
    enabled: true,
    model: 'auto',
    threadId: 'kun-channel',
    workspaceRoot: '/Users/zxy/project',
    agentProfile: {
      name: '',
      description: '',
      identity: '',
      personality: '',
      userContext: '',
      replyRules: ''
    },
    conversations: [
      {
        id: 'conversation-1',
        chatId: 'chat-1',
        remoteThreadId: 'remote-1',
        latestMessageId: 'message-1',
        senderId: 'sender-1',
        senderName: 'Alex',
        localThreadId: 'kun-conversation',
        workspaceRoot: '/Users/zxy/project',
        createdAt: now,
        updatedAt: now
      }
    ],
    createdAt: now,
    updatedAt: now
  }
}

describe('chat-store Claw helpers', () => {
  beforeEach(() => {
    vi.stubGlobal('localStorage', createMemoryStorage())
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('compacts code workspace roots while excluding write, temporary, and Claw roots', () => {
    expect(
      compactCodeWorkspaceRoots([
        '/Users/zxy/project-a',
        '/Users/zxy/project-a/',
        '/tmp/transient',
        '/Users/zxy/.deepseekgui/claw/agent/conversations/chat',
        '/Users/zxy/.deepseekgui/default_workspace',
        '~/.deepseekgui/write_workspace',
        '',
        '/Users/zxy/project-b'
      ])
    ).toEqual([
      '/Users/zxy/project-a',
      '/Users/zxy/.deepseekgui/default_workspace',
      '/Users/zxy/project-b'
    ])
  })

  it('deduplicates default workspace aliases', () => {
    expect(
      compactCodeWorkspaceRoots([
        '~/.deepseekgui/default_workspace',
        'C:\\Users\\zxy\\.deepseekgui\\default_workspace',
        'C:\\Users\\zxy\\.deepseekgui\\default_workspace\\'
      ])
    ).toEqual(['~/.deepseekgui/default_workspace'])
  })

  it('caps code workspace roots while keeping the newest unique roots first', () => {
    const roots = Array.from({ length: MAX_CODE_WORKSPACE_ROOTS + 4 }, (_, index) =>
      `/Users/zxy/project-${index}`
    )

    const compacted = compactCodeWorkspaceRoots([
      roots[0],
      roots[0].toUpperCase(),
      ...roots
    ])

    expect(compacted).toHaveLength(MAX_CODE_WORKSPACE_ROOTS)
    expect(compacted[0]).toBe('/Users/zxy/project-0')
    expect(compacted.at(-1)).toBe(`/Users/zxy/project-${MAX_CODE_WORKSPACE_ROOTS - 1}`)
    expect(compacted).not.toContain(`/Users/zxy/project-${MAX_CODE_WORKSPACE_ROOTS}`)
  })

  it('drops Kun branch worktree paths from remembered code workspaces', () => {
    expect(
      compactCodeWorkspaceRoots([
        '/Users/zxy/code/project-a',
        '/Users/zxy/.kun/worktrees/ab12/project-a'
      ])
    ).toEqual(['/Users/zxy/code/project-a'])
  })

  it('drops remembered write-only workspaces from the code workspace list', () => {
    expect(
      reconcileCodeWorkspaceRoots({
        currentRoots: [
          '/Users/zxy/code-project',
          '/Users/zxy/CodeLLMPaper',
          '/Users/zxy/shared-project'
        ],
        codeThreadWorkspaceRoots: ['/Users/zxy/shared-project'],
        writeWorkspaceRoots: [
          '/Users/zxy/CodeLLMPaper',
          '/Users/zxy/shared-project'
        ],
        preservedWorkspaceRoots: ['/Users/zxy/active-code']
      })
    ).toEqual([
      '/Users/zxy/shared-project',
      '/Users/zxy/code-project',
      '/Users/zxy/active-code'
    ])
  })

  it('collects channel and conversation thread ids for Claw sessions', () => {
    const ids = clawThreadIdsFromChannels([clawChannel()])

    expect(ids.has('kun-channel')).toBe(true)
    expect(ids.has('kun-conversation')).toBe(true)
  })

  it('uses product default agent names for new Claw channels', () => {
    const feishu = newClawChannel('feishu')
    const weixin = newClawChannel('weixin')

    expect(feishu.label).toBe('feishu agent')
    expect(feishu.agentProfile.name).toBe('feishu agent')
    expect(weixin.label).toBe('weixin agent')
    expect(weixin.agentProfile.name).toBe('weixin agent')
  })

  it('recognizes Claw managed prompt summaries as Claw sessions', () => {
    expect(
      clawThreadTitleLooksManaged(`${CLAW_MANAGED_INSTRUCTIONS_HEADING} DeepSeek GUI scheduled-task tools`)
    ).toBe(true)
    expect(isClawThread({ id: 'kun-leaked', title: '[Claw:Feishu Agent]' })).toBe(true)
  })

  it('recognizes Claw sessions by registered thread id', () => {
    expect(
      isClawThread(
        { id: 'kun-conversation', title: 'hi' },
        [clawChannel()]
      )
    ).toBe(true)
  })

  it('keeps auto out of the composer pick list', () => {
    const pick = mergeComposerPickList(true, ['auto', 'custom-model', ' '])

    expect(pick).not.toContain('auto')
    expect(pick).toContain('custom-model')
    expect(pick).toContain('deepseek-v4-pro')
    expect(pick).toContain('deepseek-v4-flash')
    expect(mergeComposerPickList(false, ['upstream-model'])).not.toContain('upstream-model')
  })

  it('falls back to the runtime default model, then known defaults', () => {
    const pick = ['a-model', 'custom-model', 'deepseek-v4-flash', 'deepseek-v4-pro']

    expect(fallbackComposerModel(pick, 'custom-model')).toBe('custom-model')
    expect(fallbackComposerModel(pick, 'auto')).toBe('deepseek-v4-pro')
    expect(fallbackComposerModel(pick, 'missing-model')).toBe('deepseek-v4-pro')
    expect(fallbackComposerModel(['a-model'], '')).toBe('a-model')
    expect(fallbackComposerModel([], '')).toBe('')
  })

  it('prefers the configured runtime default over provider ordering', () => {
    const groups: ModelProviderModelGroup[] = [{
      providerId: 'minimax',
      label: 'MiniMax',
      modelIds: ['MiniMax-M3', 'MiniMax-M2']
    }]

    expect(fallbackComposerModel(
      ['MiniMax-M3', 'MiniMax-M2', 'deepseek-v4-pro'],
      'deepseek-v4-pro',
      groups
    )).toBe('deepseek-v4-pro')
  })

  it('resolves context windows from the selected provider model profile', () => {
    const modelGroups: ModelProviderModelGroup[] = [
      {
        providerId: 'other',
        label: 'Other',
        modelIds: ['glm-4.5'],
        modelProfiles: {
          'glm-4.5': {
            contextWindowTokens: 256_000,
            inputModalities: ['text'],
            outputModalities: ['text'],
            supportsToolCalling: true,
            messageParts: ['text']
          }
        }
      },
      {
        providerId: 'zhipu',
        label: 'Zhipu',
        modelIds: ['glm-4.5'],
        modelProfiles: {
          'glm-4.5': {
            contextWindowTokens: 200_000,
            inputModalities: ['text'],
            outputModalities: ['text'],
            supportsToolCalling: true,
            messageParts: ['text']
          }
        }
      }
    ]

    expect(resolveComposerContextWindowTokens(modelGroups, 'glm-4.5', 'zhipu')).toBe(200_000)
  })

  it('falls back to 256k when the selected model lacks a configured window', () => {
    const modelGroups: ModelProviderModelGroup[] = [
      {
        providerId: 'custom',
        label: 'Custom',
        modelIds: ['custom-model'],
        modelProfiles: {
          'custom-model': {
            inputModalities: ['text'],
            outputModalities: ['text'],
            supportsToolCalling: true,
            messageParts: ['text']
          }
        }
      }
    ]

    expect(DEFAULT_COMPOSER_CONTEXT_WINDOW_TOKENS).toBe(1_000_000)
    expect(resolveComposerContextWindowTokens(modelGroups, 'custom-model', 'custom')).toBe(
      DEFAULT_COMPOSER_CONTEXT_WINDOW_TOKENS
    )
    expect(resolveComposerContextWindowTokens(modelGroups, 'missing-model', 'custom')).toBe(
      DEFAULT_COMPOSER_CONTEXT_WINDOW_TOKENS
    )
    expect(resolveComposerContextWindowTokens(modelGroups, '', 'custom')).toBeUndefined()
  })

  it('normalizes and caps persisted turn model labels', () => {
    const raw: Record<string, unknown> = {
      'bad-key': 'bad-model',
      'thread-empty|item-empty': '',
      'thread-number|item-number': 42
    }
    for (let index = 0; index < MAX_TURN_MODEL_LABELS + 5; index += 1) {
      raw[`thread-${index}|item-${index}`] = ` model-${index} `
    }

    const normalized = normalizeTurnModelMap(raw)

    expect(Object.keys(normalized)).toHaveLength(MAX_TURN_MODEL_LABELS)
    expect(normalized['thread-0|item-0']).toBeUndefined()
    expect(normalized['thread-5|item-5']).toBe('model-5')
    expect(normalized['thread-empty|item-empty']).toBeUndefined()
    expect(normalized['thread-number|item-number']).toBeUndefined()
    expect(normalized['bad-key']).toBeUndefined()
  })

  it('persists turn model labels with trimming, pruning, and hydration support', () => {
    const raw: Record<string, string> = {}
    for (let index = 0; index < MAX_TURN_MODEL_LABELS; index += 1) {
      raw[`thread-${index}|item-${index}`] = `model-${index}`
    }
    localStorage.setItem(TURN_MODEL_STORAGE_KEY, JSON.stringify(raw))

    rememberTurnModel(' thread-new ', ' item-new ', ' deepseek-chat ')

    const stored = JSON.parse(localStorage.getItem(TURN_MODEL_STORAGE_KEY) ?? '{}') as Record<string, string>
    expect(Object.keys(stored)).toHaveLength(MAX_TURN_MODEL_LABELS)
    expect(stored['thread-0|item-0']).toBeUndefined()
    expect(stored['thread-new|item-new']).toBe('deepseek-chat')
    expect(
      hydrateBlockModelLabels('thread-new', [
        { kind: 'user', id: 'item-new', text: 'hello' },
        { kind: 'assistant', id: 'assistant-1', text: 'hi' }
      ])
    ).toEqual([
      { kind: 'user', id: 'item-new', text: 'hello', modelLabel: 'deepseek-chat' },
      { kind: 'assistant', id: 'assistant-1', text: 'hi' }
    ])
  })

  it('normalizes and caps per-thread composer selections', () => {
    const raw: Record<string, unknown> = {
      'bad-empty-model': { model: '' },
      'bad-number': 42
    }
    for (let index = 0; index < MAX_THREAD_COMPOSER_SELECTIONS + 5; index += 1) {
      raw[`thread-${index}`] = {
        model: ` model-${index} `,
        providerId: ` provider-${index} `,
        ...(index === 5 ? { source: 'default' } : {})
      }
    }

    const normalized = normalizeThreadComposerSelectionMap(raw)

    expect(Object.keys(normalized)).toHaveLength(MAX_THREAD_COMPOSER_SELECTIONS)
    expect(normalized['thread-0']).toBeUndefined()
    expect(normalized['thread-5']).toEqual({
      model: 'model-5',
      providerId: 'provider-5',
      source: 'default'
    })
    expect(normalized['bad-empty-model']).toBeUndefined()
    expect(normalized['bad-number']).toBeUndefined()
  })

  it('persists composer plan mode independently per thread', () => {
    rememberThreadComposerMode('thread-a', 'plan')
    rememberThreadComposerMode('thread-b', 'agent')

    expect(readThreadComposerMode('thread-a')).toBe('plan')
    expect(readThreadComposerMode('thread-b')).toBe('agent')
  })

  it('persists model efforts independently and keeps Kun Ultra out of the default for new chats', () => {
    const modelEfforts = TurnReasoningEffortSchema.options.filter((effort) => effort !== 'kun-ultra')
    for (const effort of modelEfforts) {
      persistComposerReasoningEffort(`model-${effort}`, 'provider-a', effort)
    }
    persistComposerReasoningEffort('shared-model', 'provider-a', 'off')
    persistComposerReasoningEffort('shared-model', 'provider-b', 'high')

    persistComposerReasoningEffort('shared-model', 'provider-a', 'kun-ultra')
    for (const effort of modelEfforts) {
      expect(readStoredComposerReasoningEffort(`MODEL-${effort}`, 'PROVIDER-A')).toBe(effort)
    }
    expect(readStoredComposerReasoningEffort('shared-model', 'provider-a')).toBe('off')
    expect(readStoredComposerReasoningEffort('shared-model', 'provider-b')).toBe('high')
  })

  it('falls back safely for missing, malformed, and unknown reasoning preferences', () => {
    expect(readStoredComposerReasoningEffort('missing-model', 'provider-a')).toBe('max')

    localStorage.setItem(COMPOSER_REASONING_EFFORT_STORAGE_KEY, '{not-json')
    expect(readStoredComposerReasoningEffort('broken-model', 'provider-a')).toBe('max')

    localStorage.setItem(COMPOSER_REASONING_EFFORT_STORAGE_KEY, JSON.stringify({
      '["provider-a","unknown-model"]': 'turbo'
    }))
    expect(readStoredComposerReasoningEffort('unknown-model', 'provider-a')).toBe('max')
    expect(normalizeComposerReasoningEffortMap({ valid: ' OFF ', invalid: 'turbo' })).toEqual({
      valid: 'off'
    })
  })

  it('normalizes unsupported stored reasoning to the model default and writes it back', () => {
    persistComposerReasoningEffort('reasoning-model', 'provider-a', 'high')
    const groups: ModelProviderModelGroup[] = [{
      providerId: 'provider-a',
      label: 'Provider A',
      modelIds: ['reasoning-model'],
      modelProfiles: {
        'reasoning-model': {
          inputModalities: ['text'],
          outputModalities: ['text'],
          supportsToolCalling: true,
          messageParts: ['text'],
          reasoning: {
            supportedEfforts: ['off', 'medium'],
            defaultEffort: 'medium',
            requestProtocol: 'none'
          }
        }
      }
    }]

    expect(composerReasoningEffortForSelection(groups, 'reasoning-model', 'provider-a')).toBe('medium')
    expect(readStoredComposerReasoningEffort('reasoning-model', 'provider-a')).toBe('medium')
  })

  it('leaves an external Agent at its own level until the user picks one for that model', () => {
    expect(composerReasoningEffortForSelection([], 'gpt-6.1-sol', '', { nativeAgent: true })).toBe('auto')
    expect(readStoredComposerReasoningEffort('gpt-6.1-sol', '')).toBe('max')
    persistComposerReasoningEffort('gpt-6.1-sol', '', 'high')
    expect(composerReasoningEffortForSelection([], 'gpt-6.1-sol', '', { nativeAgent: true })).toBe('high')
    expect(isNativeAgentRoute('codex', '')).toBe(true)
    expect(isNativeAgentRoute('codex', 'native-login')).toBe(true)
    expect(isNativeAgentRoute('claude-code', 'kun-gateway')).toBe(false)
    expect(isNativeAgentRoute('kun', '')).toBe(false)
    expect(isNativeAgentRoute('', '')).toBe(false)
  })

  it('caps the stored reasoning preference registry', () => {
    for (let index = 0; index < MAX_COMPOSER_REASONING_EFFORTS + 5; index += 1) {
      persistComposerReasoningEffort(`model-${index}`, 'provider-a', 'off')
    }

    const stored = JSON.parse(
      localStorage.getItem(COMPOSER_REASONING_EFFORT_STORAGE_KEY) ?? '{}'
    ) as Record<string, string>
    expect(Object.keys(stored)).toHaveLength(MAX_COMPOSER_REASONING_EFFORTS)
    expect(readStoredComposerReasoningEffort('model-0', 'provider-a')).toBe('max')
    expect(readStoredComposerReasoningEffort('model-504', 'provider-a')).toBe('off')
  })

  it('resolves composer mode from stored selection before thread metadata', () => {
    rememberThreadComposerMode('thread-a', 'agent')

    expect(
      composerModeForThread({ id: 'thread-a', mode: 'plan' }, readThreadComposerMode('thread-a'))
    ).toBe('agent')
    expect(composerModeForThread({ id: 'thread-b', mode: 'plan' }, null)).toBe('plan')
    expect(composerModeForThread({ id: 'thread-c', mode: 'agent' }, null)).toBe('agent')
  })

  it('clears native credentials when explicitly switching the persisted selection back to Kun', () => {
    rememberThreadComposerSelection('thread-a', 'native-model', '', 'user', {
      harnessId: 'codex', credentialMode: 'native-login'
    })
    rememberThreadComposerHarness('thread-a', 'kun', '')
    expect(readThreadComposerSelection('thread-a')).toMatchObject({ harnessId: 'kun' })
    expect(readThreadComposerSelection('thread-a')?.credentialMode).toBeUndefined()
  })

  it('persists composer model selections independently per thread', () => {
    rememberThreadComposerSelection(' thread-a ', ' deepseek-v4-pro ', ' deepseek ')
    rememberThreadComposerSelection(' thread-b ', ' MiniMax-M2 ', ' minimax ')

    expect(readThreadComposerSelection('thread-a')).toEqual({
      model: 'deepseek-v4-pro',
      providerId: 'deepseek',
      source: 'user'
    })
    expect(readThreadComposerSelection('thread-b')).toEqual({
      model: 'MiniMax-M2',
      providerId: 'minimax',
      source: 'user'
    })
    expect(JSON.parse(localStorage.getItem(THREAD_COMPOSER_SELECTION_STORAGE_KEY) ?? '{}')).toMatchObject({
      'thread-a': { model: 'deepseek-v4-pro', providerId: 'deepseek', source: 'user' },
      'thread-b': { model: 'MiniMax-M2', providerId: 'minimax', source: 'user' }
    })
  })
})

describe('composer reasoning default without model facts', () => {
  it('shows Auto, as the picker does, instead of an unseen max', () => {
    const profile = { inputModalities: ['text'], outputModalities: ['text'], supportsToolCalling: true, messageParts: ['text'] }
    const groups = [{ providerId: 'p', label: 'P', modelIds: ['m1'], modelProfiles: { m1: profile } }] as never
    expect(composerReasoningEffortForSelection(groups, 'm1', 'p')).toBe('auto')
  })
})
