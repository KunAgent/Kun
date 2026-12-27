import { providerPresetScopeMatches } from '@kun/provider-catalog'
import { providerOwnsBuiltInModel, scopeBuiltInModelCapability } from './model-provider-profile-scope.js'
import { MODEL_METADATA_FIELDS } from '../contracts/model-metadata-evidence.js'
import { metadataEvidence } from '../contracts/model-metadata-evidence.js'
import type {
  ModelCapabilityMetadata,
  ModelInputModality,
  ModelMessagePartSupport,
  ModelReasoningCapabilityMetadata,
  ModelServiceTier
} from '../contracts/capabilities.js'
import { redactSecretText } from '../config/secret-redaction.js'

export type * from './model-context-profile-types.js'
import type { ContextCompactionConfig, ModelConfig, ModelContextThresholds, ModelContextProfile, ModelContextProfileConfig, ModelProfileConfigSource, ProviderModelCapabilityInput } from './model-context-profile-types.js'
import { DEFAULT_CONTEXT_WINDOW_TOKENS } from './model-context-profile-types.js'

export { DEFAULT_CONTEXT_WINDOW_TOKENS } from './model-context-profile-types.js'

export const DEFAULT_CONTEXT_THRESHOLDS: ModelContextThresholds = {
  softThreshold: Math.floor(DEFAULT_CONTEXT_WINDOW_TOKENS * 0.75),
  hardThreshold: Math.floor(DEFAULT_CONTEXT_WINDOW_TOKENS * 0.85)
}

const DEEPSEEK_V4_CONTEXT_WINDOW_TOKENS = 1_000_000
// Trigger compaction well before the real window is full. Compacting at
// ~98% (the previous default) left no headroom: a single large tool
// result could blow past the window before the next compaction ran,
// which is what caused runaway context growth and dropped tool tables.
// 0.75 / 0.85 mirrors the "compact before 100%" guidance used by mature
// coding agents and leaves room for the post-compaction request to fit.
const DEEPSEEK_V4_SOFT_THRESHOLD_RATIO = 0.75
const DEEPSEEK_V4_HARD_THRESHOLD_RATIO = 0.85
const GLM_REASONING: ModelReasoningCapabilityMetadata = {
  supportedEfforts: ['off', 'high', 'max'],
  defaultEffort: 'max',
  requestProtocol: 'glm-chat-completions'
}
const CODEX_RESPONSES_REASONING: ModelReasoningCapabilityMetadata = {
  supportedEfforts: ['low', 'medium', 'high', 'max'],
  defaultEffort: 'high',
  requestProtocol: 'openai-responses'
}
const CODEX_PRIORITY_SERVICE_TIER_MODELS = new Set([
  'gpt-6.1-sol',
  'gpt-6-astra',
  'gpt-6-sol',
  'gpt-6-luna',
  'gpt-5.6-sol',
  'gpt-5.6-terra',
  'gpt-5.6-luna',
  'gpt-5.5',
  'gpt-5.4'
])
const DEFAULT_MODEL_INPUT_MODALITIES: readonly ModelInputModality[] = ['text']
const DEFAULT_MODEL_OUTPUT_MODALITIES: readonly ModelInputModality[] = ['text']
const DEFAULT_MODEL_MESSAGE_PARTS: readonly ModelMessagePartSupport[] = ['text']

export const MODEL_CONTEXT_PROFILES: readonly ModelContextProfile[] = [
  deepseekV4Profile('deepseek-v4-pro', ['deepseek-v4-pro']),
  deepseekV4Profile('deepseek-v4-flash', ['deepseek-v4-flash', 'deepseek-chat', 'deepseek-reasoner']),
  {
    ...deepseekV4Profile('deepseek-flash', ['deepseek-flash']),
    inputModalities: ['text', 'image'],
    messageParts: ['text', 'image_url']
  },
  {
    // DeepSeek V4.1 Flash ships vision input. It arrives under vendor ids such
    // as `deepseek-v4.1-flash` on relays (Baidu Qianfan, Huawei MaaS), so the
    // canonical id owns the capability instead of the short `deepseek-flash`
    // alias that only matches the official endpoint.
    ...deepseekV4Profile('deepseek-v4.1-flash', ['deepseek-v4.1-flash']),
    inputModalities: ['text', 'image'],
    messageParts: ['text', 'image_url']
  },
  glmReasoningProfile('glm-5.3-flash', 200_000),
  glmReasoningProfile('glm-5.2', 1_000_000),
  glmReasoningProfile('glm-5.1', 200_000),
  glmReasoningProfile('glm-5', 200_000),
  glmReasoningProfile('glm-5-turbo', 200_000),
  glmReasoningProfile('glm-4.7', 200_000),
  glmReasoningProfile('glm-4.5-air', 200_000),
  codexReasoningProfile('gpt-5.6-sol', 372_000, true),
  codexReasoningProfile('gpt-5.6-terra', 372_000, true),
  codexReasoningProfile('gpt-5.6-luna', 372_000, true),
  codexReasoningProfile('gpt-5.5', 1_000_000),
  codexReasoningProfile('gpt-5.4', 1_000_000),
  codexReasoningProfile('gpt-5.4-mini', 1_000_000),
  codexReasoningProfile('gpt-5.3-codex-spark', 128_000, false, false)
]

