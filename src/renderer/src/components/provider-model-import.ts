import { providerPresetScopeMatches } from '@kun/provider-catalog'
import { migrateModelMetadata, withModelObservation } from '../../../../kun/src/services/model-metadata-resolver.js'
import { metadataEvidence } from '../../../../kun/src/contracts/model-metadata-evidence.js'
import type {
  ModelProviderModelProfileV1,
  ModelProviderProfileV1
} from '@shared/app-settings'
import {
  CURSOR_SDK_ADAPTIVE_REASONING,
  DEFAULT_DEEPSEEK_BASE_URL,
  DEFAULT_MODEL_PROVIDER_ID
} from '@shared/app-settings'
import type {
  ModelsDevCatalogModel,
  ModelsDevCatalogResult,
  ProviderModelCatalogSource
} from '@shared/kun-gui-api'
import {
  PROVIDER_MODEL_KINDS,
  classifyProviderModelIds,
  providerModelListEntries,
  type ProviderModelIdGroups,
  type ProviderModelKind
} from './provider-model-editor'
import {
  presetImageCapability,
  presetMusicCapability,
  presetSpeechCapability,
  presetTextToSpeechCapability,
  presetVideoCapability
} from './settings-section-providers-profile'

export type ProviderModelImportEntry = {
  modelId: string
  kind: ProviderModelKind
  sources: ProviderModelCatalogSource[]
  catalog?: ModelsDevCatalogModel
  alreadyExists: boolean
}

export type ProviderModelImportResult = ProviderModelIdGroups & {
  catalogModels: ModelsDevCatalogModel[]
}

export function providerModelImportEntryKey(
  kind: ProviderModelKind,
  modelId: string
): string {
  return `${kind}\u0001${modelId}`
}

export function buildProviderModelImportEntries(
  provider: ModelProviderProfileV1,
  providerModelIds: readonly string[],
  catalogResult: ModelsDevCatalogResult
): ProviderModelImportEntry[] {
  const catalogModels = catalogResult.status === 'ok' ? catalogResult.models : []
  const findCatalog = indexCatalogModels(catalogModels, catalogResult.status === 'ok' ? catalogResult.providerKey : undefined)
  const rows = new Map<string, {
    modelId: string
    sources: ProviderModelCatalogSource[]
    catalog?: ModelsDevCatalogModel
  }>()

  const candidateModelIds = [...providerModelIds]
  if (candidateModelIds.length > 0 && providerPresetScopeMatches({
    id: provider.id,
    presetSource: provider.presetSource?.presetId,
    presetMode: provider.presetSource?.mode,
    baseUrl: provider.baseUrl.trim() || (provider.id === DEFAULT_MODEL_PROVIDER_ID ? DEFAULT_DEEPSEEK_BASE_URL : ''),
    endpointFormat: provider.endpointFormat,
    endpoints: provider.endpoints,
    kind: provider.kind
  })) {
    const presetCapabilities = [
      presetImageCapability(provider),
      presetSpeechCapability(provider),
      presetTextToSpeechCapability(provider),
      presetMusicCapability(provider),
      presetVideoCapability(provider)
    ]
    for (const capability of presetCapabilities) {
      for (const modelId of capability?.models ?? []) {
        candidateModelIds.push(modelId)
      }
    }
  }

  for (const rawId of candidateModelIds) {
    const modelId = rawId.trim()
    const key = modelKey(modelId)
    if (!key || rows.has(key)) continue
    const matchedCatalog = findCatalog(modelId)
    const catalog = matchedCatalog && !matchedCatalog.providerKey && catalogResult.status === 'ok' && catalogResult.providerKey === 'google'
      ? { ...matchedCatalog, providerKey: 'google' }
      : matchedCatalog
    rows.set(key, {
      modelId,
      sources: catalog ? ['provider-api', 'models-dev'] : ['provider-api'],
      ...(catalog ? { catalog } : {})
    })
  }

  const configuredIds = new Set(providerModelListEntries(provider).map((entry) => modelKey(entry.modelId)))
  if (catalogResult.status === 'ok' && catalogResult.matchMode === 'catalog') {
    for (const catalog of catalogModels) {
      const key = modelKey(catalog.id)
      if (!key || rows.has(key) || !configuredIds.has(key)) continue
      rows.set(key, {
        modelId: catalog.id.trim(),
        sources: ['models-dev'],
        catalog
      })
    }
  }

  const existing = existingKeysFor(provider)
  return [...rows.values()].map((row) => {
    const kind = classifyImportModel(provider, row.modelId, row.catalog)
    return {
      ...row,
      kind,
      alreadyExists: existing.has(providerModelImportEntryKey(kind, modelKey(row.modelId)))
    }
  })
}

