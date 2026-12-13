import { describe, expect, it, vi } from 'vitest'
import { HarnessesConfigSchema } from '../config/kun-config-harnesses.js'
import type { SpawnCaptured } from '../harness/harness-detector.js'
import {
  ANTIGRAVITY_COMPLETE_EXIT_GRACE_MS,
  ANTIGRAVITY_QUOTA_TIMEOUT_MS,
  ANTIGRAVITY_VERSION_TIMEOUT_MS,
  parseAntigravityCliQuota,
  readAntigravityCliQuota
} from './antigravity-cli-quota.js'
import { resolveAntigravityQuotaProfiles } from './antigravity-native-quota-profile.js'
import { parseAntigravityQuotaSummary } from './antigravity-quota-pools.js'
import { ProviderQuotaService } from './provider-quota-service.js'
import type { ProviderQuotaProbeProfile } from './provider-subscription-quota.js'

const namedProfile: ProviderQuotaProbeProfile = {
  id: 'custom-antigravity',
  name: 'Antigravity Account',
  kind: 'antigravity-cli',
  authType: 'subscription',
  apiKey: ''
}

const resetTime = '2026-11-21T10:06:51Z'
const report = { status: 'SUCCESS', num_turns: 0, command: { name: 'usage', data: { groups: [
  { name: 'Gemini Models', buckets: [
    { id: 'gemini-weekly', window: 'weekly', remaining_fraction: 0.8725, reset_time: resetTime },
    { id: 'gemini-5h', window: '5h', remaining_fraction: 0, reset_time: resetTime },
    { id: 'disabled', window: '5h', remaining_fraction: 1, disabled: true },
    { id: 'invalid', name: '5h', remaining_fraction: -1 }
  ] },
  { name: 'Claude and GPT models', buckets: [
    { id: 'third-party-5h', name: '5h', remaining_fraction: 1, reset_time: '0001-01-01T00:00:00Z' }
  ] }
] } } }

const captured = (stdout: string, exitCode = 0) => ({ stdout, exitCode, stderr: '', timedOut: false })