// Config merging creates a new profile even if an explicit value equals the default.
const implicitBuiltIns = new Set(MODEL_CONTEXT_PROFILES)

export function resolveModelContextProfile(
  model: string | undefined,
  profiles: readonly ModelContextProfile[] = MODEL_CONTEXT_PROFILES,
  provider?: ProviderModelCapabilityInput
): ModelContextProfile | null {
  const normalized = normalizeModelId(model)
  if (!normalized) return null
  const exact = profiles.find((profile) => profile.canonicalModel === normalized)
  // Saved exact settings and proven vendor IDs win. On a relay, an implicit
  // fallback has no authority over a configured alias's image support or limits.
  const unprovenExact = exact && (exact.unprovenBuiltIn ||
    (provider && implicitBuiltIns.has(exact) && !providerOwnsBuiltInModel({ ...provider, model: normalized })))
  if (unprovenExact) {
    const declared = profiles.find((profile) => profile !== exact && !profile.unprovenBuiltIn &&
      !implicitBuiltIns.has(profile) && profile.modelIds.includes(normalized))
    if (declared) return declared
  }
  return exact ?? profiles.find((profile) =>
    profile.modelIds.some((modelId) => normalized === modelId || normalized.endsWith(`/${modelId}`))
  ) ?? null
}

export function contextThresholdsForModel(
  model: string | undefined,
  fallback: ModelContextThresholds = DEFAULT_CONTEXT_THRESHOLDS,
  profiles: readonly ModelContextProfile[] = MODEL_CONTEXT_PROFILES
): ModelContextThresholds {
  const profile = resolveModelContextProfile(model, profiles)
  // Explicit compactor thresholds can be paired with a separately supplied
  // model-capability resolver. The per-request hard cap still enforces the
  // actual window; do not replace that declared policy with the assumed default window.
  if (!profile) return fallback
  // Safety cap: never let thresholds exceed 75%/85% of the context
  // window, even if a config-provided model profile sets them higher
  // (e.g. 98%/99%). Compacting too late leaves no headroom and lets a
  // single large turn blow past the real window, causing runaway growth.
  const inputWindow = Math.min(profile.contextWindowTokens, profile.maxInputTokens ?? Infinity)
  const maxSoft = inputWindow
    ? Math.floor(inputWindow * 0.75)
    : profile.softThreshold
  const maxHard = inputWindow
    ? Math.floor(inputWindow * 0.85)
    : profile.hardThreshold
  return {
    softThreshold: Math.min(profile.softThreshold, maxSoft),
    hardThreshold: Math.min(profile.hardThreshold, maxHard)
  }
}

const warnedUnknownWindows = new Set<string>()
export function modelCapabilitiesForModel(
  model: string | undefined,
  profiles: readonly ModelContextProfile[] = MODEL_CONTEXT_PROFILES
): ModelCapabilityMetadata {
  const profile = resolveModelContextProfile(model, profiles)
  if (!profile && model && !warnedUnknownWindows.has(model)) {
    if (warnedUnknownWindows.size >= 128) warnedUnknownWindows.delete(warnedUnknownWindows.values().next().value!)
    warnedUnknownWindows.add(model)
    console.warn(`[kun] No context capacity registered for "${redactSecretText(model)}"; assuming a ` +
      `${DEFAULT_CONTEXT_WINDOW_TOKENS}-token window. Configure contextWindowTokens for the actual model, especially smaller windows.`)
  }
  return {
    id: model?.trim() || profile?.canonicalModel || 'auto',
    inputModalities: [...(profile?.inputModalities ?? DEFAULT_MODEL_INPUT_MODALITIES)],
    outputModalities: [...(profile?.outputModalities ?? DEFAULT_MODEL_OUTPUT_MODALITIES)],
    supportsToolCalling: profile?.supportsToolCalling ?? true,
    ...(typeof profile?.parallelTools === 'boolean' ? { parallelTools: profile.parallelTools } : {}),
    ...(typeof profile?.streaming === 'boolean' ? { streaming: profile.streaming } : {}),
    ...(typeof profile?.structuredOutput === 'boolean' ? { structuredOutput: profile.structuredOutput } : {}),
    evidence: profile?.evidence ?? metadataEvidence(profile ? { ...profile } : {}, 'adapter'),
    contextWindowTokens: profile?.contextWindowTokens ?? DEFAULT_CONTEXT_WINDOW_TOKENS,
    ...(profile?.maxInputTokens ? { maxInputTokens: profile.maxInputTokens } : {}),
    ...(profile?.supportsReasoning !== undefined ? { supportsReasoning: profile.supportsReasoning } : {}),
    ...(profile?.maxOutputTokens ? { maxOutputTokens: profile.maxOutputTokens } : {}),
    messageParts: [...(profile?.messageParts ?? DEFAULT_MODEL_MESSAGE_PARTS)],
    ...(profile?.reasoning ? { reasoning: copyReasoningCapability(profile.reasoning) } : {}),
    ...(profile?.pricing ? { pricing: { ...profile.pricing } } : {}),
    ...(profile?.serviceTiers ? { serviceTiers: [...profile.serviceTiers] } : {}),
    ...(profile?.endpointFormat ? { endpointFormat: profile.endpointFormat } : {}),
    ...(profile?.responsesMode ? { responsesMode: profile.responsesMode } : {})
  }
}

