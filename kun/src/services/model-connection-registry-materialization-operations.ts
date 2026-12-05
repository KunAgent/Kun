import { resolveRegistryProfileMetadata } from './registry-model-metadata.js'
import { isInsideAnyOAuthRefresh } from './oauth-refresh-scope.js'
import { readProviderGeneratedHeaders } from './provider-protected-headers.js'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { z } from 'zod'
import { effectiveProviderConfiguration } from './provider-effective-configuration.js'
import { readProviderHeaders } from './provider-protected-headers.js'
import { assertManagerAtomicJsonPath, AtomicJsonFile } from '../extensions/atomic-json.js'
import type { ServeProviderConfig } from '../config/kun-config.js'
import type { ModelCapabilityMetadata } from '../contracts/capabilities.js'
import {
  ModelConnectionConnectRequestSchema,
  ModelConnectionCredentialCommitRequestSchema,
  ModelConnectionCredentialFenceRequestSchema,
  ModelConnectionCredentialPrepareRequestSchema,
  ModelConnectionCredentialRequestSchema,
  ModelConnectionGlobalsRequestSchema,
  ModelConnectionPatchRequestSchema,
  ModelConnectionSelectRequestSchema,
  ModelConnectionSnapshotSchema,
  type ModelConnectionConnectRequest,
  type ModelConnectionCredentialErrorCode,
  type ModelConnectionCredentialStatus,
  type ModelConnectionProfile,
  type ModelConnectionSnapshot
} from '../contracts/model-connections.js'
import { materializeLegacyProviderCredential } from './legacy-provider-credential-migration.js'
import type { ExtensionCredentialStore } from './extension-credential-store.js'
import { createProxyFetch } from '../adapters/model/proxy-fetch.js'
import { type ModelConnectionRegistry, StoredProfileSchema, DeletedProfileTombstoneSchema, CredentialTransactionPreviousSchema, CredentialTransactionSchema, CredentialRefCleanupEntrySchema, RegistryDocumentSchema, type RegistryDocument, type StoredProfile, type CredentialTransaction, type PreparedCredentialSecret, type ModelConnectionSeed, type AuthenticatedModelConnectionInput, MODEL_CONNECTION_CREDENTIAL_SOURCE_PREFIX, isModelConnectionCredentialSourceId, modelConnectionCredentialSourceId, providerIdFromCredentialSource, ModelConnectionConflictError, type MaterializedModelConnections, type ProjectedCredentialHealth, credentialHealth, readLatestIfChanged, parseCredentialOperationToken, previousCredentialState, boundedCredentialHighWater, appendCredentialRefs, requireCredentialTransaction, credentialReferenceIsLive, processIsAlive, emptyDocument, configuredFallback, reconcileSeedProfile, sameStoredProfile, project, isProfileUsable, mergeProjectedCapability, assertRevision, requireProfile, capabilitiesForModels, sameCapabilities, allocateId, normalizeProviderId, preparedCredentialSecretTimerKey, uniqueModels, sameModels, probeModels, modelsUrl } from './model-connection-registry-core.js'
import { resolveRegistryProfileProxyUrl } from './model-connection-registry-proxy.js'