describe('Antigravity CLI quota', () => {
  const enabled = {
    dataDir: '/kun-data',
    harnesses: HarnessesConfigSchema.parse({
      enabledProfiles: [{ harnessId: 'antigravity', credentialMode: 'native-login' }],
      providers: { antigravity: { command: process.execPath } }
    })
  }
  const baseEnv = { HOME: '/local-account' }

  it('returns real windows from the configured CLI and never calls the HTTP quota fetcher', async () => {
    const fetcher = vi.fn()
    const antigravitySpawn = vi.fn<SpawnCaptured>()
      .mockResolvedValueOnce(captured('1.5.22\n'))
      .mockResolvedValueOnce(captured(JSON.stringify(report)))
    const source = await resolveAntigravityQuotaProfiles([], enabled, baseEnv)
    const service = new ProviderQuotaService({
      fetcher, antigravitySpawn, loadSource: async () => source
    })
    const result = await service.list({ forceRefresh: true })
    expect(result.entries).toMatchObject([{ providerId: 'native:antigravity', presetId: 'gemini-subscription',
      status: 'available', source: 'Antigravity CLI usage', metrics: [
        { label: 'Gemini Models \u00b7 Weekly limit', usedPercent: 12.75, windowSeconds: 604_800, resetsAt: '2026-11-21T10:06:51.000Z' },
        { label: 'Gemini Models \u00b7 5h limit', usedPercent: 100, windowSeconds: 18_000 },
        { label: 'Claude and GPT models \u00b7 5h limit', usedPercent: 0, windowSeconds: 18_000 }
      ] }])
    expect(result.entries[0]?.metrics[2]).not.toHaveProperty('resetsAt')
    expect(result.entries[0]?.message).toBeUndefined()
    expect(antigravitySpawn.mock.calls.map(([command, args]) => [command, args])).toEqual([
      [process.execPath, ['--version']], [process.execPath, ['usage', '--json']]
    ])
    expect(antigravitySpawn.mock.calls[0]?.[2].timeoutMs).toBe(ANTIGRAVITY_VERSION_TIMEOUT_MS)
    expect(antigravitySpawn.mock.calls[1]?.[2].timeoutMs).toBe(ANTIGRAVITY_QUOTA_TIMEOUT_MS)
    expect(antigravitySpawn.mock.calls[1]?.[2].env).toMatchObject({ HOME: baseEnv.HOME, AGY_CLI_DISABLE_AUTO_UPDATE: 'true' })
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('uses the read-only print command on older supported versions and rejects model-turn output', async () => {
    const spawn = vi.fn<SpawnCaptured>().mockResolvedValueOnce(captured('1.3.1\n'))
      .mockResolvedValueOnce(captured(JSON.stringify(report)))
    const launch = { command: process.execPath, env: {}, executableIdentity: 'test' }
    expect((await readAntigravityCliQuota(launch, spawn)).status).toBe('available')
    expect(spawn.mock.calls[1]?.[1]).toEqual(['--output-format', 'json', '--print', '/usage'])
    expect(parseAntigravityCliQuota({ ...report, num_turns: 1 })).toEqual([])
    expect(parseAntigravityCliQuota({ ...report, command: { ...report.command, name: 'model' } })).toEqual([])
    spawn.mockReset().mockResolvedValue(captured('1.1.10\n'))
    expect(await readAntigravityCliQuota(launch, spawn)).toMatchObject({ status: 'unsupported', metrics: [] })
    expect(spawn).toHaveBeenCalledTimes(1)
  })

  it('offers per-profile quota only for eligible native logins without duplicating a configured card', async () => {
    expect(await resolveAntigravityQuotaProfiles([], { dataDir: '/kun-data' }, baseEnv)).toEqual({ profiles: [] })
    expect(await resolveAntigravityQuotaProfiles([], {
      dataDir: '/kun-data',
      harnesses: HarnessesConfigSchema.parse({ disabledIds: ['antigravity'] })
    }, baseEnv)).toEqual({ profiles: [] })
    const source = await resolveAntigravityQuotaProfiles([namedProfile], enabled, baseEnv)
    expect(source.profiles).toMatchObject([{ id: namedProfile.id, antigravityCli: { command: process.execPath } }])
    expect(source.nativeAntigravityProfile?.antigravityCli).toBe(source.profiles[0]?.antigravityCli)
    const otherRoute = await resolveAntigravityQuotaProfiles([namedProfile], enabled, { ...baseEnv, GEMINI_API_KEY: 'example' })
    expect(otherRoute.profiles).toEqual([namedProfile])
    expect(otherRoute.nativeAntigravityProfile?.antigravityCli).toBeUndefined()
  })

  it('clears old usage when the CLI reports a signed-out login and strips raw failure data', async () => {
    const antigravitySpawn = vi.fn<SpawnCaptured>()
      .mockResolvedValueOnce(captured('1.5.22'))
      .mockResolvedValueOnce(captured(JSON.stringify(report)))
      .mockResolvedValueOnce(captured('1.3.1'))
      .mockImplementationOnce(async (_command, _args, options) => {
        options.onStderr?.('Authentication required. Sensitive login URL.')
        expect(options.signal?.aborted).toBe(true)
        options.signal?.throwIfAborted()
        return captured('', 1)
      })
    const source = await resolveAntigravityQuotaProfiles([], enabled, baseEnv)
    const service = new ProviderQuotaService({ antigravitySpawn, loadSource: async () => source })
    expect((await service.list()).entries[0]?.status).toBe('available')
    const refreshed = (await service.list({ forceRefresh: true })).entries[0]
    expect(refreshed).toMatchObject({ status: 'missing_credentials', metrics: [], message: expect.stringContaining('Sign in with Google') })
    expect(refreshed?.message).not.toContain('Sensitive')
  })

  it('keeps a complete quota report when the CLI times out shutting down its language server', async () => {
    const launch = { command: process.execPath, env: {}, executableIdentity: 'test' }
    const spawn = vi.fn<SpawnCaptured>()
      .mockResolvedValueOnce(captured('1.5.22\n'))
      .mockResolvedValueOnce({ stdout: JSON.stringify(report), stderr: 'Starting language server', exitCode: null, timedOut: true })
    const result = await readAntigravityCliQuota(launch, spawn)
    expect(result.status).toBe('available')
    expect(result.metrics).toHaveLength(3)
  })

  it('settles after the short exit grace when complete JSON is flushed but descendants keep the job open', async () => {
    vi.useFakeTimers()
    try {
      const launch = { command: process.execPath, env: {}, executableIdentity: 'test' }
      const spawn = vi.fn<SpawnCaptured>()
        .mockResolvedValueOnce(captured('1.5.22\n'))
        .mockImplementationOnce((_command, _args, options) => new Promise((_resolve, reject) => {
          options.onStdout?.(JSON.stringify(report))
          options.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
        }))
      const pending = readAntigravityCliQuota(launch, spawn)
      await vi.advanceTimersByTimeAsync(ANTIGRAVITY_COMPLETE_EXIT_GRACE_MS)
      const result = await pending
      expect(result.status).toBe('available')
      expect(result.metrics).toHaveLength(3)
    } finally {
      vi.useRealTimers()
    }
  })

  it('reports safe diagnostic reasons for timeouts, launcher failures, and network errors without leaking stderr or proxy URLs', async () => {
    const timedOut = (stderr: string) => ({ stdout: '', stderr, exitCode: null, timedOut: true })
    const failed = (stderr: string, exitCode: number | null = 1) => ({ stdout: '', stderr, exitCode, timedOut: false })
    const withProxy = { command: process.execPath, env: { HTTPS_PROXY: 'http://user:secret@proxy.invalid:7890' }, executableIdentity: 'p' }
    const withoutProxy = { command: process.execPath, env: { HTTPS_PROXY: '   ' }, executableIdentity: 'd' }
    const run = async (launch: typeof withProxy, second: Awaited<ReturnType<SpawnCaptured>>) => {
      const spawn = vi.fn<SpawnCaptured>().mockResolvedValueOnce(captured('1.5.22\n')).mockResolvedValueOnce(second)
      return readAntigravityCliQuota(launch, spawn)
    }

    const noProxyTimeout = await run(withoutProxy, timedOut('I1208 server.go] Starting language server; login_state.go ssl_roots.go'))
    expect(noProxyTimeout.status).toBe('error')
    expect(noProxyTimeout.message).toContain('45s')
    expect(noProxyTimeout.message).toContain('no proxy detected')

    const proxyTimeout = await run(withProxy, timedOut('I1208 server.go] Starting language server'))
    expect(proxyTimeout.message).toContain('proxy configured')
    expect(proxyTimeout.message).not.toContain('proxy.invalid')
    expect(proxyTimeout.message).not.toContain('secret')

    const proxyErr = await run(withProxy, timedOut('proxyconnect tcp: dial tcp 127.0.0.1:7890: connectex: secret-host'))
    expect(proxyErr.message).toContain('connecting through the proxy')
    expect(proxyErr.message).not.toContain('secret-host')

    const tlsErr = await run(withProxy, timedOut('x509: certificate signed by unknown authority for private.invalid'))
    expect(tlsErr.message).toContain('TLS/certificate')
    expect(tlsErr.message).not.toContain('private.invalid')

    const netErr = await run(withoutProxy, timedOut('dial tcp 142.250.0.1:443: i/o timeout'))
    expect(netErr.message).toContain('reaching Google services')
    expect(netErr.message).toContain('no proxy detected')

    const authTimeout = await run(withoutProxy, timedOut('Error: invalid_grant for secret-account@example.com'))
    expect(authTimeout.status).toBe('missing_credentials')
    expect(authTimeout.message).not.toContain('secret-account')

    const launcherVersion = vi.fn<SpawnCaptured>().mockResolvedValueOnce(
      failed('Error: Windows owned launcher timed out before readiness', null)
    )
    expect(await readAntigravityCliQuota(withoutProxy, launcherVersion)).toMatchObject({
      status: 'error', message: expect.stringContaining('launcher timeout')
    })

    const benignCatalogExit = await run(withoutProxy, failed('catalog info unavailable'))
    expect(benignCatalogExit.status).toBe('error')

    const rateLimited = await run(withoutProxy, failed('rpc error: code = ResourceExhausted desc = 429 too many requests'))
    expect(rateLimited.message).toContain('rate-limited')
  })

  it('inherits system and override proxy/TLS settings with case normalization and loopback bypass without leaking secrets', async () => {
    const systemProxy = await resolveAntigravityQuotaProfiles([], {
      ...enabled,
      nativeAgentNetwork: { antigravity: { source: 'system', proxyUrl: 'http://127.0.0.1:7890/' } }
    }, { ...baseEnv, KUN_RUNTIME_TOKEN: 'runtime-secret' })
    expect(systemProxy.nativeAntigravityProfile?.antigravityCli?.env).toMatchObject({
      HTTP_PROXY: 'http://127.0.0.1:7890/',
      HTTPS_PROXY: 'http://127.0.0.1:7890/',
      http_proxy: 'http://127.0.0.1:7890/',
      https_proxy: 'http://127.0.0.1:7890/',
      NO_PROXY: expect.stringContaining('127.0.0.1')
    })
    expect(systemProxy.nativeAntigravityProfile?.antigravityCli?.env).not.toHaveProperty('KUN_RUNTIME_TOKEN')

    const overrideProxy = await resolveAntigravityQuotaProfiles([], {
      dataDir: '/kun-data',
      harnesses: HarnessesConfigSchema.parse({
        enabledProfiles: [{ harnessId: 'antigravity', credentialMode: 'native-login' }],
        providers: {
          antigravity: {
            command: process.execPath,
            env: {
              HTTPS_PROXY: 'http://127.0.0.1:8888',
              SSL_CERT_FILE: '/certs/corp.pem',
              GRPC_PROXY_EXP: 'http://127.0.0.1:8888'
            }
          }
        }
      })
    }, {
      ...baseEnv,
      https_proxy: 'http://127.0.0.1:1111',
      NODE_EXTRA_CA_CERTS: '/certs/extra.pem',
      OPENAI_API_KEY: 'unrelated-secret'
    })
    const overrideEnv = overrideProxy.nativeAntigravityProfile?.antigravityCli?.env
    expect(overrideEnv).toMatchObject({
      HTTPS_PROXY: 'http://127.0.0.1:8888',
      https_proxy: 'http://127.0.0.1:8888',
      SSL_CERT_FILE: '/certs/corp.pem',
      NODE_EXTRA_CA_CERTS: '/certs/extra.pem',
      GRPC_PROXY_EXP: 'http://127.0.0.1:8888',
      NO_PROXY: expect.stringContaining('localhost')
    })
    expect(overrideEnv).not.toHaveProperty('OPENAI_API_KEY')

    const lowerFileLogin = await resolveAntigravityQuotaProfiles([], enabled, {
      ...baseEnv,
      agy_cli_force_file_token_storage: 'true'
    })
    expect(lowerFileLogin.nativeAntigravityProfile?.antigravityCli?.env?.AGY_CLI_FORCE_FILE_TOKEN_STORAGE).toBe('true')

    const explicitRequired = await resolveAntigravityQuotaProfiles([], {
      ...enabled,
      nativeAgentNetwork: { antigravity: { source: 'explicit-required' } }
    }, baseEnv)
    const spawn = vi.fn<SpawnCaptured>()
    const quota = await readAntigravityCliQuota(explicitRequired.nativeAntigravityProfile!.antigravityCli!, spawn)
    expect(quota).toMatchObject({ status: 'error', metrics: [], message: expect.stringContaining('HTTP_PROXY/HTTPS_PROXY') })
    expect(spawn).not.toHaveBeenCalled()
  })

  it('deduplicates concurrent CLI quota probes shared between Usage panel and Composer', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    const antigravitySpawn = vi.fn<SpawnCaptured>()
      .mockResolvedValueOnce(captured('1.5.22\n'))
      .mockImplementationOnce(async () => {
        await gate
        return captured(JSON.stringify(report))
      })
    const source = await resolveAntigravityQuotaProfiles([namedProfile], enabled, baseEnv)
    const service = new ProviderQuotaService({ antigravitySpawn, loadSource: async () => source })
    const listPromise = service.list({ forceRefresh: true })
    const subPromise = service.subscription(
      { harnessId: 'antigravity', credentialMode: 'native-login', forceRefresh: true },
      async () => undefined
    )
    release()
    const [listed, sub] = await Promise.all([listPromise, subPromise])
    expect(listed.entries[0]?.status).toBe('available')
    expect(sub.entry?.status).toBe('available')
    expect(antigravitySpawn).toHaveBeenCalledTimes(2)
  })

  it('continues to parse grouped quota windows for the Google Code Assist parser', () => {
    expect(parseAntigravityQuotaSummary({ quotaSummary: { groups: [{
      displayName: 'Gemini Models',
      buckets: [
        { bucketId: 'gemini-weekly', remainingFraction: 0.9, resetTime },
        { bucketId: 'gemini-5h', remainingFraction: 1, resetTime }
      ]
    }] } })).toEqual([
      {
        id: 'gemini-weekly', label: 'Gemini Models · Weekly limit', unit: 'percent',
        usedPercent: 10, windowSeconds: 604_800, resetsAt: '2026-11-21T10:06:51.000Z'
      },
      {
        id: 'gemini-5h', label: 'Gemini Models · 5h limit', unit: 'percent',
        usedPercent: 0, windowSeconds: 18_000
      }
    ])
  })
})