/**
 * Compatibility capabilities for provider catalogs written before
 * `modelCapabilities` became part of the shared runtime config. Explicit
 * provider profiles must be applied by the caller before this fallback.
 *
 * Keep this allowlist provider-aware: identical model ids can use different
 * reasoning fields when they are served by a first-party API or an aggregator.
 */
export function modelCapabilitiesForProviderModel(
  input: ProviderModelCapabilityInput,
  profiles: readonly ModelContextProfile[] = MODEL_CONTEXT_PROFILES
): ModelCapabilityMetadata {
  const model = input.model?.trim()
  const selected = resolveModelContextProfile(model, profiles, input)
  const candidate = modelCapabilitiesForModel(model, selected ? [selected] : [])
  const builtIn = scopeBuiltInModelCapability(input, candidate, Boolean(selected &&
    MODEL_CONTEXT_PROFILES.some((profile) => profile.canonicalModel === selected.canonicalModel)))
  const reasoning = providerReasoningCapability(input)
  const providerDefaults = providerDeclaredModelDefaults(input)
  const serviceTiers = providerServiceTiers(input)
  const mergedDefaults: Partial<ModelCapabilityMetadata> = {}
  const evidence = { ...builtIn.evidence ?? metadataEvidence({}, 'adapter') }
  if (providerDefaults) {
    for (const field of ['contextWindowTokens', 'inputModalities', 'outputModalities', 'messageParts', 'supportsToolCalling', 'supportsReasoning'] as const) {
      const currentStatus = evidence[field]?.status
      if (currentStatus === 'declared' || currentStatus === 'verified') continue
      const value = providerDefaults[field]
      if (value === undefined) continue
      Object.assign(mergedDefaults, { [field]: Array.isArray(value) ? [...value] : value })
      evidence[field] = { source: 'adapter', status: 'declared' }
    }
  }
  if (reasoning) evidence.reasoning = { source: 'adapter', status: 'declared' }
  if (serviceTiers) evidence.serviceTiers = { source: 'adapter', status: 'declared' }
  return {
    ...builtIn,
    ...mergedDefaults,
    evidence,
    ...(reasoning ? { reasoning: copyReasoningCapability(reasoning) } : {}),
    ...(serviceTiers ? { serviceTiers } : {})
  }
}

/** Scope inherited static profiles before compaction, UI budgets and requests consume them. */
export function modelContextProfilesForProvider(input: ProviderModelCapabilityInput,
  profiles: readonly ModelContextProfile[] = MODEL_CONTEXT_PROFILES): readonly ModelContextProfile[] {
  return profiles.map((profile) => {
    if (!MODEL_CONTEXT_PROFILES.some((builtIn) => builtIn.canonicalModel === profile.canonicalModel)) return profile
    const capability = modelCapabilitiesForModel(profile.canonicalModel, [profile])
    const scoped = scopeBuiltInModelCapability({ ...input, model: profile.canonicalModel }, capability, true)
    if (scoped === capability) return profile
    const base = { ...profile } as unknown as Record<string, unknown>
    for (const field of MODEL_METADATA_FIELDS) delete base[field]
    const { id: _id, ...facts } = scoped
    const capacity = scoped.contextWindowTokens ?? DEFAULT_CONTEXT_WINDOW_TOKENS
    return { ...base, ...facts, canonicalModel: profile.canonicalModel, modelIds: profile.modelIds,
      ...(implicitBuiltIns.has(profile) ? { unprovenBuiltIn: true as const } : {}),
      contextWindowTokens: capacity,
      softThreshold: Math.min(profile.softThreshold, Math.floor(capacity * 0.75)),
      hardThreshold: Math.min(profile.hardThreshold, Math.floor(capacity * 0.85)) }
  })
}

function providerServiceTiers(
  input: ProviderModelCapabilityInput
): ModelServiceTier[] | undefined {
  const presetSource = input.presetSource?.trim().toLowerCase() ?? ''
  const providerId = input.providerId?.trim().toLowerCase() ?? ''
  const codexSubscription =
    presetSource === 'codex' ||
    (!presetSource && /^codex(?:-\d+)?$/.test(providerId))
  if (!codexSubscription || (input.baseUrl && !providerPresetScopeMatches({ id: providerId, presetSource, baseUrl: input.baseUrl, kind: input.kind, endpointFormat: input.endpointFormat, endpoints: input.endpoints }))) return undefined
  const model = normalizeModelId(input.model).split('/').at(-1) ?? ''
  return CODEX_PRIORITY_SERVICE_TIER_MODELS.has(model) ? ['priority'] : undefined
}

