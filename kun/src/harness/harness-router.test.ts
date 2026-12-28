import { describe, expect, it } from 'vitest'
import { HarnessAdmissionError, HarnessRouter, HarnessRuntimeMap } from './harness-router.js'
import { HarnessCatalog } from './harness-catalog.js'
import type { ProviderKindsView } from './resolve-turn-harness.js'
import type { DelegatedTurnRuntime } from '../runtime/delegated-turn-runtime.js'
import type { ThreadRecord } from '../contracts/threads.js'
import type { Turn } from '../contracts/turns.js'
import { agentSdkCapabilities } from '../runtime/agent-sdk/agent-sdk-runtime-stream.js'

const thread = (over: Partial<ThreadRecord> = {}): ThreadRecord =>
  ({ id: 't1', harnessId: undefined, model: 'kun-model', ...over }) as ThreadRecord

const turn = (over: Partial<Turn> = {}): Turn =>
  ({ id: 'u1', threadId: 't1', providerId: 'default', ...over }) as Turn

const kinds = (over: Partial<ProviderKindsView> = {}): ProviderKindsView => ({
  byId: {},
  defaultKind: 'http',
  ...over
})

const stubRuntime = (over: Partial<DelegatedTurnRuntime> = {}): DelegatedTurnRuntime => ({
  handlesProvider: () => true,
  capabilities: () => undefined,
  runTurn: async () => 'completed',
  ...over
})

const makeRouter = (over: Partial<ConstructorParameters<typeof HarnessRouter>[0]> = {}) =>
  new HarnessRouter({
    enabled: () => true,
    catalog: new HarnessCatalog({ custom: () => [], enabledProfiles: () => [
      ...['claude-code', 'codex', 'antigravity', 'opencode', 'pi', 'devin', 'cursor-cli'].map((harnessId) => ({ harnessId, credentialMode: 'native-login' as const })),
      ...['sub', 'other'].map((providerId) => ({ harnessId: 'claude-code', credentialMode: 'native-login' as const, providerId }))
    ] }),
    readiness: { configurationSignature: () => 'fixture', prepareTurn: async () => undefined, releaseTurn: () => undefined },
    runtimes: () => ({}),
    providerKinds: () => kinds(),
    defaultModel: () => 'default-model',
    ...over
  })

