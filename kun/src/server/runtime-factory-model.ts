import { providerOwnsBuiltInModel, scopeBuiltInModelCapability } from '../loop/model-provider-profile-scope.js'
import { MODEL_CONTEXT_PROFILES, resolveModelContextProfile } from '../loop/model-context-profile.js'
import { resolveModelMetadata, withModelObservation } from '../services/model-metadata-resolver.js'
import { metadataEvidence } from '../contracts/model-metadata-evidence.js'
import { withModelVerification } from '../services/model-verification-client.js'
import type { ModelConnectionRegistry } from '../services/model-connection-registry-core.js'
import {
  CompatModelClient,
  GeminiCliApiModelClient,
  GeminiCodeAssistModelClient,
  modelCapabilitiesForModel,
  modelCapabilitiesForProviderModel,
  safeProviderReasoningCapability,
  modelContextProfilesFromConfig,
  type ServeProviderConfig,
  type ModelClient,
  LlmDebugRecorder,
  DEFAULT_MODEL_ENDPOINT_FORMAT,
  LegacyProviderCredentialMigrationService,
  materializeLegacyProviderCredential,
  providerIdFromCredentialSource,
  type ModelConnectionSeed,
  type GeminiCodeAssistCredential
} from './runtime-factory-dependencies.js'
import type { KunServeRuntimeOptions } from './runtime-factory-types.js'
import { subscriptionBillingKind } from '../shared/subscription-billing.js'
import { isRetiredOpenCodeFreeConnection } from '../services/model-connection-registry-usability.js'
import { exposableProvider } from '../domain/model-gateway-export-policy.js'
import { providerCredentialLease } from '../adapters/model/provider-credential-lease.js'
import { withDispatchIdentity } from '../adapters/model/model-dispatch-identity.js'

export async function hydrateLegacyCredentialOptions(
  options: KunServeRuntimeOptions,
  migration: LegacyProviderCredentialMigrationService
): Promise<KunServeRuntimeOptions> {
  let apiKey = options.apiKey
  let headers = options.headers
  let geminiAuth = options.geminiAuth
  if (options.credentialSourceId) {
    const resolved = await migration.resolveApiKey(options.credentialSourceId).catch(() => null)
    if (resolved) {
      const material = materializeLegacyProviderCredential(resolved.apiKey)
      apiKey = material.apiKey
      geminiAuth = material.geminiAuth ?? geminiAuth
      headers = material.headers
        ? { ...(headers ?? {}), ...material.headers }
        : headers
    }
  }

  const providers: Record<string, ServeProviderConfig> = {}
  for (const [providerId, provider] of Object.entries(options.providers ?? {})) {
    let nextProvider = provider
    if (provider.credentialSourceId) {
      const resolved = await migration.resolveApiKey(provider.credentialSourceId).catch(() => null)
      if (resolved) {
        const material = materializeLegacyProviderCredential(resolved.apiKey)
        nextProvider = {
          ...provider,
          apiKey: material.apiKey,
          ...(material.geminiAuth ? { geminiAuth: material.geminiAuth } : {}),
          ...(material.headers
            ? { headers: { ...(provider.headers ?? {}), ...material.headers } }
            : {})
        }
      }
    }
    providers[providerId] = nextProvider
  }
  return {
    ...options,
    apiKey,
    ...(geminiAuth ? { geminiAuth } : {}),
    ...(headers ? { headers } : {}),
    ...(options.providers ? { providers } : {})
  }
}

