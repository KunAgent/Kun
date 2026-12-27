import { selectTabByKey } from '../../lib/tab-list-navigation'
import type { ReactElement, ReactNode } from 'react'
import type { TFunction } from 'i18next'
import { managedAccountForRoute } from '../../../../../kun/src/contracts/harness-accounts'
import { useAccountModelGroups } from '../../hooks/use-account-model-groups'
import { ChevronDown, ChevronLeft, ChevronRight, Search, X } from 'lucide-react'
import type { ModelReasoningEffort } from '@shared/app-settings'
import type { ModelProviderModelGroup } from '@shared/kun-gui-api'
import { ModelSelect, ReasoningEffortPicker } from './SubagentProfileControls'
import {
  AGENT_CATEGORY_ORDER,
  REASONING_OPTIONS,
  SURFACE_TABS,
  compatibleCategoryAgents,
  normalizeStoredReasoning,
  resolveReasoningOptions,
  type AgentCatalogFilter,
  type AgentCategory,
  type AgentCategoryFilter,
  type CatalogAgent,
  type SurfaceTab
} from './subagent-settings-support'

export function EditorSettingsCard({
  title,
  description,
  action,
  children
}: {
  title: string
  description?: string
  action?: ReactNode
  children: ReactNode
}): ReactElement {
  return (
    <details className="group overflow-visible rounded-2xl border border-ds-border bg-ds-card/95 shadow-sm shadow-black/5 dark:shadow-black/25">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-5 py-3.5 transition hover:bg-ds-hover/55 group-open:border-b group-open:border-ds-border-muted [&::-webkit-details-marker]:hidden">
        <div className="min-w-0">
          <h2 className="text-[16px] font-semibold text-ds-ink">{title}</h2>
          {description ? <p className="mt-1 text-[13px] leading-5 text-ds-muted">{description}</p> : null}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {action}
          <ChevronDown className="h-4 w-4 text-ds-faint transition group-open:rotate-180" />
        </div>
      </summary>
      <div className="divide-y divide-ds-border-muted px-2 py-1">{children}</div>
    </details>
  )
}

export function CompactPolicySetting({
  title,
  description,
  children
}: {
  title: string
  description: string
  children: ReactNode
}): ReactElement {
  return (
    <div className="flex items-center gap-4 bg-ds-card px-5 py-3.5">
      <div className="min-w-0 flex-1">
        <div className="text-[13px] font-semibold text-ds-ink">{title}</div>
        <p className="mt-0.5 line-clamp-2 text-[11.5px] leading-4 text-ds-muted">{description}</p>
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  )
}

const CATEGORY_FALLBACKS: Record<AgentCategory, string> = {
  development: 'Development',
  review: 'Review',
  quality: 'Quality',
  planning: 'Planning',
  operations: 'Operations',
  research: 'Research',
  custom: 'Custom'
}

export function agentCategoryLabel(t: TFunction<'common'>, category: AgentCategory): string {
  return t(`subagentsPanel.category.${category}`, CATEGORY_FALLBACKS[category])
}

function sharedCategoryModel(agents: CatalogAgent[]): {
  model: string
  providerId: string
  mixed: boolean
} {
  if (agents.length === 0) return { model: '', providerId: '', mixed: false }
  const model = agents[0]?.profile.model ?? ''
  const providerId = agents[0]?.profile.providerId ?? ''
  const mixed = agents.some((agent) =>
    (agent.profile.model ?? '') !== model || (agent.profile.providerId ?? '') !== providerId)
  return mixed ? { model: '', providerId: '', mixed: true } : { model, providerId, mixed: false }
}

function sharedCategoryReasoning(agents: CatalogAgent[]): {
  effort: ModelReasoningEffort
  mixed: boolean
} {
  if (agents.length === 0) return { effort: 'off', mixed: false }
  const effort = normalizeStoredReasoning(agents[0]?.profile.reasoningEffort)
  const mixed = agents.some((agent) =>
    normalizeStoredReasoning(agent.profile.reasoningEffort) !== effort)
  return mixed ? { effort: 'off', mixed: true } : { effort, mixed: false }
}

