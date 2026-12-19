import { FreshAnswer } from './stream-prose-mode'
import { FirstTokenRose } from './FirstTokenRose'
import { AgentRose } from './AgentRose'
import { useTurnRoseSignal } from './use-turn-rose-signal'
import { useTurnRoseToolFailure } from './turn-rose-tool-failure'
import { GitHubRequestedCards } from './github-tool-card'
import { memo, useMemo, useState, type ReactElement, type RefObject } from 'react'
import { xLookupSummary } from './message-timeline-process-summary'
import { useTranslation } from 'react-i18next'
import type { ChatBlock, RuntimeChildActivity, ToolBlock } from '../../agent/types'
import { childActivityLiveAction } from './message-timeline-tool-action'
import { useChatStore } from '../../store/chat-store'
import { deriveTurnSections, groupTurnProcessTimeline } from './derive-turn-sections'
import { OrderedTurnTimeline } from './message-timeline-ordered-timeline'
import { VirtualProcessTimeline } from './VirtualProcessTimeline'
import { MessageBubble } from './message-timeline-bubbles'
import { TurnArtifacts } from './TurnArtifacts'
import {
  generatedDocumentArtifactsForTurn,
  type GeneratedDocumentArtifact,
  type GeneratedDocumentCollection
} from './generated-document-artifacts'
import { ReviewPlanCard, ReviewSummaryCard, TurnChangeSummary, WorkMetaRow } from './message-timeline-cards'
import {
  groupProcessSections
} from './message-timeline-process'
import { ComponentPrototypeCard } from './ComponentPrototypeCard'
import { DiagramPrototypeCard } from './DiagramPrototypeCard'
import { ConversationVisualizationCard } from './ConversationVisualizationCard'
import { AppSurfaceBlocks } from '../../app-surfaces/AppSurfaceBlocks'
import { ChartRenderer, ChartSkeleton } from './ChartRenderer'
import { PaperListCard, PaperListSkeleton } from './PaperListCard'
import type { OpenChildThreadHandler } from './SubagentCallCard'
import { splitThink, type Turn } from './message-timeline-turns'
import { sameConversationTurnProps } from './message-timeline-turn-equality'
import { extractPlanMetadataFromBlock, type GuiPlanToolMeta } from '../../plan/plan-tool'
import { planDisplayNameFromRelativePath } from '../../plan/plan-path'
import type { PlanBuildOrchestration } from '../../plan/plan-build'
import { useTurnRuntimeErrorActions } from './use-turn-runtime-error-actions'
import type { TurnUsageSummary } from '../../hooks/use-turn-usage'
import { TurnUsageRow } from './TurnUsageRow'
import { hasLivePendingUserInput } from '../../store/chat-store-runtime-helpers'
import { useTimelineSurface } from './timeline-surface'
import { LiveTurnProgressRow } from './message-timeline-live-progress'
import { GmailRequestedCards } from './gmail-tool-card'
import { AgentDispatchGroup } from './AgentDispatchCard'
import { TurnInlineDecisionCards } from './InlineDecisionCard'
import { useTurnUndo } from './turn-undo-controls'
import {
  parseDelegateDetail,
  readChildMeta,
  resolveStatus
} from './subagent-call-card-support'

export type ConversationTurnProps = {
  turn: Turn
  isProcessing: boolean
  liveReasoning: string
  live: string
  durationMs?: number
  /** Start timestamp of the live turn; the elapsed label ticks off this. */
  liveStartedAtMs?: number
  reasoningDurationMs?: number
  devPreviewCard?: ReactElement | null
  planActionsBusy?: boolean
  graphEnabled?: boolean
  onBuildPlan?: (orchestration: PlanBuildOrchestration, meta?: GuiPlanToolMeta) => void
  onOpenPlan?: (meta?: GuiPlanToolMeta) => void
  onOpenChanges?: () => void
  onReviewChanges?: () => void
  reviewChangesDisabled?: boolean
  threadId?: string
  onPreviewGeneratedDocument?: (
    file: GeneratedDocumentArtifact,
    workspaceRoot: string
  ) => void
  onOpenGeneratedDocuments?: (collection: GeneratedDocumentCollection) => void
  onOpenChildThread?: OpenChildThreadHandler
  onCancelToolCall?: (block: ToolBlock) => Promise<boolean>
  onComponentPrototypePrompt?: (prompt: string) => void
  filePreviewWorkspaceRoot: string
  viewportRef: RefObject<HTMLDivElement | null>
  compactCards?: boolean
  /** Main-thread actions must stay disabled for isolated side conversations. */
  allowMainThreadActions?: boolean
  /** Recovery fallback is available only while the whole thread is idle. */
  allowRecoveryContinue?: boolean
  turnUsage?: TurnUsageSummary
  turnUsageStale?: boolean
}

