import { formatFilePathForDisplay } from '../../lib/diff-stats'
import type { MouseEvent as ReactMouseEvent, ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import type { LucideIcon } from 'lucide-react'
import {
  ArrowRightLeft,
  BookOpen,
  Brain,
  MessageSquareQuote,
  Minimize2,
  Users,
  Wrench
} from 'lucide-react'
import {
  KubaiBellRing as BellRing,
  KubaiBot as Bot,
  KubaiFolderOpen as FolderOpen,
  KubaiListTodo as ListTodo,
  KubaiSearch as Search,
  KubaiSparkles as Sparkles,
  KubaiSquarePen as PencilLine,
  KubaiTerminal as Terminal
} from '../icons/kubai-main-icons'
import type { ChatBlock, ToolBlock } from '../../agent/types'
import { readToolPresentation } from '../../agent/tool-presentation'
import { GmailGlyph } from '../rooms/gmail-brand'
import { openWorkspacePathInEditor } from '../../lib/open-workspace-path'
import { previewWorkspaceFile } from '../../lib/workspace-file-preview'
import { isExternalLocalImagePreviewPath } from '../../lib/workspace-text-preview'
import {
  isBackgroundShellNoticeBlock,
  isBackgroundSubagentNoticeBlock,
  isWorkerUpdateNoticeBlock
} from './message-timeline-turns'
import { isFastContextToolBlock } from './fast-context-card-copy'
import { formatDuration, isBackgroundShellCommandBlock } from './message-timeline-tools'
import {
  processSectionHasActiveWork,
  type ProcessSection
} from './message-timeline-process-grouping'
import {
  describeProcessBlock,
  toolFilePath,
  toolNameForBlock
} from './message-timeline-process-detail'
import { readChildMeta } from './subagent-call-card-support'
import { xGrokActionKey } from './message-timeline-tool-action'

export function ProcessGlyph({
  Icon,
  className = 'mt-0.5'
}: {
  Icon: LucideIcon
  className?: string
}): ReactElement {
  return <Icon className={`${className} h-3.5 w-3.5 shrink-0 opacity-75`} strokeWidth={1.9} />
}

export function describeProcessSection(
  section: ProcessSection,
  t: (key: string, opts?: Record<string, unknown>) => string,
  opts: {
    processing: boolean
    reasoningDurationMs?: number
    singleReasoningSection: boolean
  }
): string {
  if (section.kind === 'reasoning') {
    if (opts.processing && processSectionHasActiveWork(section, true)) {
      return t('thinkingLabel')
    }
    if (
      opts.singleReasoningSection &&
      typeof opts.reasoningDurationMs === 'number' &&
      opts.reasoningDurationMs >= 1000
    ) {
      return t('thoughtFor', { duration: formatDuration(opts.reasoningDurationMs) })
    }
    return section.blocks.length > 1
      ? t('thoughtSteps', { count: section.blocks.length })
      : t('thinkingLabel')
  }

  if (section.kind === 'output') {
    return t('processTextLabel')
  }

  // The turn's bottom status row owns the live phase; the header only recaps.
  if (opts.processing && processSectionHasActiveWork(section, true)) {
    return summarizeProcessWork(section.blocks, t) || t('processSteps', { count: section.blocks.length })
  }

  if (section.blocks.length === 1) {
    return describeProcessBlock(section.blocks[0], t)
  }

  return summarizeProcessWork(section.blocks, t) || t('processSteps', { count: section.blocks.length })
}

type TranslateSummary = (key: string, opts?: Record<string, unknown>) => string

export type TurnWorkSummary = {
  activity: string
  outcomes: string[]
}

/** Section headers do not truncate. Always put step outcomes first there, too. */
export function summarizeProcessWork(blocks: ChatBlock[], t: TranslateSummary): string {
  const { activity, outcomes } = turnWorkSummary(blocks, t)
  return [...outcomes, activity].filter(Boolean).join(' · ')
}

/** Keep the outcome of individual calls separate from both activity and the final turn state. */
export function turnWorkSummary(blocks: ChatBlock[], t: TranslateSummary): TurnWorkSummary {
  // A single native lookup has its own source and outcome labels in Rooms.
  // Never derive them from a raw title, query or result.
  const tools = blocks.filter((block): block is ToolBlock => block.kind === 'tool')
  if (tools.length === 1) {
    const [tool] = tools
    const key = xGrokActionKey(tool)
    if (key) {
      const activity = t(key)
      if (tool.meta?.toolCallSuppressed) return { activity, outcomes: [t('toolStateNotRun')] }
      const state = readToolPresentation(tool).state
      if (state === 'failed') return { activity, outcomes: [t('toolStateFailed')] }
      if (state === 'canceled') return { activity, outcomes: [t('toolStateCanceled')] }
      if (state === 'completed') return { activity, outcomes: [] }
    }
  }

  const readFiles = new Set<string>()
  let searchCount = 0
  const xActions = new Map<string, number>()
  let notRunCount = 0
  const editedFiles = new Set<string>()
  const fetchedPages = new Set<string>()
  let commandCount = 0
  let backgroundCommandCount = 0
  let toolCount = 0
  let approvalCount = 0
  let failedCount = 0
  let canceledCount = 0
  let recoveredCount = 0

  for (const block of blocks) {
    if (block.kind === 'approval' || block.kind === 'approval_review') {
      approvalCount += 1
      continue
    }
    if (block.kind !== 'tool') continue
    if (block.meta?.toolCallSuppressed) {
      notRunCount += 1
      continue
    }
    const presentation = readToolPresentation(block)
    // A later success with the same tool name is not evidence of a retry.
    if (presentation.state === 'completed' && block.meta?.child) {
      const child = readChildMeta(block)
      if (child.childStatus === 'completed' && (child.proactiveRetry?.count ?? 0) > 0) recoveredCount += 1
    }
    if (presentation.state === 'failed') failedCount += 1
    if (presentation.state === 'canceled') canceledCount += 1
    if (isFastContextToolBlock(block)) {
      searchCount += 1
      continue
    }
    const xAction = xGrokActionKey(block)
    if (xAction) {
      // Live work already has a phase label. Only recap settled lookups.
      if (presentation.state !== 'running' && presentation.state !== 'pending') {
        xActions.set(xAction, (xActions.get(xAction) ?? 0) + 1)
      }
      continue
    }
    const paths = [...new Set([
      presentation.filePath ?? toolFilePath(block),
      ...(presentation.locations ?? []).map((location) => location.path),
      ...(presentation.diffs ?? []).map((diff) => diff.path)
    ].filter((path): path is string => Boolean(path?.trim())).map((path) => path.trim().replace(/\\/g, '/')))]
    // An unknown path represents one operation; do not collapse every unknown
    // file into a single entry or invent a path from the tool's display title.
    const fileKeys = paths.length ? paths : [`unknown:${block.id}`]
    if (block.toolKind === 'file_change' || ['edit', 'write', 'delete', 'move'].includes(presentation.kind)) {
      fileKeys.forEach((path) => editedFiles.add(path))
    } else if (block.toolKind === 'command_execution' || presentation.kind === 'shell' || presentation.kind === 'execute') {
      // The live phase already describes the current command. The past-tense
      // recap must not count it, or calls still waiting for dispatch, as run.
      if (presentation.state === 'running' || presentation.state === 'pending') continue
      if (isBackgroundShellCommandBlock(block)) {
        backgroundCommandCount += 1
      } else {
        commandCount += 1
      }
    } else if (presentation.kind === 'read' || isReadToolBlock(block)) {
      fileKeys.forEach((path) => readFiles.add(path))
    } else if (presentation.kind === 'search' || isSearchToolBlock(block)) {
      searchCount += 1
    } else if (presentation.kind === 'fetch') {
      fetchedPages.add(presentation.url || `unknown:${block.id}`)
    } else {
      toolCount += 1
    }
  }

  const readCount = readFiles.size
  const fileCount = editedFiles.size
  const parts: string[] = []
  for (const [key, count] of xActions) parts.push(count === 1 ? t(key) : `${t(key)} × ${count}`)
  if (readCount > 0) {
    parts.push(readCount === 1 ? t('groupReadFile') : t('groupReadFiles', { count: readCount }))
  }
  if (searchCount > 0) {
    parts.push(searchCount === 1 ? t('groupSearchedOnce') : t('groupSearched', { count: searchCount }))
  }
  if (fileCount > 0) {
    parts.push(
      fileCount === 1 ? t('groupEditedFile') : t('groupEditedFiles', { count: fileCount })
    )
  }
  if (backgroundCommandCount > 0) {
    parts.push(
      backgroundCommandCount === 1
        ? t('groupRanBackgroundCommand')
        : t('groupRanBackgroundCommands', { count: backgroundCommandCount })
    )
  }
  if (commandCount > 0) {
    parts.push(
      commandCount === 1
        ? t('groupRanCommand')
        : t('groupRanCommands', { count: commandCount })
    )
  }
  if (toolCount > 0) {
    parts.push(toolCount === 1 ? t('groupUsedTool') : t('groupUsedTools', { count: toolCount }))
  }
  if (fetchedPages.size > 0) parts.push(t('toolSummaryFetched', { count: fetchedPages.size }))
  if (approvalCount > 0) {
    parts.push(
      approvalCount === 1 ? t('groupApproval') : t('groupApprovals', { count: approvalCount })
    )
  }

  const outcomes: string[] = []
  if (failedCount) outcomes.push(t('toolSummaryFailed', { count: failedCount }))
  if (canceledCount) outcomes.push(t('toolSummaryCanceled', { count: canceledCount }))
  if (notRunCount) outcomes.push(t('toolSummaryNotRun', { count: notRunCount }))
  if (recoveredCount) outcomes.push(t('toolSummaryRecovered', { count: recoveredCount }))
  return { activity: parts.join(' · '), outcomes }
}

export function isReadToolBlock(block: ToolBlock): boolean {
  const toolName = toolNameForBlock(block)
  return toolName === 'read' || toolName === 'read_file'
}

export function isSearchToolBlock(block: ToolBlock): boolean {
  const toolName = toolNameForBlock(block)
  return (
    toolName === 'grep' ||
    toolName === 'grep_files' ||
    toolName === 'search' ||
    toolName === 'search_files' ||
    toolName === 'find'
  )
}

export function processSectionIcon(section: ProcessSection): LucideIcon | null {
  if (section.kind === 'reasoning') return Brain
  if (section.kind === 'output') return MessageSquareQuote

  const toolIcons = section.blocks
    .map(processBlockIcon)
    .filter((icon): icon is LucideIcon => icon !== null)
  if (toolIcons.length === 0) return null
  const [first] = toolIcons
  return toolIcons.every((icon) => icon === first) ? first : Wrench
}

export function processBlockIcon(block: ChatBlock): LucideIcon | null {
  if (block.kind === 'reasoning') return Brain
  if (block.kind === 'assistant') return MessageSquareQuote
  if (block.kind === 'compaction') return Minimize2
  if (block.kind === 'handoff') return ArrowRightLeft
  if (block.kind === 'approval') return Wrench
  if (block.kind === 'approval_review') return Bot
  if (block.kind === 'user_input') return MessageSquareQuote
  if (isBackgroundShellNoticeBlock(block)) return BellRing
  if (isBackgroundSubagentNoticeBlock(block)) return Sparkles
  if (isWorkerUpdateNoticeBlock(block)) return Users
  if (block.kind !== 'tool') return null
  return toolBlockIcon(block)
}

export function toolBlockIcon(block: ToolBlock): LucideIcon {
  if (xGrokActionKey(block)) return Search
  const toolName = toolNameForBlock(block)
  switch (toolName) {
    case 'bash':
    case 'shell':
    case 'terminal':
    case 'run_command':
    case 'exec':
      return Terminal
    case 'read':
    case 'read_file':
      return BookOpen
    case 'write':
    case 'write_file':
    case 'edit':
    case 'edit_file':
    case 'apply_patch':
    case 'create_file':
      return PencilLine
    case 'grep':
    case 'grep_files':
    case 'search':
    case 'search_files':
    case 'find':
      return Search
    case 'ls':
    case 'list':
    case 'list_dir':
      return FolderOpen
    case 'create_plan':
    case 'update_plan':
      return ListTodo
    case 'gmail_connect':
    case 'gmail_search':
    case 'gmail_read':
    case 'gmail_send':
      return GmailGlyph
    default:
      break
  }

  if (block.toolKind === 'command_execution') return Terminal
  if (block.toolKind === 'file_change') return PencilLine
  return Wrench
}

export function ProcessFileReference({
  path,
  workspaceRoot,
  children
}: {
  path: string
  workspaceRoot: string
  children: string
}): ReactElement {
  const { t } = useTranslation('common')

  const stopRowToggle = (event: ReactMouseEvent<HTMLElement>): void => {
    event.stopPropagation()
  }

  const preview = (event: ReactMouseEvent<HTMLButtonElement>): void => {
    event.preventDefault()
    event.stopPropagation()
    previewWorkspaceFile({ path, workspaceRoot })
  }

  const openInEditor = (event: ReactMouseEvent<HTMLButtonElement>): void => {
    event.preventDefault()
    event.stopPropagation()
    const editorWorkspaceRoot = isExternalLocalImagePreviewPath(path, workspaceRoot)
      ? undefined
      : workspaceRoot
    void openWorkspacePathInEditor({ path }, editorWorkspaceRoot).then((result) => {
      if (!result.ok) {
        void window.kunGui?.logError?.('editor-open', 'Failed to open process file reference', {
          message: result.message,
          target: { path, workspaceRoot }
        })?.catch(() => undefined)
      }
    })
  }

  return (
    <button
      type="button"
      className="ds-process-file-reference"
      title={t('processFileReferenceHint')}
      onClick={preview}
      onDoubleClick={openInEditor}
      onMouseDown={stopRowToggle}
    >
      {children}
    </button>
  )
}

export function ProcessSummaryText({
  block,
  summary,
  workspaceRoot
}: {
  block: ChatBlock
  summary: string
  workspaceRoot: string
}): ReactElement {
  if (block.kind !== 'tool') return <>{summary}</>
  const path = toolFilePath(block)
  if (!path) return <>{summary}</>
  const index = summary.indexOf(path)
  if (index < 0) return <>{summary}</>
  const before = summary.slice(0, index)
  const after = summary.slice(index + path.length)
  return (
    <>
      {before}
      <ProcessFileReference path={path} workspaceRoot={workspaceRoot}>{block.meta?.acpKind ? (formatFilePathForDisplay(path, workspaceRoot) ?? path) : path}</ProcessFileReference>
      {after}
    </>
  )
}