export function defaultSelectedProviderModelImportKeys(
  entries: readonly ProviderModelImportEntry[],
  includeExisting = false
): Set<string> {
  const selected = new Set<string>()
  for (const entry of entries) {
    if ((includeExisting || !entry.alreadyExists) && entry.sources.includes('provider-api')) {
      selected.add(providerModelImportEntryKey(entry.kind, entry.modelId))
    }
  }
  return selected
}

export function providerModelImportEntryCanEnrich(
  provider: Pick<ModelProviderProfileV1, 'modelProfiles'>,
  entry: ProviderModelImportEntry
): boolean {
  if (!entry.alreadyExists || entry.kind !== 'chat' || !entry.catalog) return false
  const normalizedId = modelKey(entry.modelId)
  const existingKey = Object.keys(provider.modelProfiles)
    .find((key) => modelKey(key) === normalizedId)
  if (!existingKey) return true
  const existing = provider.modelProfiles[existingKey]
  return (
    (entry.catalog.contextWindowTokens !== undefined &&
      existing.contextWindowTokens !== entry.catalog.contextWindowTokens) ||
    (entry.catalog.maxOutputTokens !== undefined &&
      existing.maxOutputTokens !== entry.catalog.maxOutputTokens) ||
    (entry.catalog.pricing !== undefined &&
      JSON.stringify(existing.pricing) !== JSON.stringify(entry.catalog.pricing))
  )
}

export function providerModelImportResult(
  entries: readonly ProviderModelImportEntry[],
  selected: ReadonlySet<string>
): ProviderModelImportResult {
  const result: ProviderModelImportResult = {
    chat: [],
    image: [],
    speech: [],
    tts: [],
    music: [],
    video: [],
    catalogModels: []
  }
  const catalogKeys = new Set<string>()
  for (const entry of entries) {
    const isSelected = selected.has(providerModelImportEntryKey(entry.kind, entry.modelId))
    if (isSelected) result[entry.kind].push(entry.modelId)
    if ((isSelected || entry.alreadyExists) && entry.catalog && !catalogKeys.has(modelKey(entry.catalog.id))) {
      catalogKeys.add(modelKey(entry.catalog.id))
      result.catalogModels.push(entry.catalog)
    }
  }
  return result
}

export function mergeProviderModelIdsCaseInsensitive(
  primary: readonly string[],
  secondary: readonly string[]
): string[] {
  const seen = new Set<string>()
  const merged: string[] = []
  for (const rawId of [...primary, ...secondary]) {
    const modelId = rawId.trim()
    const key = modelKey(modelId)
    if (!key || seen.has(key)) continue
    seen.add(key)
    merged.push(modelId)
  }
  return merged
}

export function enrichProviderModelProfiles(
  provider: Pick<ModelProviderProfileV1, 'modelProfiles'>,
  selectedChatModelIds: readonly string[],
  catalogModels: readonly ModelsDevCatalogModel[],
  discoveredAliases: Readonly<Record<string, readonly string[]>> = {}
): Record<string, ModelProviderModelProfileV1> {
  const findCatalog = indexCatalogModels(catalogModels)
  const aliasesById = new Map(
    Object.entries(discoveredAliases)
      .map(([modelId, aliases]) => [modelKey(modelId), normalizeAliases(aliases)] as const)
      .filter(([modelId]) => Boolean(modelId))
  )
  const profileKeyById = new Map(
    Object.keys(provider.modelProfiles).map((key) => [modelKey(key), key] as const)
  )
  let next = provider.modelProfiles

  for (const rawModelId of selectedChatModelIds) {
    const normalizedId = modelKey(rawModelId)
    const catalog = findCatalog(rawModelId)
    const aliases = aliasesById.get(normalizedId) ?? []
    if (!catalog && aliases.length === 0) continue
    const existingKey = profileKeyById.get(normalizedId)
    if (!existingKey) {
      if (!catalog) continue
      if (next === provider.modelProfiles) next = { ...provider.modelProfiles }
      const key = normalizedId
      next[key] = {
        ...mergeCatalogModelProfile({ inputModalities: ['text'], outputModalities: ['text'],
          supportsToolCalling: true, messageParts: ['text'], evidence: metadataEvidence({}, 'adapter') }, catalog),
        ...(aliases.length ? { aliases } : {})
      }
      profileKeyById.set(normalizedId, key)
      continue
    }

    const existing = next[existingKey]
    const mergedAliases = normalizeAliases([...(existing.aliases ?? []), ...aliases])
    let updated = catalog ? mergeCatalogModelProfile(existing, catalog) : existing
    if (mergedAliases.length !== (existing.aliases?.length ?? 0)) {
      updated = { ...updated, aliases: mergedAliases }
    }
    if (JSON.stringify(updated) === JSON.stringify(existing)) continue
    if (next === provider.modelProfiles) next = { ...provider.modelProfiles }
    next[existingKey] = updated
  }

  return next
}

