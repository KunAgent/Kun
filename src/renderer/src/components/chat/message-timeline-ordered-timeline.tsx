import { GitHubRequestedCards } from './github-tool-card'
import type { ComponentProps, ReactElement, RefObject } from 'react'
import type { ToolBlock } from '../../agent/types'
import type {
  TurnProcessTimelineEntry,
  TurnTimelineEntry
} from './derive-turn-sections'
import { MessageBubble } from './message-timeline-bubbles'
import { WorkMetaRow } from './message-timeline-cards'
import { VirtualProcessTimeline } from './VirtualProcessTimeline'
import { TimelineRuntimeError } from './message-timeline-jump-preview'
import type { OpenChildThreadHandler } from './SubagentCallCard'
import { GmailRequestedCards } from './gmail-tool-card'
import { AgentDispatchGroup } from './AgentDispatchCard'

export type OrderedTurnTimelineProps = {
  entries: readonly TurnTimelineEntry[]
  isProcessing: boolean
  expanded: boolean
  onToggle: () => void
  durationMs?: number
  reasoningDurationMs?: number
  workspaceRoot: string
  viewportRef: RefObject<HTMLDivElement | null>
  allowThreadActions: boolean
  turnUsage?: ComponentProps<typeof MessageBubble>['turnUsage']
  turnUsageStale?: boolean
  allowRecoveryContinue: boolean
  onContinueInterrupted: (code?: string) => void
  onOpenChildThread?: OpenChildThreadHandler
  onCancelToolCall?: (block: ToolBlock) => Promise<boolean>
  forkAction?: { blockId: string; busy: boolean; onFork: () => void }
  rollbackAction?: { blockId: string; busy: boolean; onRollback: () => void }
}

function isProcessEntry(
  entry: TurnProcessTimelineEntry
): entry is Extract<TurnProcessTimelineEntry, { kind: 'process' }> {
  return entry.kind === 'process'
}

/**
 * Only process segments fold. Errors, user inputs and answers remain visible.
 */
export function OrderedTurnTimeline({
  entries,
  isProcessing,
  expanded,
  onToggle,
  durationMs,
  reasoningDurationMs,
  workspaceRoot,
  viewportRef,
  allowThreadActions,
  allowRecoveryContinue,
  turnUsage,
  turnUsageStale,
  onContinueInterrupted,
  onOpenChildThread,
  onCancelToolCall,
  forkAction,
  rollbackAction
}: OrderedTurnTimelineProps): ReactElement {
  const foldableSegmentIds = entries.flatMap((entry) =>
    entry.kind === 'process' && entry.segment.entries.some(isProcessEntry)
      ? [entry.segment.id]
      : []
  )
  const lastFoldableSegmentId = foldableSegmentIds[foldableSegmentIds.length - 1]
  const lastResult = [...entries].reverse().find((entry) => entry.kind === 'runtime_error' || entry.kind === 'answer')
  const reasoningSectionCount = entries.reduce(
    (count, entry) =>
      entry.kind === 'process'
        ? count + entry.segment.entries.filter(
            (item) => isProcessEntry(item) && item.section.kind === 'reasoning'
          ).length
        : count,
    0
  )

  return (
    <>
      {!isProcessing && !lastFoldableSegmentId && typeof durationMs === 'number' && entries.some((entry) => entry.kind === 'runtime_error') ? (
        <WorkMetaRow processing={false} durationMs={durationMs} expanded={false} collapsible={false} onToggle={onToggle} />
      ) : null}
      {entries.map((entry) => {
        if (entry.kind === 'runtime_error') {
          return (
            <TimelineRuntimeError
              key={`error-${entry.block.id}`}
              block={entry.block}
              repeats={entry.repeats}
              onContinue={
                !isProcessing && allowThreadActions && allowRecoveryContinue && entry === lastResult
                  ? () => onContinueInterrupted(entry.block.code)
                  : undefined
              }
            />
          )
        }
        if (entry.kind === 'user') {
          return (
            <MessageBubble
              key={`user-${entry.block.id}`}
              block={entry.block}
              allowThreadActions={allowThreadActions}
            />
          )
        }
        if (entry.kind === 'answer') {
          const fork = forkAction?.blockId === entry.block.id ? forkAction : undefined
          const rollback =
            rollbackAction?.blockId === entry.block.id ? rollbackAction : undefined
          return (
            <MessageBubble
              key={`answer-${entry.block.id}`}
              turnUsage={turnUsage}
              turnUsageStale={turnUsageStale}
              block={entry.block}
              allowThreadActions={allowThreadActions}
              forkAction={fork ? { busy: fork.busy, onFork: fork.onFork } : undefined}
              rollbackAction={
                rollback
                  ? { busy: rollback.busy, onRollback: rollback.onRollback }
                  : undefined
              }
            />
          )
        }

        const { segment } = entry
        const sections = segment.entries.filter(isProcessEntry)
        const showFold = !isProcessing && sections.length > 0
        const showSections = sections.length > 0 && (isProcessing || expanded)

        return (
          <div key={segment.id} className="flex min-w-0 flex-col gap-1">
            {showFold ? (
              <WorkMetaRow
                processing={false}
                durationMs={segment.id === lastFoldableSegmentId ? durationMs : undefined}
                expanded={expanded}
                onToggle={onToggle}
              />
            ) : null}
            {showSections ? (
              <VirtualProcessTimeline
                entries={sections}
                processing={isProcessing}
                showTrajectory={entry === entries.at(-1)}
                reasoningDurationMs={reasoningDurationMs}
                singleReasoningSection={reasoningSectionCount === 1}
                workspaceRoot={workspaceRoot}
                viewportRef={viewportRef}
                onOpenChildThread={onOpenChildThread}
                onCancelToolCall={onCancelToolCall}
                allowThreadActions={allowThreadActions}
              />
            ) : null}
            {!isProcessing && !expanded ? <><GmailRequestedCards blocks={segment.blocks} /><GitHubRequestedCards blocks={segment.blocks} /></> : null}
            {!isProcessing && !expanded
              ? <AgentDispatchGroup blocks={segment.blocks} readOnly={!allowThreadActions} /> : null}
          </div>
        )
      })}
    </>
  )
}