export function buildModelClientRouterInput(
  options: KunServeRuntimeOptions,
  modelCapabilities: (
    model: string,
    providerId?: string
  ) => ReturnType<typeof modelCapabilitiesForModel>,
  llmDebug?: LlmDebugRecorder,
  credentialResolver?: (
    sourceId: string,
    rejectedAccessToken?: string
  ) => Promise<{
    apiKey: string
    headers?: Record<string, string>
    geminiAuth?: GeminiCodeAssistCredential
    refreshable: boolean
  }>,
  getRegistry?: () => ModelConnectionRegistry | undefined
): { default: ModelClient; providers: Map<string, ModelClient>; gatewayClients: Map<string, ModelClient>;
  defaultProviderId: string; admission: Map<string, { accountId: string; limits: import('../contracts/provider-configuration.js').ProviderAdmission }> } {
  // Direct mode means full schemas, even on a compact model route. The
  // transport never enables smart search or changes the host's MCP registry.
  const search = options.capabilities?.mcp?.search
  const codexMcpSchemaThreshold = search?.mode === 'direct' ? false : search?.autoThresholdToolCount
  const streamIdleOverride =
    options.runtime?.streamIdleTimeoutMs !== undefined
      ? { streamIdleTimeoutMs: options.runtime.streamIdleTimeoutMs }
      : {}
  const activeProviderId = activeModelConnectionProviderId(options)
  const activeProvider = options.providers?.[activeProviderId]
  const defaultModelProxyUrl = activeProvider &&
    Object.prototype.hasOwnProperty.call(activeProvider, 'modelProxyUrl')
    ? activeProvider.modelProxyUrl
    : options.modelProxyUrl
  const defaultModelCapabilities = providerScopedModelCapabilities(
    activeProviderId,
    activeProvider ?? { apiKey: options.apiKey, baseUrl: options.baseUrl, endpointFormat: options.endpointFormat },
    modelCapabilities
  )
  const defaultBillingKind = subscriptionBillingKind({
    authType: activeProvider?.authType,
    presetSource: activeProvider?.presetSource,
    providerId: activeProviderId,
    baseUrl: activeProvider?.baseUrl ?? options.baseUrl
  })
  const defaultClient: ModelClient =
    options.modelConnectionSelectionRequired && !options.activeProviderId
      ? { provider: 'unavailable', model: options.model, async *stream() {
          yield { kind: 'error' as const, code: 'model_connection_unavailable',
            message: 'No active model connection. Enable and select a provider in settings.' }
        } }
      : process.env.KUN_RUNTIME_PROVIDER_KIND === 'gemini-code-assist'
      ? new GeminiCodeAssistModelClient({
          baseUrl: options.baseUrl,
          auth: options.geminiAuth,
          ...(options.credentialSourceId && credentialResolver
            ? {
                resolveAuth: async () =>
                  (await credentialResolver(options.credentialSourceId!)).geminiAuth ?? null
              }
            : {}),
          modelProxyUrl: defaultModelProxyUrl,
          model: options.model,
          modelCapabilities: defaultModelCapabilities
        })
      : process.env.KUN_RUNTIME_PROVIDER_KIND === 'gemini-cli-api'
      ? new GeminiCliApiModelClient({
          model: options.model,
          modelCapabilities: defaultModelCapabilities,
          modelProxyUrl: defaultModelProxyUrl,
          retry: options.retry,
          ...(llmDebug ? { debugSink: llmDebug } : {})
        })
      : new CompatModelClient({
          providerId: activeProviderId,
          presetSource: activeProvider?.presetSource,
          authType: activeProvider?.authType,
          baseUrl: options.baseUrl,
          apiKey: options.apiKey,
          modelProxyUrl: defaultModelProxyUrl,
          endpointFormat: options.endpointFormat ?? DEFAULT_MODEL_ENDPOINT_FORMAT,
          customEndpointProtocol: activeProvider?.customEndpointProtocol,
          inputTokenUpperBound: activeProvider?.admission?.inputTokenUpperBound,
          ...(activeProvider?.endpoints ? { endpoints: activeProvider.endpoints } : {}),
          retry: options.retry,
          model: options.model,
          modelCapabilities: defaultModelCapabilities,
          headers: options.headers,
          customHeaders: activeProvider?.customHeaders,
          authProfile: activeProvider?.authProfile, headerProfile: activeProvider?.headerProfile,
          ...(defaultBillingKind ? { billingKind: defaultBillingKind } : {}),
          ...(options.credentialSourceId && credentialResolver
            ? {
                resolveCredentials: providerCredentialLease((rejectedAccessToken?: string) =>
                  credentialResolver(options.credentialSourceId!, rejectedAccessToken), { apiKey: options.apiKey, headers: options.headers })
              }
            : {}),
          ...(llmDebug ? { debugSink: llmDebug } : {}),
          codexTransport: options.runtime?.codexTransport,
          codexMcpSchemaThreshold,
          ...streamIdleOverride
        })
  const providerClients = new Map<string, ModelClient>()
  const gatewayClients = new Map<string, ModelClient>()
  const admission = new Map<string, { accountId: string; limits: import('../contracts/provider-configuration.js').ProviderAdmission }>()
  for (const [providerId, provider] of Object.entries(options.providers ?? {})) {
    const trimmedId = providerId.trim()
    if (!trimmedId) continue
    const kind = provider.kind ?? 'http'
    if (kind !== 'http' && kind !== 'gemini-cli-api' && kind !== 'gemini-code-assist') continue
    const scopedModelCapabilities = providerScopedModelCapabilities(
      trimmedId,
      provider,
      modelCapabilities
    )
    const providerBillingKind = subscriptionBillingKind({
      authType: provider.authType,
      presetSource: provider.presetSource,
      providerId: trimmedId,
      baseUrl: provider.baseUrl
    })
    const client: ModelClient = kind === 'gemini-code-assist'
      ? new GeminiCodeAssistModelClient({
          baseUrl: provider.baseUrl ?? options.baseUrl,
          auth: provider.geminiAuth,
          ...(provider.credentialSourceId && credentialResolver
            ? {
                resolveAuth: async () =>
                  (await credentialResolver(provider.credentialSourceId!)).geminiAuth ?? null
              }
            : {}),
          modelProxyUrl: Object.prototype.hasOwnProperty.call(provider, 'modelProxyUrl')
            ? provider.modelProxyUrl
            : options.modelProxyUrl,
          model: options.model,
          modelCapabilities: scopedModelCapabilities
        })
      : kind === 'gemini-cli-api'
      ? new GeminiCliApiModelClient({
          model: options.model,
          modelCapabilities: scopedModelCapabilities,
          modelProxyUrl: Object.prototype.hasOwnProperty.call(provider, 'modelProxyUrl')
            ? provider.modelProxyUrl
            : options.modelProxyUrl,
          retry: provider.retry ?? options.retry,
          ...(llmDebug ? { debugSink: llmDebug } : {})
        })
      : new CompatModelClient({
          providerId: trimmedId,
          presetSource: provider.presetSource,
          authType: provider.authType,
          baseUrl: provider.baseUrl ?? options.baseUrl ?? '',
          apiKey: provider.apiKey,
          modelProxyUrl: Object.prototype.hasOwnProperty.call(provider, 'modelProxyUrl')
            ? provider.modelProxyUrl
            : options.modelProxyUrl,
          endpointFormat: provider.endpointFormat ?? options.endpointFormat ?? DEFAULT_MODEL_ENDPOINT_FORMAT,
          customEndpointProtocol: provider.customEndpointProtocol,
          inputTokenUpperBound: provider.admission?.inputTokenUpperBound,
          ...(provider.endpoints ? { endpoints: provider.endpoints } : {}),
          retry: provider.retry ?? options.retry,
          model: options.model,
          modelCapabilities: scopedModelCapabilities,
          headers: provider.headers,
          customHeaders: provider.customHeaders,
          authProfile: provider.authProfile, headerProfile: provider.headerProfile,
          ...(providerBillingKind ? { billingKind: providerBillingKind } : {}),
          ...(provider.credentialSourceId && credentialResolver
            ? {
                resolveCredentials: providerCredentialLease((rejectedAccessToken?: string) =>
                  credentialResolver(provider.credentialSourceId!, rejectedAccessToken), { apiKey: provider.apiKey, headers: provider.headers })
              }
            : {}),
          ...(llmDebug ? { debugSink: llmDebug } : {}),
          codexTransport: options.runtime?.codexTransport,
          codexMcpSchemaThreshold,
          ...streamIdleOverride
        })
    const observedClient = withDispatchIdentity(withModelVerification(client, trimmedId, getRegistry, (model) => kind !== 'http' ? kind :
      verificationProtocol(scopedModelCapabilities(model).endpointFormat ?? provider.endpointFormat ?? options.endpointFormat, provider.customEndpointProtocol),
      (model) => verificationScopes(provider.modelCapabilities, model)), {
      slot: 'provider', providerId: trimmedId, provider: providerDispatchFields(provider), model: options.model,
      baseUrl: provider.baseUrl ?? options.baseUrl, endpointFormat: provider.endpointFormat ?? options.endpointFormat,
      modelProxyUrl: Object.prototype.hasOwnProperty.call(provider, 'modelProxyUrl') ? provider.modelProxyUrl : options.modelProxyUrl
    })
    providerClients.set(trimmedId, observedClient)
    if (provider.admission) admission.set(trimmedId.toLowerCase(), {
      accountId: provider.accountId ?? trimmedId, limits: provider.admission
    })
    if (exposableProvider({ kind, authType: provider.authType ?? 'api-key',
      configured: provider.authType === 'none' || Boolean(provider.apiKey.trim() || provider.credentialSourceId),
      credentialStatus: provider.authType === 'none' ? 'not-required' : 'ready' })) gatewayClients.set(trimmedId, observedClient)
  }
  const defaultIdentity = {
    slot: 'default', providerId: activeProviderId, provider: providerDispatchFields(activeProvider), model: options.model,
    kind: options.modelConnectionSelectionRequired && !options.activeProviderId ? 'unavailable'
      : process.env.KUN_RUNTIME_PROVIDER_KIND ?? 'http',
    baseUrl: options.baseUrl, endpointFormat: options.endpointFormat, modelProxyUrl: defaultModelProxyUrl,
    apiKey: options.apiKey, headers: options.headers, credentialSourceId: options.credentialSourceId, geminiAuth: options.geminiAuth
  }
  return { default: withDispatchIdentity(withModelVerification(defaultClient, activeProviderId, getRegistry, (model) =>
    verificationProtocol(defaultModelCapabilities(model).endpointFormat ?? options.endpointFormat, activeProvider?.customEndpointProtocol),
    (model) => verificationScopes(activeProvider?.modelCapabilities, model)), defaultIdentity),
  providers: providerClients, gatewayClients, admission, defaultProviderId: activeProviderId.toLowerCase() }
}

