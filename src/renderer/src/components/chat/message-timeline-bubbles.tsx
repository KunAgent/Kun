import { GitHubToolCard, githubToolThread } from './github-tool-card'
import { useResultPresented } from '../../product-analytics/presentation'
import { useAgentPaint } from './use-agent-paint'
import { useWorkPresentation } from '../../product-analytics/work-presentation'
import { TurnStatusIcon } from './TurnStatusIcon'
import { useLiveApprovalTurn } from './timeline-approval-record'
import { TimelineApprovalCard } from './TimelineApprovalCard'
import { memo, useEffect, useRef, useState, type ReactElement, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import {
  Check,
  ChevronDown,
  ChevronRight,
  Loader2,
  MoreHorizontal,
  RotateCcw,
  Wrench,
  Ban
} from 'lucide-react'
import {
  KubaiAlertTriangle as TriangleAlert,
  KubaiFileDiff as FileEdit,
  KubaiGitFork as GitFork,
  KubaiTerminal as Terminal
} from '../icons/kubai-main-icons'
import type { ChatBlock, ToolBlock } from '../../agent/types'
import { useChatStore } from '../../store/chat-store'
import { isBackgroundShellNoticeBlock, isBackgroundSubagentNoticeBlock, isWorkerUpdateNoticeBlock } from './message-timeline-turns'
import { isAssignmentBlock } from '@shared/assignment-card'
import { AssignmentCard } from '../workers/AssignmentCard'
import { ToolBlockDetails } from './ToolBlockDetails'
import { GmailToolCard, gmailToolThread } from './gmail-tool-card'
import { ToolStateMeta } from './ToolStateMeta'
import { readToolPresentation } from '../../agent/tool-presentation'
import { AssistantMarkdown } from './AssistantMarkdown'
import { readNumber, formatDuration, summarizeBackgroundShellToolBlock } from './message-timeline-tools'
import { formatTtftSeconds, formatTps } from '../../hooks/use-thread-usage'
import {
  BackgroundShellNoticeBubble,
  BackgroundSubagentNoticeBubble,
  UserMessageBubble,
  WatchFollowUpBubble,
  WorkerUpdateNoticeBubble
} from './message-timeline-user-bubbles'
import {
  AssistantExportButton,
  CopyFeedbackButton,
  RuntimeMetaChips,
  formatMessageDateTime
} from './message-timeline-bubble-support'
import { UserInputRecord } from './timeline-user-input-record'
import { AssistantSpeakButton } from './AssistantSpeakButton'
import { useSpeakStore } from '../../stores/speak-store'
import type { TurnUsageSummary } from '../../hooks/use-turn-usage'
import { ToolAttachmentPreviews } from './message-timeline-media-views'
import { LiveAssistantStreamingProvider } from './live-assistant-streaming'
import { metaString } from './message-timeline-bubble-meta'
import { HandoffEntry } from './message-timeline-handoff-entry'
import { AnswerTranslation } from './translation/AnswerTranslation'
import { useTimelineSurface } from './timeline-surface'
import { useMobileMessageActionsStore } from '../../stores/mobile-message-actions'

export { GeneratedFilesPanel } from './message-timeline-media-views'
export { generatedMediaScrollAvailability } from './message-timeline-media-logic'

export const MessageBubble = memo(MessageBubbleImpl)

/** Keep the controls visible during playback so the user can stop it. */
export function assistantActionRowClass(speaking: boolean): string {
  return [
    'mt-1 flex min-h-5 min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1.5 text-[11.5px] text-ds-faint',
    'motion-safe:transition-opacity duration-150 group-hover/message:opacity-100 focus-within:opacity-100',
    speaking ? 'opacity-100' : 'opacity-0'
  ].join(' ')
}

export function shouldAnimateAssistantStream({
  isLiveAssistant,
  busyUnconfirmed,
  catchingUpThread
}: {
  isLiveAssistant: boolean
  busyUnconfirmed: boolean
  catchingUpThread: boolean
}): boolean {
  return isLiveAssistant && !busyUnconfirmed && !catchingUpThread
}

type TurnMetricsLike = {
  avgTtftMs: number | null
  avgTokensPerSecond: number | null
}
/** The settled turn's stamped timing, when the runtime measured any. */
export function settledTurnMetrics(usage: TurnUsageSummary | undefined): TurnMetricsLike | undefined {
  const avgTtftMs = usage?.avgTtftMs ?? null
  const avgTokensPerSecond = usage?.avgTokensPerSecond ?? null
  return avgTtftMs === null && avgTokensPerSecond === null ? undefined : { avgTtftMs, avgTokensPerSecond }
}

/**
 * Renders a turn's average TTFT/TPS as a compact footer label. Segments with
 * no data are omitted so legacy turns show nothing at all.
 */
export function turnMetricsLabel(
  t: (key: string, options?: Record<string, unknown>) => string,
  metrics: TurnMetricsLike
): string {
  const parts: string[] = []
  const ttft = formatTtftSeconds(metrics.avgTtftMs)
  if (ttft != null) parts.push(t('turnMetricsTtft', { value: ttft }))
  const tps = formatTps(metrics.avgTokensPerSecond)
  if (tps != null) parts.push(t('turnMetricsTps', { value: tps }))
  return parts.join(' · ')
}

function MessageBubbleImpl({
  block,
  answerContent,
  nested = false,
  forkAction,
  rollbackAction,
  turnUsage,
  turnUsageStale = false,
  allowThreadActions = true
}: {
  block: ChatBlock
  answerContent?: ReactElement
  nested?: boolean
  forkAction?: {
    busy: boolean
    onFork: () => void
  }
  rollbackAction?: {
    busy: boolean
    onRollback: () => void
  }
  /** Desktop renders TurnUsageRow on the turn; mobile moves it into the sheet. */
  turnUsage?: TurnUsageSummary
  turnUsageStale?: boolean
  allowThreadActions?: boolean
}): ReactElement {
  const reviewing = useLiveApprovalTurn(
    allowThreadActions && block.kind === 'approval_review' && block.status === 'in-progress' ? block.turnId : undefined
  )
  useResultPresented(block)
  const workAnalytics = useWorkPresentation(block)
  const { t, i18n } = useTranslation('common')
  const turnTimingMetrics = useChatStore((s) => s.turnTimingMetrics)
  const busyUnconfirmed = useChatStore((s) => s.busyUnconfirmed)
  const catchingUpThread = useChatStore((s) =>
    Boolean(s.activeThreadId && s.threadLoadingId === s.activeThreadId)
  )
  const speaking = useSpeakStore((s) => s.activeBlockId === block.id)
  const surface = useTimelineSurface()
  const proseRef = useRef<HTMLDivElement>(null)
  useAgentPaint(block, proseRef)
  const openMobileMessageActions = useMobileMessageActionsStore((s) => s.open)
  if (block.kind === 'user' && block.meta?.watchAction) {
    return <WatchFollowUpBubble key={block.id} block={block} action={block.meta.watchAction} />
  }
  if (block.kind === 'user' && isBackgroundShellNoticeBlock(block)) {
    return <BackgroundShellNoticeBubble block={block} nested={nested} />
  }
  if (block.kind === 'user' && isBackgroundSubagentNoticeBlock(block)) {
    return <BackgroundSubagentNoticeBubble block={block} nested={nested} />
  }
  if (block.kind === 'user' && isWorkerUpdateNoticeBlock(block)) {
    return <WorkerUpdateNoticeBubble block={block} nested={nested} />
  }
  // ADE worker threads fold the host-rendered `<kun_assignment>` first-turn
  // input into a collapsed card; the raw text stays in history.
  if (block.kind === 'user' && isAssignmentBlock(block)) {
    return <AssignmentCard block={block} nested={nested} />
  }
  if (block.kind === 'user') {
    return <UserMessageBubble block={block} allowThreadActions={allowThreadActions} />
  }
  if (block.kind === 'assistant') {
    const streaming = block.id === 'live-assistant'
    // Replayed events are folded into the hidden timeline at full speed.
    // Typewriter pacing resumes only after the selected thread has caught up.
    // Isolated surfaces (side conversations, worker transcripts) run their own
    // streams and must not be silenced while the main thread switches.
    const effectiveStreaming = shouldAnimateAssistantStream({
      isLiveAssistant: streaming,
      busyUnconfirmed: allowThreadActions ? busyUnconfirmed : false,
      catchingUpThread: allowThreadActions ? catchingUpThread : false
    })
    const createdAtLabel = block.createdAt
      ? formatMessageDateTime(block.createdAt, i18n.language)
      : null
    // Live usage events cover turns that ran in this view; the runtime
    // stamps the same averages on settled turns for reopened history.
    const turnMetrics =
      !streaming && block.turnId
        ? turnTimingMetrics.get(block.turnId) ?? settledTurnMetrics(turnUsage)
        : undefined
    return (
      <LiveAssistantStreamingProvider streaming={effectiveStreaming}>
        <div ref={workAnalytics.ref} className="group/message flex min-w-0 max-w-full flex-col" data-timeline-block-id={block.id}>
          <div ref={proseRef} className="ds-markdown ds-chat-answer min-w-0 max-w-full text-ds-ink" aria-busy={effectiveStreaming || undefined}>
            {answerContent ?? <AssistantMarkdown plainText={block.renderMode === 'plain-text'} safeMarkdown={block.renderMode === 'safe-markdown'} text={block.text} streaming={effectiveStreaming} />}
          </div>
        {!streaming ? (
          <div className={assistantActionRowClass(speaking)} data-assistant-action-row>
            <span className="flex min-w-0 max-w-full flex-wrap items-center gap-x-2 gap-y-1" data-assistant-action-meta>
              <span className="truncate">{createdAtLabel ?? ''}</span>
              {turnMetrics ? (
                <span
                  className="min-w-0 max-w-full whitespace-normal break-words tabular-nums"
                  title={t('turnMetricsTitle')}
                >
                  {turnMetricsLabel(t, turnMetrics)}
                </span>
              ) : null}
            </span>
            <div className="ml-auto flex min-w-0 max-w-full flex-wrap items-center justify-end gap-1.5 whitespace-nowrap [&>*]:max-w-full [&>*]:shrink-0 [&>button>svg]:shrink-0" data-assistant-action-buttons>
              {rollbackAction ? (
                <button
                  type="button"
                  onClick={() => { if (!rollbackAction.busy) rollbackAction.onRollback() }}
                  aria-disabled={rollbackAction.busy}
                  aria-busy={rollbackAction.busy}
                  className="flex items-center gap-1 rounded-md px-1.5 py-0.5 transition-colors hover:bg-ds-hover hover:text-ds-muted aria-disabled:cursor-wait aria-disabled:opacity-60"
                  title={t(rollbackAction.busy ? 'turnUndoWorking' : 'turnUndoMessageActionTitle')}
                  aria-description={t(rollbackAction.busy ? 'turnUndoWorking' : 'turnUndoMessageActionTitle')}
                  data-assistant-action="rollback"
                >
                  {rollbackAction.busy ? <Loader2 aria-hidden className="size-3.5 motion-safe:animate-spin" />
                    : <RotateCcw aria-hidden className="size-3.5" strokeWidth={1.8} />}
                  <span className="whitespace-normal [overflow-wrap:anywhere]">{t('turnUndoMessageAction')}</span>
                </button>
              ) : null}
              {forkAction ? (
                <button
                  type="button"
                  onClick={() => { if (!forkAction.busy) forkAction.onFork() }}
                  aria-disabled={forkAction.busy}
                  aria-busy={forkAction.busy}
                  className="flex items-center gap-1 rounded-md px-1.5 py-0.5 transition-colors hover:bg-ds-hover hover:text-ds-muted aria-disabled:cursor-wait aria-disabled:opacity-60"
                  title={t(forkAction.busy ? 'forkingThread' : 'forkFromAssistantResponse')}
                  aria-description={t(forkAction.busy ? 'forkingThread' : 'forkFromAssistantResponse')}
                  data-assistant-action="fork"
                >
                  {forkAction.busy ? <Loader2 aria-hidden className="size-3.5 motion-safe:animate-spin" />
                    : <GitFork aria-hidden className="size-3.5" strokeWidth={1.8} />}
                  <span className="whitespace-normal [overflow-wrap:anywhere]">{t('forkResponse')}</span>
                </button>
              ) : null}
              {surface === 'desktop' && !nested && block.renderMode !== 'plain-text' && (
                <AnswerTranslation root={proseRef} blockId={block.id} turnId={allowThreadActions ? block.turnId ?? '' : ''} source={block.text} />
              )}
              <AssistantSpeakButton blockId={block.id} text={block.text} />
              <AssistantExportButton text={block.text} createdAt={block.createdAt} renderMode={block.renderMode} includeAudio={surface === 'desktop'}
                onExportStarted={() => workAnalytics.captureAction('export')} />
              <CopyFeedbackButton text={block.text} iconOnly={surface === 'mobile'} onCopyStarted={() => workAnalytics.captureAction('copy')} />
              {surface === 'mobile' ? (
                <button
                  type="button"
                  aria-label={t('mobileMessageActions')}
                  onClick={() => openMobileMessageActions({ block, forkAction, rollbackAction, turnUsage, turnUsageStale })}
                  data-assistant-action="more"
                >
                  <MoreHorizontal className="h-5 w-5" aria-hidden />
                </button>
              ) : null}
            </div>
          </div>
        ) : null}
        </div>
      </LiveAssistantStreamingProvider>
    )
  }
  if (block.kind === 'reasoning') {
    return (
      <div
        ref={workAnalytics.ref}
        className="ds-card-soft rounded-[20px] px-4 py-3 text-[13.5px] leading-6 text-ds-muted"
        data-timeline-block-id={block.id}
      >
        <div className="ds-markdown">
          <AssistantMarkdown plainText={block.renderMode === 'plain-text'} safeMarkdown={block.renderMode === 'safe-markdown'} text={block.text} streaming={false} />
        </div>
      </div>
    )
  }
  if (block.kind === 'tool') {
    return <ToolEntry block={block} nested={nested} analyticsRef={workAnalytics.ref} />
  }
  if (block.kind === 'user_input') {
    return (
      <UserInputRecord
        block={block}
        nested={nested}
      />
    )
  }
  if (block.kind === 'approval_review') {
    const statusLabel =
      block.status === 'approved'
        ? t('approvalReviewApproved')
        : block.status === 'denied'
          ? t('approvalReviewDenied')
          : block.status === 'timed-out'
            ? t('approvalReviewTimedOut')
            : block.status === 'failed-closed'
              ? t('approvalReviewFailedClosed')
              : block.status === 'aborted'
                ? t('approvalReviewAborted')
                : t('approvalReviewInProgress')
    const errorTone =
      block.status === 'denied' ||
      block.status === 'timed-out' ||
      block.status === 'failed-closed' ||
      block.status === 'aborted'
    const routeLabel = block.reviewModelRoute?.model?.trim()
      ? block.reviewModelRoute.providerId
        ? `${block.reviewModelRoute.providerId}/${block.reviewModelRoute.model}`
        : block.reviewModelRoute.model
      : null
    const StatusIcon =
      block.status === 'in-progress'
        ? Loader2
        : block.status === 'approved'
          ? Check
          : block.status === 'denied'
            ? Ban
            : TriangleAlert
    const statusIconTone = block.status === 'in-progress'
      ? 'text-accent'
      : block.status === 'approved'
        ? 'text-ds-success'
        : 'text-ds-danger'
    return (
      <div
        className={`rounded-[20px] border px-4 py-3 text-[13px] leading-6 shadow-[0_12px_30px_rgba(86,103,136,0.04)] ${
          errorTone
            ? 'border-amber-300/80 bg-amber-500/10 dark:border-amber-800/60 dark:bg-amber-950/30'
            : block.status === 'approved'
              ? 'border-emerald-300/70 bg-emerald-500/10 dark:border-emerald-800/60 dark:bg-emerald-950/25'
              : 'border-accent/35 bg-[linear-gradient(180deg,rgba(79,124,255,0.07),rgba(79,124,255,0.11))] text-ds-ink'
        }`}
      >
        <div className="flex items-center gap-2 font-semibold text-ds-ink">
          {reviewing ? (
            <TurnStatusIcon state="working" />
          ) : (
            <StatusIcon className={`h-4 w-4 shrink-0 ${statusIconTone}`} aria-hidden="true" />
          )}
          <span className="min-w-0 [overflow-wrap:anywhere]">{t('approvalReviewTitle')}</span>
        </div>
        {block.toolName ? (
          <div className="mt-1 text-[12px] text-ds-muted [overflow-wrap:anywhere]">
            {t('approvalTool', { name: block.toolName })}
          </div>
        ) : null}
        {routeLabel ? (
          <div className="mt-1 text-[12px] text-ds-muted [overflow-wrap:anywhere]">
            {t('approvalReviewModel', { model: routeLabel })}
          </div>
        ) : null}
        <p className="mt-1 whitespace-pre-wrap text-[13.5px] text-ds-ink [overflow-wrap:anywhere]">{block.summary}</p>
        <p
          className="mt-2 text-[12px] font-medium text-ds-muted"
          role={reviewing ? 'status' : undefined}
          aria-live={reviewing ? 'polite' : undefined}
        >
          {statusLabel}
        </p>
        {block.riskLevel ? (
          <p className="mt-1 text-[12px] text-ds-muted">
            {t('approvalReviewRisk', { risk: block.riskLevel })}
          </p>
        ) : null}
        {block.rationale ? (
          <p className="mt-1 whitespace-pre-wrap text-[12.5px] text-ds-muted [overflow-wrap:anywhere]">
            {t('approvalReviewRationale', { rationale: block.rationale })}
          </p>
        ) : null}
      </div>
    )
  }
  if (block.kind === 'approval') {
    return <TimelineApprovalCard block={block} allowThreadActions={allowThreadActions} />
  }
  if (block.kind === 'compaction') {
    return (
      <div className="ds-card-soft rounded-[18px] px-3 py-2 text-[13.5px] text-ds-muted">
        {block.detail || block.summary}
      </div>
    )
  }
  if (block.kind === 'handoff') {
    return <HandoffEntry block={block} />
  }
  if (block.kind === 'review') {
    return (
      <div className="ds-card-soft rounded-[18px] px-3 py-2 text-[13.5px] text-ds-muted">
        {block.reviewText || block.title}
      </div>
    )
  }
  if (block.kind === 'system') {
    const errorTone = block.severity === 'error'
    const warningTone = block.severity === 'warning'
    return (
      <div
        className={`rounded-[18px] border px-3 py-2 text-[13.5px] leading-6 ${
          errorTone
            ? 'border-red-300/80 bg-red-500/10 text-red-800 dark:border-red-800/60 dark:bg-red-950/35 dark:text-red-200'
            : warningTone
              ? 'border-amber-300/80 bg-amber-500/10 text-amber-900 dark:border-amber-800/60 dark:bg-amber-950/35 dark:text-amber-100'
              : 'border-ds-border bg-ds-subtle text-ds-muted'
        }`}
      >
        <p className="whitespace-pre-wrap break-words">{block.text}</p>
        {block.code ? (
          <p className="mt-1 font-mono text-[11px] opacity-70">{block.code}</p>
        ) : null}
      </div>
    )
  }
  return <></>
}

function ToolEntry({ block, nested = false, analyticsRef }: {
  block: ToolBlock; nested?: boolean; analyticsRef?: RefObject<HTMLDivElement | null>
}): ReactElement {
  const { t } = useTranslation('common')
  const presentation = readToolPresentation(block)
  const running = presentation.state === 'running'
  // Errored tool calls stay collapsed by default — only the red header is shown so the
  // (often verbose) error payload doesn't disrupt reading. The user can still expand it.
  const [open, setOpen] = useState(() => running)

  useEffect(() => {
    if (running) {
      setOpen(true)
    }
  }, [running, block.id])

  const effectiveOpen = running ? true : open

  const tone =
    presentation.state === 'failed'
      ? 'border-orange-300/80 bg-orange-500/10 text-orange-950 dark:border-orange-800/60 dark:bg-orange-950/35 dark:text-orange-100'
      : running
        ? 'border-amber-300/80 bg-amber-500/10 text-amber-950 dark:border-amber-800/50 dark:bg-amber-950/30 dark:text-amber-100'
        : 'border-ds-border bg-ds-subtle text-ds-ink'

  const toolName = typeof block.meta?.toolName === 'string' ? block.meta.toolName.trim() : ''
  const displaySummary =
    toolName === 'background_shell'
      ? summarizeBackgroundShellToolBlock(block, t)
      : block.summary

  const Icon = block.toolKind === 'file_change' ? FileEdit : block.toolKind === 'command_execution' ? Terminal : Wrench
  const kindLabel =
    toolName === 'background_shell'
      ? t('toolBuiltinBackgroundShell', { defaultValue: 'Background shell' })
      : block.toolKind === 'file_change'
        ? t('toolKindFile')
        : block.toolKind === 'command_execution'
          ? t('toolKindCommand')
          : t('toolKindTool')

  const exitCode = readNumber(block.meta, 'exit_code')
  const durationMs = readNumber(block.meta, 'duration_ms')
  const sessionId = metaString(block.meta, 'session_id')
  const sessionStatus = metaString(block.meta, 'status')

  const hasDetail = Boolean(block.meta?.toolPresentation || block.meta?.acpKind || block.detail?.trim())
  const canExpand = hasDetail || running
  const githubThread = githubToolThread(presentation)
  if (githubThread) return <GitHubToolCard threadId={githubThread} presentation={presentation} />
  const gmailThread = gmailToolThread(presentation)
  if (gmailThread) return <GmailToolCard threadId={gmailThread} presentation={presentation} />

  return (
    <div ref={analyticsRef} className={`rounded-[22px] border shadow-[0_12px_30px_rgba(86,103,136,0.04)] ${tone}`}>
      <button
        type="button"
        onClick={() => {
          if (!canExpand || running) return
          setOpen((v) => !v)
        }}
        className={`flex w-full items-start gap-2 px-4 py-3 text-left text-[13.5px] leading-6 ${
          canExpand && !running ? 'cursor-pointer' : 'cursor-default'
        }`}
      >
        <Icon className="mt-0.5 h-3.5 w-3.5 shrink-0 opacity-80" strokeWidth={1.75} />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="font-semibold uppercase tracking-[0.12em] text-[11px] opacity-75">
              {kindLabel}
            </span>
            <ToolStateMeta block={block} />
            {typeof exitCode === 'number' && !presentation.terminals?.some((terminal) => typeof terminal.exitCode === 'number') ? (
              <span
                className={`rounded-full px-2 py-0.5 text-[11px] font-mono ${
                  exitCode === 0
                    ? 'bg-ds-success-soft text-ds-success'
                    : 'bg-orange-500/10 text-orange-800 dark:text-orange-200'
                }`}
              >
                exit {exitCode}
              </span>
            ) : null}
            {sessionId ? (
              <span className="rounded-full bg-ds-card px-2 py-0.5 text-[11px] font-mono text-ds-muted" title={sessionId}>
                {sessionStatus === 'running' ? t('inspectorStatusRunning') : sessionStatus || 'session'} {sessionId.slice(0, 12)}
              </span>
            ) : null}
            {typeof durationMs === 'number' && presentation.durationMs === undefined ? (
              <span className="rounded-full bg-ds-card px-2 py-0.5 text-[11px] font-mono text-ds-muted">
                {formatDuration(durationMs)}
              </span>
            ) : null}
          </div>
          <div className="mt-0.5 break-words">
            {block.filePath ? (
              <span className="font-mono text-[12px] opacity-90">{block.filePath} — </span>
            ) : null}
            <span>{displaySummary}</span>
          </div>
          <RuntimeMetaChips meta={block.meta} hideTurnDisclosure />
        </div>
        {canExpand ? (
          effectiveOpen ? (
            <ChevronDown className="mt-0.5 h-3.5 w-3.5 shrink-0 opacity-70" strokeWidth={1.75} />
          ) : (
            <ChevronRight className="mt-0.5 h-3.5 w-3.5 shrink-0 opacity-70" strokeWidth={1.75} />
          )
        ) : null}
      </button>
      <ToolAttachmentPreviews meta={block.meta} />
      {effectiveOpen && hasDetail ? (
        <div className="ds-panel-strip min-w-0 border-t border-ds-border-muted/60 px-4 py-3">
          <ToolBlockDetails block={block} />
        </div>
      ) : null}
    </div>
  )
}
