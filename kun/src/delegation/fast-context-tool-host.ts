import { makeToolResultItem } from '../domain/item.js'
import type {
  FastContextEvidenceContext,
  FastContextFileBodySummary,
  FastContextPriorDiscovery,
  FastContextPriorRead,
  FastContextRunScope,
  FastContextShortlistAnchor,
  ToolCallLike,
  ToolHost,
  ToolHostContext,
  ToolHostResult
} from '../ports/tool-host.js'
import { FAST_CONTEXT_READ_MAX_CONTENT_BYTES, FAST_CONTEXT_SEARCH_MAX_OUTPUT_BYTES } from '../adapters/tool/builtin-tool-types.js'
import { normalizeToolPath } from '../adapters/tool/builtin-tool-utils.js'
import { fastContextQueryTerms } from '../adapters/tool/fast-context-ranking.js'
import type { FastContextTask } from './fast-context-evidence.js'
import { normalizeFastContextTaskIndexes } from './fast-context-task-indexes.js'

const SOURCE_TOOL_NAMES = new Set(['grep', 'glob', 'read'])
const MAX_PRIOR_DISCOVERIES = 16
const MAX_PRIOR_READS = 32
const MAX_READ_CLUES = 24
const MAX_READ_CLUE_LINES = 200
const MAX_PENDING_SHORTLISTS = 32
const MAX_DISCOVERY_PATHS = 100
const MAX_DISCOVERY_MATCHES = 30
const EXPLICIT_FILE_RE = /(?<![\w/.-])((?:[\w.-]+\/)+[\w.-]+\.[A-Za-z0-9]{1,8})(?![\w/.-])/g
const BARE_FILE_RE = /(?<![\w/.-])([A-Za-z0-9][A-Za-z0-9._-]{2,64}\.(?:ts|tsx|js|jsx|mjs|cjs|mts|cts|py|rs|go|java|kt|swift|json|md|css|html|yml|yaml|sql|sh|ps1|c|h|cpp))(?!\w)/g
const REL_IMPORT_RE = /(?:\bfrom\s*|\bimport\s*(?:\(\s*)?|\brequire\(\s*)['"](\.{1,2}\/[^'"\n]+)['"]/g

type ShortlistRescoreFn = (evidenceContext: FastContextEvidenceContext) => Promise<FastContextShortlistAnchor[]>

type PendingShortlistRecord = {
  readonly sortedTaskIndexes: readonly number[]
  readonly readScopeKey: string
  readonly currentSignature: string
  readonly abortSignal: AbortSignal
  readonly rescore: ShortlistRescoreFn
}

type DiscoveryRecord = {
  readonly signature: string
  readonly readScopeKey: string
  readonly entry: FastContextPriorDiscovery
}

type PriorReadRecord = {
  readonly readScopeKey: string
  readonly entry: FastContextPriorRead
}

const FAST_CONTEXT_TOOL_DESCRIPTIONS: Record<string, string> = {
  glob: [
    'Fast Context candidate-file discovery from a cached workspace file index.',
    'Use this first to locate narrow candidate paths; it returns at most 100 entries ranked by relevance and skips dependency, build, cache, and VCS directories.',
    'Do not use cursor pagination. Every call must include task_indexes for the task(s) it supports.'
  ].join(' '),
  grep: [
    'Fast Context bounded code search, ranked by relevance (path words, definitions, hint paths) rather than path order.',
    'Omit path to let Fast Context choose the scope (hint paths first, then the package that defines a searched identifier); pass a directory, a glob, or path "." to search exactly there.',
    'It returns at most 30 matches (literal or regex), plus a separate evidence_shortlist of up to five distinct files when budget permits. Prefer the shortlist when deciding what to read next; related anchors need not match the pattern.',
    'It skips dependency, build, cache, and VCS directories.',
    'In large workspaces, or after repeated timeouts, a grep without path or glob is refused with code fast_context_scope_required.',
    'Do not use cursor pagination. Every call must include task_indexes for the task(s) it supports.'
  ].join(' '),
  read: [
    'Fast Context local text inspection.',
    'Read only the necessary candidate file range; text output is capped at 200 lines, while binary and image bytes are omitted.',
    'Every call must include task_indexes for the task(s) it supports.'
  ].join(' ')
}

/**
 * Adds durable task attribution only around a Fast Context child. The model's
 * original call (including task_indexes) is persisted before this wrapper runs;
 * the underlying ordinary source tool receives the index-free arguments it
 * already understands.
 */
export function createFastContextToolHost(
  host: ToolHost,
  taskCount: number,
  options: { hintPaths?: readonly string[]; tasks?: readonly FastContextTask[] } = {}
): ToolHost {
  // One scope and one memo per retrieval child run.
  const run: FastContextRunScope = {
    hintPaths: [...(options.hintPaths ?? [])],
    queryTerms: fastContextQueryTerms((options.tasks ?? []).flatMap((task) => [task.title, task.query])),
    timedOutCommands: 0
  }
  const memo = new Map<string, Promise<{ result: ToolHostResult; discoveryId?: number; rescore?: ShortlistRescoreFn }>>()
  const discoveries: DiscoveryRecord[] = []
  const seenReads = new Set<string>()
  const priorReads: PriorReadRecord[] = []
  const bodyCache = new Map<string, Promise<FastContextFileBodySummary | null>>()
  const pendingShortlists = new Map<string, PendingShortlistRecord>()
  const callDiscoveryIds = new Map<string, number>()
  let nextDiscoveryId = 1
  return {
    id: `${host.id}:fast-context`,
    async listTools(context) {
      const tools = await host.listTools(context)
      return tools
        .filter((tool) => SOURCE_TOOL_NAMES.has(tool.name))
        .map((tool) => ({
          ...tool,
          description: FAST_CONTEXT_TOOL_DESCRIPTIONS[tool.name] ?? tool.description,
          inputSchema: withRequiredTaskIndexes(tool.inputSchema, taskCount)
        }))
    },
    async execute(call, context, onUpdate) {
      if (!SOURCE_TOOL_NAMES.has(call.toolName)) {
        return forbiddenToolResult(call, context)
      }
      const sortedTaskIndexes = normalizeFastContextTaskIndexes(call.arguments.task_indexes, taskCount)
      if (!sortedTaskIndexes) return invalidTaskIndexesResult(call, context, taskCount)
      const { task_indexes: _taskIndexes, ...argumentsWithoutTaskIndexes } = call.arguments
      const argsKey = stableStringify(argumentsWithoutTaskIndexes)
      const readScopeKey = stableStringify(context.allowedReadPaths ?? null)
      const currentSignature = `${call.toolName}\u0000${readScopeKey}\u0000${sortedTaskIndexes.join(',')}\u0000${argsKey}`
      const callKey = `${context.turnId}\u0000${call.callId}`
      const evidenceSnapshot = call.toolName === 'grep'
        ? buildEvidenceSnapshot(
          sortedTaskIndexes,
          readScopeKey,
          currentSignature,
          discoveries,
          seenReads,
          priorReads,
          bodyCache,
          options.tasks
        )
        : undefined
      const priorKey = evidenceSnapshot
        ? `:${sortedTaskIndexes.join(',')}:${evidenceSnapshot.priorDiscoveries.map((entry) => entry.id).join(',')}:${evidenceSnapshot.seenReadPaths.size}:${evidenceSnapshot.priorReads?.length ?? 0}`
        : ''
      // The remaining window shrinks each round. Above the source tool's
      // byte ceiling (3 bytes/token), that cannot change the returned page.
      // Keep smaller budgets distinct so cached pages cannot exceed them.
      const maxBytes = call.toolName === 'read' ? FAST_CONTEXT_READ_MAX_CONTENT_BYTES : FAST_CONTEXT_SEARCH_MAX_OUTPUT_BYTES
      const budget = context.sourceResultBudgetTokens === undefined
        ? '' : Math.min(context.sourceResultBudgetTokens, Math.ceil(maxBytes / 3))
      const key = `${call.toolName}\u0000${argsKey}\u0000${budget}\u0000${readScopeKey}${priorKey}`
      const registerBatchState = (discoveryId: number | undefined, rescore: ShortlistRescoreFn | undefined) => {
        if (discoveryId !== undefined) setBounded(callDiscoveryIds, callKey, discoveryId, MAX_PENDING_SHORTLISTS)
        if (call.toolName === 'grep' && rescore) {
          setBounded(pendingShortlists, callKey, {
            sortedTaskIndexes,
            readScopeKey,
            currentSignature,
            abortSignal: context.abortSignal,
            rescore
          }, MAX_PENDING_SHORTLISTS)
        }
      }
      const prior = memo.get(key)
      if (prior) {
        const settled = await prior.catch(() => null)
        if (settled && !isErrorResult(settled.result)) {
          registerBatchState(settled.discoveryId, settled.rescore)
          return reuseResult(settled.result, call, context)
        }
      }
      let capturedRescore: ShortlistRescoreFn | undefined
      const pending = (async () => {
        const result = await host.execute(
          { ...call, arguments: argumentsWithoutTaskIndexes },
          {
            ...context,
            fastContextRun: run,
            ...(call.toolName === 'grep' && options.tasks ? {
              fastContextEvidenceTerms: fastContextQueryTerms(sortedTaskIndexes.flatMap((index) => {
                const task = options.tasks?.[index - 1]
                return task ? [task.title, task.query] : []
              }))
            } : {}),
            ...(evidenceSnapshot ? { fastContextEvidenceContext: evidenceSnapshot } : {}),
            ...(call.toolName === 'grep' ? {
              onFastContextShortlistCapture: (rescore: ShortlistRescoreFn) => {
                capturedRescore = rescore
              }
            } : {})
          },
          onUpdate
        )
        if (isErrorResult(result)) {
          return { result }
        }
        const recorded = recordCompletedSource(
          call.toolName,
          argsKey,
          readScopeKey,
          sortedTaskIndexes,
          argumentsWithoutTaskIndexes,
          result,
          discoveries,
          seenReads,
          priorReads,
          nextDiscoveryId
        )
        nextDiscoveryId = recorded.nextDiscoveryId
        return { result, discoveryId: recorded.discoveryId, rescore: capturedRescore }
      })()
      memo.set(key, pending)
      try {
        const settled = await pending
        if (isErrorResult(settled.result)) {
          if (memo.get(key) === pending) memo.delete(key)
        } else {
          registerBatchState(settled.discoveryId, settled.rescore)
        }
        return settled.result
      } catch (error) {
        if (memo.get(key) === pending) memo.delete(key)
        throw error
      }
    },
    async finalizeToolBatch(entries, context) {
      const records: Array<PendingShortlistRecord | undefined> = []
      const currentDiscoveryIds = new Set<number>()
      let completedSourceCount = 0
      for (const entry of entries) {
        const turnId = entry.result.item.turnId || context.turnId
        const callKey = `${turnId}\u0000${entry.call.callId}`
        records.push(pendingShortlists.get(callKey))
        pendingShortlists.delete(callKey)
        const discoveryId = callDiscoveryIds.get(callKey)
        callDiscoveryIds.delete(callKey)
        if (
          entry.result.item.kind === 'tool_result'
          && entry.result.item.isError !== true
          && SOURCE_TOOL_NAMES.has(entry.call.toolName)
        ) {
          completedSourceCount += 1
          if (discoveryId !== undefined) currentDiscoveryIds.add(discoveryId)
        }
      }
      if (completedSourceCount < 2 || context.abortSignal.aborted) return []
      return Promise.all(entries.map(async (entry, index) => {
        const pending = records[index]
        if (!pending || pending.abortSignal.aborted || context.abortSignal.aborted) return undefined
        if (
          entry.call.toolName !== 'grep'
          || entry.result.item.kind !== 'tool_result'
          || entry.result.item.isError === true
        ) {
          return undefined
        }
        const rawOutput = entry.result.item.output
        if (!rawOutput || typeof rawOutput !== 'object' || Array.isArray(rawOutput)) return undefined
        const outputObj = rawOutput as Record<string, unknown>
        if (outputObj.fast_context !== true) return undefined
        const evidenceSnapshot = buildEvidenceSnapshot(
          pending.sortedTaskIndexes,
          pending.readScopeKey,
          pending.currentSignature,
          discoveries,
          seenReads,
          priorReads,
          bodyCache,
          options.tasks,
          currentDiscoveryIds
        )
        try {
          const shortlist = await pending.rescore(evidenceSnapshot)
          if (pending.abortSignal.aborted || context.abortSignal.aborted) return undefined
          let nextOutput: Record<string, unknown>
          if (shortlist.length > 0) {
            nextOutput = { ...outputObj, evidence_shortlist: shortlist }
          } else {
            const { evidence_shortlist: _dropped, ...rest } = outputObj
            nextOutput = rest
          }
          // Return a shallow clone so memoized ToolHostResult objects are never mutated in place.
          return {
            ...entry.result,
            item: {
              ...entry.result.item,
              output: nextOutput
            }
          }
        } catch {
          // Advisory shortlist finalization falls back to the initial grep result on unexpected error.
          return undefined
        }
      }))
    },
    ...(host.clearReadTracker
      ? { clearReadTracker: (threadId?: string) => host.clearReadTracker?.(threadId) }
      : {})
  }
}

function isErrorResult(result: ToolHostResult): boolean {
  return result.item.kind === 'tool_result' && result.item.isError === true
}

function reuseResult(prior: ToolHostResult, call: ToolCallLike, context: ToolHostContext): ToolHostResult {
  const item = prior.item
  if (item.kind !== 'tool_result') return prior
  const output = item.output && typeof item.output === 'object' && !Array.isArray(item.output)
    ? { ...(item.output as Record<string, unknown>), reused_result: true }
    : item.output
  return {
    item: makeToolResultItem({
      id: `item_${call.callId}`,
      threadId: context.threadId,
      turnId: context.turnId,
      callId: call.callId,
      toolName: call.toolName,
      toolKind: call.toolKind ?? 'tool_call',
      output
    }),
    approved: prior.approved
  }
}

/** Key-order-independent JSON for memo keys. */
function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, entry]) => entry !== undefined)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    return `{${entries.map(([key, entry]) => `${JSON.stringify(key)}:${stableStringify(entry)}`).join(',')}}`
  }
  return JSON.stringify(value) ?? 'null'
}