/**
 * Catalog metadata, retry tuning and admission limits shape or schedule a
 * request; every other provider field decides where it goes and with which
 * credential, so an unknown future field conservatively counts as a change.
 */
const NON_DISPATCH_PROVIDER_FIELDS = new Set(['modelCapabilities', 'modelProfiles', 'models', 'selectedModel', 'retry', 'admission'])

function providerDispatchFields(provider: ServeProviderConfig | undefined): Record<string, unknown> | undefined {
  return provider && Object.fromEntries(Object.entries(provider).filter(([key]) => !NON_DISPATCH_PROVIDER_FIELDS.has(key)))
}

const builtInModelIds = new Set(MODEL_CONTEXT_PROFILES.map((profile) => profile.canonicalModel))

export function modelContextProfilesByProvider(
  providers: KunServeRuntimeOptions['providers']
): Map<string, ReturnType<typeof modelContextProfilesFromConfig>> {
  const out = new Map<string, ReturnType<typeof modelContextProfilesFromConfig>>()
  for (const [providerId, provider] of Object.entries(providers ?? {})) {
    const normalized = providerId.trim().toLowerCase()
    if (!normalized) continue
    const declared = { ...provider.modelProfiles, ...provider.modelCapabilities }
    const names = new Set(Object.keys(declared).map((name) => name.trim().toLowerCase()))
    out.set(normalized, modelContextProfilesFromConfig({ models: { profiles: declared } })
      .filter((profile) => names.has(profile.canonicalModel))
      .map((profile) => {
        // Old GUI settings list deepseek-flash as an alias of text-only V4.
        // Leave the exact vendor model available to global/user profiles;
        // relays may legitimately map the same names differently.
        const modelIds = profile.modelIds.filter((id) => id === profile.canonicalModel || !builtInModelIds.has(id) ||
          !providerOwnsBuiltInModel({ baseUrl: provider.baseUrl, endpoints: provider.endpoints, model: id }))
        return modelIds.length === profile.modelIds.length ? profile : { ...profile, modelIds }
      }))
  }
  return out
}