export const modelConnectionRegistryMaterializationOperations = {
async materialize(this: ModelConnectionRegistry): Promise<MaterializedModelConnections> {
    const document = await this['file'].read(emptyDocument)
    await this['recoverExpiredCredentialTransactions'](document)
    return this['materializeDocument'](await this['file'].read(emptyDocument))
  },

async materializeReadOnly(this: ModelConnectionRegistry): Promise<MaterializedModelConnections> {
    return this['materializeDocument'](await this['file'].read(emptyDocument))
  },

async materializeDocument(this: ModelConnectionRegistry,
    document: RegistryDocument,
    recoveryProviderId?: string
  ): Promise<MaterializedModelConnections> {
    const credentialHealth = await this['inspectCredentialHealth'](document)
    const providers = new Map<string, ServeProviderConfig>()
    let selected: MaterializedModelConnections['selected']
    for (const rawProfile of Object.values(document.profiles)) {
      const metadataProfile = await resolveRegistryProfileMetadata(this, rawProfile, !document.credentialTransactions[rawProfile.id])
      const resolved = effectiveProviderConfiguration(metadataProfile, document.configuration)
      const profile = resolved.profile
      if (!resolved.enabled) continue
      const credentialReplacementPending = Boolean(
        document.credentialTransactions[profile.id] && profile.id !== recoveryProviderId
      )
      const profileUsable = (recoveryProviderId === profile.id && profile.configured) ||
        isProfileUsable(profile, credentialHealth.get(profile.id))
      // A pending replacement must remain in the live provider map with an
      // empty credential so onChanged can retire the old client atomically.
      // Other unusable profiles stay visible in the Registry snapshot but are
      // intentionally absent from executable runtime configuration.
      if (!profileUsable && !credentialReplacementPending) continue
      let customHeaders: Record<string, string>
      try { customHeaders = await readProviderHeaders(this, profile) }
      catch { continue }
      let credential: Awaited<ReturnType<ExtensionCredentialStore['get']>> = null
      if (profile.credentialRef && !credentialReplacementPending) {
        try {
          credential = await this['options'].credentials.get(profile.credentialRef)
        } catch {
          // Keep materializing the remaining providers. Request-time resolution
          // for this provider will fail closed until its credential is replaced.
        }
      }
      const material = materializeLegacyProviderCredential(credential?.apiKey ?? '')
      // A fenced SDK account must fail its per-turn lookup even if the local CLI is signed in.
      const credentialSourceId = this['accountScope'] && credentialReplacementPending
        ? modelConnectionCredentialSourceId(profile.id)
        : profile.authType === 'none' || credentialReplacementPending || !profileUsable
        ? undefined
        : profile.credentialRef
          ? modelConnectionCredentialSourceId(profile.id)
          : profile.credentialSourceId
      // A managed source is authoritative and may already have rotated beyond
      // the Registry's pre-migration credential copy. Never expose that stale
      // copy as a fallback client key.
      const usesRequestTimeCredential = !credentialReplacementPending &&
        profile.kind === 'http' &&
        !profile.credentialRef &&
        Boolean(profile.credentialSourceId)
      const apiKey = profile.authType === 'none' || usesRequestTimeCredential ? '' : material.apiKey
      const materialHeaders = profile.authType === 'none' || usesRequestTimeCredential ? undefined : material.headers
      const modelProxyUrl = resolved.proxy?.mode === 'proxy'
        ? resolved.proxy.url : resolveRegistryProfileProxyUrl(document, profile)
      const generatedHeaders = await readProviderGeneratedHeaders(this, profile)
      const config: ServeProviderConfig =
        profile.kind === 'agent-sdk' ||
        profile.kind === 'antigravity-cli' ||
        profile.kind === 'cursor-sdk' ||
        profile.kind === 'gemini-cli-api'
        ? {
            kind: profile.kind,
            apiKey,
            ...(credentialSourceId ? { credentialSourceId } : {}),
            ...(profile.presetSource ? { presetSource: profile.presetSource } : {}),
            ...(profile.presetMode ? { presetMode: profile.presetMode } : {}),
            authType: profile.authType,
            useProxy: profile.useProxy,
            modelProxyUrl,
            models: [...profile.models],
            ...(profile.modelCapabilities ? { modelCapabilities: profile.modelCapabilities } : {}),
            ...(profile.selectedModel ? { selectedModel: profile.selectedModel } : {})
          }
        : profile.kind === 'gemini-code-assist'
          ? {
              kind: 'gemini-code-assist',
              apiKey,
              ...(credentialSourceId ? { credentialSourceId } : {}),
              ...(profile.presetSource ? { presetSource: profile.presetSource } : {}),
              ...(profile.presetMode ? { presetMode: profile.presetMode } : {}),
              authType: profile.authType,
              baseUrl: profile.baseUrl!,
              endpointFormat: profile.endpointFormat,
              useProxy: profile.useProxy,
              modelProxyUrl,
              models: [...profile.models],
              ...(profile.modelCapabilities ? { modelCapabilities: profile.modelCapabilities } : {}),
              ...(profile.selectedModel ? { selectedModel: profile.selectedModel } : {}),
              ...(material.geminiAuth ? { geminiAuth: material.geminiAuth } : {})
            }
          : {
              kind: 'http',
              accountId: profile.accountId,
              ...(resolved.authProfile ? { authProfile: resolved.authProfile } : {}),
              ...(resolved.headerProfile ? { headerProfile: resolved.headerProfile } : {}),
              ...(resolved.admission ? { admission: resolved.admission } : {}),
              ...(resolved.fullEndpointProtocol ? { customEndpointProtocol: resolved.fullEndpointProtocol } : {}),
              apiKey,
              ...(credentialSourceId ? { credentialSourceId } : {}),
              ...(profile.presetSource ? { presetSource: profile.presetSource } : {}),
              ...(profile.presetMode ? { presetMode: profile.presetMode } : {}),
              authType: profile.authType,
              baseUrl: profile.baseUrl!,
              endpointFormat: profile.endpointFormat,
              ...(profile.endpoints ? { endpoints: profile.endpoints } : {}),
              useProxy: profile.useProxy,
              modelProxyUrl,
              models: [...profile.models],
              ...(profile.modelCapabilities ? { modelCapabilities: profile.modelCapabilities } : {}),
              ...(profile.selectedModel ? { selectedModel: profile.selectedModel } : {}),
              ...(materialHeaders || Object.keys(generatedHeaders).length
                ? { headers: { ...generatedHeaders, ...(materialHeaders ?? {}) } }
                : {}),
              ...(Object.keys(customHeaders).length > 0
                ? { customHeaders }
                : {})
            }
      if (resolved.authProfile) config.authProfile = resolved.authProfile
      if (resolved.headerProfile) config.headerProfile = resolved.headerProfile
      providers.set(profile.id, config)
      if (profileUsable && profile.id === document.defaultProviderId && document.defaultModel) {
        selected = { profile, config, model: document.defaultModel }
      }
    }
    return {
      registryRevision: document.revision,
      providers,
      proxy: document.proxy,
      routePools: document.routePools,
      failover: document.failover,
      localModelGateway: document.localModelGateway,
      ...(selected ? { selected } : {})
    }
  },

async probeInput(this: ModelConnectionRegistry, input: ModelConnectionConnectRequest): Promise<string[]> {
    return probeModels({
      kind: input.kind,
      authType: input.authType,
      baseUrl: input.baseUrl,
      endpointFormat: input.endpointFormat,
      ...(input.endpoints ? { endpoints: input.endpoints } : {}),
      apiKey: input.credential?.trim() ?? '',
      customHeaders: input.customHeaders,
      fallbackModels: input.models,
      proxyUrl: resolveRegistryProfileProxyUrl(
        { proxy: (await this['file'].read(emptyDocument)).proxy },
        { id: input.id ?? input.name, kind: input.kind, useProxy: input.useProxy }
      )
    })
  },

async apply(this: ModelConnectionRegistry, document: RegistryDocument): Promise<void> {
    await this['options'].onChanged?.(await this['materializeDocument'](document))
  },

async retryLegacyCredentialSourceRetirements(this: ModelConnectionRegistry): Promise<void> {
    const document = await this['file'].read(emptyDocument)
    for (const profile of Object.values(document.profiles)) {
      if (profile.legacyCredentialSourceToRetire) {
        await this['retireLegacyCredentialSource'](profile.id)
      }
    }
    for (const [providerId, tombstone] of Object.entries(document.tombstones)) {
      if (tombstone.legacyCredentialSourceToRetire) {
        await this['retireDeletedLegacyCredentialSource'](providerId)
      }
    }
  },

async retireLegacyCredentialSource(this: ModelConnectionRegistry, providerId: string): Promise<void> {
    const retire = this['options'].retireLegacyCredentialSource
    if (!retire) return
    const profile = (await this['file'].read(emptyDocument)).profiles[providerId]
    const sourceId = profile?.legacyCredentialSourceToRetire
    if (!sourceId) return
    try {
      await retire(sourceId)
      await this['file'].update(emptyDocument, (current) => {
        const currentProfile = current.profiles[providerId]
        if (currentProfile?.legacyCredentialSourceToRetire !== sourceId) return current
        return {
          ...current,
          profiles: {
            ...current.profiles,
            [providerId]: {
              ...currentProfile,
              legacyCredentialSourceToRetire: undefined
            }
          }
        }
      })
    } catch (error) {
      console.warn('[kun] Registry credential replaced, but its legacy source retirement is pending.', {
        providerId,
        sourceId,
        message: error instanceof Error ? error.message : String(error)
      })
    }
  },

async retireDeletedLegacyCredentialSource(this: ModelConnectionRegistry, providerId: string): Promise<void> {
    const retire = this['options'].retireLegacyCredentialSource
    if (!retire) return
    const tombstone = (await this['file'].read(emptyDocument)).tombstones[providerId]
    const sourceId = tombstone?.legacyCredentialSourceToRetire
    if (!sourceId) return
    try {
      await retire(sourceId)
      await this['file'].update(emptyDocument, (current) => {
        const currentTombstone = current.tombstones[providerId]
        if (currentTombstone?.legacyCredentialSourceToRetire !== sourceId) return current
        return {
          ...current,
          tombstones: {
            ...current.tombstones,
            [providerId]: {
              ...currentTombstone,
              legacyCredentialSourceToRetire: undefined
            }
          }
        }
      })
    } catch (error) {
      console.warn('[kun] Deleted Registry provider still has a pending legacy source retirement.', {
        providerId,
        sourceId,
        message: error instanceof Error ? error.message : String(error)
      })
    }
  },

async changed(this: ModelConnectionRegistry, _document: RegistryDocument): Promise<void> {
    // An OAuth refresh runs inside the apply that is waiting for it (the apply
    // resolves credentials to read the model catalog). Waiting for a newer apply
    // from here would queue behind that very apply, so re-apply after it settles.
    if (isInsideAnyOAuthRefresh()) {
      void this['applyLatest']().catch((error: unknown) => {
        console.warn('[kun] Deferred Registry apply after a credential refresh failed.', {
          message: error instanceof Error ? error.message : String(error)
        })
      })
      return
    }
    await this['applyLatest']()
  },
}
