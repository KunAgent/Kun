import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { harnessDisplayName } from '../../lib/harness-display-name'
import { AgentIcon } from '../agent-icon'
import { AgentGroupActivity, AgentGroupToggle, AgentPortrait, AgentTimelineButton, useAgentDisclosure, useBranchFilter, type TeamUpdate } from './AgentGroup'
import { ArrowUpRight, ChevronDown, ChevronRight, Loader2, RotateCcw } from 'lucide-react'
import { KubaiEye as Eye } from '../icons/kubai-main-icons'
import type { ChatBlock, ToolBlock } from '../../agent/types'
import { readSubagentCard, subagentMember, type BranchStatus } from './subagent-run'
import { UltraTurn } from './UltraRunStatus'
import { inlineAgentBlocks } from './inline-agent-section'
import { InlineSubagents } from './InlineSubagents'
import { ultraProgress } from './ultra-progress'
import { useChatStore } from '../../store/chat-store'
import { useHarnessStore } from '../../store/harness-store'
import { BUILTIN_AGENT_CATALOG_BY_ID } from '../../../../../kun/src/delegation/builtin-agent-catalog'
import { useSubagentElapsed, useSubagentReducedMotion } from '../subagents/SubagentLiveness'
import { SubagentStatusIcon, subagentStatusTone } from '../subagents/SubagentStatusIcon'
import { SubagentRoleTile } from '../subagents/SubagentRoleTile'
import { ExplorePeekPopover } from './ExplorePeekPopover'
import { FastContextCallCard, type FastContextAcpView } from './FastContextCallCard'
import { SubagentConclusionBody } from './SubagentConclusionBody'
import { expandExploreBatchBlock } from './subagent-card-batch'
import {
  firstUsefulLine,
  isAcpFastContextWrapperBlock,
  isBareSubagentToolName,
  readFastContextAcpMeta,
  readFastContextInputTasks,
  resolveFastContextTaskTitle,
  splitTaskLine
} from './fast-context-card-copy'
import {
  ExternalSubagentNotice,
  externalAgentIdentity
} from './subagent-external-card'
import {
  formatChildActivityLabel,
  readChildActivityFromBlock
} from './explore-peek-summary'
import {
  AgentModelMetadata,
  BackgroundPill,
  GeneratedPill,
  KNOWN_POSE_IDS,
  ProactiveRetryBadge,
  isTerminal,
  parseFastContextEvidencePack,
  subagentStatusText,
  subagentResumeRequestId,
  useOnScreen,
  type CardStatus,
  type OpenChildThreadHandler
} from './subagent-call-card-support'
import { SubagentStopAllButton, SubagentStopControl } from './SubagentStopControl'
import { SwarmBranch, type SwarmBranchProps } from './SwarmBranch'

export { parseDelegateDetail } from './subagent-call-card-support'
export type { OpenChildThreadHandler } from './subagent-call-card-support'

const SUBAGENT_RESUME_PROMPT = [
  'Continue the interrupted delegated task in the existing child session.',
  'Review its history and current workspace state, avoid repeating completed work,',
  'and finish the original delegated task or report a concrete blocker.'
].join(' ')

type SubagentCardData = ReturnType<typeof readSubagentCard>

function subagentIdentity({ child, detail, profileId, isFastContext, external, harnessId }: SubagentCardData, t: TFunction<'common'>) {
  const exploreCatalog = BUILTIN_AGENT_CATALOG_BY_ID.explore
  const recordedAgentName = child.childProfileName || detail.profileName || detail.generatedAgentName
  const localizedBuiltinName =
    profileId && BUILTIN_AGENT_CATALOG_BY_ID[profileId]
      ? t(`subagentsPanel.role.${profileId}.name`, BUILTIN_AGENT_CATALOG_BY_ID[profileId]!.name)
      : undefined
  const fastContextName = t(
    'subagentsPanel.role.explore.name',
    exploreCatalog?.name ?? 'Repository Explorer'
  )
  const agentName = harnessId && !external ? harnessDisplayName(harnessId) : isFastContext
    ? (localizedBuiltinName || recordedAgentName || fastContextName)
    : (
      localizedBuiltinName ||
      recordedAgentName ||
      (profileId && KNOWN_POSE_IDS.has(profileId)
        ? t(`subagentsPanel.role.${profileId}.name`, profileId)
        : undefined) ||
      profileId?.trim() ||
      t('subagentNotRecorded', { defaultValue: 'Not recorded' })
    )
  const agentIdentity = external ? externalAgentIdentity(external) : isFastContext
    ? agentName
    : (profileId && agentName !== profileId ? `${agentName} (${profileId})` : agentName)
  return { agentName, agentIdentity }
}

