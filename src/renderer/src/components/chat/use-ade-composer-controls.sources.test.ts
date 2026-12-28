// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { withHarnessReadiness } from '@shared/test-support/harness-readiness'
import { useChatStore } from '../../store/chat-store'
import { captureAdeDraftSendSnapshot } from '../../store/chat-store-ade-send-snapshot'
import { readThreadComposerSelection } from '../../store/chat-store-helpers'
import { useHarnessStore } from '../../store/harness-store'
import type { ComposerSource } from './composer-source-types'
import { useAdeComposerControls } from './use-ade-composer-controls'
import { selectComposerSource, useComposerSources } from './use-composer-sources'

vi.mock('../../store/harness-store', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../store/harness-store')>(),
  loadHarnesses: vi.fn(), loadHarnessModels: vi.fn(), warmHarnessReadiness: vi.fn()
}))
vi.mock('../../lib/harness-defaults', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../lib/harness-defaults')>(),
  useHarnessDefaults: () => ({ codex: { isolation: 'local', permissionMode: 'full-access' } })
}))
vi.mock('./use-ade-worktree-git', () => ({ useAdeWorktreeGit: () => ({ status: 'not-git' }) }))
vi.mock('./use-code-project-defaults', () => ({ useCodeProjectDefaults: () => undefined }))

const rows = [withHarnessReadiness({
  definition: { id: 'codex', displayName: 'Codex', transport: 'codex-app-server', credentialModes: ['native-login'],
    permissionModes: [{ id: 'full-access', label: 'Full access', kunPermissionMode: 'full-access' }],
    modelSource: 'static', staticModels: ['codex-model', 'codex-alternate'], builtin: false },
  status: { harnessId: 'codex', installed: 'yes', login: 'signed-in', checkedAt: '' }
})]
const execution = { approvalPolicy: 'on-request', sandboxMode: 'workspace-write', approvalReviewer: 'user' } as const
const startFrom = { kind: 'default-branch' } as const
let root: Root
let controls: ReturnType<typeof useAdeComposerControls>
let dispose: () => void
const saveSettingsSilent = vi.fn(async () => undefined)

async function render(activeThreadId: string | null = null) {
  function Probe() {
    controls = useAdeComposerControls({ enabled: true, activeThreadId, workspaceRoot: '/repo',
      threadHarnessId: activeThreadId ? 'kun' : undefined, threadTaskWorkspaceId: undefined,
      threadHasUserMessages: Boolean(activeThreadId), hasConfiguredProvider: true,
      onComposerModelChange: useChatStore.getState().setComposerModel })
    return null
  }
  await act(async () => root.render(createElement(Probe)))
}

beforeEach(() => {
  const chat = useChatStore.getState()
  const harnesses = useHarnessStore.getState()
  dispose = () => { useChatStore.setState(chat, true); useHarnessStore.setState(harnesses, true) }
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('kunGui', { saveSettingsSilent })
  saveSettingsSilent.mockClear()
  window.localStorage.clear()
  useChatStore.setState({ route: 'chat', workspaceRoot: '/repo', activeThreadId: null, threads: [],
    adeDraftOpen: true, adeDraftRevision: 3,
    composerHarnessId: 'kun', composerCredentialMode: '', composerModel: 'default-model', composerProviderId: 'first',
    composerModelGroups: [{ providerId: 'first', label: 'First', modelIds: ['default-model'] },
      { providerId: 'second', label: 'Second', modelIds: ['alternate'] }],
    composerMode: 'plan', composerOrchestration: 'graph', composerGatewayBinding: undefined,
    composerRouteExplicitWorkspaceRoot: '', composerIsolationExplicitWorkspaceRoot: '/repo',
    composerIsolation: 'worktree', composerWorktreeStartFrom: startFrom, composerExecutionSettings: execution })
  useHarnessStore.setState({ rows, models: { codex: { models: ['codex-model', 'codex-alternate'], loading: false } } })
  root = createRoot(document.createElement('div'))
})

afterEach(async () => {
  await act(async () => root.unmount())
  dispose()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  window.localStorage.clear()
})

