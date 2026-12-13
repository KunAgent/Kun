import type { ModelServiceTier } from '@shared/app-settings'
import type { ModelProviderModelProfileV1 } from '@shared/app-settings'
import type { ModelProviderModelGroup } from '@shared/kun-gui-api'

const SERVICE_TIERS = new Set<ModelServiceTier>(['priority', 'flex', 'ultrafast'])
const probedProviderIds = new Set<string>()
const probingProviderIds = new Set<string>()

type SpeedCatalog = {
  source?: string
  identityChanged?: boolean
  modelProfiles?: Record<string, { serviceTiers?: unknown; reasoning?: ModelProviderModelProfileV1['reasoning']; supportsReasoning?: boolean; responsesMode?: 'lite' }>
}

type RuntimeResponse = { ok: boolean; body: string }
type RuntimeRequest = (path: string, method?: string, body?: string) => Promise<RuntimeResponse>

function runtimeRequest(): RuntimeRequest | undefined {
  const request = typeof window === 'undefined' ? undefined : window.kunGui?.runtimeRequest
  return typeof request === 'function' ? request as RuntimeRequest : undefined
}

export function isChatGptSubscriptionGroup(group?: Partial<Pick<ModelProviderModelGroup, 'providerId' | 'presetSource' | 'nativeHarnessId'>>): boolean {
  if (!group?.providerId || group.nativeHarnessId) return false
  const source = group.presetSource?.trim().toLowerCase()
  const id = group.providerId.trim()
  return source === 'codex' || (!source && /^codex(?:-\d+)?$/iu.test(id))
}

function subscriptionProviderIds(groups: readonly ModelProviderModelGroup[]): string[] {
  const ids: string[] = []
  for (const group of groups) {
    const id = group.providerId.trim()
    if (!id || !isChatGptSubscriptionGroup(group) || ids.includes(id)) continue
    ids.push(id)
  }
  return ids
}

/** `fast` is the legacy alias of Fast (`priority`). An empty array is an explicit declaration. */
function normalizeDiscoveredServiceTiers(value: unknown): ModelServiceTier[] | undefined {
  if (!Array.isArray(value)) return undefined
  const tiers: ModelServiceTier[] = []
  for (const item of value) {
    const raw = typeof item === 'string' ? item
      : item && typeof item === 'object' && 'id' in item && typeof item.id === 'string' ? item.id
      : ''
    const canonical = raw.trim() === 'fast' ? 'priority' : raw.trim()
    if (!SERVICE_TIERS.has(canonical as ModelServiceTier) || tiers.includes(canonical as ModelServiceTier)) continue
    tiers.push(canonical as ModelServiceTier)
  }
  return tiers
}

function speedProfile(
  tiers: readonly ModelServiceTier[],
  sibling: ModelProviderModelProfileV1 | undefined
): ModelProviderModelProfileV1 {
  return {
    inputModalities: sibling?.inputModalities ?? ['text', 'image'],
    outputModalities: sibling?.outputModalities ?? ['text'],
    supportsToolCalling: sibling?.supportsToolCalling ?? true,
    messageParts: sibling?.messageParts?.length ? [...sibling.messageParts] : ['text', 'image_url'],
    ...(sibling?.reasoning && !sibling.reasoning.supportedEfforts.includes('persistent') ? { reasoning: sibling.reasoning } : {}),
    ...(sibling?.contextWindowTokens ? { contextWindowTokens: sibling.contextWindowTokens } : {}),
    ...(sibling?.maxOutputTokens ? { maxOutputTokens: sibling.maxOutputTokens } : {}),
    ...(sibling?.responsesMode ? { responsesMode: sibling.responsesMode } : {}),
    serviceTiers: [...tiers]
  }
}

/**
 * Add ChatGPT subscription models whose account catalog advertises Ultrafast or Persistent
 * and that are not already in the saved list. Tiers already resolved onto a
 * saved model stay as they are, so a user override is not widened here.
 */
