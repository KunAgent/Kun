import type { ToolHostContext } from '../../ports/tool-host.js'

const DIRECT_PROVIDER_KINDS = new Set(['http', 'gemini-cli-api', 'gemini-code-assist'])

export const FAST_CONTEXT_DIRECT_MODEL_REQUIRED_ERROR =
  'fast_context requires a direct Kun model provider. Select a model in Settings -> Fast Context (or configure an API model provider) to use fast_context from a third-party agent.'

export type FastContextDirectModelRoute = {
  model: string
  providerId?: string
  accountId?: string
}

export type FastContextModelRouteConstraints = {
  allowedModelProviderIds?: readonly string[]
  allowedModelIds?: readonly string[]
}

export type FastContextModelRouteSupport = {
  /** True when `providerId` maps to a Kun direct model client (not a delegated harness). */
  isDirectProvider(providerId: string): boolean
  /** True when the runtime's default model client is a usable direct client. */
  hasDirectDefault(): boolean
  /** True when the single-engine runtime default itself is a delegated harness. */
  isDefaultDelegated?(): boolean
  /** Fallback direct route for third-party native-login turns using inherit mode. */
  resolveFallbackRoute(
    constraints?: FastContextModelRouteConstraints
  ): FastContextDirectModelRoute | undefined
}

export type FastContextOptionsSnapshot = {
  model?: string
  apiKey?: string
  baseUrl?: string
  credentialSourceId?: string
  geminiAuth?: unknown
  activeProviderId?: string
  modelConnectionSelectionRequired?: boolean
  roles?: {
    smallModel?: string
    smallModelProviderId?: string
    smallModelAccountId?: string
  }
  routePools?: ReadonlyArray<{ id: string; enabled: boolean }>
  providers?: Readonly<Record<string, {
    kind?: string
    apiKey?: string
    baseUrl?: string
    credentialSourceId?: string
    geminiAuth?: unknown
    accountId?: string
    selectedModel?: string
    models?: readonly string[]
  }>>
}

export type ResolvedFastContextRoute =
  | { available: true; mode: 'explicit'; model: string; providerId: string; inheritParent: boolean }
  | { available: true; mode: 'inherit' }
  | { available: true; mode: 'fallback'; route: FastContextDirectModelRoute }
  | { available: false; reason: string }

function isDirectKind(kind: string | undefined): boolean {
  return DIRECT_PROVIDER_KINDS.has(kind ?? 'http')
}

function isLocalLoopbackUrl(raw: string | undefined): boolean {
  const trimmed = raw?.trim()
  if (!trimmed) return false
  try {
    const parsed = new URL(trimmed)
    return parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost' || parsed.hostname === '::1' || parsed.hostname === '[::1]'
  } catch {
    return false
  }
}

function findProviderEntry(
  providers: FastContextOptionsSnapshot['providers'],
  providerId: string | undefined
): [string, NonNullable<FastContextOptionsSnapshot['providers']>[string]] | undefined {
  const target = providerId?.trim().toLowerCase()
  if (!target || !providers) return undefined
  for (const [id, cfg] of Object.entries(providers)) {
    if (id.trim().toLowerCase() === target) return [id.trim(), cfg]
  }
  return undefined
}

function hasUsableDirectCredential(
  provider: NonNullable<FastContextOptionsSnapshot['providers']>[string] | undefined,
  options: FastContextOptionsSnapshot
): boolean {
  const kind = provider?.kind ?? 'http'
  if (kind === 'gemini-cli-api') return true
  if (kind === 'gemini-code-assist') {
    return Boolean(
      provider?.geminiAuth ||
      provider?.credentialSourceId?.trim() ||
      options.geminiAuth ||
      options.credentialSourceId?.trim()
    )
  }
  if (kind !== 'http') return false
  if (provider) {
    return Boolean(
      provider.apiKey?.trim() ||
      provider.credentialSourceId?.trim() ||
      isLocalLoopbackUrl(provider.baseUrl)
    )
  }
  return Boolean(
    options.apiKey?.trim() ||
    options.credentialSourceId?.trim() ||
    isLocalLoopbackUrl(options.baseUrl)
  )
}

