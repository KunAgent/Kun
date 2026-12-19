import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { RevisionedDocumentStore } from '../../kun/src/manager/revisioned-document-store.js'
import { LegacyProviderSettingsMigrationCoordinator } from './legacy-provider-settings-migration'
import { JsonSettingsStore } from './settings-store'

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'kun-close-manager-'))
  const settingsPath = join(root, 'kun-settings.json')
  const dataDir = join(root, 'runtime-data')
  await mkdir(dataDir)
  const original = {
    version: 1, locale: 'zh', theme: 'dark',
    agents: { kun: { dataDir } },
    appBehavior: { closeAction: 'tray', closeToTray: true, openAtLogin: true, startMinimized: true, keepAwake: true },
    preservedFutureField: { untouched: true }
  }
  await writeFile(settingsPath, JSON.stringify(original))
  const documents = new RevisionedDocumentStore({ settingsPath, clientStatePath: join(root, 'client-state.json') })
  const backend = {
    read: vi.fn(() => documents.read('settings')),
    write: vi.fn((expectedRevision: number, value: string) => documents.write({ key: 'settings', expectedRevision, value }))
  }
  return { root, settingsPath, dataDir, original, backend }
}

describe('Manager-backed close behavior with credential coordination', () => {
  it('preserves tray close preference without rewriting the Manager document when credential preparation is unavailable', async () => {
    const test = await fixture()
    const migration = new LegacyProviderSettingsMigrationCoordinator(async () => { throw new Error('Protected credential store unavailable') })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      const loaded = await new JsonSettingsStore(test.root, { documentBackend: test.backend, credentialMigration: migration }).load()
      expect(loaded.appBehavior.closeAction).toBe('tray')
      expect(loaded.appBehavior.closeToTray).toBe(true)
      expect(test.backend.write).not.toHaveBeenCalled()
      expect(JSON.parse(await readFile(test.settingsPath, 'utf8'))).toEqual(test.original)
      const reopened = await new JsonSettingsStore(test.root, { documentBackend: test.backend, credentialMigration: migration }).load()
      expect(reopened.appBehavior).toEqual(loaded.appBehavior)
      expect(test.backend.write).not.toHaveBeenCalled()
    } finally {
      warn.mockRestore()
      await rm(test.root, { recursive: true, force: true })
    }
  })

  it('keeps legacy plaintext migration fail-closed even when close preferences are set to tray', async () => {
    const test = await fixture()
    const original = { ...test.original, provider: { apiKey: 'existing-test-key' } }
    await writeFile(test.settingsPath, JSON.stringify(original))
    const migration = new LegacyProviderSettingsMigrationCoordinator(async () => { throw new Error('Protected credential store unavailable') })
    try {
      await expect(new JsonSettingsStore(test.root, { documentBackend: test.backend, credentialMigration: migration }).load())
        .rejects.toThrow('could not be moved to protected storage')
      expect(test.backend.write).not.toHaveBeenCalled()
      expect(JSON.parse(await readFile(test.settingsPath, 'utf8'))).toEqual(original)
    } finally {
      await rm(test.root, { recursive: true, force: true })
    }
  })

  it.skipIf(process.platform === 'win32')('uses the canonical Registry directory when GUI settings contain a symlink alias', async () => {
    const test = await fixture()
    const alias = join(test.root, 'runtime-alias')
    await symlink(test.dataDir, alias)
    await writeFile(test.settingsPath, JSON.stringify({ ...test.original, agents: { kun: { dataDir: alias } } }))
    const factory = vi.fn(async () => ({
      service: {
        migrate: async () => [], listBindings: async () => [], resolveApiKey: async () => null,
        markSettingsCommitted: async () => undefined, rollbackPending: async () => undefined
      } as never,
      modelConnections: {} as never,
      resolveRegistryCredential: async () => ({ authoritative: false, apiKey: '' })
    }))
    const migration = new LegacyProviderSettingsMigrationCoordinator(factory)
    try {
      const loaded = await new JsonSettingsStore(test.root, { documentBackend: test.backend, credentialMigration: migration }).load()
      expect(factory).toHaveBeenCalledWith(await realpath(test.dataDir))
      expect(loaded.appBehavior.closeAction).toBe('tray')
      expect(loaded.appBehavior.closeToTray).toBe(true)
    } finally {
      await rm(test.root, { recursive: true, force: true })
    }
  })
})