export function providerScopedModelCapabilities(
  providerId: string,
  provider: ServeProviderConfig | undefined,
  fallback: (
    model: string,
    providerId?: string
  ) => ReturnType<typeof modelCapabilitiesForModel>
): (model: string) => ReturnType<typeof modelCapabilitiesForModel> {
  return (model) => {
    // A `*` profile states provider-wide facts (window, output cap, prices,
    // upstream naming) for models without a profile of their own.
    const wildcard = provider?.modelCapabilities?.['*']
    const explicit = provider?.modelCapabilities?.[model] ??
      provider?.modelCapabilities?.[model.trim().toLowerCase()] ??
      (wildcard ? { ...wildcard, id: model } : undefined)
    const providerFallback = modelCapabilitiesForProviderModel({
      providerId,
      presetSource: provider?.presetSource ?? providerId,
      baseUrl: provider?.baseUrl,
      endpointFormat: provider?.endpointFormat, endpoints: provider?.endpoints,
      kind: provider?.kind,
      model
    })
    if (explicit) {
      const resolved = resolveModelMetadata(withModelObservation(explicit, {
        id: 'runtime-adapter', source: 'adapter', values: providerFallback,
        evidence: providerFallback.evidence ?? metadataEvidence(providerFallback, 'adapter'), match: 'exact'
      }))
      const reasoning = safeProviderReasoningCapability({ providerId, presetSource: provider?.presetSource,
        baseUrl: provider?.baseUrl, kind: provider?.kind, model }, resolved.reasoning)
      return { ...resolved, id: model, ...(reasoning ? { reasoning } : {}) }
    }
    const base = scopeBuiltInModelCapability({ providerId, presetSource: provider?.presetSource,
      baseUrl: provider?.baseUrl, kind: provider?.kind, endpointFormat: provider?.endpointFormat, endpoints: provider?.endpoints, model }, fallback(model, providerId),
      Boolean(resolveModelContextProfile(model, MODEL_CONTEXT_PROFILES)))
    const declaredDefaults: Partial<ReturnType<typeof modelCapabilitiesForModel>> = {}
    const evidence = { ...base.evidence }
    for (const field of ['contextWindowTokens', 'inputModalities', 'outputModalities', 'messageParts', 'supportsToolCalling', 'supportsReasoning'] as const) {
      const baseStatus = evidence[field]?.status
      const fallbackEvidence = providerFallback.evidence?.[field]
      if (baseStatus === 'declared' || baseStatus === 'verified' || fallbackEvidence?.status !== 'declared') continue
      const value = providerFallback[field]
      if (value === undefined) continue
      Object.assign(declaredDefaults, { [field]: Array.isArray(value) ? [...value] : value })
      evidence[field] = fallbackEvidence
    }
    if (providerFallback.reasoning && providerFallback.evidence?.reasoning) {
      evidence.reasoning = providerFallback.evidence.reasoning
    }
    if (providerFallback.serviceTiers && providerFallback.evidence?.serviceTiers) {
      evidence.serviceTiers = providerFallback.evidence.serviceTiers
    }
    return {
      ...base,
      ...declaredDefaults,
      ...(Object.keys(evidence).length ? { evidence } : {}),
      ...(providerFallback.reasoning ? { reasoning: providerFallback.reasoning } : {}),
      ...(providerFallback.serviceTiers
        ? { serviceTiers: [...providerFallback.serviceTiers] }
        : {})
    }
  }
}

