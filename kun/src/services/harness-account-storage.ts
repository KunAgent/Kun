import { join } from 'node:path'
import { harnessOwnsAccountKind } from '../contracts/harness-accounts.js'
import { assertProviderConfigurationUrls } from '../contracts/provider-safe-url.js'
import { AtomicJsonFile, assertManagerAtomicJsonPath } from '../extensions/atomic-json.js'
import { PROVIDER_REGISTRY_FILE, upgradeProviderRegistry, migrateProviderRegistry } from './provider-registry-migration.js'
import { upgradeRegistryProxyRouting } from './model-connection-registry-proxy.js'
import { protectLegacyRegistryHeaders } from './provider-legacy-header-migration.js'
import { effectiveProviderConfiguration } from './provider-effective-configuration.js'
import type { ExtensionCredentialStore } from './extension-credential-store.js'
import { ModelConnectionConflictError, RegistryDocumentSchema, credentialReferenceIsLive, emptyDocument, type ModelConnectionRegistry, type RegistryDocument } from './model-connection-registry-core.js'

type Stored = RegistryDocument & { harnessAccounts?: RegistryDocument }
export type ConnectionFile = Pick<AtomicJsonFile<RegistryDocument>, 'path' | 'read' | 'update'>

function validate(value: unknown): RegistryDocument {
  const upgraded = upgradeProviderRegistry(upgradeRegistryProxyRouting(value))
  assertProviderConfigurationUrls(upgraded)
  return RegistryDocumentSchema.parse(upgraded)
}

function separateLegacyAccounts(providers: RegistryDocument): Stored {
  const ids = Object.keys(providers.profiles).filter((id) => harnessOwnsAccountKind(providers.profiles[id].kind))
  if (!ids.length) return providers
  const accounts = emptyDocument()
  for (const id of ids) {
    accounts.profiles[id] = providers.profiles[id]
    delete providers.profiles[id]
    const configuration = providers.configuration.connections[id]
    if (configuration) {
      accounts.configuration.connections[id] = { enabled: effectiveProviderConfiguration(accounts.profiles[id], providers.configuration).enabled, inherit: [], manualModels: [] }
      delete providers.configuration.connections[id]
    }
    const transaction = providers.credentialTransactions[id]
    if (transaction) {
      accounts.credentialTransactions[id] = transaction
      delete providers.credentialTransactions[id]
    }
  }
  for (const [ref, entry] of Object.entries(providers.credentialRefCleanup)) {
    if (!credentialReferenceIsLive(accounts, ref)) continue
    accounts.credentialRefCleanup[ref] = entry
    delete providers.credentialRefCleanup[ref]
  }
  if (providers.defaultProviderId && ids.includes(providers.defaultProviderId)) {
    delete providers.defaultProviderId
    delete providers.defaultAccountId
    delete providers.defaultModel
  }
  providers.routePools = providers.routePools.flatMap((pool) => {
    const targets = pool.targets.filter((entry) => !ids.includes(entry.providerId))
    if (targets.length === pool.targets.length) return [pool]
    if (!targets.length) return []
    const retained = new Set(targets.map((entry) => entry.id))
    return [{ ...pool, targets, pick: pool.pick && retained.has(pool.pick) ? pool.pick : undefined,
      rules: pool.rules?.filter((rule) => retained.has(rule.use)) }]
  })
  providers.failover = providers.failover.flatMap((group) => {
    const members = group.members.filter((member) => !ids.includes(member.providerId))
    return !members.length || ids.includes(group.providerId) ? [] : [{ ...group, members,
      fallbackTargets: group.fallbackTargets.filter((target) => !ids.includes(target.providerId)) }]
  })
  providers.revision++
  accounts.revision = 1
  return { ...providers, harnessAccounts: accounts }
}

/** Keep both owners in one atomic Manager write so migration never copies or drops
 * a credential. Each owner has its own revision, profiles, tombstones and fences. */
export class HarnessAccountStorage {
  private readonly storage: AtomicJsonFile<Stored>

