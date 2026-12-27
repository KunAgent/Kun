import type { ChatBlock, ToolBlock } from '../../agent/types'
import { readToolPresentation } from '../../agent/tool-presentation'
import { parseDelegateDetail, parseFastContextEvidencePack } from './subagent-call-card-support'

const BARE_TOOL_NAMES = /^(delegate_task|fast_context|explore_agent|generate_subagent)$/i
const BARE_ACP_TOOL_RE = /^acp:[a-z0-9._-]+$/i
const RUN_MCP_TITLE_RE = /^Run\s+mcp\S+$/i
const KUN_ACP_SERVER_RE = /^(?:kun|kun-tools(?:_[a-f0-9]{8})?)$/
const BRIDGED_FAST_CONTEXT_NAME_RE = /^(?:mcp__kun__fast_context|mcp:kun\/fast_context|mcp_kun-tools(?:_[a-f0-9]{8})?_fast_context)$/
const BRIDGED_FAST_CONTEXT_TITLE_RE = /^(?:Run\s+)?(mcp__kun__fast_context|mcp:kun\/fast_context|mcp_kun-tools(?:_[a-f0-9]{8})?_fast_context)(?:\s|$)/
const MAX_RAW_OUTPUT_CHARS = 16 * 1024

export type FastContextInputTask = {
  index: number
  title: string
  query: string
}

export type FastContextAcpMeta = {
  harnessId?: string
  phase?: 'requesting' | 'retrieving' | 'returning'
  awaitingApproval?: boolean
  wrapperState?: string
  wrapperError?: string
  wrapperRawOutput?: string
  wrapperInputTasks?: FastContextInputTask[]
}