export function agentSdkProviderIdsForOptions(options: KunServeRuntimeOptions): Set<string> {
  const out = new Set<string>()
  for (const [providerId, provider] of Object.entries(options.harnessAccounts ?? options.providers ?? {})) {
    const trimmedId = providerId.trim()
    if (trimmedId && (provider.kind ?? 'http') === 'agent-sdk') out.add(trimmedId)
  }
  return out
}

export function antigravityProviderIdsForOptions(options: KunServeRuntimeOptions): Set<string> {
  const out = new Set<string>()
  for (const [providerId, provider] of Object.entries(options.providers ?? {})) {
    const trimmedId = providerId.trim()
    if (trimmedId && (provider.kind ?? 'http') === 'antigravity-cli') out.add(trimmedId)
  }
  return out
}

export function cursorSdkProviderIdsForOptions(options: KunServeRuntimeOptions): Set<string> {
  const out = new Set<string>()
  for (const [providerId, provider] of Object.entries(options.harnessAccounts ?? options.providers ?? {})) {
    const trimmedId = providerId.trim()
    if (trimmedId && (provider.kind ?? 'http') === 'cursor-sdk') out.add(trimmedId)
  }
  return out
}

/**
 * Provider-kind view used to infer a harness for legacy threads/turns and to
 * freeze `harnessId` at admission. `defaultKind` follows the env-level runtime
 * provider kind (KUN_RUNTIME_PROVIDER_KIND), not a provider id.
 */
