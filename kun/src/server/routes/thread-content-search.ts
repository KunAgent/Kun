import { z } from 'zod'
import type { SessionStore } from '../../ports/session-store.js'
import type { ThreadStore } from '../../ports/thread-store.js'
import { isBoundGmailSensitiveHistory } from '../../gmail/thread-data-state.js'
import type { ThreadService } from '../../services/thread-service.js'
import { jsonResponse, type JsonResponse } from '../response.js'

const THREAD_CONTENT_SEARCH_MAX_THREADS = 40
const THREAD_CONTENT_SEARCH_DEFAULT_MATCHES = 12
const THREAD_CONTENT_SEARCH_MAX_QUERY_CHARS = 256
const THREAD_CONTENT_SEARCH_CANDIDATE_POOL = 500
/** Wall-clock ceiling for one scan; partial results beat a stalled palette. */
export const THREAD_CONTENT_SEARCH_BUDGET_MS = 400

const ContentSearchQuery = z.object({
  workspace: z.string().min(1).max(4096).optional(),
  view: z.literal('followUp').optional(),
  q: z.string().max(THREAD_CONTENT_SEARCH_MAX_QUERY_CHARS).default(''),
  limit: z.preprocess((value) => {
    if (typeof value !== 'string' || value.trim() === '') return undefined
    return Number(value)
  }, z.number().int().positive().max(20).optional())
}).refine(v => v.view ? Boolean(v.workspace) : Boolean(v.q))

export type ThreadContentMatch = {
  threadId: string
  title: string
  workspace: string
  snippet: string
  updatedAt: string
  kind?: 'goal' | 'todo' | 'scheduled' | 'missed'
}

export type ThreadContentSearchResponse = { matches: ThreadContentMatch[] }
export type ThreadContentSearchStore = Pick<SessionStore, 'searchItemText'>

const CONTENT_SEARCH_DEADLINE = Symbol('content-search-deadline')

async function settleBeforeDeadline<T>(
  operation: () => Promise<T>,
  deadline: number,
  now: () => number
): Promise<T | typeof CONTENT_SEARCH_DEADLINE> {
  const remainingMs = deadline - now()
  if (remainingMs <= 0) return CONTENT_SEARCH_DEADLINE
  return new Promise<T | typeof CONTENT_SEARCH_DEADLINE>((resolvePromise, rejectPromise) => {
    const timer = setTimeout(() => resolvePromise(CONTENT_SEARCH_DEADLINE), remainingMs)
    let running: Promise<T>
    try {
      running = operation()
    } catch (error) {
      clearTimeout(timer)
      rejectPromise(error)
      return
    }
    void running.then(
      (value) => {
        clearTimeout(timer)
        resolvePromise(value)
      },
      (error: unknown) => {
        clearTimeout(timer)
        rejectPromise(error)
      }
    )
  })
}

export function snippetAroundMatch(text: string, query: string): string {
  const index = text.toLowerCase().indexOf(query.toLowerCase())
  if (index < 0) return text.slice(0, 160)
  const start = Math.max(0, index - 60)
  const end = Math.min(text.length, index + query.length + 100)
  return ((start > 0 ? '…' : '') + text.slice(start, end) + (end < text.length ? '…' : ''))
    .replace(/\s+/g, ' ')
    .trim()
}

// Recheck the authoritative scope: a list entry can predate an archive, a
// second directory, or a protected conversation. Never fall back to body I/O.
async function eligibleSource(store: ThreadStore, id: string, workspace: string) {
  const current = await store.getMetadata?.(id)
  return !!current && current.id === id && current.workspace === workspace && !current.additionalWorkspaces?.length &&
    current.status !== 'archived' && current.status !== 'deleted' && current.relation === 'primary' &&
    (!current.agentSurface || current.agentSurface === 'code') && current.workspaceMode !== 'ade' &&
    !current.roomContext && !current.historyRefId && !current.ownerExtensionId && !current.workbenchOrigin &&
    !current.executionUnit && !current.parentThreadId && !current.forkedFromThreadId && !current.taskWorkspaceId &&
    !current.turns.some(turn => turn.imContext || turn.clientSurface === 'im') &&
    !await isBoundGmailSensitiveHistory(store, id)
}

