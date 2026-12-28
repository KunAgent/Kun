import { completePendingModelCatalog } from './provider-model-progressive-import'
import type {
  AppSettingsV1,
  ModelProviderModelProfileV1,
  ModelProviderPresetMode,
  ModelProviderProfileV1
} from '@shared/app-settings'
import {
  DEFAULT_MODEL_PROVIDER_ID,
  defaultModelRequestRetrySettings,
  defaultModelProviderSettings,
  modelProviderFailoverAfterRemoval,
  modelProviderPresetAccountProfile,
  modelProviderPresetProfile,
  modelProviderTokenPlanProfile,
  normalizeModelProviderId,
  resolveModelProviderPresetSource,
  tokenPlanProviderId
} from '@shared/app-settings'
import type {
  CursorSubscriptionModel,
  ModelsDevCatalogResult
} from '@shared/kun-gui-api'
import type {
  ModelProviderPreset
} from '@shared/model-provider-presets'
import {
  useEffect,
  useRef,
  useState
} from 'react'
import {
  enrichCursorProviderModelProfiles,
  mergeProviderModelIdsCaseInsensitive as mergeProviderModelIds
} from './provider-model-import'
import {
  cursorProviderNeedsMetadataRepair,
  providerConnectionFingerprint,
  kunProviderSelectionPatch,
  modelProviderDeletionKunPatch,
  modelProviderDeletionWritePatch,
  nonEmptyModelId,
  type ProbeState
} from './settings-section-providers-profile'
import { loadProviderConfiguration } from '../lib/provider-configuration-client'
import {
  deleteReviewedConnection,
  deletionErrorDestination,
  offerProviderReference,
  providerDeletionPlan
} from './provider-deletion'
import {
  clearPendingSharedProviderDeletionForExplicitAdd,
  connectOrReplaceSharedModelConnectionCredential
} from './settings-section-providers-shared-reconcile'
import {
  drainSharedProviderCredentialMutation,
  sharedProviderMutationCoordinator,
  stageSharedProviderCredentialMutation
} from './shared-provider-mutation-coordinator'

export { sharedModelConnectionHasUsableCredential } from '../lib/provider-credential-readiness'

