import { createTwoFilesPatch } from 'diff'
import { isPublicTurnItem, type TurnItem } from '../contracts/items.js'
import { acpDiffDigestFromDiffs } from '../contracts/tool-presentation.js'
import type { ItemHistoryPage, ItemHistoryPageOptions } from '../ports/session-store.js'
import { buildItemContentPage, isItemContentRequest } from './item-history-content.js'
import { itemMatchesHistoryScope } from './item-history-scope.js'

const TIMELINE_ITEM_PREVIEW_CHARS = 64 * 1024
const TIMELINE_ARRAY_PREVIEW_ITEMS = 32
const TIMELINE_LIST_DIFF_BUDGET_BYTES = 48 * 1024
const TIMELINE_LIST_PATCH_MAX_CHARS = 32 * 1024
const TIMELINE_PATCH_DIFF_MAX_INPUT_CHARS = 512 * 1024
const TIMELINE_EXTRA_PIN_MAX_BYTES = 512 * 1024

export type WindowPageEntry = {
  item: TurnItem
  index: number
  bytes: number
}

export type PinnedPageCandidate = WindowPageEntry & {
  mandatory: boolean
}

export function isTurnPinTextItem(item: TurnItem, turnId: string | undefined): boolean {
  if (!turnId || item.turnId !== turnId) return false
  return item.kind === 'user_message' || (item.kind === 'assistant_text' && item.text.trim().length > 0)
}

export function applyTurnPinsToWindow(input: {
  selected: WindowPageEntry[]
  itemBytes: number
  windowStartIndex: number
  candidates: readonly PinnedPageCandidate[]
  targetTurnId: string | undefined
  maxItems: number
  maxBytes: number
}): {
  selected: WindowPageEntry[]
  itemBytes: number
  windowStartIndex: number
  pinCount: number
  firstPinIndex?: number
} {
  const selected = [...input.selected]
  let itemBytes = input.itemBytes
  let windowStartIndex = input.windowStartIndex
  if (input.candidates.length === 0) {
    return { selected, itemBytes, windowStartIndex, pinCount: 0 }
  }
  const hasToolTraffic = selected.some(
    (entry) => entry.item.kind === 'tool_call' || entry.item.kind === 'tool_result'
  )
  const maxPinItems = Math.max(2, Math.floor(input.maxItems / 3))
  const maxPinBytes = Math.min(TIMELINE_EXTRA_PIN_MAX_BYTES, Math.floor(input.maxBytes / 2))
  const mandatory = input.candidates
    .filter((candidate) => candidate.mandatory)
    .sort((left, right) => left.index - right.index)
  const chosen: PinnedPageCandidate[] = [...mandatory]
  const chosenIndexes = new Set(chosen.map((entry) => entry.index))
  let pinBytes = chosen.reduce((sum, entry) => sum + entry.bytes, 0)

  if (hasToolTraffic) {
    const tailFloorBytes = selected.at(-1)?.bytes ?? 0
    const optional = input.candidates
      .filter((candidate) => !candidate.mandatory && !chosenIndexes.has(candidate.index))
      .sort((left, right) => right.index - left.index)
    for (const candidate of optional) {
      if (chosen.length >= maxPinItems) break
      if (pinBytes + candidate.bytes > maxPinBytes) continue
      if (selected.length > 0 && pinBytes + candidate.bytes + tailFloorBytes > input.maxBytes) continue
      chosen.push(candidate)
      chosenIndexes.add(candidate.index)
      pinBytes += candidate.bytes
    }
  }

  chosen.sort((left, right) => left.index - right.index)
  if (chosen.length === 0) {
    return { selected, itemBytes, windowStartIndex, pinCount: 0 }
  }

  while (
    selected.length > 0 &&
    (selected.length + chosen.length > input.maxItems || itemBytes + pinBytes > input.maxBytes)
  ) {
    const head = selected[0]!
    if (
      hasToolTraffic &&
      selected.length > 1 &&
      isTurnPinTextItem(head.item, input.targetTurnId) &&
      !chosenIndexes.has(head.index)
    ) {
      const fitsBudget = chosen.length < maxPinItems && pinBytes + head.bytes <= maxPinBytes
      if (fitsBudget) {
        selected.shift()
        itemBytes -= head.bytes
        windowStartIndex = selected[0]?.index ?? (head.index + 1)
        chosen.push({ ...head, mandatory: false })
        chosenIndexes.add(head.index)
        pinBytes += head.bytes
        continue
      }
      const mandatoryCount = chosen.reduce((count, entry) => count + (entry.mandatory ? 1 : 0), 0)
      const mandatoryBytes = chosen.reduce((sum, entry) => sum + (entry.mandatory ? entry.bytes : 0), 0)
      const canFitByEvictingOptional =
        mandatoryCount < maxPinItems && mandatoryBytes + head.bytes <= maxPinBytes
      const oldestOptionalIndex = canFitByEvictingOptional
        ? chosen.findIndex((entry) => !entry.mandatory)
        : -1
      if (oldestOptionalIndex >= 0) {
        const [evicted] = chosen.splice(oldestOptionalIndex, 1)
        chosenIndexes.delete(evicted!.index)
        pinBytes -= evicted!.bytes
        continue
      }
    }
    const dropped = selected.shift()!
    itemBytes -= dropped.bytes
    windowStartIndex = selected[0]?.index ?? (dropped.index + 1)
  }

  chosen.sort((left, right) => left.index - right.index)
  selected.unshift(...chosen)
  itemBytes += pinBytes
  return {
    selected,
    itemBytes,
    windowStartIndex,
    pinCount: chosen.length,
    firstPinIndex: chosen[0]?.index
  }
}

