import { dedupeAcpMediatedChanges } from '../../agent/acp-mediated-changes'
import type { ChatBlock, ToolBlock } from '../../agent/types'
import { dedupeTimelineTextBlocks } from '../../agent/timeline-text-blocks'
import {
  extractDiffFilePath,
  extractUnifiedDiffText,
  formatFilePathForDisplay,
} from '../../lib/diff-stats'
import { isAppSurfaceBlock } from '../../app-surfaces/app-surface-tool-meta'
import { isDesignOpenBlock } from '../../agent/design-open-request'
import { isReportOpenBlock } from '../../agent/report-open-request'
import { isPendingRenderChartTool } from '../../agent/chart-spec-adapter'
import { isPendingPaperReportTool } from '../../agent/paper-list-adapter'
import { isRedundantBridgedFastContextBlock } from './fast-context-card-copy'
import { latestComponentPrototypeBlocks } from './component-prototype-blocks'
import {
  isAppendedUserBlock,
  isProcessBlock,
  splitThink,
  type Turn
} from './message-timeline-turns'
import {
  groupProcessSections,
  type ProcessSection
} from './message-timeline-process-grouping'

export type TurnAssistantBlock = Extract<ChatBlock, { kind: 'assistant' }>
export type TurnRuntimeErrorBlock = Extract<ChatBlock, { kind: 'system' }> & { runtimeError: true }

export type TurnProcessTimelineEntry =
  | { kind: 'process'; section: ProcessSection }
  | { kind: 'runtime_error'; block: TurnRuntimeErrorBlock }

export type TurnUserBlock = Extract<ChatBlock, { kind: 'user' }>

export type TurnProcessSegment = {
  id: string
  blocks: ChatBlock[]
  entries: TurnProcessTimelineEntry[]
}

/**
 * Ordered rendering entries for a turn that contains guided user inputs.
 * Process work is split at every guided message so folding never hides or
 * reorders a user bubble.
 */
export type TurnTimelineEntry =
  | { kind: 'user'; block: TurnUserBlock }
  | { kind: 'process'; segment: TurnProcessSegment }
  | { kind: 'answer'; block: TurnAssistantBlock }

export type TurnSections = {
  processBlocks: ChatBlock[]
  /** Active-turn process blocks plus runtime errors in their original order. */
  processTimelineBlocks: ChatBlock[]
  assistantContentBlocks: TurnAssistantBlock[]
  runtimeErrorBlocks: TurnRuntimeErrorBlock[]
  runtimeErrorsBeforeFinalContent: TurnRuntimeErrorBlock[]
  runtimeErrorsAfterFinalContent: TurnRuntimeErrorBlock[]
  chartBlocks: Extract<ChatBlock, { kind: 'chart' }>[]
  pendingChartBlocks: ToolBlock[]
  paperListBlocks: Extract<ChatBlock, { kind: 'paper-list' }>[]
  pendingPaperListBlocks: ToolBlock[]
  componentPrototypeBlocks: ToolBlock[]
  designOpenBlocks: ToolBlock[]
  reportOpenBlocks: ToolBlock[]
  diagramPrototypeBlocks: ToolBlock[]
  conversationVisualizationBlocks: ToolBlock[]
  /** Gen UI widgets and MCP App pages, rendered after the conclusion. */
  appSurfaceBlocks: ToolBlock[]
  generatedFileBlocks: ToolBlock[]
  turnFileChanges: ToolBlock[]
  /** Guided inputs appended inside the turn, in timeline order. */
  appendedUserBlocks: TurnUserBlock[]
  /**
   * Ordered user/process/answer entries. Empty unless the turn contains guided
   * inputs; every other turn keeps rendering through the existing fields.
   */
  timelineEntries: TurnTimelineEntry[]
}

type ResolvedFileChangeBlock = ToolBlock & {
  detail: string
  filePath: string
}

type DeriveTurnSectionsInput = {
  turn: Turn
  isProcessing: boolean
  /** Current reasoning stream, appended to the active chronological timeline. */
  liveProcessText: string
  /** Current assistant stream, appended to the active chronological timeline. */
  liveContent: string
  workspaceRoot: string
}

