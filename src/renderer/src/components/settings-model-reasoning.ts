import { GENERIC_MODEL_REASONING_EFFORTS, type ModelProviderProfileV1, type ModelReasoningEffort } from '@shared/app-settings-types-provider'
import { modelProviderModelProfile } from '@shared/app-settings-provider-core'
import { modelProviderIsCodex } from './chat/composer-fast-mode'

export function reasoningEffortsForModel(provider: ModelProviderProfileV1 | undefined, model: string): ModelReasoningEffort[] {
  const profile = provider && modelProviderModelProfile(provider, model)
  const levels = profile?.reasoning?.supportedEfforts
  return levels?.length ? levels.filter((level) => level !== 'persistent' ||
    (profile?.supportsReasoning !== false && modelProviderIsCodex(provider))) : [...GENERIC_MODEL_REASONING_EFFORTS]
}

export function compatibleReasoningEffort(provider: ModelProviderProfileV1 | undefined, model: string,
  current: ModelReasoningEffort | undefined): ModelReasoningEffort | undefined {
  if (!current) return undefined
  const levels = reasoningEffortsForModel(provider, model)
  if (levels.includes(current)) return current
  const fallback = provider && modelProviderModelProfile(provider, model)?.reasoning?.defaultEffort
  return fallback && levels.includes(fallback) ? fallback : undefined
}
