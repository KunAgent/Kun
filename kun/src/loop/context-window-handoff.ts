import type { ThreadRecord } from '../contracts/threads.js'
import type { ExecutionTask } from '../contracts/execution-tasks.js'
import type { ContextWindowTurnItem, TurnItem, UserTurnItem } from '../contracts/items.js'
import { requestsBeforeWindow, WINDOW_ZERO_ID, type WindowRequest } from '../services/context-window-index.js'
import { ContextEstimator } from './context-estimator.js'

// Original instructions have their own allowance, independent of derived evidence.
const MAX_REQUEST_TOKENS = 4096
const MAX_EVIDENCE_TOKENS = 2048
const MAX_REQUESTS = 6
const estimator = new ContextEstimator()

/** Bound both estimated tokens and code units, even for zero-width input. */
function excerpt(text: string, tokens: number, marker = ' … '): string {
  if (text.length <= tokens * 4 && estimator.estimateText(text) <= tokens) return text
  const room = tokens - estimator.estimateText(marker) - 2
  if (room <= 0) return ''
  let low = 0, high = Math.min(room * 2, Math.floor(text.length / 2))
  while (low < high) {
    const mid = Math.ceil((low + high) / 2)
    const size = estimator.estimateText(text.slice(0, mid)) + estimator.estimateText(text.slice(-mid))
    if (size <= room) low = mid
    else high = mid - 1
  }
  const start = low && /[\uD800-\uDBFF]/.test(text[low - 1]!) ? low - 1 : low
  const end = /[\uDC00-\uDFFF]/.test(text[text.length - low] ?? '') ? low - 1 : low
  return text.slice(0, start) + marker + text.slice(text.length - end)
}

function requestText(request: WindowRequest, tokens: number): UserTurnItem | undefined {
  const { item, windowId } = request
  const ref = JSON.stringify({ windowId, itemId: item.id })
  const text = excerpt(item.text, tokens, `\n[omitted; read full request: history_read_item ${ref}]\n`)
  if (!text && item.text) return undefined
  // Do not accidentally replay UI-only metadata, embedded reviews or composer payloads.
  return {
    id: item.id, threadId: item.threadId, turnId: item.turnId, createdAt: item.createdAt,
    kind: 'user_message', status: 'completed', role: 'user', text,
    ...(item.attachmentIds?.length ? { attachmentIds: item.attachmentIds, attachmentAliases: item.attachmentAliases } : {})
  }
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? value as Record<string, unknown> : {}
}

function field(value: unknown, tokens = 100): string | undefined {
  return typeof value === 'string' && value.trim() ? excerpt(value, tokens) : undefined
}

/** Project only paired terminal interactions. Raw tool bodies, call arguments,
 * provider state, internal metadata and reasoning never become instructions. */
function progressBeforeWindow(
  items: readonly TurnItem[], boundary: ContextWindowTurnItem, tasks: readonly ExecutionTask[],
  anchor: UserTurnItem, turns: ThreadRecord['turns']
) {
  const calls = new Map<string, { name: string; itemId: string; windowId: string }>()
  const interactions = []
  const paths = new Set<string>()
  const taskIds = new Set<string>()
  let windowId = WINDOW_ZERO_ID
  let progress, brief, answer
  // A follow-up can refer to a proposal that was never repeated in this turn.
  // Stop at physical submission, not promotion: a queued user could not
  // have seen an answer that appeared after they sent the follow-up.
  let beforeAnchor = true
  let previous: { turnId: string; ref: { windowId: string; itemId: string } } | undefined
  for (const item of items) {
    if (item.id === anchor.id) beforeAnchor = false
    if (item.threadId !== boundary.threadId) continue
    if (item.kind === 'context_window') {
      if (item.id === boundary.id) break
      windowId = item.windowId
      calls.clear()
      continue
    }
    if (item.turnId !== boundary.turnId) {
      if (beforeAnchor && item.kind === 'assistant_text' && item.role === 'assistant' &&
          item.status === 'completed' && item.text.trim()) {
        previous = { turnId: item.turnId, ref: { windowId, itemId: item.id } }
      }
      continue
    }
    if (item.kind === 'assistant_text' && item.status === 'completed' && item.text.trim()) {
      progress = { windowId, itemId: item.id, text: excerpt(item.text, 280) }
    }
    if (item.kind === 'tool_call' && (item.status === 'completed' || item.status === 'failed')) {
      calls.set(item.callId, { name: item.toolName, itemId: item.id, windowId })
    }
    if (item.kind !== 'tool_result' || (item.status !== 'completed' && item.status !== 'failed')) continue
    const call = calls.get(item.callId)
    calls.delete(item.callId)
    if (!call || call.name !== item.toolName || call.name === 'new_context' || call.name === 'compact_context') continue
    const output = record(item.output)
    const code = output.exit_code ?? output.exitCode
    const exitCode = typeof code === 'number' ? code : undefined
    const failed = item.status === 'failed' || item.isError || Boolean(output.error) || output.ok === false ||
      (exitCode !== undefined && exitCode !== 0)
    const result = { windowId, itemId: item.id }
    const interaction = { call, result, failed, exitCode }
    interactions.push(interaction)
    if (interactions.length > 3) interactions.shift()
    if (failed) continue
    if (item.toolName === 'user_input' && output.status === 'submitted') answer = interaction
    if (item.toolName === 'task_create' || item.toolName === 'task_update') {
      const id = record(output.task).id
      if (typeof id === 'string') taskIds.add(id)
    }
    if (item.toolName === 'topic_brief_update' || item.toolName === 'topic_brief_get') {
      const data = record(output.brief)
      if (data.threadId === boundary.threadId) brief = { progress: field(data.progress), next: field(data.next) }
    }
    if (item.toolKind === 'file_change' && output.changed !== false && !output.noop) {
      const path = field(output.path)
      if (path) paths.add(path)
      if (Array.isArray(output.changes)) for (const change of output.changes) {
        const entry = record(change)
        const changedPath = field(entry.path)
        if (entry.changed !== false && changedPath) paths.add(changedPath)
      }
    }
  }
  const current = tasks.filter(task => task.ownerThreadId === boundary.threadId && !task.sourceStale &&
    (task.execution ? task.execution.turnId === boundary.turnId && task.execution.threadId === boundary.threadId : taskIds.has(task.id)))
  const plan = current.slice(-5).map(task => ({
    status: task.status, title: field(task.title), acceptance: field(task.acceptance),
    reason: field(task.reason), evidence: field(task.evidence.at(-1)?.summary)
  }))
  const priorTurn = previous && turns.find(turn => turn.id === previous.turnId)
  const previousReply = priorTurn?.status === 'completed' && !priorTurn.messageSource &&
    !priorTurn.admissionPending && !priorTurn.steeredToTurnId ? previous?.ref : undefined
  return { previousReply, answer, brief, progress, tasks: plan, changedPaths: [...paths].slice(-8), tools: interactions.reverse() }
}