export function categoryConfigurationSummary(
  agents: CatalogAgent[],
  t: TFunction<'common'>
): string {
  const sharedModel = sharedCategoryModel(agents)
  const sharedReasoning = sharedCategoryReasoning(agents)
  if (sharedModel.mixed || sharedReasoning.mixed) {
    return t('subagentsPanel.mixedConfiguration', 'Multiple configurations')
  }
  const model = sharedModel.model || t('agentsView.followDefault', 'Follow default')
  const reasoning = REASONING_OPTIONS.find((option) => option.id === sharedReasoning.effort)
  const reasoningLabel = reasoning ? t(reasoning.labelKey, reasoning.id) : sharedReasoning.effort
  return `${model} · ${reasoningLabel}`
}

export function CategoryBatchControls({
  agents: candidates,
  compact = false,
  groups,
  categoryLabel,
  onModelsChange,
  onReasoningChange,
  onReset,
  t
}: {
  agents: CatalogAgent[]
  compact?: boolean
  groups: ModelProviderModelGroup[]
  categoryLabel: string
  onModelsChange: (ids: string[], model: string, providerId: string) => void
  onReasoningChange: (ids: string[], effort: ModelReasoningEffort) => void
  onReset: (ids: string[]) => void
  t: TFunction<'common'>
}): ReactElement | null {
  const agents = compatibleCategoryAgents(candidates)
  const shared = sharedCategoryModel(agents)
  const first = agents[0]?.profile
  const owner = managedAccountForRoute(first?.harnessId, first?.credentialMode)
  const available = useAccountModelGroups(first, groups)
  if (!first) return null
  const modelGroups = owner ? available.filter((group) => group.providerId === (first.providerId ?? '')) : available
  const sharedReasoning = sharedCategoryReasoning(agents)
  const ids = agents.map((agent) => agent.profile.id)
  const hasOverrides = agents.some((agent) =>
    Boolean(agent.profile.model || (!owner && agent.profile.providerId) || agent.profile.reasoningEffort))
  const sharedOptions = REASONING_OPTIONS.filter((option) => agents.every((agent) =>
    resolveReasoningOptions(modelGroups, agent.profile.model ?? '', agent.profile.providerId ?? '')
      .some((supported) => supported.id === option.id)))
  const reasoningOptions = shared.mixed
    ? sharedOptions.length ? sharedOptions : REASONING_OPTIONS.filter((option) => option.id === 'auto')
    : resolveReasoningOptions(modelGroups, shared.model, shared.providerId)
  const controls = (
    <div
      data-testid="subagent-category-configuration"
      className="mb-2.5 min-w-0 rounded-[13px] border border-ds-border-muted bg-ds-card-muted/60 p-3"
    >
      <div className="mb-2.5 flex items-start justify-between gap-2">
        <div>
          {!compact && <div className="text-[11.5px] font-semibold text-ds-ink">
            {t('subagentsPanel.categoryConfiguration', 'Category default configuration')}
          </div>}
          <div className="mt-0.5 text-[11px] text-ds-muted">
            {t('subagentsPanel.batchEligible', 'Applies to {{count}} compatible roles in this list', { count: agents.length })}
          </div>
        </div>
        <button data-settings-action="secondary" data-settings-size="compact"
          type="button"
          disabled={!hasOverrides}
          onClick={() => onReset(ids)}
          className="shrink-0 rounded-lg px-2 py-1 text-[10px] font-semibold text-accent transition hover:bg-accent-soft disabled:cursor-not-allowed disabled:text-ds-faint disabled:hover:bg-transparent"
        >
          {t('subagentsPanel.resetCategoryConfiguration', 'Reset defaults')}
        </button>
      </div>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,215px),1fr))] items-start gap-2.5">
        <div className="min-w-0">
          <div className="mb-1.5 text-[9.5px] font-semibold uppercase tracking-wide text-ds-faint">
            {t('agentsView.fModel', 'Model')}
          </div>
          <ModelSelect
            value={shared.model}
            providerId={shared.providerId}
            groups={modelGroups}
            stretch
            emptyLabel={shared.mixed
              ? t('subagentsPanel.mixedModels', 'Mixed models')
              : undefined}
            ariaLabel={t(
              'subagentsPanel.batchModelAria',
              'Set the same model for all {{count}} agents in {{category}}',
              { count: agents.length, category: categoryLabel }
            )}
            onChange={(model, providerId) => onModelsChange(ids, model, providerId)}
          />
        </div>
        <div className="min-w-0">
          <div className="mb-1.5 text-[9.5px] font-semibold uppercase tracking-wide text-ds-faint">
            {t('subagentsPanel.reasoning', 'Reasoning')}
          </div>
          <ReasoningEffortPicker
            value={sharedReasoning.mixed ? null : sharedReasoning.effort}
            options={reasoningOptions}
            mixedLabel={sharedReasoning.mixed
              ? t('subagentsPanel.mixedReasoning', 'Mixed reasoning')
              : undefined}
            ariaLabel={t(
              'subagentsPanel.batchReasoningAria',
              'Set the same reasoning effort for all {{count}} agents in {{category}}',
              { count: agents.length, category: categoryLabel }
            )}
            onChange={(effort) => onReasoningChange(ids, effort)}
          />
        </div>
      </div>
    </div>
  )
  if (!compact) return controls
  return (
    <details className="group mb-1 min-w-0 rounded-[10px] bg-ds-card-muted/60">
      <summary className="flex cursor-pointer list-none items-center gap-2 px-2.5 py-2 text-[11.5px] text-ds-muted hover:text-ds-ink [&::-webkit-details-marker]:hidden">
        <span className="max-w-[56%] truncate font-medium">{t('subagentsPanel.categoryConfiguration', 'Category default configuration')}</span>
        <span className="ml-auto truncate">{categoryConfigurationSummary(agents, t)}</span>
        <ChevronDown aria-hidden className="h-3.5 w-3.5 shrink-0 group-open:rotate-180" />
      </summary>
      {controls}
    </details>
  )
}

