import { useEffect, useMemo, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import type { ChatBlock } from '../../agent/types'
import { useChatStore } from '../../store/chat-store'
import { type ProviderBrandIconKey } from '../provider-icon'
import { useSubagentReducedMotion } from '../subagents/SubagentLiveness'
import { AgentRose, type AgentRoseState } from './AgentRose'
import { TurnIdentityBadge } from './TurnIdentityBadge'
import { turnModelIcon } from './message-timeline-model-icon'
import {
  IKUN_WORK_LOGO_VARIANT_LABEL_KEYS,
  WORK_LOGO_SWIM_MODE_LABEL_KEYS,
  useIkunWorkLogoVariant,
  useWorkLogoSwimMode
} from './AnimatedWorkLogo'
import type { UiPluginLabelKey } from '@shared/ui-plugin'
import { useUiPluginWorkLabel } from '../../store/ui-plugin-store'
import { summarizeToolLiveAction } from './message-timeline-tool-action'
import { liveTurnProgressClass } from './message-timeline-jump-preview'
import { formatDuration } from './message-timeline-tools'
import { LiveElapsedText, LiveSilenceText } from './LiveElapsedText'
import './message-timeline-live-progress.css'

const REPLY_FADE_MS = 180

export function LiveTurnProgressRow({
  tool, thinking, waitingForModel = false, modelLabel, replying = false, activityLabel,
  awaitingUserInput = false, durationMs, liveStartedAtMs, threadId, turnId, backoff, toolFailed
}: {
  tool?: Extract<ChatBlock, { kind: 'tool' }>
  thinking: boolean
  waitingForModel?: boolean
  modelLabel?: string
  replying?: boolean
  activityLabel?: string
  awaitingUserInput?: boolean
  durationMs?: number
  liveStartedAtMs?: number
  threadId?: string
  turnId?: string
  backoff?: boolean
  toolFailed?: boolean
}): ReactElement | null {
  const { t, i18n } = useTranslation('common')
  const reducedMotion = useSubagentReducedMotion()
  const thread = useChatStore((s) => threadId ? s.threads.find((item) => item.id === threadId) : undefined)
  const groups = useChatStore((s) => s.composerModelGroups)
  const model = modelLabel?.trim() || thread?.model.trim() || ''
  const modelActivity = !tool && !activityLabel && !awaitingUserInput && (waitingForModel || thinking || replying || backoff)
  // A pending handoff changes the composer, not the running agent.
  const harnessId = thread?.harnessId?.trim()
  const agentId = harnessId && harnessId !== 'kun' && !awaitingUserInput ? harnessId : undefined
  const icon = useMemo(() => modelActivity && !agentId ? turnModelIcon(model, thread, groups) : undefined,
    [modelActivity, agentId, model, thread, groups])
  const [failedIcon, setFailedIcon] = useState<ProviderBrandIconKey>()
  const providerMark = icon && icon !== failedIcon ? icon : undefined
  const mark = agentId ?? providerMark
  const identity = agentId ?? (modelActivity && model ? t('turnModelBadgeTitle', { model }) : undefined)
  const exiting = Boolean(modelActivity && replying && !backoff)
  const [exited, setExited] = useState(false)
  useEffect(() => {
    if (!exiting) {
      setExited(false)
      return
    }
    if (reducedMotion) return
    const id = globalThis.setTimeout(() => setExited(true), REPLY_FADE_MS)
    return () => globalThis.clearTimeout(id)
  }, [exiting, reducedMotion])

  // Keep plugin and iKun label selection independent from the progress animation.
  const [ikunModeOn] = useState(() => typeof document !== 'undefined' &&
    document.documentElement.getAttribute('data-ikun-mode') === 'on')
  const rotateLabels = !modelActivity && !agentId && !awaitingUserInput && !tool && !activityLabel && !reducedMotion
  const swimMode = useWorkLogoSwimMode(rotateLabels && !ikunModeOn)
  const ikunVariant = useIkunWorkLogoVariant(rotateLabels && ikunModeOn)
  const swimLabelKey = WORK_LOGO_SWIM_MODE_LABEL_KEYS[swimMode]
  const pluginLabel = useUiPluginWorkLabel(swimLabelKey as UiPluginLabelKey, i18n.language ?? 'zh')
  if (exiting && (exited || reducedMotion)) return null

  let activityText: string
  if (awaitingUserInput) activityText = t('awaitingYourInput')
  else if (activityLabel) activityText = t('workingToolAction', { action: activityLabel })
  else if (tool) activityText = t('workingToolAction', { action: summarizeToolLiveAction(tool, t) })
  else if (backoff) activityText = t('waitingForModelResponse')
  else if (thinking) activityText = t('thinkingNow')
  else if (waitingForModel || exiting) activityText = t('waitingForModelResponse')
  else activityText = agentId ? t('working') : ikunModeOn
    ? t(IKUN_WORK_LOGO_VARIANT_LABEL_KEYS[ikunVariant])
    : pluginLabel ?? t(swimLabelKey)

  const state: AgentRoseState = awaitingUserInput || backoff ? 'waiting'
    : toolFailed ? 'error' : modelActivity ? 'thinking' : 'working'
  const hasElapsed = typeof liveStartedAtMs === 'number'
  const staticDuration = typeof durationMs === 'number' ? formatDuration(durationMs) : null
  return (
    <div className={liveTurnProgressClass()} data-turn-live-status-owner="generic"
      data-turn-rose={state} data-wait-model={mark} aria-hidden={exiting || undefined}
      style={exiting ? { opacity: 0, transition: `opacity ${REPLY_FADE_MS}ms ease-out` } : undefined}>
      <AgentRose state={state} motionKey={turnId} title={identity} />
      <span role="status" aria-live="polite" aria-atomic="true"
        className={`min-w-0 [overflow-wrap:anywhere] ${awaitingUserInput ? 'font-medium text-amber-600 dark:text-amber-300' : 'ds-shiny-text'}`}>
        {state === 'error' && <span className="sr-only">{t('toolStateFailed')} · </span>}
        {activityText}
      </span>
      {mark && (
        <TurnIdentityBadge
          agentId={agentId}
          providerMark={providerMark}
          model={model}
          ariaLabel={identity ?? agentId ?? model}
          exiting={exiting}
          onProviderIconError={setFailedIcon}
        />
      )}
      {hasElapsed || staticDuration ? (
        <span className={`whitespace-nowrap tabular-nums ${awaitingUserInput ? 'text-amber-600 dark:text-amber-300'
          : mark ? 'ds-wait-elapsed' : 'ds-shiny-text'}`}>
          {mark ? null : ' · '}
          {hasElapsed ? <LiveElapsedText sinceMs={liveStartedAtMs} rollDigits={Boolean(mark) && !reducedMotion} />
            : staticDuration}
        </span>
      ) : null}
      {hasElapsed && threadId && !awaitingUserInput ? (
        <LiveSilenceText threadId={threadId} sinceMs={liveStartedAtMs} />
      ) : null}
    </div>
  )
}