/** Build a renderer-safe newest history window without changing durable data. */
export function buildPublicItemHistoryPage(
  items: readonly TurnItem[],
  options: ItemHistoryPageOptions
): ItemHistoryPage {
  if (isItemContentRequest(options)) {
    for (let index = items.length - 1; index >= 0; index -= 1) {
      const item = items[index]!
      if (item.id === options.itemId) return buildItemContentPage(item, options)
    }
    return buildItemContentPage(undefined, options)
  }
  const publicItems = items.filter((item) => isPublicTurnItem(item) && itemMatchesHistoryScope(item, options))
  const maxItems = Math.max(1, Math.floor(options.maxItems))
  const maxBytes = Math.max(1, Math.floor(options.maxBytes))
  const cursorIndex = options.before
    ? publicItems.findIndex((item) => item.id === options.before)
    : publicItems.length
  const endExclusive = cursorIndex >= 0 ? cursorIndex : publicItems.length
  const selectedEntries: WindowPageEntry[] = []
  let itemBytes = 0
  let windowStartIndex = endExclusive

  for (let index = endExclusive - 1; index >= 0 && selectedEntries.length < maxItems; index -= 1) {
    const item = timelineSafeItem(publicItems[index]!, maxBytes)
    const bytes = serializedBytes(item)
    if (selectedEntries.length > 0 && itemBytes + bytes > maxBytes) break
    selectedEntries.push({ item, index, bytes })
    itemBytes += bytes
    windowStartIndex = index
  }

  selectedEntries.reverse()

  // A turn can emit more process items than the page budget. Without pins the
  // newest page would hold only tool traffic: the running turn's opening user
  // message (anchor), guided inputs, and stage/closing assistant text would
  // land on older pages. Pin them under a bounded budget while keeping the
  // continuous tail window contiguous for `nextCursor`. Unanchored callers
  // page through the actual sequence, including tool results.
  const candidates: PinnedPageCandidate[] = []
  const targetTurnId = options.before ? undefined : options.anchorTurnId?.trim()
  if (targetTurnId) {
    const mandatoryIndexes = new Set<number>()
    const anchorIndex = publicItems.findIndex(
      (item) => item.turnId === targetTurnId && item.kind === 'user_message'
    )
    if (anchorIndex >= 0 && anchorIndex < windowStartIndex) mandatoryIndexes.add(anchorIndex)
    const replyIndex = latestAssistantReplyIndex(publicItems)
    if (replyIndex >= 0 && replyIndex < windowStartIndex) mandatoryIndexes.add(replyIndex)

    const seenCandidateIndexes = new Set<number>()
    for (const index of mandatoryIndexes) {
      seenCandidateIndexes.add(index)
      const item = timelineSafeItem(publicItems[index]!, maxBytes)
      candidates.push({ index, item, bytes: serializedBytes(item), mandatory: true })
    }
    for (let index = 0; index < windowStartIndex; index += 1) {
      if (seenCandidateIndexes.has(index)) continue
      const raw = publicItems[index]!
      if (!isTurnPinTextItem(raw, targetTurnId)) continue
      const item = timelineSafeItem(raw, maxBytes)
      candidates.push({ index, item, bytes: serializedBytes(item), mandatory: false })
    }
  }

  const pinnedResult = applyTurnPinsToWindow({
    selected: selectedEntries,
    itemBytes,
    windowStartIndex,
    candidates,
    targetTurnId,
    maxItems,
    maxBytes
  })

  // The cursor is the boundary item of the retained continuous window (the
  // first pin's own position only when the window was fully trimmed), so the
  // next older page covers the pins and any items between them and the
  // window. The renderer deduplicates by item id, so pins are never
  // duplicated in the merged transcript.
  const pinned = pinnedResult.pinCount > 0
  const selected = pinnedResult.selected.map((entry) => entry.item)
  const cursorItem = pinned && selected.length > pinnedResult.pinCount
    ? selected[pinnedResult.pinCount]
    : selected[0]
  const boundaryIndex = pinned && selected.length > pinnedResult.pinCount
    ? pinnedResult.windowStartIndex
    : (pinned ? (pinnedResult.firstPinIndex ?? pinnedResult.windowStartIndex) : pinnedResult.windowStartIndex)
  const hasMore = boundaryIndex > 0
  return {
    items: selected,
    ...(hasMore && cursorItem ? { nextCursor: cursorItem.id } : {}),
    hasMore,
    itemBytes: pinnedResult.itemBytes
  }
}

