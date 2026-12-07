import { HARNESS_ACCOUNT_SOURCES, type ManagedHarnessAccountId } from '../contracts/harness-accounts.js'
import { loadCursorSubscriptionCatalog } from '../harness/cursor-subscription-catalog.js'
import { discoverClaudeSdkModels } from './native-provider-model-catalog.js'
import { requireProfile, type ModelConnectionRegistry } from './model-connection-registry-core.js'

/** Discovery for a named account must never fall back to the system login or an HTTP provider key. */
export async function discoverHarnessAccountModels(registry: ModelConnectionRegistry, owner: ManagedHarnessAccountId,
  id: string, signal: AbortSignal): Promise<string[]> {
  const document = await registry['readDocumentForCredentialConsumer'](id)
  const account = requireProfile(document, id)
  if (account.kind !== HARNESS_ACCOUNT_SOURCES[owner].kind || document.credentialTransactions[id]) throw new Error('Agent account unavailable')
  const key = account.credentialRef ? (await registry['options'].credentials.get(account.credentialRef))?.apiKey
    : account.credentialSourceId ? (await registry['options'].resolveCredentialSource?.(account.credentialSourceId))?.apiKey : undefined
  if (!key?.trim()) throw new Error('Agent account credential unavailable')
  const bounded = AbortSignal.any([signal, AbortSignal.timeout(30_000)])
  const models = owner === 'cursor'
    ? ['auto', ...(await loadCursorSubscriptionCatalog({ apiKey: key, refresh: true, signal: bounded })).map((entry) => entry.id)]
    : (await discoverClaudeSdkModels({ apiKey: key, signal: bounded })).models
  if (!models.length) throw new Error('Agent returned no models')
  return [...new Set(models)].slice(0, 500)
}