export function safeProviderReasoningCapability(
  input: ProviderModelCapabilityInput,
  reasoningCapability: ModelReasoningCapabilityMetadata | undefined
): ModelReasoningCapabilityMetadata | undefined {
  const providerId = input.providerId?.trim().toLowerCase() ?? ''
  const presetSource = input.presetSource?.trim().toLowerCase() ?? ''
  const openCodeGo = presetSource === 'opencode-go' || /^opencode-go(?:-\d+)?$/u.test(providerId)
  if (!openCodeGo || reasoningCapability?.requestProtocol !== 'thinking-toggle-chat-completions') {
    return reasoningCapability
  }
  // OpenCode Go's aggregate endpoint does not advertise the generic thinking
  // toggle. Keeping this safety repair provider-scoped preserves explicit
  // thinking-toggle support for unrelated custom HTTP providers.
  return reasoning(['auto'], 'auto', 'none')
}

function providerReasoningCapability(
  input: ProviderModelCapabilityInput
): ModelReasoningCapabilityMetadata | undefined {
  const identityMatches = !input.baseUrl || providerPresetScopeMatches({ id: input.providerId, presetSource: input.presetSource, baseUrl: input.baseUrl, kind: input.kind, endpointFormat: input.endpointFormat, endpoints: input.endpoints })
  const provider = identityMatches ? `${input.providerId ?? ''} ${input.presetSource ?? ''}`.trim().toLowerCase() : ''
  const model = normalizeModelId(input.model)
  const endpoint = parseProviderEndpoint(input.baseUrl)

  if (
    (input.kind === 'agent-sdk' || provider.includes('claude-subscription')) &&
    (model.startsWith('claude-') ||
      model === 'sonnet' || model === 'opus' || model === 'haiku' || model === 'fable')
  ) {
    return reasoning(['low', 'medium', 'high', 'max'], 'high', 'anthropic-thinking')
  }
  if (isKimiK3Model(model, provider) && (provider.includes('kimi-code') || provider.includes('moonshot') ||
      providerHostMatches(endpoint, 'api.kimi.com') || providerHostMatches(endpoint, 'api.kimi.com.cn') ||
      providerHostMatches(endpoint, 'api.moonshot.ai') || providerHostMatches(endpoint, 'api.moonshot.cn'))) {
    return reasoning(['low', 'high', 'max'], 'high', 'openai-chat-completions')
  }
  if (
    (provider.includes('grok-subscription') || providerHostMatches(endpoint, 'cli-chat-proxy.grok.com')) &&
    (model === 'grok-4.5' || model.endsWith('/grok-4.5'))
  ) {
    return reasoning(['low', 'medium', 'high'], 'high', 'openai-responses')
  }
  if (
    (provider.includes('opencode-go') ||
      (providerHostMatches(endpoint, 'opencode.ai') && endpointPathStartsWith(endpoint, '/zen/go/'))) &&
    (model === 'grok-4.5' || model.endsWith('/grok-4.5'))
  ) {
    return reasoning(['low', 'medium', 'high'], 'medium', 'openai-chat-completions')
  }
  if (
    (provider.includes('xiaomi') || providerHostMatches(endpoint, 'xiaomimimo.com')) &&
    model.includes('mimo-')
  ) {
    return reasoning(['off', 'low', 'medium', 'high'], 'high', 'mimo-chat-completions')
  }
  if (
    (provider.includes('minimax') || providerHostMatches(endpoint, 'minimaxi.com') ||
      providerHostMatches(endpoint, 'minimax.io')) &&
    model.split('/').at(-1) === 'minimax-m3.1-flash'
  ) {
    return reasoning(['low', 'medium', 'high', 'xhigh', 'max'], 'max', 'anthropic-thinking')
  }
  if (
    (provider.includes('minimax') || providerHostMatches(endpoint, 'minimaxi.com') ||
      providerHostMatches(endpoint, 'minimax.io')) &&
    model.includes('minimax-m3')
  ) {
    return reasoning(['auto', 'off'], 'auto', 'anthropic-thinking')
  }
  if (
    (provider.includes('aliyun') || providerHostMatches(endpoint, 'dashscope.aliyuncs.com') ||
      providerHostMatches(endpoint, 'maas.aliyuncs.com')) &&
    (model.includes('qwq') || model.includes('qwen3-vl'))
  ) {
    return reasoning(['auto', 'off'], 'auto', 'qwen-chat-completions')
  }
  if (
    (provider.includes('tencentcloud') || providerHostMatches(endpoint, 'hunyuan.cloud.tencent.com') ||
      providerHostMatches(endpoint, 'lkeap.cloud.tencent.com')) &&
    model.includes('hunyuan-t1')
  ) {
    return reasoning(['auto', 'off'], 'auto', 'thinking-toggle-chat-completions')
  }
  if (
    (provider.includes('volcengine') || providerHostMatches(endpoint, 'volces.com')) &&
    model.includes('doubao-')
  ) {
    return reasoning(['auto', 'off'], 'auto', 'thinking-toggle-chat-completions')
  }
  if (isGeminiApiProvider(input, identityMatches, provider, endpoint)) {
    return geminiApiReasoningCapability(geminiApiModelBasename(model))
  }
  if (
    (provider === 'zenmux' || provider.includes('zenmux') || providerHostMatches(endpoint, 'zenmux.ai')) &&
    isKnownZenMuxReasoningModel(model)
  ) {
    return reasoning(['low', 'medium', 'high'], 'medium', 'openai-chat-completions')
  }
  return undefined
}

