import { useEffect, useMemo, useState, type ReactElement } from 'react'
import { ChevronRight } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { ToolBlock } from '../../agent/types'
import { useChatStore } from '../../store/chat-store'
import { type ProviderBrandIconKey } from '../provider-icon'
import { useSubagentReducedMotion } from '../subagents/SubagentLiveness'
import { TurnStatusIcon, type TurnStatus } from './TurnStatusIcon'
import { TurnIdentityBadge } from './TurnIdentityBadge'
import { turnModelIcon } from './message-timeline-model-icon'
import { liveProgressTool, summarizeToolLiveAction, toolLiveAction } from './message-timeline-tool-action'
import { liveTurnProgressClass } from './message-timeline-jump-preview'
import { formatLiveElapsed, LiveElapsedText } from './LiveElapsedText'
import './message-timeline-live-progress.css'

const REPLY_FADE_MS = 180

/** Only mount a path on request. A new tool starts collapsed, even for the same file. */
function LiveToolPath({ path, label }: { path: string; label: string }) {
  const [expanded, setExpanded] = useState(false)
  return (
    <>
      <button type="button" aria-label={label} title={label} aria-expanded={expanded}
        className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md hover:bg-ds-hover hover:text-ds-ink focus-visible:ring-2 focus-visible:ring-accent"
        onClick={() => setExpanded(value => !value)}>
        <ChevronRight size={14} aria-hidden="true" className={expanded ? 'rotate-90' : undefined} />
      </button>
      {expanded && <code dir="auto" className="min-w-0 basis-full select-text pl-7 ds-type-caption [overflow-wrap:anywhere]">{path}</code>}
    </>
  )
}

export function LiveTurnProgressRow({
  tool, thinking, waitingForModel = false, modelLabel, replying = false, activityLabel,
  awaitingUserInput = false, durationMs, liveStartedAtMs, threadId, backoff, toolFailed
}: {
  tool?: ToolBlock
  thinking: boolean
  waitingForModel?: boolean
  modelLabel?: string
  replying?: boolean
  activityLabel?: string
  awaitingUserInput?: boolean
  durationMs?: number
  liveStartedAtMs?: number
  threadId?: string
  backoff?: boolean
  toolFailed?: boolean
}): ReactElement | null {
  const { t } = useTranslation('common')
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
  const providerMark = icon && icon !== failedIcon ? icon : modelActivity && !agentId ? 'kun' : undefined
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

  if (exiting && (exited || reducedMotion)) return null

  const currentTool = tool && liveProgressTool(tool)
  const action = currentTool && toolLiveAction(currentTool)
  let activityText: string
  if (awaitingUserInput) activityText = t('awaitingYourInput')
  else if (activityLabel) activityText = t('workingToolAction', { action: activityLabel })
  else if (currentTool) activityText = t('workingToolAction', { action: summarizeToolLiveAction(currentTool, t, action) })
  else if (backoff) activityText = t('waitingForModelResponse')
  else if (thinking) activityText = t('thinkingNow')
  else if (waitingForModel || exiting) activityText = t('waitingForModelResponse')
  else activityText = t('working')

  const state: TurnStatus = awaitingUserInput || (backoff && modelActivity) ? 'waiting'
    : toolFailed ? 'error' : modelActivity ? 'thinking' : 'working'
  const glyph = awaitingUserInput ? 'waiting' : state === 'error' ? 'error'
    : modelActivity ? (thinking && !backoff ? 'thinking' : 'model') : action ?? 'working'
  const hasElapsed = !awaitingUserInput && typeof liveStartedAtMs === 'number'
  const staticDuration = !awaitingUserInput && !hasElapsed && typeof durationMs === 'number'
    ? formatLiveElapsed(durationMs) : null
  return (
    <div className={liveTurnProgressClass()} data-turn-live-status-owner="generic"
      data-turn-rose={state} data-wait-model={mark} aria-hidden={exiting || undefined}
      style={exiting ? { opacity: 0, transition: `opacity ${REPLY_FADE_MS}ms ease-out` } : undefined}>
      <TurnStatusIcon state={state} action={glyph} size={20} />
      <span role="status" aria-live="polite" aria-atomic="true"
        className={`min-w-0 [overflow-wrap:anywhere] ${awaitingUserInput ? 'font-medium text-amber-600 dark:text-amber-300' : ''}`}>
        {state === 'error' && <span className="sr-only">{t('toolStateFailed')} · </span>}
        {activityText}
      </span>
      {hasElapsed || staticDuration ? (
        <span className="ds-wait-elapsed tabular-nums">
          {hasElapsed ? <LiveElapsedText sinceMs={liveStartedAtMs} threadId={threadId} /> : staticDuration}
        </span>
      ) : null}
      {mark && state !== 'error' && (
        <TurnIdentityBadge agentId={agentId} providerMark={providerMark} model={model}
          ariaLabel={identity || 'Kun'} exiting={exiting} onProviderIconError={setFailedIcon} />
      )}
      {state === 'working' && currentTool?.filePath && (
        <LiveToolPath key={currentTool.id} path={currentTool.filePath} label={t('toolDetails.title')} />
      )}
    </div>
  )
}
