import { parseCodexModelDescriptors } from '../../services/provider-model-descriptors.js'
import { describe, it, expect } from 'vitest'
import type { ServerRuntime } from '../../server/routes/server-runtime.js'
import { validateModelInfo, validateModelProfiles } from '@kun/remote-protocol'
import { codeAgents, resolveCodeRoute } from './model-catalog.js'

const later = () => new Date(Date.now() + 60_000).toISOString()
const definition = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  displayName: id === 'kun' ? 'Kun' : id === 'claude-code' ? 'Claude Code' : id,
  transport: id === 'kun' ? 'native-loop' : 'agent-sdk',
  modelSource: 'probe',
  staticModels: ['fallback-model'],
  credentialModes: ['native-login', 'provider'],
  ...extra
})

type Options = { ready?: Record<string, unknown[]>; disabled?: string[]; providers?: unknown[]
  models?: Record<string, string[]>; info?: Record<string, unknown[]>
  /** Proofs a warm-up produces after `checks` polls; the Agent stays "checking" until then. */
  warm?: Record<string, { checks: number; ready: unknown[] }>; warmed?: string[]; extra?: ReturnType<typeof definition>[] }
function runtime(options: Options = {}) {
  const list = [
    definition('kun', { credentialModes: ['provider'] }),
    definition('claude-code'),
    definition('codex', { transport: 'codex-app-server' }),
    definition('shell-agent', { transport: 'terminal' }),
    definition('old-agent', { availability: 'retired' }),
    ...(options.extra ?? [])
  ]
  return {
    defaultModel: 'deepseek-chat',
    modelConnections: {
      snapshot: async () => ({
        providers: options.providers ?? [
          { id: 'deepseek', name: 'DeepSeek', kind: 'http', configured: true, credentialStatus: 'ready', models: ['deepseek-chat', 'deepseek-reasoner'] },
          { id: 'broken', name: 'Broken', kind: 'http', configured: true, credentialStatus: 'missing', models: ['x'] }
        ],
        defaultProviderId: 'deepseek',
        defaultModel: 'deepseek-chat'
      })
    },
    harnessAccounts: { snapshot: async () => ({ providers: [
      { id: 'claude-account', name: 'Claude 订阅', kind: 'agent-sdk', configured: true, models: ['claude-sonnet-4-5'] }
    ] }) },
    harnesses: {
      catalog: {
        list: () => list,
        get: (id: string) => list.find((entry) => entry.id === id),
        isDisabled: (id: string) => (options.disabled ?? []).includes(id)
      },
      readiness: {
        readyProfiles: async (id: string) => options.ready?.[id] ?? [],
        warmProfiles: (id: string) => { options.warmed?.push(id) },
        checking: (id: string) => {
          const warm = options.warm?.[id]
          if (!warm) return false
          if (--warm.checks > 0) return true
          options.ready = { ...options.ready, [id]: warm.ready }
          delete options.warm![id]
          return false
        }
      },
      probedModels: (entry: { id: string }) => options.models?.[entry.id] ??
        (entry.id === 'claude-code' ? ['claude-sonnet-4-5', 'claude-opus-4-1'] : undefined),
      agentSdkModels: { peekInfo: (entry: { id: string }) => options.info?.[entry.id] },
      codexModels: { peekInfo: (entry: { id: string }) => options.info?.[entry.id] },
      acpModels: { peekInfo: (entry: { id: string }) => options.info?.[entry.id] },
      detector: {}
    }
  } as unknown as ServerRuntime
}