function forbiddenToolResult(call: ToolCallLike, context: ToolHostContext): ToolHostResult {
  return {
    item: makeToolResultItem({
      id: `item_${call.callId}`,
      threadId: context.threadId,
      turnId: context.turnId,
      callId: call.callId,
      toolName: call.toolName,
      toolKind: call.toolKind ?? 'tool_call',
      output: {
        code: 'fast_context_tool_not_allowed',
        error: 'Fast Context permits only grep, glob, and read.',
        fast_context: true
      },
      isError: true
    }),
    approved: false
  }
}

function withRequiredTaskIndexes(inputSchema: Record<string, unknown>, taskCount: number): Record<string, unknown> {
  const properties = record(inputSchema.properties)
  const required = Array.isArray(inputSchema.required)
    ? inputSchema.required.filter((entry): entry is string => typeof entry === 'string')
    : []
  return {
    ...inputSchema,
    properties: {
      ...properties,
      task_indexes: {
        type: 'array',
        minItems: 1,
        maxItems: taskCount,
        uniqueItems: true,
        items: { type: 'integer', minimum: 1, maximum: taskCount },
        description: `Required Fast Context task indexes from 1 to ${taskCount}; include every task this source call supports.`
      }
    },
    required: [...new Set([...required, 'task_indexes'])]
  }
}