describe('HarnessRouter', () => {
  it.each(['gemini-cli', 'qwen-code', 'kiro', 'muse', 'kilo-code', 'auggie'])(
    'routes %s through ACP only after explicit native profile enablement', (harnessId) => {
      const profile = { harnessId, credentialMode: 'native-login' as const }
      const request = turn({ ...profile, providerId: undefined, model: 'default' })
      const router = makeRouter({ runtimes: () => ({ acp: stubRuntime() }) })
      expect(router.resolve(thread(), request).ok).toBe(false)
      const enabled = makeRouter({ catalog: new HarnessCatalog({ enabledProfiles: () => [profile] }),
        runtimes: () => ({ acp: stubRuntime() }) })
      expect(enabled.resolve(thread(), request)).toMatchObject({ ok: true, resolved: { route: profile } })
    })

  it('routes OpenCode2 through ACP without borrowing V1 consent', () => {
    const runtime = stubRuntime()
    const router = makeRouter({ catalog: new HarnessCatalog({ custom: () => [], enabledProfiles: () => [
      { harnessId: 'opencode2', credentialMode: 'native-login' }
    ] }), runtimes: () => ({ acp: runtime }) })
    const result = router.resolve(thread(), turn({ harnessId: 'opencode2', credentialMode: 'native-login', providerId: undefined, model: 'openai/gpt-5.2' }))
    expect(result).toMatchObject({ ok: true, resolved: { route: {
      harnessId: 'opencode2', credentialMode: 'native-login', model: 'openai/gpt-5.2'
    } } })
    expect(router.resolve(thread(), turn({ harnessId: 'opencode', credentialMode: 'native-login', providerId: undefined })).ok).toBe(false)
  })
  it('rejects extra workspace roots on transports that cannot enforce them', () => {
    const router = makeRouter({ runtimes: () => ({
      acp: stubRuntime(),
      'agent-sdk': stubRuntime({ capabilities: () => agentSdkCapabilities() })
    }) })
    for (const harnessId of ['opencode2', 'cursor-cli']) {
      const result = router.resolve(
        thread({ additionalWorkspaces: ['/repo/api'] }),
        turn({ harnessId, credentialMode: 'native-login', providerId: undefined })
      )
      expect(result).toMatchObject({ ok: false, error: { code: 'route_unsupported' } })
    }
    // Claude and the native loop keep multi-directory support.
    expect(router.resolve(
      thread({ additionalWorkspaces: ['/repo/api'] }),
      turn({ harnessId: 'claude-code', credentialMode: 'native-login', providerId: undefined })
    ).ok).toBe(true)
    expect(router.resolve(
      thread({ additionalWorkspaces: ['/repo/api'] }), turn({ providerId: 'default' })
    ).ok).toBe(true)
  })

  it('blocks Kun canvas and Graph lead intent even when the external engine has Kun tools', () => {
    const router = makeRouter({ runtimes: () => ({
      'agent-sdk': stubRuntime({ capabilities: () => agentSdkCapabilities() })
    }) })
    for (const intent of [{ guiDesignCanvas: true }, { guiDesignMode: true }, { agentSurface: 'design' },
      { orchestration: 'graph' },
      { orchestration: 'graph', graphPlanningLifecycle: {} }]) {
      const result = router.resolve(thread(), turn({ harnessId: 'claude-code', ...intent } as Partial<Turn>))
      expect(result).toMatchObject({ ok: false, error: { code: 'route_unsupported' } })
    }
  })

  it('retains ordinary external Agent and Graph worker capability routing', () => {
    const router = makeRouter({ runtimes: () => ({
      'agent-sdk': stubRuntime({ capabilities: () => agentSdkCapabilities() })
    }) })
    expect(router.resolve(thread(), turn({ harnessId: 'claude-code', agentSurface: 'code' })).ok).toBe(true)
    expect(router.resolve(thread({ relation: 'side', parentThreadId: 'parent' }),
      turn({ harnessId: 'claude-code', orchestration: 'graph' })).ok).toBe(true)
  })

  it('uses the frozen turn route for a Kun Design turn after the thread changes Agents', () => {
    expect(makeRouter().resolve(thread({ harnessId: 'codex' }), turn({
      harnessId: 'kun', agentSurface: 'design', guiDesignCanvas: true
    })).ok).toBe(true)
  })

  it('checks inherited legacy Design and plan modes, while honoring explicit frozen agent mode', () => {
    const router = makeRouter({ runtimes: () => ({ 'agent-sdk': stubRuntime() }) })
    for (const inherited of [{ agentSurface: 'design' as const }, { mode: 'plan' as const }]) {
      expect(router.resolve(thread(inherited), turn({ harnessId: 'claude-code' })))
        .toMatchObject({ ok: false, error: { code: 'route_unsupported' } })
    }
    expect(router.resolve(thread({ mode: 'plan' }), turn({ harnessId: 'claude-code', mode: 'agent' })).ok).toBe(true)
  })

  it('resolves the native loop without a delegated runtime', () => {
    const router = makeRouter()
    const result = router.resolve(thread(), turn({ providerId: 'default' }))
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.runtime).toBeUndefined()
      expect(result.resolved.route.harnessId).toBe('kun')
      expect(result.resolved.route.credentialMode).toBe('provider')
      expect(result.resolved.route.model).toBe('kun-model')
    }
  })

  it.each(['agent-sdk', 'cursor-sdk', 'antigravity-cli'] as const)(
    'rejects an explicit Kun route to an external %s provider even with the router flag off', (kind) => {
      const router = makeRouter({ enabled: () => false,
        catalog: new HarnessCatalog({ custom: () => [] }),
        providerKinds: () => kinds({ byId: { subscription: kind }, defaultKind: kind }),
        runtimes: () => ({ [kind]: stubRuntime() })
      })
      for (const providerId of ['subscription', 'default']) {
        expect(router.resolve(thread(), turn({ harnessId: 'kun', providerId })))
          .toMatchObject({ ok: false, error: { code: 'route_unsupported' } })
        expect(router.resolve(thread(), turn({ harnessId: 'kun', providerId: 'http',
          actingModelRoute: { providerId, model: 'native-model' } })))
          .toMatchObject({ ok: false, error: { code: 'route_unsupported' } })
      }
    }
  )

  it('prefers the frozen turn harness over thread and provider inference', () => {
    const runtime = stubRuntime({ handlesProvider: () => true })
    const router = makeRouter({ runtimes: () => ({ acp: runtime }) })
    const result = router.resolve(
      thread({ harnessId: 'kun' }),
      turn({ harnessId: 'cursor-cli', credentialMode: 'native-login', providerId: undefined })
    )
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.resolved.route.harnessId).toBe('cursor-cli')
      expect(result.runtime?.handlesProvider(undefined)).toBe(runtime.handlesProvider(undefined))
    }
  })

  it('infers claude-code for legacy agent-sdk providers', () => {
    const runtime = stubRuntime()
    const router = makeRouter({
      runtimes: () => ({ 'agent-sdk': runtime }),
      providerKinds: () => kinds({ byId: { sub: 'agent-sdk' }, defaultKind: 'http' })
    })
    const result = router.resolve(thread(), turn({ providerId: 'sub' }))
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.resolved.route.harnessId).toBe('claude-code')
      expect(result.resolved.route.credentialMode).toBe('native-login')
    }
  })

  it('uses a legacy thread account and its model even when Kun has another default', () => {
    const runtime = stubRuntime()
    const router = makeRouter({ runtimes: () => ({ 'agent-sdk': runtime }),
      providerKinds: () => kinds({ byId: { sub: 'agent-sdk' } }), accountModel: () => 'account-model' })
    const result = router.resolve(thread({ providerId: 'sub', model: undefined }), turn({ providerId: undefined }))
    expect(result).toMatchObject({ ok: true, resolved: { route: {
      harnessId: 'claude-code', credentialMode: 'native-login', providerId: 'sub', model: 'account-model'
    } } })
  })

  it('fails with harness_unknown for a catalog miss', () => {
    const router = makeRouter()
    const result = router.resolve(thread(), turn({ harnessId: 'nope' as never }))
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.error).toBeInstanceOf(HarnessAdmissionError)
      expect(result.error.code).toBe('harness_unknown')
    }
  })

  it('does not silently run an old Cursor SDK route on ACP or Kun', () => {
    const router = makeRouter({ runtimes: () => ({ acp: stubRuntime() }),
      providerKinds: () => kinds({ byId: { 'old-cursor-account': 'cursor-sdk' } }) })
    const old = thread({ harnessId: 'cursor' })
    for (const result of [router.resolve(old, turn()),
      router.resolve(thread(), turn({ providerId: 'old-cursor-account' }))]) {
      expect(result).toMatchObject({ ok: false, error: { code: 'harness_unknown', message: expect.stringContaining('Cursor CLI (ACP)') } })
    }
    expect(router.resolve(old, turn({ harnessId: 'cursor-cli', credentialMode: 'native-login', providerId: undefined })).ok).toBe(true)
  })

  it('fails with harness_unavailable when no runtime owns the transport', () => {
    const router = makeRouter()
    const result = router.resolve(thread(), turn({ harnessId: 'cursor-cli' }))
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error.code).toBe('harness_unavailable')
  })

  it('fails with route_unsupported when the runtime rejects the route', () => {
    const runtime = stubRuntime({ handlesProvider: () => false })
    const router = makeRouter({ runtimes: () => ({ 'agent-sdk': runtime }) })
    const result = router.resolve(thread(), turn({ harnessId: 'claude-code' as never }))
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error.code).toBe('route_unsupported')
  })

  it('honours handlesRoute over handlesProvider', () => {
    const seen: unknown[] = []
    const runtime = stubRuntime({
      handlesProvider: () => {
        throw new Error('legacy admission must not run for route-aware runtimes')
      },
      handlesRoute: (route) => {
        seen.push(route)
        return route.providerId === 'sub'
      }
    })
    const router = makeRouter({ runtimes: () => ({ 'agent-sdk': runtime }) })
    const ok = router.resolve(thread(), turn({ harnessId: 'claude-code' as never, providerId: 'sub' }))
    expect(ok.ok).toBe(true)
    const bad = router.resolve(thread(), turn({ harnessId: 'claude-code' as never, providerId: 'other' }))
    expect(bad.ok).toBe(false)
    expect(seen).toHaveLength(2)
  })

  it('uses resolveProvider to pin the immutable runtime generation', () => {
    const inner = stubRuntime()
    const outer = stubRuntime({
      handlesProvider: () => true,
      resolveProvider: () => inner
    })
    const router = makeRouter({ runtimes: () => ({ 'agent-sdk': outer }) })
    const result = router.resolve(thread(), turn({ harnessId: 'claude-code' }))
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.runtime?.handlesProvider(undefined)).toBe(inner.handlesProvider(undefined))
  })

  it('passes admission hook failures through', () => {
    const error = new HarnessAdmissionError('capability_missing', 'needs fork')
    const router = makeRouter({ admission: () => error })
    const result = router.resolve(thread(), turn())
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error.code).toBe('capability_missing')
  })

  it('reads the runtime map live so hot swaps apply to the next resolve', () => {
    const map = new HarnessRuntimeMap({})
    const router = makeRouter({ runtimes: () => map.get() })
    const cursor = turn({ harnessId: 'cursor-cli', credentialMode: 'native-login', providerId: undefined })
    expect(router.resolve(thread(), cursor).ok).toBe(false)
    map.replace({ acp: stubRuntime() })
    expect(router.resolve(thread(), cursor).ok).toBe(true)
  })

  it('fails closed without explicit opt-in even when router preference is off or provider inference selects an engine', () => {
    const router = makeRouter({ enabled: () => false, catalog: new HarnessCatalog(),
      runtimes: () => ({ 'agent-sdk': stubRuntime() }),
      providerKinds: () => kinds({ defaultKind: 'agent-sdk' }) })
    expect(router.resolve(thread(), turn())).toMatchObject({ ok: false, error: { code: 'harness_unavailable' } })
    expect(router.resolve(thread(), turn({ harnessId: 'claude-code' }))).toMatchObject({ ok: false, error: { code: 'harness_unavailable' } })
  })

  it('fails closed when readiness composition is absent', () => {
    const router = makeRouter({ readiness: undefined, runtimes: () => ({ 'agent-sdk': stubRuntime() }) })
    expect(router.resolve(thread(), turn({ harnessId: 'claude-code' }))).toMatchObject({ ok: false, error: { code: 'harness_not_ready' } })
  })

  it('reports enabled state from the deps flag', () => {
    let flag = false
    const router = makeRouter({ enabled: () => flag })
    expect(router.enabled()).toBe(false)
    flag = true
    expect(router.enabled()).toBe(true)
  })
})