/** Same source for the cluster, row, preview and history. Keep role artwork when the engine isn't recorded. */
function SubagentAvatar({ card, size }: { card: SubagentCardData; size: number }) {
  const { external, harnessId, status, profileId, ultra } = card
  if (!harnessId) return <SubagentRoleTile profileId={profileId} ultra={ultra} status={status} size={size} />
  const label = external ? externalAgentIdentity(external) : harnessDisplayName(harnessId)
  return <span className="relative inline-flex shrink-0" data-testid={external ? 'external-subagent-avatar' : undefined} title={label}>
    <SubagentRoleTile status={status} size={size} neutral>
      <AgentIcon harnessId={harnessId} size={size <= 18 ? 14 : Math.round(size * .6)} label={label} />
    </SubagentRoleTile>
  </span>
}

export function SubagentCallCard({
  block,
  compact = false,
  inGroup = false,
  groupIndex,
  branch,
  tickNow,
  onOpenChildThread
}: {
  block: ChatBlock
  /** Smaller avatar variant used inside a swarm group. */
  compact?: boolean
  /** Inside a SwarmHeader group: suppress own shell, inline-toggle only. */
  inGroup?: boolean
  groupIndex?: number
  /** Decorative branch for a row in a multi-agent swarm. */
  branch?: SwarmBranchProps
  /** Parent group clock used to keep all child timers moving in lockstep. */
  tickNow?: number
  onOpenChildThread?: OpenChildThreadHandler
}): ReactElement | null {
  const { t } = useTranslation('common')
  const selectThread = useChatStore((s) => s.selectThread)
  const sendMessage = useChatStore((s) => s.sendMessage)
  const parentBusy = useChatStore((s) => s.busy)
  const activeThreadId = useChatStore((s) => s.activeThreadId)
  const activeThreadHarnessId = useChatStore((s) =>
    s.activeThreadId ? s.threads?.find((thread) => thread.id === s.activeThreadId)?.harnessId : undefined
  )
  const composerHarnessId = useChatStore((s) => s.composerHarnessId)
  const activeSessionHarnessId = useHarnessStore((s) =>
    activeThreadId ? s.sessions?.[activeThreadId]?.harnessId : undefined
  )
  const reducedMotion = useSubagentReducedMotion()
  const ref = useRef<HTMLElement | null>(null)
  const onScreen = useOnScreen(ref)

  const card = useMemo(() => readSubagentCard(block), [block])
  const { child, external, detail, status, isFastContext, launcher, profileId, ultra } = card
  const evidencePack = useMemo(
    () => parseFastContextEvidencePack(block.kind === 'tool' ? (block as ToolBlock).detail : undefined),
    [block]
  )
  const activity = useMemo(() => readChildActivityFromBlock(block), [block])
  const detached = child.detached === true || detail.detached === true
  const resultRef = child.resultRef ?? detail.resultRef
  const resultExternalized = Boolean(resultRef)
  const resultUnavailableReason = child.resultUnavailableReason ?? detail.resultUnavailableReason
  const generated = detail.generated === true || (child.childProfile?.startsWith('generated:') ?? false)
  const inline = useContext(UltraTurn) && inGroup && !external && !isFastContext
  const dispatching = (ultra || inline) && status === 'running' &&
    (!(child.childId || detail.childId) || (child.childStatus ?? detail.status) !== 'running')
  const statusLabel = dispatching ? t('toolLiveActionDelegate') : subagentStatusText(status, t)
  const animate = !reducedMotion && onScreen && status === 'running' && !dispatching
  const rawAcpMeta = useMemo(
    () => (block.kind === 'tool' && isFastContext && !external ? readFastContextAcpMeta(block as ToolBlock) : undefined),
    [block, external, isFastContext]
  )
  const bridgedHarnessId = block.kind === 'tool' && typeof block.meta?.bridgedHarnessId === 'string' && block.meta.bridgedHarnessId.trim()
    ? block.meta.bridgedHarnessId.trim()
    : undefined
  const fallbackAcpHarnessId = [activeSessionHarnessId, activeThreadHarnessId, composerHarnessId]
    .map((value) => value?.trim())
    .find((value) => Boolean(value && value !== 'kun'))
  const resolvedHarnessId = rawAcpMeta?.harnessId || bridgedHarnessId || (rawAcpMeta ? fallbackAcpHarnessId : undefined)
  const harnessRow = useHarnessStore((s) =>
    resolvedHarnessId ? s.rows.find((row) => row.definition.id === resolvedHarnessId) : undefined
  )
  const isAcpFastContext = Boolean(
    isFastContext && !external && (rawAcpMeta || (bridgedHarnessId && bridgedHarnessId !== 'kun' && harnessRow?.definition.transport === 'acp'))
  )
  const fastContextInputTasks = useMemo(() => {
    if (block.kind !== 'tool' || !isFastContext || external) return undefined
    const direct = readFastContextInputTasks(block as ToolBlock)
    if (direct.length > 0) return direct
    return rawAcpMeta?.wrapperInputTasks
  }, [block, external, isFastContext, rawAcpMeta])

  const taskText = block.kind === 'tool' && !external ? splitTaskLine(block as ToolBlock) : undefined
  const { agentName, agentIdentity } = subagentIdentity(card, t)
  const model = (child.childModel || detail.model || '').trim() || undefined
  const readOnly = !external && (child.childToolPolicy ?? detail.toolPolicy) === 'readOnly'
  const taskTitle = ultra === 'ultraScope' ? firstUsefulLine(child.childLabel || detail.title) || t('ultraScope') : ultra ? `Ultra · ${t(ultra)}` : isFastContext
    ? resolveFastContextTaskTitle({
      taskTitles: fastContextInputTasks?.map((task) => task.title),
      childLabel: child.childLabel,
      title: detail.title,
      query: detail.query ?? fastContextInputTasks?.[0]?.query,
      summary: detail.summary,
      blockSummary: block.kind === 'tool' ? (block as ToolBlock).summary : undefined,
      fallback: isAcpFastContext ? '' : t('exploreTaskDefaultTitle', { defaultValue: 'Explore task' })
    })
    : (
      firstUsefulLine(child.childLabel) ||
      firstUsefulLine(detail.title) ||
      firstUsefulLine(taskText, 48) ||
      (isBareSubagentToolName(agentName) ? t('subagentDefaultName') : agentName) ||
      t('subagentDefaultName')
    )
  const activityLine = status === 'running' ? formatChildActivityLabel(activity) : undefined
  const steps = child.toolInvocations ?? detail.toolInvocations
  // External transcripts exist only when the owning adapter supplied this ID.
  // Tool arguments/results and native child metadata cannot invent a drilldown.
  const childId = external ? external.childThreadId : child.childId || detail.childId
  // Short subtitle only — keep CTA on the explicit process button, not in truncated text.
  const taskLine = activityLine || (
    isFastContext && isTerminal(status)
      ? (firstUsefulLine(detail.summary, 96) || firstUsefulLine(detail.query, 96) || undefined)
      : (
        detail.summary?.trim() ||
        detail.query?.trim() ||
        (taskText?.trim() !== taskTitle ? taskText?.trim() : '') ||
        undefined
      )
  )

  const recordedDurationMs = child.attemptDurationMs ?? detail.attemptDurationMs ?? child.durationMs ?? detail.durationMs
  const elapsed = useSubagentElapsed(
    status,
    external?.startedAt ?? child.attemptStartedAt ?? detail.attemptStartedAt ?? block.createdAt,
    recordedDurationMs,
    tickNow
  )

  const hasBody = Boolean(detail.summary?.trim() || detail.error?.trim() || evidencePack || resultRef || resultUnavailableReason)
  const [conclusionExpanded, setConclusionExpanded] = useState(false)
  const [peekOpen, setPeekOpen] = useState(false)
  const [resuming, setResuming] = useState(false)
  const resumePending = useRef(false)
  const resumeObservedBusy = useRef(false)
  const expanded = hasBody && !peekOpen && conclusionExpanded
  const resumeCount = child.resumeCount ?? detail.resumeCount ?? 0
  const proactiveRetry = child.proactiveRetry ?? detail.proactiveRetry
  const attemptParentTurnId = child.parentTurnId || detail.parentTurnId
  const canResume = Boolean(
    !external && childId &&
    (status === 'failed' || status === 'stopped') &&
    (child.resumable ?? detail.resumable) === true &&
    (!attemptParentTurnId || !block.turnId || attemptParentTurnId === block.turnId)
  )

  useEffect(() => {
    if (!canResume) {
      resumePending.current = false
      setResuming(false)
    }
  }, [canResume])
  useEffect(() => {
    if (!resuming) {
      resumeObservedBusy.current = false
      return
    }
    if (parentBusy) {
      resumeObservedBusy.current = true
    } else if (resumeObservedBusy.current) {
      resumePending.current = false
      resumeObservedBusy.current = false
      setResuming(false)
    }
  }, [parentBusy, resuming])

  const openChild = (): void => {
    if (!childId) return
    setPeekOpen(false)
    if (onOpenChildThread) {
      onOpenChildThread(childId)
      return
    }
    void selectThread(childId).catch(() => undefined)
  }
  const toggleConclusion = (): void => {
    if (!hasBody) return
    setPeekOpen(false)
    setConclusionExpanded((value) => !value)
  }
  const resumeChild = async (): Promise<void> => {
    if (!canResume || !childId || resumePending.current || parentBusy || !sendMessage) return
    resumePending.current = true
    setResuming(true)
    const accepted = await sendMessage(SUBAGENT_RESUME_PROMPT, 'agent', {
      clientRequestId: subagentResumeRequestId(childId, resumeCount),
      ...(child.parentThreadId || detail.parentThreadId
        ? { expectedThreadId: child.parentThreadId || detail.parentThreadId }
        : {}),
      displayText: t('subagentResumeDisplayText', { defaultValue: 'Continue interrupted subagent' }),
      orchestration: 'direct',
      subagentResume: { childId, expectedResumeCount: resumeCount }
    }).catch(() => false)
    if (!accepted) {
      resumePending.current = false
      setResuming(false)
    }
  }

  const avatar = <SubagentAvatar card={card} size={compact ? 28 : external ? 32 : 36} />
  const portrait = groupIndex !== undefined ? (
    <AgentPortrait index={groupIndex} running={status === 'running' && !dispatching}>{avatar}</AgentPortrait>
  ) : undefined
  if (isFastContext && !external) {
    const termination = child.childTerminationReason ?? detail.terminationReason
    const acpStatus: CardStatus = isAcpFastContext
      ? (rawAcpMeta?.awaitingApproval && !childId && !isTerminal(status)
          ? 'awaiting-permission'
          : (rawAcpMeta?.wrapperState === 'canceled' || child.childStatus === 'aborted' || detail.status === 'aborted')
            ? 'stopped'
            : status)
      : status
    const acpAgentLabel = harnessRow?.definition.displayName?.trim() || (resolvedHarnessId && resolvedHarnessId !== 'kun' ? resolvedHarnessId : undefined)
    const acpView: FastContextAcpView | undefined = isAcpFastContext
      ? {
          isWrapper: block.kind === 'tool' && isAcpFastContextWrapperBlock(block as ToolBlock),
          ...(acpAgentLabel ? { agentLabel: acpAgentLabel } : {}),
          ...(rawAcpMeta?.phase ? { phase: rawAcpMeta.phase } : {}),
          ...(rawAcpMeta?.wrapperRawOutput ? { rawOutput: rawAcpMeta.wrapperRawOutput } : {}),
          ...((child.failure?.code ?? detail.failure?.code) ? { errorCode: child.failure?.code ?? detail.failure?.code } : {}),
          stoppedByUser: termination === 'user_stop' || termination === 'manual_stop'
        }
      : undefined
    return <FastContextCallCard key={childId ?? block.id}
      childId={childId} status={acpStatus} onOpenChild={openChild}
      inGroup={inGroup} portrait={portrait} title={taskTitle} query={detail.query} summary={detail.summary}
      error={detail.error ?? rawAcpMeta?.wrapperError} activity={activityLine} pack={evidencePack}
      rawDetail={block.kind === 'tool' ? (block as ToolBlock).detail : undefined}
      rawMeta={block.kind === 'tool' ? (block as ToolBlock).meta : undefined}
      inputTasks={fastContextInputTasks} acp={acpView} model={model} elapsed={elapsed} durationMs={recordedDurationMs} stepCount={steps} t={t}
    />
  }

  const shellClass = inGroup
    ? 'relative min-w-0'
    : 'ds-subagent-mount ds-subagent-card min-w-0 rounded-[16px] border border-ds-border bg-ds-card'
  const failedLine = status === 'failed' ? firstUsefulLine(detail.error, 120) : undefined
  const sublineText = status === 'queued' ? t('subagentWaitingSlot')
    : status === 'stopped' && !detail.summary?.trim() && !external ? t('subagentNoConclusion')
      : inGroup && status === 'done' ? firstUsefulLine(detail.summary, 160) : failedLine || taskLine
  const actionsVisible = inGroup || expanded || !isTerminal(status) || canResume || resuming || peekOpen
    ? ''
    : 'opacity-0 transition group-hover/subagent:opacity-100 group-focus-within/subagent:opacity-100 [@media(hover:none)]:opacity-100'
  const tokens = child.totalTokens ?? detail.totalTokens
  const stepLabel = status !== 'queued' && typeof steps === 'number' && steps > 0 ? t('subagentSteps', { count: steps }) : undefined
  const timeLabel = status === 'queued' && elapsed !== '—' ? `${t('subagentWaited')} ${elapsed}` : elapsed
  const canPreview = childId && status !== 'queued'
  const ghostButton = 'flex h-7 shrink-0 items-center justify-center gap-1 rounded-md px-1.5 text-[11.5px] font-medium text-ds-muted transition hover:bg-ds-hover hover:text-ds-ink'
  const openLabel = isFastContext
    ? t('exploreViewProcess', { defaultValue: 'View explore process' })
    : t('subagentOpenSession')

  return (
    <section
      ref={ref as React.RefObject<HTMLElement>}
      className={shellClass}
      data-subagent-status={status}
      aria-label={`${taskTitle} · ${agentIdentity}${model ? ` · ${model}` : ''} · ${statusLabel}`}
      data-testid="subagent-call-card"
      data-explore={isFastContext ? 'true' : 'false'}
      data-activity-label={activityLine ?? ''}
      data-conclusion-expanded={expanded ? 'true' : 'false'}
    >
      {branch ? <SwarmBranch {...branch} /> : null}
      <div className="group/subagent relative flex items-center gap-2.5 rounded-[13px] px-3.5 py-3 text-left hover:bg-ds-hover/30" data-subagent-header>
        {hasBody ? (
          <button type="button" aria-label={taskTitle} aria-expanded={expanded} onClick={toggleConclusion}
            className="absolute inset-0 rounded-[13px] focus-visible:outline-accent" data-testid="subagent-toggle" />
        ) : null}
        <span className="ds-subagent-avatars contents">
          {portrait ?? avatar}
        </span>
        <div className="min-w-0 flex-1" data-subagent-title>
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
            <span className="truncate text-[13.5px] font-semibold text-ds-ink" title={taskTitle} data-subagent-name>{taskTitle}</span>
            {readOnly ? <span className="text-[11.5px] text-ds-muted">{t('subagentPolicyReadOnly')}</span> : null}
            {generated ? <GeneratedPill t={t} /> : null}
            {detached ? <BackgroundPill t={t} /> : null}
            {proactiveRetry && proactiveRetry.count > 0
              ? <ProactiveRetryBadge retry={proactiveRetry} t={t} />
              : null}
            {resultExternalized ? (
              <span
                className="whitespace-nowrap rounded-[5px] bg-amber-500/10 px-1.5 py-px text-[10.5px] font-semibold text-amber-700 dark:text-amber-300"
                title={resultRef?.artifactId}
                data-testid="subagent-result-externalized"
              >
                {t('subagentResultExternalized', { defaultValue: 'Externalized' })}
              </span>
            ) : null}
          </div>
          <div className="mt-0.5 min-w-0">
            <AgentModelMetadata agentIdentity={agentIdentity} profileId={profileId} model={model} compact={compact} t={t} />
          </div>
          {sublineText && !expanded ? (
            <span
              className={`mt-0.5 block truncate text-[12.5px] ${
                failedLine ? 'text-ds-danger' : activityLine ? 'text-accent' : 'text-ds-muted'
              }`}
              key={status}
              data-branch-result={inGroup && status === 'done' ? true : undefined}
              title={sublineText}
              data-testid="subagent-activity-line"
            >
              {sublineText}
            </span>
          ) : null}
          <ExternalSubagentNotice view={external} t={t} />
          {hasBody && !expanded ? <span className="sr-only">{t('exploreExpandConclusion', { defaultValue: 'Show conclusion' })}</span> : null}
        </div>
        <span className="flex shrink-0 flex-col items-end gap-0.5 text-right tabular-nums" data-subagent-trailing>
          <span className={`inline-flex items-center gap-1 text-xs font-medium ${subagentStatusTone(status)}`}>
            <SubagentStatusIcon status={status} animate={animate} />
            {statusLabel}
          </span>
          <span className="text-[11.5px] text-ds-muted">{timeLabel}{stepLabel ? ` · ${stepLabel}` : null}</span>
          {inGroup && tokens != null && tokens > 0 ? <span className="text-[11px] text-ds-muted">
            {t('subagentTokensChip', { count: tokens })}
          </span> : null}
        </span>
        <span className={`relative flex shrink-0 flex-wrap items-center gap-0.5 ${actionsVisible}`} data-subagent-actions>
          {canResume ? (
            <button
              type="button"
              disabled={resuming || parentBusy}
              onClick={(e) => {
                e.stopPropagation()
                void resumeChild()
              }}
              className="flex h-7 shrink-0 items-center gap-1 rounded-md bg-accent/10 px-2 text-[11.5px] font-semibold text-accent transition hover:bg-accent/15 disabled:cursor-not-allowed disabled:opacity-50"
              aria-label={t('subagentResumeAction', { defaultValue: 'Continue subagent' })}
              title={t('subagentResumeAction', { defaultValue: 'Continue subagent' })}
              data-testid="subagent-resume-button"
            >
              {resuming
                ? <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={2} />
                : <RotateCcw className="h-3.5 w-3.5" strokeWidth={2} />}
              <span>{t('subagentResumeOriginal')}</span>
            </button>
          ) : null}
          <SubagentStopControl
            childId={childId}
            variant={compact ? 'icon' : 'default'}
            active={!external && (status === 'queued' || status === 'running' || status === 'awaiting-permission')}
            t={t}
          />
          {canPreview ? (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation()
                setPeekOpen((value) => !value)
              }}
              className={ghostButton}
              aria-label={t('explorePeekPreview', { defaultValue: 'Preview' })}
              title={t('explorePeekPreview', { defaultValue: 'Preview' })}
              aria-haspopup="dialog"
              aria-expanded={peekOpen}
              data-testid="explore-peek-button"
            >
              <Eye className="h-3.5 w-3.5" strokeWidth={2} />
              <span className="sr-only">{t('explorePeekPreview', { defaultValue: 'Preview' })}</span>
            </button>
          ) : null}
          {childId && status !== 'queued' ? (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation()
                openChild()
              }}
              className={`${ghostButton} text-accent hover:text-accent`}
              aria-label={openLabel}
              title={openLabel}
              data-testid="explore-open-process-button"
            >
              <ArrowUpRight className="h-3.5 w-3.5" strokeWidth={2} />
              <span className="sr-only">
                {isFastContext
                  ? t('exploreViewProcessShort', { defaultValue: 'Open' })
                  : t('subagentOpenSessionShort', { defaultValue: 'Open' })}
              </span>
            </button>
          ) : null}
        </span>
        {hasBody ? (
          expanded
            ? <ChevronDown className="h-4 w-4 shrink-0 text-ds-faint" strokeWidth={1.8} />
            : <ChevronRight className="h-4 w-4 shrink-0 text-ds-faint" strokeWidth={1.8} />
        ) : null}
      </div>

      {expanded ? (
        <SubagentConclusionBody
          detail={detail}
          evidencePack={evidencePack}
          isFastContext={isFastContext}
          launcher={launcher}
          totalTokens={child.totalTokens ?? detail.totalTokens}
          proactiveRetry={proactiveRetry}
          resultRef={resultRef}
          resultUnavailableReason={resultUnavailableReason}
          t={t}
        />
      ) : null}

      {childId ? (
        <ExplorePeekPopover
          open={peekOpen}
          anchorEl={ref.current}
          childId={childId}
          title={taskTitle}
          elapsedLabel={timeLabel}
          {...{ avatar, model, readOnly, onOpenSession: openChild }}
          statusLabel={statusLabel}
          activity={activity}
          summary={detail.summary}
          onClose={() => setPeekOpen(false)}
          onOpenChildThread={openChild}
        />
      ) : null}
    </section>
  )
}