function fileChangeGroupKey(filePath: string): string {
  return filePath.trim().replace(/\\/g, '/').replace(/\/+$/, '')
}

function mergeFileChangeBlocks(changes: ResolvedFileChangeBlock[]): ToolBlock[] {
  const merged: ResolvedFileChangeBlock[] = []
  const indexByPath = new Map<string, number>()

  for (const change of changes) {
    const key = fileChangeGroupKey(change.filePath)
    const existingIndex = indexByPath.get(key)
    if (existingIndex === undefined) {
      indexByPath.set(key, merged.length)
      merged.push(change)
      continue
    }

    const existing = merged[existingIndex]
    merged[existingIndex] = {
      ...existing,
      detail: [existing.detail, change.detail].filter(Boolean).join('\n\n')
    }
  }

  return merged
}

function metaArrayLength(meta: Record<string, unknown> | undefined, key: string): number {
  const value = meta?.[key]
  return Array.isArray(value) ? value.length : 0
}

function hasGeneratedFiles(block: ToolBlock): boolean {
  return (
    block.status === 'success' &&
    (metaArrayLength(block.meta, 'attachments') > 0 || metaArrayLength(block.meta, 'generatedFiles') > 0)
  )
}

/**
 * Returns the last persisted assistant block with visible non-thinking text.
 * After settlement this one block remains outside the folded process as the
 * final answer. Every earlier assistant update stays in chronological work.
 */
function findLastAssistantContentIndex(blocks: ChatBlock[]): number {
  for (let index = blocks.length - 1; index >= 0; index -= 1) {
    const block = blocks[index]
    if (block.kind === 'assistant' && splitThink(block.text).content.trim()) {
      return index
    }
  }
  return -1
}

/**
 * Preserve a live turn's chronological position around durable runtime errors
 * while retaining the existing grouping for uninterrupted process runs.
 */
export function groupTurnProcessTimeline(
  blocks: ChatBlock[]
): TurnProcessTimelineEntry[] {
  const entries: TurnProcessTimelineEntry[] = []
  let pendingProcessBlocks: ChatBlock[] = []

  const flushProcessBlocks = (): void => {
    if (pendingProcessBlocks.length === 0) return
    entries.push(...groupProcessSections(pendingProcessBlocks).map((section) => ({
      kind: 'process' as const,
      section
    })))
    pendingProcessBlocks = []
  }

  for (const block of blocks) {
    if (block.kind === 'system' && block.runtimeError === true) {
      flushProcessBlocks()
      entries.push({ kind: 'runtime_error', block: block as TurnRuntimeErrorBlock })
    } else {
      pendingProcessBlocks.push(block)
    }
  }
  flushProcessBlocks()
  return entries
}

/**
 * Pure derivation of a turn's three view slices:
 *  - `processBlocks`: chronological assistant/reasoning/tool/compaction/
 *    approval trace. It contains the whole active stream while processing and
 *    all intermediate output after the turn settles.
 *  - `assistantContentBlocks`: the single final assistant text shown outside
 *    the folded process after settlement.
 *  - `turnFileChanges`: successful file_change tool blocks whose detail
 *    is a unified diff, with paths normalised for display.
 *
 * Pulled out of `MessageTurn` so the derivation is testable in isolation
 * and the component body stays focused on rendering.
 */