function routeMatchesConstraints(
  candidate: FastContextDirectModelRoute,
  activeProviderId: string | undefined,
  constraints?: FastContextModelRouteConstraints
): boolean {
  if (!candidate.model.trim()) return false
  if (constraints?.allowedModelIds && !constraints.allowedModelIds.includes(candidate.model)) {
    return false
  }
  if (constraints?.allowedModelProviderIds) {
    const effective = (candidate.providerId ?? activeProviderId ?? 'default').trim().toLowerCase()
    const allowed = constraints.allowedModelProviderIds.some(
      (entry) => entry.trim().toLowerCase() === effective
    )
    if (!allowed) return false
  }
  return true
}

/**
 * Build `fast_context` direct-model route support from live runtime options so
 * delegated third-party `native-login` turns never send foreign model ids
 * (e.g. `gemini-4-neon`, `swe-2-1-medium`, or `claude-subscription`) into
 * Kun's HTTP-only `AgentLoop`.
 */
export function createFastContextModelRouteSupport(input: {
  options: () => FastContextOptionsSnapshot
  defaultIsDelegated?: () => boolean
  registeredDirectProviderIds?: () => readonly string[]
}): FastContextModelRouteSupport {
  const hasDirectDefault = (): boolean => {
    if (input.defaultIsDelegated?.() === true) return false
    const options = input.options()
    const activeId = options.activeProviderId?.trim()
    if (options.modelConnectionSelectionRequired && !activeId) return false
    const activeEntry = findProviderEntry(options.providers, activeId)
    if (activeEntry && !isDirectKind(activeEntry[1].kind)) return false
    return Boolean(options.model?.trim())
  }

  const isDirectProvider = (rawProviderId: string): boolean => {
    const trimmed = rawProviderId.trim().toLowerCase()
    if (!trimmed || trimmed === 'default') return hasDirectDefault()
    const options = input.options()
    const entry = findProviderEntry(options.providers, trimmed)
    if (entry) return isDirectKind(entry[1].kind)
    if (options.routePools?.some((pool) => pool.enabled && pool.id.trim().toLowerCase() === trimmed)) {
      return true
    }
    return input.registeredDirectProviderIds?.().some((id) => id.trim().toLowerCase() === trimmed) ?? false
  }

  const resolveFallbackRoute = (
    constraints?: FastContextModelRouteConstraints
  ): FastContextDirectModelRoute | undefined => {
    const options = input.options()
    const activeId = options.activeProviderId?.trim()
    const candidates: FastContextDirectModelRoute[] = []

    if (hasDirectDefault()) {
      const activeEntry = findProviderEntry(options.providers, activeId)
      const activeHasCred = activeEntry
        ? hasUsableDirectCredential(activeEntry[1], options) ||
          Boolean(options.apiKey?.trim() || options.credentialSourceId?.trim() || options.geminiAuth || isLocalLoopbackUrl(options.baseUrl))
        : hasUsableDirectCredential(undefined, options)
      if (activeHasCred && options.model?.trim()) {
        candidates.push({
          model: options.model.trim(),
          ...(activeEntry
            ? {
                providerId: activeEntry[0],
                ...(activeEntry[1].accountId?.trim() ? { accountId: activeEntry[1].accountId.trim() } : {})
              }
            : {})
        })
      }
    }

    const smallModel = options.roles?.smallModel?.trim()
    const smallProviderId = options.roles?.smallModelProviderId?.trim()
    if (smallModel) {
      if (smallProviderId) {
        const entry = findProviderEntry(options.providers, smallProviderId)
        if (entry && isDirectKind(entry[1].kind) && hasUsableDirectCredential(entry[1], options)) {
          candidates.push({
            model: smallModel,
            providerId: entry[0],
            ...(options.roles?.smallModelAccountId?.trim()
              ? { accountId: options.roles.smallModelAccountId.trim() }
              : entry[1].accountId?.trim()
                ? { accountId: entry[1].accountId.trim() }
                : {})
          })
        }
      } else if (hasDirectDefault() && hasUsableDirectCredential(undefined, options)) {
        candidates.push({ model: smallModel })
      }
    }

    for (const [rawId, provider] of Object.entries(options.providers ?? {})) {
      const providerId = rawId.trim()
      if (!providerId || !isDirectKind(provider.kind)) continue
      if (!hasUsableDirectCredential(provider, options)) continue
      const model = provider.selectedModel?.trim() || provider.models?.find((m) => m.trim())?.trim()
      if (!model) continue
      candidates.push({
        model,
        providerId,
        ...(provider.accountId?.trim() ? { accountId: provider.accountId.trim() } : {})
      })
    }

    return candidates.find((candidate) => routeMatchesConstraints(candidate, activeId, constraints))
  }

  return {
    isDirectProvider,
    hasDirectDefault,
    isDefaultDelegated: () => input.defaultIsDelegated?.() === true,
    resolveFallbackRoute
  }
}