/**
 * Coalesces sibling {@link SubagentCallCard}s of one turn. Renders a single
 * full card for N=1 (no header); for N>=2 wraps them under a {@link SwarmHeader}
 * with a stacked-avatar cluster and an aggregate count line.
 */
export function SubagentGroup({
  blocks,
  inTranscript = false,
  onOpenChildThread
}: {
  blocks: ChatBlock[]
  inTranscript?: boolean
  onOpenChildThread?: OpenChildThreadHandler
}): ReactElement | null {
  const { t } = useTranslation('common')
  const activeThreadId = useChatStore(s => s.activeThreadId)
  const selectThread = useChatStore(s => s.selectThread)
  const inline = useContext(UltraTurn) && inlineAgentBlocks(blocks)
  const disclosure = useAgentDisclosure(inTranscript && !inline)
  const { open } = disclosure
  const reducedMotion = useSubagentReducedMotion()
  const [tickNow, setTickNow] = useState(() => Date.now())

  const members = useMemo(() => blocks.flatMap(expandExploreBatchBlock).map(subagentMember)
    .sort((a, b) => a.seq - b.seq), [blocks])
  const parentId = members[0]?.card.child.parentThreadId || members[0]?.card.detail.parentThreadId
  const parentHarness = useChatStore(state => parentId ? state.threads?.find(thread => thread.id === parentId)?.harnessId : undefined)
  const branchStatuses = useMemo(() => new Map<string, BranchStatus>(
    members.map((m) => [m.block.id, m.branchStatus])
  ), [members])
  const showBranches = members.length > 1 && members.every((m) => !m.isFastContext)
  const branchMotion = useSwarmBranchMotion(branchStatuses, showBranches && open && !reducedMotion)
  const sorted = members.map((m) => m.block)
  const count = (...statuses: CardStatus[]): number => members.filter((m) => statuses.includes(m.status)).length
  const progress = useMemo(() => ultraProgress(members), [members])
  const running = progress.running + members.filter(m => !m.ultra && m.status === 'running').length
  const awaiting = count('awaiting-permission')
  const failed = count('failed')
  const stopped = count('stopped')
  const queued = count('queued')
  const done = count('done')
  const { hideDone, control } = useBranchFilter(members.length, done)
  const activeChildIds = [...new Set(members.flatMap((m) => !isTerminal(m.status) && m.childId ? [m.childId] : []))]
  const anyRunning = (!inline || open) && count('running') + awaiting + queued > 0
  useEffect(() => {
    if (!anyRunning) return
    setTickNow(Date.now())
    const id = globalThis.setInterval(() => setTickNow(Date.now()), 1000)
    return () => globalThis.clearInterval(id)
  }, [anyRunning])

  if (sorted.length === 0) return null

  const allExplore = members.every((m) => m.isFastContext)

  // N=1, or an all-explore cluster: full independent cards (no swarm shell).
  if (!inline && (sorted.length === 1 || allExplore)) {
    if (sorted.length === 1) {
      return <SubagentCallCard block={sorted[0]} tickNow={tickNow} onOpenChildThread={onOpenChildThread} />
    }
    return (
      <div className="flex flex-col gap-2" data-testid="explore-independent-stack">
        {sorted.map((b) => (
          <SubagentCallCard
            key={b.id}
            block={b}
            tickNow={tickNow}
            onOpenChildThread={onOpenChildThread}
          />
        ))}
      </div>
    )
  }

  const timelineThread = inTranscript && showBranches && members.every(({ card }) => {
    const parent = card.child.parentThreadId || card.detail.parentThreadId
    return !parent || parent === activeThreadId
  }) ? activeThreadId : null
  const visible = members.map((member, index) => ({ member, index }))
    .filter(({ member }) => !hideDone || member.status !== 'done')
  const elapsed = swarmElapsed(members, anyRunning, tickNow)
  const first = sorted[0]
  const bridge = first.kind === 'tool' ? first.meta?.bridgedHarnessId : undefined
  const commonSource = members[0].card.external?.source
  const lead = (typeof bridge === 'string' && bridge.trim()) || parentHarness ||
    (commonSource && members.every(m => m.card.external?.source === commonSource) ? commonSource : 'kun')

  const summaryParts: string[] = []
  const active = members.filter(m => m.ultra && m.childId && m.branchStatus === 'running')
  const phase = progress.running > 1 ? `Ultra · ${t('ultraParallel')}`
    : progress.peak > 1 ? `Ultra · ${t('ultraPeak', { count: progress.peak })}`
    : active.length === 1 && active[0]?.ultra ? `Ultra · ${t(active[0].ultra)}` : undefined
  if (awaiting > 0) summaryParts.push(`${awaiting} ${subagentStatusText('awaiting-permission', t)}`)
  if (running > 0) summaryParts.push(t('subagentSwarmRunning', { count: running }))
  if (queued > 0) summaryParts.push(t('subagentSwarmQueued', { count: queued }))
  if (done > 0) summaryParts.push(t('subagentSwarmDone', { count: done }))
  if (failed > 0) summaryParts.push(`${failed} ${subagentStatusText('failed', t)}`)
  if (stopped > 0) summaryParts.push(`${stopped} ${subagentStatusText('stopped', t)}`)
  const summary = summaryParts.join(' · ')

  return (
    <div ref={disclosure.root} className={`ds-crew ds-subagent-card min-w-0 ${inline ? '' : 'ds-subagent-mount rounded-[16px] border border-ds-border bg-ds-card'}`}>
      {inline ? <InlineSubagents members={members} disclosure={disclosure} /> : (
      <div className="flex items-center gap-1 px-2 py-1" data-subagent-group-header>
        <AgentGroupToggle subagents disclosure={disclosure} lead={lead} count={members.length}
          title={t('subagentSwarmTitle', { count: members.length })} subtitle={phase}
          portraits={members.slice(0, 3).map(({ block, card, branchStatus }, index) => (
            <AgentPortrait index={index} running={branchStatus === 'running'} key={block.id}>
              <SubagentAvatar card={card} size={25} />
            </AgentPortrait>
          ))}
          status={<span title={summary} className={`inline-flex items-center gap-1 ${
            awaiting ? 'text-ds-status-warning' : failed ? 'text-ds-danger' : done === sorted.length ? 'text-ds-success' : ''
          }`}>
            {done === sorted.length ? <SubagentStatusIcon status="done" /> : null}
            {summary}
          </span>}
          elapsed={elapsed && <span className="shrink-0 tabular-nums">{elapsed}</span>} />
      </div>)}
      <div id={disclosure.id} hidden={!open}>
        {open ? <>
          <div className="ds-crew-tree">
            {visible.map(({ member: { block, branchStatus }, index }, position) => {
              const motion = branchMotion?.get(block.id)
              return (
                <SubagentCallCard
                  key={block.id}
                  block={block}
                  compact
                  inGroup
                  groupIndex={index}
                  branch={showBranches ? {
                    status: branchStatus,
                    last: position === visible.length - 1,
                    motion: motion?.status === branchStatus ? motion.phase : undefined
                  } : undefined}
                  tickNow={tickNow}
                  onOpenChildThread={onOpenChildThread}
                />
              )
            })}
          </div>
          {control}
          <AgentGroupActivity updates={members.flatMap(m => subagentUpdates(m, t))} lead={lead} />
        </> : null}
      </div>
      {!open && awaiting > 0 ? members.map(({ block, card, childId, status }) => {
        if (status !== 'awaiting-permission') return null
        const session = card.external ? card.external.childThreadId : childId
        const title = card.external?.label || card.child.childLabel || card.detail.title || subagentIdentity(card, t).agentIdentity
        return <div role="status" key={block.id} className="ds-crew-request">
          <SubagentStatusIcon status={status} />
          <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
            {title} · {subagentStatusText(status, t)}
            <ExternalSubagentNotice view={card.external} t={t} />
          </div>
          <button type="button" className="shrink-0 rounded px-2 py-1 text-accent hover:bg-ds-hover" onClick={() => {
            if (!session) disclosure.toggle()
            else if (onOpenChildThread) onOpenChildThread(session)
            else void selectThread(session).catch(() => undefined)
          }}>{t(session ? 'dispatchIntent.timeline.viewRequest' : 'dispatchIntent.showDetails')}</button>
        </div>
      }) : null}
      {(!inline || open) && (timelineThread || activeChildIds.length > 0) ? <footer className="flex flex-wrap items-center justify-end gap-2 border-t border-ds-border-muted px-3 py-1.5">
        {timelineThread ? <AgentTimelineButton target={{ kind: 'children', threadId: timelineThread,
          blockIds: members.map(m => m.block.id) }} /> : null}
        <SubagentStopAllButton childIds={activeChildIds} t={t} />
      </footer> : null}
    </div>
  )
}

