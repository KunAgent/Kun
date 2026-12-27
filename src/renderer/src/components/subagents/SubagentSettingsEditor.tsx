import type { ReactElement } from 'react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { managedAccountForRoute } from '../../../../../kun/src/contracts/harness-accounts'
import type {
  KunSubagentProfileV1,
  KunSubagentSurfaceV1,
  KunSubagentsSettingsV1,
  ModelReasoningEffort
} from '@shared/app-settings'
import { confirmDialog } from '../../lib/confirm-dialog'
import { useChatStore } from '../../store/chat-store'
import { BUILTIN_AGENT_CATALOG } from '../../../../../kun/src/delegation/builtin-agent-catalog'

export type { SubagentSettingsEditorProps } from './subagent-settings-support'
import {
  AGENT_CATEGORY_ORDER,
  BUILTIN_AGENT_BY_ID,
  BUILTIN_AGENTS,
  BUILTIN_IDS,
  categoryRoute,
  EMPTY_SUBAGENTS,
  loadWorkspaceAgentCatalog,
  profileAvailableOnSurface,
  profileSurfaces,
  SETTINGS_PAGE_SIZE,
  workspaceProfileToKun,
  type AgentCatalogFilter,
  type AgentCategory,
  type AgentCategoryFilter,
  type CatalogAgent,
  type RoleSlot,
  type SubagentSettingsEditorProps,
  type SubagentSettingsTab,
  type SurfaceTab,
  type WorkspaceAgentJson
} from './subagent-settings-support'
export { SubagentPanelHeader } from './SubagentProfileControls'
import { SubagentSettingsContent } from './SubagentSettingsContent'
import { LIST_EXIT_CLEAR_CLEANUP_MS, useListExitMotion } from '../sidebar/use-list-exit-motion'
export function SubagentSettingsEditor({
  kun,
  onPatch,
  variant,
  className
}: SubagentSettingsEditorProps): ReactElement {
  const { t } = useTranslation('common')
  const { t: tSettings } = useTranslation('settings')
  const composerModelGroups = useChatStore((s) => s.composerModelGroups)
  const activeRoute = useChatStore((s) => s.route)
  const workspaceRoot = useChatStore((s) => s.workspaceRoot)
  const loadComposerModels = useChatStore((s) => s.loadComposerModels)
  const [dialog, setDialog] = useState<{ profile: KunSubagentProfileV1; isNew: boolean } | null>(null)
  const [settingsTab, setSettingsTab] = useState<SubagentSettingsTab>('policy')
  const [catalogQuery, setQuery] = useState('')
  const [createdId, setCreatedId] = useState<string | null>(null)
  const [collapsedSearch, setCollapsedSearch] = useState<Set<AgentCategory>>(new Set())
  const setCatalogQuery = (query: string): void => {
    setQuery(query)
    setCollapsedSearch(new Set())
  }
  const [categoryFilter, setCategoryFilter] = useState<AgentCategoryFilter>(variant === 'panel' ? 'base' : 'all')
  const [selectedSurface, setSelectedSurface] = useState<SurfaceTab>('shared')
  const [catalogPage, setCatalogPage] = useState(1)
  const [selectedProfileId, setSelectedProfileId] = useState<string | null>()
  const [collapsedCategories, setCollapsedCategories] = useState<Set<AgentCategory>>(
    () => new Set(variant === 'panel' ? [] : AGENT_CATEGORY_ORDER.slice(1))
  )
  const [systemRolesOpen, setSystemRolesOpen] = useState(false)
  const [workspaceAgents, setWorkspaceAgents] = useState<WorkspaceAgentJson[]>([])
  const workspaceIds = useMemo(() => new Set(workspaceAgents.map(({ id }) => id)), [workspaceAgents])
  const agentExits = useListExitMotion<CatalogAgent>(
    (agent) => agent.profile.id,
    variant === 'settings' ? LIST_EXIT_CLEAR_CLEANUP_MS : undefined
  )
  const clearAgentExits = agentExits.clear
  const subagents = kun.subagents ?? EMPTY_SUBAGENTS
  // Compaction always runs in model mode (the heuristic fold is only a silent
  // fallback when the model call fails), so there is no user-facing mode toggle.
  // The model lives under contextCompaction.summaryModel (distinct from the
  // top-level kun.summaryModel, which drives the session-summary role).
  const compactionSlot: RoleSlot = {
    model: kun.contextCompaction.summaryModel ?? '',
    providerId: kun.contextCompaction.summaryProviderId ?? ''
  }
  const smallModel: RoleSlot = { model: kun.smallModel ?? '', providerId: kun.smallModelProviderId ?? '' }
  const titleSlot: RoleSlot = { model: kun.titleModel ?? '', providerId: kun.titleProviderId ?? '' }
  const summarySlot: RoleSlot = { model: kun.summaryModel ?? '', providerId: kun.summaryProviderId ?? '' }
  const codeReviewSlot: RoleSlot = { model: kun.codeReviewModel ?? '', providerId: kun.codeReviewProviderId ?? '' }
  const planSlot: RoleSlot = { model: kun.planModel ?? '', providerId: kun.planProviderId ?? '' }
  const titleReasoning = kun.titleReasoningEffort ?? 'off'
  const summaryReasoning = kun.summaryReasoningEffort ?? 'off'
  const codeReviewReasoning = kun.codeReviewReasoningEffort ?? 'off'

  useEffect(() => { void loadComposerModels() }, [loadComposerModels])

  useEffect(() => {
    let cancelled = false
    const workspace = workspaceRoot?.trim() ?? ''
    if (!workspace) {
      setWorkspaceAgents([])
      return
    }
    void loadWorkspaceAgentCatalog(workspace).then((agents) => {
      if (cancelled) return
      setWorkspaceAgents(agents)
      if (agents.length === 0) return
      // Sidebar defaults to the base filter; promote to "all" once so
      // workspace-defined custom roles are visible without hunting filters.
      if (variant === 'panel') {
        setCategoryFilter((current) => (current === 'base' ? 'all' : current))
      }
      setCollapsedCategories((current) => {
        if (!current.has('custom')) return current
        const next = new Set(current)
        next.delete('custom')
        return next
      })
    })
    return () => {
      cancelled = true
    }
  }, [variant, workspaceRoot])

  // Immediate controls report failures through the host's error banner. Dialog
  // saves use the original promise so the draft survives a failed write.
  const patchImmediately = useCallback((patch: Parameters<typeof onPatch>[0]): void => {
    void onPatch(patch)?.catch(() => undefined)
  }, [onPatch])

  const patchSubagents = useCallback((patch: Partial<KunSubagentsSettingsV1>): void => {
    patchImmediately({
      subagents: {
        ...subagents,
        ...patch,
        profiles: patch.profiles ?? subagents.profiles
      }
    })
  }, [patchImmediately, subagents])

  const profilePatch = useCallback((profiles: KunSubagentProfileV1[]): KunSubagentsSettingsV1 => {
    const defaultProfile = subagents.defaultProfile
    return {
      ...subagents,
      profiles,
      ...(defaultProfile && !profiles.some((profile) => profile.enabled && profile.id === defaultProfile)
        ? { defaultProfile: '' }
        : {})
    }
  }, [subagents])

  const persistProfiles = useCallback((profiles: KunSubagentProfileV1[]): void => {
    patchImmediately({ subagents: profilePatch(profiles) })
  }, [patchImmediately, profilePatch])

  // Built-ins may not be in settings yet — upsert so configuring one persists it for the first time.
  const upsertProfile = useCallback((id: string, patch: Partial<KunSubagentProfileV1>): void => {
    const baseline = subagents.profiles.find((p) => p.id === id) ?? BUILTIN_AGENTS.find((p) => p.id === id)
    if (!baseline || workspaceIds.has(id)) return
    const next = { ...baseline, ...patch }
    const exists = subagents.profiles.some((p) => p.id === id)
    persistProfiles(exists ? subagents.profiles.map((p) => (p.id === id ? next : p)) : [...subagents.profiles, next])
  }, [subagents.profiles, persistProfiles, workspaceIds])

  const setProfileModel = useCallback((id: string, model: string, providerId: string): void => {
    const previous = subagents.profiles.find((profile) => profile.id === id)
    if (previous && categoryRoute(previous) === null) return
    upsertProfile(id, {
      model: model || undefined,
      providerId: !model && managedAccountForRoute(previous?.harnessId, previous?.credentialMode) ? previous?.providerId : providerId || undefined
    })
  }, [subagents.profiles, upsertProfile])

  // Guard the persisted rows as well as the picker: one compatible route per write.
  const patchCategory = useCallback((ids: string[], patch: Pick<KunSubagentProfileV1, 'model' | 'providerId' | 'reasoningEffort'>): void => {
    const profiles = new Map(subagents.profiles.map((profile) => [profile.id, profile]))
    let route: string | undefined
    for (const id of ids) {
      const baseline = profiles.get(id) ?? BUILTIN_AGENTS.find((p) => p.id === id)
      if (!baseline || workspaceIds.has(id)) continue
      const candidate = categoryRoute(baseline)
      if (candidate === null || (route && route !== candidate)) continue
      const account = managedAccountForRoute(baseline.harnessId, baseline.credentialMode)
      if (account && patch.model && (patch.providerId ?? '') !== (baseline.providerId ?? '')) continue
      route = candidate
      profiles.set(id, { ...baseline, ...patch, ...(account ? { providerId: baseline.providerId } : {}) })
    }
    if (route) persistProfiles([...profiles.values()])
  }, [subagents.profiles, persistProfiles, workspaceIds])

  const setCategoryModels = (ids: string[], model: string, providerId: string): void => {
    patchCategory(ids, { model: model || undefined, providerId: providerId || undefined })
  }

  // Per-profile reasoning depth. 'off' is the default → store undefined so the
  // round-trip omits it (mergeKunRuntimeSettings strips 'off'/invalid).
  const setProfileReasoning = useCallback((id: string, effort: ModelReasoningEffort): void => {
    upsertProfile(id, { reasoningEffort: effort === 'off' ? undefined : effort })
  }, [upsertProfile])

  const setCategoryReasoning = (ids: string[], effort: ModelReasoningEffort): void => {
    patchCategory(ids, { reasoningEffort: effort === 'off' ? undefined : effort })
  }

  const resetCategoryConfiguration = (ids: string[]): void => {
    patchCategory(ids, { model: undefined, providerId: undefined, reasoningEffort: undefined })
  }

  const toggleEnabled = useCallback((id: string): void => {
    const cur = subagents.profiles.find((p) => p.id === id) ?? BUILTIN_AGENTS.find((p) => p.id === id)
    upsertProfile(id, { enabled: !(cur?.enabled ?? true) })
  }, [subagents.profiles, upsertProfile])

  const removeProfile = useCallback(async (id: string): Promise<void> => {
    if (workspaceIds.has(id) || BUILTIN_IDS.has(id)) return
    const p = subagents.profiles.find((x) => x.id === id)
    if (!(await confirmDialog(t('agentsView.deleteConfirm', 'Delete this agent?'), p?.name ?? id))) return
    const nextProfiles = subagents.profiles.filter((x) => x.id !== id)
    const defaultProfile = subagents.defaultProfile
    agentExits.hold(id)
    try {
      await onPatch({
        subagents: {
          ...subagents,
          profiles: nextProfiles,
          ...(defaultProfile && !nextProfiles.some((profile) => profile.enabled && profile.id === defaultProfile)
            ? { defaultProfile: '' }
            : {})
        }
      })
      agentExits.commit(id)
    } catch {
      agentExits.cancel(id)
    }
  }, [agentExits, onPatch, subagents, t, workspaceIds])

  const saveDialog = async (profile: KunSubagentProfileV1): Promise<void> => {
    if (workspaceIds.has(profile.id)) throw new Error(t('subagentsPanel.workspaceReadOnly', 'Edit this role in .kun/agents/*.md'))
    const profiles = subagents.profiles.some((p) => p.id === profile.id)
      ? subagents.profiles.map((p) => (p.id === profile.id ? profile : p))
      : [...subagents.profiles, profile]
    await onPatch({ subagents: profilePatch(profiles) })
    if (dialog?.isNew) {
      setCatalogQuery('')
      selectCategory('custom')
      setSelectedProfileId(profile.id)
      setCreatedId(profile.id)
    }
    setDialog(null)
  }

  // Compaction model override is nested under contextCompaction (not a flat
  // kun.* key), so it needs its own patch. Empty string clears it → compaction
  // falls back to the main conversation model.
  const persistCompactionSlot = useCallback((model: string, providerId: string): void => {
    patchImmediately({ contextCompaction: { summaryModel: model, summaryProviderId: providerId } })
  }, [patchImmediately])

  // Each role slot patches its own agents.kun.* override fields. The model/
  // provider keys are typed pairs on KunRuntimeSettingsV1; empty string clears
  // them server-side (mergeKunRuntimeSettings omits blank slots).
  const persistRoleSlot = useCallback(
    (
      modelKey: 'smallModel' | 'titleModel' | 'summaryModel' | 'codeReviewModel' | 'planModel',
      providerKey: 'smallModelProviderId' | 'titleProviderId' | 'summaryProviderId' | 'codeReviewProviderId' | 'planProviderId',
      model: string,
      providerId: string
    ): void => {
      patchImmediately({ [modelKey]: model, [providerKey]: providerId })
    },
    [patchImmediately]
  )

  // Persist a role-level reasoning slot to agents.kun.*. 'off' is the default;
  // mergeKunRuntimeSettings strips 'off'/invalid, so the field round-trips clean.
  const persistRoleReasoning = useCallback(
    (
      key: 'titleReasoningEffort' | 'summaryReasoningEffort' | 'codeReviewReasoningEffort',
      effort: ModelReasoningEffort
    ): void => {
      patchImmediately({ [key]: effort })
    },
    [patchImmediately]
  )

  const isBuiltin = (id: string): boolean => BUILTIN_IDS.has(id)
  const delegatable = useMemo(() => {
    // Kun always installs its first-party profiles at composition time. Until
    // the runtime contract has an explicit disabled-builtin list, presenting a
    // power switch here would be a false promise: an omitted builtin is added
    // back by mergeBuiltinSubagentProfiles(). Keep those rows honestly enabled.
    const builtins = BUILTIN_AGENTS.map((builtin) => {
      const override = subagents.profiles.find((profile) => profile.id === builtin.id)
      return override ? { ...builtin, ...override, enabled: true } : builtin
    })
    const custom = subagents.profiles.filter((p) => !BUILTIN_IDS.has(p.id))
    return [...builtins, ...custom]
  }, [subagents.profiles])

  const extensionAgentIds = useMemo(() => new Set(
    BUILTIN_AGENT_CATALOG
      .filter((agent) => agent.family !== 'base' && !workspaceIds.has(agent.id))
      .map((agent) => agent.id)
  ), [workspaceIds])
  const enabledExtensionAgentCount = delegatable.filter((profile) =>
    extensionAgentIds.has(profile.id) && profileSurfaces(profile).length > 0
  ).length
  const extensionAgentsStatus = enabledExtensionAgentCount === 0
    ? 'disabled'
    : enabledExtensionAgentCount === extensionAgentIds.size
      ? 'enabled'
      : 'partial'
  const setExtensionAgentsEnabled = useCallback((enabled: boolean): void => {
    const profilesById = new Map(subagents.profiles.map((profile) => [profile.id, profile]))
    for (const builtin of BUILTIN_AGENTS) {
      if (!extensionAgentIds.has(builtin.id)) continue
      const current = profilesById.get(builtin.id) ?? builtin
      const activeSurfaces: KunSubagentSurfaceV1[] = [
        ...(BUILTIN_AGENT_BY_ID.get(builtin.id)?.recommendedSurfaces ?? [])
      ]
      profilesById.set(builtin.id, {
        ...current,
        surfaces: enabled ? activeSurfaces : []
      })
    }
    persistProfiles([...profilesById.values()])
  }, [extensionAgentIds, persistProfiles, subagents.profiles])

  const toggleSurface = useCallback((id: string, surface: SurfaceTab): void => {
    const profile = delegatable.find((candidate) => candidate.id === id)
    if (!profile || (id === 'general' && surface === 'shared')) return
    const current = profileSurfaces(profile)
    if (surface === 'shared') {
      upsertProfile(id, { surfaces: current.includes('shared') ? [] : ['shared'] })
      return
    }
    if (current.includes('shared')) return
    const next = current.includes(surface)
      ? current.filter((candidate) => candidate !== surface)
      : [...current, surface]
    upsertProfile(id, { surfaces: next })
  }, [delegatable, upsertProfile])

  const allAgents = useMemo<CatalogAgent[]>(() => {
    const workspaceById = new Map(workspaceAgents.map((entry) => [entry.id, entry]))
    const seen = new Set<string>()
    const rows: CatalogAgent[] = []

    for (const profile of delegatable) {
      const workspace = workspaceById.get(profile.id)
      const builtin = isBuiltin(profile.id)
      const metadata = BUILTIN_AGENT_BY_ID.get(profile.id)
      if (workspace) {
        const merged = {
          ...workspaceProfileToKun(workspace),
          // Keep any GUI surface/model overrides when the same id exists in settings,
          // but the role body still comes from the workspace markdown overlay.
          ...(subagents.profiles.find((p) => p.id === profile.id)?.surfaces ? { surfaces: profile.surfaces } : {}),
          ...(profile.model ? { model: profile.model } : {}),
          ...(profile.providerId ? { providerId: profile.providerId } : {}),
          ...(profile.reasoningEffort ? { reasoningEffort: profile.reasoningEffort } : {})
        }
        const name = merged.name || merged.id
        const desc = merged.description ?? ''
        rows.push({
          profile: merged,
          builtin: false,
          source: 'workspace',
          ...(workspace.filePath ? { filePath: workspace.filePath } : {}),
          name,
          desc,
          // Overlays of first-party ids keep their catalog category so Base/filters
          // still find them; pure workspace ids land in custom.
          category: metadata?.category ?? 'custom',
          baseAgent: metadata?.family === 'base',
          searchText: [merged.id, name, desc, workspace.filePath, metadata?.name, metadata?.description]
            .filter(Boolean)
            .join(' ')
            .toLocaleLowerCase()
        })
        seen.add(profile.id)
        continue
      }
      const name = builtin
        ? t(`subagentsPanel.role.${profile.id}.name`, profile.name || profile.id)
        : profile.name || profile.id
      const desc = builtin
        ? t(`subagentsPanel.role.${profile.id}.desc`, profile.description ?? '')
        : (profile.description ?? '')
      const category: AgentCategory = metadata?.category ?? 'custom'
      const baseAgent = metadata?.family === 'base'
      rows.push({
        profile,
        builtin,
        source: builtin ? 'builtin' : 'configured',
        name,
        desc,
        category,
        baseAgent,
        searchText: [
          profile.id,
          name,
          desc,
          metadata?.name,
          metadata?.description,
          ...(metadata?.routingTerms ?? [])
        ].filter(Boolean).join(' ').toLocaleLowerCase()
      })
      seen.add(profile.id)
    }

    for (const workspace of workspaceAgents) {
      if (seen.has(workspace.id)) continue
      const profile = workspaceProfileToKun(workspace)
      const name = profile.name || profile.id
      const desc = profile.description ?? ''
      rows.push({
        profile,
        builtin: false,
        source: 'workspace',
        ...(workspace.filePath ? { filePath: workspace.filePath } : {}),
        name,
        desc,
        category: 'custom',
        baseAgent: false,
        searchText: [profile.id, name, desc, workspace.filePath].filter(Boolean).join(' ').toLocaleLowerCase()
      })
    }

    return rows.sort((left, right) => {
      const categoryDelta = AGENT_CATEGORY_ORDER.indexOf(left.category) - AGENT_CATEGORY_ORDER.indexOf(right.category)
      return categoryDelta || left.name.localeCompare(right.name)
    })
  }, [delegatable, subagents.profiles, t, workspaceAgents])

  const panelSurface: Exclude<SurfaceTab, 'shared'> = activeRoute === 'write'
    ? 'write'
    : activeRoute === 'design'
      ? 'design'
      : 'code'

  const catalogAgents = useMemo(() => variant === 'settings' ? allAgents
    : allAgents.filter(({ profile }) => profileAvailableOnSurface(profile, panelSurface)), [allAgents, panelSurface, variant])
  const delegatableCount = catalogAgents.filter(({ profile }) => profile.enabled && profile.mode !== 'primary').length
  const normalizedQuery = catalogQuery.trim().toLocaleLowerCase()
  const filteredCatalogAgents = useMemo(() => catalogAgents.filter((agent) => {
    if (categoryFilter === 'base' && !agent.baseAgent) return false
    if (categoryFilter !== 'all' && categoryFilter !== 'base' && agent.category !== categoryFilter) return false
    return !normalizedQuery || agent.searchText.includes(normalizedQuery)
  }), [catalogAgents, categoryFilter, normalizedQuery])

  const pageCount = Math.max(1, Math.ceil(filteredCatalogAgents.length / SETTINGS_PAGE_SIZE))
  const visibleCatalogAgents = variant === 'settings'
    ? filteredCatalogAgents.slice((catalogPage - 1) * SETTINGS_PAGE_SIZE, catalogPage * SETTINGS_PAGE_SIZE)
    : filteredCatalogAgents

  useEffect(() => {
    setCatalogPage(1)
  }, [catalogQuery, categoryFilter, selectedSurface])

  useEffect(() => {
    clearAgentExits()
  }, [catalogPage, catalogQuery, categoryFilter, clearAgentExits, selectedSurface, variant])

  useEffect(() => {
    if (catalogPage > pageCount) setCatalogPage(pageCount)
  }, [catalogPage, pageCount])

  // Wait for the host to return the saved roster, including its normalized
  // name/order, before revealing the row (which can be on a later page).
  useEffect(() => {
    if (!createdId) return
    const index = filteredCatalogAgents.findIndex(({ profile }) => profile.id === createdId)
    if (index < 0) return
    const page = Math.floor(index / SETTINGS_PAGE_SIZE) + 1
    if (variant === 'settings' && catalogPage !== page) setCatalogPage(page)
    else setCreatedId(null)
  }, [catalogPage, createdId, filteredCatalogAgents, variant])

  const exitScopePrefix = variant === 'settings' ? 'settings:' : `panel:${panelSurface}:`
  const groupedCatalogAgents = AGENT_CATEGORY_ORDER
    .map((category) => {
      const agents = visibleCatalogAgents.filter((agent) => agent.category === category)
      const entries = agentExits.merge(`${exitScopePrefix}${category}`, agents)
      return { category, agents, entries }
    })
    .filter((group) => group.entries.length > 0)

  const categoryCounts = useMemo(() => new Map<AgentCatalogFilter, number>([
    ['base', catalogAgents.filter((agent) => agent.baseAgent).length],
    ...AGENT_CATEGORY_ORDER.map((category): [AgentCatalogFilter, number] => [
      category,
      catalogAgents.filter((agent) => agent.category === category).length
    ])
  ]), [catalogAgents])

  const selectedCatalogAgent = variant === 'panel' && selectedProfileId === null ? null
    : visibleCatalogAgents.find((agent) => agent.profile.id === selectedProfileId) ?? visibleCatalogAgents[0] ?? null
  const configuredCount = catalogAgents.filter(({ profile }) => Boolean(
    profile.model || profile.providerId || profile.reasoningEffort
  )).length

  const toggleCategory = useCallback((category: AgentCategory): void => {
    const update = normalizedQuery ? setCollapsedSearch : setCollapsedCategories
    update((current) => {
      const next = new Set(current)
      if (next.has(category)) next.delete(category)
      else next.add(category)
      return next
    })
  }, [normalizedQuery])

  const selectCategory = useCallback((category: AgentCategoryFilter): void => {
    setCategoryFilter(category)
    setCollapsedSearch(new Set())
    if (category === 'all') return
    // Base is a filter spanning several categories, not itself a category.
    // Open those groups on selection, then leave each toggle independent.
    const targets = category === 'base'
      ? catalogAgents.filter((agent) => agent.baseAgent).map((agent) => agent.category)
      : [category]
    setCollapsedCategories((current) => {
      const next = new Set(current)
      for (const target of targets) next.delete(target)
      return next.size === current.size ? current : next
    })
  }, [catalogAgents])

  const selectCatalogAgent = useCallback((agent: CatalogAgent): void => {
    setSelectedProfileId(variant === 'panel' && selectedCatalogAgent === agent ? null : agent.profile.id)
    setCollapsedCategories((current) => {
      if (!current.has(agent.category)) return current
      const next = new Set(current)
      next.delete(agent.category)
      return next
    })
  }, [variant, selectedCatalogAgent])

  return <SubagentSettingsContent context={{
    variant, className, t, tSettings, settingsTab, setSettingsTab, subagents, patchSubagents,
    dialog, setDialog, selectedSurface, setSelectedSurface, catalogQuery, setCatalogQuery,
    categoryFilter, catalogAgents, selectCategory, categoryCounts, groupedCatalogAgents,
    createdId, delegatableCount, collapsedCategories: normalizedQuery ? collapsedSearch : collapsedCategories,
    toggleCategory, composerModelGroups, setCategoryModels,
    setCategoryReasoning, resetCategoryConfiguration, selectedCatalogAgent, selectCatalogAgent,
    filteredCatalogAgents, catalogPage, pageCount, setCatalogPage, setProfileModel,
    setProfileReasoning, toggleSurface, toggleEnabled, removeProfile, compactionSlot,
    persistCompactionSlot, codeReviewSlot, codeReviewReasoning, persistRoleSlot,
    persistRoleReasoning, planSlot, titleSlot, titleReasoning, summarySlot, summaryReasoning,
    smallModel, saveDialog, isBuiltin, extensionAgentsStatus, enabledExtensionAgentCount,
    setExtensionAgentsEnabled, delegatable, panelSurface, configuredCount, extensionAgentIds, systemRolesOpen,
    setSystemRolesOpen
  }} />
}