function invalidTaskIndexesResult(
  call: ToolCallLike,
  context: ToolHostContext,
  taskCount: number
): ToolHostResult {
  return {
    item: makeToolResultItem({
      id: `item_${call.callId}`,
      threadId: context.threadId,
      turnId: context.turnId,
      callId: call.callId,
      toolName: call.toolName,
      toolKind: call.toolKind ?? 'tool_call',
      output: {
        code: 'fast_context_task_indexes_required',
        error: `Fast Context source calls require a non-empty unique task_indexes array with integers from 1 to ${taskCount}.`,
        // The invalid call is already persisted as the tool_call. Do not echo
        // an unvalidated (potentially huge or nested) argument into a second
        // durable tool_result and bypass the Fast Context output budget.
        task_indexes_provided: Object.prototype.hasOwnProperty.call(call.arguments, 'task_indexes'),
        fast_context: true
      },
      isError: true
    }),
    approved: false
  }
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {}
}

function coversTasks(required: readonly number[], owners: readonly number[]): boolean {
  return required.every((index) => owners.includes(index))
}

function setBounded<K, V>(map: Map<K, V>, key: K, value: V, limit: number): void {
  if (!map.has(key) && map.size >= limit) {
    const oldest = map.keys().next()
    if (!oldest.done) map.delete(oldest.value)
  }
  map.set(key, value)
}