/** Only surface structured task labels, tool activity and public outcomes. Never copy the raw transcript. */
function subagentUpdates({ block, card, startMs, durationMs }: {
  block: ChatBlock; card: SubagentCardData; startMs: number; durationMs?: number
}, t: TFunction<'common'>): TeamUpdate[] {
  const { child, external, detail, status } = card
  const task = external ? external.label : child.childLabel || detail.title
  const member = { name: subagentIdentity(card, t).agentIdentity, icon: <SubagentAvatar card={card} size={18} />, task }
  const updates: TeamUpdate[] = []
  const add = (kind: TeamUpdate['kind'], text: string | undefined, time: number) => {
    if (text?.trim()) updates.push({ key: `${block.id}:${kind}`, member, kind, message: text.trim(), time })
  }
  if (external || child.childId || detail.childId) add('assigned', task, startMs)
  if (status === 'running') {
    const activity = readChildActivityFromBlock(block)
    if (activity?.phase === 'tool') add('progress', formatChildActivityLabel(activity), Date.parse(activity.updatedAt) || startMs)
  } else if (isTerminal(status)) {
    const end = startMs + (durationMs ?? 0)
    if (status === 'done') add('result', external ? external.summary : detail.summary, end)
    if (status === 'failed') add('issue', external ? external.error : detail.error, end)
  }
  return updates
}