const GEMINI_API_HOST = 'generativelanguage.googleapis.com'
const GEMINI_NON_THINKING_VARIANT = /(?:^|-)(?:image|tts|native-audio|live|embedding|non-reasoning)(?:-|$)/u

function isExactGeminiApiUrl(value: string | undefined): boolean {
  const endpoint = parseProviderEndpoint(value)
  return endpoint?.hostname.toLowerCase().replace(/\.$/u, '') === GEMINI_API_HOST
}

function isGeminiApiProvider(
  input: ProviderModelCapabilityInput,
  identityMatches: boolean,
  scopedProvider: string,
  endpoint: URL | undefined
): boolean {
  if (
    input.kind === 'antigravity-cli' ||
    input.kind === 'gemini-cli-api' ||
    input.kind === 'gemini-code-assist'
  ) {
    return false
  }
  if (Object.values(input.endpoints ?? {}).some((url) => Boolean(url?.trim()) && !isExactGeminiApiUrl(url))) {
    return false
  }
  if (endpoint?.hostname.toLowerCase().replace(/\.$/u, '') === GEMINI_API_HOST) return true
  if (!identityMatches || input.baseUrl?.trim()) return false
  return scopedProvider.split(/\s+/u).some((token) => /^gemini-api(?:-\d+)?$/u.test(token))
}

function geminiApiModelBasename(model: string): string {
  return model.startsWith('models/') ? model.slice('models/'.length) : model
}

function geminiApiReasoningCapability(
  basename: string
): ModelReasoningCapabilityMetadata | undefined {
  if (!basename.startsWith('gemini-') || GEMINI_NON_THINKING_VARIANT.test(basename)) return undefined
  // Gemini 4 Neon and Hydrogen expose xhigh (default high); Carbon/Argon top out at high (default medium).
  if (/^gemini-4(?:\.\d+)?-(?:neon|hydrogen)(?:-|$)/u.test(basename)) {
    return reasoning(['low', 'medium', 'high', 'xhigh'], 'high', 'openai-chat-completions')
  }
  if (/^gemini-4(?:\.\d+)?-(?:carbon|argon)(?:-|$)/u.test(basename)) {
    return reasoning(['low', 'medium', 'high'], 'medium', 'openai-chat-completions')
  }
  if (/^gemini-4(?:\.\d+)?-/u.test(basename)) {
    return reasoning(['low', 'medium', 'high'], 'high', 'openai-chat-completions')
  }
  // Gemini 3.0 Pro rejects `medium` with HTTP 400 on both native and OpenAI-compat routes.
  if (/^gemini-3-pro(?:-|$)/u.test(basename)) {
    return reasoning(['low', 'high'], 'high', 'openai-chat-completions')
  }
  if (/^gemini-3(?:\.\d+)?-flash-lite(?:-|$)/u.test(basename)) {
    return reasoning(['low', 'medium', 'high'], 'low', 'openai-chat-completions')
  }
  if (/^gemini-3(?:\.\d+)?-/u.test(basename)) {
    return reasoning(['low', 'medium', 'high'], basename.includes('pro') ? 'high' : 'medium', 'openai-chat-completions')
  }
  if (/^gemini-2\.5-pro(?:-|$)/u.test(basename)) {
    return reasoning(['low', 'medium', 'high'], 'high', 'openai-chat-completions')
  }
  if (/^gemini-2\.5-flash(?:-|$)/u.test(basename)) {
    return {
      supportedEfforts: ['off', 'low', 'medium', 'high'],
      defaultEffort: basename.includes('flash-lite') ? 'off' : 'medium',
      requestProtocol: 'openai-chat-completions',
      effortMapping: { off: 'none', low: 'low', medium: 'medium', high: 'high' }
    }
  }
  return undefined
}

