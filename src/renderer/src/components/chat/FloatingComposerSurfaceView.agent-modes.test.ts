// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AdeHarnessRow } from '@shared/ade-harnesses'
import type { ModelProviderModelGroup } from '@shared/kun-gui-api'
import { defaultKunRuntimeSettings } from '@shared/app-settings-kun-defaults'
import { withHarnessReadiness } from '@shared/test-support/harness-readiness'
import i18n from '../../i18n'
import type { FloatingComposerRenderContext } from './floating-composer-view-context'
import { FloatingComposerSurfaceView } from './FloatingComposerSurfaceView'
import { FloatingComposerModelPicker } from './FloatingComposerModelPicker'
import { useHarnessStore } from '../../store/harness-store'
import { AgentCenter } from '../ade/AgentCenter'
import { ComposerAgentRail, type ComposerAgentRailProps } from './ComposerAgentRail'

const state = vi.hoisted(() => ({ composerHarnessId: '', runtimeConnection: 'ready', setComposerHarness: vi.fn() }))
vi.mock('../../store/chat-store', () => ({
  useChatStore: Object.assign((selector: (value: typeof state) => unknown) => selector(state), {
    getState: () => state, subscribe: () => () => {}
  })
}))
vi.mock('./FloatingComposerFooterView', () => ({ FloatingComposerFooterView: () => createElement('div', { 'data-usage-footer': true }) }))
vi.mock('./KnowledgeBasePicker', () => ({ KnowledgeBasePicker: () => null }))
vi.mock('../../history-reference/CodexReferenceDialog', () => ({ CodexReferenceDialog: () => null }))

const empty = () => null
const externalHarness: AdeHarnessRow = {
  definition: { id: 'claude-code', displayName: 'Claude Code', transport: 'agent-sdk',
    credentialModes: ['native-login'], permissionModes: [], modelSource: 'static', staticModels: [], builtin: true },
  status: { harnessId: 'claude-code', installed: 'yes', login: 'signed-in', checkedAt: '' }
}
const externalProfile = { harnessId: 'claude-code', credentialMode: 'native-login' as const }
let host: HTMLDivElement
let root: Root
let context: FloatingComposerRenderContext
beforeEach(async () => {
  ;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  await i18n.changeLanguage('en')
  state.composerHarnessId = ''
  state.runtimeConnection = 'ready'
  state.setComposerHarness.mockClear()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  context = {
    FileText: empty, FloatingComposerAgentPicker: () => createElement('div', { 'data-kun-persona-picker': true }),
    FloatingComposerAttachments: empty, FloatingComposerContextCapacity: empty,
    FloatingComposerExecutionPicker: empty, FloatingComposerIsolationPicker: empty,
    FloatingComposerModelPicker: ({ composerModelGroups, agentRail }: { composerModelGroups: ModelProviderModelGroup[]; agentRail?: ComposerAgentRailProps }) =>
      createElement('div', { 'data-test-model-providers': composerModelGroups.map((group) => group.providerId).join(',') },
        agentRail ? createElement(ComposerAgentRail, { ...agentRail, browsedHarnessId: agentRail.controls.harnessId,
          onBrowse: vi.fn(), onClose: vi.fn(), t: i18n.getFixedT('en', 'common') }) : null),
    FloatingComposerTaskProfile: () => createElement('div', { 'data-design-task-profile': true }),
    FloatingComposerTaskSurfacePicker: empty,
    Bot: empty, Folder: empty, GitBranchPicker: empty, ListTodo: empty, Loader2: empty,
    Mic: empty, Plus: empty, Send: empty, Share2: empty, Sparkles: empty, Square: empty, Target: empty,
    VoiceRecordingStrip: empty, WorkspaceProjectPicker: empty, X: empty,
    adeComposerEnabled: true, adeComposer: {
      harnessId: 'kun', harnessLabel: 'Kun', rows: [], rowsLoading: false, enabled: true,
      needsSwitchConfirm: () => false, selectHarness: vi.fn(), selectHarnessModel: vi.fn(() => true), refreshRows: vi.fn()
    },
    canCompose: true, canEditComposer: true, canOpenComposerMenu: true,
    composerModel: 'deepseek-chat', composerModelGroups: [
      { providerId: 'deepseek', label: 'DeepSeek', modelIds: ['deepseek-chat'] },
      { providerId: 'claude-sdk', label: 'Claude Code', kind: 'agent-sdk', modelIds: ['sonnet'] }
    ],
    composerPickList: ['deepseek-chat', 'sonnet'], contextChips: [], attachments: [], fileReferences: [],
    dictation: { status: 'idle' }, draft: { focused: false }, fileMentions: {},
    effectiveWorkspaceRoot: '/repo', input: 'Keep this draft', taskSurface: 'code',
    onTaskSurfaceChange: vi.fn(), onNewRequirement: vi.fn(), designTaskProfile: {},
    showToolbarStartControls: true, showComposerMenuButton: true, showWorkspaceControls: true,
    emptyTaskLayout: true, runtimeReady: true, onComposerModelChange: vi.fn(), t: i18n.getFixedT('en', 'common')
  }
})
afterEach(async () => {
  await act(async () => root.unmount())
  useHarnessStore.setState({ settingsHarnessId: undefined, settingsHarnessTab: undefined })
  host.remove()
  document.body.innerHTML = ''
  ;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = false
})
async function render(): Promise<void> {
  await act(async () => root.render(createElement(FloatingComposerSurfaceView, { context })))
}