export function providerKindsForOptions(
  options: KunServeRuntimeOptions,
  defaults: { defaultIsAgentSdk: boolean; defaultIsCursorSdk: boolean; defaultIsAntigravity: boolean }
): {
  byId: Record<string, ServeProviderConfig['kind'] | undefined>
  defaultKind: NonNullable<ServeProviderConfig['kind']>
} {
  const byId: Record<string, ServeProviderConfig['kind'] | undefined> = {}
  for (const [providerId, provider] of Object.entries({ ...options.providers, ...options.harnessAccounts })) {
    byId[providerId] = provider.kind ?? 'http'
  }
  const defaultKind: NonNullable<ServeProviderConfig['kind']> = defaults.defaultIsAgentSdk
    ? 'agent-sdk'
    : defaults.defaultIsCursorSdk
      ? 'cursor-sdk'
      : defaults.defaultIsAntigravity
        ? 'antigravity-cli'
        : 'http'
  return { byId, defaultKind }
}

/** Provider engines that cannot enforce Kun room tools, approvals, or scoped writes. */
export function roomUnsupportedProviderIdsForOptions(options: KunServeRuntimeOptions): Set<string> {
  // Cursor's custom tools do not replace its native filesystem/shell catalog.
  // Until the SDK exposes a deny gate for those calls, a bridge is not sufficient.
  return new Set([...antigravityProviderIdsForOptions(options), ...cursorSdkProviderIdsForOptions(options)])
}

export function approvalReviewNativeProviderKind(
  value: string | undefined
): 'agent-sdk' | 'cursor-sdk' | 'antigravity-cli' | undefined {
  return value === 'agent-sdk' || value === 'cursor-sdk' || value === 'antigravity-cli'
    ? value
    : undefined
}

