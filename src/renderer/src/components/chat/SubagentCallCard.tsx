import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowUpRight, ChevronDown, ChevronRight, Loader2, RotateCcw } from 'lucide-react'
import { KubaiEye as Eye } from '../icons/kubai-main-icons'
import type { ChatBlock, ToolBlock } from '../../agent/types'
import { ultraActionKey } from './message-timeline-tool-action'
import { useChatStore } from '../../store/chat-store'
import { useHarnessStore } from '../../store/harness-store'
import { BUILTIN_AGENT_CATALOG_BY_ID } from '../../../../../kun/src/delegation/builtin-agent-catalog'
import { useSubagentElapsed, useSubagentReducedMotion } from '../subagents/SubagentLiveness'
import { SubagentRoleTile } from '../subagents/SubagentRoleTile'
import { ExplorePeekPopover } from './ExplorePeekPopover'
import { FastContextCallCard, type FastContextAcpView } from './FastContextCallCard'
import { SubagentConclusionBody } from './SubagentConclusionBody'
import { expandExploreBatchBlock } from './subagent-card-batch'
import {
  firstUsefulLine,
  isAcpFastContextWrapperBlock,
  isBareSubagentToolName,
  isFastContextToolBlock,
  readFastContextAcpMeta,
  readFastContextInputTasks,
  resolveFastContextTaskTitle,
  splitTaskLine
} from './fast-context-card-copy'
import {
  ExternalSubagentAvatar,
  SwarmClusterAvatar,
  ExternalSubagentNotice,
  externalAgentIdentity,
  externalPoseId,
  mergeExternalDetail,
  readExternalSubagentView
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
  StatusPill,
  hashHue,
  isTerminal,
  parseDelegateDetail,
  parseFastContextEvidencePack,
  readChildMeta,
  resolveStatus,
  subagentStatusText,
  subagentResumeRequestId,
  useOnScreen,
  type CardStatus,
  type OpenChildThreadHandler
} from './subagent-call-card-support'
import { SubagentStopAllButton, SubagentStopControl } from './SubagentStopControl'
import './subagent-swarm-branch.css'

export { parseDelegateDetail } from './subagent-call-card-support'
export type { OpenChildThreadHandler } from './subagent-call-card-support'

const SUBAGENT_RESUME_PROMPT = [
  'Continue the interrupted delegated task in the existing child session.',
  'Review its history and current workspace state, avoid repeating completed work,',
  'and finish the original delegated task or report a concrete blocker.'
].join(' ')

function readSubagentCard(block: ChatBlock) {
  const child = readChildMeta(block)
  const external = readExternalSubagentView(block)
  const detail = mergeExternalDetail(parseDelegateDetail(block.kind === 'tool' ? block.detail : undefined), external)
  const status: CardStatus = external?.status === 'awaiting' ? 'awaiting-permission' : resolveStatus(block, child, detail)
  const launcher = child.childLauncher || detail.launcher
  const isFastContext = launcher === 'fast_context' || (launcher as string | undefined) === 'explore_agent' ||
    (block.kind === 'tool' && isFastContextToolBlock(block))
  return { child, external, detail, status, isFastContext, launcher }
}

type BranchStatus = CardStatus | 'unrecorded'
type SwarmBranchProps = { status: BranchStatus; last: boolean; motion?: 'dispatch' | 'settle' }

