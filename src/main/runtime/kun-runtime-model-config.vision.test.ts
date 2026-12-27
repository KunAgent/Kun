import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished } from 'vitest'
import { defaultKunRuntimeSettings, defaultModelProviderSettings, type AppSettingsV1 } from '../../shared/app-settings'
import { normalizeModelProviderProfile } from '../../shared/app-settings-provider-profiles'
import { getModelProviderPreset, modelProviderTokenPlanProfile } from '../../shared/model-provider-presets'
import { providersConfigForRuntime } from './kun-runtime-model-config'
import { providerScopedModelCapabilities } from '../../../kun/src/server/runtime-factory-model.js'
import { createRuntimeCore } from '../../../kun/src/server/runtime-composition-core.js'
import { CompatModelClient } from '../../../kun/src/adapters/model/compat-model-client.js'
import { makeUserItem } from '../../../kun/src/domain/item.js'

const model = 'deepseek-v4.1-flash'
type Provider = NonNullable<Parameters<typeof providerScopedModelCapabilities>[1]>
function plan(id: string, redirect = false) {
  const raw = modelProviderTokenPlanProfile(getModelProviderPreset(id)!, 'synthetic')!
  const saved = JSON.parse(JSON.stringify(normalizeModelProviderProfile(raw)))
  if (redirect) saved.endpoints.chat_completions = 'https://relay.invalid/v1'
  const profile = normalizeModelProviderProfile(saved)!
  const provider = defaultModelProviderSettings()
  provider.providers = [profile]
  const settings = { provider, agents: { kun: defaultKunRuntimeSettings() } } as AppSettingsV1
  const config: Provider = JSON.parse(JSON.stringify(providersConfigForRuntime(settings)[profile.id]))
  return { id: profile.id, config }
}

async function resolve(id: string, config: Provider) {
  const dataDir = await mkdtemp(join(tmpdir(), 'kun-vision-'))
  onTestFinished(() => rm(dataDir, { recursive: true, force: true }))
  const core = await createRuntimeCore({ host: '127.0.0.1', port: 0, dataDir, runtimeToken: 'test', apiKey: '',
    baseUrl: config.baseUrl!, model, activeProviderId: id, approvalPolicy: 'on-request', sandboxMode: 'workspace-write',
    tokenEconomyMode: false, insecure: false, storage: { backend: 'file' }, providers: { [id]: config }
  }, undefined)
  onTestFinished(async () => { await core.stores.shutdown?.() })
  const fallback = (name: string) => core.modelCapabilities(name, id)
  return { fallback, capabilities: providerScopedModelCapabilities(id, config, fallback) }
}

describe('DeepSeek image input across GUI and runtime', () => {
  it.each(['baidu-qianfan', 'huaweicloud-maas'])('%s token plan retains declared image input', async (preset) => {
    const { id, config } = plan(preset)
    expect(config.modelCapabilities?.[model]?.evidence?.inputModalities).toMatchObject({ source: 'adapter', sourceId: 'preset', match: 'exact' })
    const { fallback, capabilities } = await resolve(id, config)
    expect.soft(fallback(model).inputModalities).toContain('image')
    expect.soft(fallback(model).messageParts).toContain('image_url')
    expect(capabilities(model).inputModalities).toContain('image')
    expect(capabilities('deepseek-v4-flash').inputModalities).toEqual(['text'])
    let body = ''
    const client = new CompatModelClient({ providerId: id, baseUrl: config.baseUrl!, endpoints: config.endpoints,
      endpointFormat: config.endpointFormat, apiKey: 'synthetic', model, modelCapabilities: capabilities, nonStreaming: true,
      fetchImpl: async (_, init) => {
        body = String(init?.body)
        return Response.json({ choices: [{ index: 0, finish_reason: 'stop', message: { content: 'ok' } }] })
      } })
    const user = makeUserItem({ id: 'u', threadId: 't', turnId: 'a', text: 'inspect', attachmentIds: ['img'] })
    for await (const chunk of client.stream({ threadId: 't', turnId: 'a', model, systemPrompt: '', prefix: [], history: [user], tools: [],
      abortSignal: new AbortController().signal, messageAttachments: { u: {
        images: [{ id: 'img', name: 'test.png', mimeType: 'image/png', dataBase64: 'aW1hZ2U=' }],
        textFallbacks: [], documents: [], unavailable: []
      } } })) expect(chunk.kind).not.toBe('error')
    expect(JSON.parse(body).messages.at(-1).content).toContainEqual({ type: 'image_url', image_url: { url: 'data:image/png;base64,aW1hZ2U=' } })
  })

  it('does not infer vision from a matching plan and model name alone', async () => {
    const { id, config } = plan('baidu-qianfan')
    // GUI writes both maps; either one alone still carries the declaration.
    const bare = await resolve(id, { ...config, modelCapabilities: {}, modelProfiles: {} })
    expect(bare.fallback(model).inputModalities).toEqual(['text'])
    expect(bare.capabilities(model).messageParts).toEqual(['text'])
  })

  it('rejects changed endpoints and bare relay model names, but keeps the official model', async () => {
    const { id, config } = plan('baidu-qianfan', true)
    for (const relay of [config, { ...config, modelCapabilities: {}, modelProfiles: {}, baseUrl: 'https://relay.invalid' }]) {
      const { fallback, capabilities } = await resolve(id, relay)
      expect(fallback(model).inputModalities).toEqual(['text'])
      expect(capabilities(model).inputModalities).toEqual(['text'])
    }
    const official = await resolve('deepseek', { ...config, baseUrl: 'https://api.deepseek.com', endpoints: undefined, modelCapabilities: {}, modelProfiles: {}, presetSource: 'deepseek', presetMode: 'api' })
    expect(official.capabilities(model).inputModalities).toContain('image')
  })
})