export function enrichCursorProviderModelProfiles(
  provider: Pick<ModelProviderProfileV1, 'modelProfiles'>,
  selectedChatModelIds: readonly string[],
  catalogModels: readonly ModelsDevCatalogModel[],
  discoveredAliases: Readonly<Record<string, readonly string[]>> = {}
): Record<string, ModelProviderModelProfileV1> {
  const enriched = enrichProviderModelProfiles(
    provider,
    selectedChatModelIds,
    catalogModels,
    discoveredAliases
  )
  const profileKeyById = new Map(
    Object.keys(enriched).map((key) => [modelKey(key), key] as const)
  )
  let next = enriched

  for (const rawModelId of selectedChatModelIds) {
    const normalizedId = modelKey(rawModelId)
    if (!normalizedId) continue
    const existingKey = profileKeyById.get(normalizedId)
    const existing = existingKey ? next[existingKey] : undefined
    if (existing?.reasoning) continue
    if (next === enriched) next = { ...enriched }
    const key = existingKey ?? normalizedId
    next[key] = existing
      ? {
          ...existing,
          reasoning: { ...CURSOR_SDK_ADAPTIVE_REASONING }
        }
      : {
          inputModalities: ['text'],
          outputModalities: ['text'],
          supportsToolCalling: true,
          messageParts: ['text'],
          reasoning: { ...CURSOR_SDK_ADAPTIVE_REASONING }
        }
    profileKeyById.set(normalizedId, key)
  }

  return next
}

function normalizeAliases(values: readonly string[] | undefined): string[] {
  const seen = new Set<string>()
  const aliases: string[] = []
  for (const raw of values ?? []) {
    const alias = raw.trim()
    const key = modelKey(alias)
    if (!key || seen.has(key)) continue
    seen.add(key)
    aliases.push(alias)
  }
  return aliases
}

export function modelProfileFromCatalog(
  catalog: ModelsDevCatalogModel
): ModelProviderModelProfileV1 {
  const supportsImageInput = catalog.inputModalities.includes('image')
  const supportsImageOutput = catalog.outputModalities.includes('image')
  return {
    ...(catalog.contextWindowTokens
      ? { contextWindowTokens: catalog.contextWindowTokens }
      : {}),
    ...(catalog.maxInputTokens ? { maxInputTokens: catalog.maxInputTokens } : {}),
    ...(typeof catalog.reasoning === 'boolean' ? { supportsReasoning: catalog.reasoning } : {}),
    ...(catalog.maxOutputTokens
      ? { maxOutputTokens: catalog.maxOutputTokens }
      : {}),
    inputModalities: supportsImageInput ? ['text', 'image'] : ['text'],
    outputModalities: supportsImageOutput ? ['text', 'image'] : ['text'],
    supportsToolCalling: catalog.toolCalling ?? true,
    ...(typeof catalog.parallelTools === 'boolean' ? { parallelTools: catalog.parallelTools } : {}),
    ...(typeof catalog.streaming === 'boolean' ? { streaming: catalog.streaming } : {}),
    ...(typeof catalog.structuredOutput === 'boolean' ? { structuredOutput: catalog.structuredOutput } : {}),
    evidence: metadataEvidence({ ...catalog, supportsToolCalling: catalog.toolCalling,
      supportsReasoning: catalog.reasoning,
      reasoning: catalog.reasoning === true ? catalogReasoningProfile(catalog) : undefined,
      inputModalities: catalog.inputModalities.length ? catalog.inputModalities : undefined,
      outputModalities: catalog.outputModalities.length ? catalog.outputModalities : undefined,
      messageParts: catalog.inputModalities.length ? ['text'] : undefined }, 'catalog', catalog.observedAt ?? new Date().toISOString()),
    messageParts: supportsImageInput ? ['text', 'image_url'] : ['text'],
    ...(catalog.reasoning === true ? { reasoning: catalogReasoningProfile(catalog) } : {}),
    ...(catalog.pricing ? { pricing: { ...catalog.pricing } } : {})
  }
}

