import { createElement } from 'react'
import { localErrorMessage, localProviderStatus } from './settings-section-providers-local-extensions-status'
import { ExtensionAccountManagement } from '../extensions/ExtensionAccountManagement'

vi.mock('../extensions/ExtensionAccountManagement', () => ({ ExtensionAccountManagement: () => null }))
import { describe, expect, it, vi } from 'vitest'
import { create, act } from 'react-test-renderer'
import {
  candidateExtensionKey,
  hasMatchingLocalProviders,
  installedExtensionKey,
  LocalExtensionProviderDetailPanel,
  LocalExtensionSidebarGroup,
  relativeLocalProviderDir,
  type InstalledLocalProviderExtension,
  type LocalProviderExtensionsState
} from './settings-section-providers-local-extensions'

function makeState(overrides: Partial<LocalProviderExtensionsState> = {}): LocalProviderExtensionsState {
  const installedItem: InstalledLocalProviderExtension = {
    key: installedExtensionKey('local.my-gateway'),
    entry: {
      id: 'local.my-gateway',
      selectedVersion: '0.1.0',
      globallyEnabled: true,
      effectiveEnabled: true,
      workspaceEnablement: {},
      workspacePermissionGrants: {},
      useDevelopment: true,
      versions: [],
      development: {
        id: 'local.my-gateway',
        version: '0.1.0',
        path: '/Users/tester/.kun/default_workspace/local-providers/my-gateway',
        source: { type: 'development' },
        requestedPermissions: ['providers.register', 'accounts.read', 'accounts.use:my-gateway', 'accounts.manage:my-gateway'],
        grantedPermissions: ['providers.register', 'accounts.read', 'accounts.use:my-gateway', 'accounts.manage:my-gateway'],
        apiVersion: '1.5.0',
        manifestVersion: 1,
        stateSchemaVersion: 1,
        displayName: 'My Gateway',
        modelProviders: [{
          id: 'my-gateway',
          displayName: 'My Gateway',
          authenticationProviderId: 'my-auth',
          credentialHosts: ['api.example.com'],
          adapterApiVersion: '1.0.0',
          models: [{
            id: 'm1',
            displayName: 'Model 1',
            capabilities: { input: ['text'], output: ['text'], reasoning: false, tools: true, parallelTools: false, streaming: true }
          }]
        }],
        authentication: [{ id: 'my-auth', displayName: 'API Key', type: 'api-key' }],
        mutable: true
      }
    },
    version: undefined as never,
    catalogEntries: [],
    displayName: 'My Gateway',
    modelCount: 1,
    hasValidBinding: false,
    enabled: true,
    relativeDirectory: 'local-providers/my-gateway'
  }
  installedItem.version = installedItem.entry.development!

  return {
    supported: true,
    workspaceRoot: '/Users/tester/.kun/default_workspace',
    installed: [installedItem],
    pendingCandidates: [{
      path: '/Users/tester/.kun/default_workspace/local-providers/new-relay',
      relativeDirectory: 'local-providers/new-relay',
      directoryName: 'new-relay',
      extensionId: 'local.new-relay',
      displayName: 'New Relay',
      version: '0.1.0',
      main: 'extension.mjs',
      activationEvents: ['onModelProvider:new-relay'],
      permissions: ['providers.register', 'network:127.0.0.1'],
      providerIds: ['new-relay'],
      modelCount: 2,
      valid: true
    }],
    candidatesRoot: '/Users/tester/.kun/default_workspace/local-providers',
    selected: null,
    loading: false,
    busyKey: null,
    notice: null,
    setRegistration: vi.fn(),
    retryActivation: vi.fn(async () => undefined),
    reviewPermissions: vi.fn(async () => undefined),
    copy: (zh) => zh,
    refresh: vi.fn(async () => undefined),
    syncComposerModels: vi.fn(),
    openCreateInChat: vi.fn(async () => undefined),
    openEditInChat: vi.fn(async () => undefined),
    openTroubleshootInChat: vi.fn(async () => undefined),
    openDirectory: vi.fn(async () => undefined),
    installFromDirectory: vi.fn(async () => undefined),
    pickAndInstallDirectory: vi.fn(async () => undefined),
    toggleEnabled: vi.fn(async () => undefined),
    reloadExtension: vi.fn(async () => undefined),
    applyPermissions: vi.fn(async () => true),
    uninstallExtension: vi.fn(async () => undefined),
    ...overrides
  }
}

function renderInstalled(state: LocalProviderExtensionsState) {
  let renderer!: ReturnType<typeof create>
  act(() => {
    renderer = create(createElement(LocalExtensionProviderDetailPanel, {
      state, selection: { kind: 'installed', item: state.installed[0]! }
    }))
  })
  return renderer.root
}