export function deriveTurnSections({
  turn,
  isProcessing,
  liveProcessText,
  liveContent,
  workspaceRoot
}: DeriveTurnSectionsInput): TurnSections {
  const timelineBlocks = dedupeAcpMediatedChanges(dedupeTimelineTextBlocks(turn.blocks))
  const processBlocks: ChatBlock[] = []
  const processTimelineBlocks: ChatBlock[] = []
  const assistantContentBlocks: TurnAssistantBlock[] = []
  const runtimeErrorBlocks: TurnRuntimeErrorBlock[] = []
  const runtimeErrorsBeforeFinalContent: TurnRuntimeErrorBlock[] = []
  const runtimeErrorsAfterFinalContent: TurnRuntimeErrorBlock[] = []
  const finalAssistantContentIndex = isProcessing
    ? -1
    : findLastAssistantContentIndex(timelineBlocks)
  const appendedUserBlocks: TurnUserBlock[] = []
  for (const block of timelineBlocks) {
    if (isAppendedUserBlock(block)) appendedUserBlocks.push(block)
  }
  // Guided inputs switch the turn to an ordered timeline: process work folds
  // per user-message boundary and the final answer keeps its chronological
  // place instead of being hoisted above the guided bubble.
  const orderedTimeline = appendedUserBlocks.length > 0
  const answerOutsideTimelineIndex = orderedTimeline ? -1 : finalAssistantContentIndex
  const answerTimelineEntryIndex = orderedTimeline ? finalAssistantContentIndex : -1
  const timelineEntries: TurnTimelineEntry[] = []
  let pendingSegmentBlocks: ChatBlock[] = []
  const flushProcessSegment = (): void => {
    if (!orderedTimeline || pendingSegmentBlocks.length === 0) return
    const segmentBlocks = pendingSegmentBlocks
    pendingSegmentBlocks = []
    timelineEntries.push({
      kind: 'process',
      segment: {
        id: `process-${segmentBlocks[0]!.id}`,
        blocks: segmentBlocks,
        entries: groupTurnProcessTimeline(segmentBlocks)
      }
    })
  }

  for (const [index, block] of timelineBlocks.entries()) {
    if (orderedTimeline && isAppendedUserBlock(block)) {
      flushProcessSegment()
      timelineEntries.push({ kind: 'user', block })
      continue
    }
    if (index === answerTimelineEntryIndex && block.kind === 'assistant') {
      flushProcessSegment()
      timelineEntries.push({ kind: 'answer', block: { ...block, text: splitThink(block.text).content } })
      continue
    }
    if (block.kind === 'system' && block.runtimeError === true) {
      const runtimeErrorBlock = block as TurnRuntimeErrorBlock
      runtimeErrorBlocks.push(runtimeErrorBlock)
      if (isProcessing) {
        processTimelineBlocks.push(runtimeErrorBlock)
      } else if (finalAssistantContentIndex >= 0 && index < finalAssistantContentIndex) {
        runtimeErrorsBeforeFinalContent.push(runtimeErrorBlock)
      } else {
        runtimeErrorsAfterFinalContent.push(runtimeErrorBlock)
      }
      if (orderedTimeline) pendingSegmentBlocks.push(runtimeErrorBlock)
      continue
    }
    if (block.kind === 'assistant') {
      const split = splitThink(block.text)
      if (split.think) {
        const reasoningBlock: ChatBlock = {
          kind: 'reasoning',
          id: `${block.id}-think`,
          turnId: block.turnId,
          createdAt: block.createdAt,
          text: split.think,
          ...(block.renderMode ? { renderMode: block.renderMode } : {})
        }
        processBlocks.push(reasoningBlock)
        processTimelineBlocks.push(reasoningBlock)
        if (orderedTimeline) pendingSegmentBlocks.push(reasoningBlock)
      }
      if (split.content.trim()) {
        const contentBlock: TurnAssistantBlock = { ...block, text: split.content }
        if (index === answerOutsideTimelineIndex) {
          assistantContentBlocks.push(contentBlock)
        } else {
          processBlocks.push(contentBlock)
          processTimelineBlocks.push(contentBlock)
          if (orderedTimeline) pendingSegmentBlocks.push(contentBlock)
        }
      }
      continue
    }
    if (isPendingRenderChartTool(block)) continue
    if (isPendingPaperReportTool(block)) continue
    // The design card is the only view of a design_open call; its arguments carry whole screens of HTML.
    if (isDesignOpenBlock(block)) continue
    // The report card renders the whole report; its arguments carry the data.
    if (isReportOpenBlock(block)) continue
    // Suppress duplicate completed raw MCP/ACP/Pi wrapper rows when `/mcp/kun` recorded the canonical fast_context result.
    if (isRedundantBridgedFastContextBlock(block, timelineBlocks)) continue
    if (isProcessBlock(block)) {
      processBlocks.push(block)
      processTimelineBlocks.push(block)
      if (orderedTimeline) pendingSegmentBlocks.push(block)
    }
  }

  // Live values represent the current tail after all persisted blocks. Keeping
  // them in this same projection makes text, thought, and tool work read as one
  // downward timeline instead of splitting assistant output into another lane.
  if (isProcessing && liveProcessText.trim()) {
    const liveReasoningBlock: ChatBlock = {
      kind: 'reasoning',
      id: 'live-reasoning',
      text: liveProcessText
    }
    processBlocks.push(liveReasoningBlock)
    processTimelineBlocks.push(liveReasoningBlock)
    if (orderedTimeline) pendingSegmentBlocks.push(liveReasoningBlock)
  }
  if (isProcessing && liveContent.trim()) {
    const liveAssistantBlock: ChatBlock = {
      kind: 'assistant',
      id: 'live-assistant',
      text: liveContent
    }
    processBlocks.push(liveAssistantBlock)
    processTimelineBlocks.push(liveAssistantBlock)
    if (orderedTimeline) pendingSegmentBlocks.push(liveAssistantBlock)
  }
  flushProcessSegment()

  const turnFileChanges: ToolBlock[] = isProcessing
    ? []
    : mergeFileChangeBlocks(turn.blocks.flatMap((block): ResolvedFileChangeBlock[] => {
        if (
          !(block.kind === 'tool' && block.toolKind === 'file_change' && block.status === 'success')
        ) {
          return []
        }

        const detailText = extractUnifiedDiffText(block.detail)
        if (!detailText) return []

        const resolvedFilePath = formatFilePathForDisplay(
          extractDiffFilePath(detailText, block.filePath),
          workspaceRoot
        )
        if (!resolvedFilePath) return []

        return [{ ...block, detail: detailText, filePath: resolvedFilePath }]
      }))

  const generatedFileBlocks: ToolBlock[] = turn.blocks.filter(
    (block): block is ToolBlock => block.kind === 'tool' && hasGeneratedFiles(block)
  )

  const componentPrototypeBlocks: ToolBlock[] = latestComponentPrototypeBlocks(
    turn.blocks.filter((block): block is ToolBlock => (
      block.kind === 'tool' &&
      block.meta?.toolName === 'design_component' &&
      Boolean(block.meta.componentPrototype)
    ))
  )
  const designOpenBlocks: ToolBlock[] = turn.blocks.filter(isDesignOpenBlock)
  const reportOpenBlocks: ToolBlock[] = turn.blocks.filter(isReportOpenBlock)
  const diagramPrototypeBlocks: ToolBlock[] = turn.blocks.filter((block): block is ToolBlock => (
    block.kind === 'tool' &&
    block.meta?.toolName === 'show_diagram' &&
    Boolean(block.meta.diagramPrototype)
  ))
  const conversationVisualizationBlocks: ToolBlock[] = turn.blocks.filter((block): block is ToolBlock => (
    block.kind === 'tool' &&
    block.meta?.toolName === 'show_visualization' &&
    Boolean(block.meta.conversationVisualization)
  ))

  const appSurfaceBlocks: ToolBlock[] = turn.blocks.filter((block): block is ToolBlock => (
    block.kind === 'tool' && isAppSurfaceBlock(block)
  ))

  const chartBlocks = turn.blocks.filter((block): block is Extract<ChatBlock, { kind: 'chart' }> => block.kind === 'chart')
  const pendingChartBlocks = turn.blocks.filter((block): block is ToolBlock => isPendingRenderChartTool(block))
  const paperListBlocks = turn.blocks.filter((block): block is Extract<ChatBlock, { kind: 'paper-list' }> => block.kind === 'paper-list')
  const pendingPaperListBlocks = turn.blocks.filter((block): block is ToolBlock => isPendingPaperReportTool(block))

  return {
    processBlocks,
    processTimelineBlocks,
    assistantContentBlocks,
    runtimeErrorBlocks,
    runtimeErrorsBeforeFinalContent,
    runtimeErrorsAfterFinalContent,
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
    appendedUserBlocks,
    timelineEntries
  }
}