/** Closing assistant text of the newest turn; -1 when that turn said nothing. */
export function latestAssistantReplyIndex(items: readonly TurnItem[]): number {
  const turnId = items.at(-1)?.turnId
  if (!turnId) return -1
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index]!
    if (item.turnId !== turnId) return -1
    if (item.kind === 'assistant_text' && item.text.trim()) return index
  }
  return -1
}

/**
 * Tool payloads can legally be much larger than a timeline page. Preserve the
 * stable lifecycle envelope while replacing only display-heavy content with a
 * bounded preview. Canonical history remains untouched.
 */
export function timelineSafeItem(item: TurnItem, maxBytes: number): TurnItem {
  const deduped = dedupeTimelineToolPayload(item)
  if (serializedBytes(deduped) <= maxBytes) return deduped
  const preview = timelinePreviewItem(deduped, maxBytes)
  if (serializedBytes(preview) <= maxBytes) return preview
  const minimal = minimalTimelineItem(deduped)
  // A large command can overflow even the preview. Keep the small native fork identity, not its payload.
  const evidence = item.kind === 'tool_call' && item.meta?.toolPresentation
  if (minimal.kind === 'tool_call' && isPlainObject(evidence) && evidence.version === 1 && evidence.source === 'native' &&
      typeof evidence.parallelBatchId === 'string' && evidence.parallelBatchId.trim()) {
    const { version, source, state, kind, canCancel, parallelBatchId } = evidence
    const pinned = { ...minimal, meta: { toolPresentation: { version, source, state, kind, canCancel, parallelBatchId, truncated: true } } }
    if (serializedBytes(pinned) <= maxBytes) return pinned
  }
  if (minimal.kind === 'user_message' && item.kind === 'user_message' && item.turnChangedPaths) {
    const pinned = { ...minimal, turnChangedPaths: item.turnChangedPaths }
    if (serializedBytes(pinned) <= maxBytes) return pinned
  }
  return minimal
}