function providerDeclaredModelDefaults(
  input: ProviderModelCapabilityInput
): Partial<ModelCapabilityMetadata> | undefined {
  const identityMatches = !input.baseUrl || providerPresetScopeMatches({ id: input.providerId, presetSource: input.presetSource, baseUrl: input.baseUrl, kind: input.kind, endpointFormat: input.endpointFormat, endpoints: input.endpoints })
  const scopedProvider = identityMatches ? `${input.providerId ?? ''} ${input.presetSource ?? ''}`.trim().toLowerCase() : ''
  const endpoint = parseProviderEndpoint(input.baseUrl)
  if (!isGeminiApiProvider(input, identityMatches, scopedProvider, endpoint)) return undefined
  const basename = geminiApiModelBasename(normalizeModelId(input.model))
  if (!geminiApiReasoningCapability(basename)) return undefined
  return {
    contextWindowTokens: 1_048_576,
    inputModalities: ['text', 'image'],
    outputModalities: ['text'],
    messageParts: ['text', 'image_url'],
    supportsToolCalling: true,
    supportsReasoning: true
  }
}

function parseProviderEndpoint(value: string | undefined): URL | undefined {
  const normalized = value?.trim()
  if (!normalized) return undefined
  try {
    const endpoint = new URL(normalized)
    return endpoint.protocol === 'https:' || endpoint.protocol === 'http:'
      ? endpoint
      : undefined
  } catch {
    return undefined
  }
}

function providerHostMatches(endpoint: URL | undefined, expected: string): boolean {
  const hostname = endpoint?.hostname.toLowerCase().replace(/\.$/u, '')
  return hostname === expected || hostname?.endsWith(`.${expected}`) === true
}

function endpointPathStartsWith(endpoint: URL | undefined, prefix: string): boolean {
  return endpoint?.pathname.toLowerCase().startsWith(prefix) === true
}

function reasoning(
  supportedEfforts: ModelReasoningCapabilityMetadata['supportedEfforts'],
  defaultEffort: ModelReasoningCapabilityMetadata['defaultEffort'],
  requestProtocol: ModelReasoningCapabilityMetadata['requestProtocol']
): ModelReasoningCapabilityMetadata {
  return { supportedEfforts, defaultEffort, requestProtocol }
}

function isKnownZenMuxReasoningModel(model: string): boolean {
  if (model.includes('non-reasoning')) return false
  return [
    'deepseek-flash',
    'deepseek-chat',
    'deepseek-reasoner',
    'deepseek-r1',
    'deepseek-v3.2',
    'deepseek-v4',
    'glm-4.5',
    'glm-4.6',
    'glm-4.7',
    'glm-5',
    'grok-3-mini',
    'grok-4',
    'kimi-k2',
    'qwen3',
    'qwq',
    'o1',
    'o3',
    'o4',
    'gpt-5'
  ].some((needle) => model.includes(needle))
}

export function modelContextProfilesFromConfig(
  config?: ContextCompactionConfig | ModelConfig | ModelProfileConfigSource
): readonly ModelContextProfile[] {
  const byCanonical = new Map<string, ModelContextProfile>()
  for (const profile of MODEL_CONTEXT_PROFILES) {
    byCanonical.set(normalizeModelId(profile.canonicalModel), profile)
  }
  const profileGroups = modelProfileGroupsFromConfig(config)
  if (profileGroups.length === 0) return [...byCanonical.values()]
  for (const profiles of profileGroups) {
    for (const [modelId, rawProfile] of Object.entries(profiles)) {
      const canonicalModel = normalizeModelId(modelId)
      if (!canonicalModel) continue
      const current = byCanonical.get(canonicalModel)
      const next = mergeModelContextProfile(canonicalModel, current, rawProfile)
      byCanonical.set(canonicalModel, next)
    }
  }
  return [...byCanonical.values()]
}

function deepseekV4Profile(
  canonicalModel: string,
  modelIds: readonly string[]
): ModelContextProfile {
  return {
    canonicalModel,
    modelIds,
    contextWindowTokens: DEEPSEEK_V4_CONTEXT_WINDOW_TOKENS,
    softThreshold: Math.floor(DEEPSEEK_V4_CONTEXT_WINDOW_TOKENS * DEEPSEEK_V4_SOFT_THRESHOLD_RATIO),
    hardThreshold: Math.floor(DEEPSEEK_V4_CONTEXT_WINDOW_TOKENS * DEEPSEEK_V4_HARD_THRESHOLD_RATIO),
    inputModalities: DEFAULT_MODEL_INPUT_MODALITIES,
    outputModalities: DEFAULT_MODEL_OUTPUT_MODALITIES,
    supportsToolCalling: true,
    messageParts: DEFAULT_MODEL_MESSAGE_PARTS,
    reasoning: {
      supportedEfforts: ['off', 'high', 'max'],
      defaultEffort: 'max',
      requestProtocol: 'deepseek-chat-completions'
    }
  }
}

