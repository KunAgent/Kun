import { normalizeFastContextTaskIndexes } from '../../../../kun/src/delegation/fast-context-task-indexes'
import type { CoreTurnItemJson } from './kun-contract'

export type FastContextStep = {
  id: string
  tool: 'grep' | 'glob' | 'read'
  status: 'pending' | 'running' | 'done' | 'failed' | 'cancelled' | 'unknown'
  /** 1-based retrieval wave inferred from tool_call / tool_result batch boundaries. */
  round?: number
  pattern?: string
  include?: string
  path?: string
  fullPath?: string
  lines?: [number, number]
  taskIndexes: number[]
  matchCount?: number
  bytesScanned?: number
  truncated?: boolean
  evidenceId?: string
  durationMs?: number
  errorCode?: string
}

const utf8Encoder = typeof TextEncoder !== 'undefined' ? new TextEncoder() : undefined

function byteLength(value: string): number {
  return utf8Encoder ? utf8Encoder.encode(value).byteLength : value.length
}

function text(value: unknown, max = 1024): string | undefined {
  return typeof value === 'string' ? value.trim().replace(/[\r\n\t]/g, ' ').slice(0, max) || undefined : undefined
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

function nonzeroInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

function nonnegInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function readMatchCount(tool: FastContextStep['tool'], output: Record<string, unknown> | undefined): number | undefined {
  if (!output || tool === 'read') return undefined
  if (Array.isArray(output.matches)) return output.matches.length
  if (Array.isArray(output.files)) return output.files.length
  if (nonnegInt(output.total_matches)) return output.total_matches
  if (nonnegInt(output.count)) return output.count
  return undefined
}

function readBytesScanned(tool: FastContextStep['tool'], output: Record<string, unknown> | undefined): number | undefined {
  if (!output) return undefined
  if (nonnegInt(output.bytes_scanned)) return output.bytes_scanned
  if (nonnegInt(output.bytesScanned)) return output.bytesScanned
  if (nonnegInt(output.byteSize)) return output.byteSize
  if (nonnegInt(output.bytes)) return output.bytes
  if (tool === 'read' && typeof output.content === 'string') {
    return byteLength(output.content)
  }
  const list = Array.isArray(output.matches) ? output.matches : Array.isArray(output.files) ? output.files : undefined
  if (!list || list.length === 0) return undefined
  let total = 0
  for (const entry of list) {
    if (typeof entry === 'string') {
      total += byteLength(entry)
      continue
    }
    const item = record(entry)
    if (!item) continue
    if (typeof item.text === 'string') total += byteLength(item.text)
    if (typeof item.path === 'string') total += byteLength(item.path)
  }
  return total > 0 ? total : undefined
}

/** Pair calls with results before the normal chat projection coalesces them. Keep only display fields. */
export function projectFastContextSteps(items: readonly CoreTurnItemJson[]): FastContextStep[] {
  const pairs = new Map<string, {
    tool: FastContextStep['tool']
    round: number
    call?: CoreTurnItemJson
    result?: CoreTurnItemJson
  }>()
  let round = 1
  let currentTurnId: string | undefined
  let sawCallInRound = false
  let sawResultSinceLastCall = false

  for (const item of items) {
    if (item.kind !== 'tool_call' && item.kind !== 'tool_result') continue
    const tool = item.toolName
    if (tool !== 'grep' && tool !== 'glob' && tool !== 'read') continue
    const key = JSON.stringify([item.threadId, item.turnId, item.callId?.trim() || item.id])
    const existing = pairs.get(key)
    if (!existing) {
      if (currentTurnId !== undefined && item.turnId !== currentTurnId) {
        round += 1
        sawCallInRound = false
        sawResultSinceLastCall = false
      } else if (item.kind === 'tool_call' && sawCallInRound && sawResultSinceLastCall) {
        round += 1
        sawCallInRound = false
        sawResultSinceLastCall = false
      }
      currentTurnId = item.turnId
      pairs.set(key, {
        tool,
        round,
        ...(item.kind === 'tool_call' ? { call: item } : { result: item })
      })
      if (item.kind === 'tool_call') sawCallInRound = true
      else sawResultSinceLastCall = true
      continue
    }
    if (item.kind === 'tool_call') {
      existing.call = item
    } else {
      existing.result = item
      if (item.turnId === currentTurnId) sawResultSinceLastCall = true
    }
  }

  const steps: FastContextStep[] = []
  for (const [id, { tool, round: stepRound, call, result }] of pairs) {
    const args = record(call?.arguments)
    const output = record(result?.output)
    const errorCode = text(output?.code, 80)
    // The step list also drives execution and bytes-scanned totals. A cached
    // page or a request that never reached the tool is not another scan.
    if (result?.meta?.toolCallSuppressed === true || (result?.isError && result.id === `item_${result.callId}_storm`) ||
      output?.reused_result === true || errorCode === 'fast_context_task_indexes_required' ||
      errorCode === 'fast_context_tool_not_allowed') continue
    const status = stepStatus(call, result, errorCode)
    const fullPath = text(output?.path) ?? text(args?.path)
    const path = text(output?.relative_path) ?? text(args?.path) ?? fullPath ?? (args && tool !== 'read' && !args.__timelineTruncated ? '.' : undefined)
    const include = tool === 'grep' ? text(args?.glob ?? args?.include, 160) : undefined
    const start = Date.parse(call?.createdAt ?? '')
    // The call's terminal timestamp can be delayed by parallel result persistence.
    const end = Date.parse(result?.finishedAt ?? result?.createdAt ?? '')
    // Calls carry 1-based owners; the view model and evidence pack are 0-based.
    const taskIndexes = normalizeFastContextTaskIndexes(args?.task_indexes, 4)?.map(index => index - 1) ?? []
    const lineStart = output?.start_line
    const lineEnd = output?.end_line
    const matchCount = status === 'done' ? readMatchCount(tool, output) : undefined
    const bytesScanned = status === 'done' ? readBytesScanned(tool, output) : undefined
    const truncated = status === 'done' && (
      output?.truncated === true || output?.has_more === true || output?.command_output_truncated === true
    )
    const evidenceId = text(output?.evidenceId ?? output?.evidence_id, 64)
    steps.push({
      id, tool, status, round: stepRound, path, fullPath, taskIndexes,
      ...(include ? { include } : {}),
      pattern: tool !== 'read' ? text(args?.pattern) ?? text(output?.pattern) : undefined,
      lines: tool === 'read' && nonzeroInt(lineStart) && nonzeroInt(lineEnd) && lineEnd >= lineStart ? [lineStart, lineEnd] : undefined,
      ...(matchCount !== undefined ? { matchCount } : {}),
      ...(bytesScanned !== undefined ? { bytesScanned } : {}),
      ...(truncated ? { truncated: true } : {}),
      ...(evidenceId ? { evidenceId } : {}),
      durationMs: status === 'done' && Number.isFinite(start) && Number.isFinite(end) && end >= start ? end - start : undefined,
      errorCode: status === 'failed' && errorCode && /^[\w-]+$/.test(errorCode) ? errorCode : undefined
    })
  }
  return steps
}

function stepStatus(call: CoreTurnItemJson | undefined, result: CoreTurnItemJson | undefined, code: string | undefined): FastContextStep['status'] {
  if (code === 'tool_cancelled_by_user' || result?.status === 'aborted' || (!result && call?.status === 'aborted')) return 'cancelled'
  if (result?.isError || result?.status === 'failed') return 'failed'
  if (result?.status === 'completed') return 'done'
  if (call?.status === 'failed') return 'failed'
  if (result?.status === 'running' || call?.status === 'running') return 'running'
  if (call?.status === 'pending') return 'pending'
  // A missing result may be a split timeline page, not a cancellation or a success.
  return 'unknown'
}