function isParentRouteDirect(
  context: ToolHostContext,
  support: FastContextModelRouteSupport
): boolean {
  if (context.actingModelRoute?.unresolvedGatewayAlias) return false
  const parentProviderId =
    context.actingModelRoute?.providerId?.trim() || context.modelProviderId?.trim()
  if (parentProviderId && parentProviderId.toLowerCase() !== 'default') {
    return support.isDirectProvider(parentProviderId)
  }
  const harnessId = context.harnessId?.trim()
  if (harnessId && harnessId !== 'kun') {
    // Third-party native-login turns carry no Kun providerId; their model ids
    // belong to the external harness and cannot run on Kun's default HTTP client.
    return false
  }
  return support.hasDirectDefault()
}

export function resolveFastContextExecutionRoute(
  cfg: { model?: string; providerId?: string } | undefined,
  context: ToolHostContext,
  support: FastContextModelRouteSupport | undefined
): ResolvedFastContextRoute {
  const explicitModel = cfg?.model?.trim()
  const explicitProviderId = cfg?.providerId?.trim()
  if (explicitModel && explicitProviderId) {
    return {
      available: true,
      mode: 'explicit',
      model: explicitModel,
      providerId: explicitProviderId,
      inheritParent: support ? isParentRouteDirect(context, support) : true
    }
  }
  if (!support) return { available: true, mode: 'inherit' }
  if (isParentRouteDirect(context, support)) {
    return { available: true, mode: 'inherit' }
  }
  const harnessId = context.harnessId?.trim()
  const parentProviderId =
    context.actingModelRoute?.providerId?.trim() || context.modelProviderId?.trim()
  const isNativeKunDefault =
    (!harnessId || harnessId === 'kun') &&
    (!parentProviderId || parentProviderId.toLowerCase() === 'default') &&
    !context.actingModelRoute?.unresolvedGatewayAlias &&
    support.isDefaultDelegated?.() !== true
  if (isNativeKunDefault) {
    // Preserve native Kun behavior when no explicit direct fallback is needed.
    return { available: true, mode: 'inherit' }
  }
  const fallback = support.resolveFallbackRoute({
    ...(context.allowedModelProviderIds ? { allowedModelProviderIds: context.allowedModelProviderIds } : {}),
    ...(context.allowedModelIds ? { allowedModelIds: context.allowedModelIds } : {})
  })
  if (fallback) {
    return { available: true, mode: 'fallback', route: fallback }
  }
  return { available: false, reason: FAST_CONTEXT_DIRECT_MODEL_REQUIRED_ERROR }
}
