import { z } from 'zod'
import type { TurnItem } from '../contracts/items.js'
import { fastContextIdentifierOf } from '../adapters/tool/fast-context-symbols.js'
import { MAX_EVIDENCE_PER_TASK, TaskEvidence, type SourceHit } from './fast-context-selection.js'
import { normalizeFastContextTaskIndexes } from './fast-context-task-indexes.js'

export const FastContextTaskSchema = z.object({
  title: z.string().trim().min(1).max(240),
  query: z.string().trim().min(1).max(4_000)
}).strict()
export type FastContextTask = z.infer<typeof FastContextTaskSchema>

const FastContextRangeSchema = z.tuple([
  z.number().int().positive(),
  z.number().int().positive()
])

export const FastContextEvidenceSchema = z.object({
  path: z.string().min(1).max(1_024),
  ranges: z.array(FastContextRangeSchema).min(1).max(8),
  excerpt: z.string().max(360).optional(),
  reason: z.string().max(240).optional()
}).strict()
export type FastContextEvidence = z.infer<typeof FastContextEvidenceSchema>

export const FastContextEvidenceTaskSchema = z.object({
  index: z.number().int().nonnegative(),
  title: z.string().min(1).max(240),
  query: z.string().min(1).max(4_000),
  evidence: z.array(FastContextEvidenceSchema).max(MAX_EVIDENCE_PER_TASK),
  conclusion: z.string().max(700).optional(),
  uncertainties: z.array(z.string().min(1).max(360)).max(4)
}).strict()
export type FastContextEvidenceTask = z.infer<typeof FastContextEvidenceTaskSchema>

// Only these terminal runtime codes can be salvaged. Report-only gaps must
// never widen the recovery allowlist for failed turns.
export const RecoverableFastContextFailure = z.enum([
  'model_empty_response', 'empty_post_tool_continuation', 'tool_loop_suppressed', 'turn_step_limit',
  'fast_context_synthesis_violation'
])
export const FastContextPartialReason = z.enum([
  ...RecoverableFastContextFailure.options, 'no_source_evidence', 'incomplete_task_evidence', 'missing_synthesis'
])

const count = z.number().int().nonnegative()
const FastContextCallStatsSchema = z.object({
  requestedCalls: count,
  executedCalls: count,
  reusedCalls: count,
  suppressedCalls: count,
  rejectedCalls: count,
  failedCalls: count,
  synthesisViolation: z.boolean()
}).strict()
export type FastContextCallStats = z.infer<typeof FastContextCallStatsSchema>

export const FastContextEvidencePackSchema = z.object({
  version: z.literal(1),
  partialReason: FastContextPartialReason.optional(),
  callStats: FastContextCallStatsSchema.optional(),
  tasks: z.array(FastContextEvidenceTaskSchema).min(1).max(4),
  uncertainties: z.array(z.string().min(1).max(360)).max(6)
}).strict()
export type FastContextEvidencePack = z.infer<typeof FastContextEvidencePackSchema>

const MAX_LEXICAL_HINT_ENTRIES = 16

type SourceCallEvidence = {
  evidence: Iterable<SourceHit>
  candidates?: unknown[]
  toolName: 'grep' | 'glob' | 'read'
  args: Record<string, unknown>
  uncertainties: string[]
  taskIndexes?: number[]
  taskIndexesProvided: boolean
}

/**
 * Converts completed managed source-tool calls into a compact, renderer-safe
 * evidence pack. It intentionally never serializes raw tool stdout or the
 * child's full conversation history into the parent tool result.
 */