export function activeModelConnectionProviderId(
  options: Pick<KunServeRuntimeOptions, 'activeProviderId' | 'credentialSourceId' | 'providers'>
): string {
  const explicit = options.activeProviderId?.trim() ?? ''
  if (explicit && options.providers?.[explicit]) return explicit
  const prefix = 'settings:provider:'
  const source = options.credentialSourceId?.trim() ?? ''
  const candidate = source.startsWith(prefix)
    ? source.slice(prefix.length).trim()
    : providerIdFromCredentialSource(source)?.trim() ?? ''
  return candidate && options.providers?.[candidate] ? candidate : 'default'
}

/**
 * Secret-free model choices exposed to extension-owned Agent runs. The list is
 * deliberately scoped to the active Kun connection: selecting a model never
 * grants an extension access to another provider or account.
 */
export function extensionAgentRunOptionsForOptions(options: KunServeRuntimeOptions) {
  const providerId = activeModelConnectionProviderId(options)
  const provider = providerId === 'default' ? undefined : options.providers?.[providerId]
  const models = uniqueModelCatalog([
    ...(provider?.models ?? []),
    provider?.selectedModel,
    options.model
  ])
  return {
    defaultModel: options.model,
    models: models.map((model) => {
      const capabilities = provider?.modelCapabilities?.[model] ?? modelCapabilitiesForProviderModel({
        providerId,
        presetSource: provider?.presetSource,
        baseUrl: provider?.baseUrl ?? options.baseUrl,
        kind: provider?.kind,
        model
      })
      const reasoning = capabilities.reasoning
      return {
        id: model,
        displayName: model,
        selected: model === options.model,
        reasoningEfforts: reasoning ? [...reasoning.supportedEfforts] : [],
        ...(reasoning ? { defaultReasoningEffort: reasoning.defaultEffort } : {})
      }
    })
  }
}

export function modelConnectionSeedsForOptions(
  options: KunServeRuntimeOptions
): ModelConnectionSeed[] {
  const activeConnectionId = activeModelConnectionProviderId(options)
  const activeProvider = options.providers?.[activeConnectionId]
  const activeKind = activeProvider?.kind ?? (!activeProvider ? approvalReviewNativeProviderKind(process.env.KUN_RUNTIME_PROVIDER_KIND) : undefined) ?? 'http'
  const activeModels = uniqueModelCatalog([
    ...(activeProvider?.models ?? []),
    activeProvider?.selectedModel,
    options.model
  ])
  return [
    {
      expectedRevision: 0,
      id: activeConnectionId,
      name: activeConnectionId === 'default' ? 'Default provider' : activeConnectionId,
      ...(activeProvider?.presetSource
        ? {
            presetSource: activeProvider.presetSource,
            ...(activeProvider.presetMode ? { presetMode: activeProvider.presetMode } : {})
          }
        : activeConnectionId === 'default' ? {} : { presetSource: activeConnectionId }),
      kind: activeKind,
      authType: activeProvider?.authType ?? modelConnectionAuthType(activeKind, options.apiKey),
      ...(activeKind === 'http'
        ? { baseUrl: options.baseUrl || 'https://api.deepseek.com' }
        : activeKind === 'gemini-code-assist' && options.baseUrl
          ? { baseUrl: options.baseUrl }
          : {}),
      endpointFormat: options.endpointFormat ?? DEFAULT_MODEL_ENDPOINT_FORMAT,
      ...(activeProvider?.endpoints ? { endpoints: activeProvider.endpoints } : {}),
      ...(activeProvider?.useProxy === undefined ? {} : { useProxy: activeProvider.useProxy }),
      ...(options.credentialSourceId
        ? { credentialSourceId: options.credentialSourceId }
        : {}),
      credential: modelConnectionSeedCredential(
        activeKind,
        options.apiKey,
        activeProvider?.geminiAuth ?? options.geminiAuth
      ),
      models: activeModels,
      ...(activeProvider?.modelCapabilities
        ? { modelCapabilities: activeProvider.modelCapabilities }
        : {}),
      selectedModel: options.model,
      probe: false,
      select: true
    },
    ...Object.entries(options.providers ?? {})
      .filter(([providerId]) => providerId !== activeConnectionId)
      .map(([providerId, provider]): ModelConnectionSeed => ({
        expectedRevision: 0,
        id: providerId,
        name: providerId,
        ...(provider.presetSource
          ? {
              presetSource: provider.presetSource,
              ...(provider.presetMode ? { presetMode: provider.presetMode } : {})
            }
          : {}),
        kind: provider.kind ?? 'http',
        authType: provider.authType ?? modelConnectionAuthType(provider.kind ?? 'http', provider.apiKey),
        ...(provider.useProxy === undefined ? {} : { useProxy: provider.useProxy }),
        ...((provider.kind ?? 'http') === 'http'
          ? { baseUrl: provider.baseUrl || options.baseUrl || 'https://api.deepseek.com' }
          : (provider.kind ?? 'http') === 'gemini-code-assist' && provider.baseUrl
            ? { baseUrl: provider.baseUrl }
            : {}),
        endpointFormat: provider.endpointFormat ?? DEFAULT_MODEL_ENDPOINT_FORMAT,
        ...(provider.endpoints ? { endpoints: provider.endpoints } : {}),
        ...(provider.credentialSourceId
          ? { credentialSourceId: provider.credentialSourceId }
          : {}),
        credential: modelConnectionSeedCredential(provider.kind ?? 'http', provider.apiKey, provider.geminiAuth),
        models: uniqueModelCatalog([
          ...(provider.models ?? []),
          provider.selectedModel
        ]),
        ...(provider.modelCapabilities ? { modelCapabilities: provider.modelCapabilities } : {}),
        ...(provider.selectedModel ? { selectedModel: provider.selectedModel } : {}),
        probe: false,
        select: false
      }))
  ].filter((seed) => !isRetiredOpenCodeFreeConnection({
    id: seed.id,
    presetSource: seed.presetSource
  }))
}

