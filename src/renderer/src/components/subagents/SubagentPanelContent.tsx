import type { ReactElement } from 'react'
import { ChevronRight, Plus } from 'lucide-react'
import { useAccountModelGroups } from '../../hooks/use-account-model-groups'
import { ListExitRow } from '../sidebar/ListExitRow'
import type { ListExitEntry } from '../sidebar/use-list-exit-motion'
import {
  AgentCatalogToolbar,
  CategoryBatchControls,
  ExtensionAgentsControl,
  agentCategoryLabel,
  categoryConfigurationSummary
} from './SubagentCatalogControls'
import { AgentCategorySection, CatalogAgentRow, EmptyCatalogState } from './SubagentCatalogViews'
import { ModelSelect, ReasoningEffortPicker, Row, RowActions } from './SubagentProfileControls'
import { ProfileDialog } from './SubagentProfileDialog'
import {
  categoryRoute,
  newProfile,
  normalizeStoredReasoning,
  resolveReasoningOptions,
  type AgentCategory,
  type CatalogAgent
} from './subagent-settings-support'

type Context = Record<string, any>
type CategoryGroup = { category: AgentCategory; agents: CatalogAgent[]; entries: ListExitEntry<CatalogAgent>[] }

/** The roles tab of the right-panel subagent editor (Settings has its own layout). */
export function SubagentPanelContent({ context }: { context: Context }): ReactElement {
  const {
    className, t, tSettings, subagents, patchSubagents, createdId,
    dialog, setDialog, catalogQuery, setCatalogQuery, delegatableCount,
    categoryFilter, catalogAgents, selectCategory, categoryCounts, groupedCatalogAgents,
    collapsedCategories, toggleCategory, composerModelGroups, setCategoryModels,
    setCategoryReasoning, resetCategoryConfiguration, selectedCatalogAgent, selectCatalogAgent,
    filteredCatalogAgents, saveDialog, isBuiltin, extensionAgentsStatus, enabledExtensionAgentCount,
    setExtensionAgentsEnabled, panelSurface, configuredCount, extensionAgentIds
  } = context
  return (
    <div className={`ds-no-drag flex h-full min-h-0 min-w-0 flex-col bg-ds-card [overflow-wrap:anywhere] [&_button:focus-visible]:outline [&_button:focus-visible]:outline-2 [&_button:focus-visible]:outline-accent ${className ?? ''}`}>
      <div className="min-h-0 flex-1 touch-pan-y overflow-y-auto overscroll-contain">
        <div className="border-b border-ds-border-muted px-4 pb-3 pt-1">
          <div
            role="radiogroup"
            aria-label={tSettings('subagentsUseExistingAgents')}
            className="grid grid-cols-2 gap-2"
            data-testid="subagent-delegation-mode-control"
            onKeyDown={(event) => {
              if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return
              event.preventDefault()
              const buttons = event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="radio"]')
              const next = buttons[0] === event.target ? buttons[1] : buttons[0]
              next?.focus()
              next?.click()
            }}
          >
            {[
              { value: true, title: t('subagentsPanel.mode.library', 'Pick from roles'), desc: t('subagentsPanel.mode.libraryDesc', 'Use the configured roles and models below') },
              { value: false, title: t('subagentsPanel.mode.adhoc', 'Define on the fly'), desc: t('subagentsPanel.mode.adhocDesc', 'The main agent writes a one-off role per task') }
            ].map((mode) => {
              const active = (subagents.useExistingAgents !== false) === mode.value
              return (
                <button
                  key={String(mode.value)}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  tabIndex={active ? 0 : -1}
                  onClick={() => { if (!active) patchSubagents({ useExistingAgents: mode.value }) }}
                  className={`flex min-w-0 flex-col gap-1 rounded-[13px] border px-2.5 py-2.5 text-left transition-colors ${
                    active ? 'border-accent bg-accent-soft' : 'border-ds-border hover:bg-ds-hover/50'
                  }`}
                >
                  <span className="flex items-center gap-1.5 text-[13px] font-semibold text-ds-ink">
                    <span className={`h-3.5 w-3.5 shrink-0 rounded-full border bg-ds-card ${active ? 'border-4 border-accent' : 'border-ds-faint'}`} aria-hidden />
                    {mode.title}
                  </span>
                  <span className="text-[11.5px] leading-4 text-ds-muted">{mode.desc}</span>
                </button>
              )
            })}
          </div>
          <ExtensionAgentsControl
            status={extensionAgentsStatus}
            enabledCount={enabledExtensionAgentCount}
            count={extensionAgentIds.size}
            onToggle={setExtensionAgentsEnabled}
            t={t}
          />
          <div className="mb-2.5 flex flex-wrap items-center justify-between gap-1 border-t border-ds-border-muted pt-3 text-[12px] font-medium tabular-nums text-ds-muted">
            <span>{t('subagentsPanel.delegatableCount', '{{count}} delegatable roles', { count: delegatableCount })}</span>
            <span className="rounded-full bg-accent-soft px-2 py-0.5 text-[11.5px] text-accent">
              {t('subagentsPanel.configuredCount', '{{count}} configured', { count: configuredCount })}
            </span>
          </div>
          <AgentCatalogToolbar
            query={catalogQuery}
            onQueryChange={setCatalogQuery}
            selectedCategory={categoryFilter}
            onCategoryChange={selectCategory}
            counts={categoryCounts}
            total={catalogAgents.length}
            t={t}
            compact
          />
        </div>
        <div className="min-w-0 px-3 py-1.5">
          {groupedCatalogAgents.length > 0 ? groupedCatalogAgents.map(({ category, agents, entries }: CategoryGroup) => (
            <AgentCategorySection
              key={category}
              category={category}
              count={agents.length}
              expanded={!collapsedCategories.has(category)}
              onToggle={() => toggleCategory(category)}
              t={t}
              compact
              summary={categoryConfigurationSummary(agents, t)}
              configuration={(
                <CategoryBatchControls
                  compact
                  agents={agents}
                  groups={composerModelGroups}
                  categoryLabel={agentCategoryLabel(t, category)}
                  onModelsChange={setCategoryModels}
                  onReasoningChange={setCategoryReasoning}
                  onReset={resetCategoryConfiguration}
                  t={t}
                />
              )}
            >
              <div className="flex min-w-0 flex-col gap-1">
                {entries.map(({ item: agent, exiting }) => {
                  const selected = !exiting && selectedCatalogAgent?.profile.id === agent.profile.id
                  return (
                    <ListExitRow key={agent.profile.id} exiting={exiting} gap={4}>
                      <CatalogAgentRow
                        agent={agent}
                        selected={selected}
                        reveal={createdId === agent.profile.id}
                        variant="panel"
                        onSelect={() => { if (!exiting) selectCatalogAgent(agent) }}
                        t={t}
                      >
                        {selected && <InlineRoleControls agent={agent} context={context} />}
                      </CatalogAgentRow>
                    </ListExitRow>
                  )
                })}
              </div>
            </AgentCategorySection>
          )) : <EmptyCatalogState query={catalogQuery} t={t} />}
          <SystemRoles context={context} />
        </div>
      </div>
      <div className="flex shrink-0 items-center justify-between gap-2 border-t border-ds-border-muted px-4 py-3">
        <span role="status" className="min-w-0 text-[12px] tabular-nums text-ds-muted">
          {t('subagentsPanel.showingCount', 'Showing {{visible}} of {{total}}', {
            visible: filteredCatalogAgents.length,
            total: catalogAgents.length
          })}
        </span>
        <button
          type="button"
          onClick={() => setDialog({ profile: newProfile(panelSurface), isNew: true })}
          className="inline-flex items-center justify-center gap-1.5 rounded-[10px] bg-accent px-3.5 py-2 text-[13px] font-semibold text-white transition hover:bg-accent/90"
        >
          <Plus className="h-4 w-4 shrink-0" strokeWidth={2.2} />
          {t('subagentsPanel.newSubagent', 'New subagent')}
        </button>
      </div>
      {dialog && (
        <ProfileDialog
          profile={dialog.profile}
          isNew={dialog.isNew}
          builtin={isBuiltin(dialog.profile.id)}
          groups={composerModelGroups}
          onSave={saveDialog}
          onCancel={() => setDialog(null)}
        />
      )}
    </div>
  )
}