describe('ADE source picker persistence boundary', () => {
  it('updates ACP sources when a draft adds and removes a second repository', async () => {
    const agents = ['devin', 'cursor-cli'].map((id) => {
      const row = withHarnessReadiness({ ...rows[0]!, definition: { ...rows[0]!.definition, id,
        displayName: id, transport: 'acp' }, workspaceSupport: { additionalRoots: id === 'devin' } })
      for (const profile of row.readyProfiles ?? []) profile.readiness = { profileKey: id, usable: true,
        checks: [], authentication: 'verified', checkedAt: '', additionalDirectories: id === 'devin' }
      return row
    })
    useHarnessStore.setState({ rows: agents, models: Object.fromEntries(agents.map(({ definition }) =>
      [definition.id, { models: ['demo'], loading: false }])) })
    let sources: ComposerSource[] = []
    function Picker() {
      controls = useAdeComposerControls({ enabled: true, activeThreadId: null, workspaceRoot: '/repo',
        threadHarnessId: undefined, threadTaskWorkspaceId: undefined, threadHasUserMessages: false, hasConfiguredProvider: true })
      sources = useComposerSources({ context: { adeComposer: controls, effectiveWorkspaceRoot: '/repo' }, open: true }).sources
      return null
    }
    const source = (id: string) => sources.find((s) => s.harnessId === id)
    await act(async () => root.render(createElement(Picker)))
    expect(source('cursor-cli')?.models).toContain('demo')
    await act(async () => useChatStore.setState({ codeWorkspaceFolderSets: { version: 1, sets: [{ primary: '/repo', extraRoots: ['/api'] }] } }))
    expect(controls.workspaceRoots).toEqual(['/repo', '/api'])
    expect(source('devin')?.quota.kind).toBe('subscription')
    expect(source('cursor-cli')?.disabledReason).toMatch(/多仓库|Multi-root/)
    expect(controls.selectHarness('cursor-cli')).toBe(false)
    await act(async () => useChatStore.setState({ codeWorkspaceFolderSets: { version: 1, sets: [] } }))
    expect(controls.workspaceRoots).toEqual(['/repo'])
    expect(source('cursor-cli')?.models).toContain('demo')
  })
  it('changes the Kun provider and model through the source picker without writing global defaults', async () => {
    await render()
    const writeStorage = vi.spyOn(Storage.prototype, 'setItem')
    const source: ComposerSource = { id: 'second', harnessId: 'kun', groupId: 'second', agentLabel: 'Kun',
      label: 'Second', models: ['alternate'], quota: { kind: 'unknown' }, billing: 'api' }
    const regularPicker = vi.fn(useChatStore.getState().setComposerModel)
    await act(async () => {
      expect(selectComposerSource({ canChangeModel: true, adeComposer: controls, onComposerModelChange: regularPicker }, source, 'alternate')).toBe(true)
    })
    expect(regularPicker).not.toHaveBeenCalled()
    expect(useChatStore.getState()).toMatchObject({ composerHarnessId: 'kun', composerModel: 'alternate',
      composerProviderId: 'second', composerRouteExplicitWorkspaceRoot: '/repo', composerMode: 'plan', composerOrchestration: 'graph' })
    expect(writeStorage).not.toHaveBeenCalled()
    expect(saveSettingsSilent).not.toHaveBeenCalled()
  })

  it('switches and returns across Agents without applying isolation or permission defaults', async () => {
    await render()
    const writeStorage = vi.spyOn(Storage.prototype, 'setItem')
    const expectDraftSettings = () => expect(useChatStore.getState()).toMatchObject({
      composerIsolation: 'worktree', composerIsolationExplicitWorkspaceRoot: '/repo', composerWorktreeStartFrom: startFrom,
      composerExecutionSettings: execution, adeDraftRevision: 3
    })
    const codex: ComposerSource = { id: 'codex', harnessId: 'codex', groupId: 'ade-cred:native-login', agentLabel: 'Codex',
      label: 'Codex', models: ['codex-model'], quota: { kind: 'unknown' }, billing: 'subscription' }
    await act(async () => {
      expect(selectComposerSource({ canChangeModel: true, adeComposer: controls }, codex, 'codex-model')).toBe(true)
    })
    expect(useChatStore.getState()).toMatchObject({ composerHarnessId: 'codex', composerCredentialMode: 'native-login',
      composerModel: 'codex-model', composerProviderId: '' })
    expectDraftSettings()
    expect(captureAdeDraftSendSnapshot(useChatStore.getState())).toMatchObject({
      isolation: 'worktree', startFrom,
      composer: { composerHarnessId: 'codex', composerModel: 'codex-model', composerExecutionSettings: execution }
    })
    await act(async () => { expect(controls.selectSourceModel('kun', 'default-model', 'first')).toBe(true) })
    expect(useChatStore.getState()).toMatchObject({ composerHarnessId: 'kun', composerCredentialMode: '',
      composerModel: 'default-model', composerProviderId: 'first' })
    expectDraftSettings()
    expect(writeStorage).not.toHaveBeenCalled()
    expect(saveSettingsSilent).not.toHaveBeenCalled()
  })

  it('does not remember a same-Agent native source pick as a default', async () => {
    useChatStore.setState({ composerHarnessId: 'codex', composerCredentialMode: 'native-login',
      composerModel: 'codex-model', composerProviderId: '' })
    await render()
    const writeStorage = vi.spyOn(Storage.prototype, 'setItem')
    await act(async () => {
      expect(controls.selectSourceModel('codex', 'codex-alternate', 'ade-cred:native-login')).toBe(true)
    })
    expect(useChatStore.getState().composerModel).toBe('codex-alternate')
    expect(writeStorage).not.toHaveBeenCalled()
  })

  it('still saves regular Kun model picker defaults', async () => {
    await render()
    await act(async () => useChatStore.getState().setComposerModel('alternate', 'second'))
    expect(saveSettingsSilent).toHaveBeenCalledExactlyOnceWith({
      agents: { kun: { model: 'alternate', providerId: 'second' } }
    })
  })

  it('still applies regular Agent picker defaults', async () => {
    await render()
    await act(async () => { expect(controls.selectHarnessModel('codex', 'codex-model', 'ade-cred:native-login')).toBe(true) })
    expect(useChatStore.getState()).toMatchObject({ composerIsolation: 'local',
      composerExecutionSettings: { approvalPolicy: 'auto', sandboxMode: 'danger-full-access' } })
  })

  it('rejects a stale draft callback and remembers a valid pick for the active session', async () => {
    await render()
    await act(async () => useChatStore.setState({ activeThreadId: 'saved-thread' }))
    await act(async () => { expect(controls.selectSourceModel('kun', 'alternate', 'second')).toBe(false) })
    expect(readThreadComposerSelection('saved-thread')).toBeNull()
    await render('saved-thread')
    await act(async () => { expect(controls.selectSourceModel('kun', 'alternate', 'second')).toBe(true) })
    expect(readThreadComposerSelection('saved-thread')).toMatchObject({ model: 'alternate', providerId: 'second', source: 'user' })
    expect(saveSettingsSilent).not.toHaveBeenCalled()
  })
})
