// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { withHarnessReadiness } from '@shared/test-support/harness-readiness'
import type { AdeHarnessRow } from '@shared/ade-harnesses'
import type { KunHarnessDefaultsEntryV1 } from '@shared/app-settings'

const fixture = vi.hoisted(() => ({
  defaults: {} as Record<string, KunHarnessDefaultsEntryV1>,
  chat: {
    composerHarnessId: 'claude-code', composerCredentialMode: 'native-login', composerProviderId: '', composerModel: '',
    composerDefaultModel: null as { providerId: string; modelId: string } | null,
    composerModelGroups: [{ providerId: 'kun-provider', label: 'Kun provider', modelIds: ['deepseek-chat'] }],
    composerIsolation: 'local', adeDraftOpen: false, activeThreadId: null as string | null, workspaceRoot: '/repo',
    setComposerHarness: vi.fn(), setComposerModel: vi.fn(), setComposerIsolation: vi.fn(),
    setComposerExecutionSettings: vi.fn(), requestAdeThreadWorkspace: vi.fn()
  },
  harnesses: {
    rows: [] as AdeHarnessRow[], rowsLoading: true,
    claudeAccounts: undefined as { id: string; name: string; credentialStatus: 'ready'; models: string[] }[] | undefined,
    models: {} as Record<string, { models: string[]; loading: boolean }>, providerGroups: {}, sessions: {}
  }
}))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('../../store/chat-store', () => ({
  useChatStore: Object.assign((selector: (state: typeof fixture.chat) => unknown) => selector(fixture.chat), {
    getState: () => fixture.chat
  })
}))
vi.mock('../../store/harness-store', () => ({
  useHarnessStore: Object.assign((selector: (state: typeof fixture.harnesses) => unknown) => selector(fixture.harnesses), {
    getState: () => fixture.harnesses
  }),
  harnessRowAvailable: () => true, harnessRowRunsTurns: () => true, harnessRowUnavailableCode: () => null, harnessModelFingerprint: () => '',
  loadClaudeAccounts: vi.fn(), loadClaudeAccountModelDetails: vi.fn().mockResolvedValue(undefined),
  loadHarnessModels: vi.fn(), loadHarnessProviderGroups: vi.fn(), loadHarnesses: vi.fn(), warmHarnessReadiness: vi.fn()
}))
vi.mock('../../store/task-workspace-store', () => ({ useTaskWorkspaceStore: () => undefined }))
vi.mock('../../history-reference/use-codex-reference-enabled', () => ({ useCodexReferenceEnabled: () => false }))
vi.mock('../../lib/harness-defaults', () => ({ useHarnessDefaults: () => fixture.defaults, harnessPermissionDefault: () => undefined }))
vi.mock('./use-ade-worktree-git', () => ({ useAdeWorktreeGit: () => ({ status: 'not-git' }) }))
vi.mock('./use-code-project-defaults', () => ({ useCodeProjectDefaults: () => undefined }))
import { useAdeComposerControls } from './use-ade-composer-controls'
import { loadHarnesses, loadHarnessModels, loadHarnessProviderGroups } from '../../store/harness-store'

beforeEach(() => {
  vi.mocked(loadHarnesses).mockClear(); vi.mocked(loadHarnessModels).mockClear(); vi.mocked(loadHarnessProviderGroups).mockClear()
  fixture.defaults = {}
  fixture.chat.composerHarnessId = 'claude-code'
  fixture.chat.composerCredentialMode = 'native-login'
  fixture.chat.composerProviderId = ''
  fixture.chat.composerModel = ''
  fixture.chat.activeThreadId = null
  fixture.chat.composerDefaultModel = null
  fixture.chat.composerModelGroups = [{ providerId: 'kun-provider', label: 'Kun provider', modelIds: ['deepseek-chat'] }]
  fixture.harnesses.rows = []
  fixture.harnesses.claudeAccounts = undefined
  fixture.harnesses.models = {}
  fixture.chat.setComposerHarness.mockReset().mockImplementation((id: string, credential: string) => {
    fixture.chat.composerHarnessId = id
    fixture.chat.composerCredentialMode = credential
  })
  fixture.chat.setComposerModel.mockReset().mockImplementation((model: string, providerId: string) => {
    fixture.chat.composerModel = model
    fixture.chat.composerProviderId = providerId
  })
})

