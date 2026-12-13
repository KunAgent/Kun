import { useCallback, useEffect, useId, useState, type ReactElement, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { AlertCircle, ArrowUpRight, CalendarClock, Check, ChevronDown, GitBranch, Hammer, Layers, Share2, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { systemTimeZone } from '@shared/app-settings'
import { formatPlanScheduleNextRun, planScheduleCountdown } from '../../plan/plan-scheduled-task'
import { PlanScheduledBuildDialog } from './PlanScheduledBuildDialog'
import { PlanBuildAgentPicker, usePlanBuildRoute } from './PlanBuildAgentPicker'
import { PlanBuildHandoffRow } from './PlanBuildHandoffRow'
import { scheduleExecutorForRoute, usePlanBuildSchedule } from './use-plan-build-schedule'
import { usePlanBuildAgentStore } from '../../plan/plan-build-agent-store'
import { planBuildEffortLabelKey } from '../../plan/plan-build-effort'
import type { PlanBuildOrchestration } from '../../plan/plan-build'
import type { GuiPlanToolMeta } from '../../plan/plan-tool'
import { useGuiPlanStore } from '../../plan/plan-store'
import { usePlanWorktreePreferenceStore } from '../../plan/plan-worktree-preference-store'
import { useChatStore } from '../../store/chat-store'
import { useHarnessStore } from '../../store/harness-store'
import { useComposerPickerPopover } from '../chat/use-composer-picker-popover'

type Props = {
  disabled: boolean
  graphEnabled: boolean
  variant: 'panel' | 'card'
  planId?: string
  /** Card variant: meta of the `create_plan` result this card belongs to,
   * used to recover the plan when the plan store lost track of it. */
  planMeta?: GuiPlanToolMeta
  onBuild: (orchestration: PlanBuildOrchestration) => void
  onScheduleStateChange?: (hasActiveSchedule: boolean) => void
}

const menuItemClass = 'flex w-full items-start gap-2 rounded-lg px-2 py-2 text-left outline-none hover:bg-ds-hover focus-visible:bg-ds-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent-tint/50 disabled:cursor-not-allowed disabled:opacity-55 disabled:hover:bg-transparent'
const menuIconClass = 'grid h-7 w-7 shrink-0 place-items-center rounded-[7px] bg-ds-subtle text-ds-muted'

function BuildMenu({ anchor, id, label, children, onClose, more = false }: {
  anchor: ReturnType<typeof useComposerPickerPopover>
  id: string
  label: string
  children: ReactNode
  onClose: () => void
  more?: boolean
}): ReactElement | null {
  const { triggerRef, menuRef, menuStyle } = anchor
  useEffect(() => {
    const menu = menuRef.current
    // A menu with only disabled entries still needs a focus target for keyboard dismissal.
    const focusTarget = menu?.querySelector<HTMLButtonElement>('[aria-checked="true"]:not(:disabled)') ??
      menu?.querySelector<HTMLButtonElement>('button:not(:disabled)') ?? menu
    focusTarget?.focus({ preventScroll: true })
  }, [menuRef])

  const portalTarget = typeof document === 'undefined' ? null : document.body
  if (!portalTarget) return null
  return createPortal(
    <div ref={menuRef} id={id} role="menu" tabIndex={-1} aria-label={label} data-plan-build-menu={more || undefined}
      style={menuStyle} className="ds-plan-build-menu ds-no-drag fixed z-50 overflow-y-auto rounded-xl border border-ds-border bg-ds-elevated p-1.5"
      onKeyDown={(event) => {
        if (event.key === 'Tab') {
          triggerRef.current?.focus()
          onClose()
          return
        }
        if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
        const items = Array.from(menuRef.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? [])
        if (!items.length) return
        event.preventDefault()
        const index = items.indexOf(document.activeElement as HTMLButtonElement)
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
          : event.key === 'ArrowDown' ? (index + 1) % items.length
            : (index <= 0 ? items.length - 1 : index - 1)
        items[next]?.focus()
      }}>
      <div aria-hidden className="px-2 pb-1 pt-1.5 text-[11.5px] font-semibold text-ds-muted">{label}</div>
      {children}
    </div>, portalTarget
  )
}

/**
 * Execute tray of a plan: who runs it (Agent, model, level), where (Kun:
 * Agent Worktree or current workspace; external: its own task worktree), and
 * one split button whose menu holds Graph and scheduled builds. A failed
 * handoff, a schedule and a handed-off build all stay on the card.
 */
export function PlanBuildActions({
  disabled,
  graphEnabled,
  variant,
  planId,
  planMeta,
  onBuild,
  onScheduleStateChange
}: Props): ReactElement {
  const { t, i18n } = useTranslation('common')
  const activePlanId = useGuiPlanStore((state) => state.activePlan?.id)
  const resolvedPlanId = planId || activePlanId || ''
  const preference = usePlanWorktreePreferenceStore((state) =>
    resolvedPlanId ? state.plans[resolvedPlanId] : undefined)
  const setUsePromptWorktree = usePlanWorktreePreferenceStore((state) => state.setUsePromptWorktree)
  const { route, external, agentName } = usePlanBuildRoute(resolvedPlanId)
  const schedule = usePlanBuildSchedule({ planId: resolvedPlanId, planMeta, graphEnabled, route, agentName })
  const { scheduledTask, taskTime, hasActiveSchedule, nowMs } = schedule
  const handoff = usePlanBuildAgentStore((state) => (variant === 'card' ? state.handoffs[resolvedPlanId] : undefined))
  const failure = usePlanBuildAgentStore((state) => state.failures[resolvedPlanId])
  const clearHandoff = usePlanBuildAgentStore((state) => state.clearHandoff)
  const setFailure = usePlanBuildAgentStore((state) => state.setFailure)
  const [expanded, setExpanded] = useState<'agent' | 'environment' | 'build' | null>(null)
  const environmentMenuId = useId()
  const buildMenuId = useId()
  const settingsPending = Boolean(resolvedPlanId && !preference?.initialized)
  const buildDisabled = disabled || settingsPending || schedule.submitting
  const agentOpen = !buildDisabled && !handoff && expanded === 'agent'
  const environmentOpen = !buildDisabled && !handoff && !external && expanded === 'environment'
  const buildOpen = !buildDisabled && !handoff && expanded === 'build'
  // Closing a portaled menu on pointer-down must not undo a different menu's open state.
  const closeEnvironment = useCallback(() => setExpanded((value) => value === 'environment' ? null : value), [])
  const closeBuild = useCallback(() => setExpanded((value) => value === 'build' ? null : value), [])
  const setAgentOpen = useCallback((open: boolean) => setExpanded((value) => open ? 'agent' : value === 'agent' ? null : value), [])
  const environmentAnchor = useComposerPickerPopover({ open: environmentOpen, onClose: closeEnvironment,
    horizontalBoundarySelector: '[data-plan-build-actions-variant="card"]',
    preferredWidth: 336, estimatedHeight: 168, align: 'start', preferredSide: 'below' })
  const buildAnchor = useComposerPickerPopover({ open: buildOpen, onClose: closeBuild,
    horizontalBoundarySelector: '[data-plan-build-actions-variant="card"]',
    preferredWidth: 302, estimatedHeight: 144, align: 'end', preferredSide: 'below' })

  useEffect(() => {
    onScheduleStateChange?.(hasActiveSchedule)
  }, [hasActiveSchedule, onScheduleStateChange])

  useEffect(() => { setExpanded(null) }, [resolvedPlanId])
  useEffect(() => {
    if (buildDisabled || handoff) setExpanded(null)
  }, [buildDisabled, handoff])
  useEffect(() => {
    if (external) closeEnvironment()
  }, [closeEnvironment, external])

  if (handoff) {
    return <PlanBuildHandoffRow handoff={handoff} onRebuild={() => clearHandoff(resolvedPlanId)} />
  }

  const compact = variant === 'panel'
  const agentControl = resolvedPlanId ? (
    <PlanBuildAgentPicker key={resolvedPlanId} planId={resolvedPlanId} route={route} disabled={buildDisabled}
      compact={compact} open={agentOpen} onOpenChange={setAgentOpen} />
  ) : null
  const useWorktree = Boolean(preference?.usePromptWorktree)
  const environmentLabel = t('planBuildEnvironment')
  const environmentName = t(useWorktree ? 'planWorktreeOptionAgent' : 'planWorktreeOptionCurrent')
  const environment = !resolvedPlanId || !preference?.initialized ? null : external ? (
    <div data-plan-build-task-worktree className="ds-plan-build-environment ds-plan-build-field" title={t('planBuildHintExternal', { agent: agentName })}>
      <span className="ds-plan-build-field-icon"><GitBranch className="h-4 w-4" strokeWidth={1.8} aria-hidden /></span>
      <span className="min-w-0">
        <span className={compact ? 'sr-only' : 'ds-plan-build-field-label'}>{environmentLabel}</span>
        <span className="block truncate font-semibold">{t('planBuildTaskWorktree')}</span>
      </span>
    </div>
  ) : (
    <div data-plan-worktree-control className="ds-plan-build-environment min-w-0">
      <button type="button" ref={environmentAnchor.triggerRef} disabled={buildDisabled} className="ds-plan-build-field w-full"
        data-plan-worktree-trigger={useWorktree ? 'worktree' : 'workspace'} aria-haspopup="menu" aria-expanded={environmentOpen}
        aria-controls={environmentOpen ? environmentMenuId : undefined}
        onClick={() => setExpanded(environmentOpen ? null : 'environment')}
        onKeyDown={(event) => {
          if (!environmentOpen && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) { event.preventDefault(); setExpanded('environment') }
        }}>
        <span className="ds-plan-build-field-icon">
          <GitBranch className="h-4 w-4" strokeWidth={1.8} aria-hidden />
        </span>
        <span className="min-w-0 flex-1">
          <span className={compact ? 'sr-only' : 'ds-plan-build-field-label'}>{environmentLabel}</span>
          <span className="block truncate font-semibold" title={environmentName}>{environmentName}</span>
        </span>
        <ChevronDown className={`h-3.5 w-3.5 shrink-0 text-ds-muted ${environmentOpen ? 'rotate-180' : ''}`} strokeWidth={2} aria-hidden />
      </button>
      {environmentOpen ? (
        <BuildMenu anchor={environmentAnchor} id={environmentMenuId} label={environmentLabel} onClose={closeEnvironment}>
          {[true, false].map((worktree) => {
            const selected = worktree === useWorktree
            const Icon = worktree ? Layers : GitBranch
            return (
              <button key={String(worktree)} type="button" role="menuitemradio" aria-checked={selected} tabIndex={-1}
                data-plan-worktree-option={worktree ? 'worktree' : 'workspace'}
                onClick={() => { setUsePromptWorktree(resolvedPlanId, worktree); closeEnvironment(); environmentAnchor.triggerRef.current?.focus() }}
                className={`${menuItemClass} ${selected ? 'bg-accent-soft' : ''}`}>
                <span className={menuIconClass}><Icon className="h-4 w-4" strokeWidth={1.8} aria-hidden /></span>
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-center gap-x-1.5 text-[13px] font-semibold text-ds-ink">
                    {t(worktree ? 'planWorktreeOptionAgent' : 'planWorktreeOptionCurrent')}
                    {worktree ? <span className="rounded bg-ds-subtle px-1 text-[10px] font-medium text-ds-muted">{t('planWorktreeDirectOnly')}</span> : null}
                  </span>
                  <span className="mt-0.5 block text-[12px] leading-4 text-ds-muted">{t(worktree ? 'planWorktreeAgentDescription' : 'planWorktreeWorkspaceDescription')}</span>
                </span>
                <span className="grid h-6 w-4 shrink-0 place-items-center">{selected ? <Check className="h-4 w-4 text-accent" strokeWidth={2.4} aria-hidden /> : null}</span>
              </button>
            )
          })}
        </BuildMenu>
      ) : null}
    </div>
  )
  const buildLabel = external ? t('planBuildHandOff', { agent: agentName }) : t('planBuildStart')
  const scheduleMenuItem = scheduledTask && taskTime && hasActiveSchedule ? scheduledTask : null
  const runMenuItem = (action: () => void): void => {
    closeBuild()
    buildAnchor.triggerRef.current?.focus()
    action()
  }
  const effortLabel = route.reasoningEffort && route.reasoningEffort !== 'auto' ? t(planBuildEffortLabelKey(route.reasoningEffort)) : ''
  const executorLabel = [agentName, route.model, effortLabel].filter(Boolean).join(' · ')

  const dialog = schedule.dialogOpen && schedule.settings ? (
    <PlanScheduledBuildDialog settings={schedule.settings} orchestration="direct" initialTask={scheduledTask}
      submitting={schedule.submitting} error={schedule.scheduleError}
      executor={scheduleExecutorForRoute(route, executorLabel)}
      onClose={() => schedule.setDialogOpen(false)} onSubmit={schedule.submitSchedule} />
  ) : null

  const splitButton = (
    <div className="ds-plan-build-split">
      <div className="ds-plan-build-split-buttons">
        <button type="button" data-plan-build-direct data-plan-build-start disabled={buildDisabled}
          onClick={() => { setExpanded(null); onBuild('direct') }}
          className="flex min-w-0 flex-1 items-center justify-center gap-1.5 px-3.5 font-semibold" title={buildLabel}>
          {external ? <ArrowUpRight className="h-4 w-4 shrink-0" aria-hidden /> : <Hammer className="h-4 w-4 shrink-0" aria-hidden />}
          <span className="truncate">{buildLabel}</span>
        </button>
        <button type="button" ref={buildAnchor.triggerRef} data-plan-build-menu-toggle disabled={buildDisabled}
          aria-haspopup="menu" aria-expanded={buildOpen} aria-controls={buildOpen ? buildMenuId : undefined}
          aria-label={t('planBuildMoreWays')}
          onClick={() => setExpanded(buildOpen ? null : 'build')}
          onKeyDown={(event) => {
            if (!buildOpen && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) { event.preventDefault(); setExpanded('build') }
          }}
          className="ds-plan-build-more grid w-[38px] shrink-0 place-items-center">
          <ChevronDown className={`h-4 w-4 ${buildOpen ? 'rotate-180' : ''}`} aria-hidden />
        </button>
      </div>
      {buildOpen ? (
        <BuildMenu anchor={buildAnchor} id={buildMenuId} label={t('planBuildMoreWays')} onClose={closeBuild} more>
          {graphEnabled ? (
            <button type="button" role="menuitem" tabIndex={-1} data-plan-build-menu-graph disabled={buildDisabled || external}
              onClick={() => runMenuItem(() => onBuild('graph'))} className={menuItemClass}>
              <span className={menuIconClass}><Share2 className="h-4 w-4" strokeWidth={1.8} aria-hidden /></span>
              <span className="min-w-0">
                <span className="block text-[13px] font-semibold text-ds-ink">{t('planBuildGraph')}</span>
                <span className="mt-0.5 block text-[12px] leading-4 text-ds-muted">{external ? t('planBuildGraphKunOnly') : t('planBuildGraphHint')}</span>
                {!external && useWorktree && <span className="mt-0.5 block text-[12px] leading-4 text-ds-muted">{t('planBuildGraphWorkspaceHint')}</span>}
              </span>
            </button>
          ) : null}
          <button type="button" role="menuitem" tabIndex={-1} data-plan-build-menu-schedule disabled={buildDisabled || !resolvedPlanId}
            onClick={() => runMenuItem(() => void schedule.openSchedule(scheduleMenuItem))} className={menuItemClass}>
            <span className={menuIconClass}><CalendarClock className="h-4 w-4" strokeWidth={1.8} aria-hidden /></span>
            <span className="min-w-0">
              <span className="block text-[13px] font-semibold text-ds-ink">{t(scheduleMenuItem ? 'planScheduleBuildModify' : 'planScheduleBuild')}</span>
              <span className="mt-0.5 block text-[12px] leading-4 text-ds-muted">{t('planScheduleBuildMenuHint', { agent: agentName })}</span>
            </span>
          </button>
        </BuildMenu>
      ) : null}
    </div>
  )

  const failureRow = failure ? (
    <div role="alert" data-plan-build-failure={failure.agentId}
      className="flex min-w-0 items-start gap-2.5 rounded-[12px] border border-amber-500/30 bg-amber-500/10 px-3 py-2.5">
      <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700 dark:text-amber-300" strokeWidth={2} />
      <div className="min-w-0 flex-1">
        <div className="text-[13px] font-semibold text-ds-ink">{t('planBuildHandoffFailedTitle', { agent: agentName })}</div>
        <div className="mt-0.5 break-words text-[12px] leading-5 text-ds-muted">{failure.message}</div>
      </div>
      <button type="button" onClick={() => {
        if (failure.agentId !== 'kun') useHarnessStore.setState({ settingsHarnessId: failure.agentId })
        useChatStore.getState().openSettings('agentsHarnesses')
      }}
        className="inline-flex h-8 shrink-0 items-center rounded-[9px] border border-ds-border bg-ds-card px-2.5 text-[12.5px] text-ds-ink transition hover:bg-ds-hover">
        {t('planBuildHandoffOpenSettings')}
      </button>
      <button type="button" aria-label={t('close')} onClick={() => setFailure(resolvedPlanId, null)}
        className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-[9px] text-ds-muted transition hover:bg-ds-hover hover:text-ds-ink">
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  ) : null

  const locale = i18n.resolvedLanguage ?? i18n.language
  const formattedTaskTime = taskTime
    ? formatPlanScheduleNextRun(taskTime, scheduledTask?.schedule.timeZone || systemTimeZone(), locale, nowMs)
    : ''
  const countdown = taskTime ? planScheduleCountdown(taskTime, nowMs) : { kind: 'due' as const }
  const countdownText = countdown.kind === 'remaining'
    ? [
        countdown.days > 0 ? t('planScheduleBuildCountdownDay', { count: countdown.days }) : '',
        countdown.hours > 0 ? t('planScheduleBuildCountdownHour', { count: countdown.hours }) : '',
        t('planScheduleBuildCountdownMinute', { count: countdown.minutes })
      ].filter(Boolean).join(' ')
    : t('planScheduleBuildDueSoon')
  const scheduledExternal = Boolean(scheduledTask?.harness)
  const scheduleStatus = scheduledTask && taskTime && hasActiveSchedule ? (
    <div data-plan-schedule-status className="flex min-w-0 flex-wrap items-center gap-3 rounded-xl border border-ds-border bg-ds-card px-3 py-2.5">
      <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] bg-accent-soft/80 text-accent">
        <CalendarClock className="h-[18px] w-[18px]" strokeWidth={1.8} />
      </div>
      <div className="min-w-[180px] flex-1">
        <div className="text-[11px] font-medium text-ds-muted">
          {scheduledExternal ? t('planScheduleBuildScheduledHandoff', { agent: agentName }) : t('planScheduleBuildScheduled')}
        </div>
        <div className="flex flex-wrap items-baseline gap-1 text-[13.5px] font-medium text-ds-ink">
          <span>{t('planScheduleBuildRemainingPrefix')}</span>
          <span className="font-semibold text-accent">{countdownText}</span>
          <span>{t('planScheduleBuildRemainingSuffix')}</span>
        </div>
        <div className="mt-0.5 truncate text-[11.5px] text-ds-muted">
          {t('planScheduleBuildNextRun', { time: formattedTaskTime })}
          {scheduledExternal ? ` · ${t('planScheduleBuildHandoffDetail')}` : ''}
        </div>
      </div>
      <button type="button" data-plan-build-schedule-cancel disabled={buildDisabled} onClick={() => void schedule.cancelSchedule()}
        className="inline-flex h-8 shrink-0 items-center rounded-[10px] border border-ds-border bg-transparent px-3 text-[12.5px] text-ds-ink transition hover:bg-ds-hover disabled:opacity-45">
        {t('planScheduleBuildCancel')}
      </button>
      <button type="button" data-plan-build-schedule disabled={buildDisabled}
        onClick={() => void schedule.openSchedule(scheduledTask)}
        className="inline-flex h-8 shrink-0 items-center rounded-[10px] border border-accent bg-transparent px-3 text-[12.5px] font-medium text-accent transition hover:bg-accent-soft focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/25 disabled:opacity-45">
        {t('planScheduleBuildModify')}
      </button>
    </div>
  ) : null

  return (
    <div data-plan-build-tray={variant === 'card' ? true : undefined}
      className={compact
        ? 'flex min-w-0 flex-col gap-2'
        : 'ds-plan-build-tray flex w-full min-w-0 flex-col gap-2.5 rounded-xl border border-ds-border-muted bg-ds-subtle p-2'}>
      {dialog}
      {failureRow}
      <div data-plan-build-actions data-plan-build-actions-variant={variant} className="ds-plan-build-actions flex w-full min-w-0 flex-wrap items-center gap-2">
        {agentControl}
        {environment}
        {splitButton}
      </div>
      {scheduleStatus}
    </div>
  )
}
