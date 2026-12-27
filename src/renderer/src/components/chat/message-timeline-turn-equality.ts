import { sameTurnContent } from './message-timeline-turns'
import type { ConversationTurnProps } from './message-timeline-conversation-turn'

/**
 * Memo boundary for one timeline turn. A turn only re-renders when its own
 * content changes, or when one of the plan/change action identities changes:
 * the workbench keeps those four stable so streamed tokens and keystrokes do not
 * reach the historical timeline.
 */
export function sameConversationTurnProps(
  prev: ConversationTurnProps,
  next: ConversationTurnProps
): boolean {
  return (
    sameTurnContent(prev.turn, next.turn) &&
    prev.isProcessing === next.isProcessing &&
    prev.isLatestTurn === next.isLatestTurn &&
    prev.liveReasoning === next.liveReasoning &&
    prev.live === next.live &&
    prev.durationMs === next.durationMs &&
    prev.liveStartedAtMs === next.liveStartedAtMs &&
    prev.reasoningDurationMs === next.reasoningDurationMs &&
    prev.devPreviewCard === next.devPreviewCard &&
    prev.planActionsBusy === next.planActionsBusy &&
    prev.graphEnabled === next.graphEnabled &&
    prev.onBuildPlan === next.onBuildPlan &&
    prev.onOpenPlan === next.onOpenPlan &&
    prev.onOpenChanges === next.onOpenChanges &&
    prev.onReviewChanges === next.onReviewChanges &&
    prev.reviewChangesDisabled === next.reviewChangesDisabled &&
    prev.threadId === next.threadId &&
    prev.onPreviewGeneratedDocument === next.onPreviewGeneratedDocument &&
    prev.onOpenGeneratedDocuments === next.onOpenGeneratedDocuments &&
    prev.onOpenChildThread === next.onOpenChildThread &&
    prev.onCancelToolCall === next.onCancelToolCall &&
    prev.onComponentPrototypePrompt === next.onComponentPrototypePrompt &&
    prev.filePreviewWorkspaceRoot === next.filePreviewWorkspaceRoot &&
    prev.compactCards === next.compactCards &&
    prev.allowMainThreadActions === next.allowMainThreadActions &&
    prev.allowRecoveryContinue === next.allowRecoveryContinue &&
    prev.turnUsage === next.turnUsage &&
    prev.turnUsageStale === next.turnUsageStale &&
    prev.viewportRef === next.viewportRef
  )
}