describe('mobile Code agent catalog', () => {
  it('lists Kun connections and only ready, turn-serving third-party Agents', async () => {
    const agents = await codeAgents(runtime({
      ready: {
        'claude-code': [{ harnessId: 'claude-code', credentialMode: 'native-login', expiresAt: later() }],
        codex: [{ harnessId: 'codex', credentialMode: 'native-login', expiresAt: new Date(0).toISOString() }],
        'shell-agent': [{ harnessId: 'shell-agent', credentialMode: 'native-login', expiresAt: later() }]
      }
    }), ['deepseek-chat'])
    expect(agents.map((agent) => agent.id)).toEqual(['kun', 'claude-code'])
    expect(agents[0].routes).toMatchObject([
      { credentialMode: 'provider', providerId: 'deepseek', label: 'DeepSeek', models: ['deepseek-chat', 'deepseek-reasoner'], defaultModel: 'deepseek-chat' }
    ])
    expect(agents[1]).toMatchObject({
      name: 'Claude Code',
      routes: [{ credentialMode: 'native-login', label: 'Claude Code', models: ['claude-sonnet-4-5', 'claude-opus-4-1'] }]
    })
  })

  it('warms every listed Agent like the desktop Agent list, so an expired proof does not hide it', async () => {
    const warmed: string[] = []
    const agents = await codeAgents(runtime({
      warmed,
      warm: { codex: { checks: 3, ready: [{ harnessId: 'codex', credentialMode: 'native-login', expiresAt: later() }] } },
      models: { codex: ['gpt-5'] },
      disabled: ['claude-code']
    }), ['deepseek-chat'])
    expect(warmed).toEqual(['codex'])
    expect(agents.map((agent) => agent.id)).toEqual(['kun', 'codex'])
    expect(agents[1].routes).toMatchObject([{ credentialMode: 'native-login', models: ['gpt-5'] }])
  })

  it('keeps disabled Agents out and falls back to the legacy Kun route', async () => {
    const agents = await codeAgents(runtime({
      providers: [],
      disabled: ['claude-code'],
      ready: { 'claude-code': [{ harnessId: 'claude-code', credentialMode: 'native-login', expiresAt: later() }] }
    }), ['deepseek-chat', 'used-before'])
    expect(agents).toEqual([
      { id: 'kun', name: 'Kun', routes: [{ label: 'Kun', models: ['deepseek-chat', 'used-before'], defaultModel: 'deepseek-chat' }] }
    ])
  })

  it('accepts only an exact Agent, route and model from the live catalog', async () => {
    const live = runtime({ ready: { 'claude-code': [{ harnessId: 'claude-code', credentialMode: 'native-login', expiresAt: later() }] } })
    await expect(resolveCodeRoute(live, { harnessId: 'claude-code', credentialMode: 'native-login', model: 'claude-opus-4-1' }, []))
      .resolves.toEqual({ harnessId: 'claude-code', credentialMode: 'native-login', model: 'claude-opus-4-1' })
    await expect(resolveCodeRoute(live, { harnessId: 'kun', credentialMode: 'provider', providerId: 'deepseek' }, []))
      .resolves.toEqual({ harnessId: 'kun', credentialMode: 'provider', providerId: 'deepseek', model: 'deepseek-chat' })
    await expect(resolveCodeRoute(live, { harnessId: 'codex', credentialMode: 'native-login', model: 'gpt-5' }, []))
      .rejects.toThrow('AGENT_NOT_AVAILABLE')
    await expect(resolveCodeRoute(live, { harnessId: 'claude-code', credentialMode: 'native-login', model: 'made-up' }, []))
      .rejects.toThrow('MODEL_NOT_AVAILABLE')
    await expect(resolveCodeRoute(live, { harnessId: 'kun', credentialMode: 'provider', providerId: 'broken', model: 'x' }, []))
      .rejects.toThrow('MODEL_NOT_AVAILABLE')
    // Legacy phones send only a model and keep the old Kun default route.
    await expect(resolveCodeRoute(live, { model: 'deepseek-chat' }, ['deepseek-chat']))
      .resolves.toEqual({ harnessId: 'kun', model: 'deepseek-chat' })
  })
})

describe('mobile Code model names for ACP tuple ids', () => {
  it('names each JSON tuple id with the option name the Agent gave it, keeping the tuple as the identity', async () => {
    // DeepSeek Harness names a model by a ["provider","model"] option value; its picker shows the option's own name.
    const flash = '["deepseek-official","deepseek-v4-flash"]', v41 = '["deepseek-official","deepseek-flash"]', bare = '["deepseek-official","unnamed"]'
    const agents = await codeAgents(runtime({
      extra: [definition('deepseek-harness', { displayName: 'DeepSeek Harness', transport: 'acp', credentialModes: ['native-login'], staticModels: [] })],
      ready: { 'deepseek-harness': [{ harnessId: 'deepseek-harness', credentialMode: 'native-login', expiresAt: later() }] },
      models: { 'deepseek-harness': [flash, v41, bare] },
      info: { 'deepseek-harness': [{ id: flash, displayName: 'deepseek-v4-flash', isDefault: true }, { id: v41, displayName: 'DeepSeek-V41-Flash' }, { id: bare }] }
    }), [])
    const route = agents.find((agent) => agent.id === 'deepseek-harness')!.routes[0]
    expect(route).toMatchObject({ credentialMode: 'native-login', models: [flash, v41, bare], defaultModel: flash })
    expect(route.modelInfo).toEqual({ [flash]: { displayName: 'deepseek-v4-flash' }, [v41]: { displayName: 'DeepSeek-V41-Flash' } })
    expect(() => validateModelInfo(route)).not.toThrow()
  })
})