const COMPACT_PRESENTATION_KEYS = [
  'version', 'source', 'kind', 'state', 'canCancel', 'parallelBatchId', 'title', 'name', 'server',
  'locations', 'filePath', 'diffDigest', 'line', 'command', 'cwd', 'query', 'url', 'statusCode',
  'offset', 'limit', 'startedAt', 'finishedAt', 'durationMs', 'error'
] as const

const TIMELINE_DUPLICATE_DIFF_BYTES = 16 * 1024

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

/**
 * Legacy ACP records persisted identical `delegatedTool` and `toolPresentation`
 * blobs, duplicated large `diffs` on both terminal `tool_call` and `tool_result`,
 * and stored unbounded `output.diffs`. Dedupe and compact oversized full-file
 * diffs into unified patches on `/timeline` list reads without mutating durable
 * history or single-item content requests.
 */
function dedupeTimelineToolPayload(item: TurnItem): TurnItem {
  if (item.kind !== 'tool_call' && item.kind !== 'tool_result') return item
  const meta = isPlainObject(item.meta) ? item.meta : undefined
  let nextMeta = item.meta
  if (meta && 'toolPresentation' in meta && 'delegatedTool' in meta) {
    const rest = { ...meta }
    delete rest.delegatedTool
    nextMeta = rest
  }
  const presentation = isPlainObject(nextMeta?.toolPresentation) ? nextMeta.toolPresentation : undefined
  const hadPresentationDiffs = Boolean(presentation && Array.isArray(presentation.diffs) && presentation.diffs.length > 0)

  if (
    item.kind === 'tool_call' &&
    presentation &&
    (item.status === 'completed' || item.status === 'failed' || item.status === 'aborted')
  ) {
    const compacted = stripTerminalCallPresentation(presentation)
    if (compacted !== presentation) {
      nextMeta = { ...(nextMeta ?? {}), toolPresentation: compacted }
    }
  } else if (presentation && Array.isArray(presentation.diffs) && presentation.diffs.length > 0) {
    const compacted = compactOversizedPresentationDiffs(presentation)
    if (compacted !== presentation) {
      nextMeta = { ...(nextMeta ?? {}), toolPresentation: compacted }
    }
  }

  if (item.kind === 'tool_result') {
    const output = isPlainObject(item.output) ? item.output : undefined
    if (
      hadPresentationDiffs &&
      output &&
      Array.isArray(output.diffs) &&
      serializedBytes(output.diffs) > TIMELINE_DUPLICATE_DIFF_BYTES
    ) {
      const restOutput = { ...output }
      delete restOutput.diffs
      const diffPaths = output.diffs
        .map((entry) => (isPlainObject(entry) && typeof entry.path === 'string' ? entry.path : undefined))
        .filter((path): path is string => Boolean(path))
      return {
        ...item,
        ...(nextMeta !== item.meta ? { meta: nextMeta } : {}),
        output: { ...restOutput, ...(diffPaths.length ? { diffPaths } : {}) }
      }
    }
  }
  return nextMeta !== item.meta ? { ...item, meta: nextMeta } : item
}

function diffPathsFromEntries(diffs: readonly unknown[]): string[] {
  return [...new Set(
    diffs
      .map((entry) => (isPlainObject(entry) && typeof entry.path === 'string' && entry.path.trim() ? entry.path : undefined))
      .filter((path): path is string => Boolean(path))
  )]
}

