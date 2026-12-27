import { useNativeModelDetails } from '../../hooks/use-native-model-details'
import { useClaudeAccounts } from '../../hooks/use-claude-accounts'
import { checkHarnessUpdate, useHarnessUpdateStore } from '../../store/harness-update-store'
import { useEffect, useMemo, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import type { ModelProviderModelGroup } from '@shared/kun-gui-api'
import { harnessProfileReady, readyHarnessProfiles } from '@shared/harness-enablement'
import type { TaskWorkspacePrep } from '../../store/task-workspace-store'
import { useChatStore } from '../../store/chat-store'
import {
  harnessRowRunsTurns,
  harnessRowAvailable,
  harnessRowUnavailableCode,
  harnessModelFingerprint,
  HARNESS_MODEL_RETRY_DELAYS_MS,
  loadHarnessModels,
  loadHarnessProviderGroups,
  loadHarnesses,
  warmHarnessReadiness,
  useHarnessStore
} from '../../store/harness-store'
import { useTaskWorkspaceStore } from '../../store/task-workspace-store'
import { useCodexReferenceEnabled } from '../../history-reference/use-codex-reference-enabled'
import {
  credentialGroupFromKey,
  harnessModelGroupKey,
  offersSystemLoginModels,
  aliasCredentialGroupKey,
  defaultCredentialModeForRow,
  effectiveHarnessId,
  harnessSwitchNeedsConfirmation,
  adeHarnessModelGroups,
  type AdeCredentialGroupLabels
} from '../../lib/ade-composer-harness'
import { useHarnessDefaults, harnessPermissionDefault } from '../../lib/harness-defaults'
import { useAdeWorktreeGit } from './use-ade-worktree-git'
import { isKunModelProviderGroup } from '../../lib/kun-model-provider-groups'
import { selectHarnessProvider } from '../../lib/harness-provider-selection'
import { useCodeProjectDefaults } from './use-code-project-defaults'
import { readHarnessLastModel, rememberHarnessLastModel } from '../../lib/harness-last-model'
import { additionalWorkspacesForThread } from '../../lib/code-workspace-folder-sets'
import { extraRootsForWorkspace } from '../../lib/code-workspace-folder-lookup'

/**
 * ADE composer wiring: harness catalog, per-harness
 * model groups keyed by credential mode, native slash commands, and the
 * new-session isolation picker state shared by the Code workbench.
 */
export function useAdeComposerControls(input: {
  enabled: boolean
  activeThreadId: string | null
  workspaceRoot: string
  threadHarnessId: string | undefined
  threadTaskWorkspaceId: string | undefined
  threadHasUserMessages: boolean
  /** Provider-registry groups exist only when a provider is configured. */
  hasConfiguredProvider: boolean
  onComposerModelChange?: (modelId: string, providerId?: string) => void
}) {
  const {
    enabled,
    activeThreadId,
    workspaceRoot,
    threadHarnessId,
    threadTaskWorkspaceId,
    threadHasUserMessages,
    hasConfiguredProvider,
    onComposerModelChange
  } = input
  const { t } = useTranslation('common')
  // Kun's provider profiles name a native login they supply (e.g. a Claude subscription).
  const kunProviderGroups = useChatStore((state) => state.composerModelGroups)
  const labels = useMemo<AdeCredentialGroupLabels>(() => ({
    nativeLogin: t('adeCredential.nativeLogin'),
    provider: t('adeCredential.provider'),
    kunGateway: t('adeCredential.kunGateway'),
    agentAccount: (agent) => t('adeCredential.agentAccount', { agent }),
    providerName: (providerId) => {
      const group = (kunProviderGroups ?? []).find((entry) => entry.providerId === providerId)
      return group?.label ? { label: group.label, ...(group.presetSource ? { presetSource: group.presetSource } : {}) } : undefined
    }
  }), [kunProviderGroups, t])
  const pendingProvider = useRef<{
    harnessId: string; credentialMode: string; threadId: string | null; workspace: string; draft: number
    previous: { providerId: string; model: string }; defaults: { providerId?: string; model?: string } | undefined
  } | null>(null)
  const previousKunSelection = useRef<{ providerId: string; model: string } | null>(null)
  useEffect(() => { previousKunSelection.current = null }, [activeThreadId, workspaceRoot])
  const harnessDefaults = useHarnessDefaults(enabled)
  const catalogRows = useHarnessStore((state) => state.rows)
  // A background refresh should not make a populated menu look like a cold start.
  const rowsLoading = useHarnessStore((state) => state.rowsLoading && state.rows.length === 0)
  const composerHarnessId = useChatStore((state) => state.composerHarnessId)
  const composerGatewayBinding = useChatStore((state) => state.composerGatewayBinding)
  const setComposerGatewayBinding = useChatStore((state) => state.setComposerGatewayBinding)
  const composerCredentialMode = useChatStore((state) => state.composerCredentialMode)
  const composerProviderId = useChatStore((state) => state.composerProviderId)
  const composerModel = useChatStore((state) => state.composerModel)
  const setComposerHarness = useChatStore((state) => state.setComposerHarness)
  const setComposerModel = useChatStore((state) => state.setComposerModel)
  const isolation = useChatStore((state) => state.composerIsolation)
  const managedDraft = useChatStore((state) => state.adeDraftOpen && !state.activeThreadId)
  const setComposerIsolation = useChatStore((state) => state.setComposerIsolation)
  const setComposerExecutionSettings = useChatStore((state) => state.setComposerExecutionSettings)
  // The picker's scope mirrors the active thread snapshot, not the project's
  // latest registry: a thread bound elsewhere must show its own roots.
  const activeThreadSnapshot = useChatStore((state) =>
    state.activeThreadId ? (state.threads ?? []).find((entry) => entry.id === state.activeThreadId) : undefined
  )
  const folderSets = useChatStore((state) => activeThreadId ? undefined : state.codeWorkspaceFolderSets)
  const workspaceRoots = useMemo(() => {
    const primary = activeThreadSnapshot?.workspace?.trim() || workspaceRoot.trim()
    if (!primary) return [] as string[]
    const extras = activeThreadId
      ? additionalWorkspacesForThread(primary, activeThreadSnapshot?.additionalWorkspaces ?? [])
      : additionalWorkspacesForThread(primary, extraRootsForWorkspace(primary, folderSets))
    return [primary, ...extras]
  }, [activeThreadId, activeThreadSnapshot, workspaceRoot, folderSets])
  // Never lend one ACP profile's capability to a different account. Keep
  // unsupported Agents visible so the picker can explain the restriction.
  const rows = useMemo(() => workspaceRoots.length <= 1 ? catalogRows : catalogRows.map((entry) => {
    if (entry.definition.transport !== 'acp' || !entry.workspaceSupport?.additionalRoots) return entry
    return { ...entry, readyProfiles: entry.readyProfiles?.filter((p) => p.readiness?.additionalDirectories === true) }
  }), [catalogRows, workspaceRoots.length])
  /** Host-derived capability row: absence means "unknown", which is blocked. */
  const supportsAdditionalRoots = (nextHarnessId: string): boolean => {
    if (nextHarnessId === 'kun') return true
    return rows.find((entry) => entry.definition.id === nextHarnessId)?.workspaceSupport?.additionalRoots === true
  }
  const requestAdeThreadWorkspace = useChatStore((state) => state.requestAdeThreadWorkspace)
  // Projects, worktrees and their default Agent are Code's; Work only switches Agents.
  const codeProject = useChatStore((state) => state.route !== 'write')
  const worktreeGit = useAdeWorktreeGit({ enabled: enabled && codeProject, activeThreadId, workspaceRoot })
  useCodeProjectDefaults({ enabled: enabled && codeProject, activeThreadId, workspaceRoot })
  const providerKind = useChatStore((state) => state.composerModelGroups
    .find((group) => group.providerId === state.composerProviderId)?.kind)
  const harnessId = effectiveHarnessId(composerHarnessId, threadHarnessId, providerKind)
  const row = rows.find((entry) => entry.definition.id === harnessId)
  const rowFingerprint = harnessModelFingerprint(row)
  useEffect(() => {
    if (!enabled) return
    for (const item of rows) {
      if (!item.definition.builtin || item.definition.id === 'kun' || item.enabled !== true || item.status.installed !== 'yes') continue
      const previous = useHarnessUpdateStore.getState().entries[item.definition.id]?.info
      const changed = Boolean(previous && (previous.current.path !== item.status.resolvedCommand || previous.current.version !== item.status.version))
      void checkHarnessUpdate(item.definition.id, changed)
    }
  }, [enabled, rows])
  const modelCache = useHarnessStore((state) => state.models[harnessId])
  const providerGroupCache = useHarnessStore((state) => state.providerGroups[harnessId])
  const claudeAccountsError = useHarnessStore((state) => state.claudeAccountsError)
  const credentialMode = composerCredentialMode.trim() || defaultCredentialModeForRow(row)
  const namedClaude = harnessId === 'claude-code' && credentialMode === 'native-login' && Boolean(composerProviderId && composerProviderId !== 'default')
  const claudeAccounts = useClaudeAccounts(enabled && harnessId === 'claude-code', namedClaude ? composerProviderId : undefined)
  const needsNativeCatalog = harnessId !== 'cursor' && (!namedClaude || Boolean(row && offersSystemLoginModels(row)))
  const session = useHarnessStore((state) =>
    activeThreadId ? state.sessions[activeThreadId] : undefined
  )
  const prep = useTaskWorkspaceStore((state) =>
    activeThreadId ? state.prepByThread[activeThreadId] : undefined
  )

  useEffect(() => {
    // Preload once when Kun is ready; remounts reuse the shared catalog cache.
    if (enabled) void loadHarnesses(false, { waitMs: 3_000 })
  }, [enabled])
  useEffect(() => {
    if (enabled && harnessId !== 'kun' && needsNativeCatalog) void loadHarnessModels(harnessId)
  }, [enabled, harnessId, rowFingerprint, needsNativeCatalog])
  useEffect(() => {
    if (!enabled || harnessId === 'kun' || !row?.enabled) return
    const timer = setTimeout(() => warmHarnessReadiness(harnessId, {
      credentialMode, providerId: composerProviderId, gatewayBinding: composerGatewayBinding ?? undefined
    }), 250)
    return () => clearTimeout(timer)
  }, [enabled, harnessId, row?.enabled, credentialMode, composerProviderId, composerGatewayBinding])
  // A failed native catalog lookup (for example a transient backend timeout
  // inside the Agent) retries on its own with backoff instead of waiting for
  // the user to find the refresh button.
  const modelFailures = modelCache?.models.length ? 0 : modelCache?.failures ?? 0
  const modelCatalogFailed = Boolean(modelCache?.error) && !modelCache?.loading && !modelCache?.models.length
  useEffect(() => {
    if (!enabled || !needsNativeCatalog || harnessId === 'kun' || !modelCatalogFailed || modelCache?.errorCode === 'auth_required') return
    const delay = HARNESS_MODEL_RETRY_DELAYS_MS[modelFailures - 1]
    if (delay === undefined) return
    const timer = setTimeout(() => { void loadHarnessModels(harnessId, true) }, delay)
    return () => clearTimeout(timer)
  }, [enabled, harnessId, modelCatalogFailed, modelFailures, modelCache?.errorCode, needsNativeCatalog])
  useEffect(() => {
    if (!enabled || !composerGatewayBinding || composerModel || composerCredentialMode !== 'kun-gateway') return
    const alias = providerGroupCache?.aliasGroups?.find((entry) => entry.routeId === composerGatewayBinding.main.routeId)
    if (alias) { setComposerModel(alias.modelId, ''); setComposerGatewayBinding(composerGatewayBinding) }
  }, [enabled, composerGatewayBinding, composerModel, composerCredentialMode, providerGroupCache?.aliasGroups, setComposerModel, setComposerGatewayBinding])
  const harnessLabel = row?.definition.displayName ?? harnessId
  const isNativeHarness = harnessId !== 'kun' &&
    Boolean(composerHarnessId.trim() || threadHarnessId?.trim())

  useNativeModelDetails(harnessId, composerModel, modelCache, enabled && credentialMode === 'native-login' && !namedClaude)

  useEffect(() => {
    if (!enabled || !isNativeHarness || credentialMode !== 'native-login' || (!namedClaude && modelCache?.loading)) return
    const state = useChatStore.getState()
    if (state.activeThreadId !== activeThreadId || state.workspaceRoot !== workspaceRoot ||
      state.composerHarnessId !== harnessId || state.composerModel) return
    const remembered = readHarnessLastModel(harnessId, credentialMode)
    const catalog = namedClaude ? claudeAccounts?.find((account) => account.id === state.composerProviderId) : modelCache
    const model = (remembered && remembered.providerId === state.composerProviderId.trim() &&
      catalog?.models.includes(remembered.model) ? remembered.model : undefined) ??
      (!namedClaude ? modelCache?.modelInfo?.find((entry) => entry.isDefault)?.id : undefined) ?? catalog?.models[0]
    if (model) setComposerModel(model, state.composerProviderId, 'settings')
  }, [enabled, isNativeHarness, credentialMode, modelCache, namedClaude, claudeAccounts, activeThreadId, workspaceRoot, harnessId, setComposerModel])

  // Provider/gateway credential modes need the exposable-provider groups.
  useEffect(() => {
    if (
      enabled && isNativeHarness &&
      row?.definition.credentialModes.some((mode) => mode !== 'native-login')
    ) {
      void loadHarnessProviderGroups(harnessId, true)
    }
  }, [enabled, harnessId, isNativeHarness, rowFingerprint, row?.definition.credentialModes])

  useEffect(() => {
    const pending = pendingProvider.current
    if (!enabled || !pending || providerGroupCache?.loading || !providerGroupCache) return
    const state = useChatStore.getState()
    if (state.activeThreadId !== pending.threadId || state.workspaceRoot !== pending.workspace ||
      state.adeDraftRevision !== pending.draft || state.composerHarnessId !== pending.harnessId ||
      state.composerCredentialMode !== pending.credentialMode || state.composerModel || state.composerProviderId) {
      pendingProvider.current = null
      return
    }
    pendingProvider.current = null
    const readyRow = rows.find((entry) => entry.definition.id === pending.harnessId)
    const selection = selectHarnessProvider(providerGroupCache.groups.filter((group) => readyRow &&
      harnessProfileReady(readyRow, { harnessId: pending.harnessId, credentialMode: pending.credentialMode as 'provider' | 'kun-gateway', providerId: group.providerId })), pending.defaults, pending.previous)
    if (selection.providerId) setComposerModel(selection.model, selection.providerId)
  }, [enabled, providerGroupCache, setComposerModel, rows])

  const hasHarnessCommandCatalog = Boolean(
    enabled && isNativeHarness && session?.harnessId === harnessId && session.commands !== undefined
  )
  const harnessCommands = useMemo(() => {
    if (!enabled || !isNativeHarness || session?.harnessId !== harnessId || !session.commands?.length) return null
    return { harnessLabel, commands: session.commands }
  }, [enabled, harnessId, harnessLabel, isNativeHarness, session?.commands, session?.harnessId])

  /** Model picker replacement lists; `null` keeps the provider-registry path. */
  const modelGroups = useMemo<ModelProviderModelGroup[] | null>(() => {
    if (!enabled || !isNativeHarness) return null
    // A selected external Agent may outlive a loading or removed catalog row.
    // Keep its model list empty until discovery recovers instead of exposing
    // the Kun provider catalog as if those models belonged to this Agent.
    if (!row) return []
    return adeHarnessModelGroups({
      row,
      models: modelCache?.models ?? [],
      modelInfo: modelCache?.modelInfo,
      claudeAccounts,
      providerGroups: providerGroupCache?.groups ?? [],
      aliasGroups: providerGroupCache?.aliasGroups ?? [],
      labels,
      hasConfiguredProvider
    })
  }, [enabled, hasConfiguredProvider, isNativeHarness, labels, claudeAccounts, modelCache?.models, modelCache?.modelInfo, providerGroupCache?.groups, providerGroupCache?.aliasGroups, row])
  // Only models the groups admit: a native catalog whose profile is not ready
  // (or not yet described) must not leak in as an untyped "other models" list.
  const pickList = modelGroups != null ? [...new Set(modelGroups.flatMap((group) => group.modelIds))] : null

  /** Sentinel group keys (`ade-cred:*`) route the pick through credentialMode. */
  const onModelChange = useMemo(() => {
    if (!enabled || !isNativeHarness) return null
    return (modelId: string, providerId?: string): void => {
      const picked = credentialGroupFromKey(providerId)
      if (picked) {
        if (!row || !harnessProfileReady(row, { harnessId, credentialMode: picked.mode, providerId: picked.providerId, gatewayBinding: picked.gatewayBinding })) return
        setComposerHarness(harnessId, picked.mode)
        // Provider-routed modes carry the picked provider id so the turn
        // resolves `providerId + model` into the grant route; native sign-in
        // pins no provider.
        const pickedProviderId = picked.gatewayBinding ? '' : picked.providerId ?? (picked.mode === 'native-login' ? '' : composerProviderId)
        setComposerModel(modelId, pickedProviderId)
        if (picked.gatewayBinding) setComposerGatewayBinding(picked.gatewayBinding)
        else rememberHarnessLastModel(harnessId, picked.mode, modelId, pickedProviderId)
        return
      }
      onComposerModelChange?.(modelId, providerId)
      const state = useChatStore.getState()
      if (!state.composerGatewayBinding) {
        rememberHarnessLastModel(harnessId, state.composerCredentialMode || credentialMode, state.composerModel, state.composerProviderId)
      }
    }
  }, [composerProviderId, credentialMode, enabled, harnessId, isNativeHarness, row, onComposerModelChange, setComposerHarness, setComposerModel, setComposerGatewayBinding])

  /**
   * External-session continuation: a fresh one-to-one thread whose
   * selected harness exposes a `historySource` can import a local session
   * of that source, then the new thread is rebound to the same harness.
   * Hidden while a thread is open or the matching lab flag is off.
   */
  const continuationSource = enabled && !activeThreadId ? row?.definition.historySource : undefined
  const continuationEnabled = useCodexReferenceEnabled(continuationSource)
  const continuation = enabled && continuationSource && continuationEnabled
    ? { source: continuationSource, harnessId }
    : null

  const needsSwitchConfirm = (nextHarnessId: string): boolean =>
    harnessSwitchNeedsConfirmation({
      threadHasUserMessages,
      currentHarnessId: harnessId,
      nextHarnessId
    })

  const selectHarness = (nextId: string, nextCredentialMode?: string, modelPick?: {
    modelId: string; groupId?: string; draftSourceOnly?: boolean
  }): boolean => {
    const nextRow = rows.find((entry) => entry.definition.id === nextId)
    // Keep the current Agent instead of switching into a scope it cannot host.
    if (nextId !== 'kun' && workspaceRoots.length > 1 && !supportsAdditionalRoots(nextId)) return false
    // Picker rows are filtered, but a stale persisted pick can still
    // call in with a terminal-only id — it cannot host turns.
    if (nextId !== 'kun' && (!nextRow || !harnessRowRunsTurns(nextRow) || !harnessRowAvailable(nextRow))) return false
    const picked = modelPick && nextId !== 'kun' ? credentialGroupFromKey(modelPick.groupId) : null
    if (modelPick && nextId !== 'kun' && (!picked || !nextRow ||
      !harnessProfileReady(nextRow, { harnessId: nextId, credentialMode: picked.mode, providerId: picked.providerId, gatewayBinding: picked.gatewayBinding }))) return false
    if (modelPick?.draftSourceOnly) {
      const state = useChatStore.getState()
      if (nextId === 'kun' && !state.composerModelGroups.some((group) =>
        isKunModelProviderGroup(group) && group.providerId === modelPick.groupId && group.modelIds.includes(modelPick.modelId)
      )) return false
      const changed = state.setDraftComposerSource({
        harnessId: nextId,
        credentialMode: picked?.mode ?? '',
        modelId: modelPick.modelId,
        providerId: picked?.providerId ?? (nextId === 'kun' ? modelPick.groupId ?? '' : ''),
        gatewayBinding: picked?.gatewayBinding
      })
      if (changed) {
        if (harnessId === 'kun' && nextId !== 'kun') {
          previousKunSelection.current = { providerId: state.composerProviderId, model: state.composerModel }
        }
        pendingProvider.current = null
      }
      return changed
    }
    // the configured per-harness defaults supply whatever the user
    // did not pick explicitly on this switch.
    const defaults = harnessDefaults[nextId]
    const defaultCred = defaults?.credentialMode &&
      nextRow?.definition.credentialModes.includes(defaults.credentialMode)
      ? defaults.credentialMode
      : undefined
    const readyProfiles = nextRow ? readyHarnessProfiles(nextRow) : []
    if (nextId !== 'kun' && nextCredentialMode && !readyProfiles.some((profile) => profile.credentialMode === nextCredentialMode)) return false
    const preferredProfiles = readyProfiles.filter((profile) => profile.credentialMode === (nextCredentialMode || defaultCred))
    const selectedProfile = preferredProfiles.find((profile) => profile.credentialMode === (nextCredentialMode || defaultCred) &&
      (defaults?.gatewayBinding ? JSON.stringify(profile.gatewayBinding) === JSON.stringify(defaults.gatewayBinding)
        : profile.providerId === defaults?.providerId && !profile.gatewayBinding)) ?? preferredProfiles[0] ?? readyProfiles[0]
    const cred = picked?.mode || selectedProfile?.credentialMode || nextCredentialMode?.trim() || defaultCred || defaultCredentialModeForRow(nextRow)
    const previousState = useChatStore.getState()
    const previous = { providerId: previousState.composerProviderId, model: previousState.composerModel }
    if (harnessId === 'kun' && nextId !== 'kun') previousKunSelection.current = previous
    pendingProvider.current = null
    setComposerHarness(nextId, nextId === 'kun' ? '' : cred)
    if (modelPick) {
      if (nextId === 'kun') setComposerModel(modelPick.modelId, modelPick.groupId)
      else if (picked) {
        const providerId = picked.providerId ?? ''
        setComposerModel(modelPick.modelId, providerId)
        if (picked.gatewayBinding) setComposerGatewayBinding(picked.gatewayBinding)
        else rememberHarnessLastModel(nextId, picked.mode, modelPick.modelId, providerId)
      }
    } else if (nextId === 'kun') {
      const groups = previousState.composerModelGroups.filter(isKunModelProviderGroup)
        .map((group) => ({ providerId: group.providerId, label: group.label, models: group.modelIds }))
      const remembered = previousKunSelection.current
      const restore = remembered && groups.some((group) =>
        group.providerId === remembered.providerId && group.models.includes(remembered.model)
      ) ? remembered : null
      // The outgoing Agent's selection is not a Kun default, even when its IDs overlap.
      const runtimeDefault = previousState.composerDefaultModel
      const defaultSources = runtimeDefault ? groups.filter((group) =>
        (!runtimeDefault.providerId || group.providerId === runtimeDefault.providerId) &&
        group.models.includes(runtimeDefault.modelId)
      ) : []
      const catalogDefault = runtimeDefault && defaultSources.length === 1
        ? { providerId: defaultSources[0].providerId, model: runtimeDefault.modelId }
        : undefined
      const selection = restore ?? selectHarnessProvider(groups, defaults?.providerId ? defaults : catalogDefault, {})
      setComposerModel(selection.model, selection.providerId)
    } else if (selectedProfile?.gatewayBinding) {
      const binding = selectedProfile.gatewayBinding
      const alias = useHarnessStore.getState().providerGroups[nextId]?.aliasGroups?.find((entry) => entry.routeId === binding.main.routeId)
      setComposerModel(alias?.modelId ?? '', '')
      setComposerGatewayBinding(binding)
      if (!alias) void loadHarnessProviderGroups(nextId)
    } else if (cred !== 'native-login') {
      const lastPicked = readHarnessLastModel(nextId, cred) ?? previous
      const cache = useHarnessStore.getState().providerGroups[nextId]
      const selection = selectHarnessProvider((cache?.groups ?? []).filter((group) => !nextRow || harnessProfileReady(nextRow, { harnessId: nextId, credentialMode: cred as 'provider' | 'kun-gateway', providerId: group.providerId })),
        selectedProfile?.providerId ? { ...defaults, providerId: selectedProfile.providerId } : defaults, lastPicked)
      setComposerModel(selection.model, selection.providerId)
      if (!cache || cache.loading || cache.error) {
        const state = useChatStore.getState()
        pendingProvider.current = { harnessId: nextId, credentialMode: cred,
          threadId: state.activeThreadId, workspace: state.workspaceRoot, draft: state.adeDraftRevision,
          previous: lastPicked, defaults: selectedProfile?.providerId ? { ...defaults, providerId: selectedProfile.providerId } : defaults }
        void loadHarnessProviderGroups(nextId)
      }
    } else {
      const modelEntry = useHarnessStore.getState().models[nextId]
      const named = nextId === 'claude-code' && Boolean(selectedProfile?.providerId && selectedProfile.providerId !== 'default')
      const models = named ? claudeAccounts?.find((account) => account.id === selectedProfile?.providerId)?.models ?? []
        : modelEntry?.models ?? nextRow?.definition.staticModels ?? []
      const nativeDefault = named ? undefined : modelEntry?.modelInfo?.find((entry) => entry.isDefault)?.id
      const remembered = readHarnessLastModel(nextId, cred)
      const lastPicked = remembered && remembered.providerId === (selectedProfile?.providerId ?? '') &&
        (!models.length || models.includes(remembered.model)) ? remembered.model : undefined
      const configuredDefault = defaults?.model && defaults.model !== 'default' &&
        (!models.length || models.includes(defaults.model)) ? defaults.model : undefined
      // An unnamed ready profile is the system account, not a missing default.
      setComposerModel(configuredDefault ?? lastPicked ?? nativeDefault ?? models[0] ?? '', selectedProfile?.providerId ?? '')
    }
    if (managedDraft && defaults?.isolation) {
      setComposerIsolation(
        defaults.isolation,
        defaults.isolation === 'worktree' ? { kind: 'default-branch' } : undefined
      )
    }
    const permissionDefault = harnessPermissionDefault(nextRow?.definition, defaults)
    if (permissionDefault) setComposerExecutionSettings(permissionDefault)
    if (pendingProvider.current) pendingProvider.current.draft = useChatStore.getState().adeDraftRevision
    return true
  }

  // Only an explicit pick counts: an unpinned thread resolves its Agent implicitly.
  const originalHarnessId = threadHarnessId?.trim() || 'kun'
  const pendingHandoff = enabled && threadHasUserMessages && composerHarnessId.trim() && harnessId !== originalHarnessId
    ? { fromHarnessId: originalHarnessId, fromLabel: rows.find((entry) => entry.definition.id === originalHarnessId)?.definition.displayName ?? originalHarnessId }
    : null

  return {
    enabled,
    // terminal-only agents live in the catalog for the terminal menu
    // and `harness_list`, but they cannot host turns — keep them out.
    rows: rows.filter((entry) => harnessRowRunsTurns(entry) && harnessRowAvailable(entry)),
    rowsLoading,
    harnessId,
    credentialMode,
    gatewayBinding: composerGatewayBinding,
    modelGroupId: enabled && isNativeHarness ? (composerGatewayBinding ? aliasCredentialGroupKey(composerGatewayBinding) :
      harnessModelGroupKey(credentialMode, composerProviderId)) : undefined,
    harnessLabel,
    isNativeHarness,
    /** Native permission ladder of the selected Agent plus its saved preference. */
    permissionModes: row?.definition.permissionModes,
    requestedPermissionMode: harnessDefaults[harnessId]?.permissionMode,
    transport: row?.definition.transport,
    /** The active thread's full scope (primary first). */
    workspaceRoots,
    supportsAdditionalRoots,
    rowUnavailableCode: harnessRowUnavailableCode,
    refreshRows: () => {
      const hasPendingEnabled = useHarnessStore.getState().rows.some(
        (entry) => entry.definition.id !== 'kun' && entry.enabled === true && readyHarnessProfiles(entry).length === 0
      )
      if (hasPendingEnabled) void loadHarnesses(true, { waitMs: 3_000 })
      else void loadHarnesses()
      if (harnessId !== 'kun' && needsNativeCatalog) void loadHarnessModels(harnessId)
    },
    onModelPickerOpen: (open: boolean) => {
      if (!open || !isNativeHarness) return
      if (!row || (row.enabled === true && readyHarnessProfiles(row).length === 0)) {
        void loadHarnesses(true, { waitMs: 3_000, cachedOnly: true })
      }
      if (harnessId === 'cursor') void loadHarnessProviderGroups(harnessId, Boolean(providerGroupCache?.error))
      if (needsNativeCatalog && !modelCache?.loading && !modelCache?.models.length) {
        void loadHarnessModels(harnessId, Boolean(modelCache?.error))
      }
    },
    pickList,
    modelGroups,
    modelsLoading: harnessId === 'cursor' ? providerGroupCache?.loading === true : namedClaude ? !claudeAccounts && !claudeAccountsError : modelCache?.loading === true,
    /** Native catalog failure reason (code or message) when no models are known. */
    modelsError: (harnessId === 'cursor' ? providerGroupCache?.error : namedClaude ? claudeAccountsError : modelCatalogFailed)
      ? (!namedClaude && harnessId !== 'cursor' ? modelCache?.errorCode : undefined) ?? 'unavailable' : undefined,
    modelsRetrying: !namedClaude && harnessId !== 'cursor' && modelCatalogFailed && modelCache?.errorCode !== 'auth_required' &&
      HARNESS_MODEL_RETRY_DELAYS_MS[modelFailures - 1] !== undefined,
    /** The selected native-login profile has no current readiness proof. */
    nativeProfileReady: Boolean(row && harnessProfileReady(row, { harnessId, credentialMode: 'native-login', providerId: composerProviderId || undefined })),
    onModelChange,
    harnessCommands,
    hasHarnessCommandCatalog,
    needsSwitchConfirm,
    selectHarness,
    selectHarnessModel: (nextId: string, modelId: string, groupId?: string): boolean =>
      selectHarness(nextId, undefined, { modelId, groupId }),
    selectSourceModel: (nextId: string, modelId: string, groupId?: string): boolean => {
      const state = useChatStore.getState()
      if (!enabled || state.activeThreadId !== activeThreadId) return false
      if (!activeThreadId) return selectHarness(nextId, undefined, { modelId, groupId, draftSourceOnly: true })
      // Saved sessions keep the same model memory and handoff behavior as before.
      if (nextId !== harnessId) return selectHarness(nextId, undefined, { modelId, groupId })
      const changeModel = onModelChange ?? onComposerModelChange
      if (!changeModel) return false
      changeModel(modelId, groupId)
      return true
    },
    /**
     * A pick that moves a started thread to another Agent. It only takes effect
     * on the next message (which carries the handoff brief), so it is shown and
     * revertible instead of blocking the pick behind a confirmation.
     */
    handoff: pendingHandoff,
    revertHandoff: (): void => { if (pendingHandoff) selectHarness(pendingHandoff.fromHarnessId) },
    continuation,
    isolation,
    managedDraft,
    worktreeGit,
    selectIsolation: (next: 'local' | 'worktree'): void => {
      if (next === 'worktree' && worktreeGit.status === 'not-git') return
      setComposerIsolation(next, next === 'worktree' ? { kind: 'default-branch' } : undefined)
    },
    prep: prep as TaskWorkspacePrep | undefined,
    boundWorkspaceId: threadTaskWorkspaceId?.trim() || prep?.workspaceId || undefined,
    retryWorkspacePrep: (): void => {
      if (activeThreadId) void requestAdeThreadWorkspace(activeThreadId, worktreeGit.startFrom)
    }
  }
}