function InlineRoleControls({ agent, context }: { agent: CatalogAgent; context: Context }): ReactElement {
  const { t, composerModelGroups, setProfileModel, setProfileReasoning, toggleEnabled, setDialog, removeProfile } = context
  const { profile } = agent
  const groups = useAccountModelGroups(profile, composerModelGroups)
  if (agent.source === 'workspace') {
    return (
      <div className="px-3 pb-3 text-[11.5px] leading-4 text-ds-muted">
        {t('subagentsPanel.workspaceReadOnly', 'Edit this role in .kun/agents/*.md')}
        {agent.filePath && <div className="mt-1 truncate" title={agent.filePath}>{agent.filePath}</div>}
      </div>
    )
  }
  return (
    <div className="mx-3 space-y-2.5 border-t border-ds-border-muted py-2.5 text-[11.5px] text-ds-muted">
      <div className="grid min-w-0 grid-cols-[minmax(0,24%)_minmax(0,1fr)] items-center gap-x-2 gap-y-2.5">
        <span>{t('agentsView.fModel', 'Model')}</span>
        <ModelSelect
          value={profile.model ?? ''}
          providerId={profile.providerId ?? ''}
          groups={groups}
          ariaLabel={`${t('agentsView.fModel', 'Model')}: ${profile.model || t('agentsView.followDefault', 'Follow default')}`}
          disabled={categoryRoute(profile) === null}
          stretch
          onChange={(model, providerId) => setProfileModel(profile.id, model, providerId)}
        />
        <span>{t('subagentsPanel.reasoning', 'Reasoning')}</span>
        <ReasoningEffortPicker
          value={normalizeStoredReasoning(profile.reasoningEffort)}
          options={resolveReasoningOptions(groups, profile.model ?? '', profile.providerId ?? '')}
          onChange={(effort) => setProfileReasoning(profile.id, effort)}
        />
      </div>
      <RowActions
        enabled={profile.enabled}
        builtin={agent.builtin}
        t={t}
        onToggle={() => toggleEnabled(profile.id)}
        onEdit={() => setDialog({ profile: { ...profile }, isNew: false })}
        onDelete={() => void removeProfile(profile.id)}
      />
    </div>
  )
}