export function surfaceLabel(t: TFunction<'common'>, surface: SurfaceTab): string {
  const fallbacks: Record<SurfaceTab, string> = {
    shared: 'Base',
    code: 'Code',
    write: 'Work',
    design: 'Design'
  }
  return t(`subagentsPanel.surface.${surface}`, fallbacks[surface])
}

export function SurfaceTabs({
  value,
  onChange,
  t
}: {
  value: SurfaceTab
  onChange: (surface: SurfaceTab) => void
  t: TFunction<'common'>
}): ReactElement {
  return (
    <div className="mb-3 grid grid-cols-4 gap-1 rounded-xl bg-ds-card-muted p-1" role="tablist" onKeyDown={selectTabByKey}>
      {SURFACE_TABS.map((surface) => (
        <button
          key={surface}
          type="button"
          role="tab"
          aria-selected={value === surface} tabIndex={value === surface ? 0 : -1}
          onClick={() => onChange(surface)}
          className={`rounded-lg px-2 py-1.5 text-[11px] font-semibold transition ${
            value === surface
              ? 'bg-ds-card text-accent shadow-sm'
              : 'text-ds-muted hover:text-ds-ink'
          }`}
        >
          {surfaceLabel(t, surface)}
        </button>
      ))}
    </div>
  )
}