function stripTerminalCallPresentation(presentation: Record<string, unknown>): Record<string, unknown> {
  if (
    !('diffs' in presentation) &&
    !('fileContent' in presentation) &&
    !('terminals' in presentation) &&
    !('output' in presentation) &&
    !('text' in presentation) &&
    !('content' in presentation)
  ) {
    return presentation
  }
  const rest = { ...presentation }
  const paths = Array.isArray(presentation.diffs) ? diffPathsFromEntries(presentation.diffs) : []
  if (paths.length > 0) {
    if (!Array.isArray(rest.locations) || rest.locations.length === 0) {
      rest.locations = paths.map((path) => ({ path }))
    }
    if (typeof rest.filePath !== 'string' || !rest.filePath) {
      rest.filePath = paths[0]
    }
  }
  delete rest.diffs
  delete rest.fileContent
  delete rest.terminals
  delete rest.output
  delete rest.text
  delete rest.content
  return rest
}

function compactOversizedPresentationDiffs(presentation: Record<string, unknown>): Record<string, unknown> {
  const diffs = presentation.diffs
  if (!Array.isArray(diffs) || diffs.length === 0) return presentation
  if (serializedBytes(diffs) <= TIMELINE_LIST_DIFF_BUDGET_BYTES) return presentation

  const paths = diffPathsFromEntries(diffs)
  const patches: string[] = []
  let patchChars = 0
  let truncated = false
  for (const entry of diffs) {
    if (!isPlainObject(entry) || typeof entry.path !== 'string' || typeof entry.newText !== 'string') continue
    const oldText = typeof entry.oldText === 'string' ? entry.oldText : ''
    if (oldText.length + entry.newText.length > TIMELINE_PATCH_DIFF_MAX_INPUT_CHARS) {
      truncated = true
      continue
    }
    const rawPatch = createTwoFilesPatch(entry.path, entry.path, oldText, entry.newText, '', '', {
      context: 3,
      timeout: 50,
      maxEditLength: 4_000
    })
    if (typeof rawPatch !== 'string') {
      truncated = true
      continue
    }
    const patch = rawPatch.trim()
    if (!patch) continue
    if (patchChars + patch.length > TIMELINE_LIST_PATCH_MAX_CHARS) {
      const remaining = TIMELINE_LIST_PATCH_MAX_CHARS - patchChars
      if (remaining > 256) patches.push(truncateText(patch, remaining))
      truncated = true
      break
    }
    patches.push(patch)
    patchChars += patch.length + 2
  }
  const diffDigest = typeof presentation.diffDigest === 'string'
    ? presentation.diffDigest
    : acpDiffDigestFromDiffs(diffs, presentation.truncated === true)
  const rest = { ...presentation }
  delete rest.diffs
  if (diffDigest) rest.diffDigest = diffDigest
  if (paths.length > 0) {
    if (!Array.isArray(rest.locations) || rest.locations.length === 0) {
      rest.locations = paths.map((path) => ({ path }))
    }
    if (typeof rest.filePath !== 'string' || !rest.filePath) {
      rest.filePath = paths[0]
    }
  }
  if (patches.length > 0 && typeof rest.patch !== 'string') {
    rest.patch = patches.join('\n\n')
  }
  if (truncated || patches.length === 0) {
    rest.truncated = true
  }
  return rest
}

function compactTimelineMeta(meta: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  if (!meta) return undefined
  const next: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(meta)) {
    if (key === 'delegatedTool' && 'toolPresentation' in meta) continue
    if ((key === 'toolPresentation' || key === 'delegatedTool') && isPlainObject(value)) {
      const compact: Record<string, unknown> = { truncated: true }
      for (const field of COMPACT_PRESENTATION_KEYS) {
        if (value[field] !== undefined) compact[field] = value[field]
      }
      next[key] = compact
      continue
    }
    if (serializedBytes(value) <= TIMELINE_ITEM_PREVIEW_CHARS) next[key] = value
  }
  return Object.keys(next).length > 0 ? next : undefined
}