describe('local provider lifecycle', () => {
  it.each(['trust', 'review'] as const)('offers one in-place %s action instead of a toggle or account controls', (kind) => {
    const state = makeState()
    const item = state.installed[0]!
    item.entry.workspaceTrusted = false
    item.hasValidBinding = true
    if (kind === 'review') item.actionError = 'EXTENSION_PERMISSION_CONSENT_REQUIRED'
    const root = renderInstalled(state)
    expect(root.findAllByType(ExtensionAccountManagement)).toHaveLength(0)
    expect(root.findAllByProps({ 'data-testid': 'local-provider-toggle-enable' })).toHaveLength(0)
    expect(root.findAllByProps({ 'data-testid': 'local-provider-reload' })).toHaveLength(0)
    const button = root.findByProps({ 'data-testid': `local-provider-${kind}` })
    act(() => { button.props.onClick() })
    expect(state.toggleEnabled).not.toHaveBeenCalled()
    expect(state.reviewPermissions).toHaveBeenCalledWith(item.entry.id)
  })

  it('hides stale ready state and account requests during reload', () => {
    const state = makeState()
    const item = state.installed[0]!
    item.diagnostic = { extensionId: item.entry.id, lifecycleState: 'active', active: true, circuitOpen: false, consecutiveFailures: 0, restartCount: 0 }
    item.hasValidBinding = true
    state.busyKey = `reload:${item.entry.id}`
    expect(localProviderStatus(item, state.copy, state.busyKey).kind).toBe('activating')
    expect(renderInstalled(state).findAllByType(ExtensionAccountManagement)).toHaveLength(0)
  })

  it.each(['disabled', 'inactive', 'failed'] as const)('does not mount accounts or claim readiness while %s', (kind) => {
    const state = makeState()
    const item = state.installed[0]!
    item.enabled = kind !== 'disabled'
    item.hasValidBinding = true
    if (kind !== 'inactive') item.actionError = 'ACTIVATION_TIMEOUT'
    expect(localProviderStatus(item, state.copy).kind).toBe(kind)
    const root = renderInstalled(state)
    expect(root.findAllByType(ExtensionAccountManagement)).toHaveLength(0)
    expect(root.findAllByProps({ 'data-testid': 'local-provider-error-reload' })).toHaveLength(kind === 'disabled' ? 0 : 1)
  })

  it('requires active diagnostics and reacts to account readiness and registration failure', () => {
    const state = makeState()
    const item = state.installed[0]!
    item.diagnostic = { extensionId: item.entry.id, lifecycleState: 'active', active: true, circuitOpen: false, consecutiveFailures: 0, restartCount: 0 }
    expect(localProviderStatus(item, state.copy).kind).toBe('account')
    const accounts = renderInstalled(state).findByType(ExtensionAccountManagement)
    act(() => { accounts.props.onRegistrationError('provider-not-registered') })
    expect(state.setRegistration).toHaveBeenCalledWith({ key: item.key, ready: false, error: 'provider-not-registered' })
    item.hasValidBinding = true
    item.registration = { ready: true }
    expect(localProviderStatus(item, state.copy)).toMatchObject({ kind: 'ready', message: expect.stringContaining('模型列表') })
    item.registration = { ready: false, error: 'provider-not-registered' }
    expect(localProviderStatus(item, state.copy).kind).toBe('failed')
    expect(renderInstalled(state).findAllByType(ExtensionAccountManagement)).toHaveLength(0)
  })

  it('keeps raw errors inside closed technical details and translates unknown errors', () => {
    const state = makeState()
    state.installed[0]!.actionError = 'ACTIVATION_TIMEOUT'
    const root = renderInstalled(state)
    const details = root.findByType('details')
    expect(details.props.open).toBeFalsy()
    expect(details.findByType('pre').children).toEqual(['ACTIVATION_TIMEOUT'])
    expect(root.findAll((node) => node.children.includes('ACTIVATION_TIMEOUT'))).toHaveLength(1)
    expect(localErrorMessage('ACTIVATION_TIMEOUT', state.copy)).toContain('超时')
    expect(localErrorMessage('opaque failure', state.copy)).toContain('技术详情')
  })
})

