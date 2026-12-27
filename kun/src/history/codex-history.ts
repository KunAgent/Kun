import { frozenOpenCode, subreferenceOpenCode, relinkOpenCode, createOpenCodeReference, inspectOpenCode } from './opencode-history.js'
import { projectOpenCodeRecord } from './opencode-projection.js'
import { historySourceAdapter } from './history-source-adapter.js'
import { createHash } from 'node:crypto'
import { resolve } from 'node:path'
import type { z } from 'zod'
import type { ItemHistoryContentSchema } from '../contracts/item-history.js'
import type { TurnItem } from '../contracts/items.js'
import { TurnSchema, type Turn } from '../contracts/turns.js'
import {
  HistoryReferenceSchema, type HistoryReference, type HistorySourceStatus,
  type CodexSessionSummary, type HistoryCutoff, type HistorySourceProvider, type OpenCodeSource
} from '../contracts/history-reference.js'
import { type CodexIndex, type IndexedItem, type IndexedTurn } from './codex-index.js'
import { HistorySourceError, readCodexLines, validateSourceFile } from './codex-jsonl.js'
import { clipped, toTurnItem, type ItemContent } from './codex-projection.js'
import { isCodexPath, summarizeCodexFile, resolveCodexParentPath } from './codex-discovery.js'
import { getCachedCodexIndex } from './codex-index-cache.js'
import { historyTargetPage, resolveHistoryTargetRange, type HistoryTarget } from './codex-history-target.js'

export { discoverCodexSessions } from './codex-discovery.js'
export { HistorySourceError } from './codex-jsonl.js'
export { readSourceHistory } from './codex-history-tool.js'

export interface HistoryPageOptions {
  threadId: string
  cursor?: string
  limit?: number
  turnId?: string
  itemId?: string
  contentOffset?: number
  target?: boolean
  anchorItemId?: string
  targetCursor?: string
}
export interface HistoryPage {
  turns: Turn[]
  nextCursor?: string
  hasMore: boolean
  itemCount: number
  itemBytes: number
  status: HistorySourceStatus
  warnings: string[]
  content?: z.infer<typeof ItemHistoryContentSchema>
  target?: HistoryTarget
}
export interface HistoryPointer { turn: IndexedTurn; item: IndexedItem; id: string; turnIndex: number }

export async function inspectCodexSession(path: string, provider: HistorySourceProvider = 'codex', locator: { sessionId?: string; sourceKind?: OpenCodeSource['kind'] } = {}): Promise<{
  session: CodexSessionSummary; cutoffs: HistoryCutoff[]; warnings: string[]
}> {
  if (provider === 'opencode') {
    const { reference: _reference, ...inspected } = await inspectOpenCode(path, locator.sessionId, locator.sourceKind)
    return inspected
  }
  assertPath(path)
  const index = await historySourceAdapter(provider).index(path)
  const session = provider === 'codex' ? await summarizeCodexFile(path) : { sessionId: index.sessionId, path: index.path, title: index.title, workspace: index.workspace, updatedAt: index.updatedAt, archived: false }
  return {
    session: { ...session, title: index.title, workspace: index.workspace },
    cutoffs: index.turns.filter((turn) => turn.complete).map((turn) => ({
      turnId: turn.id, createdAt: turn.createdAt, workspace: turn.workspace, label: turn.label
    })), warnings: index.warnings
  }
}

function assertPath(path: string): void {
  if (!isCodexPath(path)) throw new HistorySourceError('partial', 'Select a source .jsonl or .jsonl.zst history file.')
}

export async function createHistoryReference(path: string, cutoffTurnId?: string, provider: HistorySourceProvider = 'codex', locator: { sessionId?: string; sourceKind?: OpenCodeSource['kind'] } = {}): Promise<HistoryReference> {
  if (provider === 'opencode') return createOpenCodeReference(path, locator.sessionId, locator.sourceKind, cutoffTurnId)
  assertPath(path)
  const index = await historySourceAdapter(provider).index(path)
  const cutoff = cutoffTurnId
    ? index.turns.find((turn) => turn.id === cutoffTurnId && turn.complete)
    : [...index.turns].reverse().find((turn) => turn.complete)
  if (!cutoff) throw new HistorySourceError('partial', 'No completed source turn is available at the selected branch point.')
  return referenceFromIndex(index, cutoff, provider)
}