function mergeCatalogModelProfile(
  existing: ModelProviderModelProfileV1,
  catalog: ModelsDevCatalogModel
): ModelProviderModelProfileV1 {
  const values = modelProfileFromCatalog(catalog)
  // The resolver keeps inferred matches as suggestions and preserves user limits.
  const match = catalog.matchSpecificity === 'exact' ? 'exact' : 'family'
  const migrated = migrateModelMetadata(existing)
  migrated.metadata.observations = migrated.metadata.observations.filter((row) => row.id !== 'legacy-catalog')
  return withModelObservation(migrated, {
    id: `models.dev:${catalog.id}`,
    source: 'catalog',
    values,
    evidence: values.evidence,
    match,
    observedAt: catalog.observedAt ?? new Date().toISOString()
  })
}

function catalogReasoningProfile(catalog: ModelsDevCatalogModel): NonNullable<ModelProviderModelProfileV1['reasoning']> {
  return {
    ...(catalog.reasoningOptions?.supportedEfforts.length ? { nativeEfforts: [...catalog.reasoningOptions.supportedEfforts] } : {}),
    ...(catalog.reasoningOptions?.defaultEffort ? { nativeDefaultEffort: catalog.reasoningOptions.defaultEffort } : {}),
    supportedEfforts: ['auto'],
    defaultEffort: 'auto',
    requestProtocol: 'none'
  }
}

function classifyImportModel(
  provider: ModelProviderProfileV1,
  modelId: string,
  catalog?: ModelsDevCatalogModel
): ProviderModelKind {
  const catalogKind = catalogModelKind(provider, modelId, catalog)
  if (catalogKind) return catalogKind

  const existingKind = providerModelListEntries(provider)
    .find((entry) => modelKey(entry.modelId) === modelKey(modelId))?.kind
  if (existingKind) return existingKind

  return heuristicModelKind(provider, modelId) ?? 'chat'
}

function catalogModelKind(
  provider: ModelProviderProfileV1,
  modelId: string,
  catalog?: ModelsDevCatalogModel
): ProviderModelKind | undefined {
  if (!catalog) return undefined
  if (catalog.outputModalities.includes('video')) return 'video'
  if (catalog.outputModalities.includes('image')) return 'image'
  if (catalog.outputModalities.includes('audio')) {
    const heuristic = heuristicModelKind(provider, modelId)
    return heuristic === 'music' ? 'music' : 'tts'
  }
  // Catalog modalities are capabilities, not endpoint roles. A model that accepts
  // and returns text remains chat-capable even when it also accepts audio input.
  if (
    catalog.inputModalities.includes('text') &&
    catalog.outputModalities.includes('text')
  ) return 'chat'
  if (
    catalog.inputModalities.includes('audio') &&
    catalog.outputModalities.includes('text')
  ) return 'speech'
  return undefined
}

function heuristicModelKind(
  provider: ModelProviderProfileV1,
  modelId: string
): ProviderModelKind | undefined {
  const groups = classifyProviderModelIds(provider, [modelId])
  return PROVIDER_MODEL_KINDS.find((kind) => groups[kind].length > 0)
}

function existingKeysFor(provider: ModelProviderProfileV1): Set<string> {
  const existing = new Set<string>()
  for (const { kind, modelId } of providerModelListEntries(provider)) {
    existing.add(providerModelImportEntryKey(kind, modelKey(modelId)))
  }
  return existing
}

function indexCatalogModels(
  catalogModels: readonly ModelsDevCatalogModel[],
  fallbackProviderKey?: string
): (modelId: string) => ModelsDevCatalogModel | undefined {
  const byId = new Map<string, ModelsDevCatalogModel>()
  const googleById = new Map<string, ModelsDevCatalogModel>()
  for (const model of catalogModels) {
    const key = modelKey(model.id)
    if (!key) continue
    byId.set(key, model)
    if ((model.providerKey ?? fallbackProviderKey) === 'google') {
      googleById.set(key, model)
    }
  }
  return (modelId: string) => {
    const key = modelKey(modelId)
    if (!key) return undefined
    const direct = byId.get(key)
    if (direct) return direct
    // Google's OpenAI-compatible /models endpoint returns `models/<id>`, while models.dev keys `google` by `<id>`.
    return key.startsWith('models/') ? googleById.get(key.slice('models/'.length)) : undefined
  }
}

function modelKey(modelId: string): string {
  return modelId.trim().toLowerCase()
}