function glmReasoningProfile(
  canonicalModel: string,
  contextWindowTokens: number
): ModelContextProfile {
  return {
    canonicalModel,
    modelIds: [canonicalModel],
    contextWindowTokens,
    softThreshold: Math.floor(contextWindowTokens * DEEPSEEK_V4_SOFT_THRESHOLD_RATIO),
    hardThreshold: Math.floor(contextWindowTokens * DEEPSEEK_V4_HARD_THRESHOLD_RATIO),
    inputModalities: DEFAULT_MODEL_INPUT_MODALITIES,
    outputModalities: DEFAULT_MODEL_OUTPUT_MODALITIES,
    supportsToolCalling: true,
    messageParts: DEFAULT_MODEL_MESSAGE_PARTS,
    reasoning: copyReasoningCapability(GLM_REASONING)
  }
}

function codexReasoningProfile(
  canonicalModel: string,
  contextWindowTokens: number,
  responsesLite = false,
  imageInput = true
): ModelContextProfile {
  return {
    canonicalModel,
    modelIds: [canonicalModel],
    contextWindowTokens,
    softThreshold: Math.floor(contextWindowTokens * DEEPSEEK_V4_SOFT_THRESHOLD_RATIO),
    hardThreshold: Math.floor(contextWindowTokens * DEEPSEEK_V4_HARD_THRESHOLD_RATIO),
    inputModalities: imageInput ? ['text', 'image'] : DEFAULT_MODEL_INPUT_MODALITIES,
    outputModalities: DEFAULT_MODEL_OUTPUT_MODALITIES,
    supportsToolCalling: true,
    messageParts: imageInput ? ['text', 'image_url'] : DEFAULT_MODEL_MESSAGE_PARTS,
    reasoning: copyReasoningCapability(CODEX_RESPONSES_REASONING),
    ...(responsesLite ? { responsesMode: 'lite' as const } : {})
  }
}

function mergeModelContextProfile(
  canonicalModel: string,
  current: ModelContextProfile | undefined,
  input: ModelContextProfileConfig
): ModelContextProfile {
  const compaction = input.contextCompaction ?? {}
  const configuredContextWindowTokens = input.contextWindowTokens ?? current?.contextWindowTokens
  const softThreshold = compaction.softThreshold ?? input.softThreshold ?? thresholdFromWindow({
    contextWindowTokens: configuredContextWindowTokens,
    ratio: compaction.softRatio ?? input.softRatio,
    fallbackRatio: current
      ? current.softThreshold / current.contextWindowTokens
      : DEEPSEEK_V4_SOFT_THRESHOLD_RATIO,
    fallbackThreshold: current?.softThreshold
  })
  const hardThreshold = compaction.hardThreshold ?? input.hardThreshold ?? thresholdFromWindow({
    contextWindowTokens: configuredContextWindowTokens,
    ratio: compaction.hardRatio ?? input.hardRatio,
    fallbackRatio: current
      ? current.hardThreshold / current.contextWindowTokens
      : DEEPSEEK_V4_HARD_THRESHOLD_RATIO,
    fallbackThreshold: current?.hardThreshold
  })
  let contextWindowTokens =
    configuredContextWindowTokens ?? Math.max(softThreshold ?? 0, hardThreshold ?? 0)
  let resolvedSoftThreshold = softThreshold
  let resolvedHardThreshold = hardThreshold
  if (!contextWindowTokens && softThreshold === undefined && hardThreshold === undefined) {
    // A sparse provider profile (e.g. pricing or reasoning only) carries no
    // capacity information at all. Mirror the DEFAULT_CONTEXT_WINDOW_TOKENS
    // fallback used by modelCapabilitiesForModel instead of crashing serve
    // startup; models with a smaller window must set contextWindowTokens
    // explicitly.
    console.warn(
      `[kun] model context profile "${redactSecretText(canonicalModel)}" has no context ` +
      `window or thresholds; assuming a ${DEFAULT_CONTEXT_WINDOW_TOKENS} token window. ` +
      'Custom models with a smaller context window should configure contextWindowTokens explicitly.'
    )
    contextWindowTokens = DEFAULT_CONTEXT_WINDOW_TOKENS
    resolvedSoftThreshold = thresholdFromWindow({
      contextWindowTokens,
      ratio: compaction.softRatio ?? input.softRatio,
      fallbackRatio: DEEPSEEK_V4_SOFT_THRESHOLD_RATIO,
      fallbackThreshold: undefined
    })
    resolvedHardThreshold = thresholdFromWindow({
      contextWindowTokens,
      ratio: compaction.hardRatio ?? input.hardRatio,
      fallbackRatio: DEEPSEEK_V4_HARD_THRESHOLD_RATIO,
      fallbackThreshold: undefined
    })
  }
  if (!contextWindowTokens || !resolvedSoftThreshold || !resolvedHardThreshold) {
    throw new Error(`model context profile "${canonicalModel}" needs a context window or thresholds`)
  }
  if (resolvedHardThreshold < resolvedSoftThreshold) {
    throw new Error(`model context profile "${canonicalModel}" hard threshold must be >= soft threshold`)
  }
  const modelIds = uniqueModelIds([
    canonicalModel,
    ...(current?.modelIds ?? []),
    ...(input.aliases ?? [])
  ])
  const reasoning = input.reasoning ?? current?.reasoning
  const pricing = input.pricing ?? current?.pricing
  const serviceTiers = input.serviceTiers ?? current?.serviceTiers
  const endpointFormat = input.endpointFormat ?? current?.endpointFormat
  const responsesMode = input.responsesMode ?? current?.responsesMode
  const maxInputTokens = input.maxInputTokens ?? current?.maxInputTokens
  const supportsReasoning = input.supportsReasoning ?? current?.supportsReasoning
  const maxOutputTokens = input.maxOutputTokens ?? current?.maxOutputTokens
  return {
    canonicalModel,
    modelIds,
    contextWindowTokens,
    ...(maxInputTokens ? { maxInputTokens } : {}),
    ...(supportsReasoning !== undefined ? { supportsReasoning } : {}),
    ...(maxOutputTokens ? { maxOutputTokens } : {}),
    softThreshold: resolvedSoftThreshold,
    hardThreshold: resolvedHardThreshold,
    inputModalities: uniqueModelCapabilityValues(input.inputModalities ?? current?.inputModalities ?? DEFAULT_MODEL_INPUT_MODALITIES),
    outputModalities: uniqueModelCapabilityValues(input.outputModalities ?? current?.outputModalities ?? DEFAULT_MODEL_OUTPUT_MODALITIES),
    supportsToolCalling: input.supportsToolCalling ?? current?.supportsToolCalling ?? true,
    parallelTools: input.parallelTools ?? current?.parallelTools, streaming: input.streaming ?? current?.streaming,
    structuredOutput: input.structuredOutput ?? current?.structuredOutput,
    evidence: input.evidence ?? current?.evidence ?? metadataEvidence({ ...input }, 'user'),
    messageParts: uniqueModelCapabilityValues(input.messageParts ?? current?.messageParts ?? DEFAULT_MODEL_MESSAGE_PARTS),
    ...(reasoning
      ? { reasoning: copyReasoningCapability(reasoning) }
      : {}),
    ...(pricing ? { pricing: { ...pricing } } : {}),
    ...(serviceTiers ? { serviceTiers: [...serviceTiers] } : {}),
    ...(endpointFormat ? { endpointFormat } : {}),
    ...(responsesMode ? { responsesMode } : {})
  }
}

