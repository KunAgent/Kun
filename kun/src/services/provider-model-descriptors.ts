import { metadataEvidence, MODEL_METADATA_FIELDS } from '../contracts/model-metadata-evidence.js'
import type { ModelCapabilityMetadata, ModelReasoningCapabilityMetadata, ModelReasoningEffort, ModelServiceTier } from '../contracts/capabilities-core.js'
import { MAX_MODEL_CONTEXT_WINDOW_TOKENS, MAX_MODEL_OUTPUT_TOKENS } from '../contracts/capabilities-core.js'

export type DiscoveredModelProfile = Partial<Omit<ModelCapabilityMetadata, 'id'>> & {
  name?: string
  metadataIssues?: Array<{ field: string; code: 'invalid'; rawValue?: number }>
}
export type DiscoveredModelDetails = {
  displayName?: string
  description?: string
  aliases?: string[]
  parameters?: Array<{ id: string; displayName?: string; values: Array<{ value: string; displayName?: string }> }>
  variants?: Array<{ displayName: string; isDefault?: boolean; params: Array<{ id: string; value: string }> }>
}
export type ModelDiscoveryResult = {
  models: string[]
  account?: Record<string, string>
  modelProfiles: Record<string, DiscoveredModelProfile>
  modelDetails?: Record<string, DiscoveredModelDetails>
  source: 'provider' | 'manual' | 'preset'
  lastAttemptStatus: 'success' | 'fallback'
  stale?: boolean
}

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
const STANDARD_EFFORTS: Record<string, ModelReasoningEffort> = {
  auto: 'auto', none: 'off', off: 'off', minimal: 'low', low: 'low', medium: 'medium', high: 'high', xhigh: 'max', max: 'max'
}

/** Preserve wire values separately; choosing max must not turn Codex xhigh into low. */
export function parseNativeReasoning(values: unknown, defaultValue: unknown,
  protocol: ModelReasoningCapabilityMetadata['requestProtocol'], allowPersistent = false): ModelReasoningCapabilityMetadata | undefined {
  const EFFORTS: Record<string, ModelReasoningEffort> = allowPersistent && protocol === 'openai-responses'
    ? { ...STANDARD_EFFORTS, persistent: 'persistent' } : STANDARD_EFFORTS
  if (!Array.isArray(values)) return undefined
  const native = [...new Set(values.slice(0, 32).flatMap((entry) => {
    const value = typeof entry === 'string' ? entry : record(entry).effort
    return typeof value === 'string' && value.trim().length > 0 && value.length <= 64 ? [value] : []
  }))]
  const known = [...new Set(native.flatMap((value) => EFFORTS[value] ? [EFFORTS[value]] : []))]
  const supported: ModelReasoningEffort[] = known.length ? known : ['auto']
  const nativeDefault = typeof defaultValue === 'string' && native.includes(defaultValue) ? defaultValue : undefined
  const mapping = Object.fromEntries(known.map((effort) => [effort,
    nativeDefault && EFFORTS[nativeDefault] === effort ? nativeDefault :
      native.includes(effort) ? effort : [...native].sort().find((value) => EFFORTS[value] === effort)!]))
  return { supportedEfforts: supported, defaultEffort: (nativeDefault && EFFORTS[nativeDefault]) || supported[0],
    requestProtocol: protocol, nativeEfforts: native, ...(nativeDefault ? { nativeDefaultEffort: nativeDefault } : {}), effortMapping: mapping }
}

