import {
  NESTED_ROUTE_PROVIDER_ID,
  type ModelProviderProfileV1,
  type ModelProviderSettingsV1,
  type ModelRoutePoolV1,
  type ModelRouteTargetResolutionV1,
  type ModelRouteTargetV1
} from './app-settings-types'
import { normalizeModelProviderId } from './app-settings-provider-capabilities'
import { normalizeRouteClassifier, normalizeRouteRules } from './app-settings-route-rules'
import { GatewayMiddlewareSchema, type GatewayMiddlewareConfig } from '../../kun/src/contracts/gateway-middleware.js'

/** Route pool fields beyond targets and policies: manual pick, rules, classifier and overflow behavior. */
export function routePoolExtras(raw: Partial<ModelRoutePoolV1>, targetIds: ReadonlySet<string>): Partial<ModelRoutePoolV1> {
  const rules = normalizeRouteRules(raw.rules, targetIds)
  const classifier = normalizeRouteClassifier(raw.classifier)
  const pick = typeof raw.pick === 'string' && targetIds.has(raw.pick) ? raw.pick : undefined
  return {
    ...(pick ? { pick } : {}),
    ...(rules?.length ? { rules } : {}),
    ...(classifier ? { classifier } : {}),
    ...(typeof raw.overflowMove === 'boolean' ? { overflowMove: raw.overflowMove } : {})
  }
}

export function resolveModelRouteTargetReference(
  target: Pick<ModelRouteTargetV1, 'providerId' | 'modelId'>,
  providers: readonly ModelProviderProfileV1[]
): ModelRouteTargetResolutionV1 {
  const providerId = normalizeModelProviderId(target.providerId)
  const provider = providers.find((candidate) => candidate.id.toLowerCase() === providerId)
  if (!provider) return { status: 'provider-missing' }
  const requestedModel = target.modelId.trim().toLowerCase()
  const modelId = provider.models.find((candidate) => candidate.trim().toLowerCase() === requestedModel)
  if (!modelId) return { status: 'model-missing', provider }
  return { status: 'valid', provider, modelId }
}

/**
 * Projects durable user intent into the concrete configuration Kun may run.
 * Missing references remain in settings but never reach the Runtime.
 */
export function projectExecutableModelRoutePools(
  settings: Pick<ModelProviderSettingsV1, 'providers' | 'routePools'>
): ModelRoutePoolV1[] {
  return settings.routePools.map((pool) => {
    const targets = pool.targets.flatMap((target) => {
      // A nested alias is valid while the route it names exists; the runtime flattens it.
      if (target.providerId === NESTED_ROUTE_PROVIDER_ID) {
        return settings.routePools.some((candidate) => candidate.id !== pool.id &&
          candidate.modelId.toLowerCase() === target.modelId.toLowerCase()) ? [target] : []
      }
      const resolved = resolveModelRouteTargetReference(target, settings.providers)
      if (resolved.status !== 'valid' || !resolved.provider || !resolved.modelId) return []
      return [{
        ...target,
        providerId: resolved.provider.id,
        modelId: resolved.modelId
      }]
    })
    return {
      ...pool,
      enabled: pool.enabled && targets.some((target) => target.enabled),
      targets
    }
  })
}

type RuntimeRoutePool = Omit<ModelRoutePoolV1, 'targets'> & {
  targets: [ModelRouteTargetV1, ...ModelRouteTargetV1[]]
}

function hasRuntimeTargets(targets: ModelRouteTargetV1[]): targets is RuntimeRoutePool['targets'] {
  return targets.length > 0
}

/**
 * The Runtime config requires every pool to keep at least one target. Pools
 * whose members all point at removed connections or models stay in settings
 * but are left out here, together with nested aliases that named them.
 */
export function projectRuntimeModelRoutePools(
  settings: Pick<ModelProviderSettingsV1, 'providers' | 'routePools'>
): RuntimeRoutePool[] {
  let pools = projectExecutableModelRoutePools(settings)
    .filter((pool): pool is RuntimeRoutePool => hasRuntimeTargets(pool.targets))
  for (;;) {
    const aliases = new Set(pools.map((pool) => pool.modelId.toLowerCase()))
    const next = pools.flatMap((pool) => {
      const targets = pool.targets.filter((target) =>
        target.providerId !== NESTED_ROUTE_PROVIDER_ID || aliases.has(target.modelId.toLowerCase()))
      if (targets.length === pool.targets.length) return [pool]
      if (!hasRuntimeTargets(targets)) return []
      return [{ ...pool, enabled: pool.enabled && targets.some((target) => target.enabled), targets }]
    })
    if (next.length === pools.length && next.every((pool, index) => pool === pools[index])) return next
    pools = next
  }
}

/** Keeps valid middleware entries (unique ids, at most 32) and drops malformed ones. */
export function normalizeGatewayMiddleware(input: unknown): { middleware?: GatewayMiddlewareConfig[] } {
  if (!Array.isArray(input)) return {}
  const seen = new Set<string>()
  const middleware = input.slice(0, 32).flatMap((entry) => {
    const parsed = GatewayMiddlewareSchema.safeParse(entry)
    if (!parsed.success || seen.has(parsed.data.id)) return []
    seen.add(parsed.data.id)
    return [parsed.data]
  })
  return middleware.length ? { middleware } : {}
}

/** One account per exported extension provider; ids stay opaque. */
export function normalizeExtensionExports(input: unknown): { extensionExports?: { providerId: string; accountId: string }[] } {
  if (!Array.isArray(input)) return {}
  const seen = new Set<string>()
  const exports = input.slice(0, 50).flatMap((entry) => {
    const raw = (entry ?? {}) as { providerId?: unknown; accountId?: unknown }
    const providerId = typeof raw.providerId === 'string' ? raw.providerId.trim() : ''
    const accountId = typeof raw.accountId === 'string' ? raw.accountId.trim() : ''
    if (!providerId || !accountId || providerId.length > 160 || accountId.length > 160 || seen.has(providerId)) return []
    seen.add(providerId)
    return [{ providerId, accountId }]
  })
  return exports.length ? { extensionExports: exports } : {}
}
