import { acpToolPresentation, type AcpToolEvidence } from './acp-tool-presentation.js'
/**
 * ACP tool_call / tool_call_update → Kun item drafts.
 * Pure functions so every mapping is unit-testable without a process; the
 * event mapper owns the per-turn state machine that calls these.
 */
import type { TurnItem } from '../../contracts/items.js'
import {
  makeToolCallItem,
  makeToolResultItem
} from '../../domain/item.js'
import type {
  ToolCall,
  ToolCallContent,
  ToolCallUpdate
} from './acp-schema.js'

/** rawInput is opaque agent data — persist at most 16 KiB serialized. */
const MAX_RAW_INPUT_CHARS = 16 * 1024
/** Canonical tool_result.output stays compact; richer display evidence lives in meta.toolPresentation. */
const MAX_TOOL_RESULT_OUTPUT_CHARS = 16 * 1024

export type AcpToolKindString = ToolCall['kind']

/** edit/delete/move → file_change; execute → command_execution. */
export function toolItemKind(
  kind: AcpToolKindString
): 'tool_call' | 'command_execution' | 'file_change' {
  switch (kind) {
    case 'edit':
    case 'delete':
    case 'move':
      return 'file_change'
    case 'execute':
      return 'command_execution'
    default:
      return 'tool_call'
  }
}

export function acpToolName(kind: AcpToolKindString): string {
  return `acp:${kind ?? 'other'}`
}

export function truncateRawInput(rawInput: unknown): unknown {
  if (rawInput === undefined) return undefined
  try {
    const serialized = JSON.stringify(rawInput)
    if (serialized.length <= MAX_RAW_INPUT_CHARS) return rawInput
    return {
      _truncated: true,
      bytes: serialized.length,
      preview: serialized.slice(0, MAX_RAW_INPUT_CHARS)
    }
  } catch {
    return undefined
  }
}

export type AcpToolCallWire = ToolCall | ToolCallUpdate

function wireFields(call: AcpToolCallWire) {
  return {
    toolCallId: call.toolCallId,
    title: 'title' in call ? call.title ?? undefined : undefined,
    kind: call.kind ?? undefined,
    status: call.status ?? undefined,
    content: call.content ?? undefined,
    locations: call.locations ?? undefined,
    rawInput: 'rawInput' in call ? call.rawInput : undefined,
    rawOutput: call.rawOutput ?? undefined
  }
}

/** First-seen `tool_call` or placeholder for an out-of-order update. */
export function toKunToolCallItem(input: {
  call: AcpToolCallWire
  evidence?: AcpToolEvidence
  itemId: string
  threadId: string
  turnId: string
}): TurnItem {
  const call = wireFields(input.call)
  const rawPresentation = acpToolPresentation(input.call, input.evidence)
  // Terminal ACP tool calls emit a paired tool_result with full output/diffs.
  // Keep call identity/paths on the tool_call item without duplicating heavy result blobs.
  const presentation = call.status === 'completed' || call.status === 'failed'
    ? stripTerminalCallResultEvidence(rawPresentation)
    : rawPresentation
  return makeToolCallItem({
    id: input.itemId,
    turnId: input.turnId,
    threadId: input.threadId,
    callId: call.toolCallId,
    toolName: acpToolName(call.kind),
    toolKind: toolItemKind(call.kind),
    meta: { toolPresentation: presentation },
    arguments: {
      ...(call.title ? { title: call.title } : {}),
      ...(call.kind ? { kind: call.kind } : {}),
      ...(call.locations?.length ? { locations: call.locations } : {}),
      ...(call.rawInput !== undefined
        ? { rawInput: truncateRawInput(call.rawInput) }
        : {})
    },
    status:
      call.status === 'completed' || call.status === 'failed'
        ? call.status
        : call.status === 'in_progress'
          ? 'running'
          : 'pending'
  })
}

function stripTerminalCallResultEvidence<T extends Record<string, unknown>>(presentation: T): T {
  const {
    diffs: _diffs,
    fileContent: _fileContent,
    terminals: _terminals,
    output: _output,
    text: _text,
    content: _content,
    ...rest
  } = presentation
  return rest as T
}