export function uniqueModelCatalog(models: readonly (string | undefined)[]): string[] {
  return [...new Set(models.map((model) => model?.trim()).filter((model): model is string => Boolean(model)))]
}

export function modelConnectionSeedCredential(
  kind:
    | 'http'
    | 'agent-sdk'
    | 'antigravity-cli'
    | 'cursor-sdk'
    | 'gemini-cli-api'
    | 'gemini-code-assist',
  apiKey: string,
  geminiAuth?: GeminiCodeAssistCredential
): string {
  return kind === 'gemini-code-assist' && geminiAuth
    ? JSON.stringify(geminiAuth)
    : apiKey
}

export function modelConnectionAuthType(
  kind:
    | 'http'
    | 'agent-sdk'
    | 'antigravity-cli'
    | 'cursor-sdk'
    | 'gemini-cli-api'
    | 'gemini-code-assist',
  credential: string
): 'api-key' | 'oauth' | 'subscription' {
  if (
    kind === 'agent-sdk' ||
    kind === 'antigravity-cli' ||
    kind === 'cursor-sdk' ||
    kind === 'gemini-cli-api' ||
    kind === 'gemini-code-assist'
  ) return 'subscription'
  try {
    const parsed = JSON.parse(credential) as { kind?: unknown }
    if (parsed.kind === 'codex-oauth' || parsed.kind === 'grok-oauth') return 'oauth'
  } catch {
    // Plain API keys are intentionally not JSON.
  }
  return 'api-key'
}

function verificationProtocol(format: string | undefined, customProtocol?: string): string {
  return format === 'custom_endpoint' ? customProtocol ?? 'chat_completions' : format ?? 'chat_completions'
}

function verificationScopes(capabilities: ServeProviderConfig['modelCapabilities'], model: string): string[] {
  const profile = capabilities?.[model] ?? capabilities?.[model.toLowerCase()]
  return profile?.metadata?.observations.flatMap((observation) => observation.scope ? [observation.scope] : []) ?? []
}
