import { useContext } from 'react'
import { UltraTurn } from './UltraRunStatus'
import { inlineAgentSection } from './inline-agent-section'
import { GitHubRequestedCards } from './github-tool-card'
import type { ComponentProps, ReactElement, RefObject } from 'react'
import type { ToolBlock } from '../../agent/types'
import { useTranslation } from 'react-i18next'
import { turnWorkSummary } from './message-timeline-process-summary'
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
  answerContent?: ReactElement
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
  answerContent,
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
  const { t } = useTranslation('common')
  const inline = useContext(UltraTurn)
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
        if (entry.kind === 'user' || entry.kind === 'user_input') {
          return (
            <MessageBubble
              key={`${entry.kind}-${entry.block.id}`}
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
              answerContent={entry === lastResult ? answerContent : undefined}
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
        const visible = isProcessing || expanded ? sections : inline ? sections.filter(item => inlineAgentSection(item.section)) : []

        return (
          <div key={segment.id} className="ds-process-segment flex min-w-0 flex-col gap-1">
            {showFold ? (
              <WorkMetaRow
                summary={turnWorkSummary(segment.blocks, t)}
                processing={false}
                durationMs={segment.id === lastFoldableSegmentId ? durationMs : undefined}
                expanded={expanded}
                onToggle={onToggle}
              />
            ) : null}
            {visible.length > 0 ? (
              <div className={isProcessing || !expanded ? 'contents' : 'ds-work-steps'}>
              <VirtualProcessTimeline
                entries={visible}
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
              </div>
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
