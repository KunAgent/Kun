import { timelineForkPointIndex } from './message-timeline-fork-point'
import { SourceHistoryTargetPager } from '../../history-reference/SourceHistoryTargetPager'
import { SourceHistoryRecordViewer } from '../../history-reference/SourceHistoryRecordViewer'
import { SourceHistoryAttachments } from '../../history-reference/SourceHistoryAttachments'
import { useCallback, useMemo, useRef, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowDown, GitCommitHorizontal, Hash } from 'lucide-react'
import type { ToolBlock } from '../../agent/types'
import { useActiveThreadMayHaveUsage, useChatStore } from '../../store/chat-store'
import { threadHasPendingRuntimeWork } from '../../store/chat-store-runtime-helpers'
import { useTimelineJumpRail } from './use-timeline-jump-rail'
import { SourceHistoryCard, SourceHistoryTurnLabel, SourceHistoryBoundary } from '../../history-reference/SourceHistoryCard'
import { isSourceHistoryTurn } from '../../history-reference/history-reference-api'
import { useTimelineStores } from './use-timeline-stores'
import { deriveEarlierTimelineButtonLabel, useTimelineScroll } from './use-timeline-scroll'
import { TimelinePrependAnchor } from './TimelinePrependAnchor'
import { useTimelineTurnTargetBlocks } from './thread-turn-target'
import { useTimelineTurnNavigation } from './use-timeline-turn-navigation'
import { useTimelineFindJump } from './use-timeline-find-jump'
import {
  MessageTimelineEmptyHero, ThreadForkBanner, ThreadForkPoint, shouldShowTimelineEmptyHero
} from './message-timeline-empty'
import { WorkerControlBanner } from '../workers/WorkerControlBanner'
import {
  activeTimelineTurnIndex,
  groupTurns,
  timelineTaskStartedAtMs,
  sameTurnContent,
  stableTurnKey,
  turnTaskSurface,
  type Turn
} from './message-timeline-turns'
import { InjectedMemoryLookupProvider } from './injected-memory-lookup'
import {
  TimelineFilePreviewWorkspaceProvider,
  timelineFilePreviewWorkspaceRoot
} from './timeline-file-preview-workspace'
import {
  DeclarativeActionBar,
  canOpenHostContextMenuForTarget,
  DeclarativeContextMenuOverlay,
  DeclarativeResultPreviews
} from '../../extensions/ControlledContributionSurfaces'
import { resolveActiveExtensionWorkspaceRoot } from '../../extensions/active-extension-workspace'
import { toLayoutPx } from '../../lib/body-zoom'
import type { JsonValue } from '@kun/extension-api'
import { selectGraphPlanningCorrectionDraft, useGraphStore } from '../../graph/graph-store'
import {
  TimelineJumpPreviewTitle,
  blockScrollStamp,
  resultPreviewSourcesForTurn,
  timelineBottomPaddingClass,
  timelineJumpPreviewMetadata,
  timelineJumpPreviewTop,
  timelineJumpWaveDistance,
  turnPreview,
  turnResponsePreview
} from './message-timeline-jump-preview'
import { MemoMessageTurn } from './message-timeline-conversation-turn'
import { TimelineSurfaceProvider } from './timeline-surface'
import { useMobileJumpLatest } from './use-mobile-jump-latest'
import type { MessageTimelineProps } from './message-timeline-props'
import { MessageSelectionToolbar } from './MessageSelectionToolbar'
import { useTurnUsageState } from '../../hooks/use-turn-usage'
import { RemoteWardrobeDropCard } from '../rooms/RoomWardrobeDropCard'
import { useIsPlanBuildSession } from '../plan/PlanBuildSessionCard'
import {
  timelineTurnAllowsRecoveryContinue,
  timelineTurnIsProcessing
} from './message-timeline-runtime-state'