/** Preview can display an unfinished tail without making it a valid branch cutoff. */
export async function createHistoryPreviewReference(path: string, provider: HistorySourceProvider, locator: { sessionId?: string; sourceKind?: OpenCodeSource['kind'] } = {}): Promise<HistoryReference | undefined> {
  if (provider === 'opencode') return (await inspectOpenCode(path, locator.sessionId, locator.sourceKind)).reference
  const index = await historySourceAdapter(provider).index(path)
  const last = index.turns.at(-1)
  return last ? referenceFromIndex(index, last, provider) : undefined
}

export function referenceFromIndex(index: CodexIndex, cutoff: IndexedTurn, provider: HistorySourceProvider): HistoryReference {
  const primary = cutoff.filePath === index.path ? cutoff.boundary : index.files.find((file) => file.path === index.path)
  if (!primary) throw new HistorySourceError('partial', 'The history source has no complete records.')
  const files = [primary, ...index.files.filter((file) => file.path !== index.path)]
  const identity = JSON.stringify({ ...(provider === 'codex' ? {} : { provider }), sessionId: index.sessionId, cutoff: cutoff.id,
    files: files.map(({ sessionId, byteLength, sha256 }) => ({ sessionId, byteLength, sha256 })) })
  return HistoryReferenceSchema.parse({
    id: `history_${createHash('sha256').update(identity).digest('hex').slice(0, 32)}`,
    provider, sessionId: index.sessionId, title: index.title,
    workspace: cutoff.workspace, createdAt: new Date().toISOString(), cutoffTurnId: cutoff.id,
    files, parserVersion: 1, warnings: index.warnings
  })
}

/** Branch from the original fixed prefix, even when Codex later rolls back that turn. */
export async function createHistorySubreference(reference: HistoryReference, cutoffTurnId: string): Promise<HistoryReference> {
  if (reference.provider === 'opencode') return subreferenceOpenCode(reference, cutoffTurnId)
  const index = await frozenHistoryIndex(reference)
  const cutoff = index.turns.find((turn) => turn.id === cutoffTurnId && turn.complete)
  if (!cutoff) throw new HistorySourceError('partial', 'The selected completed turn is outside this branch history.')
  index.files = reference.files
  return referenceFromIndex(index, cutoff, reference.provider)
}

export async function frozenHistoryIndex(reference: HistoryReference): Promise<CodexIndex> {
  if (reference.provider === 'opencode') return (await frozenOpenCode(reference)).index
  return getCachedCodexIndex(reference, () => buildFrozenHistoryIndex(reference))
}

async function buildFrozenHistoryIndex(reference: HistoryReference): Promise<CodexIndex> {
  const primary = reference.files[0]
  for (const file of reference.files) await validateSourceFile(file)
  const index = await historySourceAdapter(reference.provider).index(primary.path, {
    byteLimit: primary.byteLength,
    parentLimits: new Map(reference.files.slice(1).map((file) => [resolve(file.path), file.byteLength])),
    parentPaths: new Map(reference.files.slice(1).map((file) => [file.sessionId, resolve(file.path)]))
  })
  if (index.sessionId !== reference.sessionId) throw new HistorySourceError('changed', 'The history source session identity changed.')
  for (const file of reference.files) {
    const actual = index.files.find((entry) => resolve(entry.path) === resolve(file.path))
    if (!actual || actual.sha256 !== file.sha256 || actual.byteLength !== file.byteLength) {
      throw new HistorySourceError('changed', 'Source history changed while it was being read.')
    }
  }
  const position = index.turns.findIndex((turn) => turn.id === reference.cutoffTurnId)
  if (position < 0) throw new HistorySourceError('partial', 'The selected source branch point is unavailable.')
  index.turns = index.turns.slice(0, position + 1)
  index.warnings = [...new Set([...reference.warnings, ...index.warnings])]
  return index
}

export function historyPointers(index: CodexIndex): HistoryPointer[] {
  return index.turns.flatMap((turn, turnIndex) => turn.items.map((item) => ({
    turn, item, turnIndex, id: `${turn.id}:item:${item.ordinal}`
  })))
}