export function SubagentCallCard({
  block,
  compact = false,
  inGroup = false,
  branch,
  tickNow,
  onOpenChildThread
}: {
  block: ChatBlock
  /** Smaller avatar variant used inside a swarm group. */
  compact?: boolean
  /** Inside a SwarmHeader group: suppress own shell, inline-toggle only. */
  inGroup?: boolean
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

  const { child, external, detail, status, isFastContext, launcher } = useMemo(() => readSubagentCard(block), [block])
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
  const animate = !reducedMotion && onScreen && status === 'running'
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

  // Profile id: prefer the live `childProfile` from the runtime metadata (set on
  // the first queued/running event) so the agent type shows immediately; the
  // result-JSON `profile` only arrives after the child completes.
  const profileId = child.childProfile || detail.profile || (isFastContext ? 'explore' : undefined)
  // Pose key: profile → childLabel → block toolName → 'custom'.
  const poseId = external ? externalPoseId(external)
    : profileId || (isFastContext ? 'explore' : undefined) || child.childLabel || child.childId || 'custom'
  const isKnownPose = KNOWN_POSE_IDS.has(poseId)
  const hue = isKnownPose ? null : hashHue(poseId)

  // Keep the task label and the selected agent identity separate. The runtime
  // snapshot is authoritative for custom/generated roles; built-ins may use a
  // localized catalog label without consulting mutable profile settings.
  const taskText = block.kind === 'tool' && !external ? splitTaskLine(block as ToolBlock) : undefined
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
  const agentName = isFastContext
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
  const model = (child.childModel || detail.model || '').trim() || undefined
  const ultra = block.kind === 'tool' && ultraActionKey(block)
  const taskTitle = ultra ? `Ultra · ${t(ultra)}` : isFastContext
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
  const activityLine = !isTerminal(status) ? formatChildActivityLabel(activity) : undefined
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
    child.attemptStartedAt ?? detail.attemptStartedAt ?? block.createdAt,
    recordedDurationMs,
    tickNow
  )

  const hasBody = Boolean(detail.summary?.trim() || detail.error?.trim() || evidencePack)
  const [conclusionExpanded, setConclusionExpanded] = useState(false)
  const [peekOpen, setPeekOpen] = useState(false)
  const [resuming, setResuming] = useState(false)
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
    if (!canResume) setResuming(false)
  }, [canResume])
  useEffect(() => {
    if (!resuming) {
      resumeObservedBusy.current = false
      return
    }
    if (parentBusy) {
      resumeObservedBusy.current = true
    } else if (resumeObservedBusy.current) {
      resumeObservedBusy.current = false
      setResuming(false)
    }
  }, [parentBusy, resuming])

  const canJump = Boolean(childId)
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
    setConclusionExpanded((value) => !value)
  }
  const resumeChild = async (): Promise<void> => {
    if (!canResume || !childId || resuming || parentBusy || !sendMessage) return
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
    if (!accepted) setResuming(false)
  }

  // Stagger sweep/pulse per child so a swarm reads as independent.
  const staggerDelay = typeof child.childSeq === 'number' ? `${(child.childSeq % 6) * 0.18}s` : '0s'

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
      inGroup={inGroup} title={taskTitle} query={detail.query} summary={detail.summary}
      error={detail.error ?? rawAcpMeta?.wrapperError} activity={activityLine} pack={evidencePack}
      rawDetail={block.kind === 'tool' ? (block as ToolBlock).detail : undefined}
      rawMeta={block.kind === 'tool' ? (block as ToolBlock).meta : undefined}
      inputTasks={fastContextInputTasks} acp={acpView} model={model} elapsed={elapsed} durationMs={recordedDurationMs} stepCount={steps} t={t}
    />
  }

  const shellClass = inGroup
    ? `border-t border-ds-border-muted first:border-t-0 ${status === 'running' ? 'bg-gradient-to-r from-accent/[0.07] to-transparent' : ''}`
    : 'ds-subagent-mount overflow-hidden rounded-[14px] border border-ds-border bg-ds-card'
  const failBorder = !inGroup && status === 'failed' ? ' border-ds-danger/60' : ''
  const failedLine = status === 'failed' ? firstUsefulLine(detail.error, 120) : undefined
  const sublineText = failedLine || taskLine
  const live = status === 'running' || status === 'awaiting-permission'
  // Actions stay out of the way until the row is hovered, focused or expanded;
  // a run that needs attention keeps them visible.
  const actionsVisible = expanded || live || canResume || resuming
    ? ''
    : 'opacity-0 transition group-hover/subagent:opacity-100 group-focus-within/subagent:opacity-100 [@media(hover:none)]:opacity-100'
  const ghostButton = 'flex h-7 shrink-0 items-center justify-center gap-1 rounded-md px-1.5 text-[11.5px] font-medium text-ds-muted transition hover:bg-ds-hover hover:text-ds-ink'
  const openLabel = isFastContext
    ? t('exploreViewProcess', { defaultValue: 'View explore process' })
    : t('subagentOpenSession')

  return (
    <section
      ref={ref as React.RefObject<HTMLElement>}
      className={`${shellClass}${failBorder}${branch ? ' relative' : ''}`}
      style={{ ['--ds-subagent-stagger' as string]: staggerDelay }}
      aria-label={`${taskTitle} · ${agentIdentity}${model ? ` · ${model}` : ''} · ${subagentStatusText(status, t)}`}
      data-testid="subagent-call-card"
      data-explore={isFastContext ? 'true' : 'false'}
      data-activity-label={activityLine ?? ''}
      data-conclusion-expanded={expanded ? 'true' : 'false'}
    >
      <div
        role={hasBody ? 'button' : undefined}
        tabIndex={hasBody ? 0 : undefined}
        aria-expanded={hasBody ? expanded : undefined}
        onClick={() => {
          if (hasBody) toggleConclusion()
        }}
        onKeyDown={(e) => {
          if (!hasBody) return
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            toggleConclusion()
          }
        }}
        className={`group/subagent flex items-center gap-3 px-3 ${compact ? 'py-2' : 'py-2.5'} text-left ${
          hasBody ? 'cursor-pointer transition hover:bg-ds-hover/30' : ''
        }`} data-subagent-header
      >
        <span className="ds-subagent-focus-decoration contents">
          {branch ? <SwarmBranch {...branch} /> : null}
          {external ? <ExternalSubagentAvatar view={external} status={status} compact={compact} animate={animate} />
            : <SubagentRoleTile profileId={poseId} status={status} hue={hue} size={compact ? 'sm' : 'md'} animate={animate} />}
        </span>
        <div className="min-w-0 flex-1" data-subagent-title>
          <div className="flex min-w-0 items-baseline gap-2">
            <span className="truncate text-[13.5px] font-semibold text-ds-ink" title={taskTitle} data-subagent-name>{taskTitle}</span>
            <AgentModelMetadata agentIdentity={agentIdentity} profileId={profileId} model={model} compact={compact} t={t} />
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
            {status === 'awaiting-permission'
              ? <StatusPill status={status} t={t} />
              : <span className="sr-only">{subagentStatusText(status, t)}</span>}
          </div>
          {sublineText && !expanded ? (
            <span
              className={`mt-0.5 block truncate text-[12.5px] ${
                failedLine ? 'text-ds-danger' : activityLine ? 'text-accent' : 'text-ds-muted'
              }`}
              title={sublineText}
              data-testid="subagent-activity-line"
            >
              {sublineText}
            </span>
          ) : null}
          <ExternalSubagentNotice view={external} t={t} />
          {hasBody && !expanded ? <span className="sr-only">{t('exploreExpandConclusion', { defaultValue: 'Show conclusion' })}</span> : null}
        </div>
        <span className="shrink-0 text-right tabular-nums" data-subagent-trailing>
          <span className="block text-[12.5px] font-medium text-ds-ink">{elapsed}</span>
          {typeof steps === 'number' || (status === 'queued' && typeof (child.queuedMs ?? detail.queuedMs) === 'number') ? (
            <span className="mt-px block text-[11px] text-ds-muted">
              {typeof steps === 'number' ? t('subagentSteps', { count: steps }) : t('subagentQueuedHint')}
            </span>
          ) : null}
        </span>
        {/* Mobile wraps the actions onto a second row via the container query. */}
        <span className={`flex shrink-0 items-center gap-0.5 ${actionsVisible}`} data-subagent-actions>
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
              <span>{t('subagentResumeShort', { defaultValue: 'Continue' })}</span>
            </button>
          ) : null}
          <SubagentStopControl
            childId={childId}
            active={!external && (status === 'queued' || status === 'running' || status === 'awaiting-permission')}
            t={t}
          />
          {childId ? (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation()
                setPeekOpen((value) => !value)
              }}
              className={ghostButton}
              aria-label={t('explorePeekPreview', { defaultValue: 'Preview' })}
              title={t('explorePeekPreview', { defaultValue: 'Preview' })}
              data-testid="explore-peek-button"
            >
              <Eye className="h-3.5 w-3.5" strokeWidth={2} />
              <span className="sr-only">{t('explorePeekPreview', { defaultValue: 'Preview' })}</span>
            </button>
          ) : null}
          {childId ? (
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
          elapsedLabel={elapsed}
          statusLabel={subagentStatusText(status, t)}
          activity={activity}
          summary={detail.summary}
          onClose={() => setPeekOpen(false)}
          onOpenChildThread={(threadId) => {
            setPeekOpen(false)
            if (onOpenChildThread) {
              onOpenChildThread(threadId)
              return
            }
            void selectThread(threadId).catch(() => undefined)
          }}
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
  onOpenChildThread
}: {
  blocks: ChatBlock[]
  onOpenChildThread?: OpenChildThreadHandler
}): ReactElement | null {
  const { t } = useTranslation('common')
  const [collapsed, setCollapsed] = useState(true)
  const reducedMotion = useSubagentReducedMotion()
  const [tickNow, setTickNow] = useState(() => Date.now())

  const members = useMemo(() => blocks.flatMap(expandExploreBatchBlock).map((block) => {
    const { child, external, detail, status, isFastContext } = readSubagentCard(block)
    // A running wrapper alone does not establish that its child is running.
    const reportedStatus = external?.status ?? child.childStatus ?? detail.status
    const branchStatus: BranchStatus = status === 'running' && reportedStatus !== 'running'
      ? (reportedStatus === 'queued' ? 'queued' : 'unrecorded')
      : status
    return {
      block,
      status,
      branchStatus,
      startMs: Date.parse(external?.startedAt ?? child.attemptStartedAt ?? detail.attemptStartedAt ?? block.createdAt ?? ''),
      durationMs: child.attemptDurationMs ?? detail.attemptDurationMs ?? child.durationMs ?? detail.durationMs,
      isFastContext: isFastContext && !external,
      seq: child.childSeq ?? 0,
      childId: external ? undefined : child.childId || detail.childId
    }
  }).sort((a, b) => a.seq - b.seq), [blocks])
  const branchStatuses = useMemo(() => new Map<string, BranchStatus>(
    members.map((m) => [m.block.id, m.branchStatus])
  ), [members])
  const showBranches = members.length > 1 && members.every((m) => !m.isFastContext)
  const branchMotion = useSwarmBranchMotion(branchStatuses, showBranches && !collapsed && !reducedMotion)
  const sorted = members.map((m) => m.block)
  const count = (...statuses: CardStatus[]): number => members.filter((m) => statuses.includes(m.status)).length
  const running = count('running')
  const awaiting = count('awaiting-permission')
  const failed = count('failed')
  const stopped = count('stopped')
  const queued = count('queued')
  const done = count('done')
  const activeChildIds = members.filter((m) => !isTerminal(m.status) && m.childId).map((m) => m.childId as string)
  const anyRunning = running + awaiting + queued > 0
  useEffect(() => {
    if (!anyRunning) return
    setTickNow(Date.now())
    const id = globalThis.setInterval(() => setTickNow(Date.now()), 1000)
    return () => globalThis.clearInterval(id)
  }, [anyRunning])

  if (sorted.length === 0) return null

  const allExplore = sorted.every(
    (b) => b.kind === 'tool' && isFastContextToolBlock(b as ToolBlock)
  )

  // N=1, or an all-explore cluster: full independent cards (no swarm shell).
  if (sorted.length === 1 || allExplore) {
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

  const elapsed = swarmElapsed(members, anyRunning, tickNow)
  const clusterBlocks = sorted.slice(0, 3)
  const overflow = sorted.length - clusterBlocks.length

  const summaryParts: string[] = []
  const phases = members.filter(m => m.branchStatus === 'running').map(m =>
    m.block.kind === 'tool' && ultraActionKey(m.block))
  if (phases.includes('ultraExplore') && phases.includes('ultraAlternatives')) {
    summaryParts.push(`Ultra · ${t('ultraParallel')}`)
  } else if (phases.length === 1 && phases[0]) {
    summaryParts.push(`Ultra · ${t(phases[0])}`)
  }
  if (running > 0) summaryParts.push(t('subagentSwarmRunning', { count: running }))
  if (queued > 0) summaryParts.push(t('subagentSwarmQueued', { count: queued }))
  if (awaiting > 0) summaryParts.push(`${awaiting} ${subagentStatusText('awaiting-permission', t)}`)
  if (done > 0) summaryParts.push(t('subagentSwarmDone', { count: done }))
  if (failed > 0) summaryParts.push(`${failed} ${subagentStatusText('failed', t)}`)
  if (stopped > 0) summaryParts.push(`${stopped} ${subagentStatusText('stopped', t)}`)
  const summary = summaryParts.join(' · ')

  return (
    <section className="ds-subagent-mount min-w-0">
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => setCollapsed((v) => !v)}
          aria-expanded={!collapsed}
          data-testid="subagent-group-toggle"
          className="flex min-w-0 flex-1 items-center gap-3 rounded-lg px-1.5 py-2 text-left hover:bg-ds-hover/45 focus-visible:outline-accent"
        >
          <span className="ds-subagent-focus-decoration flex shrink-0">
            {clusterBlocks.map((b, i) => <SwarmClusterAvatar key={b.id} block={b} index={i} />)}
            {overflow > 0 ? (
              <span
                className="flex h-[22px] w-[22px] items-center justify-center rounded-[7px] border-2 border-ds-card bg-ds-card-muted text-[9px] font-semibold text-ds-muted"
                style={{ marginLeft: -6 }}
              >
                +{overflow}
              </span>
            ) : null}
          </span>
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className={`truncate text-[13.5px] font-medium ${anyRunning || !collapsed ? 'text-ds-ink' : 'text-ds-muted'}`}>
              {t('subagentSwarmTitle', { count: sorted.length })}
            </span>
            <span title={summary} className={`truncate text-xs ${failed ? 'text-red-600 dark:text-red-400' : 'text-ds-muted'}`}>
              {summary}
            </span>
          </span>
          {elapsed && <span className="shrink-0 text-xs tabular-nums text-ds-muted">{elapsed}</span>}
          <ChevronDown aria-hidden="true" className={`h-4 w-4 shrink-0 text-ds-muted ${collapsed ? '' : 'rotate-180'}`} strokeWidth={1.8} />
        </button>
        <SubagentStopAllButton childIds={activeChildIds} t={t} />
      </div>
      {!collapsed ? (
        <div className="border-t border-ds-border-muted">
          {members.map(({ block, branchStatus }, index) => {
            const motion = branchMotion?.get(block.id)
            return (
              <SubagentCallCard
                key={block.id}
                block={block}
                compact
                inGroup
                branch={showBranches ? {
                  status: branchStatus,
                  last: index === members.length - 1,
                  motion: motion?.status === branchStatus ? motion.phase : undefined
                } : undefined}
                tickNow={tickNow}
                onOpenChildThread={onOpenChildThread}
              />
            )
          })}
        </div>
      ) : null}
    </section>
  )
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

function SwarmBranch({ status, last, motion }: SwarmBranchProps): ReactElement {
  const arm = 'M3 0 V12 Q3 20 8 20'
  return (
    <span
      aria-hidden="true"
      className="ds-swarm-branch"
      data-swarm-branch={status}
      data-branch-motion={motion}
    >
      {!last ? (
        <svg className="ds-swarm-trunk" viewBox="0 0 12 24" preserveAspectRatio="none" focusable="false">
          <path d="M3 0 V24" />
        </svg>
      ) : null}
      <svg viewBox="0 0 12 24" width="12" height="24" focusable="false">
        <path className="ds-swarm-arm" d={arm} pathLength="1" />
        <circle className="ds-swarm-node" cx="8" cy="20" r="1.5" />
        {motion === 'settle' ? <path className="ds-swarm-settle" d={arm} /> : null}
      </svg>
    </span>
  )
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