export function CatalogPagination({
  page,
  pageCount,
  total,
  onPageChange,
  t
}: {
  page: number
  pageCount: number
  total: number
  onPageChange: (page: number) => void
  t: TFunction<'common'>
}): ReactElement {
  return (
    <nav className="mt-3 flex items-center justify-between gap-3 border-t border-ds-border-muted pt-3" aria-label={t('subagentsPanel.pagination', 'Agent pages')}>
      <span className="text-[10.5px] text-ds-muted">
        {t('subagentsPanel.pageSummary', 'Page {{page}} of {{pages}} · {{count}} agents', {
          page,
          pages: pageCount,
          count: total
        })}
      </span>
      <div className="flex items-center gap-1.5">
        <button data-settings-action="ghost" data-settings-size="icon"
          type="button"
          disabled={page <= 1}
          onClick={() => onPageChange(Math.max(1, page - 1))}
          aria-label={t('subagentsPanel.previousPage', 'Previous page')}
          className="rounded-lg border border-ds-border p-1.5 text-ds-muted transition hover:bg-ds-hover disabled:cursor-not-allowed disabled:opacity-40"
        >
          <ChevronLeft className="h-3.5 w-3.5" />
        </button>
        <span className="min-w-12 text-center text-[11px] font-semibold text-ds-ink">{page}/{pageCount}</span>
        <button data-settings-action="ghost" data-settings-size="icon"
          type="button"
          disabled={page >= pageCount}
          onClick={() => onPageChange(Math.min(pageCount, page + 1))}
          aria-label={t('subagentsPanel.nextPage', 'Next page')}
          className="rounded-lg border border-ds-border p-1.5 text-ds-muted transition hover:bg-ds-hover disabled:cursor-not-allowed disabled:opacity-40"
        >
          <ChevronRight className="h-3.5 w-3.5" />
        </button>
      </div>
    </nav>
  )
}

export function ExtensionAgentsControl({
  status,
  enabledCount,
  count,
  onToggle,
  t
}: {
  status: 'disabled' | 'partial' | 'enabled'
  enabledCount: number
  count: number
  onToggle: (enabled: boolean) => void
  t: TFunction<'common'>
}): ReactElement {
  const enabled = status === 'enabled'
  const partial = status === 'partial'
  const statusLabel = enabled
    ? t('subagentsPanel.extensionAgents.enabled', 'All enabled')
    : partial
      ? t('subagentsPanel.extensionAgents.partial', '{{enabled}}/{{count}} enabled', {
        enabled: enabledCount,
        count
      })
      : t('subagentsPanel.extensionAgents.disabled', 'Disabled')
  const toggleTarget = !enabled

  return (
    <button
      type="button"
      role="switch"
      aria-checked={enabled}
      data-state={status}
      disabled={!count}
      aria-label={t('subagentsPanel.extensionAgents.toggle', 'Toggle extension agents')}
      aria-description={statusLabel}
      onClick={() => onToggle(toggleTarget)}
      className="my-3 flex w-full min-w-0 items-center gap-2 rounded-lg text-left"
    >
      <span className="min-w-0 flex-1">
        <span className="block text-[13px] font-semibold text-ds-ink">
          {t('subagentsPanel.extensionAgents.title', 'Extension agents')} · {count}
        </span>
        <span className="block text-[11.5px] text-ds-muted">
          {t('subagentsPanel.extensionAgents.baseAlwaysAvailable', 'Base agents are always available')}
        </span>
      </span>
      <span className="max-w-[38%] text-[11.5px] text-ds-muted">{statusLabel}</span>
      <span className="sr-only">{enabled
        ? t('subagentsPanel.extensionAgents.keepBaseOnly', 'Keep base agents only')
        : partial
          ? t('subagentsPanel.extensionAgents.enableAllExtensions', 'Enable all extension agents')
          : t('subagentsPanel.extensionAgents.enableExtensions', 'Enable extension agents')}</span>
      <span className={`relative h-5 w-9 shrink-0 rounded-full transition-colors ${status !== 'disabled' ? 'bg-accent' : 'bg-ds-border'}`}>
        <span className={`absolute left-0.5 top-0.5 h-4 w-4 rounded-full bg-white shadow-sm transition-transform ${
          enabled ? 'translate-x-4' : partial ? 'translate-x-2' : 'translate-x-0'
        }`} />
      </span>
    </button>
  )
}