function timelinePreviewItem(item: TurnItem, maxBytes: number): TurnItem {
  const textLimit = Math.max(1_024, Math.min(TIMELINE_ITEM_PREVIEW_CHARS, maxBytes / 2))
  switch (item.kind) {
    case 'user_message':
      return {
        ...item,
        text: truncateText(item.text, textLimit),
        ...(item.displayText ? { displayText: truncateText(item.displayText, textLimit) } : {}),
        attachmentIds: item.attachmentIds?.slice(0, TIMELINE_ARRAY_PREVIEW_ITEMS),
        composerContexts: undefined,
        fileReferences: item.fileReferences?.slice(0, TIMELINE_ARRAY_PREVIEW_ITEMS)
      }
    case 'assistant_text':
    case 'assistant_reasoning':
      return { ...item, text: truncateText(item.text, textLimit) }
    case 'model_context':
    case 'runtime_context_source':
      return item
    case 'tool_call':
      return {
        ...item,
        arguments: { __timelineTruncated: true },
        providerMetadata: undefined,
        meta: compactTimelineMeta(item.meta),
        summary: truncateText(item.summary ?? `${item.toolName} call`, textLimit)
      }
    case 'tool_result':
      return {
        ...item,
        meta: compactTimelineMeta(item.meta),
        output: {
          __timelineTruncated: true,
          preview: truncateText(stringifyPreview(item.output), textLimit)
        }
      }
    case 'approval':
      return {
        ...item,
        summary: truncateText(item.summary, textLimit),
        ...(item.reason ? { reason: truncateText(item.reason, textLimit) } : {})
      }
    case 'user_input':
      return {
        ...item,
        prompt: truncateText(item.prompt, textLimit),
        questions: item.questions.slice(0, TIMELINE_ARRAY_PREVIEW_ITEMS).map((question) => ({
          ...question,
          question: truncateText(question.question, textLimit),
          options: question.options.slice(0, TIMELINE_ARRAY_PREVIEW_ITEMS).map((option) => ({
            label: truncateText(option.label, 1_024),
            description: truncateText(option.description, 4_096)
          }))
        })),
        answers: item.answers?.slice(0, TIMELINE_ARRAY_PREVIEW_ITEMS)
      }
    case 'compaction':
      return {
        ...item,
        summary: truncateText(item.summary, textLimit),
        pinnedConstraints: item.pinnedConstraints
          .slice(0, TIMELINE_ARRAY_PREVIEW_ITEMS)
          .map((value) => truncateText(value, 4_096)),
        sourceItemIds: item.sourceItemIds?.slice(0, TIMELINE_ARRAY_PREVIEW_ITEMS)
      }
    case 'review':
      return {
        ...item,
        reviewText: item.reviewText ? truncateText(item.reviewText, textLimit) : undefined,
        output: undefined
      }
    case 'error':
      return {
        ...item,
        message: truncateText(item.message, textLimit),
        details: { __timelineTruncated: true }
      }
    case 'goal_context':
    case 'interruption_note':
    case 'context_window':
      return item
  }
}