export type AcpToolDiff = {
  path: string
  oldText: string | null
  newText: string
}

function textOf(block: unknown): string {
  if (
    block &&
    typeof block === 'object' &&
    (block as { type?: string }).type === 'text' &&
    typeof (block as { text?: unknown }).text === 'string'
  ) {
    return (block as { text: string }).text
  }
  return ''
}

function collectOutput(call: AcpToolCallWire): {
  text: string
  diffs: AcpToolDiff[]
  terminalIds: string[]
} {
  const wire = wireFields(call)
  const diffs: AcpToolDiff[] = []
  const terminalIds: string[] = []
  const textParts: string[] = []
  for (const item of wire.content ?? []) {
    const content = item as ToolCallContent & { type?: string }
    if (content.type === 'content') {
      const text = textOf((content as { content?: unknown }).content)
      if (text) textParts.push(text)
    } else if (content.type === 'diff') {
      const diff = content as { path?: string; oldText?: string | null; newText?: string }
      if (typeof diff.path === 'string' && typeof diff.newText === 'string') {
        diffs.push({
          path: diff.path,
          oldText: diff.oldText ?? null,
          newText: diff.newText
        })
      }
    } else if (content.type === 'terminal') {
      const terminalId = (content as { terminalId?: string }).terminalId
      if (terminalId) terminalIds.push(terminalId)
    }
  }
  return { text: textParts.join('\n'), diffs, terminalIds }
}

function boundOutputText(value: string): string {
  if (value.length <= MAX_TOOL_RESULT_OUTPUT_CHARS) return value
  return `${value.slice(0, MAX_TOOL_RESULT_OUTPUT_CHARS)}\n[truncated]`
}

function boundOutputDiffs(diffs: readonly AcpToolDiff[]): {
  diffs: AcpToolDiff[]
  omittedPaths: string[]
} {
  const kept: AcpToolDiff[] = []
  const omittedPaths: string[] = []
  let used = 0
  for (const diff of diffs) {
    const size = diff.path.length + (diff.oldText?.length ?? 0) + diff.newText.length
    if (used + size > MAX_TOOL_RESULT_OUTPUT_CHARS) {
      omittedPaths.push(diff.path)
      continue
    }
    used += size
    kept.push(diff)
  }
  return { diffs: kept, omittedPaths }
}

/**
 * Terminal-state result item: `completed`/`failed`, or 'aborted' when the
 * mapper interrupts a still-open call at turn end.
 */
export function toKunToolResult(input: {
  call: AcpToolCallWire
  evidence?: AcpToolEvidence
  itemId: string
  threadId: string
  turnId: string
  outcome: 'completed' | 'failed' | 'interrupted'
}): TurnItem {
  const wire = wireFields(input.call)
  const { text, diffs, terminalIds } = collectOutput(input.call)
  const presentation = { ...acpToolPresentation(input.call, input.evidence),
    state: input.outcome === 'interrupted' ? 'canceled' as const : input.outcome,
    canCancel: false }
  let output: unknown
  if (input.outcome === 'interrupted') {
    output = 'interrupted'
  } else if (diffs.length || terminalIds.length) {
    const bounded = diffs.length ? boundOutputDiffs(diffs) : { diffs: [], omittedPaths: [] }
    output = {
      ...(text ? { text: boundOutputText(text) } : {}),
      ...(bounded.diffs.length ? { diffs: bounded.diffs } : {}),
      ...(bounded.omittedPaths.length ? { diffPaths: bounded.omittedPaths, _truncated: true } : {}),
      ...(terminalIds.length ? { terminalIds } : {})
    }
  } else {
    output = text ? boundOutputText(text) : (truncateRawInput(wire.rawOutput) ?? '')
  }
  return makeToolResultItem({
    id: input.itemId,
    turnId: input.turnId,
    threadId: input.threadId,
    callId: wire.toolCallId,
    toolName: acpToolName(wire.kind),
    toolKind: toolItemKind(wire.kind),
    output,
    meta: { toolPresentation: presentation },
    isError: input.outcome !== 'completed',
    status: input.outcome === 'interrupted' ? 'aborted' : input.outcome
  })
}
