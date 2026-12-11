import type { ModelProviderModelProfileV1, ModelProviderProfileV1 } from '@shared/app-settings'
import { modelProviderModelProfile } from '@shared/app-settings-provider-core'
import type { ModelProviderModelGroup } from '@shared/kun-gui-api'

export const CODEX_FAST_SERVICE_TIER = 'priority' as const

/** Composer speed. `priority` is Codex Fast; `ultrafast` is Codex Ultrafast. */
export type ComposerSpeedTier = 'standard' | 'priority' | 'ultrafast'

export type ComposerSpeedOption = {
  id: ComposerSpeedTier
  /** Catalog display name, when the account payload includes one. */
  name?: string
  description?: string
}

/**
 * `hidden` keeps non-Codex composers unchanged, `supported` means the catalog
 * lists Fast or Ultrafast, `unsupported` means tiers were declared without
 * either, and `unknown` means this model never declared service tiers.
 */
export type ComposerFastModeState = 'hidden' | 'supported' | 'unknown' | 'unsupported'

type SpeedGroup = Pick<ModelProviderModelGroup,
  'providerId' | 'presetSource' | 'nativeHarnessId' | 'modelIds' | 'modelProfiles' | 'modelInfo'>

type ListedTier = { id: string; name?: string; description?: string }

export function modelProviderIsCodex(
  provider: Pick<ModelProviderProfileV1, 'id' | 'presetSource'> | undefined
): boolean {
  return Boolean(provider && isCodexProvider(provider.id, provider.presetSource?.presetId))
}

export function modelProviderSupportsCodexFastMode(
  provider: Pick<ModelProviderProfileV1, 'id' | 'presetSource' | 'modelProfiles'> | undefined,
  modelId: string
): boolean {
  const model = normalizeModelId(modelId)
  if (!provider || !model || !modelProviderIsCodex(provider)) return false
  return modelProviderProfileForModel(provider, model)?.serviceTiers
    ?.includes(CODEX_FAST_SERVICE_TIER) === true
}

export function composerFastModeState(
  groups: readonly SpeedGroup[],
  modelId: string,
  providerId: string
): ComposerFastModeState {
  const declared = declaredSpeedTiers(groups, modelId, providerId)
  if (declared === 'hidden' || declared === 'unknown') return declared
  return declared.some((tier) => tier.id === 'priority' || tier.id === 'ultrafast') ? 'supported' : 'unsupported'
}

export function composerSupportsCodexFastMode(
  groups: readonly SpeedGroup[],
  modelId: string,
  providerId: string
): boolean {
  const declared = declaredSpeedTiers(groups, modelId, providerId)
  return declared !== 'hidden' && declared !== 'unknown' && declared.some((tier) => tier.id === 'priority')
}

/**
 * `true` / `priority` request Fast. `ultrafast` is sent only when this model's
 * catalog lists it. Standard and an unknown catalog send nothing.
 */
export function serviceTierForComposerSelection(
  enabled: boolean | ComposerSpeedTier,
  groups: readonly SpeedGroup[],
  modelId: string,
  providerId: string
): 'priority' | 'ultrafast' | undefined {
  const requested = enabled === true || enabled === 'priority' ? 'priority'
    : enabled === 'ultrafast' ? 'ultrafast' : undefined
  if (!requested) return undefined
  const declared = declaredSpeedTiers(groups, modelId, providerId)
  if (declared === 'hidden' || declared === 'unknown') return undefined
  return declared.some((tier) => tier.id === requested) ? requested : undefined
}

/** Ultrafast is stored beside the Fast boolean; every other selection keeps that boolean. */
export function composerSpeedSelection(
  composerFastMode: boolean,
  storedSpeed: ComposerSpeedTier | undefined
): boolean | ComposerSpeedTier {
  return storedSpeed === 'ultrafast' ? 'ultrafast' : composerFastMode
}

/**
 * Model whose speed menu is shown. A Codex preview whose current composer
 * model is not in that catalog falls back to the catalog default, then the
 * first model, so the menu is visible while browsing.
 */
export function composerCodexSpeedTarget(
  groups: readonly SpeedGroup[],
  preferredModel: string,
  preferredProviderId: string
): { providerId: string; modelId: string } | undefined {
  const codex = groups.filter(groupIsCodex)
  if (!codex.length) return undefined
  const wanted = normalizeModelId(preferredModel)
  const provider = preferredProviderId.trim()
  const preferred = provider
    ? codex.find((group) => group.providerId === provider)
    : codex.find((group) => group.modelIds.some((id) => normalizeModelId(id) === wanted))
  const group = preferred
    ?? codex.find((entry) => entry.modelIds.some((id) => normalizeModelId(id) === wanted))
    ?? codex[0]
  if (!group) return undefined
  const listed = group.modelIds.find((id) => normalizeModelId(id) === wanted)
  const fallback = Object.values(group.modelInfo ?? {}).find((info) => info.isDefault)?.id
  const fallbackListed = fallback && group.modelIds.some((id) => normalizeModelId(id) === normalizeModelId(fallback))
    ? fallback : undefined
  const modelId = listed ?? fallbackListed ?? group.modelIds[0]
  if (!modelId) return undefined
  return { providerId: group.providerId, modelId }
}