/** Last-resort schema-valid envelope for variants with large nested metadata. */
function minimalTimelineItem(item: TurnItem): TurnItem {
  const marker = '[timeline item truncated]'
  switch (item.kind) {
    case 'user_message':
      return { ...minimalTimelineItemBase(item), kind: item.kind, text: marker }
    case 'assistant_text':
      return { ...minimalTimelineItemBase(item), kind: item.kind, text: marker }
    case 'assistant_reasoning':
      return { ...minimalTimelineItemBase(item), kind: item.kind, text: marker }
    case 'model_context':
    case 'runtime_context_source':
      return item
    case 'tool_call':
      return {
        ...minimalTimelineItemBase(item),
        kind: item.kind,
        toolName: truncateText(item.toolName, 1_024),
        callId: truncateText(item.callId, 1_024),
        toolKind: item.toolKind,
        arguments: { __timelineTruncated: true },
        summary: marker
      }
    case 'tool_result':
      return {
        ...minimalTimelineItemBase(item),
        kind: item.kind,
        toolName: truncateText(item.toolName, 1_024),
        callId: truncateText(item.callId, 1_024),
        toolKind: item.toolKind,
        output: { __timelineTruncated: true },
        isError: item.isError
      }
    case 'approval':
      return {
        ...minimalTimelineItemBase(item),
        kind: item.kind,
        approvalId: truncateText(item.approvalId, 1_024),
        toolName: truncateText(item.toolName, 1_024),
        summary: marker,
        status: item.status
      }
    case 'user_input':
      return {
        ...minimalTimelineItemBase(item),
        kind: item.kind,
        inputId: truncateText(item.inputId, 1_024),
        prompt: marker,
        questions: [],
        status: item.status
      }
    case 'compaction':
      return {
        ...minimalTimelineItemBase(item),
        kind: item.kind,
        summary: marker,
        replacedTokens: item.replacedTokens,
        pinnedConstraints: []
      }
    case 'review':
      return {
        ...minimalTimelineItemBase(item),
        kind: item.kind,
        target: { kind: 'custom', instructions: marker },
        title: truncateText(item.title, 1_024),
        reviewText: marker
      }
    case 'error':
      return {
        ...minimalTimelineItemBase(item),
        kind: item.kind,
        message: marker,
        ...(item.code ? { code: truncateText(item.code, 1_024) } : {}),
        ...(item.severity ? { severity: item.severity } : {})
      }
    case 'goal_context':
      return {
        ...minimalTimelineItemBase(item),
        kind: item.kind,
        role: 'system',
        status: 'completed',
        text: marker
      }
    case 'interruption_note':
      return {
        ...minimalTimelineItemBase(item),
        kind: item.kind,
        role: 'system',
        status: 'completed',
        sourceTurnId: truncateText(item.sourceTurnId, 1_024),
        text: marker
      }
    case 'context_window':
      return {
        ...minimalTimelineItemBase(item),
        kind: item.kind,
        schemaVersion: item.schemaVersion,
        windowId: truncateText(item.windowId, 1_024),
        previousWindowId: item.previousWindowId
          ? truncateText(item.previousWindowId, 1_024)
          : item.previousWindowId,
        reason: item.reason,
        sourceHistoryRevision: item.sourceHistoryRevision,
        splitBefore: item.splitBefore,
        initializationRef: truncateText(item.initializationRef, 1_024),
        operationId: truncateText(item.operationId, 1_024),
        replacedTokens: item.replacedTokens
      }
  }
}

type MinimalTimelineItemBase<T extends TurnItem> = Pick<
  T,
  'id' | 'turnId' | 'threadId' | 'role' | 'status' | 'createdAt' | 'finishedAt'
>

function minimalTimelineItemBase<T extends TurnItem>(item: T): MinimalTimelineItemBase<T> {
  return {
    id: item.id,
    turnId: item.turnId,
    threadId: item.threadId,
    role: item.role,
    status: item.status,
    createdAt: item.createdAt,
    ...(item.finishedAt ? { finishedAt: item.finishedAt } : {})
  } as MinimalTimelineItemBase<T>
}

function truncateText(value: string, maxChars: number): string {
  return value.length <= maxChars
    ? value
    : `${value.slice(0, Math.max(0, maxChars - 24))}\n... [timeline truncated]`
}

function stringifyPreview(value: unknown): string {
  if (typeof value === 'string') return value
  try {
    return JSON.stringify(value)
  } catch {
    return String(value)
  }
}

function serializedBytes(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value), 'utf-8')
}
