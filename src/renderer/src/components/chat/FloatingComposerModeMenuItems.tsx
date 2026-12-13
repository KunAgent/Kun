import type { ReactElement } from 'react'
import {
  Check,
  ChevronRight,
  Loader2,
  Share2,
  Target,
  Users
} from 'lucide-react'
import {
  KubaiBot as Bot,
  KubaiListTodo as ListTodo,
  KubaiZap as Zap
} from '../icons/kubai-main-icons'
import type { FloatingComposerRenderContext } from './floating-composer-view-context'

export function FloatingComposerModeMenuItems({
  context,
  rowClass,
  iconClass,
  showCollaboration,
  close
}: {
  context: FloatingComposerRenderContext
  rowClass: string
  iconClass: string
  showCollaboration: boolean
  close: (restoreFocus?: boolean) => void
}): ReactElement {
  const {
    autopilotDisabled, autopilotEnabled, autopilotLabel, autopilotToggling, autopilotTooltip,
    busy, canCompose, canOpenGoalPanel, canToggleAutoPlanBuildMode, canToggleGraphMode, canTogglePlanMode,
    collaborationAvailable, collaborationBusy, collaborationEnabled, collaborationError,
    graphEnabled, handleAutopilotToolbarClick, handleAutoPlanBuildToolbarClick, handleGoalMenuClick,
    handleGraphToolbarClick, handlePlanToolbarClick, mode, orchestration,
    showAutopilotMenuOption, showAutoPlanBuildMenuOption, showGoalMenuOption, showGraphMenuOption,
    showPlanMenuOption, t, toggleCollaboration
  } = context

  const graphLabel = busy
    ? t('graphModeNextTurnGraph', { defaultValue: 'Next turn: Graph' })
    : t('graphModeGraph', { defaultValue: 'Graph' })
  const resolvedAutopilotLabel = autopilotLabel || t('autopilotMenuLabel', { defaultValue: 'Autopilot' })

  return (
    <>
      {showPlanMenuOption ? (
        <button role="menuitem" tabIndex={-1} type="button" data-composer-plan-menu-item disabled={!canTogglePlanMode} onClick={handlePlanToolbarClick} className={rowClass}>
          <ListTodo className={iconClass} strokeWidth={1.8} />
          <span className="min-w-0 flex-1 truncate">{t('composerMenuPlanMode')}</span>
          <MenuSwitch checked={mode === 'plan'} />
        </button>
      ) : null}
      {showAutoPlanBuildMenuOption ? (
        <button role="menuitem" tabIndex={-1} type="button" data-composer-auto-plan-build-menu-item disabled={!canToggleAutoPlanBuildMode} onClick={handleAutoPlanBuildToolbarClick} className={rowClass}>
          <Bot className={iconClass} strokeWidth={1.8} />
          <span className="min-w-0 flex-1 truncate">{t('composerMenuAutoPlanBuild')}</span>
          <MenuSwitch checked={mode === 'auto'} />
        </button>
      ) : null}
      {showGraphMenuOption ? (
        <button
          role="menuitem"
          tabIndex={-1}
          type="button"
          data-composer-graph-menu-item
          disabled={!canToggleGraphMode}
          onClick={handleGraphToolbarClick}
          aria-label={graphLabel}
          title={busy
            ? t('graphModeNextTurnHint', {
                defaultValue: 'Controls the next turn and cannot change the turn already running'
              })
            : !graphEnabled
              ? t('graphModeDisabledHint', {
                  defaultValue: 'Enable experimental Graph Mode in Settings → Agents'
                })
              : t('graphModeGraphHint', {
                  defaultValue: 'Graph: plan, delegate, supervise, review, and synthesize'
                })}
          className={rowClass}
        >
          <Share2 className={iconClass} strokeWidth={1.8} />
          <span className="min-w-0 flex-1 truncate">{graphLabel}</span>
          <MenuSwitch checked={mode === 'agent' && orchestration === 'graph'} />
        </button>
      ) : null}
      {showGoalMenuOption ? (
        <button role="menuitem" tabIndex={-1} type="button" data-composer-goal-menu-item disabled={!canOpenGoalPanel} onClick={handleGoalMenuClick} className={rowClass}>
          <Target className={iconClass} strokeWidth={1.8} />
          <span className="min-w-0 flex-1 truncate">{t('composerMenuPursueGoal')}</span>
          <MenuSwitch checked={Boolean(context.goalMenuChecked)} />
        </button>
      ) : null}
      {showAutopilotMenuOption ? (
        <button
          role="menuitem"
          tabIndex={-1}
          type="button"
          data-composer-autopilot-menu-item
          disabled={Boolean(autopilotDisabled)}
          onClick={() => {
            close(false)
            handleAutopilotToolbarClick?.()
          }}
          title={autopilotTooltip}
          aria-label={resolvedAutopilotLabel}
          className={rowClass}
        >
          <Zap className={iconClass} strokeWidth={1.8} />
          <span className="min-w-0 flex-1 truncate">{resolvedAutopilotLabel}</span>
          {autopilotToggling
            ? <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-ds-faint" strokeWidth={1.9} />
            : <MenuSwitch checked={Boolean(autopilotEnabled)} />}
        </button>
      ) : null}
      {showCollaboration ? (
        <>
          <button
            role="menuitem"
            tabIndex={-1}
            type="button"
            disabled={!canCompose || collaborationBusy || (collaborationAvailable && busy)}
            onClick={() => {
              close(false)
              void toggleCollaboration()
            }}
            title={collaborationEnabled ? t('codeCollaborationDisable') : undefined}
            className={rowClass}
            data-composer-collaboration-menu-item
          >
            <Users className={iconClass} strokeWidth={1.8} />
            <span className="min-w-0 flex-1 truncate">
              {collaborationAvailable ? t('codeCollaborationEnable') : t('codeCollaborationSetup')}
            </span>
            {collaborationBusy
              ? <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-ds-faint" strokeWidth={1.9} />
              : collaborationAvailable
                ? <MenuSwitch checked={collaborationEnabled} />
                : <ChevronRight className="h-3.5 w-3.5 shrink-0 text-ds-faint" strokeWidth={1.9} />}
          </button>
          {collaborationError ? (
            <p role="status" className="px-2.5 pb-1 text-[11px] leading-snug text-ds-status-warning">
              {collaborationError}
            </p>
          ) : null}
        </>
      ) : null}
    </>
  )
}

// Toggle rows read as a plain list: a check marks the active ones.
function MenuSwitch({ checked }: { checked: boolean }): ReactElement {
  return (
    <span role="switch" aria-checked={checked} className="flex h-4 w-4 shrink-0 items-center justify-center text-accent">
      {checked ? <Check className="h-4 w-4" strokeWidth={2.2} /> : null}
    </span>
  )
}