export function ConversationTurn({
  turn,
  isProcessing,
  liveReasoning,
  live,
  durationMs,
  liveStartedAtMs,
  reasoningDurationMs,
  devPreviewCard,
  planActionsBusy,
  graphEnabled = false,
  onBuildPlan,
  onOpenPlan,
  onOpenChanges,
  onReviewChanges,
  reviewChangesDisabled = false,
  threadId,
  onPreviewGeneratedDocument,
  onOpenGeneratedDocuments,
  onOpenChildThread,
  onCancelToolCall,
  onComponentPrototypePrompt,
  filePreviewWorkspaceRoot,
  viewportRef,
  compactCards = false,
  allowMainThreadActions = true,
  allowRecoveryContinue = true,
  turnUsage,
  turnUsageStale = false
}: ConversationTurnProps): ReactElement {
  const { t } = useTranslation('common')
  const surface = useTimelineSurface()
  const forkThreadFromTurn = useChatStore((s) => s.forkThreadFromTurn)
  const { continueInterruptedTask } = useTurnRuntimeErrorActions()
  const archiveActiveThreadToTurn = useChatStore((s) => s.archiveActiveThreadToTurn)
  const [forking, setForking] = useState(false)
  const [archiving, setArchiving] = useState(false)
  // Inline Review Plan card: surfaced under a turn that produced a
  // successful `create_plan` result so the user can open/build the plan
  // without leaving the conversation.
  const planResult = useMemo(() => {
    if (isProcessing) return null
    for (let index = turn.blocks.length - 1; index >= 0; index -= 1) {
      const block = turn.blocks[index]
      if (block.kind !== 'tool' || block.status !== 'success') continue
      const meta = extractPlanMetadataFromBlock(block)
      if (meta) return meta
    }
    return null
  }, [turn.blocks, isProcessing])
  const { think: liveThink, content: liveContent } = splitThink(live)
  const liveProcessText = [liveReasoning, liveThink].filter(Boolean).join('\n\n')
  const [workExpandedOverride, setWorkExpandedOverride] = useState<boolean | null>(null)

  const {
    processBlocks,
    processTimelineBlocks,
    assistantContentBlocks,
    runtimeErrorBlocks,
    componentPrototypeBlocks,
    designOpenBlocks,
    reportOpenBlocks,
    diagramPrototypeBlocks,
    conversationVisualizationBlocks,
    appSurfaceBlocks,
    generatedFileBlocks,
    turnFileChanges,
    chartBlocks,
    pendingChartBlocks,
    paperListBlocks,
    pendingPaperListBlocks,
    timelineEntries
  } = useMemo(
    () =>
      deriveTurnSections({
        turn,
        isProcessing,
        liveProcessText,
        liveContent,
        workspaceRoot: filePreviewWorkspaceRoot
      }),
    [turn, isProcessing, liveProcessText, liveContent, filePreviewWorkspaceRoot]
  )
  const orderedAnswerBlocks = useMemo(
    () => timelineEntries.flatMap((entry) => entry.kind === 'answer' ? [entry.block] : []),
    [timelineEntries]
  )
  const hasOrderedTimeline = timelineEntries.length > 0
  const generatedDocuments = useMemo(
    () => generatedDocumentArtifactsForTurn(
      turn.blocks,
      filePreviewWorkspaceRoot,
      isProcessing,
      typeof window === 'undefined' ? '' : window.kunGui?.platform ?? ''
    ),
    [turn.blocks, filePreviewWorkspaceRoot, isProcessing]
  )
  const generatedDocumentTurnId = (
    turn.turnId ||
    turn.user?.turnId ||
    turn.user?.meta?.turnId ||
    turn.user?.id ||
    turn.blocks.find((block) => block.turnId)?.turnId ||
    ''
  ).trim()
  const workProcessBlocks = processBlocks
  const workExpanded = workExpandedOverride ?? false
  const reviewBlocks = useMemo(
    () => turn.blocks.filter((block) => block.kind === 'review'),
    [turn.blocks]
  )

  const processTimelineEntries = useMemo(
    () => isProcessing
      ? groupTurnProcessTimeline(processTimelineBlocks)
      : workExpanded
        ? groupProcessSections(workProcessBlocks).map((section) => ({
            kind: 'process' as const,
            section
          }))
        : [],
    [isProcessing, processTimelineBlocks, workProcessBlocks, workExpanded]
  )
  const reasoningSectionCount = useMemo(
    () => processTimelineEntries.filter(
      (entry) => entry.kind === 'process' && entry.section.kind === 'reasoning'
    ).length,
    [processTimelineEntries]
  )
  const orderedAnswerTurnId =
    [...orderedAnswerBlocks].reverse().find((block) => block.turnId?.trim())?.turnId?.trim() ?? ''
  const forkTurnId =
    turn.user?.turnId?.trim() ||
    [...assistantContentBlocks].reverse().find((block) => block.turnId?.trim())?.turnId?.trim() ||
    orderedAnswerTurnId
  const lastActionBlockId =
    assistantContentBlocks[assistantContentBlocks.length - 1]?.id ??
    orderedAnswerBlocks[orderedAnswerBlocks.length - 1]?.id
  const forkActionBlockId =
    allowMainThreadActions && !isProcessing && forkTurnId
      ? lastActionBlockId
      : undefined
  const turnUndo = useTurnUndo({
    enabled: allowMainThreadActions && !isProcessing,
    user: turn.user,
    turnBlocks: turn.blocks
  })
  // Turns with a file card undo from the card; the message row only covers
  // turns whose changes came from shell commands.
  const rollbackActionBlockId =
    turnUndo && turnFileChanges.length === 0 ? lastActionBlockId : undefined

  // During a live turn, assistant text, reasoning, and tools share one ordered
  // process timeline. Once complete, that timeline folds by default and only
  // the final assistant text remains outside it.

  const hasProcess =
    isProcessing ||
    workProcessBlocks.length > 0 ||
    (runtimeErrorBlocks.length > 0 && typeof durationMs === 'number')
  const { liveToolBlock, latestWorkBlock } = useMemo(() => {
    const newestFirst = [...workProcessBlocks].reverse()
    return {
      liveToolBlock: newestFirst.find(
        (block): block is ToolBlock => block.kind === 'tool' && block.status === 'running'
      ),
      latestWorkBlock: newestFirst.find((block) => block.kind !== 'system')
    }
  }, [workProcessBlocks])
  const liveChildActivityLabel = useMemo(() => {
    if (!liveToolBlock) return undefined
    const child = liveToolBlock.meta?.child
    if (!child || typeof child !== 'object' || Array.isArray(child)) return undefined
    const activity = (child as {
      activity?: { phase?: RuntimeChildActivity['phase']; toolName?: string }
    }).activity
    if (!activity) return undefined
    // Only the nested tool's action word: the child's own label can carry paths
    // and command text that would bloat the parent turn's one-line status.
    return childActivityLiveAction({ phase: activity.phase, toolName: activity.toolName }, t)
  }, [liveToolBlock, t])
  // A live user_input gate means the turn is parked waiting for the user, not
  // computing. Surface that instead of the generic "thinking" label.
  const awaitingUserInput = isProcessing && hasLivePendingUserInput(turn.blocks)
  const hasDedicatedLiveOwner = isProcessing && (
    awaitingUserInput ||
    workProcessBlocks.some((block) =>
      subagentBlockOwnsLiveStatus(block) ||
      (block.kind === 'approval' && block.status === 'pending') ||
      (block.kind === 'approval_review' && block.status === 'in-progress') ||
      (block.kind === 'user_input' && block.status === 'pending' && block.live === true)
    )
  )
  const roseTurnId = turn.turnId?.trim() || turn.user?.turnId?.trim() || turn.user?.meta?.turnId?.trim() ||
    turn.blocks.find((block) => block.turnId?.trim())?.turnId?.trim()
  const signal = useTurnRoseSignal(threadId, roseTurnId, isProcessing)
  const terminal = signal === 'done' || signal === 'error' ? signal : undefined
  const showLiveProgress = isProcessing && !hasDedicatedLiveOwner && !terminal
  const toolFailed = useTurnRoseToolFailure(roseTurnId, turn.blocks, showLiveProgress)
  const firstTokenWait = showLiveProgress && !liveContent && !liveProcessText && !latestWorkBlock &&
    !liveChildActivityLabel && !liveToolBlock && !turn.blocks.length
  // Only a turn observed before its first chunk may pace the initial snapshot.
  const [startedHere] = useState(firstTokenWait)
  const directReply = Boolean(liveContent && !liveProcessText && !turn.blocks.length)
  const showWorkMeta = hasProcess && !isProcessing
  const showProcessSection = !hasOrderedTimeline && (showWorkMeta || processTimelineEntries.length > 0)
  const showLiveThinking = Boolean(liveProcessText.trim()) && !liveChildActivityLabel && !liveToolBlock
  const hasSettledResultEvidence = !isProcessing && Boolean(
    assistantContentBlocks.length > 0 ||
    orderedAnswerBlocks.length > 0 ||
    generatedFileBlocks.length > 0 ||
    generatedDocuments.length > 0 ||
    reviewBlocks.length > 0 ||
    planResult ||
    turnFileChanges.length > 0 ||
    componentPrototypeBlocks.length > 0 ||
    designOpenBlocks.length > 0 ||
    reportOpenBlocks.length > 0 ||
    diagramPrototypeBlocks.length > 0 ||
    conversationVisualizationBlocks.length > 0 ||
    appSurfaceBlocks.length > 0 ||
    pendingChartBlocks.length > 0 ||
    chartBlocks.length > 0 ||
    pendingPaperListBlocks.length > 0 ||
    paperListBlocks.length > 0 ||
    Boolean(devPreviewCard)
  )
  const forkFromTurn = async (): Promise<void> => {
    if (!allowMainThreadActions || !forkTurnId || forking) return
    setForking(true)
    try {
      await forkThreadFromTurn(forkTurnId)
    } finally {
      setForking(false)
    }
  }
  const archiveToTurn = async (): Promise<void> => {
    if (!allowMainThreadActions || !forkTurnId || archiving || isProcessing) return
    if (!window.confirm(t('archiveHistoryConfirm'))) return
    setArchiving(true)
    try {
      await archiveActiveThreadToTurn(forkTurnId)
    } finally {
      setArchiving(false)
    }
  }

  return (
    <FreshAnswer.Provider value={startedHere && directReply}>
    <div className={`flex min-w-0 flex-col ${compactCards ? 'gap-2.5' : 'gap-4'}${terminal ? ' relative' : ''}`}>
      {turn.user ? (
        <MessageBubble block={turn.user} allowThreadActions={allowMainThreadActions} />
      ) : null}

      {showLiveProgress && (firstTokenWait || directReply) && (
        <FirstTokenRose waiting={firstTokenWait} started={liveStartedAtMs} turnId={roseTurnId}
          state={signal === 'waiting' ? 'waiting' : 'thinking'} />
      )}
      {hasOrderedTimeline ? (
        <OrderedTurnTimeline
          entries={timelineEntries}
          turnUsage={turnUsage}
          turnUsageStale={turnUsageStale}
          isProcessing={isProcessing}
          expanded={workExpanded}
          onToggle={() => setWorkExpandedOverride((value) => !(value ?? false))}
          durationMs={durationMs}
          reasoningDurationMs={reasoningDurationMs}
          workspaceRoot={filePreviewWorkspaceRoot}
          viewportRef={viewportRef}
          allowThreadActions={allowMainThreadActions}
          allowRecoveryContinue={allowRecoveryContinue}
          onContinueInterrupted={continueInterruptedTask}
          onOpenChildThread={onOpenChildThread}
          onCancelToolCall={onCancelToolCall}
          forkAction={
            forkActionBlockId
              ? {
                  blockId: forkActionBlockId,
                  busy: forking,
                  onFork: () => {
                    void forkFromTurn()
                  }
                }
              : undefined
          }
          rollbackAction={
            rollbackActionBlockId
              ? {
                  blockId: rollbackActionBlockId,
                  busy: turnUndo?.pending === true,
                  onRollback: () => turnUndo?.openDialog()
                }
              : undefined
          }
        />
      ) : null}

      {showProcessSection ? (
        <div className="flex flex-col gap-1 pb-2">
          {showWorkMeta ? (
            <WorkMetaRow
              summary={workExpanded ? undefined : xLookupSummary(workProcessBlocks, t)}
              processing={false}
              durationMs={durationMs}
              expanded={workExpanded}
              collapsible={workProcessBlocks.length > 0}
              onToggle={() => setWorkExpandedOverride((value) => !(value ?? false))}
            />
          ) : null}
          {processTimelineEntries.length > 0 ? (
            <VirtualProcessTimeline
              entries={processTimelineEntries}
              processing={isProcessing}
              reasoningDurationMs={reasoningDurationMs}
              singleReasoningSection={reasoningSectionCount === 1}
              workspaceRoot={filePreviewWorkspaceRoot}
              viewportRef={viewportRef}
              onOpenChildThread={onOpenChildThread}
              onCancelToolCall={onCancelToolCall}
              allowThreadActions={allowMainThreadActions}
            />
          ) : null}
        </div>
      ) : null}

      {!hasOrderedTimeline && !isProcessing && !workExpanded ? (
        <><GmailRequestedCards blocks={workProcessBlocks} />
        <GitHubRequestedCards blocks={workProcessBlocks} /></>
      ) : null}

      {!hasOrderedTimeline && !isProcessing && !workExpanded ? (
        <AgentDispatchGroup blocks={workProcessBlocks} readOnly={!allowMainThreadActions} />
      ) : null}

      {componentPrototypeBlocks.map((block) => (
        <ComponentPrototypeCard
          key={block.id}
          block={block}
          workspaceRoot={filePreviewWorkspaceRoot}
          onPrompt={onComponentPrototypePrompt}
        />
      ))}

      {diagramPrototypeBlocks.map((block) => (
        <DiagramPrototypeCard
          key={block.id}
          block={block}
          workspaceRoot={filePreviewWorkspaceRoot}
        />
      ))}

      {assistantContentBlocks.map((block) => (
        <MessageBubble
          key={block.id}
          block={block}
          allowThreadActions={allowMainThreadActions}
          turnUsage={turnUsage}
          turnUsageStale={turnUsageStale}
          forkAction={
            block.id === forkActionBlockId
              ? {
                  busy: forking,
                  onFork: () => {
                    void forkFromTurn()
                  }
                }
              : undefined
          }
          rollbackAction={
            block.id === rollbackActionBlockId
              ? {
                  busy: turnUndo?.pending === true,
                  onRollback: () => turnUndo?.openDialog()
                }
              : undefined
          }
        />
      ))}

      <TurnInlineDecisionCards
        threadId={threadId}
        turnId={forkTurnId || generatedDocumentTurnId}
        turnBusy={isProcessing}
        readOnly={!allowMainThreadActions}
      />

      {conversationVisualizationBlocks.map((block) => (
        <ConversationVisualizationCard key={block.id} block={block} />
      ))}

      <AppSurfaceBlocks threadId={threadId} blocks={appSurfaceBlocks} />

      {pendingChartBlocks.map((block) => (
        <ChartSkeleton key={block.id} title={block.summary} />
      ))}

      {chartBlocks.map((block) => (
        <ChartRenderer key={block.id} spec={block.spec} />
      ))}

      {pendingPaperListBlocks.map((block) => (
        <PaperListSkeleton key={block.id} title={block.summary} />
      ))}

      {paperListBlocks.map((block) => (
        <PaperListCard key={block.id} list={block.list} workspaceRoot={filePreviewWorkspaceRoot} />
      ))}

      {/* Mobile moves per-turn usage into the message actions sheet (U9). */}
      {!isProcessing && surface !== 'mobile' && (assistantContentBlocks.length > 0 || orderedAnswerBlocks.length > 0) && turnUsage ? (
        <TurnUsageRow usage={turnUsage} stale={turnUsageStale} />
      ) : null}

      {reviewBlocks.map((review) => (
        <ReviewSummaryCard key={review.id} review={review} />
      ))}

      {!isProcessing && devPreviewCard ? devPreviewCard : null}

      {planResult ? (
        <ReviewPlanCard
          title={planResult.title?.trim() || planDisplayNameFromRelativePath(planResult.relativePath)}
          planId={planResult.planId}
          relativePath={planResult.relativePath}
          busy={planActionsBusy === true}
          graphEnabled={graphEnabled}
          planMeta={planResult}
          onOpen={onOpenPlan ? () => onOpenPlan(planResult) : undefined}
          onBuild={onBuildPlan ? (orchestration) => onBuildPlan(orchestration, planResult) : undefined}
        />
      ) : null}

      {!isProcessing && turnFileChanges.length > 0 ? (
        <TurnChangeSummary
          changes={turnFileChanges}
          viewportRef={viewportRef}
          compact={compactCards}
          onOpenChanges={allowMainThreadActions ? onOpenChanges : undefined}
          onReviewChanges={allowMainThreadActions ? onReviewChanges : undefined}
          reviewChangesDisabled={reviewChangesDisabled}
          undo={turnUndo}
        />
      ) : null}

      <TurnArtifacts
        threadId={threadId}
        turnId={generatedDocumentTurnId}
        workspaceRoot={filePreviewWorkspaceRoot}
        live={isProcessing}
        readOnly={!allowMainThreadActions}
        designBlocks={designOpenBlocks}
        reportBlocks={reportOpenBlocks}
        deckBlocks={workProcessBlocks}
        fileBlocks={generatedFileBlocks}
        documents={generatedDocuments}
        onPreview={onPreviewGeneratedDocument}
        onOpenAll={onOpenGeneratedDocuments}
      />

      {/* Mobile shows archive-earlier-history inside the thread details sheet (U9). */}
      {surface !== 'mobile' && allowMainThreadActions && hasSettledResultEvidence && forkTurnId ? (
        <div className="flex justify-end pt-6" data-archive-history-action>
          <button
            type="button"
            disabled={archiving}
            onClick={() => void archiveToTurn()}
            className="rounded-md px-2 py-1 text-[11px] text-ds-faint transition hover:bg-ds-hover hover:text-ds-ink disabled:opacity-50"
          >
            {archiving ? t('archiveHistoryWorking') : t('archiveHistoryToHere')}
          </button>
        </div>
      ) : null}

      {showLiveProgress && !firstTokenWait && !directReply ? (
        <LiveTurnProgressRow
          turnId={roseTurnId}
          backoff={signal === 'waiting'}
          toolFailed={toolFailed}
          tool={liveToolBlock}
          thinking={showLiveThinking}
          modelLabel={turn.user?.modelLabel}
          waitingForModel={!liveToolBlock && (!latestWorkBlock || latestWorkBlock.kind === 'tool')}
          replying={!liveToolBlock && latestWorkBlock?.kind === 'assistant'}
          activityLabel={liveChildActivityLabel}
          awaitingUserInput={awaitingUserInput}
          durationMs={durationMs}
          liveStartedAtMs={liveStartedAtMs}
          threadId={threadId}
        />
      ) : null}
      {terminal && !hasDedicatedLiveOwner && (
        <div className="ds-turn-rose-result" role="status" aria-live="polite">
          <AgentRose state={terminal} motionKey={roseTurnId} />
          <span className="sr-only">{t(terminal === 'done' ? 'executionTaskStatus.succeeded' : 'executionTaskStatus.failed')}</span>
        </div>
      )}
    </div>
    </FreshAnswer.Provider>
  )
}

export const MemoMessageTurn = memo(ConversationTurn, sameConversationTurnProps)

function subagentBlockOwnsLiveStatus(block: ChatBlock): boolean {
  if (block.kind !== 'tool') return false
  const child = readChildMeta(block)
  const detail = parseDelegateDetail(block.detail)
  if (!child.childId && !detail.childId) return false
  const status = resolveStatus(block, child, detail)
  return status === 'queued' || status === 'running' || status === 'awaiting-permission'
}