/** Only explicit provider fields become observations; absent capabilities remain absent. */
export function parseProviderModelDescriptor(value: unknown, protocol: ModelReasoningCapabilityMetadata['requestProtocol'] = 'none', codexSubscription = false): DiscoveredModelProfile {
  const row = record(value), limits = record(row.limit), profile: DiscoveredModelProfile = {}
  const issues: NonNullable<DiscoveredModelProfile['metadataIssues']> = []
  if (typeof row.name === 'string' && row.name.trim() && row.name.length <= 256) profile.name = row.name.trim()
  const numbers = [
    ['contextWindowTokens', row.context_window ?? row.context_length ?? row.contextWindowTokens ?? limits.context, MAX_MODEL_CONTEXT_WINDOW_TOKENS],
    ['maxInputTokens', row.max_input_tokens ?? row.maxInputTokens ?? limits.input, MAX_MODEL_CONTEXT_WINDOW_TOKENS],
    ['maxOutputTokens', row.max_output_tokens ?? row.maxOutputTokens ?? limits.output, MAX_MODEL_OUTPUT_TOKENS]
  ] as const
  for (const [field, raw, max] of numbers) {
    if (raw === undefined) continue
    if (typeof raw === 'number' && Number.isSafeInteger(raw) && raw > 0 && raw <= max) profile[field] = raw
    else issues.push({ field, code: 'invalid', ...(typeof raw === 'number' && Number.isFinite(raw) ? { rawValue: raw } : {}) })
  }
  for (const [field, value] of [
    ['supportsToolCalling', row.supports_tools ?? row.supportsToolCalling ?? row.tool_call],
    ['supportsReasoning', typeof row.supports_reasoning === 'boolean' ? row.supports_reasoning : row.reasoning],
    ['parallelTools', row.parallel_tool_calls], ['streaming', row.streaming], ['structuredOutput', row.structured_output]
  ] as const) if (typeof value === 'boolean') profile[field] = value
  const modalities = record(row.modalities)
  for (const [field, value] of [
    ['inputModalities', row.input_modalities ?? modalities.input],
    ['outputModalities', row.output_modalities ?? modalities.output]
  ] as const) {
    if (!Array.isArray(value)) continue
    const parsed = [...new Set(value.filter((item): item is 'text' | 'image' => item === 'text' || item === 'image'))]
    if (parsed.length || value.length === 0) profile[field] = parsed
  }
  if (profile.inputModalities) profile.messageParts = profile.inputModalities.length === 0 ? [] : profile.inputModalities.includes('image') ? ['text', 'image_url'] : ['text']
  const effort = record(row.effort)
  const hasEffortLevels = Array.isArray(effort.supported_levels)
  const reasoningProtocol = hasEffortLevels && protocol === 'openai-chat-completions'
    ? 'deepseek-chat-completions'
    : protocol
  const parsedReasoning = parseNativeReasoning(
    row.supported_reasoning_levels ?? row.reasoning_efforts ?? effort.supported_levels,
    row.default_reasoning_level ?? row.default_reasoning_effort ?? effort.default_level,
    reasoningProtocol,
    codexSubscription && profile.supportsReasoning !== false && Array.isArray(row.supported_reasoning_levels)
  )
  const reasoning = parsedReasoning && hasEffortLevels && parsedReasoning.requestProtocol === 'deepseek-chat-completions' &&
    !parsedReasoning.supportedEfforts.includes('off')
    ? {
        ...parsedReasoning,
        supportedEfforts: ['off', ...parsedReasoning.supportedEfforts] as ModelReasoningEffort[],
        effortMapping: { ...(parsedReasoning.effortMapping ?? {}), off: 'off' }
      }
    : parsedReasoning
  if (reasoning) {
    profile.reasoning = reasoning
    if (profile.supportsReasoning === undefined && reasoning.nativeEfforts?.length) {
      profile.supportsReasoning = reasoning.nativeEfforts.some((effort) => effort !== 'off' && effort !== 'none')
    }
  }
  const serviceTiers = discoveredServiceTiers(row)
  if (serviceTiers) profile.serviceTiers = serviceTiers
  if (issues.length) profile.metadataIssues = issues
  profile.evidence = metadataEvidence(profile, 'provider', new Date().toISOString())
  for (const field of MODEL_METADATA_FIELDS) if (profile[field] !== undefined) {
    const fact = profile.evidence[field]!
    fact.sourceId = 'provider-models'; fact.match = 'exact'
    const paths: Record<string, string[]> = { contextWindowTokens: ['context_window', 'context_length', 'contextWindowTokens'],
      maxInputTokens: ['max_input_tokens', 'maxInputTokens'], maxOutputTokens: ['max_output_tokens', 'maxOutputTokens'],
      reasoning: ['supported_reasoning_levels', 'reasoning_efforts', 'effort.supported_levels'],
      supportsReasoning: ['supports_reasoning', 'reasoning'],
      supportsToolCalling: ['supports_tools', 'supportsToolCalling', 'tool_call'] }
    fact.fieldPath = paths[field]?.find((path) => field === 'reasoning'
      ? (path === 'effort.supported_levels' ? hasEffortLevels : Array.isArray(row[path]))
      : row[path] === profile[field]) ??
      (field === 'contextWindowTokens' ? 'limit.context' : field === 'maxInputTokens' ? 'limit.input' : field === 'maxOutputTokens' ? 'limit.output' : field)
  }
  return profile
}

