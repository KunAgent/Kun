import { bindReadyTaskWorkspace } from './chat-store-runtime-helpers'
import { readThreadWorktreeRegistry } from '../lib/thread-worktree-registry'
import type i18next from 'i18next'
import type { AppSettingsV1, TurnReasoningEffort } from '@shared/app-settings'
import type { ModelProviderModelGroup } from '@shared/kun-gui-api'
import { rendererRuntimeClient } from '../agent/runtime-client'
import {
  mergeChatGptSubscriptionSpeedCatalog,
  probeChatGptSubscriptionSpeedCatalog,
  readChatGptSubscriptionSpeedCatalogs
} from '../lib/codex-subscription-speed-catalog'
import { extensionWorkbenchClient } from '../extensions/extension-workbench-client'
import { readRemoteLocaleOverride } from '../lib/remote-mobile'
import { applyColorPalette } from '../lib/color-palettes'
import {
  effectiveCodeWorkspaceRoot,
  readRemovedCodeWorkspaces
} from '../lib/removed-code-workspaces'
import type { AppRoute, ChatState, ChatStoreGet, ChatStoreSet, InitialSetupMode, PluginHostRoute, SettingsRouteSection } from './chat-store-types'
import { getProvider } from '../agent/registry'
import { currentCodeWorkspaceRoot } from './chat-store-current-workspace'
import {
  markThreadWorkspacePreparing,
  markThreadWorkspacePrepFailed,
  receiveTaskWorkspaceRecord,
  useTaskWorkspaceStore
} from './task-workspace-store'
import type { ComposerPlanMode } from './chat-store-helpers'
import {
  composerReasoningEffortForSelection,
  isNativeAgentRoute,
  rememberThreadComposerReasoning,
  persistComposerIsolation,
  persistComposerSpeedTier,
  persistComposerPersonaId,
  persistComposerProviderId,
  providerIdForComposerModel,
  rememberThreadComposerHarness,
  rememberThreadComposerSelection,
  readStoredComposerProviderId
} from './chat-store-helpers'
import {
  rememberCatalogComposerSelection,
  resolveCatalogComposerSelection
} from './chat-store-thread-composer-state'
import { useProjectBoardStore } from '../project-board/project-board-store'
import { effectiveHarnessId } from '../lib/ade-composer-harness'
import { isRemoteWeb } from '../lib/remote-mobile'

/**
 * Retired workspace modes stay readable as persisted or remote route values,
 * but open inside Code: Design became a Kun surface and Rooms became Code
 * conversations.
 */
function activeAppRoute<R extends AppRoute>(route: R): R | 'chat' | 'agent-chat' {
  if (route === 'design' || (route === 'wardrobe' && !isRemoteWeb())) return 'chat'
  if (route === 'rooms') return 'agent-chat'
  return route
}

function composerUsesKunWorkflows(state: ChatState): boolean {
  const thread = (state.threads ?? []).find((candidate) => candidate.id === state.activeThreadId) ??
    state.adeThreads?.find((candidate) => candidate.id === state.activeThreadId)
  const providerId = state.composerProviderId || thread?.providerId
  const providerKind = (state.composerModelGroups ?? []).find((group) => group.providerId === providerId)?.kind
  return effectiveHarnessId(state.composerHarnessId ?? '', thread?.harnessId, providerKind) === 'kun'
}

type CreateAppActionsOptions = {
  set: ChatStoreSet
  get: ChatStoreGet
  i18n: typeof i18next
  persistComposerModel: (model: string) => void
  persistComposerMode: (mode: ComposerPlanMode) => void
  persistComposerReasoningEffort: (
    modelId: string,
    providerId: string,
    effort: TurnReasoningEffort
  ) => void
  persistComposerFastMode: (enabled: boolean) => void
  rememberThreadComposerMode: (threadId: string, mode: ComposerPlanMode) => void
  readStoredComposerModel: (allowedIds: readonly string[]) => string
  mergeComposerPickList: (upstreamOk: boolean, upstreamIds: string[]) => string[]
  fallbackComposerModel: (
    pickList: readonly string[],
    runtimeDefault: string,
    modelGroups?: readonly ModelProviderModelGroup[]
  ) => string
  getComposerModelLoadPromise: () => Promise<void> | null
  setComposerModelLoadPromise: (promise: Promise<void> | null) => void
  applyTheme: (theme: AppSettingsV1['theme']) => void
  applyUiFontScale: (scale: AppSettingsV1['uiFontScale']) => void
  applyChatContentMaxWidth: (widthPx: AppSettingsV1['chatContentMaxWidthPx']) => void
  applyCursorSpotlight: (enabled: boolean) => void
  applyCursorSpotlightColor: (color: AppSettingsV1['cursorSpotlightColor']) => void
  applyStreamingTextEffect?: (effect: AppSettingsV1['streamingTextEffect']) => void
  applyDarkUiColors: (colors: AppSettingsV1['darkUiColors']) => void
  applyWriteTypography: (typography: AppSettingsV1['write']['typography']) => void
  applyDocumentLocale: (locale: AppSettingsV1['locale']) => void
  workspaceLabelFromPath: (workspaceRoot: string) => string
  normalizeWorkspaceRoot: (workspaceRoot?: string | null) => string
}