export function useProviderLifecycleActions(scope: Record<string, any>): Record<string, any> {
  const deletionInFlight = useRef(false)
  const importSequence = useRef(0)
  const [deletingProviderId, setDeletingProviderId] = useState<string | null>(null)
  const { t, kun, setSharedConnections, setSharedConnectionsError, pendingSharedProviderDeletions, pendingSharedProviderNames, pendingSharedProviderCatalogs, pendingSharedProviderCredentials, catalogMutationTimers, credentialMutationTimers, mounted, setCredentialDrafts, enqueueSharedMutation, selectedProviderId, setSelectedProviderId, activeTab, setActiveTab, previousProviderSelectionRef, setProbeStates, setPendingImport, cursorMetadataRepairAttempts, setDraftProvider, activeKunProviderId, confirmAction, updateModelProviders, sharedProjectionInput } = scope
  const modelProviders = scope.modelProviders as ModelProviderProfileV1[]
  const displayProviders = scope.displayProviders as ModelProviderProfileV1[]
  const draftProvider = scope.draftProvider as ModelProviderProfileV1 | null
  const activeProvider = scope.activeProvider as ModelProviderProfileV1 | undefined
  const currentImportProvider = useRef<ModelProviderProfileV1 | undefined>(activeProvider)
  currentImportProvider.current = activeProvider
  const patchProviderProfile = scope.patchProviderProfile as (
    item: ModelProviderProfileV1,
    transform: (item: ModelProviderProfileV1) => ModelProviderProfileV1
  ) => void
  const updateModelProviderId = (id: string, value: string): void => {
    if (!draftProvider || id !== draftProvider.id || id === DEFAULT_MODEL_PROVIDER_ID) return
    const nextId = normalizeModelProviderId(value)
    if (!nextId || nextId === id) return
    if (displayProviders.some((item) => item.id === nextId && item.id !== id)) return
    setSelectedProviderId(nextId)
    setDraftProvider({ ...draftProvider, id: nextId })
  }

  const startProviderDraft = (profile: ModelProviderProfileV1): void => {
    previousProviderSelectionRef.current = selectedProviderId
    setDraftProvider(profile)
    setSelectedProviderId(profile.id)
    setActiveTab('connection')
  }

  const commitProviderProfile = async (providerDraft: ModelProviderProfileV1): Promise<void> => {
    const credential = providerDraft.apiKey.trim()
    clearPendingSharedProviderDeletionForExplicitAdd(
      pendingSharedProviderDeletions.current,
      providerDraft.id
    )
    if (credential) {
      const pending = stageSharedProviderCredentialMutation(providerDraft.id, credential)
      try {
        const committed = await drainSharedProviderCredentialMutation(
          providerDraft.id,
          pending.generation,
          (currentCredential) => connectOrReplaceSharedModelConnectionCredential(
            providerDraft,
            currentCredential,
            (providerId) => pendingSharedProviderDeletions.current.has(providerId)
          )
        )
        if (!committed) return
        if (mounted.current) {
          setSharedConnections(committed.value)
          setSharedConnectionsError('')
        }
      } catch (error) {
        if (mounted.current) {
          setSharedConnectionsError(error instanceof Error ? error.message : String(error))
        }
        return
      }
    }
    const secretFreeProvider = { ...providerDraft, apiKey: '' }
    const alreadyListed = modelProviders.some((item) => item.id === providerDraft.id)
    updateModelProviders(
      alreadyListed
        ? modelProviders.map((item) => item.id === providerDraft.id ? secretFreeProvider : item)
        : [...modelProviders, secretFreeProvider],
      credential && nonEmptyModelId(providerDraft.models[0])
        ? kunProviderSelectionPatch({
            providerId: providerDraft.id,
            model: providerDraft.models[0]
          })
        : undefined
    )
    previousProviderSelectionRef.current = null
    setDraftProvider(null)
    setSelectedProviderId(providerDraft.id)
  }

  const commitProviderDraft = async (): Promise<void> => {
    if (!draftProvider) return
    await commitProviderProfile(draftProvider)
  }

  const cancelProviderDraft = (): void => {
    if (!draftProvider) return
    const previousProviderId = previousProviderSelectionRef.current
    const fallbackProviderId = modelProviders.some((item) => item.id === activeKunProviderId)
      ? activeKunProviderId
      : modelProviders[0]?.id ?? DEFAULT_MODEL_PROVIDER_ID
    setDraftProvider(null)
    setSelectedProviderId(
      previousProviderId && modelProviders.some((item) => item.id === previousProviderId)
        ? previousProviderId
        : fallbackProviderId
    )
    previousProviderSelectionRef.current = null
  }

  const addDefaultModelProvider = (): void => {
    if (displayProviders.some((item) => item.id === DEFAULT_MODEL_PROVIDER_ID)) return
    startProviderDraft(defaultModelProviderSettings().providers[0])
  }

  const addModelProvider = (): void => {
    const baseId = 'custom-provider'
    let index = modelProviders.length + 1
    let id = `${baseId}-${index}`
    const used = new Set(displayProviders.map((item) => item.id))
    while (used.has(id)) {
      index += 1
      id = `${baseId}-${index}`
    }
    startProviderDraft({
      id,
      name: t('modelProviderNewName', { index }),
      apiKey: '',
      baseUrl: 'https://api.example.com/v1',
      endpointFormat: 'chat_completions',
      useProxy: false,
      retry: defaultModelRequestRetrySettings(),
      models: [],
      modelProfiles: {}
    })
  }

  const addPresetModelProvider = async (
    preset: ModelProviderPreset,
    mode: ModelProviderPresetMode = 'api'
  ): Promise<void> => {
    const accountProvider = modelProviderPresetAccountProfile(preset, mode, displayProviders)
    if (accountProvider) startProviderDraft(accountProvider)
  }

  // Refresh the canonical preset profile in place: the preset's connection
  // fields and model catalog win, while the user's name, key, proxy, extra
  // models, model profiles, and capability overrides are preserved.
  const refreshPresetProvider = async (
    preset: ModelProviderPreset,
    mode: ModelProviderPresetMode = 'api'
  ): Promise<void> => {
    const presetProvider = mode === 'token-plan'
      ? modelProviderTokenPlanProfile(preset)
      : modelProviderPresetProfile(preset)
    if (!presetProvider) return
    const existingProvider = modelProviders.find((item) => item.id === presetProvider.id)
    if (!existingProvider) {
      startProviderDraft(presetProvider)
      return
    }
    const confirmed = await confirmAction({
      message: t('modelProviderUpdatePresetTitle', { name: presetProvider.name }),
      detail: t('modelProviderUpdatePresetDetail'),
      confirmLabel: t('modelProviderUpdatePresetAction'),
      cancelLabel: t('modelProviderCancel')
    })
    if (!confirmed) {
      setSelectedProviderId(presetProvider.id)
      return
    }
    const nextProvider: ModelProviderProfileV1 = {
      ...presetProvider,
      name: existingProvider.name.trim() || presetProvider.name,
      apiKey: existingProvider.apiKey,
      useProxy: existingProvider.useProxy,
      ...(existingProvider.endpoints && !presetProvider.endpoints
        ? { endpoints: existingProvider.endpoints }
        : {}),
      models: mergeProviderModelIds(presetProvider.models, existingProvider.models),
      modelProfiles: {
        ...existingProvider.modelProfiles,
        ...presetProvider.modelProfiles
      },
      image: presetProvider.image ?? existingProvider.image,
      speech: presetProvider.speech ?? existingProvider.speech,
      textToSpeech: presetProvider.textToSpeech ?? existingProvider.textToSpeech,
      music: presetProvider.music ?? existingProvider.music,
      video: presetProvider.video ?? existingProvider.video
    }
    const nextProviders = modelProviders.map((item) => item.id === presetProvider.id ? nextProvider : item)
    setSelectedProviderId(nextProvider.id)
    updateModelProviders(
      nextProviders,
      nextProvider.apiKey.trim() && nonEmptyModelId(nextProvider.models[0])
        ? kunProviderSelectionPatch({
            providerId: nextProvider.id,
            model: nextProvider.models[0]
          })
        : undefined
    )
  }

  const performProviderDeletion = async (id: string): Promise<void> => {
    const target = modelProviders.find((item) => item.id === id)
    if (!target) return
    const name = target.name.trim() || id
    const configuration = await loadProviderConfiguration()
    if (!mounted.current) return
    const registry = configuration.schemaVersion === 2 ? configuration : undefined
    const planDeletion = () => {
      const current = sharedProjectionInput.current
      const settings: AppSettingsV1 = {
        ...current.form, provider: current.provider, agents: { kun: current.kun }
      }
      return providerDeletionPlan(settings, id, registry, t)
    }
    const showBlocked = async ({ blocked }: ReturnType<typeof planDeletion>) => {
      const [destination] = blocked.keys()
      if (destination) await offerProviderReference({
        t, name, destination, open: scope.openProviderReference,
        labels: [...blocked.values()].flatMap((labels) => [...labels])
      })
    }
    const plan = planDeletion()
    if (plan.blocked.size) return showBlocked(plan)
    const unlink = Object.keys(plan.patch).length > 0
    const confirmed = await window.kunGui.confirmDialog({
      message: t('modelProviderDeleteConfirmTitle', { name }),
      detail: [...plan.impacts, t('modelProviderDeleteConfirmDetail')].join('\n'),
      confirmLabel: t(unlink || plan.operations.length ? 'modelProviderUnlinkDelete' : 'modelProviderDeleteAction'),
      cancelLabel: t('modelProviderCancel')
    })
    if (!confirmed || !mounted.current) return
    const changed = new Error(t('modelProviderDeleteChanged'))
    const saveFailed = new Error(t('modelProviderDeleteSaveFailed'))
    let unlinked = false
    const generation = sharedProviderMutationCoordinator.deletionGeneration + 1
    sharedProviderMutationCoordinator.deletionGeneration = generation
    pendingSharedProviderDeletions.current.set(id, { generation, committedRevision: null })
    try {
      const snapshot = await enqueueSharedMutation(async () => {
        const current = sharedProjectionInput.current
        const latestPlan = planDeletion()
        if (!mounted.current || !current.provider.providers.some((item: ModelProviderProfileV1) => item.id === id) ||
          latestPlan.blocked.size || JSON.stringify(latestPlan.patch) !== JSON.stringify(plan.patch) ||
          JSON.stringify(latestPlan.operations) !== JSON.stringify(plan.operations) ||
          JSON.stringify(latestPlan.impacts) !== JSON.stringify(plan.impacts)) {
          throw changed
        }
        // Main and the runtime validate durable settings, not the renderer
        // draft. Save just the reviewed bindings before removing the profile.
        if (unlink && !scope.flushPendingSave) throw saveFailed
        if (unlink) current.update(plan.patch)
        if (scope.flushPendingSave && !await scope.flushPendingSave()) throw saveFailed
        unlinked = unlink
        return deleteReviewedConnection(id, registry, plan.operations)
      })
      const currentDeletion = pendingSharedProviderDeletions.current.get(id)
      if (currentDeletion?.generation !== generation) return
      pendingSharedProviderDeletions.current.set(id, {
        generation,
        committedRevision: snapshot.revision
      })
      pendingSharedProviderNames.current.delete(id)
      pendingSharedProviderCatalogs.current.delete(id)
      pendingSharedProviderCredentials.current.delete(id)
      const catalogTimer = catalogMutationTimers.current.get(id)
      if (catalogTimer) clearTimeout(catalogTimer.timer)
      catalogMutationTimers.current.delete(id)
      const credentialTimer = credentialMutationTimers.current.get(id)
      if (credentialTimer) clearTimeout(credentialTimer.timer)
      credentialMutationTimers.current.delete(id)
      if (mounted.current) {
        setCredentialDrafts((previous: Record<string, string>) => {
          if (!Object.prototype.hasOwnProperty.call(previous, id)) return previous
          const next = { ...previous }
          delete next[id]
          return next
        })
        setSharedConnections(snapshot)
        setSharedConnectionsError('')
      }

      // Registry deletion must be reflected in AppSettings as part of the
      // same successful mutation. Otherwise the next shared-settings refresh
      // sees the stale local provider and recreates the deleted connection.
      const latest = sharedProjectionInput.current
      const latestProviders = latest.provider.providers as ModelProviderProfileV1[]
      const latestKun = latest.kun as typeof kun
      const remainingProviders = latestProviders.filter((item) => item.id !== id)
      const fallbackProvider = remainingProviders.find((item) => item.id === snapshot.defaultProviderId) ??
        remainingProviders.find((item) => item.id === DEFAULT_MODEL_PROVIDER_ID) ??
        remainingProviders[0]
      const kunPatch = modelProviderDeletionKunPatch({
        currentKun: latestKun,
        deletedProviderIds: new Set([id]),
        fallbackProvider
      })
      const latestWriteInline = latest.form?.write?.inlineCompletion
      const writePatch = modelProviderDeletionWritePatch(latestWriteInline, new Set([id]))
      updateModelProviders(
        remainingProviders,
        Object.keys(kunPatch).length > 0 ? kunPatch : undefined,
        { ...writePatch, ...(plan.patch.design ? { design: plan.patch.design } : {}) },
        // Prune the deleted provider from every failover group in the same
        // write; otherwise recreating a same-id provider revives stale
        // account groups and fallback chains.
        modelProviderFailoverAfterRemoval(latest.provider.failover, id)
      )
      setSelectedProviderId((currentId: string) => currentId === id
        ? fallbackProvider?.id ?? DEFAULT_MODEL_PROVIDER_ID
        : currentId)
    } catch (error) {
      const pending = pendingSharedProviderDeletions.current.get(id)
      if (pending?.generation === generation && pending.committedRevision === null) {
        pendingSharedProviderDeletions.current.delete(id)
      }
      if (!mounted.current) return
      if (error === changed) {
        const latest = planDeletion()
        if (latest.blocked.size) return showBlocked(latest)
      }
      const message = error instanceof Error ? error.message : String(error)
      const destination = deletionErrorDestination(message)
      if (destination) {
        await offerProviderReference({ t, name, destination, open: scope.openProviderReference, unlinked })
      } else {
        const failure = /invoking remote method|runtime:request|ipc|^Error:/i.test(message)
          ? t('modelProviderDeleteFailed') : message
        setSharedConnectionsError(unlinked ? t('modelProviderDeletePartial') : failure)
      }
    }
  }

  const removeModelProvider = async (id: string): Promise<void> => {
    if (deletionInFlight.current) return
    deletionInFlight.current = true
    setDeletingProviderId(id)
    try {
      setSharedConnectionsError('')
      await performProviderDeletion(id)
    } catch {
      if (mounted.current) setSharedConnectionsError(t('modelProviderDeleteFailed'))
    } finally {
      deletionInFlight.current = false
      if (mounted.current) setDeletingProviderId(null)
    }
  }

  const fetchModelsDevCatalogFor = async (
    target: ModelProviderProfileV1,
    modelHints?: CursorSubscriptionModel[],
    forceRefresh = true
  ): Promise<ModelsDevCatalogResult> => {
    if (typeof window.kunGui?.fetchModelsDevCatalog !== 'function') {
      return { status: 'error', message: 'models.dev catalog bridge is unavailable.', models: [] }
    }
    try {
      const source = resolveModelProviderPresetSource(target)
      return await window.kunGui.fetchModelsDevCatalog({
        // Multi-account profiles keep a unique runtime id, while catalog
        // matching must use the canonical preset id understood by models.dev.
        providerId: source
          ? source.mode === 'token-plan'
            ? tokenPlanProviderId(source.preset.id)
            : source.preset.id
          : target.id,
        baseUrl: target.baseUrl,
        forceRefresh,
        ...(modelHints?.length
          ? {
              modelHints: modelHints.map((model) => ({
                id: model.id,
                ...(model.aliases?.length ? { aliases: model.aliases } : {})
              }))
            }
          : {})
      })
    } catch (error) {
      return {
        status: 'error',
        message: error instanceof Error ? error.message : String(error),
        models: []
      }
    }
  }

  const patchProviderProfileRef = useRef(patchProviderProfile)
  patchProviderProfileRef.current = patchProviderProfile
  const fetchModelsDevCatalogForRef = useRef(fetchModelsDevCatalogFor)
  fetchModelsDevCatalogForRef.current = fetchModelsDevCatalogFor

  useEffect(() => {
    if (
      activeTab !== 'models'
      || !activeProvider
      || !cursorProviderNeedsMetadataRepair(activeProvider)
    ) return

    const repairKey = [
      activeProvider.id,
      ...activeProvider.models.map((model) => model.trim().toLowerCase()).filter(Boolean)
    ].join('\u0001')
    if (cursorMetadataRepairAttempts.current.has(repairKey)) return
    cursorMetadataRepairAttempts.current.add(repairKey)

    void fetchModelsDevCatalogForRef.current(
      activeProvider,
      activeProvider.models.map((model) => ({
        id: model,
        displayName: model
      })),
      false
    ).then((catalogResult) => {
      if (catalogResult.status !== 'ok' || catalogResult.models.length === 0) return
      patchProviderProfileRef.current(activeProvider, (item) => {
        const modelProfiles = enrichCursorProviderModelProfiles(
          item,
          item.models,
          catalogResult.models
        )
        return modelProfiles === item.modelProfiles
          ? item
          : { ...item, modelProfiles }
      })
    })
  }, [activeProvider, activeTab])

  const openModelImport = (input: {
    target: ModelProviderProfileV1
    fingerprint: string
    providerModelIds: string[]
    modelAliases?: Record<string, string[]>
    discoveredModelProfiles?: Record<string, ModelProviderModelProfileV1>
    catalogResult: ModelsDevCatalogResult
    providerError?: string
    latencyMs?: number
    authoritative?: boolean
    discoverySource?: 'provider' | 'preset' | 'manual'
    catalogPromise?: Promise<ModelsDevCatalogResult>
    catalogLoading?: boolean
  }): void => {
    const catalogResult = input.catalogResult
    const catalogOnlyIds = catalogResult.status === 'ok' && catalogResult.matchMode === 'catalog'
      ? catalogResult.models.map((model) => model.id)
      : []
    const providerModelIds = input.providerModelIds
    const total = mergeProviderModelIds(providerModelIds, catalogOnlyIds).length
    const hasUsableEntries = providerModelIds.length > 0 || catalogOnlyIds.length > 0
    if (!hasUsableEntries) {
      const catalogMessage = catalogResult.status === 'error'
        ? catalogResult.message
        : catalogResult.status === 'unmapped'
          ? t('providerModelImportCatalogUnmapped')
          : t('modelProviderFetchEmpty')
      const message = [input.providerError, catalogMessage].filter(Boolean).join(' · ')
      setProbeStates((previous: Record<string, ProbeState>) => ({
        ...previous,
        [input.target.id]: {
          fingerprint: input.fingerprint,
          mode: 'fetch',
          status: 'error',
          message: message || t('modelProviderFetchEmpty')
        }
      }))
      return
    }

    setProbeStates((previous: Record<string, ProbeState>) => ({
      ...previous,
      [input.target.id]: {
        fingerprint: input.fingerprint,
        mode: 'fetch',
        status: 'ok',
        latencyMs: input.latencyMs ?? 0,
        total
      }
    }))
    const importRequestId = ++importSequence.current
    setPendingImport({
      providerId: input.target.id,
      importRequestId, catalogLoading: input.catalogLoading,
      providerModelIds,
      discoverySource: input.discoverySource,
      ...(input.modelAliases ? { modelAliases: input.modelAliases } : {}),
      ...(input.discoveredModelProfiles
        ? { discoveredModelProfiles: input.discoveredModelProfiles }
        : {}),
      catalogResult,
      ...(input.providerError ? { providerError: input.providerError } : {}),
      ...(input.authoritative ? { authoritative: true } : {})
    })
    if (input.catalogPromise) void input.catalogPromise.catch((error: unknown): ModelsDevCatalogResult => ({
      status: 'error', message: error instanceof Error ? error.message : String(error), models: []
    })).then((catalogResult) => {
      if (!mounted.current) return
      const active = currentImportProvider.current
      const stillCurrent = !!active && active.id === input.target.id &&
        providerConnectionFingerprint(active, scope.providerProxy) === input.fingerprint
      setPendingImport((previous: { providerId: string; importRequestId?: number } | null) =>
        completePendingModelCatalog(previous, { providerId: input.target.id, importRequestId, stillCurrent }, catalogResult))
    })
  }
  return { updateModelProviderId, commitProviderDraft, commitProviderProfile, cancelProviderDraft, addModelProvider, addDefaultModelProvider, addPresetModelProvider, refreshPresetProvider, removeModelProvider, deletingProviderId, fetchModelsDevCatalogFor, openModelImport }
}
