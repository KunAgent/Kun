import { confirmDialog } from '../../lib/confirm-dialog'
import { PublishUltraWorkers } from './ultra-worker-status'
import { useCallback } from 'react'
import { FreshAnswer } from './stream-prose-mode'
import { FirstTokenRose } from './FirstTokenRose'
import { UltraRunStatus, UltraTurn } from './UltraRunStatus'
import { inlineAgentSection } from './inline-agent-section'
import { TurnStatusIcon } from './TurnStatusIcon'
import { useTurnRoseSignal } from './use-turn-rose-signal'
import { useTurnRoseToolFailure } from './turn-rose-tool-failure'
import { GitHubRequestedCards } from './github-tool-card'
import { memo, useMemo, useState, type ReactElement, type RefObject } from 'react'
import { turnWorkSummary } from './message-timeline-process-summary'
import { useTranslation } from 'react-i18next'
import type { ChatBlock, ToolBlock } from '../../agent/types'
import { latestRunningTool, ultraActionKey } from './message-timeline-tool-action'
import { useChatStore } from '../../store/chat-store'
import { deriveTurnSections, groupTurnProcessTimeline } from './derive-turn-sections'
import { OrderedTurnTimeline } from './message-timeline-ordered-timeline'
import { VirtualProcessTimeline } from './VirtualProcessTimeline'
import { WorkAnswerSource } from '../write/WorkAnswerSource'
import { MessageBubble } from './message-timeline-bubbles'
import { TurnArtifacts } from './TurnArtifacts'
import { TurnTermNote } from '../../term-learning/TurnTermNote'
import { codeAnswerWithInsight } from '../../term-learning/CodeAnswerInsight'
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
import { splitThink, turnContentId, type Turn } from './message-timeline-turns'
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
  isLatestTurn?: boolean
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
  isLatestTurn = false,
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
    taskSuggestionBlocks,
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
  const contentTurnId = turnContentId(turn)
  const workProcessBlocks = processBlocks
  const workExpanded = workExpandedOverride ?? false
  const ultra = turn.user?.meta?.ultra
  const inline = Boolean(ultra)
  const [workerSummaries, setWorkerSummaries] = useState<Map<string, string>>()
  const publishWorker = useCallback((id: string, summary?: string) => {
    setWorkerSummaries(previous => {
      if (previous?.get(id) === summary) return previous
      const next = new Map(previous)
      if (summary) next.set(id, summary)
      else next.delete(id)
      return next.size ? next : undefined
    })
  }, [])
  const reviewBlocks = useMemo(
    () => turn.blocks.filter((block) => block.kind === 'review'),
    [turn.blocks]
  )

  const processTimelineEntries = useMemo(
    () => isProcessing
      ? groupTurnProcessTimeline(processTimelineBlocks)
      : workExpanded || inline
        ? groupProcessSections(workProcessBlocks).filter(section => workExpanded || inlineAgentSection(section)).map((section) => ({
            kind: 'process' as const,
            section
          }))
        : [],
    [isProcessing, processTimelineBlocks, workProcessBlocks, workExpanded, inline]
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
  const finalAnswer = assistantContentBlocks.at(-1) ?? orderedAnswerBlocks.at(-1)
  const lastActionBlockId = finalAnswer?.id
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
  // Inline investigations already describe their work. A plan alone is not a running team.
  // Keep the ledger accessible in expanded details, and retain worker and limit notices.
  const inlineInvestigation = !workExpanded && !workerSummaries &&
    (ultra?.phase === 'investigate' || ultra?.phase === 'synthesize') &&
    (ultra.reason === 'investigating' || ultra.reason === 'collecting') &&
    turn.blocks.some(block => block.kind === 'tool' && (
      (block.meta?.toolName === 'ultra_plan' && block.status !== 'error') || ultraActionKey(block) === 'ultraScope'
    ))
  const liveToolBlock = useMemo(() => isProcessing ? latestRunningTool(workProcessBlocks) : undefined,
    [isProcessing, workProcessBlocks])
  const latestWorkBlock = useMemo(() => {
    if (!isProcessing || liveToolBlock) return
    for (let index = workProcessBlocks.length - 1; index >= 0; index--) {
      const block = workProcessBlocks[index]
      if (block.kind !== 'system') return block
    }
  }, [isProcessing, liveToolBlock, workProcessBlocks])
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
  const answerContent = !isProcessing && allowMainThreadActions && surface === 'desktop' && threadId &&
    finalAnswer && !planResult && terminal !== 'error' && !runtimeErrorBlocks.length
    ? codeAnswerWithInsight(threadId, turn, finalAnswer) : undefined
  const showLiveProgress = isProcessing && !hasDedicatedLiveOwner && !terminal
  const toolFailed = useTurnRoseToolFailure(roseTurnId, turn.blocks, showLiveProgress)
  const firstTokenWait = showLiveProgress && !liveContent && !liveProcessText && !latestWorkBlock &&
    !liveToolBlock && !turn.blocks.length
  // Only a turn observed before its first chunk may pace the initial snapshot.
  const [startedHere] = useState(firstTokenWait)
  const directReply = Boolean(liveContent && !liveProcessText && !turn.blocks.length)
  const showWorkMeta = hasProcess && !isProcessing
  const showProcessSection = !hasOrderedTimeline && (showWorkMeta || processTimelineEntries.length > 0)
  const showLiveThinking = Boolean(liveProcessText.trim()) && !liveToolBlock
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
    const activeThread = useChatStore.getState().activeThreadId
    setArchiving(true)
    try {
      if (!await confirmDialog(t('archiveHistoryConfirm'), undefined, t('archiveHistoryToHere'))) return
      if (activeThread !== useChatStore.getState().activeThreadId) return
      await archiveActiveThreadToTurn(forkTurnId)
    } finally {
      setArchiving(false)
    }
  }

  return (
    <FreshAnswer.Provider value={startedHere && directReply}>
    <PublishUltraWorkers.Provider value={inline ? publishWorker : null}>
    <UltraTurn.Provider value={inline}>
    <div className={`flex min-w-0 flex-col ${compactCards ? 'gap-2.5' : 'gap-4'}${terminal ? ' relative' : ''}`}>
      {turn.user ? (
        <MessageBubble block={turn.user} allowThreadActions={allowMainThreadActions} />
      ) : null}

      {ultra && !inlineInvestigation && (
        <UltraRunStatus ultra={ultra} blocks={turn.blocks} showDetails={workExpanded} workers={workerSummaries} />
      )}
      {showLiveProgress && (firstTokenWait || directReply) && (
        <FirstTokenRose waiting={firstTokenWait} started={liveStartedAtMs} threadId={threadId}
          modelLabel={turn.user?.modelLabel} backoff={signal === 'waiting'} />
      )}
      {hasOrderedTimeline ? (
        <OrderedTurnTimeline
          entries={timelineEntries}
          answerContent={answerContent}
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
              summary={turnWorkSummary(workProcessBlocks, t)}
              processing={false}
              durationMs={durationMs}
              expanded={workExpanded}
              collapsible={workProcessBlocks.length > 0}
              onToggle={() => setWorkExpandedOverride((value) => !(value ?? false))}
            />
          ) : null}
          {processTimelineEntries.length > 0 ? (
            <div className={isProcessing || !workExpanded ? 'contents' : 'ds-work-steps'}>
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
            </div>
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
          answerContent={block === finalAnswer ? answerContent : undefined}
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

      {!isProcessing && allowMainThreadActions && lastActionBlockId && (
        <WorkAnswerSource turn={turn} answer={finalAnswer} />
      )}
      <TurnInlineDecisionCards
        threadId={threadId}
        turnId={contentTurnId}
        turnBusy={isProcessing}
        latestTurn={isLatestTurn}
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
        turnId={contentTurnId}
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

      {isLatestTurn && threadId && surface === 'desktop' && allowMainThreadActions && hasSettledResultEvidence &&
        !planResult && terminal !== 'error' && !runtimeErrorBlocks.length && !pendingChartBlocks.length && !pendingPaperListBlocks.length && (
          <TurnTermNote changes={turnFileChanges} threadId={threadId} turn={turn} root={filePreviewWorkspaceRoot}
            answer={orderedAnswerBlocks.at(-1)?.text ?? assistantContentBlocks.at(-1)?.text ?? ''}
            delivered={Boolean(turnFileChanges.length || generatedFileBlocks.length || generatedDocuments.length || designOpenBlocks.length)} />
        )}

      {taskSuggestionBlocks.length > 0 && (
        <AgentDispatchGroup blocks={taskSuggestionBlocks} readOnly={!allowMainThreadActions} />
      )}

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
          backoff={signal === 'waiting'}
          toolFailed={toolFailed}
          tool={liveToolBlock}
          thinking={showLiveThinking}
          modelLabel={turn.user?.modelLabel}
          waitingForModel={!liveToolBlock && (!latestWorkBlock || latestWorkBlock.kind === 'tool')}
          replying={!liveToolBlock && latestWorkBlock?.kind === 'assistant'}
          awaitingUserInput={awaitingUserInput}
          durationMs={durationMs}
          liveStartedAtMs={liveStartedAtMs}
          threadId={threadId}
        />
      ) : null}
      {terminal && !hasDedicatedLiveOwner && (
        <div className="ds-turn-rose-result" role="status" aria-live="polite">
          <TurnStatusIcon state={terminal} />
          <span className="sr-only">{t(terminal === 'done' ? 'executionTaskStatus.succeeded' : 'executionTaskStatus.failed')}</span>
        </div>
      )}
    </div>
    </UltraTurn.Provider>
    </PublishUltraWorkers.Provider>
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
