import {
  DEFAULT_DEEPSEEK_BASE_URL,
  CUSTOM_IMAGE_GENERATION_PROVIDER_ID,
  type AppSettingsV1,
  type KunImageGenerationSettingsV1,
  type KunRuntimeSettingsV1,
  type ModelProviderImageCapabilityV1,
  type ModelProviderProfileV1
} from './app-settings-types'
import { getKunRuntimeSettings } from './app-settings-kun'
import { normalizeDeepseekBaseUrl } from './app-settings-normalizers'
import { resolveModelProviderPresetSource } from './model-provider-presets'

import {
  normalizeImageGenerationProtocol,
  normalizeModelProviderId
} from './app-settings-provider-capabilities'
import {
  getModelProviderProfile,
  getModelProviderSettings,
  modelProviderModelProfilesForProvider
} from './app-settings-provider-core'
import {
  resolveKunMusicGenerationSettings,
  resolveKunSpeechToTextSettings,
  resolveKunTextToSpeechSettings,
  resolveKunVideoGenerationSettings,
  resolveProviderCapabilityBaseUrl
} from './app-settings-provider-media'
import {
  defaultModelRequestRetrySettings
} from './app-settings-provider-profiles'

export function resolveKunMemoryEnabled(settings: AppSettingsV1): boolean {
  const runtime = getKunRuntimeSettings(settings)
  return runtime.memoryEnabled ?? false
}

export function resolveKunMemoryDistillationEnabled(settings: AppSettingsV1): boolean {
  const runtime = getKunRuntimeSettings(settings)
  return runtime.memoryDistillationEnabled ?? false
}

export function resolveKunMemoryDirectivesEnabled(settings: AppSettingsV1): boolean {
  const runtime = getKunRuntimeSettings(settings)
  return runtime.memoryDirectivesEnabled ?? true
}

export function resolveProviderCapabilityModel(configuredModel: string, providerModels: readonly string[]): string {
  const model = configuredModel.trim()
  if (!model) return providerModels[0] ?? ''
  if (providerModels.length === 0) return model
  return providerModels.some((providerModel) => providerModel.trim().toLowerCase() === model.toLowerCase())
    ? model
    : providerModels[0] ?? model
}

export function resolveImageProviderCapabilityModel(
  configuredModel: string,
  image: ModelProviderImageCapabilityV1
): string {
  const fallback =
    image.protocol === 'codex-responses-image' && image.models.includes('gpt-image-2')
      ? 'gpt-image-2'
      : image.models[0] ?? ''
  const model = configuredModel.trim()
  if (!model) return fallback
  if (image.models.length === 0) return model
  return image.models.some((providerModel) => providerModel.trim().toLowerCase() === model.toLowerCase())
    ? model
    : fallback || model
}

export function tokenPlanPresetForProvider(
  provider: Pick<ModelProviderProfileV1, 'id' | 'presetSource'>
) {
  const source = resolveModelProviderPresetSource(provider)
  return source?.mode === 'token-plan' ? source.preset : null
}

export function sameModelIds(a: readonly string[], b: readonly string[]): boolean {
  const left = a.map((model) => model.trim().toLowerCase()).filter(Boolean).sort()
  const right = b.map((model) => model.trim().toLowerCase()).filter(Boolean).sort()
  return left.length === right.length && left.every((model, index) => model === right[index])
}

export function canonicalBaseUrl(value: string): string {
  return value.trim().replace(/\/+$/, '')
}

export function resolveKunImageGenerationSettings(settings: AppSettingsV1): KunImageGenerationSettingsV1 {
  const runtime = getKunRuntimeSettings(settings)
  const imageGeneration = runtime.imageGeneration
  const providerId = normalizeModelProviderId(imageGeneration.providerId)
  if (!providerId || providerId === CUSTOM_IMAGE_GENERATION_PROVIDER_ID) {
    return normalizeResolvedImageDefaults({
      ...imageGeneration,
      providerId,
      protocol: normalizeImageGenerationProtocol(imageGeneration.protocol)
    })
  }
  const provider = getModelProviderSettings(settings).providers.find((item) => item.id === providerId)
  const image = provider?.image
  if (!provider || !image) {
    return {
      ...imageGeneration,
      providerId: '',
      apiKey: '',
      protocol: normalizeImageGenerationProtocol(imageGeneration.protocol)
    }
  }
  return normalizeResolvedImageDefaults({
    ...imageGeneration,
    providerId: provider.id,
    protocol: image.protocol,
    baseUrl: resolveProviderCapabilityBaseUrl(provider, image, 'image'),
    apiKey: provider.apiKey.trim(),
    model: resolveImageProviderCapabilityModel(imageGeneration.model, image)
  })
}

export function normalizeResolvedImageDefaults(
  value: KunImageGenerationSettingsV1
): KunImageGenerationSettingsV1 {
  if (value.protocol === 'volcengine-ark-image') {
    return {
      ...value,
      defaultResolution: value.defaultResolution === '3K' || value.defaultResolution === '4K'
        ? value.defaultResolution
        : '2K'
    }
  }
  return value.defaultResolution === '3K' || value.defaultResolution === '4K'
    ? { ...value, defaultResolution: '1K' }
    : value
}

export function resolveKunRuntimeSettings(settings: AppSettingsV1): KunRuntimeSettingsV1 {
  const runtime = getKunRuntimeSettings(settings)
  const provider = getModelProviderProfile(settings, runtime.providerId)
  const providerId = normalizeModelProviderId(runtime.providerId)
  const runtimeApiKey = runtime.apiKey?.trim() ?? ''
  const runtimeBaseUrl = runtime.baseUrl?.trim() ?? ''
  const providerBaseUrl = provider.baseUrl.trim() || DEFAULT_DEEPSEEK_BASE_URL
  const useProviderCredentials = Boolean(providerId)

  return {
    ...runtime,
    apiKey: useProviderCredentials
      ? provider.apiKey.trim() || runtimeApiKey
      : runtimeApiKey || provider.apiKey.trim(),
    baseUrl:
      !useProviderCredentials && runtimeBaseUrl && runtimeBaseUrl !== DEFAULT_DEEPSEEK_BASE_URL
        ? normalizeDeepseekBaseUrl(runtimeBaseUrl)
        : normalizeDeepseekBaseUrl(providerBaseUrl),
    endpointFormat: provider.endpointFormat,
    retry: provider.retry ?? defaultModelRequestRetrySettings(),
    imageGeneration: resolveKunImageGenerationSettings(settings),
    speechToText: resolveKunSpeechToTextSettings(settings),
    textToSpeech: resolveKunTextToSpeechSettings(settings),
    musicGeneration: resolveKunMusicGenerationSettings(settings),
    videoGeneration: resolveKunVideoGenerationSettings(settings),
    modelProfiles: modelProviderModelProfilesForProvider(settings, provider.id),
    memoryEnabled: resolveKunMemoryEnabled(settings),
    memoryDistillationEnabled: resolveKunMemoryDistillationEnabled(settings),
    memoryDirectivesEnabled: resolveKunMemoryDirectivesEnabled(settings),
    memoryRelationContextEnabled: getKunRuntimeSettings(settings).memoryRelationContextEnabled === true
  }
}