export function createAppActions(options: CreateAppActionsOptions): Pick<
  ChatState,
  | 'setError'
  | 'setComposerMode'
  | 'setComposerExecutionSettings'
  | 'setComposerOrchestration'
  | 'setComposerModel'
  | 'setDraftComposerSource'
  | 'setComposerHarness'
  | 'setComposerGatewayBinding'
  | 'setComposerIsolation'
  | 'requestAdeThreadWorkspace'
  | 'setComposerReasoningEffort'
  | 'setComposerFastMode'
  | 'setComposerSpeedTier'
  | 'setComposerAgentId'
  | 'setComposerPersonaId'
  | 'loadComposerModels'
  | 'setRoute'
  | 'openWrite'
  | 'openSettings'
  | 'closeSettings'
  | 'openPlugins'
  | 'openClaw'
  | 'openBoard'
  | 'openSchedule'
  | 'openWorkflow'
  | 'openDesign'
  | 'openInitialSetup'
  | 'closeInitialSetup'
  | 'selectInspectorItem'
  | 'applyI18nFromSettings'
  | 'reloadUiSettings'
> {
  const {
    set,
    get,
    i18n,
    persistComposerModel,
    persistComposerMode,
    persistComposerReasoningEffort,
    persistComposerFastMode,
    rememberThreadComposerMode,
    readStoredComposerModel,
    mergeComposerPickList,
    fallbackComposerModel,
    getComposerModelLoadPromise,
    setComposerModelLoadPromise,
    applyTheme,
    applyUiFontScale,
    applyChatContentMaxWidth,
    applyCursorSpotlight,
    applyCursorSpotlightColor,
    applyStreamingTextEffect,
    applyDarkUiColors,
    applyWriteTypography,
    applyDocumentLocale,
    workspaceLabelFromPath,
    normalizeWorkspaceRoot
  } = options
  // Settings may finish saving while the startup model read is still in
  // flight. Keep one follow-up read so the composer does not retain the
  // stale provider list returned by that earlier request.
  let queuedComposerModelReload: Promise<void> | null = null

  return {
    setError: (message) => set({ error: message }),

    setComposerMode: (mode) => {
      const state = get()
      const activeThreadId = state.activeThreadId
      const nextMode = composerUsesKunWorkflows(state) ? mode : 'agent'
      if (activeThreadId) {
        rememberThreadComposerMode(activeThreadId, nextMode)
      } else {
        persistComposerMode(nextMode)
      }
      set({ composerMode: nextMode })
    },

    setComposerOrchestration: (mode) => {
      set({ composerOrchestration: composerUsesKunWorkflows(get()) ? mode : 'direct' })
    },

    setComposerExecutionSettings: (settings) => {
      set({ composerExecutionSettings: settings })
    },

    setComposerModel: (modelId, providerId, source = 'user') => {
      const nextProviderId = providerId === undefined
        ? providerIdForComposerModel(get().composerModelGroups, modelId) : providerId.trim()
      const state = get()
      const activeThreadId = state.activeThreadId
      const nativeSelection = Boolean(state.composerHarnessId && state.composerHarnessId !== 'kun')
      const keepKunUltra = state.composerReasoningEffort === 'kun-ultra' && !nativeSelection &&
        effectiveHarnessId('', undefined, state.composerModelGroups.find((group) => group.providerId === nextProviderId)?.kind) === 'kun'
      if (activeThreadId) {
        const harnessId = state.composerHarnessId?.trim() ?? ''
        rememberThreadComposerSelection(
          activeThreadId,
          modelId,
          nextProviderId,
          'user',
          harnessId
            ? { harnessId, credentialMode: state.composerCredentialMode }
            : undefined,
          keepKunUltra ? 'kun-ultra' : undefined
        )
      } else if (!nativeSelection) {
        persistComposerModel(modelId)
        persistComposerProviderId(nextProviderId)
      }
      set({
        ...(state.composerGatewayBinding ? { composerGatewayBinding: undefined } : {}),
        composerModel: modelId,
        composerProviderId: nextProviderId,
        ...(!activeThreadId && source === 'user'
          ? { composerRouteExplicitWorkspaceRoot: normalizeWorkspaceRoot(state.workspaceRoot) }
          : {}),
        composerReasoningEffort: keepKunUltra ? 'kun-ultra' : composerReasoningEffortForSelection(
          state.composerModelGroups,
          modelId,
          nextProviderId,
          { nativeAgent: isNativeAgentRoute(state.composerHarnessId, state.composerCredentialMode) }
        )
      })
      const trimmed = modelId.trim()
      const extensionProvider = state.composerModelGroups.find(
        (group) => group.providerId === nextProviderId
      )?.extensionProvider
      if (
        !activeThreadId && !nativeSelection &&
        !extensionProvider &&
        trimmed &&
        trimmed.toLowerCase() !== 'auto' &&
        typeof window.kunGui !== 'undefined'
      ) {
        void window.kunGui.saveSettingsSilent({
          agents: { kun: { model: trimmed, providerId: nextProviderId } }
        })
      }
    },

    setDraftComposerSource: ({ harnessId, credentialMode, modelId, providerId, gatewayBinding }) => {
      const state = get()
      if (state.activeThreadId) return false
      const externalAgent = harnessId !== 'kun'
      const nextProviderId = gatewayBinding ? '' : providerId
      const keepKunUltra = state.composerReasoningEffort === 'kun-ultra' && !externalAgent
      set({
        composerHarnessId: harnessId,
        composerCredentialMode: credentialMode,
        composerModel: modelId,
        composerProviderId: nextProviderId,
        composerGatewayBinding: gatewayBinding ? structuredClone(gatewayBinding) : undefined,
        composerRouteExplicitWorkspaceRoot: normalizeWorkspaceRoot(state.workspaceRoot),
        composerReasoningEffort: keepKunUltra ? 'kun-ultra' : composerReasoningEffortForSelection(
          state.composerModelGroups, modelId, nextProviderId,
          { nativeAgent: isNativeAgentRoute(harnessId, credentialMode), persist: false }
        ),
        // External Agents cannot run Kun workflows; enforce this only in memory.
        ...(externalAgent ? { composerMode: 'agent' as const, composerOrchestration: 'direct' as const } : {})
      })
      return true
    },

    setComposerGatewayBinding: (binding) => {
      const state = get()
      if (state.activeThreadId) rememberThreadComposerSelection(state.activeThreadId, state.composerModel,
        binding ? '' : state.composerProviderId, 'user', { harnessId: state.composerHarnessId,
          credentialMode: state.composerCredentialMode, ...(binding ? { gatewayBinding: binding } : {}) })
      set({ composerGatewayBinding: binding ? structuredClone(binding) : undefined, ...(binding ? { composerProviderId: '' } : {}) })
    },

    setComposerHarness: (harnessId, credentialMode) => {
      const nextHarnessId = harnessId.trim()
      const nextCredentialMode = credentialMode?.trim() ?? ''
      const activeThreadId = get().activeThreadId
      if (activeThreadId) {
        rememberThreadComposerHarness(activeThreadId, nextHarnessId, nextCredentialMode)
      }
      const externalAgent = Boolean(nextHarnessId && nextHarnessId !== 'kun')
      if (externalAgent) {
        if (activeThreadId) rememberThreadComposerMode(activeThreadId, 'agent')
        else persistComposerMode('agent')
      }
      set({
        ...(externalAgent ? { composerMode: 'agent' as const, composerOrchestration: 'direct' as const } : {}),
        ...(externalAgent && get().composerReasoningEffort === 'kun-ultra' ? { composerReasoningEffort: 'auto' as const } : {}),
        ...(get().composerGatewayBinding ? { composerGatewayBinding: undefined } : {}),
        composerHarnessId: nextHarnessId,
        composerCredentialMode: nextCredentialMode,
        ...(!activeThreadId
          ? { composerRouteExplicitWorkspaceRoot: normalizeWorkspaceRoot(get().workspaceRoot) }
          : {})
      })
    },

    setComposerIsolation: (isolation, startFrom) => {
      // Persisted so the choice doubles as the default for new sessions
      // (the Worktree settings "default isolation" row edits the same key).
      persistComposerIsolation(isolation)
      set({
        composerIsolation: isolation,
        composerIsolationExplicitWorkspaceRoot: normalizeWorkspaceRoot(get().workspaceRoot),
        adeDraftRevision: (get().adeDraftRevision ?? 0) + 1,
        composerWorktreeStartFrom: isolation === 'worktree' ? startFrom : undefined
      })
    },

    requestAdeThreadWorkspace: async (threadId, startFrom) => {
      const provider = getProvider()
      if (!provider.createTaskWorkspace) return false
      const thread = (get().threads.find((t) => t.id === threadId) ??
        (get().adeThreads ?? []).find((t) => t.id === threadId))
      if (thread?.taskWorkspaceId || readThreadWorktreeRegistry().worktrees[threadId]) return true
      const sourceRoot = normalizeWorkspaceRoot(
        thread?.workspace ?? currentCodeWorkspaceRoot(get(), await rendererRuntimeClient.getSettings())
      )
      if (!sourceRoot) {
        set({ error: i18n.t('common:workspaceRequiredToCreateThread') })
        return false
      }
      const previousPrep = useTaskWorkspaceStore.getState().prepByThread[threadId]
      const retryId = previousPrep?.state === 'failed' ? previousPrep.workspaceId : ''
      markThreadWorkspacePreparing(threadId, retryId)
      try {
        if (retryId && !provider.retryTaskWorkspace) throw new Error('Workspace retry is unavailable.')
        const created = retryId ? await provider.retryTaskWorkspace!(retryId) : await provider.createTaskWorkspace({
          ownerThreadId: threadId,
          sourceRoot,
          isolation: 'worktree',
          ...(startFrom ? { startFrom } : {})
        })
        receiveTaskWorkspaceRecord(created.record)
        if (created.record.state === 'ready') {
          await bindReadyTaskWorkspace({ threadId, workspaceId: created.record.workspaceId, state: 'ready',
            workspace: { path: created.record.path } }, set, get)
        }
        return true
      } catch (error) {
        markThreadWorkspacePrepFailed(
          threadId,
          error instanceof Error ? error.message : String(error)
        )
        return false
      }
    },

    setComposerReasoningEffort: (effort) => {
      const state = get()
      if (effort === 'kun-ultra' && !composerUsesKunWorkflows(state)) return
      persistComposerReasoningEffort(
        state.composerModel,
        state.composerProviderId,
        effort
      )
      if (state.activeThreadId && effort === 'kun-ultra') {
        rememberThreadComposerSelection(state.activeThreadId, state.composerModel, state.composerProviderId, 'user',
          { harnessId: 'kun', credentialMode: 'provider' }, effort)
      } else if (state.activeThreadId) rememberThreadComposerReasoning(state.activeThreadId, effort)
      set({ composerReasoningEffort: effort })
    },

    setComposerFastMode: (enabled) => {
      persistComposerFastMode(enabled)
      set({ composerFastMode: enabled, composerSpeedTier: enabled ? 'priority' : 'standard' })
    },

    setComposerSpeedTier: (tier) => {
      if (tier === 'ultrafast') persistComposerSpeedTier('ultrafast')
      else persistComposerFastMode(tier === 'priority')
      set({ composerSpeedTier: tier, composerFastMode: tier === 'priority' })
    },

    setComposerAgentId: (agentId) => {
      set({ composerAgentId: agentId.trim() })
    },

    setComposerPersonaId: (presetId) => {
      const normalized = presetId.trim()
      set({ composerPersonaId: normalized })
      persistComposerPersonaId(normalized)
    },

    loadComposerModels: async () => {
      const existingLoad = getComposerModelLoadPromise()
      if (existingLoad) {
        if (!queuedComposerModelReload) {
          queuedComposerModelReload = existingLoad
            .catch(() => undefined)
            .then(() => get().loadComposerModels())
            .finally(() => {
              queuedComposerModelReload = null
            })
        }
        return queuedComposerModelReload
      }
      if (typeof window.kunGui === 'undefined') return
      set({ composerModelCatalogStatus: 'loading' })
      const task = (async () => {
        const [res, extensionProviders] = await Promise.all([
          window.kunGui.fetchUpstreamModels(),
          extensionWorkbenchClient.listModelProviders(get().workspaceRoot || undefined).catch(() => [])
        ])
        const extensionGroups: ModelProviderModelGroup[] = extensionProviders.flatMap((provider) => {
          if (!provider.binding?.valid) return []
          const model = provider.models.find((candidate) => candidate.id === provider.binding?.modelId)
          if (!model) return []
          const inputModalities = [
            'text' as const,
            ...(model.capabilities.input.includes('image') ? ['image' as const] : [])
          ]
          return [{
            providerId: provider.providerId,
            label: `${provider.displayName} · ${provider.extensionDisplayName}`,
            modelIds: [model.id],
            accountId: provider.binding.accountId,
            extensionProvider: {
              extensionId: provider.extensionId,
              extensionVersion: provider.extensionVersion,
              localProviderId: provider.localProviderId
            },
            modelProfiles: {
              [model.id]: {
                inputModalities,
                outputModalities: ['text'],
                supportsToolCalling: model.capabilities.tools,
                messageParts: model.capabilities.input.includes('image')
                  ? ['text', 'image_url', 'input_image']
                  : ['text'],
                ...(model.capabilities.maxContextTokens
                  ? { contextWindowTokens: model.capabilities.maxContextTokens }
                  : {}),
                ...(model.capabilities.maxOutputTokens
                  ? { maxOutputTokens: model.capabilities.maxOutputTokens }
                  : {}),
                ...(model.capabilities.reasoning ? {
                  reasoning: {
                    supportedEfforts: ['low', 'medium', 'high'],
                    defaultEffort: 'medium',
                    requestProtocol: 'none'
                  }
                } : {})
              }
            }
          }]
        })
        const upstreamGroups = res.ok ? res.modelGroups ?? [] : []
        const groups = mergeChatGptSubscriptionSpeedCatalog(
          [...upstreamGroups, ...extensionGroups],
          await readChatGptSubscriptionSpeedCatalogs(upstreamGroups)
        )
        const upstreamIds = res.ok ? res.modelIds : []
        const knownModelIds = new Set(upstreamIds.map((model) => model.trim().toLowerCase()))
        const catalogModelIds = groups.flatMap((group) => group.modelIds.filter((model) => {
          const key = model.trim().toLowerCase()
          if (!key || knownModelIds.has(key)) return false
          knownModelIds.add(key)
          return true
        }))
        const pick = mergeComposerPickList(
          res.ok || extensionGroups.length > 0,
          [...upstreamIds, ...catalogModelIds, ...extensionGroups.flatMap((group) => group.modelIds)]
        )
        const runtimeDefault = res.ok
          ? res.defaultModel?.modelId.trim() || res.defaultModelId?.trim() || ''
          : ''
        const runtimeDefaultProviderId = res.ok
          ? res.defaultModel?.providerId.trim() ?? ''
          : ''
        set((state) => {
          const catalogState = {
            ...state,
            composerPickList: pick,
            composerModelGroups: groups
          }
          const selection = resolveCatalogComposerSelection(catalogState, {
            runtimeDefaultModel: runtimeDefault,
            runtimeDefaultProviderId,
            globalComposerModel: state.composerModel,
            globalStoredModel: readStoredComposerModel(pick),
            globalStoredProviderId: readStoredComposerProviderId(
              groups,
              readStoredComposerModel(pick)
            )
          })
          if (!state.activeThreadId && selection.providerId !== state.composerProviderId) {
            persistComposerProviderId(selection.providerId)
          }
          rememberCatalogComposerSelection(catalogState, selection)
          return {
            composerPickList: pick,
            composerModel: selection.model,
            composerProviderId: selection.providerId,
            composerReasoningEffort: (state.composerHarnessId && state.composerHarnessId !== 'kun') ||
              (state.composerReasoningEffort === 'kun-ultra' && composerUsesKunWorkflows(state))
              ? state.composerReasoningEffort : composerReasoningEffortForSelection(
              groups,
              selection.model,
              selection.providerId
            ),
            composerModelGroups: groups,
            composerDefaultModel: runtimeDefault
              ? { modelId: runtimeDefault, providerId: runtimeDefaultProviderId }
              : null,
            composerModelCatalogStatus: 'ready'
          }
        })
        probeChatGptSubscriptionSpeedCatalog(upstreamGroups)
      })().catch((error) => {
        set({ composerModelCatalogStatus: 'error' })
        throw error
      }).finally(() => {
        setComposerModelLoadPromise(null)
      })
      setComposerModelLoadPromise(task)
      return task
    },

    setRoute: (route) => set({ route: activeAppRoute(route) }),

    openWrite: async () => {
      set({ route: 'write' })
    },

    openSettings: (section: SettingsRouteSection = 'general') =>
      set((state) => ({
        route: 'settings',
        settingsSection: section,
        settingsReturnRoute: state.route === 'settings'
          ? activeAppRoute(state.settingsReturnRoute)
          : activeAppRoute(state.route)
      })),

    closeSettings: () =>
      set((state) => ({
        route: activeAppRoute(state.settingsReturnRoute)
      })),

    openPlugins: (host?: PluginHostRoute) =>
      set((state) => ({
        route: 'plugins',
        pluginHostRoute: host ?? (state.route === 'claw' ? 'claw' : 'chat')
      })),

    openClaw: () => {
      set({ route: 'claw' })
      void get().refreshClawChannels()
    },

    openBoard: (workspaceRoot?: string) => {
      const target = normalizeWorkspaceRoot(workspaceRoot || get().workspaceRoot)
      if (target) useProjectBoardStore.getState().selectWorkspace(target)
      set({ route: 'board' })
    },

    openSchedule: () => {
      set({ route: 'schedule' })
    },

    openWorkflow: () => {
      set({ route: 'workflow' })
    },
    openDesign: () => {
      set({ route: 'chat' })
    },

    openInitialSetup: (mode: InitialSetupMode = 'required') =>
      set({ initialSetupOpen: true, initialSetupMode: mode }),

    closeInitialSetup: () => set({ initialSetupOpen: false, initialSetupMode: 'required' }),

    selectInspectorItem: (id) => set({ inspectorSelectedId: id }),

    applyI18nFromSettings: async (locale) => {
      await i18n.changeLanguage(locale)
      applyDocumentLocale(locale)
    },

    reloadUiSettings: async () => {
      if (typeof window.kunGui === 'undefined') return
      const settings = await rendererRuntimeClient.getSettings({ forceRefresh: true })
      const removedRegistry = readRemovedCodeWorkspaces()
      // A renderer-local selection (Remote mobile, persist: false) survives a
      // settings reload — the host's workspaceRoot must not snap it back.
      const workspaceRoot = get().workspaceRootLocal
        ? normalizeWorkspaceRoot(get().workspaceRoot)
        : effectiveCodeWorkspaceRoot(settings.workspaceRoot, removedRegistry)
      applyTheme(settings.theme)
      applyUiFontScale(settings.uiFontScale)
      applyChatContentMaxWidth(settings.chatContentMaxWidthPx)
      applyCursorSpotlight(settings.cursorSpotlight !== false)
      applyCursorSpotlightColor(settings.cursorSpotlightColor)
      applyStreamingTextEffect?.(settings.streamingTextEffect)
      applyDarkUiColors(settings.darkUiColors)
      applyColorPalette(settings.colorPalette, settings.darkUiColors)
      if (settings.write?.typography) applyWriteTypography(settings.write.typography)
      set({
        workspaceRoot,
        removedCodeWorkspaces: removedRegistry,
        workspaceLabel: workspaceLabelFromPath(workspaceRoot),
        conversationWorkspaceRoot: settings.conversationWorkspaceRoot || '',
        disabledSkillIds: settings.disabledSkillIds,
        codeAgentPresets: settings.codeAgentPresets,
        composerPersonaEnabled: settings.codeAgentPersonaEnabled !== false,
        graphEnabled: settings.agents.kun.graph?.enabled === true,
        composerOrchestration:
          settings.agents.kun.graph?.enabled === true && get().composerOrchestration === 'graph'
            ? 'graph'
            : 'direct',
        clawChannels: settings.claw.channels,
        activeClawChannelId: settings.claw.channels.some(
          (channel) => channel.id === get().activeClawChannelId && channel.enabled
        )
          ? get().activeClawChannelId
          : settings.claw.channels.find((channel) => channel.enabled)?.id ?? ''
      })
      // A Remote client's localStorage pick wins over the host's locale so a
      // phone's language choice does not follow the desktop's setting.
      await get().applyI18nFromSettings(readRemoteLocaleOverride() ?? settings.locale)
      if (get().runtimeConnection === 'ready') {
        void get().refreshThreads()
      }
      void get().loadComposerModels()
    }
  }
}