export function buildFastContextEvidencePack(input: {
  tasks: readonly FastContextTask[]
  items: readonly TurnItem[]
  turnId: string
  summary?: string
  failure?: string
  includePriorTurns?: boolean
}): FastContextEvidencePack {
  const collected = collectEvidence(input.items, input.turnId, input.tasks.length, input.includePriorTurns)
  const conclusions = taskConclusions(input.summary, input.tasks.length)
  const assignments = assignEvidence(input.tasks, collected.calls)
  const tasks = input.tasks.map((task, index) => {
    const { evidence, coverage, uncertainties } = assignments.tasks[index]!
    const conclusion = coverage.lines ? conclusions.get(index) : undefined
    if (!coverage.lines) {
      uncertainties.unshift(evidence.length
        ? 'Only indirect source hints were found. Verify these files before drawing conclusions.'
        : 'No source-tool evidence could be confidently associated with this task.')
    } else if (input.summary !== undefined && !conclusion) {
      uncertainties.unshift('No final conclusion was supplied for this task.')
    }
    return {
      index, title: task.title, query: task.query, evidence,
      ...(conclusion ? { conclusion } : {}),
      uncertainties: boundedMessages(uncertainties, 4)
    }
  })
  const covered = assignments.tasks.filter(task => task.coverage.lines > 0).length
  const partialReason = !covered ? 'no_source_evidence'
    : covered < tasks.length ? 'incomplete_task_evidence'
      : tasks.some(task => !task.conclusion) ? 'missing_synthesis' : undefined
  return {
    version: 1, tasks,
    ...(partialReason ? { partialReason } : {}),
    ...(collected.stats.requestedCalls ? { callStats: collected.stats } : {}),
    uncertainties: boundedMessages([
      input.failure ?? '',
      ...(collected.stats.rejectedCalls ? ['Source request rejected before execution: check the tool name and task_indexes.'] : []),
      ...assignments.unattributedUncertainties,
      ...(collected.calls.length ? [] : ['No completed grep, glob, or read result was available for this retrieval run.'])
    ], 6)
  }
}

function boundedMessages(values: string[], limit: number): string[] {
  return [...new Set(values.map(value => compact(value, 360)).filter(Boolean))].slice(0, limit)
}

function collectEvidence(items: readonly TurnItem[], turnId: string, taskCount: number, includePriorTurns = false) {
  const stats: FastContextCallStats = {
    requestedCalls: 0, executedCalls: 0, reusedCalls: 0, suppressedCalls: 0,
    rejectedCalls: 0, failedCalls: 0, synthesisViolation: false
  }
  const results = new Map<string, Extract<TurnItem, { kind: 'tool_result' }>>()
  for (const item of items) {
    if (item.turnId !== turnId && !includePriorTurns) continue
    if (item.kind === 'error' && item.code === 'fast_context_synthesis_violation') stats.synthesisViolation = true
    if (item.kind === 'tool_result') results.set(`${item.turnId}:${item.callId}`, item)
  }
  const calls: SourceCallEvidence[] = []
  for (const call of items) {
    if ((call.turnId !== turnId && !includePriorTurns) || call.kind !== 'tool_call') continue
    stats.requestedCalls++
    const result = results.get(`${call.turnId}:${call.callId}`)
    if (!result || result.toolName !== call.toolName) continue
    const output = record(result.output)
    if (result.meta?.toolCallSuppressed === true || (result.isError && result.id === `item_${call.callId}_storm`)) {
      stats.suppressedCalls++
      // Older runs only recorded this distinction in the suppression reason.
      if (text(output?.error).startsWith('Tool calls are disabled during final-answer recovery;')) {
        stats.synthesisViolation = true
      }
      continue
    }
    if (result.status !== 'completed' && result.status !== 'failed') continue
    const failed = result.isError || result.status !== 'completed'
    if (!isSourceTool(call.toolName) || output?.code === 'fast_context_task_indexes_required' ||
      output?.code === 'fast_context_tool_not_allowed') {
      stats.rejectedCalls++
      continue
    }
    if (!failed && output?.reused_result === true) {
      stats.reusedCalls++
    } else {
      stats.executedCalls++
      if (failed) stats.failedCalls++
    }
    const indexes = normalizeFastContextTaskIndexes(call.arguments.task_indexes, taskCount)?.map(index => index - 1)
    const candidates = !failed && call.toolName === 'glob' ? record(result.output)?.matches : undefined
    calls.push({
      evidence: failed ? [] : evidenceFromResult(call.toolName, call.arguments, result.output),
      ...(Array.isArray(candidates) ? { candidates } : {}),
      toolName: call.toolName,
      args: call.arguments,
      uncertainties: [
        ...outputUncertainties(call.toolName, result.output),
        ...(failed ? [sourceErrorUncertainty(call.toolName, result.output)] : [])
      ],
      ...(indexes ? { taskIndexes: indexes } : {}),
      taskIndexesProvided: hasTaskIndexes(call.arguments)
    })
  }
  return { calls, stats }
}