function firstLines(text: string, maxLines: number): string {
  let pos = -1
  for (let count = 0; count < maxLines; count += 1) {
    pos = text.indexOf('\n', pos + 1)
    if (pos === -1) return text
  }
  return text.slice(0, pos)
}

function extractBoundedMatches(text: string, pattern: RegExp, limit: number): string[] {
  const out: string[] = []
  pattern.lastIndex = 0
  for (const match of text.matchAll(pattern)) {
    const captured = match[1]
    if (!captured) continue
    out.push(captured)
    if (out.length >= limit) break
  }
  return out
}

function buildEvidenceSnapshot(
  sortedTaskIndexes: readonly number[],
  readScopeKey: string,
  excludeSignature: string,
  discoveries: readonly DiscoveryRecord[],
  seenReads: ReadonlySet<string>,
  priorReads: readonly PriorReadRecord[],
  bodyCache: Map<string, Promise<FastContextFileBodySummary | null>>,
  tasks: readonly FastContextTask[] | undefined,
  currentDiscoveryIds?: ReadonlySet<number>
): FastContextEvidenceContext {
  const priorDiscoveries = discoveries
    .filter((item) => item.signature !== excludeSignature && item.readScopeKey === readScopeKey && coversTasks(sortedTaskIndexes, item.entry.taskIndexes))
    .map((item) => item.entry)
  const matchingReads = priorReads
    .filter((item) => item.readScopeKey === readScopeKey && coversTasks(sortedTaskIndexes, item.entry.taskIndexes))
    .map((item) => item.entry)
  const explicitFiles = new Set<string>()
  const bareFileNames = new Set<string>()
  const perTaskTexts: string[] = []
  let testIntent = false
  for (const index of sortedTaskIndexes) {
    const task = tasks?.[index - 1]
    if (!task) continue
    const combined = `${task.title}\n${task.query}`
    perTaskTexts.push(combined)
    if (/测试|单测|测试用例/.test(combined)) testIntent = true
    for (const match of combined.matchAll(EXPLICIT_FILE_RE)) {
      if (match[1]) explicitFiles.add(normalizeToolPath(match[1]))
    }
    for (const match of combined.matchAll(BARE_FILE_RE)) {
      if (match[1]) bareFileNames.add(match[1])
    }
  }
  return {
    priorDiscoveries,
    ...(currentDiscoveryIds && currentDiscoveryIds.size > 0 ? { currentDiscoveryIds } : {}),
    seenReadPaths: new Set(seenReads),
    priorReads: matchingReads,
    explicitFiles: [...explicitFiles],
    bareFileNames: [...bareFileNames],
    testIntent,
    taskText: perTaskTexts.join('\n'),
    perTaskTexts,
    taskIndexes: [...sortedTaskIndexes],
    bodyCache,
    readScopeKey
  }
}

