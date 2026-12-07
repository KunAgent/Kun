import { describe, expect, it } from 'vitest'
import type { HarnessDefinition, HarnessId } from '../contracts/harness.js'
import { BUILTIN_HARNESSES } from '../harness/builtin-harnesses.js'
import { resolveWorkerRoute, type WorkerProviderPoolEntry } from './worker-route.js'

const catalog = {
  get: (id: string) => BUILTIN_HARNESSES.find((def) => def.id === id)
}

const POOL: Record<string, WorkerProviderPoolEntry> = {
  deepseek: { kind: 'http', gatewayExportable: true, models: ['deepseek-chat', 'deepseek-reasoner'] },
  'cursor-prov': { kind: 'cursor-sdk', models: ['composer-2'] },
  'claude-work': { kind: 'agent-sdk', models: ['work-model'] },
  empty: { kind: 'http', gatewayExportable: true, models: [] }
}
const providerPool = async (providerId: string) => POOL[providerId]

describe('resolveWorkerRoute', () => {
  it('explains parent fallback without rerouting a rejected explicit pin', async () => {
    let selections = 0
    const result = await resolveWorkerRoute({ catalog, agent: { harnessId: 'missing-agent' },
      select: async () => { selections++; return { error: 'must not run' } } })
    expect(result).toMatchObject({ error: expect.stringContaining('original conversation with its own Agent and model') })
    expect(result).toMatchObject({ error: expect.stringContaining('Do not bypass approval') })
    expect(selections).toBe(0)
  })

  it('resolves a structured alias without inheriting the manager provider or widening its account scope', async () => {
    const gatewayBinding = { main: { routeId: 'coding', allowedConnectionIds: ['one'] } }
    const resolved = await resolveWorkerRoute({ catalog, managerModel: 'private-model', managerProviderId: 'private-account',
      agent: { harnessId: 'codex', gatewayBinding },
      resolveGatewayAliases: async () => [{ routeId: 'coding', alias: 'route/coding', role: 'main', targets: [{ providerId: 'one', modelId: 'model' }] }] })
    expect(resolved).toEqual({ route: { harnessId: 'codex', model: 'route/coding', credentialMode: 'kun-gateway', gatewayBinding } })
    expect(await resolveWorkerRoute({ catalog, agent: { harnessId: 'codex', gatewayBinding },
      resolveGatewayAliases: async () => { throw new Error('No approved target') } })).toEqual({ error: expect.stringContaining('No approved target') })
  })
  it('rejects a gateway route without an explicit export eligibility proof', async () => {
    for (const entry of [{ kind: 'http', models: ['model'] },
      { kind: 'agent-sdk', gatewayExportable: false, models: ['model'] }]) {
      const result = await resolveWorkerRoute({ catalog: catalog as never,
        providerPool: async () => entry,
        agent: { harnessId: 'claude-code', credentialMode: 'kun-gateway', providerId: 'key', model: 'model' } })
      expect(result).toMatchObject({ error: expect.stringContaining('not eligible') })
    }
  })

  it('accepts a kun/<provider>/<model> route for kun-gateway and normalizes it', async () => {
    const resolved = await resolveWorkerRoute({
      catalog: catalog as never,
      providerPool,
      agent: {
        harnessId: 'claude-code',
        credentialMode: 'kun-gateway',
        model: 'kun/deepseek/deepseek-chat'
      }
    })
    expect('error' in resolved).toBe(false)
    if ('error' in resolved) return
    expect(resolved.route).toEqual({
      harnessId: 'claude-code',
      credentialMode: 'kun-gateway',
      providerId: 'deepseek',
      model: 'kun/deepseek/deepseek-chat'
    })
  })

  it('accepts a bare model + providerId in kun-gateway mode', async () => {
    const resolved = await resolveWorkerRoute({
      catalog: catalog as never,
      providerPool,
      agent: {
        harnessId: 'claude-code',
        credentialMode: 'kun-gateway',
        providerId: 'deepseek',
        model: 'deepseek-reasoner'
      }
    })
    expect('error' in resolved).toBe(false)
    if ('error' in resolved) return
    expect(resolved.route.model).toBe('kun/deepseek/deepseek-reasoner')
    expect(resolved.route.providerId).toBe('deepseek')
  })

  it('rejects an unknown gateway provider with a readable reason', async () => {
    const resolved = await resolveWorkerRoute({
      catalog: catalog as never,
      providerPool,
      agent: {
        harnessId: 'claude-code',
        credentialMode: 'kun-gateway',
        model: 'kun/ghost/some-model'
      }
    })
    expect(resolved).toMatchObject({ error: expect.stringContaining('"ghost"') })
    if ('error' in resolved) expect(resolved.error).toContain('not a configured')
  })

  it('rejects a model the resolved provider does not offer', async () => {
    const resolved = await resolveWorkerRoute({
      catalog: catalog as never,
      providerPool,
      agent: {
        harnessId: 'claude-code',
        credentialMode: 'kun-gateway',
        model: 'kun/deepseek/claude-sonnet-5'
      }
    })
    expect(resolved).toMatchObject({
      error: expect.stringContaining('does not offer model "claude-sonnet-5"')
    })
  })

  it('accepts a probed model absent from the static list for probe harnesses', async () => {
    const resolved = await resolveWorkerRoute({
      catalog: catalog as never,
      probedModels: (def: HarnessDefinition) =>
        def.id === 'devin' ? ['gemini-3-pro-preview'] : undefined,
      agent: { harnessId: 'devin', model: 'gemini-3-pro-preview' }
    })
    expect('error' in resolved).toBe(false)
    if ('error' in resolved) return
    expect(resolved.route).toMatchObject({
      harnessId: 'devin',
      credentialMode: 'native-login',
      model: 'gemini-3-pro-preview'
    })
  })

  it('accepts the Agent default or an unverified explicit model when only the ACP fallback is known', async () => {
    const base = { catalog: catalog as never, probedModels: () => ['default'] }
    expect(await resolveWorkerRoute({ ...base, agent: { harnessId: 'devin' } }))
      .toMatchObject({ route: { harnessId: 'devin', model: 'default', credentialMode: 'native-login' } })
    expect(await resolveWorkerRoute({ ...base, agent: { harnessId: 'devin', model: 'user-model' } }))
      .toMatchObject({ route: { harnessId: 'devin', model: 'user-model', credentialMode: 'native-login' } })
    expect(await resolveWorkerRoute({ ...base, probedModels: () => ['real-model'], agent: { harnessId: 'devin', model: 'default' } }))
      .toMatchObject({ route: { harnessId: 'devin', model: 'default' } })
  })

  it('rejects a model outside the probe result for probe harnesses', async () => {
    const resolved = await resolveWorkerRoute({
      catalog: catalog as never,
      probedModels: () => ['gemini-3-pro-preview'],
      agent: { harnessId: 'devin', model: 'made-up-model' }
    })
    expect(resolved).toMatchObject({ error: expect.stringContaining('made-up-model') })
  })

  it('falls back to the static list when no probe result is cached', async () => {
    const rejected = await resolveWorkerRoute({
      catalog: catalog as never,
      probedModels: () => undefined,
      agent: { harnessId: 'claude-code', model: 'not-a-model' }
    })
    expect(rejected).toMatchObject({ error: expect.stringContaining('not-a-model') })
    const accepted = await resolveWorkerRoute({
      catalog: catalog as never,
      probedModels: () => undefined,
      agent: { harnessId: 'claude-code', model: 'claude-haiku-4-5-20251001' }
    })
    expect('error' in accepted).toBe(false)
    if ('error' in accepted) return
    expect(accepted.route.credentialMode).toBe('native-login')
  })

  it('uses the manager provider/model for provider-mode harnesses without a pin', async () => {
    const resolved = await resolveWorkerRoute({
      catalog: catalog as never,
      managerModel: 'deepseek-chat',
      managerProviderId: 'deepseek',
      providerPool,
      agent: { harnessId: 'kun' }
    })
    expect('error' in resolved).toBe(false)
    if ('error' in resolved) return
    expect(resolved.route).toEqual({
      harnessId: 'kun',
      credentialMode: 'provider',
      providerId: 'deepseek',
      model: 'deepseek-chat'
    })
  })

  it('rejects a provider connection kind the harness cannot serve', async () => {
    const resolved = await resolveWorkerRoute({
      catalog: catalog as never,
      providerPool,
      agent: {
        harnessId: 'cursor',
        credentialMode: 'provider',
        providerId: 'deepseek',
        model: 'deepseek-chat'
      }
    })
    expect(resolved).toMatchObject({
      error: expect.stringContaining('cannot serve harness cursor')
    })
  })

  it('routes named Agent accounts without an HTTP provider and refuses them for Kun', async () => {
    for (const [harnessId, credentialMode, providerId, model] of [
      ['claude-code', 'native-login', 'claude-work', 'work-model'],
      ['cursor', 'provider', 'cursor-prov', 'composer-2']
    ] as const) {
      const pool = async (id: string) => id === providerId ? POOL[id] : undefined
      const resolved = await resolveWorkerRoute({ catalog, providerPool: pool, managerModel: 'unrelated',
        agent: { harnessId, credentialMode, providerId } })
      expect(resolved).toEqual({ route: { harnessId, credentialMode, providerId, model } })
      expect(await resolveWorkerRoute({ catalog, providerPool: pool,
        agent: { harnessId: 'kun', credentialMode: 'provider', providerId, model } }))
        .toMatchObject({ error: expect.stringContaining('cannot serve harness kun') })
    }
  })

  it('keeps the manager fallback when no agent is pinned and no selector is wired', async () => {
    const resolved = await resolveWorkerRoute({
      catalog: catalog as never,
      managerModel: 'deepseek-chat',
      managerProviderId: 'deepseek'
    })
    expect('error' in resolved).toBe(false)
    if ('error' in resolved) return
    expect(resolved.route).toMatchObject({
      harnessId: 'kun' as HarnessId,
      credentialMode: 'provider',
      providerId: 'deepseek',
      model: 'deepseek-chat'
    })
  })

  it('fills unpinned route fields from harnesses.defaults', async () => {
    const resolved = await resolveWorkerRoute({
      catalog: catalog as never,
      providerPool,
      harnessDefaults: (id) =>
        id === 'claude-code'
          ? { credentialMode: 'kun-gateway', providerId: 'deepseek', model: 'deepseek-chat' }
          : undefined,
      agent: { harnessId: 'claude-code' }
    })
    expect('error' in resolved).toBe(false)
    if ('error' in resolved) return
    expect(resolved.route).toEqual({
      harnessId: 'claude-code',
      credentialMode: 'kun-gateway',
      providerId: 'deepseek',
      model: 'kun/deepseek/deepseek-chat'
    })
  })

  it('explicit pins win over harnesses.defaults', async () => {
    const resolved = await resolveWorkerRoute({
      catalog: catalog as never,
      providerPool,
      harnessDefaults: (id) =>
        id === 'claude-code'
          ? { credentialMode: 'kun-gateway', providerId: 'deepseek', model: 'deepseek-chat' }
          : undefined,
      agent: {
        harnessId: 'claude-code',
        credentialMode: 'native-login',
        model: 'claude-haiku-4-5-20251001'
      }
    })
    expect('error' in resolved).toBe(false)
    if ('error' in resolved) return
    expect(resolved.route).toMatchObject({
      credentialMode: 'native-login',
      model: 'claude-haiku-4-5-20251001'
    })
    expect(resolved.route).not.toHaveProperty('providerId')
  })

  it('defaults providerId resolves a provider-mode pin without a provider', async () => {
    const resolved = await resolveWorkerRoute({
      catalog: catalog as never,
      providerPool,
      harnessDefaults: (id) =>
        id === 'kun' ? { providerId: 'deepseek', model: 'deepseek-chat' } : undefined,
      agent: { harnessId: 'kun', credentialMode: 'provider' }
    })
    expect('error' in resolved).toBe(false)
    if ('error' in resolved) return
    expect(resolved.route).toMatchObject({
      providerId: 'deepseek',
      model: 'deepseek-chat'
    })
  })

  it('a defaults credentialMode the harness does not declare is rejected', async () => {
    const resolved = await resolveWorkerRoute({
      catalog: catalog as never,
      harnessDefaults: () => ({ credentialMode: 'kun-gateway' }),
      agent: { harnessId: 'devin' }
    })
    expect(resolved).toMatchObject({
      error: expect.stringContaining('credentialMode kun-gateway is not supported')
    })
  })

  it('rejects a credential mode the harness does not declare', async () => {
    const resolved = await resolveWorkerRoute({
      catalog: catalog as never,
      providerPool,
      agent: { harnessId: 'devin', credentialMode: 'kun-gateway', model: 'kun/deepseek/deepseek-chat' }
    })
    expect(resolved).toMatchObject({
      error: expect.stringContaining('credentialMode kun-gateway is not supported')
    })
  })
})