export function AgentCatalogToolbar({
  query,
  onQueryChange,
  selectedCategory,
  onCategoryChange,
  counts,
  total,
  t,
  compact = false
}: {
  query: string
  onQueryChange: (value: string) => void
  selectedCategory: AgentCategoryFilter
  onCategoryChange: (category: AgentCategoryFilter) => void
  counts: Map<AgentCatalogFilter, number>
  total: number
  t: TFunction<'common'>
  compact?: boolean
}): ReactElement {
  const filters: AgentCategoryFilter[] = [
    'all',
    'base',
    ...AGENT_CATEGORY_ORDER.filter((category) => category === selectedCategory || (counts.get(category) ?? 0) > 0)
  ]
  return (
    <div className={compact ? 'flex min-w-0 items-center gap-2' : 'space-y-2.5'}>
      <div className="relative min-w-0 flex-1">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ds-faint" />
        <input
          type="search"
          value={query}
          onChange={(event) => onQueryChange(event.target.value)}
          aria-label={t('subagentsPanel.search', 'Search agents')}
          placeholder={t('subagentsPanel.searchPlaceholder', 'Search names, capabilities, or scenarios')}
          className={`w-full rounded-[10px] border border-ds-border bg-ds-card pl-9 pr-9 text-ds-ink outline-none transition placeholder:text-ds-faint focus:border-accent/45 focus:ring-2 focus:ring-accent/10 ${
            compact ? 'h-9 text-[12px]' : 'h-10 text-[13px]'
          }`}
        />
        {query ? (
          <button data-settings-action="ghost" data-settings-size="icon"
            type="button"
            onClick={() => onQueryChange('')}
            aria-label={t('subagentsPanel.clearSearch', 'Clear search')}
            className="absolute right-2 top-1/2 -translate-y-1/2 rounded-md p-1 text-ds-faint hover:bg-ds-subtle hover:text-ds-ink"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        ) : null}
      </div>
      {compact ? (
        <div className="relative w-[34%] min-w-0">
          <select
            aria-label={t('subagentsPanel.filterCategory', 'Filter roles by category')}
            value={selectedCategory}
            onChange={(event) => onCategoryChange(event.target.value as AgentCategoryFilter)}
            className="h-9 w-full min-w-0 appearance-none truncate rounded-[10px] border border-ds-border bg-ds-card pl-2.5 pr-6 text-[12px] font-medium text-ds-ink"
          >
            {filters.map((filter) => (
              <option key={filter} value={filter}>
                {filter === 'all' ? t('subagentsPanel.category.all', 'All')
                  : filter === 'base' ? t('subagentsPanel.category.baseAgent', 'Base agents')
                    : agentCategoryLabel(t, filter)} · {filter === 'all' ? total : counts.get(filter)}
              </option>
            ))}
          </select>
          <ChevronDown aria-hidden className="pointer-events-none absolute right-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ds-muted" />
        </div>
      ) : (
      <div className="flex gap-1.5 overflow-x-auto pb-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        {filters.map((filter) => {
          const active = selectedCategory === filter
          const count = filter === 'all' ? total : (counts.get(filter) ?? 0)
          const label = filter === 'all'
            ? t('subagentsPanel.category.all', 'All')
            : filter === 'base'
              ? t('subagentsPanel.category.baseAgent', 'Base agents')
              : agentCategoryLabel(t, filter)
          return (
            <button
              key={filter}
              type="button"
              aria-pressed={active}
              onClick={() => onCategoryChange(filter)}
              className={`inline-flex shrink-0 items-center gap-1 rounded-lg border px-2 py-1 text-[10.5px] font-semibold transition ${
                active
                  ? 'border-accent bg-accent text-white shadow-sm'
                  : 'border-ds-border bg-ds-card text-ds-muted hover:border-accent/30 hover:text-ds-ink'
              }`}
            >
              <span>{label}</span>
              <span className={active ? 'text-white/80' : 'text-ds-faint'}>{count}</span>
            </button>
          )
        })}
      </div>
      )}
    </div>
  )
}