function recordCompletedSource(
  toolName: string,
  argsKey: string,
  readScopeKey: string,
  sortedTaskIndexes: readonly number[],
  args: Record<string, unknown>,
  result: ToolHostResult,
  discoveries: DiscoveryRecord[],
  seenReads: Set<string>,
  priorReads: PriorReadRecord[],
  nextDiscoveryId: number
): { nextDiscoveryId: number; discoveryId?: number } {
  if (result.item.kind !== 'tool_result') return { nextDiscoveryId }
  const output = record(result.item.output)
  if (toolName === 'read') {
    const rawPath = typeof output.relative_path === 'string'
      ? output.relative_path
      : typeof args.path === 'string' && !args.path.startsWith('/')
        ? args.path
        : ''
    const normalized = rawPath ? normalizeToolPath(rawPath) : ''
    if (normalized) {
      seenReads.add(normalized)
      // Retain only bounded relative import specs and bare filenames — never raw read content.
      const window = typeof output.content === 'string' && output.content.length > 0
        ? firstLines(output.content, MAX_READ_CLUE_LINES)
        : ''
      if (priorReads.length >= MAX_PRIOR_READS) priorReads.shift()
      priorReads.push({
        readScopeKey,
        entry: {
          taskIndexes: sortedTaskIndexes,
          path: normalized,
          importSpecs: window ? extractBoundedMatches(window, REL_IMPORT_RE, MAX_READ_CLUES) : [],
          bareFileNames: window ? extractBoundedMatches(window, BARE_FILE_RE, MAX_READ_CLUES) : []
        }
      })
    }
    return { nextDiscoveryId }
  }
  if ((toolName !== 'grep' && toolName !== 'glob') || !Array.isArray(output.matches) || output.matches.length === 0) {
    return { nextDiscoveryId }
  }
  const signature = `${toolName}\u0000${readScopeKey}\u0000${sortedTaskIndexes.join(',')}\u0000${argsKey}`
  const existing = discoveries.find((item) => item.signature === signature)
  if (existing) return { nextDiscoveryId, discoveryId: existing.entry.id }
  const paths: string[] = []
  const seen = new Set<string>()
  const matches: Array<{ relative_path: string; line: number; text: string }> = []
  for (const raw of output.matches) {
    const item = record(raw)
    if (typeof item.relative_path !== 'string' || !item.relative_path) continue
    const path = normalizeToolPath(item.relative_path)
    if (!seen.has(path) && paths.length < MAX_DISCOVERY_PATHS) {
      seen.add(path)
      paths.push(path)
    }
    if (
      toolName === 'grep'
      && matches.length < MAX_DISCOVERY_MATCHES
      && typeof item.line === 'number'
      && Number.isInteger(item.line)
      && item.line > 0
      && typeof item.text === 'string'
    ) {
      matches.push({ relative_path: path, line: item.line, text: item.text })
    }
  }
  if (paths.length === 0) return { nextDiscoveryId }
  if (discoveries.length >= MAX_PRIOR_DISCOVERIES) discoveries.shift()
  const rawArg = typeof args.path === 'string' ? args.path.trim() : ''
  const pathArg = rawArg ? normalizeToolPath(rawArg).replace(/\/+$/, '') : ''
  const discoveryId = nextDiscoveryId
  discoveries.push({
    signature,
    readScopeKey,
    entry: {
      id: discoveryId,
      kind: toolName,
      taskIndexes: sortedTaskIndexes,
      pattern: typeof args.pattern === 'string' ? args.pattern : '',
      literal: args.literal === true,
      pathArg,
      paths,
      matches
    }
  })
  return { nextDiscoveryId: discoveryId + 1, discoveryId }
}
