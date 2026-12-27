import { describe, expect, it } from 'vitest'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  defaultKunRuntimeSettings,
  defaultModelProviderSettings,
  getModelProviderPreset,
  modelProviderPresetProfile,
  normalizeAppSettings,
  resolveKunRuntimeSettings
} from '../../shared/app-settings'
import { KunConfigSchema } from '../../../kun/src/config/kun-config.js'
import {
  RuntimeConfigApplyRequest,
  type RuntimeConfigApplyRequest as RuntimeConfigApplyPayload
} from '../../../kun/src/contracts/runtime-config.js'
import { applyRuntimeConfig } from '../../../kun/src/server/routes/runtime-config.js'
import type { ServerRuntime } from '../../../kun/src/server/routes/server-runtime.js'
import type { AppSettingsV1 } from '../../shared/app-settings'
import {
  buildManagedRuntimeHotApplyBody,
  classifyManagedRuntimeHotApplyResponse,
  syncGuiManagedKunConfig
} from './kun-runtime-config-service'
import {
  imageGenConfigForRuntime,
  musicGenConfigForRuntime,
  speechGenConfigForRuntime,
  videoGenConfigForRuntime
} from './kun-runtime-capability-config'

describe('Kun runtime config service', () => {
  it('propagates ChatGPT transport from persisted settings through hot apply', async () => {
    const dataDir = await mkdtemp(join(tmpdir(), 'kun-codex-transport-'))
    try {
      const settings = normalizeAppSettings({} as AppSettingsV1)
      for (const mode of ['observe', 'websocket', 'http', 'auto'] as const) {
        settings.agents.kun.runtimeTuning.codexTransport = mode
        await syncGuiManagedKunConfig(dataDir, resolveKunRuntimeSettings(settings), {
          appSettings: settings, mcpConfigPath: join(dataDir, 'fixture-mcp.json')
        })
        const config = KunConfigSchema.parse(JSON.parse(await readFile(join(dataDir, 'config.json'), 'utf8')))
        expect(buildManagedRuntimeHotApplyBody(settings, config).runtime?.codexTransport).toBe(mode)
      }
    } finally { await rm(dataDir, { recursive: true, force: true }) }
  })

  it('writes the migrated retry budget for both the default client and Codex on startup and hot apply', async () => {
    const dataDir = await mkdtemp(join(tmpdir(), 'kun-codex-retry-'))
    try {
      const stored = normalizeAppSettings({} as AppSettingsV1)
      const codex = modelProviderPresetProfile(getModelProviderPreset('codex')!, '')
      codex.retry = { maxAttempts: 5, initialDelayMs: 3_000, httpStatusCodes: [429, 500, 502, 503, 504], defaultsVersion: 2 }
      stored.provider.providers.push(codex)
      stored.agents.kun.providerId = codex.id
      const settings = normalizeAppSettings(stored)
      await syncGuiManagedKunConfig(dataDir, resolveKunRuntimeSettings(settings), {
        appSettings: settings, mcpConfigPath: join(dataDir, 'fixture-mcp.json')
      })
      const config = KunConfigSchema.parse(JSON.parse(await readFile(join(dataDir, 'config.json'), 'utf8')))
      const expected = { ...codex.retry, maxAttempts: 10, defaultsVersion: 3 }
      for (const serve of [config.serve, buildManagedRuntimeHotApplyBody(settings, config).serve]) {
        expect(serve?.retry).toEqual(expected)
        expect(serve?.providers?.[codex.id]?.retry).toEqual(expected)
      }
    } finally { await rm(dataDir, { recursive: true, force: true }) }
  })

  it('does not repopulate removed DeepSeek profiles across settings normalisation and startup sync', async () => {
    const dataDir = await mkdtemp(join(tmpdir(), 'kun-runtime-profile-selection-'))
    const base = normalizeAppSettings({} as AppSettingsV1)
    const builtin = defaultModelProviderSettings().providers[0]!
    const explicit: typeof builtin.modelProfiles[string] = {
      contextWindowTokens: 92_000, inputModalities: ['text', 'image'], outputModalities: ['text'],
      supportsToolCalling: true, messageParts: ['text', 'image_url']
    }
    const input = { ...base, provider: { ...base.provider, providers: [{ ...builtin,
      models: ['deepseek-flash'], modelProfiles: { ...builtin.modelProfiles,
        'deepseek-flash': explicit, '*': explicit, 'custom-cli': explicit } }] } }
    try {
      const first = normalizeAppSettings(input)
      const reopened = normalizeAppSettings(JSON.parse(JSON.stringify(first)))
      const provider = reopened.provider.providers.find(p => p.id === 'deepseek')!
      expect(Object.keys(provider.modelProfiles).sort()).toEqual(['*', 'custom-cli', 'deepseek-flash'])
      expect(provider.modelProfiles['deepseek-flash']).toMatchObject(explicit)
      const options = { appSettings: reopened, mcpConfigPath: join(dataDir, 'fixture-mcp.json') }
      await syncGuiManagedKunConfig(dataDir, resolveKunRuntimeSettings(reopened), options)
      const path = join(dataDir, 'config.json'), bytes = await readFile(path, 'utf8')
      const config = JSON.parse(bytes)
      for (const profiles of [config.models.profiles, config.serve.providers.deepseek.modelProfiles]) {
        expect(profiles['deepseek-v4-pro']).toBeUndefined()
        expect(profiles['deepseek-v4-flash']).toBeUndefined()
        expect(profiles['deepseek-flash']).toMatchObject(explicit)
        expect(profiles['custom-cli']).toMatchObject(explicit)
      }
      expect(config.serve.providers.deepseek.modelProfiles['*']).toMatchObject(explicit)
      await syncGuiManagedKunConfig(dataDir, resolveKunRuntimeSettings(reopened), options)
      expect(await readFile(path, 'utf8')).toBe(bytes)
    } finally { await rm(dataDir, { recursive: true, force: true }) }
  })

  it('projects the Memory distillation opt-in without changing approval policy', () => {
    const base = normalizeAppSettings({} as AppSettingsV1)
    const settings = normalizeAppSettings({
      ...base,
      agents: {
        kun: {
          ...defaultKunRuntimeSettings(),
          memoryEnabled: true,
          memoryDistillationEnabled: true,
          approvalPolicy: 'auto',
          approvalReviewer: 'agent'
        }
      }
    })
    const body = buildManagedRuntimeHotApplyBody(settings, KunConfigSchema.parse({
      serve: {
        host: '127.0.0.1',
        port: 18899,
        dataDir: '/tmp/kun-data',
        runtimeToken: 'runtime-token',
        insecure: false,
        storage: { backend: 'hybrid' },
        providers: {}
      }
    }), {
      bridgeUrl: 'http://127.0.0.1:23456',
      bridgeToken: 'b'.repeat(43),
      approvalSigningKey: 's'.repeat(43)
    })

    expect(body.capabilities?.memory).toMatchObject({
      enabled: true,
      distillation: { enabled: true }
    })
    expect(body.serve).toMatchObject({ approvalPolicy: 'auto', approvalReviewer: 'agent' })
  })

  it('projects the approval review model selection into serve config and hot apply', () => {
    const base = normalizeAppSettings({} as AppSettingsV1)
    const settings = normalizeAppSettings({
      ...base,
      agents: {
        kun: {
          ...defaultKunRuntimeSettings(),
          approvalPolicy: 'on-request',
          approvalReviewer: 'agent',
          approvalReview: {
            mode: 'fixed',
            providerId: 'review-provider',
            accountId: 'review-account',
            model: 'review-model'
          }
        }
      }
    })
    const config = KunConfigSchema.parse({
      serve: {
        host: '127.0.0.1',
        port: 18899,
        dataDir: '/tmp/kun-data',
        runtimeToken: 'runtime-token',
        insecure: false,
        providers: {}
      }
    })
    const body = buildManagedRuntimeHotApplyBody(settings, config)

    expect(body.serve?.approvalReview).toEqual({
      mode: 'fixed',
      providerId: 'review-provider',
      accountId: 'review-account',
      model: 'review-model'
    })
    expect(() => RuntimeConfigApplyRequest.parse(body)).not.toThrow()
  })

  it('projects Fast Context without registry-owned gateway state in the hot-apply body', async () => {
    const fixedFastContext = {
      enabled: true,
      model: 'deepseek-v4-flash',
      providerId: 'opencode-go-2',
      reasoningEffort: 'max' as const,
      fast: false
    }
    const runtime = {
      ...defaultKunRuntimeSettings(),
      apiKey: 'sk-test',
      baseUrl: 'https://example.test/v1',
      model: 'model-next',
      approvalPolicy: 'never' as const,
      sandboxMode: 'read-only' as const,
      approvalReviewer: 'agent' as const,
      runtimeTuning: {
        ...defaultKunRuntimeSettings().runtimeTuning,
        maxConcurrentTurns: 32
      },
      llmDebug: { defaultThreadCaptureEnabled: true },
      fastContext: fixedFastContext
    }
    const base = normalizeAppSettings({} as AppSettingsV1)
    const settings = normalizeAppSettings({
      ...base,
      provider: {
        ...defaultModelProviderSettings(),
        localGateway: { enabled: true, name: 'Kun API', exposeProviderModels: false }
      },
      agents: { kun: runtime }
    })
    const body = buildManagedRuntimeHotApplyBody(settings, KunConfigSchema.parse({
      serve: {
        host: '127.0.0.1',
        port: 18899,
        dataDir: '/tmp/kun-data',
        runtimeToken: 'runtime-token',
        insecure: false,
        storage: { backend: 'hybrid' },
        providers: {},
        localModelGateway: { enabled: true }
      },
      fastContext: fixedFastContext,
      runtime: {
        turnLimits: {
          maxConcurrentTurns: runtime.runtimeTuning.maxConcurrentTurns
        },
        llmDebug: {
          enabled: false,
          defaultThreadCaptureEnabled: true
        }
      }
    }), {
      bridgeUrl: 'http://127.0.0.1:23456',
      bridgeToken: 'b'.repeat(43),
      approvalSigningKey: 's'.repeat(43)
    })

    expect(body.serve).toMatchObject({
      apiKey: 'sk-test',
      baseUrl: 'https://example.test/v1',
      model: resolveKunRuntimeSettings(settings).model,
      approvalPolicy: 'never',
      sandboxMode: 'read-only',
      approvalReviewer: 'agent',
      providers: {}
    })
    expect(body.modelSelection).toBeUndefined()
    expect(body.serve).not.toHaveProperty('host')
    expect(body.serve).not.toHaveProperty('port')
    expect(body.serve).not.toHaveProperty('dataDir')
    expect(body.serve).not.toHaveProperty('runtimeToken')
    expect(body.serve).not.toHaveProperty('insecure')
    expect(body.serve).not.toHaveProperty('storage')
    expect(body.serve).not.toHaveProperty('localModelGateway')
    expect(body.fastContext).toEqual(fixedFastContext)
    expect(body.runtime?.turnLimits?.maxConcurrentTurns).toBe(32)
    expect(body.runtime?.llmDebug).toEqual({
      enabled: false,
      defaultThreadCaptureEnabled: true
    })
    expect(body.browserUseHostBinding).toEqual({
      bridgeUrl: 'http://127.0.0.1:23456',
      bridgeToken: 'b'.repeat(43),
      approvalSigningKey: 's'.repeat(43)
    })
    expect(RuntimeConfigApplyRequest.safeParse(body).success).toBe(true)

    const received: RuntimeConfigApplyPayload[] = []
    const serverRuntime: Pick<ServerRuntime, 'applyConfig'> = {
      applyConfig: async (request) => {
        received.push(request)
        return { ok: true as const }
      }
    }
    const response = await applyRuntimeConfig(
      serverRuntime as ServerRuntime,
      new Request('http://127.0.0.1/v1/runtime/config/apply', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body)
      })
    )

    expect(response).not.toBeInstanceOf(Response)
    if (response instanceof Response) throw new Error('expected JSON response')
    expect(response.status).toBe(200)
    expect(JSON.parse(response.body)).toEqual({ ok: true })
    expect(received).toHaveLength(1)
    const applied = received[0]!
    expect(applied).toEqual(body)
    expect(applied.serve).not.toHaveProperty('host')
    expect(applied.serve).not.toHaveProperty('port')
    expect(applied.serve).not.toHaveProperty('dataDir')
    expect(applied.serve).not.toHaveProperty('runtimeToken')
    expect(applied.serve).not.toHaveProperty('insecure')
    expect(applied.serve).not.toHaveProperty('storage')
    expect(applied.serve).not.toHaveProperty('localModelGateway')
    expect(applied.fastContext).toEqual(fixedFastContext)
    expect(applied.browserUseHostBinding).toEqual(body.browserUseHostBinding)
  })

  it('strictly rejects non-loopback or weak Browser Use host bindings', () => {
    expect(RuntimeConfigApplyRequest.safeParse({
      browserUseHostBinding: {
        bridgeUrl: 'http://localhost:23456',
        bridgeToken: 'b'.repeat(43),
        approvalSigningKey: 's'.repeat(43)
      }
    }).success).toBe(false)
    expect(RuntimeConfigApplyRequest.safeParse({
      browserUseHostBinding: {
        bridgeUrl: 'http://127.0.0.1:23456/path',
        bridgeToken: 'short',
        approvalSigningKey: 's'.repeat(43)
      }
    }).success).toBe(false)
    expect(RuntimeConfigApplyRequest.safeParse({ browserUseHostBinding: null }).success).toBe(true)
  })

  it('does not let ordinary GUI hot apply overwrite the registry-owned shared default', () => {
    const provider = defaultModelProviderSettings()
    const deepseek = provider.providers.find((candidate) => candidate.id === 'deepseek')!
    const model = deepseek.models[1]!
    const base = normalizeAppSettings({} as AppSettingsV1)
    const settings = normalizeAppSettings({
      ...base,
      provider,
      agents: {
        kun: {
          ...defaultKunRuntimeSettings(),
          providerId: deepseek.id,
          model
        }
      }
    })
    const body = buildManagedRuntimeHotApplyBody(settings, KunConfigSchema.parse({
      serve: {
        host: '127.0.0.1',
        port: 18899,
        dataDir: '/tmp/kun-data',
        runtimeToken: 'runtime-token',
        insecure: false,
        storage: { backend: 'hybrid' },
        providers: {}
      }
    }))

    expect(body.modelSelection).toBeUndefined()
  })

  it('projects the window mode toggle into persisted and hot-applied config', async () => {
    const dataDir = await mkdtemp(join(tmpdir(), 'kun-runtime-config-window-mode-'))
    const base = normalizeAppSettings({} as AppSettingsV1)
    const project = async (enabled: boolean): Promise<RuntimeConfigApplyPayload> => {
      const defaults = defaultKunRuntimeSettings()
      const runtime = {
        ...defaults,
        contextCompaction: {
          ...defaults.contextCompaction,
          modelInitiatedCompactionEnabled: enabled,
          windowModeEnabled: enabled
        }
      }
      const settings = normalizeAppSettings({
        ...base,
        provider: defaultModelProviderSettings(),
        agents: { kun: runtime }
      })
      const config = await syncGuiManagedKunConfig(dataDir, runtime)
      expect(config.contextCompaction?.windowModeEnabled).toBe(enabled)
      expect(config.contextCompaction?.modelInitiatedCompactionEnabled).toBe(enabled)
      expect(config.contextCompaction?.summaryMaxTokens).toBe(
        defaults.contextCompaction.summaryMaxTokens
      )
      return buildManagedRuntimeHotApplyBody(settings, config)
    }

    try {
      const enabledBody = await project(true)
      expect(enabledBody.contextCompaction?.windowModeEnabled).toBe(true)
      expect(enabledBody.contextCompaction?.modelInitiatedCompactionEnabled).toBe(true)
      expect(enabledBody.contextCompaction?.summaryMaxTokens).toBe(2_048)

      const disabledBody = await project(false)
      expect(disabledBody.contextCompaction?.windowModeEnabled).toBe(false)
      expect(disabledBody.contextCompaction?.modelInitiatedCompactionEnabled).toBe(false)
    } finally {
      await rm(dataDir, { recursive: true, force: true })
    }
  })

  it('maps conversation visualization settings into persisted and hot-applied config', async () => {
    const dataDir = await mkdtemp(join(tmpdir(), 'kun-runtime-config-visualization-'))
    const base = normalizeAppSettings({} as AppSettingsV1)
    const project = async (enabled?: boolean): Promise<RuntimeConfigApplyPayload> => {
      const defaults = defaultKunRuntimeSettings()
      const runtime = enabled === undefined
        ? defaults
        : {
            ...defaults,
            lab: {
              ...defaults.lab,
              conversationVisualization: { enabled }
            }
          }
      const settings = normalizeAppSettings({
        ...base,
        provider: defaultModelProviderSettings(),
        agents: { kun: runtime }
      })
      const config = await syncGuiManagedKunConfig(dataDir, runtime)
      return buildManagedRuntimeHotApplyBody(settings, config)
    }

    try {
      expect((await project(true)).lab?.conversationVisualization).toEqual({ enabled: true })
      expect((await project()).lab?.conversationVisualization).toEqual({ enabled: false })
    } finally {
      await rm(dataDir, { recursive: true, force: true })
    }
  })

  it('projects read-only Code Mode defaults and explicit disable to disk and hot apply', async () => {
    const dataDir = await mkdtemp(join(tmpdir(), 'kun-runtime-config-code-mode-'))
    try {
      for (const setting of [undefined, false, true, false]) {
        const runtime = defaultKunRuntimeSettings()
        const enabled = setting ?? true
        if (setting === undefined) delete runtime.lab.codeMode
        else runtime.lab.codeMode = { enabled }
        const settings = normalizeAppSettings({ ...normalizeAppSettings({} as AppSettingsV1), agents: { kun: runtime } })
        const config = await syncGuiManagedKunConfig(dataDir, runtime)
        expect(config.lab?.codeMode).toEqual({ enabled })
        expect(buildManagedRuntimeHotApplyBody(settings, config).lab?.codeMode).toEqual({ enabled })
      }
    } finally {
      await rm(dataDir, { recursive: true, force: true })
    }
  })

  it('projects Codex reference opt-in and explicit disable to disk and hot apply', async () => {
    const dataDir = await mkdtemp(join(tmpdir(), 'kun-runtime-config-codex-reference-'))
    try {
      for (const enabled of [false, true, false]) {
        const runtime = defaultKunRuntimeSettings()
        runtime.lab.codexReferenceBranches.enabled = enabled
        const settings = normalizeAppSettings({ ...normalizeAppSettings({} as AppSettingsV1), agents: { kun: runtime } })
        const config = await syncGuiManagedKunConfig(dataDir, runtime)
        expect(config.lab?.codexReferenceBranches).toEqual({ enabled })
        expect(buildManagedRuntimeHotApplyBody(settings, config).lab?.codexReferenceBranches).toEqual({ enabled })
      }
    } finally {
      await rm(dataDir, { recursive: true, force: true })
    }
  })

  it('does not project GUI-only Automatic plan-build defaults into Kun config', async () => {
    const dataDir = await mkdtemp(join(tmpdir(), 'kun-runtime-config-auto-plan-build-'))
    const defaults = defaultKunRuntimeSettings()
    const runtime = {
      ...defaults,
      lab: {
        ...defaults.lab,
        autoPlanBuild: {
          ...defaults.lab.autoPlanBuild,
          enabled: true,
          confirmation: 'defaults' as const,
          defaultBuildMode: 'scheduled' as const
        }
      }
    }
    try {
      const config = await syncGuiManagedKunConfig(dataDir, runtime)
      expect(config.lab).not.toHaveProperty('autoPlanBuild')
      expect(config.lab?.pptAgent).toBeDefined()
    } finally {
      await rm(dataDir, { recursive: true, force: true })
    }
  })

  it('projects PPT tools on despite a retired Lab switch and keeps image preference', async () => {
    const dataDir = await mkdtemp(join(tmpdir(), 'kun-runtime-config-ppt-default-'))
    const defaults = defaultKunRuntimeSettings()
    const runtime = {
      ...defaults,
      lab: { ...defaults.lab, pptAgent: { enabled: false, imageAssets: false } }
    }
    try {
      const config = await syncGuiManagedKunConfig(dataDir, runtime)
      expect(config.lab?.pptAgent).toEqual({ enabled: true, imageAssets: false })
      const settings = normalizeAppSettings({ ...normalizeAppSettings({} as AppSettingsV1), agents: { kun: runtime } })
      expect(buildManagedRuntimeHotApplyBody(settings, config).lab?.pptAgent)
        .toEqual({ enabled: true, imageAssets: false })
    } finally {
      await rm(dataDir, { recursive: true, force: true })
    }
  })

  it('persists only provider ids for Registry-backed media capabilities', () => {
    const defaults = defaultKunRuntimeSettings()
    const capabilities = {
      imageGen: imageGenConfigForRuntime({
        ...defaults.imageGeneration,
        enabled: true,
        providerId: 'media-provider',
        apiKey: 'image-plaintext',
        baseUrl: 'https://media.example/v1',
        model: 'image-model'
      }, {}),
      speechGen: speechGenConfigForRuntime({
        ...defaults.textToSpeech,
        enabled: true,
        providerId: 'media-provider',
        apiKey: 'speech-plaintext',
        baseUrl: 'https://media.example/v1',
        model: 'speech-model'
      }, {}),
      musicGen: musicGenConfigForRuntime({
        ...defaults.musicGeneration,
        enabled: true,
        providerId: 'media-provider',
        apiKey: 'music-plaintext',
        baseUrl: 'https://media.example/v1',
        model: 'music-model'
      }, {}),
      videoGen: videoGenConfigForRuntime({
        ...defaults.videoGeneration,
        enabled: true,
        providerId: 'media-provider',
        apiKey: 'video-plaintext',
        baseUrl: 'https://media.example/v1',
        model: 'video-model'
      }, {})
    }

    expect(capabilities).toMatchObject({
      imageGen: { providerId: 'media-provider' },
      speechGen: { providerId: 'media-provider' },
      musicGen: { providerId: 'media-provider' },
      videoGen: { providerId: 'media-provider' }
    })
    expect(capabilities.imageGen).not.toHaveProperty('apiKey')
    expect(capabilities.speechGen).not.toHaveProperty('apiKey')
    expect(capabilities.musicGen).not.toHaveProperty('apiKey')
    expect(capabilities.videoGen).not.toHaveProperty('apiKey')
    expect(JSON.stringify(capabilities)).not.toContain('plaintext')
  })

  it('persists the GUI new-thread capture default while keeping the facility available', async () => {
    const dataDir = await mkdtemp(join(tmpdir(), 'kun-runtime-config-llm-debug-'))
    const runtime = {
      ...defaultKunRuntimeSettings(),
      approvalPolicy: 'on-request' as const,
      sandboxMode: 'workspace-write' as const,
      approvalReviewer: 'agent' as const,
      llmDebug: { defaultThreadCaptureEnabled: true }
    }
    try {
      await syncGuiManagedKunConfig(dataDir, runtime)
      const config = JSON.parse(await readFile(join(dataDir, 'config.json'), 'utf8'))
      expect(config.runtime.llmDebug).toEqual({
        enabled: true,
        defaultThreadCaptureEnabled: true
      })
      expect(config.serve).toMatchObject({
        approvalPolicy: 'on-request',
        sandboxMode: 'workspace-write',
        approvalReviewer: 'agent'
      })
    } finally {
      await rm(dataDir, { recursive: true, force: true })
    }
  })

  it('classifies compatibility fallback, success, restart, and failure responses', () => {
    expect(classifyManagedRuntimeHotApplyResponse(404, false, '')).toMatchObject({
      result: 'restart_required'
    })
    expect(classifyManagedRuntimeHotApplyResponse(200, true, '{"ok":true}')).toEqual({
      result: 'applied', message: ''
    })
    expect(classifyManagedRuntimeHotApplyResponse(
      409, false, '{"code":"restart_required","message":"process field changed"}'
    )).toEqual({ result: 'restart_required', message: 'process field changed' })
    expect(classifyManagedRuntimeHotApplyResponse(500, false, 'broken')).toEqual({
      result: 'failed', message: 'broken'
    })
  })

  it('classifies a successful apply with rejected sections as applied', () => {
    expect(classifyManagedRuntimeHotApplyResponse(200, true, JSON.stringify({
      ok: true,
      rejectedSections: {
        localModelGateway: {
          code: 'gateway_key_missing',
          message: 'local model gateway requires an independent API key'
        }
      }
    }))).toEqual({
      result: 'applied',
      message: 'local model gateway requires an independent API key',
      sections: {
        localModelGateway: {
          code: 'gateway_key_missing',
          message: 'local model gateway requires an independent API key'
        }
      }
    })
    expect(classifyManagedRuntimeHotApplyResponse(200, true, '{"ok":true,"rejectedSections":{"localModelGateway":{}}}')).toEqual({
      result: 'applied', message: ''
    })
  })

  it('requires a restart when an authority section is rejected', () => {
    expect(classifyManagedRuntimeHotApplyResponse(200, true, JSON.stringify({
      ok: true,
      rejectedSections: {
        serve: { code: 'authority_rejected', message: 'approval policy was not applied' }
      }
    }))).toEqual({
      result: 'restart_required',
      message: 'approval policy was not applied',
      sections: {
        serve: { code: 'authority_rejected', message: 'approval policy was not applied' }
      }
    })
  })

  it('projects provider catalogs when callers pass appSettings without schedule MCP', async () => {
    const dataDir = await mkdtemp(join(tmpdir(), 'kun-runtime-config-providers-'))
    const base = normalizeAppSettings({} as AppSettingsV1)
    const defaultProvider = defaultModelProviderSettings().providers[0]!
    const settings = normalizeAppSettings({
      ...base,
      provider: {
        ...defaultModelProviderSettings(),
        providers: [
          { ...defaultProvider, models: ['deepseek-v4-pro', 'deepseek-v4-flash'] },
          {
            ...defaultProvider,
            id: 'kimi-code',
            name: 'Kimi Code',
            baseUrl: 'https://api.kimi.com/coding/v1',
            models: ['kimi-for-coding', 'kimi-for-coding-highspeed']
          }
        ]
      },
      agents: {
        kun: {
          ...defaultKunRuntimeSettings(),
          providerId: 'kimi-code',
          model: 'kimi-for-coding'
        }
      }
    })
    try {
      await syncGuiManagedKunConfig(dataDir, resolveKunRuntimeSettings(settings), { appSettings: settings })
      const config = JSON.parse(await readFile(join(dataDir, 'config.json'), 'utf8'))
      expect(config.serve.providers.deepseek.models).toEqual(['deepseek-v4-flash', 'deepseek-v4-pro'])
      expect(config.serve.providers['kimi-code'].models).toEqual([
        'k3',
        'kimi-for-coding',
        'kimi-for-coding-highspeed'
      ])
      expect(config.serve.providers['kimi-code'].modelCapabilities.k3.reasoning).toEqual({
        supportedEfforts: ['low', 'high', 'max'],
        defaultEffort: 'high',
        requestProtocol: 'openai-chat-completions'
      })
      expect(config.serve.credentialSourceId).toBeUndefined()
    } finally {
      await rm(dataDir, { recursive: true, force: true })
    }
  })

  it('projects catalog pricing into provider modelCapabilities and model profiles', async () => {
    const dataDir = await mkdtemp(join(tmpdir(), 'kun-runtime-config-pricing-'))
    const base = normalizeAppSettings({} as AppSettingsV1)
    const defaultProvider = defaultModelProviderSettings().providers[0]!
    const pricing = {
      inputUsdPerMillion: 1,
      outputUsdPerMillion: 4,
      cacheReadUsdPerMillion: 0.1
    }
    const settings = normalizeAppSettings({
      ...base,
      provider: {
        ...defaultModelProviderSettings(),
        providers: [{
          ...defaultProvider,
          models: ['openai-model'],
          modelProfiles: {
            'openai-model': {
              inputModalities: ['text'],
              outputModalities: ['text'],
              supportsToolCalling: true,
              messageParts: ['text'],
              pricing
            }
          }
        }]
      }
    })
    try {
      await syncGuiManagedKunConfig(dataDir, resolveKunRuntimeSettings(settings), { appSettings: settings })
      const config = JSON.parse(await readFile(join(dataDir, 'config.json'), 'utf8'))
      expect(config.serve.providers.deepseek.modelCapabilities['openai-model'].pricing)
        .toEqual(pricing)
      expect(config.models.profiles['openai-model'].pricing).toEqual(pricing)
    } finally {
      await rm(dataDir, { recursive: true, force: true })
    }
  })

})
