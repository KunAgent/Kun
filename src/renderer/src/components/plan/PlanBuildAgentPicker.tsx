import { useCallback, useEffect, useId, useMemo, useState, type ReactElement } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { ChevronDown, Info, Loader2 } from 'lucide-react'
import { AgentIcon } from '../agent-icon'
import { KubaiSliders as Settings } from '../icons/kubai-main-icons'
import { useChatStore } from '../../store/chat-store'
import { useHarnessStore } from '../../store/harness-store'
import { effectiveHarnessId } from '../../lib/ade-composer-harness'
import { harnessConnectionPresentation } from '../../lib/harness-connection-presentation'
import { normalizePlanBuildReasoningEffort, resolvePlanBuildRoute, usePlanBuildAgentStore, type PlanBuildRoute } from '../../plan/plan-build-agent-store'
import { planBuildEffortLabelKey } from '../../plan/plan-build-effort'
import { useComposerPickerPopover } from '../chat/use-composer-picker-popover'
import { ComposerModelPanel, type ComposerReasoningOption } from '../chat/floating-composer-model-panel'
import { usePlanBuildAgentOptions } from './use-plan-build-agent-options'

export type PlanBuildRouteInfo = {
  route: PlanBuildRoute
  external: boolean
  agentName: string
}

/** The Agent a build of this plan runs on: the card's pick, else the composer's Agent. */
export function usePlanBuildRoute(planId: string): PlanBuildRouteInfo {
  const picked = usePlanBuildAgentStore((state) => (planId ? state.plans[planId] : undefined))
  const composerHarnessId = useChatStore((state) => state.composerHarnessId)
  const composerModel = useChatStore((state) => state.composerModel)
  const composerProviderId = useChatStore((state) => state.composerProviderId)
  const composerCredentialMode = useChatStore((state) => state.composerCredentialMode)
  const composerReasoningEffort = useChatStore((state) => state.composerReasoningEffort)
  const threadHarnessId = useChatStore((state) => {
    const id = state.activeThreadId
    if (!id) return undefined
    return (state.threads.find((thread) => thread.id === id) ??
      (state.adeThreads ?? []).find((thread) => thread.id === id))?.harnessId
  })
  const route = useMemo(() => resolvePlanBuildRoute(picked, {
    harnessId: effectiveHarnessId(composerHarnessId, threadHarnessId),
    model: composerModel,
    providerId: composerProviderId,
    credentialMode: composerCredentialMode,
    reasoningEffort: composerReasoningEffort
  }), [picked, composerHarnessId, threadHarnessId, composerModel, composerProviderId, composerCredentialMode, composerReasoningEffort])
  const rowName = useHarnessStore((state) =>
    state.rows.find((row) => row.definition.id === route.agentId)?.definition.displayName)
  const external = route.agentId !== 'kun'
  return { route, external, agentName: rowName || (external ? route.agentId : 'Kun') }
}