/** Use the same attribution and selection as delivery. Keep only scalar
 * progress signals, never paths, source excerpts or model-supplied text. */
export function fastContextCoverage(
  items: readonly TurnItem[], turnId: string, taskCount: number, tasks?: readonly FastContextTask[]
) {
  const scopes = tasks?.length === taskCount ? tasks : Array.from({ length: taskCount }, () => ({ title: '', query: '' }))
  const { calls } = collectEvidence(items, turnId, taskCount)
  const perTask = assignEvidence(scopes, calls).tasks.map(task => task.coverage)
  return {
    perTask,
    citations: perTask.reduce((n, task) => n + task.lines, 0),
    candidates: perTask.reduce((n, task) => n + task.candidates, 0),
    missing: perTask.flatMap((task, i) => task.lines ? [] : [i + 1])
  }
}

function isSourceTool(name: string): name is 'grep' | 'glob' | 'read' {
  return name === 'grep' || name === 'glob' || name === 'read'
}

function* evidenceFromResult(
  toolName: 'grep' | 'glob' | 'read',
  args: Record<string, unknown>,
  output: unknown
): Iterable<SourceHit> {
  const value = record(output)
  if (!value) return
  if (toolName === 'grep') yield* grepEvidence(value, args)
  if (toolName === 'read') yield* readEvidence(value, args)
  // Glob establishes candidates but has no defensible source line range.
}

function* grepEvidence(value: Record<string, unknown>, args: Record<string, unknown>): Iterable<SourceHit> {
  const pattern = text(args.pattern)
  const identifier = fastContextIdentifierOf(pattern, args.literal === true) ?? undefined
  const shortlist = value.fast_context === true && Array.isArray(value.evidence_shortlist)
    ? value.evidence_shortlist.slice(0, 5) : []
  for (const candidate of shortlist) {
    const entry = record(candidate)
    const path = pathFrom(entry)
    const line = positive(entry?.line)
    const excerpt = text(entry?.text)
    const source = entry?.source
    if (!path || !line || !excerpt || (source !== 'grep' && source !== 'related_line' && source !== 'related_file')) continue
    yield {
      source, identifier,
      evidence: {
        path, ranges: [[line, line]], excerpt: compact(excerpt, 360),
        reason: source === 'grep' ? 'Ranked grep match' : 'Related source line (not a grep match)'
      }
    }
  }
  const matches = Array.isArray(value.matches) ? value.matches : []
  for (const match of matches) {
    const entry = record(match)
    const path = pathFrom(entry, value) || pathFrom(args)
    const line = positive(entry?.line_number) ?? positive(entry?.line)
    if (!entry || !path || !line) continue
    yield {
      source: 'grep', identifier,
      evidence: {
        path, ranges: [[line, line]],
        ...(text(entry.text) ? { excerpt: compact(text(entry.text), 360) } : {}),
        reason: pattern ? `grep match for ${compact(pattern, 160)}` : 'grep match'
      }
    }
  }
}