export {
  TimelineJumpPreviewTitle,
  TimelineRuntimeError,
  activeTimelineTurnKey,
  liveTurnProgressClass,
  resultPreviewSourcesForTurn,
  timelineBottomPaddingClass,
  timelineJumpPreviewMetadata,
  timelineJumpPreviewTop,
  timelineJumpRailLeft,
  timelineJumpRailPreviewLeft,
  timelineJumpWaveDistance
} from './message-timeline-jump-preview'
export type { TimelineJumpPreviewMetadata } from './message-timeline-jump-preview'
export { ConversationTurn } from './message-timeline-conversation-turn'
export type { ConversationTurnProps } from './message-timeline-conversation-turn'
export { summarizeToolBlock } from './message-timeline-process'
export {
  timelineTurnAllowsRecoveryContinue,
  timelineTurnIsProcessing
} from './message-timeline-runtime-state'

const TURN_PAGE_SIZE = 18
export function MessageTimeline({
  blocks: storedBlocks,
  liveReasoning,
  live,
  activeThreadId,
  runtimeConnection,
  runtimeError,
  onRetryConnection,
  onOpenSettings,
  onSelectSuggestion,
  focusModeEnabled = false,
  devPreviewCard,
  planActionsBusy,
  graphEnabled = false,
  onBuildPlan,
  onOpenPlan,
  onOpenChanges,
  onReviewChanges,
  reviewChangesDisabled = false,
  onPreviewGeneratedDocument,
  onOpenGeneratedDocuments,
  compactCards = false,
  surface = 'desktop',
  messageSelectionToolbar = false,
  onOpenChildThread,
  onComponentPrototypePrompt,
  extensionMessageActions = [],
  extensionContextMenus = [],
  extensionAttachmentContextMenus = [],
  extensionCommands = [],
  extensionResultPreviews = [],
  messageContributionsForSurface,
  onExtensionCommand
}: MessageTimelineProps): ReactElement {
  const { t } = useTranslation('common')
  const blocks = useTimelineTurnTargetBlocks(storedBlocks, activeThreadId)
  const threadLoadingId = useChatStore((state) => state.threadLoadingId)
  const usageRefreshKey = useChatStore((state) => state.usageRefreshKey)
  const cancelToolCall = useChatStore((state) => state.cancelToolCall)
  const activeThreadMayHaveUsage = useActiveThreadMayHaveUsage()
  const turnUsage = useTurnUsageState(
    threadLoadingId === activeThreadId || !activeThreadMayHaveUsage ? null : activeThreadId, usageRefreshKey)
  const handleCancelToolCall = useCallback(async (block: ToolBlock): Promise<boolean> => {
    if (!activeThreadId || !block.turnId) return false
    const callId = typeof block.meta?.callId === 'string' ? block.meta.callId : ''
    if (!callId) return false
    return cancelToolCall(activeThreadId, block.turnId, callId)
  }, [activeThreadId, cancelToolCall])
  const {
    route,
    workspaceRoot,
    chooseWorkspace,
    activeClawChannel,
    busy,
    busyUnconfirmed,
    threadHasMoreHistory,
    threadHistoryLoading,
    threadHistoryPrependToken,
    loadEarlierThreadHistory,
    currentTurnId,
    currentTurnUserId,
    currentTurnStartedAtMs,
    turnStartedAtByUserId,
    turnDurationByUserId,
    turnReasoningFirstAtByUserId,
    turnReasoningLastAtByUserId,
    activeThread
  } = useTimelineStores(activeThreadId)
  const liveStartedAtMs = currentTurnStartedAtMs ?? (
    currentTurnUserId ? turnStartedAtByUserId[currentTurnUserId] : undefined
  )
  const graphPlanningCorrectionTurnId = useGraphStore((state) =>
    selectGraphPlanningCorrectionDraft(state.drafts, activeThreadId)?.draft.sourceTurnId ?? null
  )
  const extensionWorkspaceRoot = resolveActiveExtensionWorkspaceRoot(
    activeThreadId,
    activeThread ? [activeThread] : [],
    workspaceRoot
  )
  const heroRoute: 'chat' | 'claw' =
    route === 'claw' ? 'claw' : 'chat'
  const hasContent = blocks.length > 0 || live || liveReasoning
  const planBuildSession = useIsPlanBuildSession()
  const containerRef = useRef<HTMLDivElement>(null), contentRef = useRef<HTMLDivElement>(null)
  const turnRefMap = useRef(new Map<string, HTMLDivElement>())
  const [activeTurnKey, setActiveTurnKey] = useState<string | null>(null)
  const [jumpRailLayout, setJumpRailLayout] = useState<{
    railLeft: number
    previewLeft: number
  } | null>(null)
  const [jumpRailPreview, setJumpRailPreview] = useState<{
    key: string
    index: number
    title: string
    prompt: string
    fileLabels: string[]
    hasCommit: boolean
    top: number
  } | null>(null)
  const [messageContextMenu, setMessageContextMenu] = useState<{
    position: { x: number; y: number }
    context: JsonValue
  } | null>(null)
  const stableTurnsRef = useRef<Turn[]>([])
  const turns = useMemo(() => {
    const next = groupTurns(blocks)
    // groupTurns rebuilds every turn object per blocks change; reuse unchanged
    // turns so anchor memos and per-turn children keep referential stability.
    const previous = stableTurnsRef.current
    const stable = next.map((turn, index) => {
      const before = previous[index]
      return before && sameTurnContent(before, turn) ? before : turn
    })
    stableTurnsRef.current = stable
    return stable
  }, [blocks])
  // Runtime acknowledgement replaces the optimistic ID but preserves its
  // creation time. Don't mistake that reconciliation for a second send.
  const userTurnKey = useMemo(() => {
    if (!currentTurnUserId) return ''
    for (let index = blocks.length - 1; index >= 0; index--) {
      const block = blocks[index]
      if (block.kind === 'user' && block.id === currentTurnUserId) return block.createdAt ?? currentTurnUserId
    }
    return currentTurnUserId
  }, [blocks, currentTurnUserId])
  const latestBlock = blocks[blocks.length - 1]
  const scrollContentKey = [
    activeThreadId ?? '',
    turns.length,
    blocks.length,
    blockScrollStamp(latestBlock),
    live.length,
    liveReasoning.length
  ].join(':')
  const {
    hiddenTurnCount,
    hasEarlierTurns,
    prependCommit,
    resumeFollowing,
    loadEarlierTurns,
    revealTurnAtIndex,
    collapseEarlierTurns
  } = useTimelineScroll({
    containerRef, contentRef,
    activeThreadId,
    pageSize: TURN_PAGE_SIZE,
    totalTurns: turns.length,
    busy,
    hasRemoteHistory: threadHasMoreHistory,
    remoteHistoryLoading: threadHistoryLoading,
    remoteHistoryPrependToken: threadHistoryPrependToken,
    loadRemoteHistory: loadEarlierThreadHistory,
    scrollDeps: {
      contentKey: scrollContentKey,
      streaming: Boolean(live.trim() || liveReasoning.trim()),
      userTurnKey
    }
  })
  const visibleTurns = useMemo(
    () => (hiddenTurnCount > 0 ? turns.slice(hiddenTurnCount) : turns),
    [hiddenTurnCount, turns]
  )
  const activeTurnIndex = useMemo(
    () => activeTimelineTurnIndex(visibleTurns, currentTurnId, currentTurnUserId),
    [currentTurnId, currentTurnUserId, visibleTurns]
  )
  const visibleTurnAnchors = useMemo(
    () => {
      if (surface === 'mobile') return []
      const anchors: Array<{
        key: string
        index: number
        title: string
        prompt: string
        fileLabels: string[]
        hasCommit: boolean
      }> = []
      let questionIndex = turns
        .slice(0, hiddenTurnCount)
        .filter((turn) => turn.user)
        .length

      visibleTurns.forEach((turn, index) => {
        if (!turn.user) return
        questionIndex += 1
        const absoluteTurnIndex = hiddenTurnCount + index
        const key = stableTurnKey(turn, absoluteTurnIndex)
        const metadata = timelineJumpPreviewMetadata(turn)
        anchors.push({
          key,
          index: questionIndex,
          title: turnPreview(turn, t('timelineJumpTurn', { index: questionIndex })),
          prompt: turnResponsePreview(turn, t('timelineJumpTurn', { index: questionIndex })),
          ...metadata
        })
      })
      return anchors
    },
    [hiddenTurnCount, surface, t, turns, visibleTurns]
  )
  const forkedFromTitle = activeThread?.forkedFromTitle?.trim() ?? ''
  const forkPointIndex = timelineForkPointIndex(turns, activeThread, threadHasMoreHistory)
  const filePreviewWorkspaceRoot = timelineFilePreviewWorkspaceRoot(activeThread, workspaceRoot)

  useTimelineJumpRail({ containerRef, turnRefMap, visibleTurnAnchors, setActiveTurnKey, setJumpRailLayout })

  const jumpToTurn = useTimelineTurnNavigation({ activeThreadId, turns, hiddenTurnCount,
    turnRefMap, revealTurnAtIndex, onActive: setActiveTurnKey })
  // The find bar lands on exact turns/blocks; the elapsed label below ticks
  // itself in the DOM, so no per-second re-render is needed for either.
  useTimelineFindJump({ activeThreadId, turns, hiddenTurnCount,
    turnRefMap, revealTurnAtIndex, onActive: setActiveTurnKey })

  const showJumpRailPreview = (
    anchor: {
      key: string
      index: number
      title: string
      prompt: string
      fileLabels: string[]
      hasCommit: boolean
    },
    node: HTMLButtonElement
  ): void => {
    const nodeRect = node.getBoundingClientRect()
    const railAnchor = node.closest<HTMLElement>('.timeline-jump-rail-anchor')
    const railAnchorTop = railAnchor?.getBoundingClientRect().top ?? nodeRect.top
    setJumpRailPreview({
      key: anchor.key,
      index: anchor.index,
      title: anchor.title,
      prompt: anchor.prompt || anchor.title,
      fileLabels: anchor.fileLabels,
      hasCommit: anchor.hasCommit,
      top: toLayoutPx(timelineJumpPreviewTop(nodeRect.top, nodeRect.height, railAnchorTop))
    })
  }

  const jumpRailHoveredIndex = jumpRailPreview
    ? visibleTurnAnchors.findIndex((item) => item.key === jumpRailPreview.key)
    : -1

  const { scrolledFarUp, unreadBelow, jumpToLatest } = useMobileJumpLatest({
    containerRef, scrollContentKey, surface, resetKey: activeThreadId
  })

  return (
    <TimelineSurfaceProvider value={surface}>
    <TimelineFilePreviewWorkspaceProvider
      workspaceRoot={filePreviewWorkspaceRoot}
      threadId={activeThreadId}
    >
    <InjectedMemoryLookupProvider workspaceRoot={workspaceRoot} enabled={!activeThreadId || threadLoadingId !== activeThreadId}>
    <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
      <div ref={containerRef} className="ds-no-drag relative flex min-h-0 flex-1 flex-col overflow-y-auto overflow-x-hidden">
      {visibleTurnAnchors.length > 0 && jumpRailLayout ? (
        <div className="timeline-jump-rail-anchor">
          <nav
            aria-label={t('timelineJumpRailLabel')}
            className="timeline-jump-rail"
            style={{
              left: `${jumpRailLayout.railLeft}px`
            }}
            onMouseLeave={() => setJumpRailPreview(null)}
          >
            {visibleTurnAnchors.map((anchor, index) => {
              const waveDistance = timelineJumpWaveDistance(index, jumpRailHoveredIndex)
              return (
                <button
                  key={anchor.key}
                  type="button"
                  className={`timeline-jump-rail-button${activeTurnKey === anchor.key ? ' is-active' : ''}`}
                  data-wave-distance={waveDistance ?? undefined}
                  aria-label={`${t('timelineJumpTurn', { index: anchor.index })}: ${anchor.title}`}
                  aria-current={activeTurnKey === anchor.key ? 'true' : undefined}
                  onMouseEnter={(event) => showJumpRailPreview(anchor, event.currentTarget)}
                  onFocus={(event) => showJumpRailPreview(anchor, event.currentTarget)}
                  onBlur={() => setJumpRailPreview(null)}
                  onClick={() => jumpToTurn(anchor.key)}
                />
              )
            })}
          </nav>
          {jumpRailPreview && jumpRailHoveredIndex >= 0 ? (
            <div
              className="timeline-jump-rail-preview"
              style={{
                left: `${jumpRailLayout.previewLeft}px`,
                top: `${jumpRailPreview.top}px`
              }}
              role="tooltip"
            >
              <TimelineJumpPreviewTitle
                index={jumpRailPreview.index}
                title={jumpRailPreview.title}
              />
              <div className="timeline-jump-rail-preview-text">{jumpRailPreview.prompt}</div>
              {jumpRailPreview.fileLabels.length > 0 || jumpRailPreview.hasCommit ? (
                <div className="timeline-jump-rail-preview-meta" aria-hidden="true">
                  {jumpRailPreview.fileLabels.slice(0, 2).map((fileLabel) => (
                    <span key={fileLabel} className="timeline-jump-rail-preview-meta-item">
                      <Hash />
                      <span className="timeline-jump-rail-preview-file-label">{fileLabel}</span>
                    </span>
                  ))}
                  {jumpRailPreview.fileLabels.length > 2 ? (
                    <span className="timeline-jump-rail-preview-meta-count">
                      +{jumpRailPreview.fileLabels.length - 2}
                    </span>
                  ) : null}
                  {jumpRailPreview.hasCommit ? (
                    <span className="timeline-jump-rail-preview-meta-item">
                      <GitCommitHorizontal />
                      {t('userInputSubmit')}
                    </span>
                  ) : null}
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
      <TimelinePrependAnchor containerRef={containerRef} contentRef={contentRef} prependCommit={prependCommit}>
      <div ref={contentRef} className={`ds-message-timeline-content ds-chat-column-inset ds-chat-content-max-width mx-auto flex w-full min-w-0 flex-col ${compactCards ? 'gap-5' : 'gap-8'} pt-8 ${
        timelineBottomPaddingClass()
      }`}>
        {activeThread?.historyRefId ? <SourceHistoryCard referenceId={activeThread.historyRefId} /> : null}
        {shouldShowTimelineEmptyHero({
          hasContent: Boolean(hasContent) || planBuildSession,
          hasHistoryReference: Boolean(activeThread?.historyRefId),
          activeThreadId,
          route: heroRoute
        }) ? (
          <MessageTimelineEmptyHero
            route={heroRoute}
            ready={runtimeConnection === 'ready'}
            hasWorkspace={Boolean(activeThread?.workspace || workspaceRoot)}
            runtimeError={runtimeError}
            activeClawChannel={activeClawChannel}
            onPickWorkspace={() => void chooseWorkspace()}
            onRetry={onRetryConnection}
            onOpenSettings={onOpenSettings}
            onSelectSuggestion={onSelectSuggestion}
            focusModeEnabled={focusModeEnabled}
          />
        ) : null}

        {activeThread?.forkedFromThreadId ? (
          <ThreadForkBanner parentTitle={forkedFromTitle} />
        ) : null}
        {activeThread?.executionUnit?.kind === 'worker' ? (
          <WorkerControlBanner threadId={activeThread.id} />
        ) : null}
        {hasEarlierTurns ? (
          <div className="flex items-center justify-center">
            <button
              type="button"
              disabled={threadHistoryLoading}
              onClick={() => loadEarlierTurns({ userInitiated: true })}
              className="ds-chip rounded-full px-4 py-2 text-[13px] font-medium text-ds-muted transition hover:text-ds-ink"
            >
              {deriveEarlierTimelineButtonLabel(t, {
                hiddenTurnCount, loadedTurnCount: turns.length, threadTurnCount: activeThread?.turnCount, pageSize: TURN_PAGE_SIZE
              })}
            </button>
          </div>
        ) : null}

        {visibleTurns.map((turn, index) => {
          const absoluteTurnIndex = hiddenTurnCount + index
          const userId = turn.user?.id
          const isActiveTurn = index === activeTurnIndex
          const sourceHistory = isSourceHistoryTurn(turn)
          const turnPending = !sourceHistory && threadHasPendingRuntimeWork(turn.blocks)
          const startedAt = (busy && isActiveTurn) || turnPending
            ? timelineTaskStartedAtMs(turn, turnStartedAtByUserId, isActiveTurn ? liveStartedAtMs : undefined)
            : undefined
          const recordedDuration = userId ? turnDurationByUserId[userId] : undefined
          const durationMs = recordedDuration
          const reasoningFirst = userId ? turnReasoningFirstAtByUserId[userId] : undefined
          const reasoningLast = userId ? turnReasoningLastAtByUserId[userId] : undefined
          const reasoningDurationMs =
            typeof reasoningFirst === 'number' && typeof reasoningLast === 'number'
              ? Math.max(0, reasoningLast - reasoningFirst)
              : undefined
          const turnContributions = messageContributionsForSurface?.(turnTaskSurface(turn))
          const turnMessageActions = turnContributions?.actions ?? extensionMessageActions
          const turnContextMenus = turnContributions?.contextMenus ?? extensionContextMenus
          const turnAttachmentMenus = turnContributions?.attachmentContextMenus ?? extensionAttachmentContextMenus
          const turnResultPreviews = turnContributions?.resultPreviews ?? extensionResultPreviews
          const isLatestTurn = index === visibleTurns.length - 1
          const hasLiveStream = isActiveTurn && !!(liveReasoning.trim() || live.trim())
          const turnIsProcessing = !sourceHistory && timelineTurnIsProcessing({
            busy,
            busyUnconfirmed,
            isLatestTurn,
            isActiveTurn,
            turnPending,
            hasLiveStream,
            turnId: turn.turnId,
            graphPlanningCorrectionTurnId
          })
          const showForkPoint =
            forkPointIndex !== undefined && absoluteTurnIndex === forkPointIndex
          const turnKey = stableTurnKey(turn, absoluteTurnIndex)
          return (
            <div
              key={turnKey}
              ref={(node) => {
                if (node) {
                  turnRefMap.current.set(turnKey, node)
                } else {
                  turnRefMap.current.delete(turnKey)
                }
              }}
              className="scroll-mt-6"
              // Reserve one viewport less the column's pt-8 and pb-10.
              style={isLatestTurn && turn.user && surface !== 'mobile'
                ? { minHeight: 'max(0px, calc(var(--timeline-viewport-height, 0px) - 4.5rem))' }
                : undefined}
              data-turn-id={turn.turnId}
              data-timeline-turn-key={turnKey}
              data-extension-message-context
              onContextMenu={(event) => {
                const attachmentItem = event.target instanceof Element
                  ? event.target.closest<HTMLElement>('[data-extension-attachment-item]')
                  : null
                const attachment = Boolean(attachmentItem) || (event.target instanceof Element &&
                  event.target.closest('[data-extension-attachment-context]') !== null)
                if (
                  sourceHistory || !onExtensionCommand ||
                  (!attachment && !canOpenHostContextMenuForTarget(event.target))
                ) return
                const contributions = attachment
                  ? turnAttachmentMenus
                  : turnContextMenus
                if (contributions.length === 0) return
                event.preventDefault()
                event.stopPropagation()
                setMessageContextMenu({
                  position: { x: event.clientX, y: event.clientY },
                  context: {
                    surface: attachment ? 'attachment' : 'message',
                    taskSurface: turnTaskSurface(turn),
                    threadId: activeThreadId,
                    turnId: turn.user?.turnId ?? null,
                    messageId: turn.user?.id ?? null,
                    attachmentId: attachmentItem?.dataset.extensionAttachmentId || null,
                    mimeType: attachmentItem?.dataset.extensionAttachmentMime || null
                  }
                })
              }}
            >
              {activeThread?.historyRefId && !sourceHistory && (absoluteTurnIndex === 0 || isSourceHistoryTurn(turns[absoluteTurnIndex - 1]!)) ? <SourceHistoryBoundary /> : null}
              {sourceHistory ? <SourceHistoryTurnLabel referenceId={activeThread?.historyRefId} turnId={turn.turnId} /> : null}
              {sourceHistory ? <SourceHistoryTargetPager threadId={activeThreadId} turnId={turn.turnId} /> : null}
              {showForkPoint ? <ThreadForkPoint parentTitle={forkedFromTitle} /> : null}
              <MemoMessageTurn
                turn={turn}
                isProcessing={turnIsProcessing}
                allowMainThreadActions={!sourceHistory}
                liveReasoning={isActiveTurn && !sourceHistory ? liveReasoning : ''}
                live={isActiveTurn && !sourceHistory ? live : ''}
                durationMs={durationMs}
                liveStartedAtMs={startedAt}
                reasoningDurationMs={reasoningDurationMs}
                devPreviewCard={isLatestTurn && !sourceHistory ? devPreviewCard : null}
                planActionsBusy={planActionsBusy}
                graphEnabled={graphEnabled}
                onBuildPlan={sourceHistory ? undefined : onBuildPlan}
                onOpenPlan={sourceHistory ? undefined : onOpenPlan}
                onOpenChanges={onOpenChanges}
                onReviewChanges={onReviewChanges}
                reviewChangesDisabled={reviewChangesDisabled}
                threadId={activeThreadId ?? undefined}
                onPreviewGeneratedDocument={onPreviewGeneratedDocument}
                onOpenGeneratedDocuments={onOpenGeneratedDocuments}
                onOpenChildThread={onOpenChildThread}
                onCancelToolCall={!sourceHistory && activeThreadId ? handleCancelToolCall : undefined}
                onComponentPrototypePrompt={sourceHistory ? undefined : onComponentPrototypePrompt}
                filePreviewWorkspaceRoot={filePreviewWorkspaceRoot}
                viewportRef={containerRef}
                compactCards={compactCards}
                allowRecoveryContinue={!sourceHistory && timelineTurnAllowsRecoveryContinue({
                  busy,
                  busyUnconfirmed,
                  isLatestTurn
                })}
                turnUsage={!sourceHistory && turn.turnId ? turnUsage.byTurnId.get(turn.turnId) : undefined}
                turnUsageStale={turnUsage.stale}
              />
              {sourceHistory ? <SourceHistoryRecordViewer threadId={activeThreadId} blocks={turn.user ? [turn.user, ...turn.blocks] : turn.blocks} referenceId={activeThread?.historyRefId} /> : null}
              {sourceHistory ? <SourceHistoryAttachments blocks={turn.user ? [turn.user, ...turn.blocks] : turn.blocks} referenceId={activeThread?.historyRefId} /> : null}
              {!sourceHistory && !turnIsProcessing && turnMessageActions.length && onExtensionCommand ? (
                <div className="mt-1 flex justify-end">
                  <DeclarativeActionBar
                    contributions={turnMessageActions}
                    context={{
                      surface: 'message',
                      threadId: activeThreadId,
                      turnId: turn.user?.turnId ?? null,
                      messageId: turn.user?.id ?? null
                    }}
                    onCommand={onExtensionCommand}
                    compact
                  />
                </div>
              ) : null}
              {!sourceHistory && !turnIsProcessing && turnResultPreviews.length ? (
                <DeclarativeResultPreviews
                  contributions={turnResultPreviews}
                  sources={resultPreviewSourcesForTurn(turn)}
                  threadId={activeThreadId}
                  turnId={turn.user?.turnId}
                  workspaceRoot={extensionWorkspaceRoot}
                />
              ) : null}
            </div>
          )
        })}

        {activeThreadId && !busy && threadLoadingId !== activeThreadId && !activeThread?.historyRefId ? <RemoteWardrobeDropCard threadId={activeThreadId} /> : null}
        {activeThread?.historyRefId && turns.length > 0 && isSourceHistoryTurn(turns[turns.length - 1]!) ? <SourceHistoryBoundary /> : null}
        {forkPointIndex !== undefined &&
        forkPointIndex === turns.length &&
        hasContent ? (
          <ThreadForkPoint parentTitle={forkedFromTitle} />
        ) : null}

        {hiddenTurnCount === 0 && turns.length > TURN_PAGE_SIZE && !busy ? (
          <div className="flex items-center justify-center">
            <button
              type="button"
              onClick={() => {
                collapseEarlierTurns()
              }}
              className="rounded-full px-3 py-1.5 text-[12.5px] font-medium text-ds-faint transition hover:bg-ds-hover hover:text-ds-ink"
            >
              {t('timelineCollapseEarlierTurns')}
            </button>
          </div>
        ) : null}

        {blocks.length === 0 && (live || liveReasoning) ? (
          <MemoMessageTurn
            turn={{ blocks: [] }}
            isProcessing={busy}
            liveReasoning={liveReasoning}
            live={live}
            devPreviewCard={devPreviewCard}
            filePreviewWorkspaceRoot={filePreviewWorkspaceRoot}
            viewportRef={containerRef}
            onOpenChildThread={onOpenChildThread}
            onCancelToolCall={undefined}
            onComponentPrototypePrompt={onComponentPrototypePrompt}
            threadId={activeThreadId ?? undefined}
            onPreviewGeneratedDocument={onPreviewGeneratedDocument}
            onOpenGeneratedDocuments={onOpenGeneratedDocuments}
            compactCards={compactCards}
            allowRecoveryContinue={!busy && !busyUnconfirmed}
            durationMs={
              busy && typeof liveStartedAtMs === 'number'
                ? Math.max(0, Date.now() - liveStartedAtMs)
                : undefined
            }
            liveStartedAtMs={busy ? liveStartedAtMs : undefined}
            reasoningDurationMs={(() => {
              if (!currentTurnUserId) return undefined
              const first = turnReasoningFirstAtByUserId[currentTurnUserId]
              const last = turnReasoningLastAtByUserId[currentTurnUserId]
              if (typeof first !== 'number' || typeof last !== 'number') return undefined
              return Math.max(0, last - first)
            })()}
          />
        ) : null}
      </div>
      </TimelinePrependAnchor>
      {messageSelectionToolbar && surface !== 'mobile' ? <MessageSelectionToolbar containerRef={containerRef} surface="main" /> : null}
      {onExtensionCommand ? (
        <DeclarativeContextMenuOverlay
          contributions={messageContextMenu?.context &&
            typeof messageContextMenu.context === 'object' &&
            !Array.isArray(messageContextMenu.context) &&
            messageContextMenu.context.surface === 'attachment'
            ? messageContributionsForSurface?.(
                messageContextMenu.context.taskSurface === 'design' ? 'design' : 'code'
              )?.attachmentContextMenus ?? extensionAttachmentContextMenus
            : messageContextMenu?.context && typeof messageContextMenu.context === 'object' &&
                !Array.isArray(messageContextMenu.context)
              ? messageContributionsForSurface?.(
                  messageContextMenu.context.taskSurface === 'design' ? 'design' : 'code'
                )?.contextMenus ?? extensionContextMenus
              : extensionContextMenus}
          commands={extensionCommands}
          context={messageContextMenu?.context ?? null}
          position={messageContextMenu?.position ?? null}
          onCommand={onExtensionCommand}
          onClose={() => setMessageContextMenu(null)}
        />
      ) : null}
      </div>
      {surface === 'mobile' && scrolledFarUp ? (
        <button
          type="button"
          className="kun-mobile-jump-latest"
          onClick={() => {
            resumeFollowing()
            jumpToLatest()
          }}
          aria-label={t('mobileJumpToLatest')}
        >
          <ArrowDown size={20} aria-hidden />
          {unreadBelow ? <span className="kun-mobile-jump-dot" aria-hidden /> : null}
        </button>
      ) : null}
    </div>
    </InjectedMemoryLookupProvider>
    </TimelineFilePreviewWorkspaceProvider>
    </TimelineSurfaceProvider>
  )
}
