import { describe, expect, it, vi } from 'vitest'
import { settingsPatchSchema } from '../../../main/ipc/app-ipc-schemas/settings'
import { ProviderConfigurationDeleteGuard } from '../../../main/ipc/provider-configuration-delete-guard'
import { validateRuntimeSettingsForApply } from '../../../main/main-runtime-settings-validate'
import { applySettingsPatchToSnapshot, defaultSettings } from '../../../main/settings-store-foundation'
import { providerUnlinkPatch } from './provider-deletion'
import { coerceRendererSettings, diffSettingsPatch, mergeSettings } from './settings-utils'
import { listModelProviderReferences, type AppSettingsPatch } from '@shared/app-settings'
import { scanProviderReferences } from '../../../../kun/src/services/provider-configuration-references'

describe('provider deletion across settings persistence and the Main guard', () => {
  it.each([true, false])('clears stored video references even when enabled=%s, before sending DELETE', async (enabled) => {
    const id = 'video-provider'
    const base = defaultSettings()
    const settings = applySettingsPatchToSnapshot(base, {
      provider: { providers: [...base.provider.providers, { ...base.provider.providers[0], id, name: 'Video' }] },
      agents: { kun: {
        videoGeneration: { enabled, providerId: id, model: 'video-1', timeoutMs: 240_000 },
        musicGeneration: { enabled: true, providerId: 'other', model: 'music-1' },
        planProviderId: id, planModel: 'planner', planAccountId: 'account-1',
        titleProviderId: id, titleModel: 'title', titleAccountId: 'account-2',
        lab: { kundive: { enabled: false, providerId: id, model: 'research', accountId: 'account-3' } }
      } },
      design: { providerId: id, model: 'design' }
    })
    const guard = new ProviderConfigurationDeleteGuard()
    const request = { method: 'DELETE', path: `/v1/model-connections/${id}?expected_revision=1` }
    const send = vi.fn(async () => ({ ok: true, status: 200, body: '{}' }))
    await expect(guard.run(request, async () => settings, send)).rejects.toThrow('video')
    expect(send).not.toHaveBeenCalled()

    const form = coerceRendererSettings(settings)
    const next = mergeSettings(form, providerUnlinkPatch(form, id))
    const patch = settingsPatchSchema.parse(diffSettingsPatch(form, next)) as AppSettingsPatch
    const saved = applySettingsPatchToSnapshot(settings, patch)
    expect(validateRuntimeSettingsForApply(saved)).toBeNull()
    expect(saved.agents.kun.videoGeneration).toMatchObject({ enabled: false, providerId: '', model: '', timeoutMs: 240_000 })
    expect(saved.agents.kun.musicGeneration).toEqual(settings.agents.kun.musicGeneration)
    expect(saved.agents.kun.planAccountId).toBeUndefined()
    expect(saved.agents.kun.titleAccountId).toBeUndefined()
    expect(saved.provider.providers.map((p) => p.id)).toContain(id)
    expect(listModelProviderReferences(saved, id)).toEqual([])
    expect(scanProviderReferences({ kun: saved.agents.kun, write: saved.write, design: saved.design }, new Set([id]))).toEqual([])
    await guard.run(request, async () => saved, send)
    expect(send).toHaveBeenCalledOnce()
  })
})