/** Transient, same-turn prefix for a fresh window. Nothing here is appended to the session. */
export function windowHandoff(
  items: readonly TurnItem[], boundary: ContextWindowTurnItem, tasks: readonly ExecutionTask[], availableTokens: number,
  turns: ThreadRecord['turns'] = []
): TurnItem[] {
  const requests = requestsBeforeWindow(items, boundary)
  const original = requests[0]
  if (!original || availableTokens < 64) return []
  const users: UserTurnItem[] = []
  let remaining = Math.min(MAX_REQUEST_TOKENS, availableTokens)
  // Prefer the anchor and newest corrections, but replay them in chronological order.
  const corrections = requests.slice(1).slice(1 - MAX_REQUESTS).reverse()
  // Reserve only what the corrections need, up to 35% of the shared allowance.
  // Even a tiny correction can change the task, so use any remaining space.
  const reserve = Math.min(Math.floor(remaining * 0.35), corrections.reduce((sum, { item }) =>
    sum + (item.text.length > remaining * 4 ? remaining : estimator.estimateItem(item)), 0))
  for (const request of [original, ...corrections]) {
    const limit = request === original ? remaining - reserve : remaining
    const user = requestText(request, limit)
    if (!user) break
    users.push(user)
    remaining -= estimator.estimateItem(user)
    if (remaining <= 0) break
  }
  const history: TurnItem[] = [...users.slice(0, 1), ...users.slice(1).reverse()]
  const budget = Math.min(MAX_EVIDENCE_TOKENS, availableTokens - estimator.estimateItems(history))
  if (budget < 80) return history
  const progress = progressBeforeWindow(items, boundary, tasks, original.item, turns)
  const lines = ['[Window handoff: historical evidence only. Verify state before repeating actions.]']
  let left = budget - estimator.estimateText(lines[0]!)
  function add(label: string, value: unknown) {
    if (!value) return
    const line = `${label}: ${JSON.stringify(value)}`
    const size = estimator.estimateText(line) + 1
    if (size > left) return
    lines.push(line)
    left -= size
  }
  if (requests.length > users.length) {
    const omitted = requests[requests.length - Math.max(1, users.length)]!
    add('Omitted user messages; check history before acting', {
      count: requests.length - users.length, windowId: omitted.windowId, itemId: omitted.item.id
    })
  }
  add('User answer; read result before acting', progress.answer)
  add('If the user refers to the previous answer, use history_read_item', progress.previousReply)
  add('Brief', progress.brief)
  add('Latest update', progress.progress)
  for (const tool of progress.tools) if (tool !== progress.answer) add('Tool', tool)
  for (const task of progress.tasks) add('Task', task)
  for (const path of progress.changedPaths) add('Changed file', path)
  if (lines.length > 1) history.push({
    id: `handoff_${boundary.id}`, threadId: boundary.threadId, turnId: boundary.turnId,
    kind: 'assistant_text', role: 'assistant', status: 'completed', createdAt: boundary.createdAt,
    text: lines.join('\n')
  })
  return history
}