describe('external Agent model discovery', () => {
  it('waits for runtime readiness before loading the Agent catalog and native models', async () => {
    ;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    function Probe({ ready }: { ready: boolean }) {
      useAdeComposerControls({ enabled: ready, activeThreadId: null, workspaceRoot: '/repo',
        threadHarnessId: undefined, threadTaskWorkspaceId: undefined, threadHasUserMessages: false,
        hasConfiguredProvider: true })
      return null
    }
    const root = createRoot(document.createElement('div'))
    try {
      await act(async () => root.render(createElement(Probe, { ready: false })))
      expect(loadHarnesses).not.toHaveBeenCalled(); expect(loadHarnessModels).not.toHaveBeenCalled()
      expect(loadHarnessProviderGroups).not.toHaveBeenCalled()
      await act(async () => root.render(createElement(Probe, { ready: true })))
      expect(loadHarnesses).toHaveBeenCalledOnce()
      expect(loadHarnesses).toHaveBeenCalledWith(false, { waitMs: 3_000 })
      expect(loadHarnessModels).toHaveBeenCalledWith('claude-code')
    } finally {
      await act(async () => root.unmount())
      ;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = false
    }
  })
  it('opens a cached menu without a forced wait or a blocking loading indicator', async () => {
    ;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    fixture.harnesses.rows = [withHarnessReadiness({ definition: {
      id: 'devin', displayName: 'Devin', transport: 'acp', credentialModes: ['native-login'],
      permissionModes: [], modelSource: 'probe', staticModels: [], builtin: true
    }, status: { harnessId: 'devin', installed: 'yes', login: 'signed-in', checkedAt: '' } })]
    fixture.harnesses.rowsLoading = true
    let controls!: ReturnType<typeof useAdeComposerControls>
    function Probe() {
      controls = useAdeComposerControls({ enabled: true, activeThreadId: null, workspaceRoot: '/repo',
        threadHarnessId: undefined, threadTaskWorkspaceId: undefined, threadHasUserMessages: false, hasConfiguredProvider: true })
      return null
    }
    const root = createRoot(document.createElement('div'))
    try {
      await act(async () => root.render(createElement(Probe)))
      expect(controls.rowsLoading).toBe(false)
      expect(controls.rows[0]?.definition.id).toBe('devin')
      vi.mocked(loadHarnesses).mockClear()
      await act(async () => controls.refreshRows())
      expect(loadHarnesses).toHaveBeenCalledExactlyOnceWith()
    } finally {
      await act(async () => root.unmount())
      ;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = false
    }
  })
  it('forces a readiness reload from composer menus when an enabled Agent still has no ready proof', async () => {
    ;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    const enabledPending = { ...withHarnessReadiness({ definition: {
      id: 'antigravity', displayName: 'Antigravity', transport: 'acp', credentialModes: ['native-login'],
      permissionModes: [], modelSource: 'probe', staticModels: [], builtin: true
    }, status: { harnessId: 'antigravity', installed: 'yes', login: 'unknown', checkedAt: '' } }), readyProfiles: [] }
    fixture.chat.composerHarnessId = 'antigravity'
    fixture.harnesses.rows = [enabledPending]
    let controls!: ReturnType<typeof useAdeComposerControls>
    function Probe() {
      controls = useAdeComposerControls({ enabled: true, activeThreadId: null, workspaceRoot: '/repo',
        threadHarnessId: undefined, threadTaskWorkspaceId: undefined, threadHasUserMessages: false, hasConfiguredProvider: true })
      return null
    }
    const root = createRoot(document.createElement('div'))
    try {
      await act(async () => root.render(createElement(Probe)))
      vi.mocked(loadHarnesses).mockClear()
      vi.mocked(loadHarnessModels).mockClear()
      await act(async () => controls.refreshRows())
      expect(loadHarnesses).toHaveBeenCalledWith(true, { waitMs: 3_000 })
      vi.mocked(loadHarnesses).mockClear()
      await act(async () => controls.onModelPickerOpen(true))
      // Opening the current model menu may wait for its selected handshake,
      // but must never trigger discovery for all the other installed CLIs.
      expect(loadHarnesses).toHaveBeenCalledWith(true, { waitMs: 3_000, cachedOnly: true })
      expect(loadHarnessModels).toHaveBeenCalledWith('antigravity', false)
    } finally {
      await act(async () => root.unmount())
      ;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = false
    }
  })
  it('loads missing Antigravity levels for the selected model, without probing a fixed budget', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const regular = 'gemini-4-hydrogen', fixed = 'gemini-pro-orchestrator-argon'
    fixture.chat.composerHarnessId = 'antigravity'
    fixture.harnesses.rows = [withHarnessReadiness({ definition: { id: 'antigravity', displayName: 'Antigravity', transport: 'acp',
      credentialModes: ['native-login'], permissionModes: [], modelSource: 'probe', staticModels: [], builtin: true },
      status: { harnessId: 'antigravity', installed: 'yes', login: 'signed-in', checkedAt: '' } })]
    fixture.harnesses.models = { antigravity: { loading: false, models: [regular, fixed] } }
    function Probe() {
      useAdeComposerControls({ enabled: true, activeThreadId: null, workspaceRoot: '/repo', threadHarnessId: undefined,
        threadTaskWorkspaceId: undefined, threadHasUserMessages: false, hasConfiguredProvider: true })
      return null
    }
    const root = createRoot(document.createElement('div'))
    try {
      fixture.chat.composerModel = fixed
      await act(async () => root.render(createElement(Probe)))
      expect(loadHarnessModels).not.toHaveBeenCalledWith('antigravity', false, fixed)
      fixture.chat.composerModel = regular
      await act(async () => root.render(createElement(Probe)))
      expect(loadHarnessModels).toHaveBeenCalledWith('antigravity', false, regular)
    } finally {
      await act(async () => root.unmount())
      vi.unstubAllGlobals()
    }
  })

  it('preserves the selected native account when its default model arrives', async () => {
    ;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    fixture.chat.composerProviderId = 'native-account'
    fixture.harnesses.claudeAccounts = [
      { id: 'native-account', name: 'Native account', credentialStatus: 'ready', models: ['sonnet'] }
    ]
    fixture.harnesses.rows = [withHarnessReadiness({ definition: { id: 'claude-code', displayName: 'Claude Code', transport: 'agent-sdk',
      credentialModes: ['native-login'], permissionModes: [], modelSource: 'probe', staticModels: [], builtin: true },
      status: { harnessId: 'claude-code', installed: 'yes', login: 'signed-in', checkedAt: '' } },
    [{ harnessId: 'claude-code', credentialMode: 'native-login', providerId: 'native-account' }])]
    fixture.harnesses.models = { 'claude-code': { models: ['sonnet'], loading: false } }
    function Probe() {
      useAdeComposerControls({ enabled: true, activeThreadId: null, workspaceRoot: '/repo',
        threadHarnessId: undefined, threadTaskWorkspaceId: undefined, threadHasUserMessages: false,
        hasConfiguredProvider: true })
      return null
    }
    const root = createRoot(document.createElement('div'))
    try {
      await act(async () => root.render(createElement(Probe)))
      expect(fixture.chat.setComposerModel).toHaveBeenCalledWith('sonnet', 'native-account', 'settings')
    } finally {
      await act(async () => root.unmount())
      ;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = false
    }
  })

  it('keeps the ready system-native profile when saved defaults name an unready account', async () => {
    ;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    fixture.chat.composerHarnessId = 'kun'
    fixture.defaults['claude-code'] = { credentialMode: 'native-login', providerId: 'account-a' }
    const systemProfile = { harnessId: 'claude-code', credentialMode: 'native-login' as const }
    fixture.harnesses.rows = [withHarnessReadiness({ definition: { id: 'claude-code', displayName: 'Claude Code', transport: 'agent-sdk',
      credentialModes: ['native-login', 'kun-gateway'], permissionModes: [], modelSource: 'probe', staticModels: ['sonnet'], builtin: true },
      status: { harnessId: 'claude-code', installed: 'yes', login: 'signed-in', checkedAt: '' } }, [systemProfile])]
    let result!: ReturnType<typeof useAdeComposerControls>
    function Probe() {
      result = useAdeComposerControls({ enabled: true, activeThreadId: null, workspaceRoot: '/repo',
        threadHarnessId: undefined, threadTaskWorkspaceId: undefined, threadHasUserMessages: false,
        hasConfiguredProvider: true })
      return null
    }
    const root = createRoot(document.createElement('div'))
    try {
      await act(async () => root.render(createElement(Probe)))
      await act(async () => result.selectHarness('claude-code'))
      expect(fixture.chat.composerHarnessId).toBe('claude-code')
      expect(fixture.chat.composerCredentialMode).toBe('native-login')
      // The store's empty provider ID represents the unnamed system account.
      expect(fixture.chat.composerProviderId).toBe('')
      expect(fixture.chat.setComposerModel).toHaveBeenLastCalledWith('sonnet', '')
    } finally {
      await act(async () => root.unmount())
      ;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = false
    }
  })

  it('never exposes the Kun model catalog while an external Agent row is missing', async () => {
    ;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    let result!: ReturnType<typeof useAdeComposerControls>
    function Probe() {
      result = useAdeComposerControls({ enabled: true, activeThreadId: null, workspaceRoot: '/repo',
        threadHarnessId: undefined, threadTaskWorkspaceId: undefined, threadHasUserMessages: false,
        hasConfiguredProvider: true })
      return null
    }
    const host = document.createElement('div')
    const root = createRoot(host)
    try {
      await act(async () => root.render(createElement(Probe)))
      expect(result.modelGroups).toEqual([])
      expect(result.pickList).toEqual([])
      fixture.harnesses.rows = [withHarnessReadiness({ definition: { id: 'claude-code', displayName: 'Claude Code', transport: 'agent-sdk',
        credentialModes: ['native-login'], permissionModes: [], modelSource: 'static', staticModels: [], builtin: true },
        status: { harnessId: 'claude-code', installed: 'yes', login: 'signed-in', checkedAt: '' } })]
      fixture.harnesses.models = { 'claude-code': { models: ['sonnet'], loading: false } }
      await act(async () => root.render(createElement(Probe)))
      expect(result.modelGroups).toEqual([{ providerId: 'ade-cred:native-login', label: 'adeCredential.agentAccount', agentIconId: 'claude-code', modelIds: ['sonnet'] }])
      expect(result.pickList).toEqual(['sonnet'])
      fixture.chat.composerHarnessId = 'kun'
      await act(async () => root.render(createElement(Probe)))
      expect(result.modelGroups).toBeNull()
      expect(result.pickList).toBeNull()
    } finally {
      await act(async () => root.unmount())
      ;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = false
    }
  })

  it('hides a cached native catalog while its profile readiness is being renewed', async () => {
    ;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    fixture.chat.composerHarnessId = 'devin'
    fixture.chat.composerModel = 'swe-2-high'
    const ready = withHarnessReadiness({ definition: { id: 'devin', displayName: 'Devin', transport: 'acp',
      credentialModes: ['native-login'], permissionModes: [], modelSource: 'probe', staticModels: [], builtin: true },
    status: { harnessId: 'devin', installed: 'yes', login: 'signed-in', checkedAt: '' } })
    fixture.harnesses.rows = [{ ...ready, readyProfiles: [] }]
    fixture.harnesses.models = { devin: { models: ['adaptive', 'swe-2-high'], loading: false } }
    let result!: ReturnType<typeof useAdeComposerControls>
    function Probe() {
      result = useAdeComposerControls({ enabled: true, activeThreadId: null, workspaceRoot: '/repo',
        threadHarnessId: 'devin', threadTaskWorkspaceId: undefined, threadHasUserMessages: true,
        hasConfiguredProvider: true })
      return null
    }
    const root = createRoot(document.createElement('div'))
    try {
      await act(async () => root.render(createElement(Probe)))
      expect(result.modelGroups).toEqual([])
      // An empty list shows "checking this Agent" instead of untyped raw IDs.
      expect(result.pickList).toEqual([])
      expect(result.nativeProfileReady).toBe(false)
      fixture.harnesses.rows = [ready]
      await act(async () => root.render(createElement(Probe)))
      expect(result.pickList).toEqual(['adaptive', 'swe-2-high'])
    } finally {
      await act(async () => root.unmount())
      ;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = false
    }
  })

  it('restores the last valid Kun route in the same draft and uses the configured default in another thread', async () => {
    ;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    fixture.chat.composerHarnessId = 'kun'
    fixture.chat.composerProviderId = 'provider-b'
    fixture.chat.composerModel = 'model-b-2'
    fixture.chat.composerDefaultModel = { providerId: 'provider-b', modelId: 'shared-model' }
    fixture.chat.composerModelGroups = [
      { providerId: 'provider-a', label: 'A', modelIds: ['shared-model'] },
      { providerId: 'provider-b', label: 'B', modelIds: ['model-b', 'model-b-2', 'shared-model'] }
    ]
    fixture.harnesses.rows = [withHarnessReadiness({ definition: { id: 'claude-code', displayName: 'Claude Code', transport: 'agent-sdk',
      credentialModes: ['native-login'], permissionModes: [], modelSource: 'static', staticModels: ['sonnet'], builtin: true },
      status: { harnessId: 'claude-code', installed: 'yes', login: 'signed-in', checkedAt: '' } })]
    let result!: ReturnType<typeof useAdeComposerControls>
    function Probe() {
      result = useAdeComposerControls({ enabled: true, activeThreadId: fixture.chat.activeThreadId, workspaceRoot: '/repo',
        threadHarnessId: undefined, threadTaskWorkspaceId: undefined, threadHasUserMessages: false,
        hasConfiguredProvider: true })
      return null
    }
    const root = createRoot(document.createElement('div'))
    const render = async () => { await act(async () => root.render(createElement(Probe))) }
    try {
      await render()
      await act(async () => result.selectHarness('claude-code'))
      expect(fixture.chat.composerProviderId).toBe('')
      expect(fixture.chat.composerModel).toBe('sonnet')
      await render()
      await act(async () => result.selectHarness('kun'))
      expect(fixture.chat.composerProviderId).toBe('provider-b')
      expect(fixture.chat.composerModel).toBe('model-b-2')
      await render()
      await act(async () => result.selectHarness('claude-code'))
      await render()
      fixture.chat.activeThreadId = 'another-thread'
      fixture.chat.composerProviderId = 'provider-a'
      fixture.chat.composerModel = 'shared-model'
      await render()
      await act(async () => result.selectHarness('kun'))
      expect(fixture.chat.composerHarnessId).toBe('kun')
      expect(fixture.chat.composerProviderId).toBe('provider-b')
      expect(fixture.chat.composerModel).toBe('shared-model')
    } finally {
      await act(async () => root.unmount())
      ;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = false
    }
  })

  it('does not restore a removed Kun model after returning from an external Agent', async () => {
    ;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    fixture.chat.composerHarnessId = 'kun'
    fixture.chat.composerProviderId = 'kun-provider'
    fixture.chat.composerModel = 'deepseek-chat'
    fixture.chat.composerDefaultModel = { providerId: 'kun-provider', modelId: 'deepseek-chat' }
    let result!: ReturnType<typeof useAdeComposerControls>
    function Probe() {
      result = useAdeComposerControls({ enabled: true, activeThreadId: null, workspaceRoot: '/repo',
        threadHarnessId: undefined, threadTaskWorkspaceId: undefined, threadHasUserMessages: false,
        hasConfiguredProvider: true })
      return null
    }
    const root = createRoot(document.createElement('div'))
    try {
      await act(async () => root.render(createElement(Probe)))
      await act(async () => result.selectHarness('claude-code', 'native-login'))
      fixture.chat.composerModelGroups = [{ providerId: 'kun-provider', label: 'Kun provider', modelIds: ['replacement'] }]
      await act(async () => root.render(createElement(Probe)))
      await act(async () => result.selectHarness('kun'))
      expect(fixture.chat.composerModel).toBe('replacement')
    } finally {
      await act(async () => root.unmount())
      ;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = false
    }
  })
})