/**
 * Standard / Fast / Ultrafast for one Codex model. Undefined when the model
 * is not Codex, never declared tiers, or declared none of these speeds.
 * Ultrafast is included only when this model's catalog lists that id.
 */
export function composerCodexSpeedOptions(
  groups: readonly SpeedGroup[],
  modelId: string,
  providerId: string
): ComposerSpeedOption[] | undefined {
  const declared = declaredSpeedTiers(groups, modelId, providerId)
  if (declared === 'hidden' || declared === 'unknown') return undefined
  const priority = declared.find((tier) => tier.id === 'priority')
  const ultrafast = declared.find((tier) => tier.id === 'ultrafast')
  if (!priority && !ultrafast) return undefined
  return [{ id: 'standard' }, ...(priority ? [priority] : []), ...(ultrafast ? [ultrafast] : [])]
}

function declaredSpeedTiers(
  groups: readonly SpeedGroup[],
  modelId: string,
  providerId: string
): ComposerSpeedOption[] | 'hidden' | 'unknown' {
  const provider = providerId.trim()
  const model = normalizeModelId(modelId)
  if (!provider || !model) return 'hidden'
  const group = groups.find((candidate) => candidate.providerId === provider)
  if (!group || !groupIsCodex(group)) return 'hidden'
  const info = modelInfoFor(group, model)
  // An array, including an empty one, is the account's answer. A missing
  // field is unknown and must not invent Fast or Ultrafast.
  if (info && Array.isArray(info.serviceTiers)) return speedOptionsFromListed(info.serviceTiers)
  const profile = composerModelProfile(group, model)
  if (profile && Array.isArray(profile.serviceTiers)) return speedOptionsFromListed(profile.serviceTiers.map((id) => ({ id })))
  return 'unknown'
}

function speedOptionsFromListed(tiers: readonly ListedTier[]): ComposerSpeedOption[] {
  const out: ComposerSpeedOption[] = []
  for (const tier of tiers) {
    const id = canonicalSpeedTier(tier.id)
    if ((id !== 'priority' && id !== 'ultrafast') || out.some((item) => item.id === id)) continue
    const name = tier.name?.trim()
    const description = tier.description?.trim()
    out.push({ id, ...(name ? { name } : {}), ...(description ? { description } : {}) })
  }
  return out
}

function canonicalSpeedTier(id: string): 'priority' | 'flex' | 'ultrafast' | undefined {
  const value = id.trim()
  if (value === 'fast' || value === 'priority') return 'priority'
  if (value === 'ultrafast') return 'ultrafast'
  if (value === 'flex') return 'flex'
  return undefined
}

function groupIsCodex(group: SpeedGroup): boolean {
  return group.nativeHarnessId === 'codex' || isCodexProvider(group.providerId, group.presetSource?.trim().toLowerCase())
}

function isCodexProvider(providerId: string, presetSource: string | undefined): boolean {
  return presetSource === 'codex' || (presetSource === undefined && providerId.trim().toLowerCase() === 'codex')
}

function normalizeModelId(modelId: string): string {
  return modelId.trim().toLowerCase()
}

function modelProviderProfileForModel(
  provider: Pick<ModelProviderProfileV1, 'modelProfiles'>,
  model: string
): ModelProviderModelProfileV1 | undefined {
  return modelProviderModelProfile(provider, model) ?? Object.values(provider.modelProfiles)
    .find((candidate) => candidate.aliases?.some((alias) => normalizeModelId(alias) === model))
}

function modelInfoFor(group: SpeedGroup, model: string): NonNullable<SpeedGroup['modelInfo']>[string] | undefined {
  return Object.entries(group.modelInfo ?? {}).find(([id, info]) =>
    normalizeModelId(id) === model || normalizeModelId(info.id) === model
  )?.[1]
}

function composerModelProfile(
  group: SpeedGroup,
  model: string
): ModelProviderModelProfileV1 | undefined {
  return Object.entries(group.modelProfiles ?? {}).find(([candidate, value]) =>
    normalizeModelId(candidate) === model ||
    value.aliases?.some((alias) => normalizeModelId(alias) === model)
  )?.[1]
}