function readEvidence(value: Record<string, unknown>, args: Record<string, unknown>): SourceHit[] {
  const path = pathFrom(value) || pathFrom(args)
  const start = positive(value.start_line)
  const end = positive(value.end_line)
  const excerpt = text(value.content)
  // Reads past EOF or over the byte budget can have a start_line without
  // containing any source. They must not unlock extra rounds or recovery.
  if (!path || !start || !excerpt || value.first_line_exceeds_limit === true ||
    (value.end_line !== undefined && (!end || end < start))) return []
  return [{
    source: 'read',
    evidence: { path, ranges: [[start, end ?? start]], excerpt, reason: 'local file read' }
  }]
}

function assignEvidence(tasks: readonly FastContextTask[], calls: readonly SourceCallEvidence[]) {
  const assignments = tasks.map(task => new TaskEvidence(task, words(`${task.title} ${task.query}`)))
  const unattributedUncertainties: string[] = []
  for (const call of calls) {
    const bound = call.taskIndexes
    if (call.taskIndexesProvided && !bound) {
      unattributedUncertainties.push(...call.uncertainties, 'Source call had invalid task_indexes; task attribution was withheld.')
      continue
    }
    if (bound && call.candidates) {
      const narrow = bound.length === 1 && call.candidates.length <= MAX_EVIDENCE_PER_TASK
      for (const candidate of call.candidates) {
        const path = pathFrom(record(candidate))
        for (const index of bound) assignments[index]!.discover(path, narrow)
      }
    }
    const hintEntries: FastContextEvidence[] = []
    for (const hit of call.evidence) {
      if (!bound && call.uncertainties.length && hintEntries.length < MAX_LEXICAL_HINT_ENTRIES) hintEntries.push(hit.evidence)
      const owners = bound ?? indices(bestTaskIndex(tasks, searchableEvidence(hit.evidence)))
      for (const index of owners) assignments[index]!.add(hit, bound?.length ?? tasks.length + 1)
    }
    if (call.uncertainties.length === 0) continue
    const assignedTaskIndexes = bound ?? indices(bestTaskIndex(tasks, searchableCall(call.toolName, call.args, hintEntries)))
    if (assignedTaskIndexes.length === 0) unattributedUncertainties.push(...call.uncertainties)
    else for (const assignedTaskIndex of assignedTaskIndexes) {
      assignments[assignedTaskIndex]!.uncertainties.push(...call.uncertainties)
    }
  }
  return {
    tasks: assignments.map(assignment => assignment.select()),
    unattributedUncertainties: unattributedUncertainties.map(entry => `Unattributed source uncertainty: ${entry}`)
  }
}

function bestTaskIndex(tasks: readonly FastContextTask[], searchable: string): number | undefined {
  let bestIndex: number | undefined
  let bestScore = 0
  for (const [index, task] of tasks.entries()) {
    const score = taskScore(task, searchable)
    if (score > bestScore) {
      bestIndex = index
      bestScore = score
    }
  }
  return bestIndex
}

function taskScore(task: FastContextTask, searchable: string): number {
  const source = searchable.toLowerCase()
  return words(`${task.title} ${task.query}`)
    .reduce((score, term) => source.includes(term) ? score + 1 : score, 0)
}

function hasTaskIndexes(args: Record<string, unknown>): boolean {
  return Object.prototype.hasOwnProperty.call(args, 'task_indexes')
}

function indices(value: number | undefined): number[] {
  return value === undefined ? [] : [value]
}

function searchableEvidence(evidence: FastContextEvidence): string {
  return `${evidence.path} ${evidence.excerpt?.slice(0, 360) ?? ''} ${evidence.reason ?? ''}`
}

function searchableCall(
  toolName: 'grep' | 'glob' | 'read',
  args: Record<string, unknown>,
  evidence: readonly FastContextEvidence[]
): string {
  return `${toolName} ${compact(JSON.stringify(args), 4_000)} ${evidence.map(searchableEvidence).join(' ')}`
}