function copyReasoningCapability(
  reasoning: ModelReasoningCapabilityMetadata
): ModelReasoningCapabilityMetadata {
  return {
    ...reasoning,
    ...(reasoning.nativeEfforts ? { nativeEfforts: [...reasoning.nativeEfforts] } : {}),
    ...(reasoning.effortMapping ? { effortMapping: { ...reasoning.effortMapping } } : {}),
    supportedEfforts: [...reasoning.supportedEfforts],
    defaultEffort: reasoning.defaultEffort,
    requestProtocol: reasoning.requestProtocol
  }
}

function thresholdFromWindow(input: {
  contextWindowTokens: number | undefined
  ratio: number | undefined
  fallbackRatio: number
  fallbackThreshold: number | undefined
}): number | undefined {
  if (!input.contextWindowTokens) return input.fallbackThreshold
  return Math.floor(input.contextWindowTokens * (input.ratio ?? input.fallbackRatio))
}

function modelProfileGroupsFromConfig(
  config: ContextCompactionConfig | ModelConfig | ModelProfileConfigSource | undefined
): Array<Record<string, ModelContextProfileConfig>> {
  if (!config) return []
  if ('models' in config || 'contextCompaction' in config) {
    return [
      ...(config.contextCompaction?.modelProfiles ? [config.contextCompaction.modelProfiles] : []),
      ...(config.models?.profiles ? [config.models.profiles] : [])
    ]
  }
  if ('profiles' in config) {
    return config.profiles ? [config.profiles] : []
  }
  if ('modelProfiles' in config) {
    return config.modelProfiles ? [config.modelProfiles] : []
  }
  return []
}

function uniqueModelIds(values: readonly string[]): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const value of values) {
    const normalized = normalizeModelId(value)
    if (!normalized || seen.has(normalized)) continue
    seen.add(normalized)
    out.push(normalized)
  }
  return out
}

function uniqueModelCapabilityValues<T extends string>(values: readonly T[]): T[] {
  const out: T[] = []
  const seen = new Set<T>()
  for (const value of values) {
    if (seen.has(value)) continue
    seen.add(value)
    out.push(value)
  }
  return out
}

function normalizeModelId(model: string | undefined): string {
  const normalized = model?.trim().toLowerCase() ?? ''
  return normalized === 'auto' ? '' : normalized
}

function isKimiK3Model(model: string, provider: string): boolean {
  const basename = model.split('/').at(-1) ?? model
  if (
    basename === 'k3' ||
    basename.startsWith('k3-') ||
    basename === 'kimi-k3' ||
    basename.startsWith('kimi-k3-')
  ) {
    return true
  }
  if (!(provider.includes('kimi-code') || provider.includes('moonshot'))) return false
  return basename === 'k3' || basename.startsWith('k3-') || basename.includes('kimi-k3')
}
