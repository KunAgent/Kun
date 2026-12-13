import type { ModelProviderModelGroup } from '@shared/model-provider-model-group'
import type { NormalizedThread } from '../../agent/types'
import { resolveProviderIconKey, type ProviderBrandIconKey } from '../provider-icon'
import { providerQualifiedModel, providerSectionIconPreset } from './composer-provider-model-sections'

// A gateway can host many families. Prefer the actual model's mark to the
// gateway's, and only match a family at the start of a model id or name.
const families: ReadonlyArray<[RegExp, ProviderBrandIconKey]> = [
  [/^(?:gpt|chatgpt|openai|o\d+|codex)\b/, 'openai'],
  [/^(?:claude|sonnet|opus|haiku)\b/, 'claude'],
  [/^deepseek\b/, 'deepseek'],
  [/^gemini\b/, 'gemini'],
  [/^grok\b/, 'grok'],
  [/^kimi\b/, 'kimi'],
  [/^qwen\d*\b/, 'alibaba'],
  [/^glm\b/, 'zhipu'],
  [/^(?:mistral|codestral|mixtral)\b/, 'mistral'],
  [/^minimax\b/, 'minimax'],
  [/^doubao\b/, 'doubao'],
  [/^mimo\b/, 'mimo'],
  [/^step\b/, 'stepfun']
]

export function turnModelIcon(
  model: string,
  thread: Pick<NormalizedThread, 'model' | 'providerId'> | undefined,
  groups: readonly ModelProviderModelGroup[]
): ProviderBrandIconKey | undefined {
  const id = model.trim().toLowerCase()
  if (!id || id === 'auto') return undefined
  const qualified = providerQualifiedModel(id)
  const name = (qualified?.model ?? id).replaceAll('_', '-')
  const family = families.find(([pattern]) => pattern.test(name))
  if (family) return family[1]
  if (qualified) {
    const presetId = providerSectionIconPreset(qualified.key)
    if (presetId) return resolveProviderIconKey({ presetId, providerId: qualified.key })
  }

  // A different turn or a newly selected composer model must not supply the
  // provider for this request. Don't guess between duplicate catalog entries.
  const provider = thread?.model.trim().toLowerCase() === id ? thread.providerId : undefined
  const matches = provider
    ? groups.filter((group) => group.providerId === provider)
    : groups.filter((group) => group.modelIds.some((value) => value.toLowerCase() === id))
  const group = matches.length === 1 ? matches[0] : undefined
  const key = resolveProviderIconKey({ providerId: provider || group?.providerId, presetId: group?.presetSource })
  return key === 'kun' ? undefined : key
}