export async function contentSearchThreads(
  service: ThreadService,
  sessionStore: ThreadContentSearchStore,
  request: Request,
  now: () => number = () => Date.now(),
  threads?: ThreadStore
): Promise<JsonResponse> {
  const url = new URL(request.url)
  const parsed = ContentSearchQuery.safeParse(Object.fromEntries(url.searchParams.entries()))
  if (!parsed.success) {
    return jsonResponse({
      code: 'validation_error',
      message: 'invalid content search query',
      details: parsed.error.issues
    }, 400)
  }
  const search = sessionStore.searchItemText
  if (!search && !parsed.data.view) return jsonResponse({ matches: [] } satisfies ThreadContentSearchResponse)

  const { q: query, workspace } = parsed.data
  const matchLimit = parsed.data.limit ?? THREAD_CONTENT_SEARCH_DEFAULT_MATCHES
  const deadline = now() + THREAD_CONTENT_SEARCH_BUDGET_MS
  const listed = await settleBeforeDeadline(
    () => service.list({ limit: THREAD_CONTENT_SEARCH_CANDIDATE_POOL, ...(workspace && { workspace }) }),
    deadline,
    now
  )
  if (listed === CONTENT_SEARCH_DEADLINE) {
    return jsonResponse({ matches: [] } satisfies ThreadContentSearchResponse)
  }
  const candidates = listed
    .filter((thread) => thread.status !== 'archived' && thread.status !== 'deleted')
    // Memory hub: enforce exact scope before even opening a session. Global palette
    // searches have no workspace constraint. Never inherit a history grant here.
    .filter(thread => !workspace || (thread.workspace === workspace && !thread.additionalWorkspaces?.length &&
      !thread.historyRefId && !thread.ownerExtensionId && !thread.workbenchOrigin && !thread.executionUnit &&
      thread.workspaceMode !== 'ade' && !thread.parentThreadId && !thread.forkedFromThreadId && !thread.taskWorkspaceId &&
      (!thread.agentSurface || thread.agentSurface === 'code') && thread.relation === 'primary'))
    .sort((left, right) => sortableTime(right.updatedAt) - sortableTime(left.updatedAt))
    .slice(0, THREAD_CONTENT_SEARCH_MAX_THREADS)

  const matches: ThreadContentMatch[] = []
  for (const thread of candidates) {
    if (matches.length >= matchLimit || now() >= deadline) break
    const permitted = async () => !workspace || !threads || await settleBeforeDeadline(
      () => eligibleSource(threads, thread.id, workspace), deadline, now
    ).catch(() => false) === true
    if (!await permitted()) continue
    if (parsed.data.view === 'followUp') {
      // Metadata only: opening a thread, running a goal or sending a scheduled turn
      // still requires the user's usual action in the original conversation.
      const add = (kind: NonNullable<ThreadContentMatch['kind']>, text: string, date: string) => {
        if (matches.length >= matchLimit || !(thread.title + '\n' + text).toLowerCase().includes(query.toLowerCase())) return
        matches.push({ threadId: thread.id, title: thread.title, workspace: thread.workspace,
          updatedAt: date, snippet: text.slice(0, 512), kind })
      }
      if (thread.goal?.threadId === thread.id && thread.goal.status !== 'complete') {
        add('goal', thread.goal.objective, thread.goal.updatedAt)
      }
      if (thread.missedScheduledTurnCount) add('missed', String(thread.missedScheduledTurnCount), thread.updatedAt)
      if (thread.nextScheduledTurnAt) add('scheduled', thread.nextScheduledTurnAt, thread.nextScheduledTurnAt)
      if (thread.todos?.threadId === thread.id) for (const item of thread.todos.items) {
        if (matches.length >= matchLimit) break
        if (item.status === 'completed' || item.taskStatus === 'succeeded' || item.taskStatus === 'cancelled' ||
            (item.ownerThreadId && item.ownerThreadId !== thread.id)) continue
        add('todo', item.content, item.updatedAt)
      }
      continue
    }
    if (!search) break
    let text: string | null
    try {
      const result = await settleBeforeDeadline(
        () => search.call(sessionStore, thread.id, query, { deadlineAtMs: deadline }),
        deadline,
        now
      )
      if (result === CONTENT_SEARCH_DEADLINE) break
      text = result
    } catch {
      continue
    }
    if (!text || !await permitted()) continue
    matches.push({
      threadId: thread.id,
      title: thread.title.trim() || thread.id,
      workspace: thread.workspace,
      snippet: snippetAroundMatch(text, query),
      updatedAt: thread.updatedAt
    })
  }
  return jsonResponse({ matches } satisfies ThreadContentSearchResponse)
}

function sortableTime(value: string): number {
  const parsed = Date.parse(value)
  return Number.isNaN(parsed) ? 0 : parsed
}