/** Hydrates selected records only. Every source is fingerprinted again before results escape. */
export async function hydrateHistory(
  reference: HistoryReference, pointers: HistoryPointer[], transform?: (item: ItemContent, pointer: HistoryPointer) => ItemContent | undefined,
  signal?: AbortSignal
): Promise<Map<string, ItemContent>> {
  const values = new Map<string, ItemContent>()
  if (reference.provider === 'opencode') {
    const { index } = await frozenOpenCode(reference)
    for (const pointer of pointers) {
      const item = projectOpenCodeRecord(index.records[pointer.item.offset] ?? {})[pointer.item.blockIndex ?? 0]
      if (!item) throw new HistorySourceError('changed', 'The referenced OpenCode record is unavailable.')
      const value = transform ? transform(item, pointer) : boundContent(item)
      if (value) values.set(pointer.id, value)
    }
    return values
  }
  const orderedFiles = [...reference.files].sort((a, b) => pointers.findIndex((pointer) => pointer.turn.filePath === a.path) - pointers.findIndex((pointer) => pointer.turn.filePath === b.path))
  for (const file of orderedFiles) {
    const selected = new Map<number, HistoryPointer[]>()
    for (const pointer of pointers.filter((entry) => resolve(entry.turn.filePath) === resolve(file.path))) {
      selected.set(pointer.item.offset, [...(selected.get(pointer.item.offset) ?? []), pointer])
    }
    if (!selected.size) continue
    let sha256 = ''
    let byteLength = 0
    for await (const line of readCodexLines(file.path, file.byteLength, { selected, signal })) {
      sha256 = line.sha256
      byteLength = line.end
      const matches = selected.get(line.offset)
      if (!matches) continue
      const projected = historySourceAdapter(reference.provider).project(line.value, true)
      for (const pointer of matches) {
        const item = projected[pointer.item.blockIndex ?? 0]
        if (!item) throw new HistorySourceError('changed', 'A source history record changed during reading.')
        if (item.kind === 'tool_call' && pointer.item.missingResult) item.summary = 'Read-only source tool call; result was not recorded.'
        if (item.kind === 'tool_result' && pointer.item.toolName) item.toolName = pointer.item.toolName
        const transformed = transform ? transform(item, pointer) : boundContent(item)
        if (transformed) values.set(pointer.id, transformed)
      }
    }
    if (byteLength !== file.byteLength || sha256 !== file.sha256) {
      throw new HistorySourceError('changed', 'Source history changed while it was being read.')
    }
  }
  return values
}

function boundContent(item: ItemContent): ItemContent {
  if ('text' in item) return { ...item, text: clipped(item.text) }
  if (item.kind === 'tool_result' && typeof item.output === 'string') return { ...item, output: clipped(item.output) }
  if (item.kind === 'tool_call') {
    const text = JSON.stringify(item.arguments)
    if (text.length > 16_384) return { ...item, arguments: { sourcePreview: clipped(text) } }
  }
  return item
}

export function historyCursor(reference: Pick<HistoryReference, 'id'>, position: number): string {
  return Buffer.from(JSON.stringify({ reference: reference.id, position })).toString('base64url')
}
export function parseHistoryCursor(reference: Pick<HistoryReference, 'id'>, cursor: string | undefined, fallback: number): number {
  if (!cursor) return fallback
  try {
    const value = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as { reference?: unknown; position?: unknown }
    if (value.reference !== reference.id || typeof value.position !== 'number' || !Number.isSafeInteger(value.position) || value.position < 0) throw new Error()
    return value.position
  } catch { throw new HistorySourceError('partial', 'Invalid Source history cursor for this branch.') }
}