const BRANCH_DURATION_MS = 280

type BranchMotion = { status: CardStatus; phase: NonNullable<SwarmBranchProps['motion']>; until: number }

function useSwarmBranchMotion(statuses: Map<string, BranchStatus>, enabled: boolean) {
  const previous = useRef(new Map<string, BranchStatus>())
  const [motions, setMotions] = useState(() => new Map<string, BranchMotion>())
  // Keep the last committed states while folded, so reopening never replays them.
  useLayoutEffect(() => {
    const before = previous.current
    previous.current = statuses
    const until = Date.now() + BRANCH_DURATION_MS
    setMotions((current) => {
      const next = new Map<string, BranchMotion>()
      if (enabled) {
        for (const [id, status] of statuses) {
          const prior = before.get(id)
          const motion = current.get(id)
          if (status === prior && motion) {
            next.set(id, motion)
          } else if (status === 'running' && prior !== 'running' && prior !== 'awaiting-permission') {
            next.set(id, { status, phase: 'dispatch', until })
          } else if (status !== 'unrecorded' && isTerminal(status) && prior && prior !== 'unrecorded' && !isTerminal(prior)) {
            next.set(id, { status, phase: 'settle', until })
          }
        }
      }
      return next.size || current.size ? next : current
    })
  }, [enabled, statuses])

  useEffect(() => {
    if (!motions.size) return
    const until = Math.min(...Array.from(motions.values(), (motion) => motion.until))
    const timer = globalThis.setTimeout(() => {
      setMotions((current) => new Map([...current].filter(([, motion]) => motion.until > until)))
    }, Math.max(0, until - Date.now()))
    return () => globalThis.clearTimeout(timer)
  }, [motions])
  return enabled ? motions : undefined
}

// Parallel children overlap. A settled group needs every end time; never keep a history row ticking.
function swarmElapsed(
  members: ReadonlyArray<{ startMs: number; durationMs?: number }>,
  live: boolean,
  now: number
): string | undefined {
  let start = Infinity
  let end = live ? now : -Infinity
  for (const { startMs, durationMs } of members) {
    if (!Number.isFinite(startMs) || startMs <= 0) return undefined
    start = Math.min(start, startMs)
    if (live) continue
    if (durationMs == null || !Number.isFinite(durationMs) || durationMs < 0) return undefined
    end = Math.max(end, startMs + durationMs)
  }
  const seconds = Math.max(0, Math.floor((end - start) / 1000))
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  return minutes < 60
    ? `${minutes}m ${String(seconds % 60).padStart(2, '0')}s`
    : `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, '0')}m`
}
