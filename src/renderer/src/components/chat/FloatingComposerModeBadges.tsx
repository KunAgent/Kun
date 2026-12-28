import type { ReactElement } from 'react'
import { KubaiZap as Zap } from '../icons/kubai-main-icons'
import type { FloatingComposerRenderContext } from './floating-composer-view-context'

export function FloatingComposerModeBadges({
  context
}: {
  context: FloatingComposerRenderContext
}): ReactElement {
  const {
    Bot, ListTodo, Share2, Target, X,
    activeThreadGoal, autopilotEnabled, autopilotLabel, autopilotToggling,
    draft, goalInputMode, graphEnabled, graphPlanningNeedsCorrection,
    handleAutopilotToolbarClick, handleAutoPlanBuildToolbarClick, handlePlanToolbarClick,
    busy, mode, orchestration, runningGraphTurn, swarmPhase, runtimeReady, setGoalInputMode,
    showAutopilotMenuOption, showCodeExecutionControls, t
  } = context

  const graphLabel = swarmPhase
    ? swarmPhase === 'committed' ? t('swarm.title') : `${t('swarm.title')} · ${t(`graphPlanningStatus_${swarmPhase}`)}`
    : t('graphModeRunning', { defaultValue: 'Running: Graph' })
  const resolvedAutopilotLabel = autopilotLabel || t('autopilotMenuLabel', { defaultValue: 'Autopilot' })

  return (
    <>
      {showAutopilotMenuOption && autopilotEnabled ? (
        <button
          type="button"
          data-composer-autopilot-mode-badge
          data-active="true"
          disabled={!runtimeReady || autopilotToggling}
          onClick={handleAutopilotToolbarClick}
          className="ds-composer-mode-badge ds-no-drag inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-full bg-indigo-500/12 px-2.5 text-[13px] font-medium text-indigo-600 transition hover:bg-indigo-500/18 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 disabled:cursor-not-allowed disabled:opacity-45 dark:bg-indigo-400/18 dark:text-indigo-200 dark:hover:bg-indigo-400/25"
          title={`${t('cancel')} ${resolvedAutopilotLabel}`}
          aria-label={`${t('cancel')} ${resolvedAutopilotLabel}`}
        >
          <Zap className="h-3.5 w-3.5 shrink-0 fill-current" strokeWidth={1.9} aria-hidden />
          <span className="ds-composer-mode-label whitespace-nowrap">{resolvedAutopilotLabel}</span>
          <X className="h-3 w-3 shrink-0" strokeWidth={2} aria-hidden />
        </button>
      ) : null}
      {showCodeExecutionControls && mode === 'plan' ? (
        <button
          type="button"
          data-composer-plan-mode-badge
          onClick={handlePlanToolbarClick}
          className="ds-composer-mode-badge ds-no-drag inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-full bg-ds-hover px-2.5 text-[13px] font-medium text-ds-muted transition hover:text-ds-ink"
          title={`${t('cancel')} ${t('slashCommandPlanTitle')}`}
          aria-label={`${t('cancel')} ${t('slashCommandPlanTitle')}`}
        >
          <ListTodo className="h-3.5 w-3.5" strokeWidth={1.9} />
          <span className="ds-composer-mode-label">{t('slashCommandPlanTitle')}</span>
          <X className="h-3 w-3" strokeWidth={2} />
        </button>
      ) : showCodeExecutionControls && mode === 'auto' ? (
        <button
          type="button"
          data-composer-auto-plan-build-mode-badge
          onClick={handleAutoPlanBuildToolbarClick}
          className="ds-composer-mode-badge ds-no-drag inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-full bg-accent-soft px-2.5 text-[13px] font-medium text-accent transition hover:brightness-95"
          title={`${t('cancel')} ${t('composerMenuAutoPlanBuild')}`}
          aria-label={`${t('cancel')} ${t('composerMenuAutoPlanBuild')}`}
        >
          <Bot className="h-3.5 w-3.5" strokeWidth={1.9} />
          <span className="ds-composer-mode-label">{t('composerMenuAutoPlanBuild')}</span>
          <X className="h-3 w-3" strokeWidth={2} />
        </button>
      ) : null}
      {showCodeExecutionControls && graphPlanningNeedsCorrection ? (
        <span
          data-composer-graph-needs-correction
          className="ds-composer-mode-badge inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-full bg-amber-500/10 px-2.5 text-[13px] font-medium text-amber-700 dark:text-amber-200"
          title={t('graphPlanningStatus_needs_correction')}
          aria-label={t('graphPlanningStatus_needs_correction')}
        >
          <Share2 className="h-3.5 w-3.5" strokeWidth={1.9} />
          <span className="ds-composer-mode-label">
            {t('graphPlanningStatus_needs_correction')}
          </span>
        </span>
      ) : runningGraphTurn ? (
        <span
          data-composer-graph-running
          className="ds-composer-mode-badge inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-full bg-indigo-500/10 px-2.5 text-[13px] font-medium text-indigo-700 dark:text-indigo-200"
          data-swarm-phase={swarmPhase ?? undefined}
          title={graphLabel}
          aria-label={graphLabel}
        >
          <Share2 className="h-3.5 w-3.5" strokeWidth={1.9} />
          <span className="ds-composer-mode-label">
            {graphLabel}
          </span>
        </span>
      ) : showCodeExecutionControls && graphEnabled && !busy && mode === 'agent' && orchestration === 'graph' ? (
        <span
          data-composer-graph-active
          className="ds-composer-mode-badge inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-full bg-indigo-500/10 px-2.5 text-[13px] font-medium text-indigo-700 dark:text-indigo-200"
          title={t('graphModeGraphHint', {
            defaultValue: 'Graph: plan, delegate, supervise, review, and synthesize'
          })}
          aria-label={t('graphModeGraph', { defaultValue: 'Graph' })}
        >
          <Share2 className="h-3.5 w-3.5" strokeWidth={1.9} />
          <span className="ds-composer-mode-label">
            {t('graphModeGraph', { defaultValue: 'Graph' })}
          </span>
        </span>
      ) : null}
      {showCodeExecutionControls && goalInputMode ? (
        <button
          type="button"
          data-composer-goal-mode-badge
          onClick={() => {
            setGoalInputMode(false)
            draft.focusComposer()
          }}
          className="ds-composer-mode-badge ds-no-drag inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-full bg-ds-hover px-2.5 text-[13px] font-medium text-ds-muted transition hover:text-ds-ink"
          title={`${t('cancel')} ${t('slashCommandGoalTitle')}`}
          aria-label={`${t('cancel')} ${t('slashCommandGoalTitle')}`}
        >
          <Target className="h-3.5 w-3.5" strokeWidth={1.9} />
          <span className="ds-composer-mode-label">{t('slashCommandGoalTitle')}</span>
          <X className="h-3 w-3" strokeWidth={2} />
        </button>
      ) : showCodeExecutionControls && activeThreadGoal?.status === 'active' ? (
        <span
          className="ds-composer-mode-badge inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-full bg-ds-hover px-2.5 text-[13px] font-medium text-ds-muted"
          title={t('slashCommandGoalTitle')}
          aria-label={t('slashCommandGoalTitle')}
        >
          <Target className="h-3.5 w-3.5" strokeWidth={1.9} />
          <span className="ds-composer-mode-label">{t('slashCommandGoalTitle')}</span>
        </span>
      ) : null}
    </>
  )
}