function recordValue(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function boundText(value: string, max = MAX_RAW_OUTPUT_CHARS): string {
  return value.length <= max ? value : `${value.slice(0, max - 12)}\n[truncated]`
}

function parseJsonObject(detail: string | undefined): Record<string, unknown> | undefined {
  if (!detail?.trim()) return undefined
  try {
    return recordValue(JSON.parse(detail))
  } catch {
    return undefined
  }
}

export function isBridgedFastContextToolName(name: string | undefined | null): boolean {
  const value = name?.trim() ?? ''
  return value ? BRIDGED_FAST_CONTEXT_NAME_RE.test(value) : false
}

/** True when `block` is a raw MCP/ACP/Pi transport wrapper for Kun's `/mcp/kun` `fast_context` tool. */
export function isKunToolsFastContextWrapperBlock(block: ToolBlock): boolean {
  const toolName = nonEmptyString(block.meta?.toolName) ?? ''
  if (toolName === 'mcp:kun/fast_context' || /^mcp_kun-tools(?:_[a-f0-9]{8})?_fast_context$/.test(toolName)) {
    return true
  }
  if (toolName.startsWith('acp:')) {
    const presentation = readToolPresentation(block)
    if (
      presentation.kind === 'mcp' &&
      presentation.name === 'fast_context' &&
      typeof presentation.server === 'string' &&
      KUN_ACP_SERVER_RE.test(presentation.server)
    ) {
      return true
    }
    if (presentation.server && !KUN_ACP_SERVER_RE.test(presentation.server)) {
      return false
    }
    if (isBridgedFastContextToolName(presentation.name)) {
      return true
    }
    return BRIDGED_FAST_CONTEXT_TITLE_RE.test((presentation.title ?? '').trim())
  }
  if (toolName === 'fast_context' && block.id.startsWith('pi_tool_')) {
    return true
  }
  return false
}

export function isAcpFastContextWrapperBlock(block: ChatBlock): block is ToolBlock {
  if (block.kind !== 'tool' || !isKunToolsFastContextWrapperBlock(block)) return false
  const toolName = nonEmptyString(block.meta?.toolName) ?? ''
  return toolName.startsWith('acp:') || readToolPresentation(block).source === 'acp'
}

function isCanonicalFastContextBlock(block: ChatBlock): block is ToolBlock {
  if (block.kind !== 'tool' || block.meta?.externalSubagent) return false
  const toolName = nonEmptyString(block.meta?.toolName) ?? ''
  return (toolName === 'fast_context' || toolName === 'explore_agent') && !isKunToolsFastContextWrapperBlock(block)
}

function parseTasksList(raw: unknown): FastContextInputTask[] {
  if (!Array.isArray(raw) || raw.length === 0) return []
  const tasks: FastContextInputTask[] = []
  for (const entry of raw.slice(0, 4)) {
    const item = recordValue(entry)
    if (!item) continue
    const rawTitle = nonEmptyString(item.title)?.slice(0, 160)
    const rawQuery = nonEmptyString(item.query)?.slice(0, 800)
    const title = rawTitle ?? (rawQuery ? firstUsefulLine(rawQuery, 48) : undefined) ?? ''
    const query = rawQuery ?? rawTitle ?? ''
    if (!title && !query) continue
    const rawIndex = item.index
    const index =
      typeof rawIndex === 'number' && Number.isInteger(rawIndex) && rawIndex >= 0 && rawIndex <= 3
        ? rawIndex
        : tasks.length
    tasks.push({ index, title, query })
  }
  return tasks
}

function parseTasksFromContainer(value: unknown): FastContextInputTask[] {
  const raw = recordValue(value)
  if (!raw) return []
  const obj = raw.code === 'rate_limited' && raw.rate_limited === true ? (recordValue(raw.original) ?? raw) : raw
  for (const candidate of [
    recordValue(obj.evidencePack)?.tasks,
    obj.tasks,
    recordValue(obj.rawInput)?.tasks,
    recordValue(obj.arguments)?.tasks
  ]) {
    const parsed = parseTasksList(candidate)
    if (parsed.length > 0) return parsed
  }
  return []
}

/** Reads 1–4 task prompts from toolPresentation.input or persisted call/result JSON. */
export function readFastContextInputTasks(block: ToolBlock): FastContextInputTask[] {
  const presentation = readToolPresentation(block)
  const fromInput = parseTasksFromContainer(presentation.input)
  if (fromInput.length > 0) return fromInput
  return parseTasksFromContainer(parseJsonObject(block.detail))
}

function tasksSignature(tasks: readonly FastContextInputTask[]): string {
  if (tasks.length === 0) return ''
  return tasks
    .map((task) => `${task.title.trim().toLowerCase()}\u001f${task.query.trim().toLowerCase()}`)
    .join('\u001e')
}

export function readFastContextWrapperError(block: ToolBlock): string | undefined {
  return nonEmptyString(readToolPresentation(block).error)
}

/** Best-effort raw MCP output text used when an ACP wrapper settles without a canonical evidence pack. */
export function readFastContextRawOutput(block: ToolBlock): string | undefined {
  const presentation = readToolPresentation(block)
  if (nonEmptyString(presentation.text)) return boundText(presentation.text!.trim())
  if (Array.isArray(presentation.content)) {
    const joined = presentation.content
      .map((entry) => nonEmptyString(entry.text))
      .filter((entry): entry is string => Boolean(entry))
      .join('\n')
    if (joined) return boundText(joined)
  }
  if (presentation.output !== undefined && presentation.output !== null) {
    if (typeof presentation.output === 'string') {
      if (presentation.output.trim()) return boundText(presentation.output.trim())
    } else {
      try {
        const serialized = JSON.stringify(presentation.output, null, 2)
        if (serialized && serialized !== '{}') return boundText(serialized)
      } catch {
        // Ignore unserializable output blobs.
      }
    }
  }
  if (block.meta?.sourceItemKind !== 'tool_call' && nonEmptyString(block.detail)) {
    const parsed = parseJsonObject(block.detail)
    const inputOnly =
      parsed !== undefined &&
      (parsed.rawInput !== undefined || parsed.arguments !== undefined || parsed.tasks !== undefined) &&
      parsed.output === undefined &&
      parsed.content === undefined &&
      parsed.text === undefined &&
      parsed.status === undefined &&
      parsed.error === undefined &&
      parsed.evidencePack === undefined
    if (!inputOnly) return boundText(block.detail!.trim())
  }
  return undefined
}

type IndexedFastContext = {
  index: number
  block: ToolBlock
  childId: string
  taskSig: string
  isAcp: boolean
}

function extractChildIdFromText(text: string | undefined): string | undefined {
  if (!text) return undefined
  const parsed = parseDelegateDetail(text).childId
  if (parsed) return parsed
  const match = /"childId"\s*:\s*"(child_[a-zA-Z0-9_-]+)"/.exec(text) ?? /\bchildId:\s*(child_[a-zA-Z0-9_-]+)\b/.exec(text)
  return match?.[1]
}

function toIndexed(index: number, block: ToolBlock): IndexedFastContext {
  const childRecord = recordValue(block.meta?.child)
  const presentation = readToolPresentation(block)
  const outputText = typeof presentation.output === 'string' ? presentation.output : undefined
  const childId =
    nonEmptyString(childRecord?.childId) ??
    extractChildIdFromText(block.detail) ??
    extractChildIdFromText(presentation.text) ??
    extractChildIdFromText(outputText) ??
    extractChildIdFromText(presentation.error) ??
    ''
  return {
    index,
    block,
    childId,
    taskSig: tasksSignature(readFastContextInputTasks(block)),
    isAcp: isAcpFastContextWrapperBlock(block)
  }
}

function canPairIdsAndTasks(wrapper: IndexedFastContext, canonical: IndexedFastContext): boolean {
  if (wrapper.childId && canonical.childId && wrapper.childId !== canonical.childId) return false
  if (wrapper.taskSig && canonical.taskSig && wrapper.taskSig !== canonical.taskSig) return false
  return true
}

function exactStatusCompatible(wrapper: IndexedFastContext, canonical: IndexedFastContext): boolean {
  if (wrapper.block.status === 'success' && canonical.block.status === 'success') return true
  if (wrapper.block.status === 'running' && canonical.block.status === 'running') return true
  if (wrapper.block.status === 'error' && canonical.block.status === 'error' && Boolean(canonical.childId)) return true
  return false
}

function handoffStatusCompatible(wrapper: IndexedFastContext, canonical: IndexedFastContext): boolean {
  return wrapper.isAcp && wrapper.block.status === 'running' && canonical.block.status === 'success'
}

function matchBridgedFastContextWrappers(turnBlocks: readonly ChatBlock[]): Map<number, number> {
  const wrappers: IndexedFastContext[] = []
  const canonicals: IndexedFastContext[] = []
  for (const [index, block] of turnBlocks.entries()) {
    if (block.kind !== 'tool') continue
    if (isKunToolsFastContextWrapperBlock(block)) wrappers.push(toIndexed(index, block))
    else if (isCanonicalFastContextBlock(block)) canonicals.push(toIndexed(index, block))
  }
  const wrapperToCanonical = new Map<number, number>()
  const usedCanonicals = new Set<number>()
  const runPass = (predicate: (w: IndexedFastContext, c: IndexedFastContext) => boolean): void => {
    for (const wrapper of wrappers) {
      if (wrapperToCanonical.has(wrapper.index)) continue
      const match = canonicals.find(
        (canonical) => !usedCanonicals.has(canonical.index) && predicate(wrapper, canonical)
      )
      if (!match) continue
      wrapperToCanonical.set(wrapper.index, match.index)
      usedCanonicals.add(match.index)
    }
  }
  // 1. Exact childId match (same phase, ACP return handoff, or ACP wrapper flagged error on a completed Kun child).
  runPass((w, c) =>
    Boolean(w.childId && c.childId === w.childId) &&
    (exactStatusCompatible(w, c) || handoffStatusCompatible(w, c) || (w.isAcp && c.block.status === 'success'))
  )
  // 2. Exact task signature match within the same phase.
  runPass((w, c) => Boolean(w.taskSig && c.taskSig === w.taskSig) && canPairIdsAndTasks(w, c) && exactStatusCompatible(w, c))
  // 3. Same-phase positional match when neither childId nor task signature conflicts.
  runPass((w, c) => canPairIdsAndTasks(w, c) && exactStatusCompatible(w, c))
  // 4. Brief ACP handoff window: Kun finished the canonical item while the ACP wrapper is still running.
  runPass((w, c) => Boolean(w.taskSig && c.taskSig === w.taskSig) && canPairIdsAndTasks(w, c) && handoffStatusCompatible(w, c))
  runPass((w, c) => canPairIdsAndTasks(w, c) && handoffStatusCompatible(w, c))
  return wrapperToCanonical
}

function isExplicitAcpFastContextApproval(block: Extract<ChatBlock, { kind: 'approval' }>): boolean {
  const toolName = nonEmptyString(block.toolName ?? block.action?.toolName) ?? ''
  if (isBridgedFastContextToolName(toolName)) return true
  const args = recordValue(block.action?.arguments)
  const server = nonEmptyString(args?.server)
  if (server && !KUN_ACP_SERVER_RE.test(server)) return false
  const name = nonEmptyString(args?.name)
  if (name === 'fast_context' && server && KUN_ACP_SERVER_RE.test(server)) return true
  if (isBridgedFastContextToolName(name)) return true
  const title = nonEmptyString(args?.title)
  return Boolean(title && BRIDGED_FAST_CONTEXT_TITLE_RE.test(title))
}

function awaitingAcpWrapperIndices(
  turnBlocks: readonly ChatBlock[],
  matchedWrappers: ReadonlySet<number>
): Set<number> {
  const candidates: IndexedFastContext[] = []
  for (const [index, block] of turnBlocks.entries()) {
    if (matchedWrappers.has(index) || block.kind !== 'tool' || block.status !== 'running') continue
    if (!isAcpFastContextWrapperBlock(block)) continue
    const indexed = toIndexed(index, block)
    if (!indexed.childId) candidates.push(indexed)
  }
  const awaiting = new Set<number>()
  if (candidates.length === 0) return awaiting
  const pendingApprovals = turnBlocks.filter(
    (block): block is Extract<ChatBlock, { kind: 'approval' }> => {
      if (block.kind !== 'approval' || (block.status !== 'pending' && block.status !== 'submitting')) return false
      const toolName = nonEmptyString(block.toolName ?? block.action?.toolName) ?? ''
      return toolName.startsWith('acp:') || isBridgedFastContextToolName(toolName)
    }
  )
  for (const approval of pendingApprovals) {
    const args = recordValue(approval.action?.arguments)
    const sig = tasksSignature(parseTasksFromContainer(args?.rawInput ?? args))
    const byTasks = sig
      ? candidates.find((candidate) => !awaiting.has(candidate.index) && candidate.taskSig === sig)
      : undefined
    if (byTasks) {
      awaiting.add(byTasks.index)
      continue
    }
    if (!isExplicitAcpFastContextApproval(approval)) continue
    const byOrder = candidates.find(
      (candidate) => !awaiting.has(candidate.index) && (!sig || !candidate.taskSig || candidate.taskSig === sig)
    )
    if (byOrder) awaiting.add(byOrder.index)
  }
  return awaiting
}

function earliestCreatedAt(left: string | undefined, right: string | undefined): string | undefined {
  if (!left) return right
  if (!right) return left
  const leftMs = Date.parse(left)
  const rightMs = Date.parse(right)
  if (!Number.isFinite(leftMs) || !Number.isFinite(rightMs)) return left
  return leftMs <= rightMs ? left : right
}

function buildAcpMetaForWrapper(
  wrapper: ToolBlock,
  overrides: Partial<FastContextAcpMeta> = {}
): FastContextAcpMeta {
  const presentation = readToolPresentation(wrapper)
  const wrapperError = readFastContextWrapperError(wrapper)
  const wrapperRawOutput = readFastContextRawOutput(wrapper)
  const wrapperInputTasks = readFastContextInputTasks(wrapper)
  return {
    wrapperState: presentation.state,
    ...(wrapperError ? { wrapperError } : {}),
    ...(wrapperRawOutput ? { wrapperRawOutput } : {}),
    ...(wrapperInputTasks.length > 0 ? { wrapperInputTasks } : {}),
    ...overrides
  }
}

export function readFastContextAcpMeta(block: ToolBlock): FastContextAcpMeta | undefined {
  const explicit = recordValue(block.meta?.fastContextAcp)
  if (explicit) return explicit as FastContextAcpMeta
  if (isAcpFastContextWrapperBlock(block)) return buildAcpMetaForWrapper(block)
  return undefined
}

/**
 * Pairs bridged MCP/ACP/Pi `fast_context` transport wrappers 1-to-1 with the
 * canonical Kun `fast_context` result items recorded in the same turn so each
 * invocation renders as a single card anchored at its earliest slot. ACP-origin
 * cards carry transient `meta.fastContextAcp` presentation state (return phase,
 * awaiting approval, wrapper error, and degraded raw output).
 */
export function reconcileBridgedFastContextBlocks(
  turnBlocks: readonly ChatBlock[],
  isProcessing: boolean
): ChatBlock[] {
  const wrapperToCanonical = matchBridgedFastContextWrappers(turnBlocks)
  const matchedWrappers = new Set(wrapperToCanonical.keys())
  const canonicalToWrapper = new Map<number, number>()
  const slotReplacements = new Map<number, ChatBlock>()
  const skippedIndices = new Set<number>()

  for (const [wrapperIdx, canonicalIdx] of wrapperToCanonical.entries()) {
    canonicalToWrapper.set(canonicalIdx, wrapperIdx)
    const wrapper = turnBlocks[wrapperIdx] as ToolBlock
    const canonical = turnBlocks[canonicalIdx] as ToolBlock
    const targetIdx = Math.min(wrapperIdx, canonicalIdx)
    const droppedIdx = Math.max(wrapperIdx, canonicalIdx)
    const createdAt = earliestCreatedAt(wrapper.createdAt, canonical.createdAt)
    const harnessId = nonEmptyString(canonical.meta?.bridgedHarnessId)
    const enriched: ToolBlock = isAcpFastContextWrapperBlock(wrapper)
      ? {
          ...canonical,
          ...(createdAt ? { createdAt } : {}),
          meta: {
            ...(canonical.meta ?? {}),
            fastContextAcp: buildAcpMetaForWrapper(wrapper, {
              ...(harnessId ? { harnessId } : {}),
              ...(isProcessing && wrapper.status === 'running' && canonical.status === 'success'
                ? { phase: 'returning' as const }
                : {})
            })
          }
        }
      : {
          ...canonical,
          ...(createdAt ? { createdAt } : {})
        }
    slotReplacements.set(targetIdx, enriched)
    skippedIndices.add(droppedIdx)
  }

  const awaitingWrappers = awaitingAcpWrapperIndices(turnBlocks, matchedWrappers)
  if (slotReplacements.size === 0 && awaitingWrappers.size === 0) {
    return turnBlocks as ChatBlock[]
  }

  const result: ChatBlock[] = []
  for (const [index, block] of turnBlocks.entries()) {
    if (skippedIndices.has(index)) continue
    const replaced = slotReplacements.get(index)
    if (replaced) {
      result.push(replaced)
      continue
    }
    if (block.kind === 'tool' && awaitingWrappers.has(index) && !canonicalToWrapper.has(index)) {
      result.push({
        ...block,
        meta: {
          ...(block.meta ?? {}),
          fastContextAcp: buildAcpMetaForWrapper(block, { awaitingApproval: true })
        }
      })
      continue
    }
    result.push(block)
  }
  return result
}

/**
 * `/mcp/kun` records a canonical `fast_context` result item while running and on
 * terminal child outcomes so ACP, Codex, and Pi turns stream live steps and keep
 * the full evidence pack even when the harness reports empty or truncated output.
 */
export function isRedundantBridgedFastContextBlock(
  block: ChatBlock,
  turnBlocks: readonly ChatBlock[]
): boolean {
  if (block.kind !== 'tool' || !isKunToolsFastContextWrapperBlock(block)) return false
  const existingIndex = turnBlocks.indexOf(block)
  const list = existingIndex >= 0 ? turnBlocks : [block, ...turnBlocks]
  const index = existingIndex >= 0 ? existingIndex : 0
  return matchBridgedFastContextWrappers(list).has(index)
}

export function isBareSubagentToolName(text: string | undefined | null): boolean {
  const value = text?.trim() ?? ''
  if (!value) return true
  return (
    BARE_TOOL_NAMES.test(value) ||
    isBridgedFastContextToolName(value) ||
    BARE_ACP_TOOL_RE.test(value) ||
    RUN_MCP_TITLE_RE.test(value)
  )
}

export function isFastContextToolBlock(block: ToolBlock): boolean {
  // Another Agent's `explore` subagent is not Kun's repository explorer.
  if (block.meta?.externalSubagent) return false
  const toolName = nonEmptyString(block.meta?.toolName) ?? ''
  if (
    toolName === 'fast_context' ||
    toolName === 'explore_agent' ||
    isBridgedFastContextToolName(toolName) ||
    isKunToolsFastContextWrapperBlock(block)
  ) {
    return true
  }
  // An explicit delegation may use the explore role (notably Ultra). Keep it
  // with its siblings. Only legacy records without provenance need the role hint.
  const child = recordValue(block.meta?.child)
  const detail = parseJsonObject(block.detail)
  const resultChild = recordValue(detail?.child)
  const launcher = nonEmptyString(child?.childLauncher) ?? nonEmptyString(detail?.launcher) ?? nonEmptyString(resultChild?.launcher)
  if (launcher) return launcher === 'fast_context' || launcher === 'explore_agent'
  if (toolName === 'delegate_task' && (block.meta?.ultraStage || child?.childId || detail?.childId || resultChild?.childId)) return false
  return nonEmptyString(child?.childProfile) === 'explore' || nonEmptyString(detail?.profile) === 'explore'
}

export function isDegradedAcpFastContext(block: ToolBlock, hasStructuredResult: boolean): boolean {
  return isAcpFastContextWrapperBlock(block) && block.status === 'success' && !hasStructuredResult && !parseFastContextEvidencePack(block.detail)
}

export function firstUsefulLine(text: string | undefined, max = 48): string | undefined {
  if (!text?.trim()) return undefined
  const oneLine = text.replace(/\s+/g, ' ').trim()
  if (!oneLine || isBareSubagentToolName(oneLine)) return undefined
  if (oneLine.length <= max) return oneLine
  return `${oneLine.slice(0, Math.max(1, max - 1)).trimEnd()}…`
}

export function resolveFastContextTaskTitle(input: {
  taskTitles?: readonly string[]
  childLabel?: string
  title?: string
  query?: string
  summary?: string
  blockSummary?: string
  fallback: string
}): string {
  const joinedTasks = (input.taskTitles ?? [])
    .map((value) => firstUsefulLine(value, 48))
    .filter((value): value is string => Boolean(value))
    .join(' · ')
  const candidates = [
    joinedTasks || undefined,
    input.childLabel,
    input.title,
    input.query,
    input.summary,
    input.blockSummary
  ]
  for (const candidate of candidates) {
    const line = firstUsefulLine(candidate, 96)
    if (line) return line.length > 48 && candidate !== joinedTasks ? `${line.slice(0, 47).trimEnd()}…` : line
  }
  return input.fallback
}

/** Best-effort task one-liner from a generic delegate/explore summary string. */
export function splitTaskLine(block: ToolBlock): string | undefined {
  const detail = parseDelegateDetail(block.detail)
  if (detail.title?.trim()) return detail.title.trim()
  const raw = block.summary?.trim()
  if (!raw) return undefined
  const stripped = raw
    .replace(/^(delegate_task|fast_context|explore_agent|generate_subagent)\s*:\s*/i, '')
    .trim()
  if (!stripped || stripped.length > 160) return undefined
  if (isBareSubagentToolName(stripped)) return undefined
  return stripped
}