describe('unified composer Agent control wiring', () => {
  it.each([
    { id: 'cursor', name: 'Cursor', mode: 'provider', models: ['auto', 'grok-4.7'] },
    { id: 'cursor', name: 'Cursor', mode: 'provider', models: [] },
    { id: 'claude-code', name: 'Claude Code', mode: 'native-login', models: ['claude-sonnet-5'] }
  ] as const)('opens the $name connection tab for catalog $models', async ({ id, name, mode, models }) => {
    await i18n.changeLanguage('zh')
    const openProviders = vi.fn()
    const openSettings = vi.fn()
    const groupId = `ade-cred:${mode}:work`
    context = { ...context, t: i18n.getFixedT('zh', 'common'), openSettings, onConfigureProviders: openProviders,
      FloatingComposerModelPicker, canChangeModel: models.length > 0, composerModel: models[0] ?? '', composerProviderId: groupId,
      composerPickList: models, composerModelGroups: models.length ? [{ providerId: groupId, label: 'Work', modelIds: models }] : [],
      adeComposer: { ...context.adeComposer, harnessId: id, harnessLabel: name, credentialMode: mode } }
    await render()
    await act(async () => host.querySelector<HTMLButtonElement>('[data-composer-model-trigger]')!.click())
    const menu = document.querySelector('[data-composer-model-panel]')!
    const settings = [...menu.querySelectorAll('button')].find((button) => button.textContent === `打开 ${name} 设置`)
    expect(menu.querySelectorAll('[data-model-nav][role="menuitemradio"]').length > 0).toBe(models.length > 0)
    expect(menu.textContent).not.toContain('打开供应商设置')
    expect(settings).toBeDefined()
    await act(async () => settings!.click())
    expect(openSettings).toHaveBeenCalledExactlyOnceWith('agentsHarnesses')
    expect(useHarnessStore.getState()).toMatchObject({ settingsHarnessId: id, settingsHarnessTab: 'connection' })
    expect(openProviders).not.toHaveBeenCalled()
    expect(document.querySelector('[data-composer-model-panel]')).toBeNull()

    const profile = { harnessId: id, credentialMode: mode, providerId: 'work' }
    const row = withHarnessReadiness({
      definition: { ...externalHarness.definition, id, displayName: name, transport: id === 'cursor' ? 'cursor-sdk' : 'agent-sdk',
        credentialModes: [mode], staticModels: [...models] },
      status: { ...externalHarness.status, harnessId: id }
    }, [profile])
    const kun = defaultKunRuntimeSettings()
    kun.harnesses.enabledProfiles = [profile]
    kun.harnesses.defaults[id] = { credentialMode: mode, providerId: 'work' }
    const original = useHarnessStore.getState()
    try {
      useHarnessStore.setState({ rows: [row], rowsLoadedAt: Date.now() })
      await act(async () => root.render(createElement(AgentCenter, { kun, updateKun: vi.fn(), settingsSurface: true })))
      expect(host.querySelector(`#agent-${id}-panel-connection:not([hidden]) [data-agent-accounts="${id}"]`)).not.toBeNull()
    } finally {
      await act(async () => root.render(null))
      useHarnessStore.setState(original, true)
    }
  })

  it('updates the settings destination when Claude switches to the Kun gateway with the menu open', async () => {
    const openProviders = vi.fn()
    const openSettings = vi.fn()
    context = { ...context, FloatingComposerModelPicker, openSettings, onConfigureProviders: openProviders, canChangeModel: true,
      adeComposer: { ...context.adeComposer, harnessId: 'claude-code', credentialMode: 'native-login' } }
    await render()
    await act(async () => host.querySelector<HTMLButtonElement>('[data-composer-model-trigger]')!.click())
    const menu = document.querySelector('[data-composer-model-panel]')!
    expect(menu.textContent).toContain('Open Claude Code settings')
    context.adeComposer = { ...context.adeComposer, credentialMode: 'kun-gateway' }
    await render()
    expect(menu.textContent).not.toContain('Open Claude Code settings')
    const settings = [...menu.querySelectorAll('button')].find((button) => button.textContent === 'Open provider settings')
    await act(async () => settings!.click())
    expect(openProviders).toHaveBeenCalledOnce()
    expect(openSettings).not.toHaveBeenCalled()
    expect(document.querySelector('[data-composer-model-panel]')).toBeNull()
  })

  it('shows the handoff notice only while a started thread has a pending move, and undoes it from there', async () => {
    await render()
    expect(host.querySelector('[data-composer-handoff]')).toBeNull()
    const revertHandoff = vi.fn()
    context.adeComposer = { ...context.adeComposer, harnessId: 'claude-code', harnessLabel: 'Claude Code',
      handoff: { fromHarnessId: 'kun', fromLabel: 'Kun' }, revertHandoff }
    await render()
    expect(host.querySelector('[data-composer-handoff]')?.textContent).toContain('Claude Code')
    await act(async () => host.querySelector<HTMLButtonElement>('[data-composer-handoff-undo]')!.click())
    expect(revertHandoff).toHaveBeenCalledOnce()
  })
  it('shows connection recovery guidance after a real disconnect instead of an endless loading indicator', async () => {
    context.runtimeReady = false; state.runtimeConnection = 'offline'
    await render()
    expect(host.querySelector('[data-composer-waiting-for-kun]')?.textContent).toContain('Reconnect the runtime before sending another message.')
    expect(host.querySelector('[data-composer-agent-rail]')).toBeNull()
  })
  it('reveals Agent/model/usage controls only after Kun is ready and preserves the draft', async () => {
    context.runtimeReady = false
    await render()
    expect(host.querySelector('[data-composer-waiting-for-kun]')).not.toBeNull()
    expect(host.querySelector('[data-composer-agent-rail]')).toBeNull()
    expect(host.querySelector('[data-test-model-providers]')).toBeNull()
    expect(host.querySelector('[data-usage-footer]')).toBeNull()
    expect(host.querySelector('textarea')?.value).toBe('Keep this draft')
    context.runtimeReady = true
    await render()
    expect(host.querySelector('[data-composer-waiting-for-kun]')).toBeNull()
    expect(host.querySelector('[data-composer-agent-rail]')).not.toBeNull()
    expect(host.querySelector('[data-test-model-providers]')).not.toBeNull()
    expect(host.querySelector('[data-usage-footer]')).not.toBeNull()
    expect(host.querySelector('textarea')?.value).toBe('Keep this draft')
  })
  it.each(['interrupt', 'queue'] as const)('keeps Stop available during reconnection (%s)', async (kind) => {
    context.runtimeReady = false; context.primaryActionKind = kind; context.onInterrupt = vi.fn()
    await render()
    await act(async () => host.querySelector<HTMLButtonElement>('[data-composer-waiting-for-kun] button')!.click())
    expect(context.onInterrupt).toHaveBeenCalledOnce()
  })
  it('does not pin an implicit Kun route just by browsing it', async () => {
    await render()
    await act(async () => document.querySelector<HTMLButtonElement>('[data-agent-mode-option="kun-code"]')!.click())
    expect(state.setComposerHarness).not.toHaveBeenCalled()
    expect(context.adeComposer.selectHarness).not.toHaveBeenCalled()
    expect(context.onTaskSurfaceChange).not.toHaveBeenCalled()
    expect(context.onComposerModelChange).not.toHaveBeenCalled()
  })

  it('shows only Kun model routes in the Kun catalog', async () => {
    await render()
    expect(host.querySelector('[data-test-model-providers]')?.getAttribute('data-test-model-providers')).toBe('deepseek')
    // Design is no longer a composer mode; the Code agent opens it with design_open.
    expect(document.querySelector('[data-agent-mode-option="kun-design"]')).toBeNull()
    await act(async () => document.querySelector<HTMLButtonElement>('[data-agent-mode-option="kun-code"]')!.click())
    expect(context.adeComposer.selectHarness).not.toHaveBeenCalled()
    expect(state.setComposerHarness).not.toHaveBeenCalled()
    expect(context.onTaskSurfaceChange).not.toHaveBeenCalled()
    expect(host.querySelector('textarea')?.value).toBe('Keep this draft')
  })

  it('browses while busy and changes the next-message route only on model selection', async () => {
    context = { ...context, busy: true, canChangeModel: true, taskSurface: 'design', FloatingComposerModelPicker }
    context.adeComposer.rows = [withHarnessReadiness(externalHarness, [externalProfile])]
    const originalModels = useHarnessStore.getState().models
    useHarnessStore.setState({ models: { 'claude-code': { models: ['sonnet'], loading: false, loadedAt: Date.now() } } })
    try {
      await render()
      await act(async () => host.querySelector<HTMLButtonElement>('[data-composer-model-trigger]')!.click())
      const railItem = document.querySelector<HTMLButtonElement>('[data-agent-mode-option="claude-code"]')!
      expect(railItem.disabled).toBe(false)
      await act(async () => railItem.click())
      expect(context.adeComposer.selectHarness).not.toHaveBeenCalled()
      expect(context.adeComposer.selectHarnessModel).not.toHaveBeenCalled()
      expect(context.onTaskSurfaceChange).not.toHaveBeenCalled()
      expect(host.querySelector('textarea')?.value).toBe('Keep this draft')
      await act(async () => document.querySelector<HTMLButtonElement>('[data-model-nav][title="sonnet"]')!.click())
      expect(context.adeComposer.selectHarnessModel).toHaveBeenCalledExactlyOnceWith('claude-code', 'sonnet', 'ade-cred:native-login')
      expect(context.onTaskSurfaceChange).toHaveBeenCalledExactlyOnceWith('code')
      expect(host.querySelector('textarea')?.value).toBe('Keep this draft')
    } finally {
      await act(async () => useHarnessStore.setState({ models: originalModels }))
    }
  })

  it.each(['default-disabled', 'expired-proof'])('omits an installed external Agent with %s', async (state) => {
    context.taskSurface = 'design'
    context.adeComposer.rows = [state === 'default-disabled' ? externalHarness : {
      ...withHarnessReadiness(externalHarness, [externalProfile]),
      readyProfiles: [{ ...externalProfile, expiresAt: '2000-01-01T00:00:00Z' }]
    }]
    await render()
    expect(document.querySelector('[data-agent-mode-option="claude-code"]')).toBeNull()
    expect(context.adeComposer.selectHarness).not.toHaveBeenCalled()
    expect(context.onTaskSurfaceChange).not.toHaveBeenCalled()
    expect(host.querySelector('textarea')?.value).toBe('Keep this draft')
  })

  it('hides Kun design, requirements and persona controls for an external Agent, including stale Design state', async () => {
    context.adeComposer.harnessId = 'claude-code'
    context.adeComposer.harnessLabel = 'Claude Code'
    context.adeComposer.rows = [withHarnessReadiness(externalHarness, [externalProfile])]
    context.taskSurface = 'design'
    await render()
    expect(host.querySelector('[data-agent-rail-item][aria-checked="true"]')?.getAttribute('data-harness-id')).toBe('claude-code')
    expect(host.querySelector('[data-design-task-profile]')).toBeNull()
    expect(host.querySelector('[data-kun-persona-picker]')).toBeNull()
    context.taskSurface = 'code'
    await render()
    expect(host.querySelector('[data-composer-new-requirement]')).toBeNull()
    context.adeComposer.harnessId = 'kun'
    context.adeComposer.harnessLabel = 'Kun'
    await render()
    expect(host.querySelector('[data-composer-new-requirement]')).not.toBeNull()
  })
})