describe('settings-section-providers-local-extensions', () => {
  it('extracts relative local-providers directory names safely and evaluates search matches', () => {
    expect(relativeLocalProviderDir('/Users/tester/.kun/default_workspace/local-providers/my-gateway'))
      .toBe('local-providers/my-gateway')
    expect(relativeLocalProviderDir('/tmp/random/folder')).toBeUndefined()

    const state = makeState()
    expect(hasMatchingLocalProviders(state, 'gateway')).toBe(true)
    expect(hasMatchingLocalProviders(state, 'new-relay')).toBe(true)
    expect(hasMatchingLocalProviders(state, 'nonexistent-xyz')).toBe(false)
  })

  it('renders empty guidance state when no local providers or candidates exist', () => {
    const state = makeState({ installed: [], pendingCandidates: [] })
    let renderer!: ReturnType<typeof create>
    act(() => {
      renderer = create(
        createElement(LocalExtensionSidebarGroup, {
          state,
          query: '',
          selectedKey: null,
          onSelectKey: vi.fn(),
          t: (_key: string, opts?: Record<string, unknown>) => String(opts?.defaultValue ?? '')
        })
      )
    })
    expect(renderer.root.findByProps({ 'data-testid': 'local-provider-sidebar-empty' })).toBeTruthy()
  })

  it('renders installed local extensions and pending candidates in sidebar and triggers actions', () => {
    const state = makeState()
    const onSelectKey = vi.fn()
    let renderer!: ReturnType<typeof create>
    act(() => {
      renderer = create(
        createElement(LocalExtensionSidebarGroup, {
          state,
          query: '',
          selectedKey: null,
          onSelectKey,
          t: (_key: string, opts?: Record<string, unknown>) => String(opts?.defaultValue ?? '')
        })
      )
    })
    const installedBtn = renderer.root.findByProps({ 'data-testid': 'local-provider-item-local.my-gateway' })
    const candidateBtn = renderer.root.findByProps({ 'data-testid': 'local-provider-candidate-new-relay' })
    const addViaChatBtn = renderer.root.findByProps({ 'data-testid': 'local-provider-ai-create-sidebar' })

    act(() => { installedBtn.props.onClick() })
    expect(onSelectKey).toHaveBeenCalledWith(installedExtensionKey('local.my-gateway'))

    act(() => { candidateBtn.props.onClick() })
    expect(onSelectKey).toHaveBeenCalledWith(candidateExtensionKey(state.pendingCandidates[0]!.path))

    act(() => { addViaChatBtn.props.onClick() })
    expect(state.openCreateInChat).toHaveBeenCalledTimes(1)
  })

  it('renders valid candidate detail with manifest card, open-dir, and review & install', () => {
    const state = makeState()
    const candidate = state.pendingCandidates[0]!
    let renderer!: ReturnType<typeof create>
    act(() => {
      renderer = create(
        createElement(LocalExtensionProviderDetailPanel, {
          state,
          selection: { kind: 'candidate', item: candidate }
        })
      )
    })
    expect(renderer.root.findByProps({ 'data-testid': 'local-provider-manifest-valid-banner' })).toBeTruthy()
    expect(renderer.root.findByProps({ 'data-testid': 'local-provider-manifest-summary' })).toBeTruthy()

    const installBtn = renderer.root.findByProps({ 'data-testid': 'local-provider-install-candidate' })
    act(() => { installBtn.props.onClick() })
    expect(state.installFromDirectory).toHaveBeenCalledWith(candidate.path, candidate.extensionId)

    const openDirBtn = renderer.root.findByProps({ 'data-testid': 'local-provider-open-dir' })
    act(() => { openDirBtn.props.onClick() })
    expect(state.openDirectory).toHaveBeenCalledWith(candidate.path)
  })

  it('promotes fix-in-chat primary CTA and disables install when candidate manifest is invalid', () => {
    const state = makeState()
    const broken = {
      ...state.pendingCandidates[0]!,
      valid: false,
      error: 'reserved publisher: kun'
    }
    let renderer!: ReturnType<typeof create>
    act(() => {
      renderer = create(
        createElement(LocalExtensionProviderDetailPanel, {
          state,
          selection: { kind: 'candidate', item: broken }
        })
      )
    })
    const installBtn = renderer.root.findByProps({ 'data-testid': 'local-provider-install-candidate' })
    expect(installBtn.props.disabled).toBe(true)

    const repairBtn = renderer.root.findByProps({ 'data-testid': 'local-provider-repair-candidate' })
    act(() => { repairBtn.props.onClick() })
    expect(state.openTroubleshootInChat).toHaveBeenCalledWith({
      extensionId: broken.extensionId,
      displayName: broken.displayName,
      relativeDirectory: broken.relativeDirectory,
      diagnosticError: 'reserved publisher: kun'
    })
  })

  it('renders runtime error quick actions (reload & troubleshoot in chat) for installed local extension', () => {
    const base = makeState()
    const itemWithError: InstalledLocalProviderExtension = {
      ...base.installed[0]!,
      diagnostic: {
        extensionId: 'local.my-gateway',
        lifecycleState: 'failed',
        restartCount: 1,
        lastError: { code: 'CONNECT_FAILED', message: 'ECONNREFUSED 127.0.0.1:8080' }
      } as InstalledLocalProviderExtension['diagnostic']
    }
    const state = makeState({ installed: [itemWithError] })
    let renderer!: ReturnType<typeof create>
    act(() => {
      renderer = create(
        createElement(LocalExtensionProviderDetailPanel, {
          state,
          selection: { kind: 'installed', item: itemWithError }
        })
      )
    })
    expect(renderer.root.findByProps({ 'data-testid': 'local-provider-runtime-error' })).toBeTruthy()
    const reloadBtn = renderer.root.findByProps({ 'data-testid': 'local-provider-error-reload' })
    act(() => { reloadBtn.props.onClick() })
    expect(state.reloadExtension).toHaveBeenCalledWith('local.my-gateway')

    const fixBtn = renderer.root.findByProps({ 'data-testid': 'local-provider-error-troubleshoot' })
    act(() => { fixBtn.props.onClick() })
    expect(state.openTroubleshootInChat).toHaveBeenCalledWith({
      extensionId: 'local.my-gateway',
      displayName: 'My Gateway',
      relativeDirectory: 'local-providers/my-gateway',
      diagnosticError: 'CONNECT_FAILED: ECONNREFUSED 127.0.0.1:8080'
    })
  })
})