  constructor(private readonly dataDir: string) {
    const path = join(dataDir, PROVIDER_REGISTRY_FILE)
    assertManagerAtomicJsonPath(path)
    this.storage = new AtomicJsonFile(path, (raw) => {
      if (raw && typeof raw === 'object' && 'harnessAccounts' in raw) {
        const { harnessAccounts, ...providers } = raw
        return { ...validate(providers), harnessAccounts: validate(harnessAccounts) }
      }
      return separateLegacyAccounts(validate(raw))
    }, false, { cacheManagerReads: true })
  }

  migrate(credentials: ExtensionCredentialStore): Promise<void> {
    return migrateProviderRegistry({ dataDir: this.dataDir, file: this.storage, empty: emptyDocument, validate,
      prepareLegacy: (document) => protectLegacyRegistryHeaders(this.dataDir, document, credentials) })
  }

  async splitSeeds(seeds: readonly import('./model-connection-registry.js').ModelConnectionSeed[]) {
    const stored = await this.storage.read(emptyDocument)
    const accounts = seeds.filter((entry) => harnessOwnsAccountKind(entry.kind) &&
      !(entry.id && (stored.tombstones[entry.id] || stored.profiles[entry.id]))).map((entry) => ({ ...entry, select: false }))
    const providers = seeds.filter((entry) => !harnessOwnsAccountKind(entry.kind) &&
      !(entry.id && (stored.harnessAccounts?.profiles[entry.id] || stored.harnessAccounts?.tombstones[entry.id])))
    return { accounts: accounts.length || stored.harnessAccounts ? accounts : undefined, providers }
  }

  records(agent: boolean): ConnectionFile {
    const view = ({ harnessAccounts, ...providers }: Stored) => agent ? harnessAccounts ?? emptyDocument() : providers
    return {
      path: this.storage.path,
      read: async (fallback) => view(await this.storage.read(fallback)),
      update: async (fallback, mutate, options) => {
        const stored = await this.storage.update(fallback, async (current) => {
          const next = await mutate(view(current))
          const other = agent ? current : current.harnessAccounts
          // The legacy header migration journal is shared by both owners.
          for (const ref of Object.keys(next.credentialRefCleanup)) {
            if (other && credentialReferenceIsLive(other, ref)) delete next.credentialRefCleanup[ref]
          }
          for (const profile of Object.values(next.profiles)) {
            if (harnessOwnsAccountKind(profile.kind) !== agent) throw new Error('Manage SDK accounts in the Agent Center')
            if (other?.profiles[profile.id] || other?.tombstones[profile.id]) throw new Error('Identifier belongs to another account')
          }
          return agent ? { ...current, harnessAccounts: next }
            : { ...next, ...(current.harnessAccounts ? { harnessAccounts: current.harnessAccounts } : {}) }
        }, options)
        return view(stored)
      }
    }
  }
}

/** Copy settings-only secrets into account-owned references. The old binding may
 * still be in use elsewhere. A missing secret stays recoverable on next startup. */
export async function migrateHarnessAccountCredentials(registry: ModelConnectionRegistry): Promise<void> {
  const resolve = registry['options'].resolveCredentialSource
  if (!resolve) return
  const document = await registry['file'].read(emptyDocument)
  for (const { id } of Object.values(document.profiles).filter((profile) =>
    !profile.credentialRef && profile.credentialSourceId?.startsWith('settings:'))) {
    const latest = await registry['file'].read(emptyDocument)
    const account = latest.profiles[id]
    if (!account || account.credentialRef || !account.credentialSourceId?.startsWith('settings:') ||
      latest.credentialTransactions[id]) continue
    const secret = await resolve(account.credentialSourceId).catch(() => undefined)
    if (!secret?.apiKey.trim()) continue
    try {
      await registry.replaceCredential(id, { expectedRevision: latest.revision, credential: secret.apiKey }, true)
    } catch (error) {
      if (!(error instanceof ModelConnectionConflictError)) throw error
    }
  }
}
