import { afterEach, describe, expect, it, vi } from 'vitest'
import { composerCodexSpeedOptions } from '../components/chat/composer-fast-mode'
import type { ModelProviderModelProfileV1 } from '@shared/app-settings'
import type { ModelProviderModelGroup } from '@shared/kun-gui-api'
import {
  mergeChatGptSubscriptionSpeedCatalog,
  probeChatGptSubscriptionSpeedCatalog,
  readChatGptSubscriptionSpeedCatalogs,
  resetChatGptSubscriptionSpeedCatalogProbeForTests
} from './codex-subscription-speed-catalog'

const profile: ModelProviderModelProfileV1 = {
  inputModalities: ['text', 'image'],
  outputModalities: ['text'],
  supportsToolCalling: true,
  messageParts: ['text', 'image_url'],
  serviceTiers: ['priority']
}

function subscriptionGroup(): ModelProviderModelGroup {
  return {
    providerId: 'codex',
    presetSource: 'codex',
    label: 'ChatGPT 订阅',
    modelIds: ['gpt-5.6-sol'],
    modelProfiles: { 'gpt-5.6-sol': { ...profile } }
  }
}

describe('ChatGPT subscription Ultrafast catalog', () => {
  afterEach(() => {
    resetChatGptSubscriptionSpeedCatalogProbeForTests()
    vi.unstubAllGlobals()
  })

  it('discovers Persistent independently of Ultrafast and never borrows the mode from a sibling', () => {
    const reasoning: ModelProviderModelProfileV1['reasoning'] = {
      requestProtocol: 'openai-responses', supportedEfforts: ['low', 'persistent'],
      nativeEfforts: ['low', 'persistent'], defaultEffort: 'low'
    }
    const group = subscriptionGroup()
    group.modelProfiles = { 'gpt-5.6-sol': { ...profile, reasoning } }
    const [merged] = mergeChatGptSubscriptionSpeedCatalog([group], new Map([['codex', {
      source: 'provider', modelProfiles: { long: { reasoning }, fast: { serviceTiers: ['ultrafast'] } }
    }]]))
    expect(merged.modelProfiles?.long?.reasoning).toEqual(reasoning)
    expect(merged.modelProfiles?.fast?.reasoning).toBeUndefined()
  })

  it('adds only catalog models that advertise Ultrafast and leaves saved tiers alone', () => {
    const merged = mergeChatGptSubscriptionSpeedCatalog([subscriptionGroup(), {
      providerId: 'deepseek',
      label: 'DeepSeek',
      modelIds: ['deepseek-v4-pro']
    }], new Map([
      ['codex', {
        source: 'provider' as const,
        modelProfiles: {
          'gpt-5.6-sol': { serviceTiers: ['priority', 'ultrafast'] },
          'gpt-6-luna': { serviceTiers: ['priority'] },
          'gpt-6.2-sol': { serviceTiers: ['fast', 'ultrafast'] }
        }
      }]
    ]))

    expect(merged[0]?.modelIds).toEqual(['gpt-5.6-sol', 'gpt-6.2-sol'])
    expect(merged[0]?.modelProfiles?.['gpt-5.6-sol']?.serviceTiers).toEqual(['priority'])
    expect(merged[0]?.modelProfiles?.['gpt-6.2-sol']?.serviceTiers).toEqual(['priority', 'ultrafast'])
    expect(merged[1]?.modelIds).toEqual(['deepseek-v4-pro'])
    expect(composerCodexSpeedOptions(merged, 'gpt-6.2-sol', 'codex')?.map((option) => option.id))
      .toEqual(['standard', 'priority', 'ultrafast'])
    expect(composerCodexSpeedOptions(merged, 'gpt-5.6-sol', 'codex')?.map((option) => option.id))
      .toEqual(['standard', 'priority'])
  })

  it('probes each ChatGPT subscription once, and retries only when the request fails', async () => {
    const request = vi.fn(async (path: string) => {
      if (path.endsWith('/probe')) return { ok: true, body: '{}' }
      return {
        ok: true,
        body: JSON.stringify({
          cached: true,
          source: 'provider',
          modelProfiles: { 'gpt-6.2-sol': { serviceTiers: [{ id: 'ultrafast' }, { id: 'priority' }] } }
        })
      }
    })
    vi.stubGlobal('window', { kunGui: { runtimeRequest: request } })
    const groups = [subscriptionGroup()]

    const catalogs = await readChatGptSubscriptionSpeedCatalogs(groups)
    const merged = mergeChatGptSubscriptionSpeedCatalog(groups, catalogs)
    expect(merged[0]?.modelIds).toEqual(['gpt-5.6-sol', 'gpt-6.2-sol'])
    probeChatGptSubscriptionSpeedCatalog(groups)
    probeChatGptSubscriptionSpeedCatalog(groups)
    await vi.waitFor(() => expect(request.mock.calls.filter(([path]) => String(path).endsWith('/probe'))).toHaveLength(1))

    resetChatGptSubscriptionSpeedCatalogProbeForTests()
    request.mockRejectedValueOnce(new Error('runtime down'))
    probeChatGptSubscriptionSpeedCatalog(groups)
    await expect(request.mock.results.at(-1)?.value).rejects.toThrow('runtime down')
    probeChatGptSubscriptionSpeedCatalog(groups)
    expect(request.mock.calls.filter(([path]) => String(path).endsWith('/probe'))).toHaveLength(3)
  })

  it('discards the previous account catalog and probes again under the same provider id', async () => {
    const request = vi.fn(async (path: string) => ({ ok: true, body: path.endsWith('/probe') ? '{}' : JSON.stringify({
      cached: true, source: 'provider', identityChanged: true,
      modelProfiles: { 'old-account-model': { serviceTiers: ['ultrafast'] } }
    }) }))
    vi.stubGlobal('window', { kunGui: { runtimeRequest: request } })
    const groups = [subscriptionGroup()]
    probeChatGptSubscriptionSpeedCatalog(groups)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect((await readChatGptSubscriptionSpeedCatalogs(groups)).size).toBe(0)
    probeChatGptSubscriptionSpeedCatalog(groups)
    expect(request.mock.calls.filter(([path]) => path.endsWith('/probe'))).toHaveLength(2)
  })

  it('retries a non-successful HTTP response on the next refresh', async () => {
    const request = vi.fn().mockResolvedValueOnce({ ok: false, body: '' }).mockResolvedValue({ ok: true, body: '{}' })
    vi.stubGlobal('window', { kunGui: { runtimeRequest: request } })
    probeChatGptSubscriptionSpeedCatalog([subscriptionGroup()])
    await new Promise((resolve) => setTimeout(resolve, 0))
    probeChatGptSubscriptionSpeedCatalog([subscriptionGroup()])
    expect(request).toHaveBeenCalledTimes(2)
  })

  it('does not probe a native Codex harness group', () => {
    const request = vi.fn(async () => ({ ok: true, body: '{}' }))
    vi.stubGlobal('window', { kunGui: { runtimeRequest: request } })
    probeChatGptSubscriptionSpeedCatalog([{
      providerId: 'codex',
      nativeHarnessId: 'codex',
      label: 'Codex',
      modelIds: ['gpt-6.2-sol']
    }])
    expect(request).not.toHaveBeenCalled()
  })
})
