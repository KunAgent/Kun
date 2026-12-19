import { mkdtemp, mkdir, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { CONVERSATION_HARNESS_IDS } from '../../contracts/agent-executor.js'
import { BUILTIN_HARNESS_IDS } from '../../contracts/builtin-harness-ids.js'
import { HarnessDefinitionSchema } from '../../contracts/harness.js'
import { NATIVE_CLI_DESTINATIONS } from '../../contracts/native-agent-destinations.js'
import { acpSubagentSource } from '../../runtime/acp/acp-subagent-source.js'
import { openCodeDatabasePath } from '../../runtime/acp/opencode-child-sessions.js'
import { HarnessesConfigSchema } from '../../config/kun-config-harnesses.js'
import { HarnessCatalog } from '../harness-catalog.js'
import { harnessInstallPlan } from '../harness-install-plan.js'
import { nativeCredentialFiles, nativeHasKey, readinessFingerprint } from '../harness-readiness-profile.js'
import { HarnessReadinessService } from '../harness-readiness.js'
import { nativeHarnessCredentialEnv } from '../harness-secret-env.js'
import { devEcoCodeDefinition, devEcoConfigFiles } from './deveco-code.js'
import { providerModule } from './registry.js'

const catalog = new HarnessCatalog({ custom: () => [] })
const dirs: string[] = []
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

const encrypted = (ciphertext = 'c2VjcmV0') => ({
  version: 1,
  algorithm: 'aes-256-gcm',
  ciphertext,
  iv: 'MTIzNDU2Nzg5MDEy',
  authTag: 'dGFnMTIzNDU2Nzg5MDEyMzQ1Ng==',
  timeStamp: 1_795_000_000_000
})

describe('DevEco Code fork of OpenCode', () => {
  it('registers with verified command, ACP args, install/login recipes, and conversation support', async () => {
    const opencode = catalog.get('opencode')!
    const deveco = catalog.get('deveco-code')!
    expect(deveco).toEqual(devEcoCodeDefinition(opencode))
    expect(() => HarnessDefinitionSchema.parse(deveco)).not.toThrow()
    expect(deveco).toMatchObject({
      id: 'deveco-code',
      displayName: 'DevEco Code',
      transport: 'acp',
      detect: { command: 'deveco', versionArgs: ['--version'] },
      launch: { command: 'deveco', args: ['acp'] },
      credentialModes: ['native-login', 'kun-gateway'],
      permissionModes: opencode.permissionModes,
      nativeAgents: 'session-modes',
      setup: {
        install: [{ platform: 'any', command: 'npm install -g @deveco/deveco-code' }],
        login: { command: 'deveco', args: ['auth', 'login'] },
        docsUrl: 'https://gitcode.com/openharmony-sig/deveco-code'
      }
    })
    expect(deveco.historySource).toBeUndefined()
    expect(deveco.acpClientWrites).not.toBe(false)
    expect(deveco.capabilities.statuses.sameTurnSteer.supported).toBe(true)
    expect(BUILTIN_HARNESS_IDS).toContain('deveco-code')
    expect(CONVERSATION_HARNESS_IDS).toContain('deveco-code')
    expect(acpSubagentSource('deveco-code')).toBe('deveco-code')
    expect(NATIVE_CLI_DESTINATIONS['deveco-code']).toEqual([
      'https://cn.devecostudio.huawei.com/',
      'https://terms-drcn.platform.dbankcloud.cn/'
    ])
    const mod = providerModule('deveco-code')
    expect(mod?.credentials?.requireEvidence).toBe(true)
    expect(mod?.update).toEqual({ command: 'deveco', packageName: '@deveco/deveco-code' })
    expect(mod?.acp?.liveSteering).toBe(true)
    expect(await harnessInstallPlan(deveco, 'install', 'darwin', async (cmd) => `/usr/local/bin/${cmd}`))
      .toMatchObject({ available: true, command: 'npm install -g @deveco/deveco-code' })
  })

  it('recognizes Huawei AES-256-GCM encrypted auth.json records and rejects empty or dummy credentials', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'deveco-auth-'))
    dirs.push(dir)
    const env = { HOME: dir, XDG_DATA_HOME: dir, XDG_CONFIG_HOME: dir }
    const definition = { ...catalog.get('deveco-code')!, launch: { command: 'deveco', args: ['acp'], env } }
    const authPath = nativeCredentialFiles(definition)[0]!
    expect(authPath).toBe(join(dir, 'deveco', 'auth.json'))
    expect(nativeHasKey(definition, env)).toBe(false)

    await mkdir(dirname(authPath), { recursive: true })
    // Encrypted Huawei OAuth entry with empty refresh ciphertext (actual DevEco Code format).
    await writeFile(authPath, JSON.stringify({
      deveco: {
        type: 'oauth',
        access: encrypted(),
        refresh: encrypted(''),
        expires: Date.now() + 1_800_000,
        isRealName: true
      }
    }))
    expect(nativeHasKey(definition, env)).toBe(true)

    // DEVECO_AUTH_CONTENT='{}' shadows disk auth.json just like DevEco Code's Auth.all.
    expect(nativeHasKey(definition, { ...env, DEVECO_AUTH_CONTENT: '{}' })).toBe(false)
    expect(nativeHasKey(definition, {
      ...env,
      DEVECO_AUTH_CONTENT: JSON.stringify({ deveco: { type: 'api', key: encrypted() } })
    })).toBe(true)

    // Dummy key and invalid/empty encrypted payloads never count as configured credentials.
    for (const bad of [
      { deveco: { type: 'api', key: 'opencode-oauth-dummy-key' } },
      { deveco: { type: 'oauth', access: encrypted(''), refresh: encrypted(''), expires: 12345 } },
      { deveco: { type: 'oauth', access: { algorithm: 'aes-256-gcm' }, expires: 12345 } },
      { deveco: { type: 'oauth', access: encrypted(), expires: 0 } }
    ]) {
      await writeFile(authPath, JSON.stringify(bad))
      expect(nativeHasKey(definition, env)).toBe(false)
    }
    expect(nativeHasKey(definition, { ...env, DEVECO_API_KEY: 'fixture-key' })).toBe(true)
  })

  it('reads third-party provider keys and env refs from deveco.jsonc and exposes config files', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'deveco-config-'))
    dirs.push(dir)
    const configDir = join(dir, 'deveco')
    await mkdir(configDir, { recursive: true })
    const jsoncPath = join(configDir, 'deveco.jsonc')
    await writeFile(jsoncPath, `{
      // User custom provider in DevEco Code
      "provider": {
        "custom": {
          "options": {
            "apiKey": "{env:MY_DEVECO_PROVIDER_KEY}",
          },
        },
      },
    }`)
    const env = { HOME: dir, XDG_DATA_HOME: dir, XDG_CONFIG_HOME: dir }
    const definition = { ...catalog.get('deveco-code')!, launch: { command: 'deveco', args: ['acp'], env } }
    expect(devEcoConfigFiles(env, dir)).toEqual([
      join(configDir, 'config.json'),
      join(configDir, 'deveco.json'),
      jsoncPath
    ])
    expect(nativeHasKey(definition, env)).toBe(false)
    expect(nativeHasKey(definition, { ...env, MY_DEVECO_PROVIDER_KEY: 'live-secret' })).toBe(true)
    expect(nativeHarnessCredentialEnv(definition, {
      ...env,
      MY_DEVECO_PROVIDER_KEY: 'live-secret',
      UNRELATED_API_KEY: 'must-not-forward'
    })).toEqual({ MY_DEVECO_PROVIDER_KEY: 'live-secret' })
  })

  it('generates DEVECO_CONFIG for kun-gateway and isolates DevEco config on hidden failures', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'deveco-gateway-'))
    dirs.push(dir)
    const mod = providerModule('deveco-code')!
    expect(mod.definition.gateway?.stripEnv).toContain('DEVECO_CONFIG')
    expect(mod.definition.gateway?.stripEnv).toContain('DEVECO_CONFIG_DIR')
    expect(mod.definition.gateway?.stripEnv).toContain('DEVECO_CONFIG_CONTENT')
    expect(mod.definition.gateway?.stripEnv).toContain('DEVECO_AUTH_CONTENT')
    expect(mod.definition.gateway?.stripEnv).toContain('DEVECO_API_KEY')
    expect(mod.definition.gateway?.stripEnv).not.toContain('OPENCODE_CONFIG')

    let writtenPath = ''
    let writtenContent = ''
    const gatewayEnv = mod.gatewayConfig?.({
      protocol: 'openai-chat',
      dir,
      baseUrl: 'http://127.0.0.1:9999/v1',
      model: 'deepseek/deepseek-chat',
      tokenEnv: 'KUN_GATEWAY_TOKEN',
      writeConfigFile: (path, content) => {
        writtenPath = path
        writtenContent = content
        return path
      }
    })
    expect(gatewayEnv).toEqual({ DEVECO_CONFIG: join(dir, 'deveco.json') })
    expect(writtenPath).toBe(join(dir, 'deveco.json'))
    expect(JSON.parse(writtenContent)).toMatchObject({
      model: 'kun/deepseek/deepseek-chat',
      provider: { kun: { options: { baseURL: 'http://127.0.0.1:9999/v1', apiKey: '{env:KUN_GATEWAY_TOKEN}' } } }
    })

    const iso = mod.acp?.isolationEnv?.({
      dir,
      env: {},
      message: 'session/new failed: Internal error: DevEco Code service failure (data: {"service":"directory"})'
    })
    expect(iso).toEqual({
      XDG_CONFIG_HOME: dir,
      DEVECO_CONFIG_DIR: dir,
      DEVECO_CONFIG: join(dir, 'deveco.json'),
      DEVECO_CONFIG_CONTENT: '{}'
    })
    expect(JSON.parse(await readFile(join(dir, 'deveco.json'), 'utf8'))).toEqual({})

    const logDir = join(dir, 'deveco', 'log')
    await mkdir(logDir, { recursive: true })
    await writeFile(join(logDir, 'deveco.log'),
      'timestamp="2026-12-14 09:00:08" level=ERROR run=32b0a93b message="Failed to fetch models.dev" cause="Transport error"\n')
    const explained = mod.explainFailure?.(
      'session/new failed: Internal error: DevEco Code service failure',
      false,
      { stage: 'session/new', startedAtMs: Date.now() - 1_000, env: { HOME: dir, XDG_DATA_HOME: dir }, isolated: 'passes' }
    )
    expect(explained?.authRequired).toBe(false)
    expect(explained?.detail).toContain('DevEco Code failed inside its own service')
    expect(explained?.detail).toContain('deveco.json')
    expect(explained?.detail).toContain('DEVECO_CONFIG')
    expect(explained?.detail).toContain('ERROR Failed to fetch models.dev: Transport error')
    expect(explained?.detail).toContain('Run `deveco` in a terminal')

    const decryptFailure = mod.explainFailure?.(
      'initialize failed: Local credentials cannot be decrypted. Saved provider credentials are unavailable. Run `deveco auth reset`',
      false,
      { stage: 'initialize', startedAtMs: Date.now() - 1_000, env: { HOME: dir, XDG_DATA_HOME: dir } }
    )
    expect(decryptFailure?.authRequired).toBe(true)
    expect(decryptFailure?.detail).toContain('deveco auth reset')
    expect(decryptFailure?.detail).toContain('deveco auth login')

    const agreementFailure = mod.explainFailure?.(
      'The DevEco Code service agreements changed. Review and accept them before retrying your request.',
      false
    )
    expect(agreementFailure?.authRequired).toBe(false)
    expect(agreementFailure?.detail).toContain('deveco auth consent')
  })

  it('keeps readiness stable across OAuth token refreshes in auth.json while invalidating real credential or consent changes', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'deveco-fp-'))
    dirs.push(dir)
    const command = join(dir, 'bin', 'deveco')
    await mkdir(dirname(command), { recursive: true })
    await writeFile(command, '#!/bin/sh\nexit 0\n')
    const env = { HOME: dir, XDG_DATA_HOME: dir, XDG_CONFIG_HOME: dir, XDG_STATE_HOME: dir }
    const definition = { ...catalog.get('deveco-code')!, launch: { command: 'deveco', args: ['acp'], env } }
    const authPath = nativeCredentialFiles(definition)[0]!
    const tokenEncPath = join(dir, 'deveco', 'token.enc')
    const agreementPath = join(dir, 'deveco', 'product-agreement.json')
    const configPath = join(dir, 'deveco', 'deveco.jsonc')
    await mkdir(dirname(authPath), { recursive: true })
    await writeFile(tokenEncPath, JSON.stringify(encrypted('jwt-account-a')))
    await writeFile(agreementPath, JSON.stringify({ version: '1', acceptedAt: 1_795_000_000_000 }))
    await writeFile(configPath, '{}\n')
    await writeFile(authPath, JSON.stringify({
      deveco: {
        type: 'oauth',
        access: encrypted('token-v1'),
        refresh: encrypted(''),
        expires: Date.now() + 60_000,
        isRealName: true
      }
    }))

    const route = { harnessId: 'deveco-code', credentialMode: 'native-login' as const, model: 'deveco/DeepSeek-V4.1-Flash-1017' }
    const harnesses = HarnessesConfigSchema.parse({
      binaryPaths: { 'deveco-code': command },
      enabledProfiles: [{ harnessId: 'deveco-code', credentialMode: 'native-login' }]
    })
    const testCatalog = new HarnessCatalog({ custom: () => [], enabledProfiles: () => harnesses.enabledProfiles })
    const service = new HarnessReadinessService({
      options: () => ({ harnesses }),
      catalog: {
        get: (id: string) => (id === 'deveco-code' ? definition : testCatalog.get(id)),
        isProfileEnabled: (candidate: Parameters<HarnessCatalog['isProfileEnabled']>[0]) => testCatalog.isProfileEnabled(candidate)
      } as unknown as HarnessCatalog,
      detector: {
        status: async () => ({
          harnessId: 'deveco-code',
          installed: 'yes',
          login: 'unknown',
          resolvedCommand: command,
          checkedAt: new Date().toISOString()
        })
      },
      handshake: async () => ({ ok: true, supported: true, protocol: 'acp' })
    })

    const fp = () => readinessFingerprint({ options: { harnesses }, definition, route, secretEnv: {}, command })
    const beforeRefresh = fp()
    const signal = new AbortController().signal
    const signature = service.configurationSignature(route)
    await service.prepareTurn('thread_1', 'turn_1', route, signature, signal)

    // Simulate DevEco Code refreshing an expired OAuth token mid-session via atomic rename.
    const refreshedPath = `${authPath}.tmp`
    await writeFile(refreshedPath, JSON.stringify({
      deveco: {
        type: 'oauth',
        access: { ...encrypted('token-v2-longer-ciphertext'), iv: 'bmV3LWl2LTEyMzQ1Ng==', timeStamp: 1_797_594_320_000 },
        refresh: { ...encrypted(''), iv: 'b3RoZXItaXYtMTIzNA==', timeStamp: 1_797_594_320_000 },
        expires: Date.now() + 1_800_000,
        isRealName: true
      }
    }))
    await rename(refreshedPath, authPath)

    expect(fp()).toBe(beforeRefresh)
    await expect(service.validateTurn('thread_1', 'turn_1', signal)).resolves.toMatch(/^[a-f0-9]{64}$/)

    // Switching Huawei account updates token.enc and invalidates the fingerprint.
    await writeFile(tokenEncPath, JSON.stringify(encrypted('jwt-account-b')))
    const afterAccountSwitch = fp()
    expect(afterAccountSwitch).not.toBe(beforeRefresh)

    // Accepting updated service agreements updates product-agreement.json and invalidates reuse identity.
    await writeFile(agreementPath, JSON.stringify({ version: '1', acceptedAt: 1_797_594_444_999 }))
    const afterAgreement = fp()
    expect(afterAgreement).not.toBe(afterAccountSwitch)

    // Adding or rotating a static API key in auth.json still invalidates immediately.
    await writeFile(authPath, JSON.stringify({
      deveco: { type: 'oauth', access: encrypted('token-v2'), refresh: encrypted(''), expires: Date.now() + 1_800_000, isRealName: true },
      custom: { type: 'api', key: 'static-key-1' }
    }))
    const withStaticKey = fp()
    expect(withStaticKey).not.toBe(afterAgreement)
    await writeFile(authPath, JSON.stringify({
      deveco: { type: 'oauth', access: encrypted('token-v2'), refresh: encrypted(''), expires: Date.now() + 1_800_000, isRealName: true },
      custom: { type: 'api', key: 'static-key-2' }
    }))
    expect(fp()).not.toBe(withStaticKey)

    // Editing deveco.jsonc still invalidates via profileFiles.
    const beforeConfigEdit = fp()
    await writeFile(configPath, '{"model": "deveco/GLM-5.3"}\n')
    expect(fp()).not.toBe(beforeConfigEdit)

    // Removing or symlinking auth.json invalidates immediately.
    const beforeRemove = fp()
    await rm(authPath)
    const afterRemove = fp()
    expect(afterRemove).not.toBe(beforeRemove)
    await symlink(configPath, authPath)
    expect(fp()).not.toBe(afterRemove)
  })

  it('locates deveco.db honoring DEVECO_DB and XDG_DATA_HOME', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'deveco-db-'))
    dirs.push(dir)
    const defaultDb = join(dir, 'deveco', 'deveco.db')
    const customDb = join(dir, 'custom.db')
    expect(openCodeDatabasePath('deveco-code', { XDG_DATA_HOME: dir })).toBeUndefined()
    await mkdir(dirname(defaultDb), { recursive: true })
    await writeFile(defaultDb, '')
    expect(openCodeDatabasePath('deveco-code', { XDG_DATA_HOME: dir })).toBe(defaultDb)
    await writeFile(customDb, '')
    expect(openCodeDatabasePath('deveco-code', { XDG_DATA_HOME: dir, DEVECO_DB: customDb })).toBe(customDb)
    expect(openCodeDatabasePath('deveco-code', { XDG_DATA_HOME: dir, DEVECO_DB: ':memory:' })).toBe(defaultDb)
  })
})
