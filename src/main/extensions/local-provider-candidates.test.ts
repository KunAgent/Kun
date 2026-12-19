import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  listLocalProviderExtensionCandidates,
  LOCAL_PROVIDERS_DIR_NAME,
  resolveSafeLocalProviderDirectory
} from './local-provider-candidates'

const dirs: string[] = []

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('listLocalProviderExtensionCandidates', () => {
  it('returns empty candidates when local-providers directory does not exist', async () => {
    const root = await mkdtemp(join(tmpdir(), 'kun-local-providers-empty-'))
    dirs.push(root)
    const result = await listLocalProviderExtensionCandidates(root)
    expect(result.rootDirectory).toBe(join(root, LOCAL_PROVIDERS_DIR_NAME))
    expect(result.candidates).toEqual([])
  })

  it('discovers valid modelProvider packages, skips non-provider packages and symlinks, and reports invalid manifests', async () => {
    const root = await mkdtemp(join(tmpdir(), 'kun-local-providers-scan-'))
    dirs.push(root)
    const container = join(root, LOCAL_PROVIDERS_DIR_NAME)
    await mkdir(container, { recursive: true })

    // 1. Valid local model provider extension
    const validDir = join(container, 'my-gateway')
    await mkdir(validDir, { recursive: true })
    await writeFile(join(validDir, 'kun-extension.json'), JSON.stringify({
      manifestVersion: 1,
      apiVersion: '1.5.0',
      publisher: 'local',
      name: 'my-gateway',
      version: '0.1.0',
      displayName: 'My Gateway',
      description: 'Local gateway adapter',
      main: 'extension.mjs',
      activationEvents: ['onModelProvider:my-gateway'],
      permissions: ['providers.register', 'network:127.0.0.1'],
      contributes: {
        modelProviders: [{
          id: 'my-gateway',
          displayName: 'My Gateway',
          models: [{ id: 'm1', displayName: 'M1' }, { id: 'm2', displayName: 'M2' }]
        }]
      }
    }))

    // 2. Extension without modelProviders (ignored)
    const toolOnlyDir = join(container, 'tool-only')
    await mkdir(toolOnlyDir, { recursive: true })
    await writeFile(join(toolOnlyDir, 'kun-extension.json'), JSON.stringify({
      manifestVersion: 1,
      publisher: 'local',
      name: 'tool-only',
      version: '0.1.0',
      main: 'extension.mjs',
      activationEvents: ['onModelProvider:my-gateway'],
      permissions: ['providers.register', 'network:127.0.0.1'],
      contributes: { commands: [{ id: 'hi', title: 'Hi' }] }
    }))

    // 3. Invalid manifest (reserved publisher + missing main)
    const badDir = join(container, 'bad-provider')
    await mkdir(badDir, { recursive: true })
    await writeFile(join(badDir, 'kun-extension.json'), JSON.stringify({
      manifestVersion: 1,
      publisher: 'kun',
      name: 'bad-provider',
      version: '0.1.0',
      contributes: {
        modelProviders: [{ id: 'bad', displayName: 'Bad', models: [] }]
      }
    }))

    // 4. Malformed JSON
    const brokenDir = join(container, 'broken-json')
    await mkdir(brokenDir, { recursive: true })
    await writeFile(join(brokenDir, 'kun-extension.json'), '{ not valid json')

    // 5. Symlinked directory (must be skipped)
    const outsideDir = await mkdtemp(join(tmpdir(), 'kun-local-providers-outside-'))
    dirs.push(outsideDir)
    await writeFile(join(outsideDir, 'kun-extension.json'), JSON.stringify({
      manifestVersion: 1,
      publisher: 'local',
      name: 'linked',
      version: '0.1.0',
      main: 'extension.mjs',
      activationEvents: ['onModelProvider:my-gateway'],
      permissions: ['providers.register', 'network:127.0.0.1'],
      contributes: { modelProviders: [{ id: 'linked', displayName: 'Linked', models: [] }] }
    }))
    await symlink(outsideDir, join(container, 'linked-provider'))

    const result = await listLocalProviderExtensionCandidates(root)
    expect(result.candidates.map((c) => c.directoryName)).toEqual([
      'bad-provider',
      'broken-json',
      'my-gateway'
    ])

    const valid = result.candidates.find((c) => c.directoryName === 'my-gateway')!
    expect(valid).toMatchObject({
      path: validDir,
      relativeDirectory: 'local-providers/my-gateway',
      extensionId: 'local.my-gateway',
      displayName: 'My Gateway',
      version: '0.1.0',
      main: 'extension.mjs',
      activationEvents: ['onModelProvider:my-gateway'],
      permissions: ['providers.register', 'network:127.0.0.1'],
      providerIds: ['my-gateway'],
      modelCount: 2,
      valid: true
    })

    const bad = result.candidates.find((c) => c.directoryName === 'bad-provider')!
    expect(bad.valid).toBe(false)
    expect(bad.error).toContain('reserved publisher: kun')
    expect(bad.error).toContain('missing main entrypoint')

    const broken = result.candidates.find((c) => c.directoryName === 'broken-json')!
    expect(broken.valid).toBe(false)
    expect(broken.error).toContain('Invalid JSON')
  })

  it('resolveSafeLocalProviderDirectory only allows real direct child directories under local-providers', async () => {
    const root = await mkdtemp(join(tmpdir(), 'kun-local-providers-safe-'))
    const outside = await mkdtemp(join(tmpdir(), 'kun-local-providers-ext-'))
    dirs.push(root, outside)
    const container = join(root, LOCAL_PROVIDERS_DIR_NAME)
    const validChild = join(container, 'qwen-local')
    const nestedChild = join(validChild, 'nested')
    await mkdir(nestedChild, { recursive: true })
    await symlink(outside, join(container, 'symlink-child'))

    expect(await resolveSafeLocalProviderDirectory(root, validChild)).toBe(await realpath(validChild))
    expect(await resolveSafeLocalProviderDirectory(root, nestedChild)).toBeNull()
    expect(await resolveSafeLocalProviderDirectory(root, outside)).toBeNull()
    expect(await resolveSafeLocalProviderDirectory(root, join(container, '..', 'escape'))).toBeNull()
    expect(await resolveSafeLocalProviderDirectory(root, join(container, 'symlink-child'))).toBeNull()
  })
})