describe('mobile Code reasoning profiles', () => {
  const native = (harnessId: string) => ({ harnessId, credentialMode: 'native-login', expiresAt: later() })
  const live = () => runtime({
    providers: [
      { id: 'deepseek', name: 'DeepSeek', kind: 'http', configured: true, credentialStatus: 'ready', models: ['deepseek-chat', 'deepseek-reasoner'],
        modelCapabilities: { 'deepseek-reasoner': { reasoning: { supportedEfforts: ['off', 'high', 'max'], defaultEffort: 'high' } } } }
    ],
    ready: {
      'claude-code': [native('claude-code'), { harnessId: 'claude-code', credentialMode: 'native-login', providerId: 'claude-account', expiresAt: later() }],
      codex: [native('codex')],
      antigravity: [native('antigravity')]
    },
    extra: [definition('antigravity', { displayName: 'Antigravity', transport: 'acp', credentialModes: ['native-login'], staticModels: [] })],
    models: { codex: ['gpt-5', 'gpt-5-mini'], antigravity: ['gemini-4-carbon', 'gemini-4-hydrogen', 'gemini-pro-orchestrator-neon'] },
    info: {
      'claude-code': [{ id: 'claude-sonnet-4-5', reasoningEfforts: ['low', 'medium', 'high', 'max'], defaultReasoningEffort: 'high' }],
      codex: [{ id: 'gpt-5', reasoningEfforts: ['minimal', 'low', 'high', 'xhigh', 'persistent', 'ultra', 'kun-ultra'], defaultReasoningEffort: 'xhigh' }, { id: 'gpt-5-mini', reasoningEfforts: ['xhigh'] }],
      antigravity: [
        { id: 'gemini-4-carbon', reasoningEfforts: ['low', 'medium', 'high'], defaultReasoningEffort: 'high' },
        { id: 'gemini-4-hydrogen', reasoningEfforts: ['xhigh'], defaultReasoningEffort: 'xhigh' },
        { id: 'gemini-pro-orchestrator-neon', reasoningEfforts: [] }
      ]
    }
  })

  it('distinguishes Kun subscription Ultra from native Codex modes on the same model', async () => {
    const { modelProfiles } = parseCodexModelDescriptors(JSON.stringify({ models: [{
      slug: 'gpt-5', visibility: 'list', default_reasoning_level: 'persistent',
      supported_reasoning_levels: ['high', 'xhigh', 'ultra', 'persistent'].map(effort => ({ effort }))
    }] }))
    const host = runtime({ providers: [{ id: 'codex-2', kind: 'http', name: 'ChatGPT', configured: true,
      models: ['gpt-5'], modelCapabilities: modelProfiles }] })
    const subscription = { harnessId: 'kun', credentialMode: 'provider' as const, providerId: 'codex-2', model: 'gpt-5' }
    expect((await codeAgents(host, []))[0].routes[0].profiles?.['gpt-5']).toEqual({
      efforts: ['high', 'max', 'persistent', 'kun-ultra'], defaultEffort: 'persistent'
    })
    await expect(resolveCodeRoute(host, { ...subscription, reasoningEffort: 'ultra' }, [])).rejects.toThrow('MODEL_NOT_AVAILABLE')
    for (const reasoningEffort of ['persistent', 'kun-ultra'] as const) {
      await expect(resolveCodeRoute(host, { ...subscription, reasoningEffort }, [])).resolves.toMatchObject({ reasoningEffort })
    }
    for (const reasoningEffort of ['xhigh', 'persistent', 'ultra'] as const) {
      await expect(resolveCodeRoute(live(), { harnessId: 'codex', credentialMode: 'native-login', model: 'gpt-5',
        reasoningEffort }, [])).resolves.toMatchObject({ reasoningEffort })
    }
  })

  it('describes provider and native levels per model and only for models that have them', async () => {
    const agents = await codeAgents(live(), [])
    const routes = Object.fromEntries(agents.flatMap((agent) => agent.routes.map((route) => [`${agent.id}/${route.providerId ?? route.credentialMode}`, route])))
    expect(routes['kun/deepseek'].profiles).toEqual({
      'deepseek-chat': { efforts: ['auto', 'kun-ultra'] },
      'deepseek-reasoner': { efforts: ['off', 'high', 'max', 'kun-ultra'], defaultEffort: 'high' }
    })
    expect(routes['claude-code/native-login'].profiles).toEqual({ 'claude-sonnet-4-5': { efforts: ['low', 'medium', 'high', 'max'], defaultEffort: 'high' } })
    // Native catalog facts describe the Agent's own login, not a provider route that lists the same id.
    expect(routes['claude-code/claude-account'].profiles).toBeUndefined()
    expect(routes['codex/native-login'].profiles).toEqual({
      'gpt-5': { efforts: ['low', 'high', 'xhigh', 'persistent', 'ultra'], defaultEffort: 'xhigh' },
      'gpt-5-mini': { efforts: ['xhigh'] }
    })
    expect(routes['antigravity/native-login'].profiles).toEqual({
      'gemini-4-carbon': { efforts: ['low', 'medium', 'high'], defaultEffort: 'high' },
      'gemini-4-hydrogen': { efforts: ['xhigh'], defaultEffort: 'xhigh' }
    })
    for (const route of Object.values(routes)) expect(() => validateModelProfiles(route)).not.toThrow()
  })

  it('resolves named accounts only from the Agent store and never treats an HTTP default as the system login', async () => {
    const agents = await codeAgents(runtime({ providers: [
      { id: 'default', name: 'HTTP', kind: 'http', configured: true, models: ['provider-only'] },
      { id: 'deleted', name: 'Unrelated HTTP source', kind: 'http', configured: true, models: ['other-provider-model'] }
    ], ready: { 'claude-code': [
      { ...native('claude-code'), providerId: 'default' },
      { ...native('claude-code'), providerId: 'claude-account' },
      { ...native('claude-code'), providerId: 'deleted' }
    ] }, models: { 'claude-code': ['system-only'] } }), [])
    const routes = agents.find((agent) => agent.id === 'claude-code')!.routes
    expect(routes.map((route) => [route.providerId, route.models])).toEqual([
      ['default', ['system-only']], ['claude-account', ['claude-sonnet-4-5']]
    ])
  })

  it('accepts only a depth the exact route lists for the chosen model', async () => {
    const pick = { harnessId: 'kun', credentialMode: 'provider' as const, providerId: 'deepseek' }
    await expect(resolveCodeRoute(live(), { ...pick, model: 'deepseek-reasoner', reasoningEffort: 'max' }, []))
      .resolves.toEqual({ ...pick, model: 'deepseek-reasoner', reasoningEffort: 'max' })
    await expect(resolveCodeRoute(live(), { harnessId: 'codex', credentialMode: 'native-login', model: 'gpt-5', reasoningEffort: 'low' }, []))
      .resolves.toMatchObject({ harnessId: 'codex', reasoningEffort: 'low' })
    for (const refused of [
      { ...pick, model: 'deepseek-reasoner', reasoningEffort: 'low' as const },
      { ...pick, model: 'deepseek-chat', reasoningEffort: 'persistent' as const },
      { harnessId: 'codex', credentialMode: 'native-login' as const, model: 'gpt-5', reasoningEffort: 'max' as const },
      { harnessId: 'claude-code', credentialMode: 'native-login' as const, providerId: 'claude-account', model: 'claude-sonnet-4-5', reasoningEffort: 'high' as const },
      // A legacy model-only pick names no route to check a depth against.
      { model: 'deepseek-chat', reasoningEffort: 'high' as const }
    ]) await expect(resolveCodeRoute(live(), refused, ['deepseek-chat'])).rejects.toThrow('MODEL_NOT_AVAILABLE')
  })
})
