import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
  MODEL_PROVIDER_PRESETS,
  defaultKunRuntimeSettings,
  defaultModelProviderSettings,
  getModelProviderPreset,
  modelProviderPresetAccountProfile,
  modelProviderPresetProfile,
  resolveWriteInlineCompletionApiKey,
  resolveKunRuntimeSettings,
  type AppSettingsV1
} from '../shared/app-settings'
import {
  LEGACY_PROVIDER_SOURCE_PREFIX,
  LegacyProviderSettingsMigrationCoordinator,
  projectRegistryCredentials
} from './legacy-provider-settings-migration'
import { providersConfigForRuntime } from './runtime/kun-runtime-model-config'
import { syncGuiManagedKunConfig } from './runtime/kun-runtime-config-service'
import { JsonSettingsStore } from './settings-store'

describe('LegacyProviderSettingsMigrationCoordinator', () => {
  it('projects the final Registry generation only for Main request consumers', async () => {
    const defaults = await new JsonSettingsStore(await mkdtemp(join(tmpdir(), 'kun-registry-projection-'))).load()
    const settings = {
      ...defaults,
      provider: {
        ...defaults.provider,
        providers: defaults.provider.providers.map((provider) => provider.id === 'deepseek'
          ? { ...provider, apiKey: 'stale-settings-key' }
          : provider)
      },
      agents: {
        ...defaults.agents,
        kun: { ...defaults.agents.kun, providerId: 'deepseek', apiKey: 'stale-runtime-key' }
      }
    }

    const projected = await projectRegistryCredentials(settings, async (providerId) => ({
      authoritative: providerId === 'deepseek',
      apiKey: providerId === 'deepseek' ? 'final-registry-key' : ''
    }))

    expect(resolveKunRuntimeSettings(projected).apiKey).toBe('final-registry-key')
    expect(resolveWriteInlineCompletionApiKey(projected)).toBe('final-registry-key')
    expect(projected.agents.kun.apiKey).toBe('')
    expect(settings.provider.providers[0]?.apiKey).toBe('stale-settings-key')
  })

  it('projects one requested provider without resolving unrelated credentials', async () => {
    const defaults = await new JsonSettingsStore(
      await mkdtemp(join(tmpdir(), 'kun-targeted-registry-projection-'))
    ).load()
    const defaultProvider = defaults.provider.providers[0]!
    const targetProvider = {
      ...defaultProvider,
      id: 'opencode-go-2',
      name: 'OpenCode Go 2',
      apiKey: ''
    }
    const unrelatedProvider = {
      ...defaultProvider,
      id: 'grok-subscription',
      name: 'Grok subscription',
      apiKey: ''
    }
    const settings: AppSettingsV1 = {
      ...defaults,
      provider: {
        ...defaults.provider,
        providers: [defaultProvider, unrelatedProvider, targetProvider]
      }
    }
    const resolve = vi.fn(async (providerId: string) => {
      if (providerId === unrelatedProvider.id) {
        throw new Error('unrelated OAuth refresh failed')
      }
      return {
        authoritative: true,
        apiKey: providerId === targetProvider.id ? 'target-provider-key' : ''
      }
    })

    const projected = await projectRegistryCredentials(
      settings,
      resolve,
      [targetProvider.id]
    )

    expect(projected.provider.providers.find((provider) => provider.id === targetProvider.id)?.apiKey)
      .toBe('target-provider-key')
    expect(resolve).toHaveBeenCalledTimes(1)
    expect(resolve).toHaveBeenCalledWith(targetProvider.id)
  })

  it('resolves only the requested protected account key without a settings fallback', async () => {
    const resolveApiKey = vi.fn().mockResolvedValueOnce({ apiKey: 'selected-key' }).mockResolvedValueOnce(null)
    const factory = vi.fn().mockResolvedValue({ modelConnections: { resolveApiKey } })
    const coordinator = new LegacyProviderSettingsMigrationCoordinator(factory)
    const input = {
      provider: defaultModelProviderSettings(),
      agents: { kun: { ...defaultKunRuntimeSettings(), dataDir: join(tmpdir(), 'kun-key-test'), apiKey: 'unrelated' } }
    } as AppSettingsV1
    await expect(coordinator.resolveAccountKey(input, 'official', '')).rejects.toThrow('unavailable')
    expect(factory).not.toHaveBeenCalled()
    await expect(coordinator.resolveAccountKey(input, 'official', 'one')).resolves.toBe('selected-key')
    await expect(coordinator.resolveAccountKey(input, 'official', 'two')).rejects.toThrow('unavailable')
    expect(resolveApiKey.mock.calls).toEqual([['model-connection:official', 'one'], ['model-connection:official', 'two']])
  })

  it('does not initialize protected stores in the canonical legacy directory', async () => {
    const runtimeFactory = vi.fn()
    const coordinator = new LegacyProviderSettingsMigrationCoordinator(runtimeFactory)
    const input = {
      provider: defaultModelProviderSettings(),
      agents: {
        kun: {
          ...defaultKunRuntimeSettings(),
          dataDir: join(homedir(), '.deepseekgui', 'kun')
        }
      }
    } as AppSettingsV1

    await expect(coordinator.prepare(input)).rejects.toThrow(/migration is required/)
    expect(runtimeFactory).not.toHaveBeenCalled()
  })

  it('does not cache a failed credential runtime initialization', async () => {
    const runtimeFactory = vi.fn()
      .mockRejectedValueOnce(new Error('temporary DPAPI failure'))
      .mockRejectedValueOnce(new Error('second initialization reached'))
    const coordinator = new LegacyProviderSettingsMigrationCoordinator(runtimeFactory)
    const input = {
      provider: defaultModelProviderSettings(),
      agents: { kun: { ...defaultKunRuntimeSettings(), dataDir: '/tmp/kun-credential-retry' } }
    } as AppSettingsV1

    await expect(coordinator.prepare(input)).rejects.toThrow('temporary DPAPI failure')
    await expect(coordinator.prepare(input)).rejects.toThrow('second initialization reached')
    expect(runtimeFactory).toHaveBeenCalledTimes(2)
  })

  it('emits distinct protected credential bindings for numbered plan accounts', () => {
    const providerSettings = defaultModelProviderSettings()
    const kimi = getModelProviderPreset('kimi-code')!
    const first = { ...modelProviderPresetAccountProfile(kimi, 'api', [])!, apiKey: 'first-secret' }
    const second = {
      ...modelProviderPresetAccountProfile(kimi, 'api', [first])!,
      apiKey: 'second-secret'
    }
    const runtimeProviders = providersConfigForRuntime({
      provider: {
        ...providerSettings,
        providers: [...providerSettings.providers, first, second]
      }
    } as AppSettingsV1)

    expect(runtimeProviders[first.id]).toEqual(expect.objectContaining({
      credentialSourceId: 'settings:provider:kimi-code'
    }))
    expect(runtimeProviders[second.id]).toEqual(expect.objectContaining({
      credentialSourceId: 'settings:provider:kimi-code-2'
    }))
    expect(runtimeProviders[first.id]?.credentialSourceId).not.toBe(runtimeProviders[second.id]?.credentialSourceId)
  })

  it('projects Cursor SDK providers without persisting their API keys or requiring a base URL', () => {
    const providerSettings = defaultModelProviderSettings()
    const cursor = modelProviderPresetProfile(
      getModelProviderPreset('cursor-subscription')!,
      'cursor-secret'
    )
    const runtimeProviders = providersConfigForRuntime({
      provider: {
        ...providerSettings,
        providers: [...providerSettings.providers, cursor]
      }
    } as AppSettingsV1)

    expect(runtimeProviders[cursor.id]).toEqual(expect.objectContaining({
      apiKey: '',
      credentialSourceId: 'settings:provider:cursor-subscription',
      kind: 'cursor-sdk'
    }))
    expect(runtimeProviders[cursor.id]?.baseUrl).toBeUndefined()
    expect(JSON.stringify(runtimeProviders)).not.toContain('cursor-secret')
  })

  it('does not manufacture legacy credential sources for unhydrated subscription profiles', () => {
    const providerSettings = defaultModelProviderSettings()
    const legacySubscriptions = [
      'claude-subscription',
      'cursor-subscription',
      'gemini-subscription',
      'gemini-cli-subscription'
    ].map((providerId) => {
      const { kind: _removedKind, ...profile } = modelProviderPresetProfile(
        getModelProviderPreset(providerId)!,
        ''
      )
      return profile
    })
    const runtimeProviders = providersConfigForRuntime({
      provider: {
        ...providerSettings,
        providers: [...providerSettings.providers, ...legacySubscriptions]
      }
    } as AppSettingsV1)

    expect(runtimeProviders['claude-subscription']).toEqual(expect.objectContaining({
      kind: 'agent-sdk'
    }))
    expect(runtimeProviders['cursor-subscription']).toEqual(expect.objectContaining({
      kind: 'cursor-sdk'
    }))
    expect(runtimeProviders['gemini-subscription']).toEqual(expect.objectContaining({
      kind: 'antigravity-cli'
    }))
    expect(runtimeProviders['gemini-cli-subscription']).toEqual(expect.objectContaining({
      kind: 'gemini-cli-api'
    }))
    for (const provider of legacySubscriptions) {
      expect(runtimeProviders[provider.id]).not.toHaveProperty('credentialSourceId')
    }
    expect(runtimeProviders['cursor-subscription']?.baseUrl).toBeUndefined()
    expect(runtimeProviders['gemini-subscription']?.baseUrl).toBeUndefined()
    expect(runtimeProviders['gemini-cli-subscription']?.baseUrl).toBeUndefined()
  })

  it('backs up and removes plaintext while keeping secure bindings readable across restarts', async () => {
    const userDataDir = await mkdtemp(join(tmpdir(), 'kun-settings-credential-migration-'))
    const dataDir = join(userDataDir, 'runtime-data')
    const plainStore = new JsonSettingsStore(userDataDir)
    const defaults = await plainStore.load()
    const providerDefaults = defaultModelProviderSettings()
    const defaultProvider = providerDefaults.providers[0]!
    await plainStore.save({
      ...defaults,
      provider: {
        ...providerDefaults,
        apiKey: 'default-provider-secret',
        providers: [{
          ...defaultProvider,
          apiKey: 'default-provider-secret'
        }, {
          ...defaultProvider,
          id: 'custom-provider',
          name: 'Custom Provider',
          apiKey: 'custom-provider-secret',
          baseUrl: 'https://custom.example/v1',
          models: ['custom-model']
        }]
      },
      agents: {
        kun: {
          ...defaultKunRuntimeSettings(),
          dataDir,
          providerId: 'custom-provider',
          model: 'custom-model',
          apiKey: 'distinct-runtime-secret'
        }
      }
    })

    const migration = new LegacyProviderSettingsMigrationCoordinator()
    const store = new JsonSettingsStore(userDataDir, { credentialMigration: migration })
    const loaded = await store.load()
    expect(loaded.provider.providers.find((provider) => provider.id === 'custom-provider')?.apiKey)
      .toBe('custom-provider-secret')
    expect(loaded.agents.kun.apiKey).toBe('distinct-runtime-secret')

    const persisted = await readFile(join(userDataDir, 'kun-settings.json'), 'utf8')
    expect(persisted).not.toContain('default-provider-secret')
    expect(persisted).not.toContain('custom-provider-secret')
    expect(persisted).not.toContain('distinct-runtime-secret')
    const backup = await readFile(
      join(userDataDir, 'kun-settings.pre-extension-credential-migration.json'),
      'utf8'
    )
    expect(backup).toContain('custom-provider-secret')

    const markers = JSON.parse(await readFile(
      join(dataDir, 'extensions', 'legacy-credential-migrations.json'),
      'utf8'
    )) as { entries: Record<string, { accountId: string; providerId: string; modelId?: string; phase: string }> }
    expect(markers.entries['settings:provider:custom-provider']).toEqual(expect.objectContaining({
      providerId: 'custom-provider',
      modelId: 'custom-model',
      phase: 'settings-committed'
    }))
    expect(markers.entries['settings:runtime:override']).toEqual(expect.objectContaining({
      providerId: 'custom-provider',
      modelId: 'custom-model',
      phase: 'settings-committed'
    }))
    expect(markers.entries['settings:provider:custom-provider']?.accountId)
      .not.toBe(markers.entries['settings:runtime:override']?.accountId)
    expect(await readFile(join(dataDir, 'extensions', 'accounts.json'), 'utf8'))
      .not.toContain('custom-provider-secret')
    const providerBindings = await readFile(
      join(dataDir, 'extensions', 'provider-bindings.json'),
      'utf8'
    )
    expect(providerBindings).toContain('legacy:settings:provider:custom-provider')
    expect(providerBindings).toContain('custom-model')
    expect(providerBindings).not.toContain('custom-provider-secret')

    const reloaded = await new JsonSettingsStore(userDataDir, {
      credentialMigration: new LegacyProviderSettingsMigrationCoordinator()
    }).load()
    expect(reloaded.provider.providers.find((provider) => provider.id === 'custom-provider')?.apiKey)
      .toBe('custom-provider-secret')
    expect(reloaded.agents.kun.apiKey).toBe('distinct-runtime-secret')

    const runtimeProviders = providersConfigForRuntime(reloaded)
    expect(runtimeProviders['custom-provider']).toEqual(expect.objectContaining({
      apiKey: '',
      credentialSourceId: 'settings:provider:custom-provider'
    }))
    expect(JSON.stringify(runtimeProviders)).not.toContain('custom-provider-secret')

    await syncGuiManagedKunConfig(dataDir, resolveKunRuntimeSettings(reloaded), {
      scheduleMcp: {
        settings: reloaded,
        launch: { appPath: userDataDir, execPath: process.execPath, isPackaged: false }
      },
      mcpConfigPath: join(userDataDir, 'missing-mcp.json')
    })
    const runtimeConfig = await readFile(join(dataDir, 'config.json'), 'utf8')
    expect(runtimeConfig).not.toContain('default-provider-secret')
    expect(runtimeConfig).not.toContain('custom-provider-secret')
    expect(runtimeConfig).not.toContain('distinct-runtime-secret')
    expect(runtimeConfig).toContain('settings:provider:custom-provider')
    expect(runtimeConfig).toContain('settings:runtime:override')
  })

  it('keeps the account reference stable when a user explicitly updates a migrated key', async () => {
    const userDataDir = await mkdtemp(join(tmpdir(), 'kun-settings-credential-update-'))
    const dataDir = join(userDataDir, 'runtime-data')
    const plainStore = new JsonSettingsStore(userDataDir)
    const defaults = await plainStore.load()
    await plainStore.save({
      ...defaults,
      provider: {
        ...defaultModelProviderSettings(),
        apiKey: 'old-secret'
      },
      agents: { kun: { ...defaultKunRuntimeSettings(), dataDir } }
    })
    const store = new JsonSettingsStore(userDataDir, {
      credentialMigration: new LegacyProviderSettingsMigrationCoordinator()
    })
    const loaded = await store.load()
    const before = await bindingAccountId(dataDir, 'settings:provider:deepseek')

    const updated = await store.patch({
      provider: {
        ...loaded.provider,
        apiKey: 'new-secret',
        providers: loaded.provider.providers.map((provider) => provider.id === 'deepseek'
          ? { ...provider, apiKey: 'new-secret' }
          : provider)
      }
    })
    expect(updated.provider.apiKey).toBe('new-secret')
    expect(await bindingAccountId(dataDir, 'settings:provider:deepseek')).toBe(before)
    expect(await readFile(join(userDataDir, 'kun-settings.json'), 'utf8')).not.toContain('new-secret')
  })

  it('saves a new provider key when an unrelated legacy credential can no longer be decrypted', async () => {
    const userDataDir = await mkdtemp(join(tmpdir(), 'kun-settings-stale-credential-'))
    const dataDir = join(userDataDir, 'runtime-data')
    const plainStore = new JsonSettingsStore(userDataDir)
    const defaults = await plainStore.load()
    await plainStore.save({
      ...defaults,
      provider: {
        ...defaultModelProviderSettings(),
        apiKey: 'stale-deepseek-secret'
      },
      agents: { kun: { ...defaultKunRuntimeSettings(), dataDir } }
    })

    const initialStore = new JsonSettingsStore(userDataDir, {
      credentialMigration: new LegacyProviderSettingsMigrationCoordinator()
    })
    await initialStore.load()

    const credentialPath = join(dataDir, 'credentials', 'credentials.enc.json')
    const credentialDocument = JSON.parse(await readFile(credentialPath, 'utf8')) as {
      credentials: Record<string, { tag: string }>
    }
    const staleCredential = Object.values(credentialDocument.credentials)[0]!
    staleCredential.tag = Buffer.alloc(16, 0).toString('base64')
    await writeFile(credentialPath, `${JSON.stringify(credentialDocument, null, 2)}\n`, 'utf8')

    const store = new JsonSettingsStore(userDataDir, {
      credentialMigration: new LegacyProviderSettingsMigrationCoordinator()
    })
    const loaded = await store.load()
    const minimaxPreset = MODEL_PROVIDER_PRESETS.find((preset) => preset.id === 'minimax')!
    const minimax = modelProviderPresetProfile(minimaxPreset, 'fresh-minimax-secret')!
    const updated = await store.patch({
      provider: {
        providers: [{ ...minimax, apiKey: 'fresh-minimax-secret' }]
      },
      agents: {
        kun: {
          providerId: 'minimax',
          model: minimax.models[0]
        }
      }
    })

    expect(updated.provider.providers.find((provider) => provider.id === 'deepseek')?.apiKey).toBe('')
    expect(updated.provider.providers.find((provider) => provider.id === 'minimax')?.apiKey)
      .toBe('fresh-minimax-secret')
    expect(updated.agents.kun.providerId).toBe('minimax')
    expect(await readFile(join(userDataDir, 'kun-settings.json'), 'utf8'))
      .not.toContain('fresh-minimax-secret')
    expect(loaded.provider.apiKey).toBe('')
    const markers = JSON.parse(await readFile(
      join(dataDir, 'extensions', 'legacy-credential-migrations.json'),
      'utf8'
    )) as { entries: Record<string, unknown> }
    expect(markers.entries['settings:provider:deepseek']).toBeDefined()
    expect(markers.entries['settings:provider:minimax']).toBeDefined()
  })

  it('recovers OAuth refresh material flattened to its backed-up access token', async () => {
    const userDataDir = await mkdtemp(join(tmpdir(), 'kun-settings-oauth-recovery-'))
    const dataDir = join(userDataDir, 'runtime-data')
    const plainStore = new JsonSettingsStore(userDataDir)
    const defaults = await plainStore.load()
    const providerDefaults = defaultModelProviderSettings()
    const codexPreset = getModelProviderPreset('codex')!
    const codexCredentials = JSON.stringify({
      kind: 'codex-oauth',
      accessToken: 'codex-access-token',
      refreshToken: 'codex-refresh-token',
      accountId: 'acct_codex',
      expiresAt: Date.now() - 60_000,
      email: 'user@openai.com'
    })
    const codex = modelProviderPresetProfile(codexPreset, codexCredentials)!
    const rotatedAccessToken = [
      Buffer.from('{}').toString('base64url'),
      Buffer.from(JSON.stringify({
        iss: 'https://auth.openai.com',
        'https://api.openai.com/auth': {
          chatgpt_account_id: 'acct_codex'
        }
      })).toString('base64url'),
      'test-signature'
    ].join('.')
    await plainStore.save({
      ...defaults,
      provider: {
        ...providerDefaults,
        providers: [...providerDefaults.providers, codex]
      },
      agents: {
        kun: {
          ...defaultKunRuntimeSettings(),
          dataDir,
          providerId: codex.id,
          model: codex.models[0]!
        }
      }
    })

    const migratedStore = new JsonSettingsStore(userDataDir, {
      credentialMigration: new LegacyProviderSettingsMigrationCoordinator()
    })
    const migrated = await migratedStore.load()
    const flattened = await migratedStore.patch({
      provider: {
        providers: migrated.provider.providers.map((provider) =>
          provider.id === codex.id
            ? { ...provider, apiKey: rotatedAccessToken }
            : provider
        )
      }
    })
    expect(flattened.provider.providers.find((provider) => provider.id === codex.id)?.apiKey)
      .toBe(rotatedAccessToken)

    const recovered = await new JsonSettingsStore(userDataDir, {
      credentialMigration: new LegacyProviderSettingsMigrationCoordinator()
    }).load()
    expect(recovered.provider.providers.find((provider) => provider.id === codex.id)?.apiKey)
      .toBe(codexCredentials)
    const persisted = await readFile(join(userDataDir, 'kun-settings.json'), 'utf8')
    expect(persisted).not.toContain('codex-access-token')
    expect(persisted).not.toContain('codex-refresh-token')

    const replacementStore = new JsonSettingsStore(userDataDir, {
      credentialMigration: new LegacyProviderSettingsMigrationCoordinator()
    })
    const current = await replacementStore.load()
    await replacementStore.patch({
      provider: {
        providers: current.provider.providers.map((provider) =>
          provider.id === codex.id
            ? { ...provider, apiKey: 'explicit-replacement-key' }
            : provider
        )
      }
    })
    const replaced = await new JsonSettingsStore(userDataDir, {
      credentialMigration: new LegacyProviderSettingsMigrationCoordinator()
    }).load()
    expect(replaced.provider.providers.find((provider) => provider.id === codex.id)?.apiKey)
      .toBe('explicit-replacement-key')
  })

  it('rolls back a secure pending migration when the ordinary settings commit fails', async () => {
    const userDataDir = await mkdtemp(join(tmpdir(), 'kun-settings-credential-failure-'))
    const rollback = vi.fn(async () => undefined)
    const store = new JsonSettingsStore(userDataDir, {
      credentialMigration: {
        prepare: async (settings) => ({
          runtimeSettings: settings,
          persistedSettings: settings,
          sourceIdsToCommit: ['settings:provider:deepseek'],
          removedPlaintext: false,
          rollback,
          commit: async () => undefined
        })
      }
    })
    const settings = await store.load()
    await mkdir(join(userDataDir, 'kun-settings.json'))

    await expect(store.save(settings)).rejects.toBeDefined()
    expect(rollback).toHaveBeenCalledOnce()
  })

  it('fails closed when an existing backup path is not a protected regular file', async () => {
    const userDataDir = await mkdtemp(join(tmpdir(), 'kun-settings-credential-backup-'))
    const plainStore = new JsonSettingsStore(userDataDir)
    const settings = await plainStore.load()
    await plainStore.save({
      ...settings,
      provider: { ...settings.provider, apiKey: 'plaintext-must-remain-authoritative' }
    })
    await mkdir(join(userDataDir, 'kun-settings.pre-extension-credential-migration.json'))
    const prepare = vi.fn()

    const loading = new JsonSettingsStore(userDataDir, {
      credentialMigration: { prepare }
    }).load()

    await expect(loading).rejects.toThrow(/protected settings backup could not be written/)
    expect(prepare).not.toHaveBeenCalled()
  })

  it('never returns or caches plaintext when protected Registry migration is unavailable', async () => {
    const userDataDir = await mkdtemp(join(tmpdir(), 'kun-settings-credential-manager-failure-'))
    const plainStore = new JsonSettingsStore(userDataDir)
    const defaults = await plainStore.load()
    const value = JSON.stringify({
      ...defaults,
      provider: { ...defaults.provider, apiKey: 'plaintext-must-not-escape' }
    })
    const backend = {
      read: vi.fn(async () => ({ revision: 1, value })),
      write: vi.fn(async () => { throw new Error('unexpected write') })
    }
    const prepare = vi.fn(async () => {
      throw new Error('Manager Registry unavailable')
    })
    const store = new JsonSettingsStore(userDataDir, {
      documentBackend: backend,
      credentialMigration: { prepare }
    })

    await expect(store.load()).rejects.toThrow(/could not be moved to protected storage/)
    await expect(store.load()).rejects.toThrow(/could not be moved to protected storage/)
    expect(prepare).toHaveBeenCalledTimes(2)
    expect(backend.write).not.toHaveBeenCalled()
  })

  it('forgets Grok and Codex OAuth bindings when the user clears the provider apiKey', async () => {
    const userDataDir = await mkdtemp(join(tmpdir(), 'kun-settings-oauth-disconnect-'))
    const dataDir = join(userDataDir, 'runtime-data')
    const plainStore = new JsonSettingsStore(userDataDir)
    const defaults = await plainStore.load()
    const providerDefaults = defaultModelProviderSettings()
    const grokPreset = getModelProviderPreset('grok-subscription')!
    const codexPreset = getModelProviderPreset('codex')!
    const grokCredentials = JSON.stringify({
      kind: 'grok-oauth',
      accessToken: 'grok-access-token',
      refreshToken: 'grok-refresh-token',
      expiresAt: Date.now() + 60_000,
      email: 'user@x.ai'
    })
    const codexCredentials = JSON.stringify({
      kind: 'codex-oauth',
      accessToken: 'codex-access-token',
      refreshToken: 'codex-refresh-token',
      accountId: 'acct_codex',
      expiresAt: Date.now() + 60_000,
      email: 'user@openai.com'
    })
    const grok = modelProviderPresetProfile(grokPreset, grokCredentials)!
    const codex = modelProviderPresetProfile(codexPreset, codexCredentials)!
    await plainStore.save({
      ...defaults,
      provider: {
        ...providerDefaults,
        providers: [...providerDefaults.providers, grok, codex]
      },
      agents: {
        kun: {
          ...defaultKunRuntimeSettings(),
          dataDir,
          providerId: 'grok-subscription',
          model: grok.models[0]!
        }
      }
    })

    const store = new JsonSettingsStore(userDataDir, {
      credentialMigration: new LegacyProviderSettingsMigrationCoordinator()
    })
    const loaded = await store.load()
    expect(loaded.provider.providers.find((provider) => provider.id === 'grok-subscription')?.apiKey)
      .toBe(grokCredentials)
    expect(loaded.provider.providers.find((provider) => provider.id === 'codex')?.apiKey)
      .toBe(codexCredentials)

    const disconnected = await store.patch({
      provider: {
        providers: loaded.provider.providers.map((provider) =>
          provider.id === 'grok-subscription' || provider.id === 'codex'
            ? { ...provider, apiKey: '' }
            : provider
        )
      }
    })
    expect(disconnected.provider.providers.find((provider) => provider.id === 'grok-subscription')?.apiKey)
      .toBe('')
    expect(disconnected.provider.providers.find((provider) => provider.id === 'codex')?.apiKey)
      .toBe('')

    const markers = JSON.parse(await readFile(
      join(dataDir, 'extensions', 'legacy-credential-migrations.json'),
      'utf8'
    )) as { entries: Record<string, unknown> }
    expect(markers.entries[`${LEGACY_PROVIDER_SOURCE_PREFIX}grok-subscription`]).toBeUndefined()
    expect(markers.entries[`${LEGACY_PROVIDER_SOURCE_PREFIX}codex`]).toBeUndefined()

    const reloaded = await new JsonSettingsStore(userDataDir, {
      credentialMigration: new LegacyProviderSettingsMigrationCoordinator()
    }).load()
    expect(reloaded.provider.providers.find((provider) => provider.id === 'grok-subscription')?.apiKey)
      .toBe('')
    expect(reloaded.provider.providers.find((provider) => provider.id === 'codex')?.apiKey)
      .toBe('')
    expect(JSON.stringify(reloaded)).not.toContain('grok-access-token')
    expect(JSON.stringify(reloaded)).not.toContain('codex-access-token')
  })
})

async function bindingAccountId(dataDir: string, sourceId: string): Promise<string> {
  const markers = JSON.parse(await readFile(
    join(dataDir, 'extensions', 'legacy-credential-migrations.json'),
    'utf8'
  )) as { entries: Record<string, { accountId: string }> }
  return markers.entries[sourceId]!.accountId
}