function outputUncertainties(toolName: 'grep' | 'glob' | 'read', output: unknown): string[] {
  const value = record(output)
  if (!value) return []
  const prefix = toolName === 'read' ? 'Read' : toolName === 'grep' ? 'Search' : 'Glob'
  const uncertainties: string[] = []
  if (value.command_timed_out === true) uncertainties.push(`${prefix} command timed out; results may be incomplete.`)
  if (value.command_output_truncated === true) uncertainties.push(`${prefix} command output was truncated; results may be incomplete.`)
  if (value.truncated === true || value.has_more === true) {
    uncertainties.push(`${prefix} result was truncated; more source data may be available.`)
  }
  if (value.scan_byte_limit_reached === true) uncertainties.push(`${prefix} scan hit its byte limit; results may be incomplete.`)
  if (value.candidate_files_truncated === true) uncertainties.push(`${prefix} stopped at its candidate-file limit; ranking may have missed files.`)
  if (value.scope === 'definition_scope') {
    const searched = text(record(value.scope_hint)?.searched)
    uncertainties.push(`${prefix} covered only ${searched || 'the defining package'}, where the identifier is defined; references elsewhere were not searched.`)
  }
  return uncertainties.map((entry) => compact(entry, 360))
}

function sourceErrorUncertainty(toolName: 'grep' | 'glob' | 'read', output: unknown): string {
  const value = record(output)
  const detail = text(value?.error) || text(value?.message)
  const prefix = toolName === 'read' ? 'Read' : toolName === 'grep' ? 'Search' : 'Glob'
  return detail
    ? compact(`${prefix} tool failed: ${detail}`, 360)
    : `${prefix} tool failed; source results were unavailable.`
}

function taskConclusions(summary: string | undefined, taskCount: number): Map<number, string> {
  const result = new Map<number, string>()
  const source = summary?.trim()
  if (!source) return result
  const markers = [...source.matchAll(
    /(?:^|\n)\s*(?:#{1,6}\s*)?(?:\*\*)?(?:\[?task\s*(\d+)\]?|任务\s*(\d+))(?:\*\*)?\s*[:：-](?:\*\*)?/gi
  )]
  for (const [index, marker] of markers.entries()) {
    const number = Number(marker[1] ?? marker[2]) - 1
    if (!Number.isInteger(number) || number < 0 || number >= taskCount) continue
    const start = (marker.index ?? 0) + marker[0].length
    const end = markers[index + 1]?.index ?? source.length
    const conclusion = compact(source.slice(start, end), 700)
    if (conclusion) result.set(number, conclusion)
  }
  if (taskCount === 1 && markers.length === 0) result.set(0, compact(source, 700))
  return result
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

function pathFrom(...values: Array<Record<string, unknown> | undefined>): string {
  for (const value of values) {
    const path = text(value?.relative_path) || text(value?.path)
    if (path) return compact(path, 1_024)
  }
  return ''
}

function positive(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function words(value: string): string[] {
  const ascii = value.toLowerCase().match(/[a-z0-9_./-]{3,}/g) ?? []
  const cjk = (value.match(/[\u3400-\u9fff\uf900-\ufaff]{2,}/g) ?? [])
    .flatMap(cjkTerms)
  return [...new Set([...ascii, ...cjk])].slice(0, 24)
}

/**
 * Treat a CJK run as both a meaningful phrase and overlapping bigrams. This
 * lets a Chinese task match a Chinese path or excerpt without guessing an
 * English translation or assigning unrelated evidence on a zero score.
 */
function cjkTerms(run: string): string[] {
  const characters = [...run]
  const terms = [run]
  for (let index = 0; index < characters.length - 1; index += 1) {
    terms.push(characters.slice(index, index + 2).join(''))
  }
  return terms
}

function compact(value: string, maximum: number): string {
  return value.replace(/\s+/g, ' ').trim().slice(0, maximum)
}