function SystemRoles({ context }: { context: Context }): ReactElement {
  const {
    t, systemRolesOpen, setSystemRolesOpen, composerModelGroups, compactionSlot, persistCompactionSlot,
    codeReviewSlot, codeReviewReasoning, persistRoleSlot, persistRoleReasoning,
    planSlot, titleSlot, titleReasoning, summarySlot, summaryReasoning, smallModel
  } = context
  const slots = [
    { id: 'compaction', key: 'role.compaction', name: 'Compaction', desc: 'Configurable · defaults to main model', slot: compactionSlot },
    { id: 'code-review', key: 'role.codeReview', name: 'Code review', desc: 'Isolated read-only run · configurable', slot: codeReviewSlot, prefix: 'codeReview', effort: codeReviewReasoning },
    { id: 'plan', key: 'role.plan', name: 'Plan mode', desc: 'Used for planning turns; empty follows the conversation model', slot: planSlot, prefix: 'plan' },
    { id: 'title', key: 'role.title', name: 'Title', desc: 'LLM · defaults to small model', slot: titleSlot, prefix: 'title', effort: titleReasoning },
    { id: 'summary', key: 'role.summary', name: 'Summary', desc: 'LLM · defaults to small model', slot: summarySlot, prefix: 'summary', effort: summaryReasoning },
    { id: 'small-model', key: 'smallModel', name: 'Small model', desc: 'Default for Title & Summary', slot: smallModel, prefix: 'small' }
  ]
  return (
    <div className="mt-2 border-t border-ds-border-muted pt-2">
      <button
        type="button"
        aria-expanded={systemRolesOpen}
        onClick={() => setSystemRolesOpen(!systemRolesOpen)}
        className="flex w-full items-center gap-2 rounded-lg px-1.5 py-2 text-left text-[12.5px] font-semibold text-ds-muted hover:bg-ds-hover"
      >
        <ChevronRight className={`h-3.5 w-3.5 transition ${systemRolesOpen ? 'rotate-90' : ''}`} />
        {t('subagentsPanel.system', 'System · internal')}
        <span className="rounded-full bg-ds-card-muted px-1.5 py-0.5 text-[10px]">{slots.length}</span>
      </button>
      {systemRolesOpen && slots.map(({ id, key, name, desc, slot, prefix, effort }) => (
        <Row key={id} roleId={id} name={t(`subagentsPanel.${key}.name`, name)} desc={t(`subagentsPanel.${key}.desc`, desc)}>
          <ModelSelect
            value={slot.model}
            providerId={slot.providerId}
            groups={composerModelGroups}
            stretch
            onChange={(model, providerId) => {
              if (!prefix) persistCompactionSlot(model, providerId)
              else persistRoleSlot(`${prefix}Model`, prefix === 'small' ? 'smallModelProviderId' : `${prefix}ProviderId`, model, providerId)
            }}
          />
          {effort && (
            <ReasoningEffortPicker
              value={normalizeStoredReasoning(effort)}
              options={resolveReasoningOptions(composerModelGroups, slot.model, slot.providerId)}
              onChange={(next) => persistRoleReasoning(`${prefix}ReasoningEffort`, next)}
            />
          )}
        </Row>
      ))}
    </div>
  )
}