export function PlanBuildAgentPicker({ planId, route, disabled, compact = false, open, onOpenChange }: {
  planId: string
  route: PlanBuildRoute
  disabled: boolean
  compact?: boolean
  open: boolean
  onOpenChange: (open: boolean) => void
}): ReactElement {
  const { t } = useTranslation('common')
  const setRoute = usePlanBuildAgentStore((state) => state.setRoute)
  const [browsedAgentId, setBrowsedAgentId] = useState<string | null>(null)
  const dialogOpen = open && !disabled
  const options = usePlanBuildAgentOptions(route, browsedAgentId, dialogOpen, (next) => setRoute(planId, next))
  const menuId = useId()
  const scopeId = `${menuId}-scope`
  const closeMenu = useCallback(() => onOpenChange(false), [onOpenChange])
  const { triggerRef, menuRef, menuStyle } = useComposerPickerPopover({
    open: dialogOpen,
    onClose: closeMenu,
    horizontalBoundarySelector: '[data-plan-build-actions-variant="card"]',
    preferredWidth: 392,
    estimatedHeight: 340,
    align: 'start'
  })
  const browsingId = browsedAgentId ?? route.agentId
  const agentName = options.row?.definition.displayName ?? (route.agentId === 'kun' ? 'Kun' : route.agentId)
  const browsedName = options.rows.find((row) => row.definition.id === browsingId)?.definition.displayName ?? browsingId
  const triggerEffort = options.browsing ? normalizePlanBuildReasoningEffort(route.reasoningEffort) : options.effort
  const effortLabel = triggerEffort && triggerEffort !== 'auto' ? t(planBuildEffortLabelKey(triggerEffort)) : ''
  const reasoningOptions = options.effortChoices.flatMap((choice): ComposerReasoningOption[] => {
    const id = normalizePlanBuildReasoningEffort(choice)
    return id ? [{ id, labelKey: planBuildEffortLabelKey(id) }] : []
  })
  const groups = options.groups.filter((group) => group.modelIds.length > 0)
  const defaultGroupId = groups.length === 0 ? options.defaultGroupId : undefined

  useEffect(() => {
    if (!dialogOpen || !menuRef.current) return
    const target = menuRef.current.querySelector<HTMLElement>('input[type="search"], [data-model-nav][aria-checked="true"]') ??
      menuRef.current.querySelector<HTMLElement>('button:not(:disabled)')
    target?.focus({ preventScroll: true })
  }, [dialogOpen, menuRef])

  useEffect(() => {
    if (!dialogOpen) setBrowsedAgentId(null)
  }, [dialogOpen])

  const openSettings = (agentId?: string): void => {
    closeMenu()
    if (agentId) useHarnessStore.setState({ settingsHarnessId: agentId })
    useChatStore.getState().openSettings('agentsHarnesses')
  }

  const rail = (
    <nav className="ds-composer-agent-rail" aria-label={t('adeHarnessPicker.browseCatalogs')}>
      <button type="button" data-plan-build-agent-option="kun" title="Kun" aria-label="Kun"
        aria-pressed={browsingId === 'kun'} onClick={() => setBrowsedAgentId('kun')}
        className={`ds-composer-agent-rail-item text-ds-ink ${browsingId === 'kun' ? 'is-selected' : ''}`}>
        <AgentIcon harnessId="kun" size={18} />
      </button>
      {options.rows.some((row) => row.definition.id !== 'kun') && <span className="ds-composer-agent-rail-divider" aria-hidden />}
      {options.rows.filter((row) => row.definition.id !== 'kun').map((row) => {
        const { id, displayName } = row.definition
        const presentation = harnessConnectionPresentation(row)
        const detecting = presentation.code === 'detecting'
        const needsSetup = Boolean(presentation.code && !detecting)
        const selected = id === browsingId
        const label = needsSetup ? `${displayName} · ${t('planBuildAgentSectionSetup')}` : displayName
        return (
          <button key={id} type="button" title={label} aria-label={label} disabled={detecting}
            data-plan-build-agent-option={needsSetup ? undefined : id}
            data-plan-build-agent-setup-option={needsSetup ? id : undefined}
            aria-pressed={needsSetup ? undefined : selected}
            onClick={() => needsSetup ? openSettings(id) : setBrowsedAgentId(id)}
            className={`ds-composer-agent-rail-item ${selected ? 'is-selected' : ''} ${needsSetup || detecting ? 'text-ds-muted' : 'text-ds-ink'}`}>
            <AgentIcon harnessId={id} size={18} />
            {detecting ? <Loader2 className="ds-composer-agent-rail-busy h-3 w-3 animate-spin" aria-hidden /> : null}
            {needsSetup ? <span className="absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-amber-500" aria-hidden /> : null}
          </button>
        )
      })}
      <button type="button" onClick={() => openSettings()} className="ds-composer-agent-rail-manage"
        aria-label={t('adeHarnessOpenSettings')} title={t('adeHarnessOpenSettings')}>
        <Settings className="h-3.5 w-3.5" aria-hidden />
      </button>
    </nav>
  )

  const menu = dialogOpen && typeof document !== 'undefined' ? createPortal(
    <ComposerModelPanel
      t={t} id={menuId} describedBy={scopeId} panelRef={menuRef} style={menuStyle}
      locked={false} modelsLocked={false} catalogKey={browsingId}
      groups={groups} currentModel={options.browsing ? '' : options.displayModel} selectedProviderId={options.selectedGroupId}
      reasoningEnabled={reasoningOptions.length > 1} inlineEffort="only" reasoningOptions={reasoningOptions}
      currentReasoning={options.effort} onReasoningChange={options.selectEffort} autoReasoningHint=""
      fastModeState="hidden" fastModeEnabled={false} needsProviderSetup={false}
      emptyModelMessage={groups.length ? undefined : t(defaultGroupId ? 'composerAgentDefaultModelHint'
        : options.modelsLoading ? 'planBuildAgentModelsLoading' : 'planBuildAgentModelsEmpty')}
      beforeModels={options.browsing ? <p className="px-3 py-2 text-[11.5px] leading-4 text-ds-muted">{browsedName} · {t('planBuildAgentBrowseHint')}</p> : undefined}
      onPickModel={options.selectModel} onClose={closeMenu}
      notice={defaultGroupId ? (
        <button type="button" className="m-2 rounded-lg px-2 py-1.5 font-medium text-accent hover:bg-ds-hover"
          onClick={() => options.selectModel('default', defaultGroupId)}>{t('composerAgentDefaultModel')}</button>
      ) : undefined}
      rail={rail}
      footer={<div id={scopeId} className="flex items-center gap-1.5 px-3 py-2 text-[11.5px] leading-4 text-ds-muted">
        <Info className="h-3.5 w-3.5 shrink-0" strokeWidth={1.8} aria-hidden />
        {t('planBuildAgentPlanScope')}
      </div>}
    />,
    document.body
  ) : null

  return (
    <div data-plan-build-agent={route.agentId} className="ds-plan-build-agent min-w-0">
      <button ref={triggerRef} type="button" disabled={disabled} className="ds-plan-build-field w-full"
        aria-haspopup="dialog" aria-controls={dialogOpen ? menuId : undefined} aria-expanded={dialogOpen}
        onClick={() => onOpenChange(!open)}
        onKeyDown={(event) => {
          if (!open && !disabled && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
            event.preventDefault()
            onOpenChange(true)
          }
        }}>
        <span className="ds-plan-build-field-icon border border-ds-border-muted bg-ds-card text-ds-ink">
          <AgentIcon harnessId={route.agentId} size={17} />
        </span>
        <span className="min-w-0 flex-1">
          <span className={compact ? 'sr-only' : 'ds-plan-build-field-label'}>{t('planBuildExecutorAndModel')}</span>
          <span className="flex min-w-0 items-center gap-1.5" title={[agentName, options.displayModel, effortLabel].filter(Boolean).join(' · ')}>
            <span className="truncate font-semibold">{agentName}</span>
            {options.displayModel ? <span className="truncate font-normal text-ds-muted">{options.displayModel}</span> : null}
            {effortLabel ? <span className="shrink-0 rounded bg-ds-subtle px-1 text-[11px] font-medium text-ds-muted">{effortLabel}</span> : null}
          </span>
        </span>
        <ChevronDown className={`h-3.5 w-3.5 shrink-0 text-ds-muted ${dialogOpen ? 'rotate-180' : ''}`} strokeWidth={2} aria-hidden />
      </button>
      {menu}
    </div>
  )
}