export async function readHistoryPage(reference: HistoryReference, options: HistoryPageOptions): Promise<HistoryPage> {
  try {
    const index = await frozenHistoryIndex(reference)
    return await pageFromIndex(reference, index, options, (selected, transform) => hydrateHistory(reference, selected, transform))
  } catch (error) {
    const status = error instanceof HistorySourceError ? error.status
      : (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : 'partial'
    return { turns: [], hasMore: false, itemCount: 0, itemBytes: 0, status,
      warnings: [error instanceof Error ? error.message : 'Unable to read Source history.'] }
  }
}

export type PageHydrator = (selected: HistoryPointer[], transform: (item: ItemContent) => ItemContent) => Promise<Map<string, ItemContent>>

/** Preview reuses page limits and projection without creating or persisting a branch. */
export async function pageFromIndex(reference: Pick<HistoryReference, 'id'>, index: CodexIndex,
  options: HistoryPageOptions, hydrate: PageHydrator): Promise<HistoryPage> {
  const simple = !options.turnId && !options.itemId
  let pointers = simple ? [] : historyPointers(index)
  if (options.turnId) pointers = pointers.filter((pointer) => pointer.turn.id === options.turnId)
  if (options.itemId) pointers = pointers.filter((pointer) => pointer.id === options.itemId)
  const limit = Math.min(100, Math.max(1, options.limit ?? 50))
  const target = options.target && options.turnId ? resolveHistoryTargetRange({
    reference, turnId: options.turnId, itemIds: pointers.map((pointer) => pointer.id), limit,
    itemId: options.anchorItemId, cursor: options.targetCursor
  }) : undefined
  const count = simple ? index.turns.reduce((n, turn) => n + turn.items.length, 0) : pointers.length
  let end = target?.end ?? Math.min(count, parseHistoryCursor(reference, options.cursor, count))
  let start = target?.start ?? Math.max(0, end - limit)
  let selected = pointers.slice(start, end)
  // Allocate only the requested pointers for the common untargeted timeline.
  if (simple) {
    let base = 0
    for (let turnIndex = 0; turnIndex < index.turns.length && base < end; turnIndex++) {
      const turn = index.turns[turnIndex]!
      for (let i = Math.max(0, start - base); i < turn.items.length && base + i < end; i++) {
        const item = turn.items[i]!
        selected.push({ turn, item, turnIndex, id: `${turn.id}:item:${item.ordinal}` })
      }
      base += turn.items.length
    }
  }
  const offset = Math.max(0, Math.floor(options.contentOffset ?? 0))
  let content: HistoryPage['content']
  const values = await hydrate(selected, (item) => {
    if (options.itemId) {
      const field = 'text' in item ? 'text' : item.kind === 'tool_call' ? 'arguments' : 'output'
      const raw = 'text' in item ? item.text : item.kind === 'tool_call'
        ? JSON.stringify(item.arguments, null, 2) : typeof item.output === 'string' ? item.output : JSON.stringify(item.output)
      const endOffset = Math.min(raw.length, offset + 16_384)
      content = { itemId: options.itemId, field, text: raw.slice(offset, endOffset), offset,
        ...(endOffset < raw.length ? { nextOffset: endOffset } : {}), totalChars: raw.length }
    }
    if ('text' in item) return { ...item, text: clipped(item.text.slice(offset)) }
    if (item.kind === 'tool_result' && typeof item.output === 'string') return { ...item, output: clipped(item.output.slice(offset)) }
    return boundContent(item)
  })
  const itemBase = (pointer: HistoryPointer) => ({
    id: pointer.id, turnId: pointer.turn.id, threadId: options.threadId, createdAt: pointer.turn.createdAt,
    sourceHistoryOrder: { referenceId: reference.id, turnIndex: pointer.turnIndex, itemIndex: pointer.item.ordinal }
  })
  const itemSize = (pointer: HistoryPointer): number => {
    const projected = values.get(pointer.id)
    return projected ? Buffer.byteLength(JSON.stringify(toTurnItem(projected, itemBase(pointer))), 'utf8') : 0
  }
  const maxBytes = 4 * 1024 * 1024 - 64 * 1024
  if (target) {
    let budgetBytes = selected.reduce((total, pointer) => total + itemSize(pointer), 0)
    const anchor = target.anchor ?? end - 1
    while (budgetBytes > maxBytes && end - start > 1) {
      if (anchor - start >= end - 1 - anchor && start < anchor) budgetBytes -= itemSize(pointers[start++]!)
      else budgetBytes -= itemSize(pointers[--end]!)
    }
    if (budgetBytes > maxBytes) throw new HistorySourceError('partial', 'The requested record exceeds the history page budget.')
    selected = pointers.slice(start, end)
  } else {
    let budgetBytes = 0
    let accepted = 0
    for (const pointer of [...selected].reverse()) {
      const bytes = itemSize(pointer)
      if (budgetBytes + bytes > maxBytes) break
      budgetBytes += bytes
      accepted += 1
    }
    if (!accepted && selected.length) throw new HistorySourceError('partial', 'The requested record exceeds the history page budget.')
    selected = selected.slice(selected.length - accepted)
    start = end - selected.length
  }
  const turns: Turn[] = []
  let itemBytes = 0
  let itemCount = 0
  for (const pointer of selected) {
    const content = values.get(pointer.id)
    if (!content) continue
    const item: TurnItem = toTurnItem(content, itemBase(pointer))
    itemBytes += Buffer.byteLength(JSON.stringify(item), 'utf8')
    itemCount += 1
    let turn = turns.at(-1)
    if (!turn || turn.id !== pointer.turn.id) {
      turn = TurnSchema.parse({ id: pointer.turn.id, threadId: options.threadId, status: pointer.turn.complete ? 'completed' : 'aborted',
        prompt: pointer.turn.label, createdAt: pointer.turn.createdAt, finishedAt: pointer.turn.createdAt })
      turns.push(turn)
    }
    turn.items.push(item)
  }
  return { turns, hasMore: start > 0, ...(start > 0 ? { nextCursor: historyCursor(reference, start) } : {}),
    ...(target && options.turnId ? { target: historyTargetPage({ reference, turnId: options.turnId,
      itemId: options.anchorItemId, count: pointers.length, start, end, limit }) } : {}),
    itemCount, itemBytes, ...(content ? { content } : {}), status: index.warnings.length ? 'partial' : 'available', warnings: index.warnings }
}

export async function relinkHistoryReference(reference: HistoryReference, path: string): Promise<HistoryReference> {
  if (reference.provider === 'opencode') return relinkOpenCode(reference, path)
  assertPath(path)
  const files = reference.files.map((file, position) => position === 0 ? { ...file, path: resolve(path) } : file)
  await validateSourceFile(files[0])
  for (let index = 1; index < files.length; index += 1) {
    try { await validateSourceFile(files[index]) } catch (error) {
      if (!(error instanceof HistorySourceError) || error.status !== 'missing') throw error
      const relocated = await resolveCodexParentPath(path, files[index].sessionId)
      if (!relocated) throw error
      files[index] = { ...files[index], path: relocated }
      await validateSourceFile(files[index])
    }
  }
  const candidate = { ...reference, files }
  await frozenHistoryIndex(candidate)
  return candidate
}

/** For explicit attachment reads only; callers must not persist this transient record. */
export async function readHistorySourceRecord(reference: HistoryReference, itemId: string): Promise<{
  record: Record<string, unknown>; sourcePath: string; workspace: string
} | undefined> {
  if (reference.provider === 'opencode') {
    const { index } = await frozenOpenCode(reference)
    const pointer = historyPointers(index).find((entry) => entry.id === itemId)
    return pointer ? { record: index.records[pointer.item.offset], sourcePath: reference.source.path, workspace: pointer.turn.workspace } : undefined
  }
  const index = await frozenHistoryIndex(reference)
  const pointer = historyPointers(index).find((entry) => entry.id === itemId)
  if (!pointer) return undefined
  const file = reference.files.find((entry) => entry.path === pointer.turn.filePath)
  if (!file) return undefined
  let record: Record<string, unknown> | undefined
  let workspace = pointer.turn.workspace
  let sourceWorkspace = workspace
  let digest = ''
  let bytes = 0
  for await (const line of readCodexLines(file.path, file.byteLength)) {
    if (reference.provider === 'claude-code' && typeof line.value.cwd === 'string') sourceWorkspace = line.value.cwd
    if (line.value.type === 'session_meta' || line.value.type === 'turn_context') {
      const payload = line.value.payload as { cwd?: unknown } | undefined
      if (typeof payload?.cwd === 'string') sourceWorkspace = payload.cwd
    }
    if (line.offset === pointer.item.offset) { record = line.value; workspace = sourceWorkspace }
    digest = line.sha256
    bytes = line.end
  }
  if (bytes !== file.byteLength || digest !== file.sha256) throw new HistorySourceError('changed', 'Source history changed while reading the attachment.')
  return record ? { record, sourcePath: file.path, workspace } : undefined
}