const CODEX_DEFAULT_REASONING_LEVELS = ['low', 'medium', 'high', 'xhigh']
const DISCOVERED_SERVICE_TIERS = ['priority', 'flex', 'ultrafast'] as const

/**
 * Codex advertises speed on `service_tiers` (`priority` is Fast, `ultrafast`
 * is Ultrafast). `additional_speed_tiers` is the older list and only applies
 * when `service_tiers` itself is absent; an empty `service_tiers` array is an
 * explicit "no tiers" answer. `fast` is the legacy alias of `priority`.
 */
function discoveredServiceTiers(row: Record<string, unknown>): ModelServiceTier[] | undefined {
  const source = row.service_tiers
  if (!Array.isArray(source)) {
    // Codex uses the deprecated list for Fast only, never for Ultrafast.
    if (!Array.isArray(row.additional_speed_tiers)) return undefined
    return row.additional_speed_tiers.some((tier) => tier === 'fast' || tier === 'priority') ? ['priority'] : []
  }
  return [...new Set(source.flatMap((value) => {
    const raw = typeof value === 'string' ? value : record(value).id
    const id = typeof raw === 'string' ? raw.trim() : ''
    const canonical = id === 'fast' ? 'priority' : id
    return (DISCOVERED_SERVICE_TIERS as readonly string[]).includes(canonical) ? [canonical as ModelServiceTier] : []
  }))]
}

export function parseCodexModelDescriptors(body: string): ModelDiscoveryResult {
  const root = record(JSON.parse(body))
  if (!Array.isArray(root.models)) throw new Error('Invalid Codex catalog')
  const profiles: Record<string, DiscoveredModelProfile> = Object.create(null)
  for (const value of root.models.slice(0, 2_000)) {
    const row = record(value)
    if (typeof row.slug !== 'string' || row.visibility !== 'list') continue
    const id = row.slug.trim()
    if (!id || id.length > 512 || profiles[id]) continue
    const profile = parseProviderModelDescriptor(row, 'openai-responses', true)
    if (row.use_responses_lite === true) profile.responsesMode = 'lite'
    // Keep numeric timing only. Catalog text is not trusted developer guidance.
    if (profile.reasoning?.supportedEfforts.includes('persistent')) {
      const budget = record(record(row.model_messages).persistent_turn_budget)
      const valid = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n > 0 && n <= 0xffffffff
      if (valid(budget.budget_seconds)) profile.reasoning.persistentBudget = {
        seconds: budget.budget_seconds,
        ...(valid(budget.refresh_interval_seconds) ? { refreshSeconds: budget.refresh_interval_seconds } : {})
      }
    }
    // Newer catalog rows can omit the level list; Responses accepts these for every listed model, so don't leave the picker on Auto alone.
    if (!profile.reasoning && profile.supportsReasoning !== false) {
      profile.reasoning = parseNativeReasoning(CODEX_DEFAULT_REASONING_LEVELS, 'medium', 'openai-responses')
      profile.supportsReasoning ??= true
      profile.evidence!.reasoning = { source: 'adapter', status: 'declared', sourceId: 'codex-models', fieldPath: 'default_reasoning_levels', match: 'exact', observedAt: new Date().toISOString() }
    }
    if (typeof row.max_context_window === 'number' && Number.isSafeInteger(row.max_context_window) &&
        row.max_context_window > (profile.contextWindowTokens ?? 0) && row.max_context_window <= MAX_MODEL_CONTEXT_WINDOW_TOKENS) {
      profile.conditionalCapabilities = [{ condition: 'provider-extension', contextWindowTokens: row.max_context_window }]
    }
    if (profile.conditionalCapabilities) profile.evidence!.conditionalCapabilities = { source: 'provider', status: 'declared', sourceId: 'codex-models', fieldPath: 'max_context_window', match: 'exact', observedAt: new Date().toISOString() }
    profiles[id] = profile
  }
  return { models: Object.keys(profiles), modelProfiles: profiles, source: 'provider', lastAttemptStatus: 'success' }
}
