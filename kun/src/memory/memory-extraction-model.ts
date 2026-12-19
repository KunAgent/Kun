import type { MemoryExtractionTarget, MemoryExtractionSettings, MemoryExtractionHarnessTarget } from '../contracts/agent-memory-extraction.js'
import { isModelConnectionProfileUsable, type ModelConnectionProfile, type ModelConnectionSnapshot } from '../contracts/model-connections.js'
import { LOCAL_MODEL_GATEWAY_PROVIDER_ID } from '../contracts/model-route-pool.js'
import { isRetiredOpenCodeFreeConnection } from '../services/model-connection-registry-usability.js'
import type { ModelCapabilityMetadata } from '../contracts/capabilities.js'
import type { ModelClient, ModelRequest, ModelStreamChunk } from '../ports/model-client.js'

export type MemoryModelDependencies = {
  memoryExtraction?: {
    settings: () => MemoryExtractionSettings | undefined
    assertProviderRevision: (revision: number) => Promise<void>
    harnessClient: (target: MemoryExtractionHarnessTarget, signal: AbortSignal) => Promise<ModelClient>
  }
  modelCapabilities?: (model: string, providerId?: string) => ModelCapabilityMetadata
  modelSnapshot?: () => Promise<ModelConnectionSnapshot>
  unsupportedProviderIds?: () => string[]
}

export type MemoryExtractionBinding = {
  model: string
  providerId?: string
  accountId?: string
  target?: MemoryExtractionTarget
  fallback?: MemoryExtractionTarget
}

export function selectedMemoryBinding(deps: MemoryModelDependencies): MemoryExtractionBinding | undefined {
  const settings = deps.memoryExtraction?.settings()
  if (settings?.mode !== 'custom') return undefined
  return { ...memoryTargetBinding(settings.primary), target: settings.primary, fallback: settings.fallback }
}

export function memoryTargetBinding(target: MemoryExtractionTarget) {
  return { model: target.model, accountId: target.accountId,
    providerId: target.kind === 'provider' ? target.providerId : `harness:${target.harnessId}` }
}

// Catalog and dispatch must agree. Never treat an Agent SDK, gateway or CLI
// connection as an ordinary HTTP model: those require a dedicated adapter.
function usable(deps: MemoryModelDependencies, provider: ModelConnectionProfile) {
  return provider.kind === 'http' && provider.id !== LOCAL_MODEL_GATEWAY_PROVIDER_ID &&
    !deps.unsupportedProviderIds?.().includes(provider.id) && !isRetiredOpenCodeFreeConnection(provider) &&
    isModelConnectionProfileUsable(provider)
}
function capabilities(deps: MemoryModelDependencies, provider: ModelConnectionProfile, model: string) {
  const stored = provider.modelCapabilities?.[model]
  const resolved = deps.modelCapabilities?.(model, provider.id)
  const metadata = stored ?? resolved
  if (metadata && (!metadata.inputModalities.includes('text') || !metadata.outputModalities.includes('text'))) return null
  const reasoning = stored?.reasoning ?? resolved?.reasoning
  return { reasoning: metadata?.supportsReasoning === false || reasoning?.requestProtocol === 'none' ? undefined : reasoning,
    serviceTiers: stored?.serviceTiers ?? resolved?.serviceTiers ?? [] }
}
export async function memoryProviderModels(deps: MemoryModelDependencies) {
  const snapshot = await deps.modelSnapshot?.()
  return snapshot?.providers.filter((profile) => usable(deps, profile)).flatMap((profile) =>
    profile.models.flatMap((model) => {
      const info = capabilities(deps, profile, model)
      return info ? [{ model, providerId: profile.id, accountId: profile.accountId,
        providerLabel: profile.name, presetSource: profile.presetSource, ...info }] : []
    })) ?? []
}

export function memoryTargetTimeoutMs(target?: MemoryExtractionTarget) {
  if (!target) return 20_000
  const deep = ['high', 'xhigh', 'max'].includes(target.reasoningEffort ?? '')
  return target.kind === 'harness' ? (deep ? 120_000 : 75_000) : (deep ? 90_000 : 45_000)
}

/** Recheck permission at the transport boundary, including after asynchronous login checks. */
export async function memoryModel(deps: MemoryModelDependencies, snapshot: MemoryExtractionBinding,
  target: MemoryExtractionTarget | undefined, signal: AbortSignal, client?: ModelClient) {
  const route = deps.memoryExtraction
  const assertCurrent = () => {
    signal.throwIfAborted()
    const settings = route?.settings()
    if (settings?.mode === 'custom'
      ? !snapshot.target || JSON.stringify(settings.primary) !== JSON.stringify(snapshot.target) ||
        JSON.stringify(settings.fallback) !== JSON.stringify(snapshot.fallback)
      : snapshot.target !== undefined || target !== undefined) throw new Error('memory_model_unavailable')
  }
  assertCurrent()
  if (target?.kind === 'harness' && route) {
    const client = await route.harnessClient(target, signal)
    assertCurrent()
    return { client, beforeProviderDispatch: assertCurrent }
  }
  if (!client) throw new Error('memory_model_unavailable')
  if (!target) return { client, beforeProviderDispatch: assertCurrent }
  if (!route || target.kind !== 'provider') throw new Error('memory_model_unavailable')
  const catalog = await deps.modelSnapshot?.()
  const provider = catalog?.providers.find((entry) => entry.id === target.providerId && entry.accountId === target.accountId)
  if (!catalog || !provider || !usable(deps, provider) || !provider.models.includes(target.model)) throw new Error('memory_model_unavailable')
  const info = capabilities(deps, provider, target.model)
  if (!info || (target.reasoningEffort && !info.reasoning?.supportedEfforts.includes(target.reasoningEffort)) ||
      (target.serviceTier && !info.serviceTiers.includes(target.serviceTier))) throw new Error('memory_model_unavailable')
  const beforeProviderDispatch: ModelRequest['beforeProviderDispatch'] = async () => {
    await route.assertProviderRevision(catalog.revision)
    assertCurrent()
  }
  await beforeProviderDispatch()
  return { client, beforeProviderDispatch }
}

/** Never persist the provider message, credentials, response body or prompt. Also handles legacy jobs. */
export function memoryErrorCode(error: unknown) {
  const text = error instanceof Error ? error.message : String(error)
  if (/quota|usage[_ -]?limit|insufficient[_ -]?(credit|funds|balance)|credit[_ -]?balance|billing|额度|余额不足/i.test(text)) return 'memory_quota_exhausted'
  if (/\b429\b|rate[_ -]?limit|too many requests|限流/i.test(text)) return 'memory_rate_limited'
  if (/\b40[13]\b|auth|invalid[_ -]?api[_ -]?key|login required|登录/i.test(text)) return 'memory_auth_required'
  if (/timeout|timed out|超时/i.test(text)) return 'memory_timeout'
  if (/invalid_output|output exceeds|attempted a tool call/i.test(text)) return 'memory_invalid_output'
  if (/model[_ -]unavailable|model.*(not found|unavailable)|no model|selected model|route unavailable|unsupported|\b404\b/i.test(text)) return 'memory_model_unavailable'
  return 'memory_extraction_failed'
}
export function memoryStreamError(chunk: Extract<ModelStreamChunk, { kind: 'error' }>) {
  const f = chunk.failure
  return memoryErrorCode([f?.category, f?.reason, f?.httpStatus, f?.providerCode, chunk.code, chunk.message].join(' '))
}
