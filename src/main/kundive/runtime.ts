import { z } from 'zod'
import { KundiveStepRequestSchema, type KundiveStepRequest } from '../../../kun/src/contracts/kundive-step'
import { isModelConnectionProfileUsable, ModelConnectionSnapshotSchema } from '../../../kun/src/contracts/model-connections'
import { capabilityFieldKnown } from '../../../kun/src/contracts/model-metadata-evidence'
import { LOCAL_MODEL_GATEWAY_PROVIDER_ID, NESTED_ROUTE_PROVIDER_ID } from '../../../kun/src/contracts/model-route-pool'
import { isComposerChatModelId } from '../../shared/app-settings-provider-core'
import { KUNDIVE_LIVE_MODELS, type KundiveLiveAccount, type KundiveModel, type KundiveSelection } from '../../shared/kundive'
import { directLiveModel } from './live'
import type { RuntimeRequestLease } from '../runtime/kun-adapter'

const identifier = (limit: number) => z.string().min(1).max(limit).refine(id => id === id.trim() && !/[\p{Cc}\p{Cf}]/u.test(id))
export const selectionSchema = z.object({ providerId: identifier(128), accountId: identifier(128), model: identifier(512) }).strict()
export const sameSelection = (a: KundiveSelection, b: KundiveSelection) =>
  a.providerId === b.providerId && a.accountId === b.accountId && a.model === b.model

export function catalogFromSnapshot(input: unknown) {
  const { providers, revision, metadataRevision } = ModelConnectionSnapshotSchema.parse(input)
  const counts = new Map<string, number>()
  for (const provider of providers) {
    const key = provider.id.trim().toLowerCase()
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  const models: KundiveModel[] = []
  const liveAccounts: KundiveLiveAccount[] = []
  for (const provider of providers) {
    const { id, name, kind, accountId } = provider
    const key = id.toLowerCase()
    if (counts.get(key) !== 1 || key === LOCAL_MODEL_GATEWAY_PROVIDER_ID || key === NESTED_ROUTE_PROVIDER_ID ||
        (kind !== 'http' && kind !== 'gemini-code-assist') || !isModelConnectionProfileUsable(provider)) continue
    // Live is not a chat model. Do not infer availability from vision or ASR.
    const liveModel = directLiveModel(provider)
    if (liveModel && provider.authType === 'api-key' && provider.credentialStatus === 'ready' &&
        !provider.customHeaderNames?.length && !provider.generatedHeaderNames?.length &&
        selectionSchema.safeParse({ providerId: id, accountId, model: liveModel }).success) {
      liveAccounts.push({ providerId: id, accountId, name, model: liveModel })
    }
    for (const model of new Set([provider.selectedModel, ...provider.models])) {
      if (!model || model === '*' || !isComposerChatModelId(model, [...KUNDIVE_LIVE_MODELS]) || /(^|[/_.:-])transcrib(e|ing)([/_.:-]|$)/i.test(model)) continue
      const selected = selectionSchema.safeParse({ providerId: id, accountId, model })
      if (!selected.success) continue
      const cap = provider.modelCapabilities?.[model]
      const known = cap && capabilityFieldKnown(cap, 'inputModalities')
      if (cap && (cap.id !== model || (known && !cap.inputModalities.includes('text')) ||
          (capabilityFieldKnown(cap, 'outputModalities') && !cap.outputModalities.includes('text')))) continue
      const vision = Boolean(cap && known && !cap.evidence?.inputModalities?.stale && cap.inputModalities.includes('image'))
      models.push({ ...selected.data, name, vision })
    }
  }
  return { models, liveAccounts, revision, metadataRevision }
}

// Unlike the general bridge, never follow redirects, retry, rebind, or include a response body in errors.
async function localRequest(lease: RuntimeRequestLease, signal: AbortSignal, step?: KundiveStepRequest): Promise<unknown> {
  signal.throwIfAborted()
  const { baseUrl, runtimeToken } = lease
  if (!/^http:\/\/(127\.0\.0\.1|\[::1\]):[1-9]\d{0,4}$/.test(baseUrl) || new URL(baseUrl).origin !== baseUrl ||
      typeof runtimeToken !== 'string' || !/^[\x21-\x7e]+$/.test(runtimeToken)) throw new Error('unavailable')
  const url = baseUrl + (step ? '/v1/internal/kundive-step' : '/v1/model-connections')
  const res = await fetch(url, {
    method: step ? 'POST' : 'GET', redirect: 'error', cache: 'no-store', credentials: 'omit',
    headers: { Authorization: `Bearer ${runtimeToken}`, 'Content-Type': 'application/json', Accept: 'application/json' },
    body: step ? JSON.stringify(step) : undefined,
    signal: AbortSignal.any([signal, AbortSignal.timeout(step ? 30_000 : 10_000)])
  })
  if (!res.ok || res.redirected) {
    await res.body?.cancel()
    throw new Error('model')
  }
  const data: unknown = await res.json()
  signal.throwIfAborted()
  return data
}

export async function readCatalog(lease: RuntimeRequestLease, signal: AbortSignal) {
  return { ...catalogFromSnapshot(await localRequest(lease, signal)), lease }
}
export type Catalog = Awaited<ReturnType<typeof readCatalog>>

export function sameCatalog(a: Catalog, b: Catalog): boolean {
  return a.revision === b.revision && a.metadataRevision === b.metadataRevision &&
    a.lease.baseUrl === b.lease.baseUrl && a.lease.runtimeToken === b.lease.runtimeToken &&
    a.lease.runtimeInstanceId === b.lease.runtimeInstanceId
}

export async function requestStep(catalog: Catalog, selection: KundiveSelection, request: KundiveStepRequest, signal: AbortSignal) {
  // The isolated panel cannot supply the metadata revision. Pin the catalog it saw, not
  // whatever connection happens to be current when Runtime receives the frame.
  const input = KundiveStepRequestSchema.safeParse({ ...request, metadataRevision: catalog.metadataRevision })
  const model = catalog.models.find(entry => sameSelection(entry, selection))
  if (!input.success || input.data.revision !== catalog.revision || !model || !sameSelection(input.data, model) ||
      (input.data.image && !model.vision)) throw new Error('model')
  const result = await localRequest(catalog.lease, signal, input.data)
  const parsed = z.object({ ok: z.literal(true), text: z.string().min(1).max(65536) }).strict().safeParse(result)
  if (!parsed.success) throw new Error('model')
  return parsed.data.text
}