export function mergeChatGptSubscriptionSpeedCatalog<T extends ModelProviderModelGroup>(
  groups: readonly T[],
  catalogs: ReadonlyMap<string, SpeedCatalog>
): T[] {
  return groups.map((group) => {
    if (!isChatGptSubscriptionGroup(group)) return group
    const catalog = catalogs.get(group.providerId)
    if (catalog?.source !== 'provider' || !catalog.modelProfiles) return group
    const known = new Set(group.modelIds.map((model) => model.trim().toLowerCase()))
    const sibling = Object.values(group.modelProfiles ?? {})[0]
    const additions: Array<[string, ModelProviderModelProfileV1]> = []
    for (const [rawId, profile] of Object.entries(catalog.modelProfiles)) {
      const id = rawId.trim()
      if (!id || known.has(id.toLowerCase())) continue
      const tiers = normalizeDiscoveredServiceTiers(profile?.serviceTiers)
      const reasoning = profile?.reasoning
      const persistent = profile?.supportsReasoning !== false && reasoning?.requestProtocol === 'openai-responses' &&
        reasoning.supportedEfforts?.includes('persistent') && reasoning.nativeEfforts?.includes('persistent')
      if (!tiers?.includes('ultrafast') && !persistent) continue
      known.add(id.toLowerCase())
      const added = speedProfile(tiers ?? [], sibling)
      if (reasoning) added.reasoning = reasoning
      if (profile.supportsReasoning !== undefined) added.supportsReasoning = profile.supportsReasoning
      if (profile.responsesMode === 'lite') added.responsesMode = 'lite'
      additions.push([id, added])
    }
    if (additions.length === 0) return group
    return {
      ...group,
      modelIds: [...group.modelIds, ...additions.map(([id]) => id)],
      modelProfiles: { ...group.modelProfiles, ...Object.fromEntries(additions) }
    }
  })
}

export async function readChatGptSubscriptionSpeedCatalogs(
  groups: readonly ModelProviderModelGroup[]
): Promise<Map<string, SpeedCatalog>> {
  const request = runtimeRequest()
  const catalogs = new Map<string, SpeedCatalog>()
  if (!request) return catalogs
  await Promise.all(subscriptionProviderIds(groups).map(async (providerId) => {
    try {
      const result = await request(`/v1/model-connections/${encodeURIComponent(providerId)}/catalog`, 'GET')
      if (!result.ok) return
      const body = JSON.parse(result.body) as SpeedCatalog & { cached?: boolean }
      // The catalog API retains a previous account's rows for diagnostics.
      // They must not grant tiers or suppress discovery for the new account.
      if (body.identityChanged || body.cached === false) {
        probedProviderIds.delete(providerId)
        return
      }
      if (body.source !== 'provider' || !body.modelProfiles) return
      catalogs.set(providerId, body)
    } catch {
      // A missing catalog keeps the preset tiers until a later probe succeeds.
    }
  }))
  return catalogs
}

/**
 * Refresh each ChatGPT subscription catalog once per session. A response marks
 * the provider done only on HTTP success, so failed requests remain retryable.
 */
export function probeChatGptSubscriptionSpeedCatalog(
  groups: readonly ModelProviderModelGroup[]
): void {
  const request = runtimeRequest()
  if (!request) return
  for (const providerId of subscriptionProviderIds(groups)) {
    if (probedProviderIds.has(providerId) || probingProviderIds.has(providerId)) continue
    probingProviderIds.add(providerId)
    void request(`/v1/model-connections/${encodeURIComponent(providerId)}/probe`, 'POST', '{}')
      .then((result) => {
        if (result.ok) probedProviderIds.add(providerId)
      })
      .catch(() => undefined)
      .finally(() => {
        probingProviderIds.delete(providerId)
      })
  }
}

export function resetChatGptSubscriptionSpeedCatalogProbeForTests(): void {
  probedProviderIds.clear()
  probingProviderIds.clear()
}
