import { HARNESS_ACCOUNT_SOURCES, type ManagedHarnessAccountId } from '../contracts/harness-accounts.js'
import { loadCursorSubscriptionCatalog } from '../harness/cursor-subscription-catalog.js'
import { AgentSdkModelProbe } from '../harness/agent-sdk-model-probe.js'
import { claudeCodeSdkExecutable } from '../harness/claude-code-executable.js'
import { CLAUDE_CODE_DEFINITION } from '../harness/providers/claude-code.js'
import type { HarnessModelCatalog } from '../contracts/harness-models.js'
import { requireProfile, type ModelConnectionRegistry } from './model-connection-registry-core.js'

/** Discovery for a named account must never fall back to the system login or an HTTP provider key. */
export async function discoverHarnessAccountModels(registry: ModelConnectionRegistry, owner: ManagedHarnessAccountId,
  id: string, signal: AbortSignal, claudeProbe?: AgentSdkModelProbe): Promise<HarnessModelCatalog> {
  const document = await registry['readDocumentForCredentialConsumer'](id)
  const account = requireProfile(document, id)
  if (account.kind !== HARNESS_ACCOUNT_SOURCES[owner].kind || document.credentialTransactions[id]) throw new Error('Agent account unavailable')
  const key = account.credentialRef ? (await registry['options'].credentials.get(account.credentialRef))?.apiKey
    : account.credentialSourceId ? (await registry['options'].resolveCredentialSource?.(account.credentialSourceId))?.apiKey : undefined
  if (!key?.trim()) throw new Error('Agent account credential unavailable')
  const bounded = AbortSignal.any([signal, AbortSignal.timeout(30_000)])
  const catalog = owner === 'cursor'
    ? { models: ['auto', ...(await loadCursorSubscriptionCatalog({ apiKey: key, refresh: true, signal: bounded })).map((entry) => entry.id)], modelInfo: [] }
    : await (claudeProbe ?? new AgentSdkModelProbe({ binaryPath: () => claudeCodeSdkExecutable() }))
        .probeAccountCatalog(CLAUDE_CODE_DEFINITION, key, bounded)
  const models = [...new Set(catalog.models)].slice(0, 500)
  if (!models.length) throw new Error('Agent returned no models')
  return { models, modelInfo: catalog.modelInfo.filter((entry) => models.includes(entry.id)) }
}
