import { create } from 'zustand'
import { reviewRevisionValidity, type ReviewRevision } from '@shared/review-revision'
import { refreshReviewProgress, type ReviewProgress } from './review-progress'
import type {
  CreateReviewCommentInput,
  ReviewComment,
  ReviewSendRecord,
  ReviewSendTarget,
  SendReviewResponse
} from '@shared/review-comment'
import type {
  TaskWorkspaceDiffFile,
  TaskWorkspaceDiffFileResponse,
  TaskWorkspaceIntegrateMode,
  TaskWorkspaceIntegratePreview,
  TaskWorkspaceIntegrateResponse,
  TaskWorkspaceRecord
} from '@shared/task-workspace'
import { isTaskWorkspaceGone, taskWorkspacePathUnavailable } from '@shared/task-workspace'
import { getProvider } from '../agent/registry'
import i18n from '../i18n'
import { formatRuntimeError } from '../lib/format-runtime-error'
import { finishReviewSendAttempt, rejectReviewSendAttempt, reviewSendAttempt } from './review-send-attempt'

/**
 * Review-panel state: which task workspace binds to each
 * thread, the per-workspace diff file list, lazily loaded per-file content,
 * and collapse / unified-vs-split view state. Fetches go through the active
 * provider so tests can substitute them.
 */
export type ReviewViewMode = 'unified' | 'split'

/** Files with more changed lines than this start collapsed. */
export const REVIEW_LARGE_FILE_LINES = 5_000

export type ReviewFileEntry = {
  detail?: TaskWorkspaceDiffFileResponse
  loading: boolean
  error?: string
}

export type WorkspaceReview = {
  files: TaskWorkspaceDiffFile[]
  progress?: ReviewProgress
  edits?: Record<string, string>
  movingComment?: string
  headRevision?: string
  revision?: ReviewRevision
  loaded?: boolean
  loading: boolean
  error?: string
  expandedPaths: Record<string, boolean>
  viewMode: ReviewViewMode
  details: Record<string, ReviewFileEntry>
  /** Kun-persisted comments + send history for this workspace. */
  comments: ReviewComment[]
  requests: ReviewSendRecord[]
  commentsLoaded: boolean
  /** commentId → pending server op; drafts stay local until synced. */
  dirtyComments: Record<string, 'create' | 'update'>
  sending: boolean
  sendError?: string
  lastSent?: { round: number; targetKind: ReviewSendTarget['kind']; outcomeRef?: string }
  /** Read-only integrate availability for the primary action. */
  integratePreview?: TaskWorkspaceIntegratePreview
  integratePreviewLoaded?: boolean
  actionPending?: 'integrate' | 'discard' | 'cleanup'
  actionError?: string
}

const emptyWorkspaceReview = (): WorkspaceReview => ({
  files: [],
  loading: false,
  expandedPaths: {},
  viewMode: 'unified',
  details: {},
  comments: [],
  requests: [],
  commentsLoaded: false,
  dirtyComments: {},
  sending: false
})

export type ReviewStoreState = {
  /** threadId → bound workspace (`null` once looked up and absent). */
  bindings: Record<string, TaskWorkspaceRecord | null | undefined>
  lifecycleRecords: Record<string, TaskWorkspaceRecord>
  workspaces: Record<string, WorkspaceReview>
  /**
   * threadId → workspaceId for an external-harness plan build whose worker
   * turn just settled. The workbench consumes the flag to open the
   * Review panel so the user can choose the integration mode.
   */
  pendingPlanBuildReview: Record<string, string>
}

const patchWorkspace = (
  workspaces: Record<string, WorkspaceReview>,
  workspaceId: string,
  patch: Partial<WorkspaceReview>
): Record<string, WorkspaceReview> => ({
  ...workspaces,
  [workspaceId]: { ...(workspaces[workspaceId] ?? emptyWorkspaceReview()), ...patch }
})

export const useReviewStore = create<ReviewStoreState>(() => ({
  bindings: {},
  lifecycleRecords: {},
  workspaces: {},
  pendingPlanBuildReview: {}
}))

/** Latest record for a thread; `null` results are re-checked on each call. */
export async function ensureThreadBinding(threadId: string): Promise<void> {
  const cached = useReviewStore.getState().bindings[threadId]
  if (cached !== undefined && cached !== null) return
  const provider = getProvider()
  if (!provider.listTaskWorkspaces) return
  try {
    const { records } = await provider.listTaskWorkspaces({ boundThreadId: threadId })
    const bound = records
      .map((record) => latestTaskWorkspaceRecord(record, useReviewStore.getState().lifecycleRecords[record.workspaceId]))
      .filter((r) => !['orphaned', 'failed'].includes(r.state) || taskWorkspacePathUnavailable(r))
      .sort((a, b) => Number(taskWorkspacePathUnavailable(a)) - Number(taskWorkspacePathUnavailable(b)) || b.updatedAt.localeCompare(a.updatedAt))[0] ?? null
    if (bound) publishTaskWorkspaceRecord(bound)
    useReviewStore.setState((s) => ({
      bindings: { ...s.bindings, [threadId]: bound }
    }))
  } catch {
    useReviewStore.setState((s) => ({
      bindings: { ...s.bindings, [threadId]: null }
    }))
  }
}

const diffGenerations = new Map<string, number>()

export async function loadWorkspaceDiff(workspaceId: string): Promise<void> {
  if (isTaskWorkspacePathUnavailable(workspaceId)) return
  const provider = getProvider()
  if (!provider.getTaskWorkspaceDiff) return
  const request = (diffGenerations.get(workspaceId) ?? 0) + 1
  diffGenerations.set(workspaceId, request)
  useReviewStore.setState((s) => ({
    workspaces: patchWorkspace(s.workspaces, workspaceId, { loading: true, error: undefined })
  }))
  try {
    const { files, headRevision, revision } = await provider.getTaskWorkspaceDiff(workspaceId)
    if (diffGenerations.get(workspaceId) !== request || isTaskWorkspacePathUnavailable(workspaceId)) return
    useReviewStore.setState((s) => {
      const current = s.workspaces[workspaceId]
      const next = patchWorkspace(s.workspaces, workspaceId, {
        files,
        progress: refreshReviewProgress(current, files, revision),
        loading: false,
        loaded: true,
        headRevision,
        revision,
        integratePreview: undefined,
        integratePreviewLoaded: false,
        // A fresh capture invalidates every cached per-file payload; blocks
        // still expanded refetch lazily on render.
        details: {}
      })
      // Files over the lazy/large threshold default to collapsed.
      next[workspaceId].expandedPaths = Object.fromEntries(
        files.map((f) => [f.path, current?.expandedPaths[f.path]
          ?? (!f.tooLarge && f.insertions + f.deletions <= REVIEW_LARGE_FILE_LINES)])
      )
      return { workspaces: next }
    })
  } catch (error) {
    if (diffGenerations.get(workspaceId) !== request || isTaskWorkspacePathUnavailable(workspaceId)) return
    useReviewStore.setState((s) => ({
      workspaces: patchWorkspace(s.workspaces, workspaceId, {
        loading: false,
        error: error instanceof Error ? error.message : String(error)
      })
    }))
  }
}

export async function loadWorkspaceDiffFile(
  workspaceId: string,
  path: string
): Promise<void> {
  const provider = getProvider()
  if (!provider.getTaskWorkspaceDiffFile || isTaskWorkspacePathUnavailable(workspaceId)) return
  const entry = useReviewStore.getState().workspaces[workspaceId]?.details[path]
  if (entry?.loading || entry?.detail) return
  const pending = { loading: true }
  const isCurrent = (): boolean => useReviewStore.getState().workspaces[workspaceId]?.details[path] === pending
  useReviewStore.setState((s) => ({
    workspaces: patchWorkspace(s.workspaces, workspaceId, {
      details: {
        ...s.workspaces[workspaceId]?.details,
        [path]: pending
      }
    })
  }))
  try {
    const detail = await provider.getTaskWorkspaceDiffFile(workspaceId, path)
    if (!isCurrent() || isTaskWorkspacePathUnavailable(workspaceId)) return
    const expected = useReviewStore.getState().workspaces[workspaceId]?.files.find(f => f.path === path)?.patchDigest
    if (expected && detail.patchDigest !== expected) throw new Error(i18n.t('common:reviewDiffStale'))
    useReviewStore.setState((s) => ({
      workspaces: patchWorkspace(s.workspaces, workspaceId, {
        details: { ...s.workspaces[workspaceId]?.details, [path]: { loading: false, detail } }
      })
    }))
  } catch (error) {
    if (!isCurrent()) return
    useReviewStore.setState((s) => ({
      workspaces: patchWorkspace(s.workspaces, workspaceId, {
        details: {
          ...s.workspaces[workspaceId]?.details,
          [path]: { loading: false, error: error instanceof Error ? error.message : String(error) }
        }
      })
    }))
  }
}

/** A single update prevents one render/fetch cycle per file when folding the whole review. */
export function setReviewFilesExpanded(workspaceId: string, expanded: boolean, path?: string): void {
  useReviewStore.setState((s) => {
    const review = s.workspaces[workspaceId]
    if (!review) return s
    const expandedPaths = path === undefined
      ? Object.fromEntries(review.files.map((file) => [file.path, expanded]))
      : { ...review.expandedPaths, [path]: expanded }
    return { workspaces: patchWorkspace(s.workspaces, workspaceId, { expandedPaths }) }
  })
}

export function toggleReviewFileExpanded(workspaceId: string, path: string): void {
  useReviewStore.setState((s) => {
    const current = s.workspaces[workspaceId]
    return {
      workspaces: patchWorkspace(s.workspaces, workspaceId, {
        expandedPaths: {
          ...current?.expandedPaths,
          [path]: !(current?.expandedPaths[path] ?? true)
        }
      })
    }
  })
}

export function setReviewFileViewed(workspaceId: string, path: string, value: boolean): void {
  useReviewStore.setState((s) => {
    const ws = s.workspaces[workspaceId]
    if (!ws || ws.loading || ws.error || !ws.files.some(f => f.path === path)) return s
    const viewed = new Set(ws.progress?.viewed)
    const changed = new Map(ws.progress?.changed)
    if (value) {
      viewed.add(path)
      changed.delete(path)
    } else viewed.delete(path)
    return { workspaces: patchWorkspace(s.workspaces, workspaceId, { progress: { viewed, changed } }) }
  })
}

export function setReviewViewMode(workspaceId: string, viewMode: ReviewViewMode): void {
  useReviewStore.setState((s) => ({
    workspaces: patchWorkspace(s.workspaces, workspaceId, { viewMode })
  }))
}

export { watchReviewWorkspace, unwatchReviewWorkspace } from './review-workspace-watch'

/* ------------------------------------------------------------------ */
/* Review comments: local-first drafts debounced into kun.     */
/* ------------------------------------------------------------------ */

const REVIEW_SYNC_DELAY_MS = 1_000
let localCommentSeq = 0
const syncTimers = new Map<string, ReturnType<typeof setTimeout>>()

const isLocalCommentId = (id: string): boolean => id.startsWith('local_')

const patchComment = (
  comments: ReviewComment[],
  commentId: string,
  patch: Partial<ReviewComment>
): ReviewComment[] =>
  comments.map((c) => (c.commentId === commentId ? { ...c, ...patch } : c))

/** Merge the server file with unsynced local drafts/edits (offline-safe). */
function mergeComments(
  server: ReviewComment[],
  local: ReviewComment[],
  dirty: Record<string, 'create' | 'update'>
): ReviewComment[] {
  const merged = server.map((comment) => {
    const unsynced = dirty[comment.commentId] ? local.find((c) => c.commentId === comment.commentId) : undefined
    return unsynced ?? comment
  })
  for (const comment of local) {
    if (isLocalCommentId(comment.commentId)) merged.push(comment)
  }
  return merged
}

const commentLoads = new Map<string, number>()
function nextCommentLoad(workspaceId: string): number {
  const id = (commentLoads.get(workspaceId) ?? 0) + 1
  commentLoads.set(workspaceId, id)
  return id
}

export function loadReviewComments(workspaceId: string): Promise<void> {
  const provider = getProvider()
  if (!provider.listReviewComments) return Promise.resolve()
  const load = nextCommentLoad(workspaceId)
  return provider.listReviewComments(workspaceId)
    .then((file) => {
      if (commentLoads.get(workspaceId) !== load) return
      useReviewStore.setState((s) => {
        const current = s.workspaces[workspaceId] ?? emptyWorkspaceReview()
        return {
          workspaces: patchWorkspace(s.workspaces, workspaceId, {
            comments: mergeComments(file.comments, current.comments, current.dirtyComments),
            requests: file.requests,
            commentsLoaded: true
          })
        }
      })
      // Connectivity restored — retry anything still pending.
      if (Object.keys(useReviewStore.getState().workspaces[workspaceId]?.dirtyComments ?? {}).length) {
        scheduleReviewSync(workspaceId)
      }
    })
    .catch(() => undefined)
}

export type ReviewDraftInput = Omit<CreateReviewCommentInput, 'body'> & { body?: string }

/** New comment at a diff line; starts as an unsynced draft. */
export function createReviewDraft(workspaceId: string, input: ReviewDraftInput): string {
  const now = new Date().toISOString()
  const commentId = `local_${(++localCommentSeq).toString(36)}${Date.now().toString(36)}`
  const draft: ReviewComment = {
    commentId,
    workspaceId,
    ...(input.dispatchId ? { dispatchId: input.dispatchId } : {}),
    path: input.path,
    side: input.side,
    line: input.line,
    anchor: input.anchor,
    body: input.body ?? '',
    state: 'draft',
    outdated: false,
    author: 'user',
    createdAt: now,
    updatedAt: now
  }
  useReviewStore.setState((s) => {
    const current = s.workspaces[workspaceId] ?? emptyWorkspaceReview()
    return {
      workspaces: patchWorkspace(s.workspaces, workspaceId, {
        comments: [...current.comments, draft],
        dirtyComments: { ...current.dirtyComments, [commentId]: 'create' }
      })
    }
  })
  scheduleReviewSync(workspaceId)
  return commentId
}

/** Draft body edits write locally first; kun sync is debounced. */
export function updateReviewDraftBody(
  workspaceId: string,
  commentId: string,
  body: string
): void {
  useReviewStore.setState((s) => {
    const current = s.workspaces[workspaceId] ?? emptyWorkspaceReview()
    return {
      workspaces: patchWorkspace(s.workspaces, workspaceId, {
        comments: patchComment(current.comments, commentId, {
          body,
          updatedAt: new Date().toISOString()
        }),
        dirtyComments: {
          ...current.dirtyComments,
          [commentId]: current.dirtyComments[commentId]
            ?? (isLocalCommentId(commentId) ? 'create' : 'update')
        }
      })
    }
  })
  scheduleReviewSync(workspaceId)
}

export function resolveReviewComment(workspaceId: string, commentId: string): void {
  useReviewStore.setState((s) => {
    const current = s.workspaces[workspaceId] ?? emptyWorkspaceReview()
    const target = current.comments.find((c) => c.commentId === commentId)
    if (!target) return {}
    if (isLocalCommentId(commentId) && !target.body.trim()) {
      // Never synced: a resolved empty draft carries no value — drop it.
      const { [commentId]: _drop, ...dirty } = current.dirtyComments
      return {
        workspaces: patchWorkspace(s.workspaces, workspaceId, {
          comments: current.comments.filter((c) => c.commentId !== commentId),
          dirtyComments: dirty
        })
      }
    }
    return {
      workspaces: patchWorkspace(s.workspaces, workspaceId, {
        comments: patchComment(current.comments, commentId, {
          state: 'resolved',
          updatedAt: new Date().toISOString()
        }),
        dirtyComments: { ...current.dirtyComments, [commentId]: isLocalCommentId(commentId) ? 'create' : 'update' }
      })
    }
  })
  scheduleReviewSync(workspaceId)
}

export function reopenReviewComment(workspaceId: string, commentId: string): void {
  useReviewStore.setState((s) => {
    const ws = s.workspaces[workspaceId]
    const target = ws?.comments.find(c => c.commentId === commentId)
    if (!target || target.state !== 'resolved' || ws.sending) return s
    return { workspaces: patchWorkspace(s.workspaces, workspaceId, {
      comments: patchComment(ws.comments, commentId, {
        state: target.sentInRequestId ? 'sent' : 'draft', updatedAt: new Date().toISOString()
      }),
      dirtyComments: { ...ws.dirtyComments, [commentId]: isLocalCommentId(commentId) ? 'create' : 'update' }
    }) }
  })
  scheduleReviewSync(workspaceId)
}

/** Editing buffers survive diff layout changes without committing partial text to the runtime. */
export function setReviewEdit(workspaceId: string, commentId: string, text?: string): void {
  useReviewStore.setState((s) => {
    const ws = s.workspaces[workspaceId]
    if (!ws) return s
    const edits = { ...ws.edits }
    if (text === undefined) delete edits[commentId]
    else edits[commentId] = text
    return { workspaces: patchWorkspace(s.workspaces, workspaceId, { edits }) }
  })
}

export function unsentComments(review: WorkspaceReview): ReviewComment[] {
  return review.comments.filter(c => c.state === 'draft' && (c.body.trim() || review.edits?.[c.commentId]?.trim()))
}

export function saveReviewEditors(workspaceId: string): void {
  const review = useReviewStore.getState().workspaces[workspaceId]
  for (const draft of unsentComments(review)) {
    if (review.edits?.[draft.commentId] !== undefined) finishReviewEdit(workspaceId, draft)
  }
}

export function finishReviewEdit(workspaceId: string, comment: ReviewComment, cancel = false): void {
  const text = useReviewStore.getState().workspaces[workspaceId]?.edits?.[comment.commentId]?.trim()
  setReviewEdit(workspaceId, comment.commentId)
  if (!cancel && text && text !== comment.body) updateReviewDraftBody(workspaceId, comment.commentId, text)
  else if (!comment.body && isLocalCommentId(comment.commentId)) discardReviewDraft(workspaceId, comment.commentId)
}

/** Cancels a local-only draft; synced comments use resolveReviewComment. */
export function discardReviewDraft(workspaceId: string, commentId: string): void {
  useReviewStore.setState((s) => {
    const current = s.workspaces[workspaceId] ?? emptyWorkspaceReview()
    const { [commentId]: _drop, ...dirty } = current.dirtyComments
    return {
      workspaces: patchWorkspace(s.workspaces, workspaceId, {
        comments: isLocalCommentId(commentId)
          ? current.comments.filter((c) => c.commentId !== commentId)
          : current.comments,
        dirtyComments: dirty
      })
    }
  })
}

function scheduleReviewSync(workspaceId: string): void {
  const existing = syncTimers.get(workspaceId)
  if (existing) clearTimeout(existing)
  syncTimers.set(workspaceId, setTimeout(() => {
    syncTimers.delete(workspaceId)
    void flushReviewDrafts(workspaceId)
  }, REVIEW_SYNC_DELAY_MS))
}

/**
 * Push dirty drafts/edits into kun. Failed ops stay dirty so a later
 * flush — e.g. after reconnect — retries them.
 */
const flushing = new Map<string, Promise<void>>()
export function flushReviewDrafts(workspaceId: string): Promise<void> {
  // A send or an undo may overlap the debounce. Never POST a local ID twice.
  const previous = flushing.get(workspaceId)
  const run = previous ? previous.then(() => syncDrafts(workspaceId)) : syncDrafts(workspaceId)
  flushing.set(workspaceId, run)
  return run.finally(() => { if (flushing.get(workspaceId) === run) flushing.delete(workspaceId) })
}

async function syncDrafts(workspaceId: string): Promise<void> {
  const provider = getProvider()
  if (!provider.createReviewComment || !provider.updateReviewComment) return
  const pending = Object.entries(
    useReviewStore.getState().workspaces[workspaceId]?.dirtyComments ?? {}
  )
  for (const [commentId, op] of pending) {
    const current = useReviewStore.getState().workspaces[workspaceId]
    const comment = current?.comments.find((c) => c.commentId === commentId)
    if (!comment || !current?.dirtyComments[commentId]) continue
    // Empty drafts stay local — the contract requires a non-empty body.
    if ((op === 'create' || isLocalCommentId(commentId)) && !comment.body.trim()) continue
    try {
      if (op === 'create' || isLocalCommentId(commentId)) {
        const { comment: saved } = await provider.createReviewComment(workspaceId, {
          ...(comment.dispatchId ? { dispatchId: comment.dispatchId } : {}),
          path: comment.path,
          side: comment.side,
          line: comment.line,
          anchor: comment.anchor,
          body: comment.body
        })
        useReviewStore.setState((s) => {
          const ws = s.workspaces[workspaceId] ?? emptyWorkspaceReview()
          const latest = ws.comments.find((c) => c.commentId === commentId)
          if (ws.commentsLoaded) nextCommentLoad(workspaceId)
          if (latest && latest.state !== saved.state) scheduleReviewSync(workspaceId)
          const { [commentId]: _done, ...dirty } = ws.dirtyComments
          const { [commentId]: edit, ...edits } = ws.edits ?? {}
          if (edit !== undefined) edits[saved.commentId] = edit
          return {
            workspaces: patchWorkspace(s.workspaces, workspaceId, {
              edits,
              comments: ws.comments.filter(c => c.commentId !== saved.commentId).map((c) =>
                c.commentId === commentId ? { ...saved, body: c.body, state: c.state } : c),
              // Edits typed while the create was in flight re-dirty the saved id.
              dirtyComments: !latest || (latest.body === saved.body && latest.state === saved.state)
                ? dirty
                : { ...dirty, [saved.commentId]: 'update' }
            })
          }
        })
      } else {
        await provider.updateReviewComment(workspaceId, commentId, comment.state === 'sent'
          ? { restoreSent: true } : { body: comment.body, state: comment.state })
        useReviewStore.setState((s) => {
          const ws = s.workspaces[workspaceId] ?? emptyWorkspaceReview()
          if (ws.comments.find(c => c.commentId === commentId) !== comment) return s
          if (ws.commentsLoaded) nextCommentLoad(workspaceId)
          const { [commentId]: _done, ...dirty } = ws.dirtyComments
          return {
            workspaces: patchWorkspace(s.workspaces, workspaceId, { dirtyComments: dirty })
          }
        })
      }
    } catch {
      // Offline / runtime busy: the dirty marker stays for the next flush.
    }
  }
}

export async function moveReviewDraft(
  workspaceId: string, commentId: string, line: number, lineText: string, expectedRevision: ReviewRevision
): Promise<boolean> {
  const current = (): WorkspaceReview => useReviewStore.getState().workspaces[workspaceId]
  const provider = getProvider()
  const valid = (): boolean => !current().loading && !current().error && !current().sending &&
    !isTaskWorkspacePathUnavailable(workspaceId) && reviewRevisionValidity(expectedRevision, current().revision) === 'current'
  if (!provider.updateReviewComment || current().movingComment || !valid()) return false
  useReviewStore.setState(s => ({ workspaces: patchWorkspace(s.workspaces, workspaceId, { movingComment: commentId }) }))
  try {
    await flushReviewDrafts(workspaceId)
    const source = current().comments.find(c => c.commentId === commentId)
    if (!valid() || source?.state !== 'draft' || current().dirtyComments[commentId]) return false
    const { comment } = await provider.updateReviewComment(workspaceId, commentId, {
      move: { line, lineText, expectedRevision }
    })
    if (!valid() || comment.commentId !== commentId || comment.line !== line || comment.outdated) {
      void loadReviewComments(workspaceId)
      return false
    }
    nextCommentLoad(workspaceId)
    useReviewStore.setState(s => ({ workspaces: patchWorkspace(s.workspaces, workspaceId, {
      comments: patchComment(current().comments, commentId, comment)
    }) }))
    return true
  } catch {
    return false
  } finally {
    useReviewStore.setState(s => ({ workspaces: patchWorkspace(s.workspaces, workspaceId, { movingComment: undefined }) }))
  }
}

/** Unresolved (draft + previously sent) comments — the next batch. */
export function pendingReviewComments(workspaceId: string): ReviewComment[] {
  const ws = useReviewStore.getState().workspaces[workspaceId]
  return (ws?.comments ?? []).filter((c) => c.state !== 'resolved')
}

const reviewSends = new Map<string, Promise<SendReviewResponse | null>>()

export function sendReviewBatch(
  workspaceId: string, target: ReviewSendTarget, note?: string, draftsOnly = false
): Promise<SendReviewResponse | null> {
  const pending = reviewSends.get(workspaceId)
  if (pending) return pending
  const request = performReviewSend(workspaceId, target, note, draftsOnly).finally(() => reviewSends.delete(workspaceId))
  reviewSends.set(workspaceId, request)
  return request
}

async function performReviewSend(
  workspaceId: string,
  target: ReviewSendTarget,
  note: string | undefined,
  draftsOnly: boolean
): Promise<SendReviewResponse | null> {
  const provider = getProvider()
  const initial = useReviewStore.getState().workspaces[workspaceId]
  if (!provider.sendReview || initial?.movingComment) return null
  const batch = (): ReviewComment[] => pendingReviewComments(workspaceId).filter(c => !draftsOnly || (c.state === 'draft' && c.body.trim()))
  const fingerprint = (): string => JSON.stringify(batch().map(c => [c.path, c.side, c.line, c.body, c.outdated]))
  const preview = fingerprint()
  useReviewStore.setState((s) => ({
    workspaces: patchWorkspace(s.workspaces, workspaceId, { sending: true, sendError: undefined })
  }))
  try {
    await flushReviewDrafts(workspaceId)
    const pending = batch()
    const current = useReviewStore.getState().workspaces[workspaceId]
    if (draftsOnly && (current?.revision !== initial?.revision || current?.loading || current?.error || current?.actionPending ||
      isTaskWorkspacePathUnavailable(workspaceId) || preview !== fingerprint())) {
      throw new Error(i18n.t('common:reviewPreviewChanged'))
    }
    if (pending.some((comment) => isLocalCommentId(comment.commentId)) || Object.keys(current?.dirtyComments ?? {}).some(id =>
      !draftsOnly || !isLocalCommentId(id) || current.comments.find(c => c.commentId === id)?.body.trim())) {
      throw new Error(i18n.t('common:reviewSaveBeforeSend'))
    }
    const ids = pending.map((comment) => comment.commentId)
    if (!ids.length && !note?.trim()) return null
    const attempt = reviewSendAttempt(workspaceId, pending, target, note, current?.revision)
    const language = typeof navigator !== 'undefined' ? navigator.language : undefined
    const response = await provider.sendReview(workspaceId, {
      commentIds: ids,
      target,
      ...attempt,
      ...(note ? { note } : {})
    }, language)
    finishReviewSendAttempt(workspaceId)
    nextCommentLoad(workspaceId)
    const sentAt = new Date().toISOString()
    useReviewStore.setState((s) => {
      const ws = s.workspaces[workspaceId] ?? emptyWorkspaceReview()
      const sentIds = new Set(response.request.commentIds)
      return {
        workspaces: patchWorkspace(s.workspaces, workspaceId, {
          sending: false,
          comments: ws.comments.map((c) =>
            sentIds.has(c.commentId)
              ? { ...c, state: 'sent' as const, sentInRequestId: response.request.requestId, updatedAt: sentAt }
              : c),
          requests: [...ws.requests.filter((entry) => entry.requestId !== response.request.requestId), response.request],
          lastSent: {
            round: response.request.round,
            targetKind: target.kind,
            ...(response.request.outcomeRef ? { outcomeRef: response.request.outcomeRef } : {})
          }
        })
      }
    })
    return response
  } catch (error) {
    const stale = rejectReviewSendAttempt(workspaceId, error)
    if (stale) void Promise.all([loadWorkspaceDiff(workspaceId), loadReviewComments(workspaceId)])
    useReviewStore.setState((s) => ({
      workspaces: patchWorkspace(s.workspaces, workspaceId, {
        sending: false,
        sendError: stale ? i18n.t('common:reviewVersionChanged') : formatRuntimeError(error)
      })
    }))
    return null
  } finally {
    useReviewStore.setState((s) => ({ workspaces: patchWorkspace(s.workspaces, workspaceId, { sending: false }) }))
  }
}

// ---------------------------------------------------------------------------
// Integrate / discard / cleanup: user-initiated lifecycle
// actions behind the review panel's single primary action.
// ---------------------------------------------------------------------------

/** Every thread binding pointing at this workspace shows its latest record. */
function patchBindingRecords(
  bindings: ReviewStoreState['bindings'],
  workspaceId: string,
  record: TaskWorkspaceRecord | null
): ReviewStoreState['bindings'] {
  let changed = false
  const next = { ...bindings }
  for (const [threadId, bound] of Object.entries(next)) {
    if (bound?.workspaceId === workspaceId) {
      next[threadId] = record
      changed = true
    }
  }
  return changed ? next : bindings
}

export function latestTaskWorkspaceRecord(record: TaskWorkspaceRecord, latest?: TaskWorkspaceRecord): TaskWorkspaceRecord {
  if (!latest || latest.updatedAt < record.updatedAt) return record
  if (latest.updatedAt === record.updatedAt && taskWorkspacePathUnavailable(record) && !taskWorkspacePathUnavailable(latest)) return record
  if (latest.updatedAt === record.updatedAt && isTaskWorkspaceGone(record) && !isTaskWorkspaceGone(latest)) return record
  return latest
}

export function publishTaskWorkspaceRecord(record: TaskWorkspaceRecord): void {
  useReviewStore.setState((s) => {
    const previous = s.lifecycleRecords[record.workspaceId]
    const latest = previous ? latestTaskWorkspaceRecord(previous, record) : record
    if (previous === latest) return s
    const review = s.workspaces[latest.workspaceId]
    const invalidate = review && taskWorkspacePathUnavailable(latest) && (!previous || !taskWorkspacePathUnavailable(previous))
    if (invalidate) diffGenerations.set(latest.workspaceId, (diffGenerations.get(latest.workspaceId) ?? 0) + 1)
    return {
      workspaces: invalidate ? patchWorkspace(s.workspaces, latest.workspaceId, {
        loading: false, loaded: false, files: [], details: {}, progress: undefined, integratePreview: undefined, integratePreviewLoaded: false
      }) : s.workspaces,
      bindings: patchBindingRecords(s.bindings, latest.workspaceId, latest),
      lifecycleRecords: { ...s.lifecycleRecords, [latest.workspaceId]: latest }
    }
  })
}

export function isTaskWorkspacePathUnavailable(workspaceId: string): boolean {
  const record = useReviewStore.getState().lifecycleRecords[workspaceId]
  return Boolean(record && taskWorkspacePathUnavailable(record))
}

export async function loadIntegratePreview(workspaceId: string): Promise<void> {
  if (isTaskWorkspacePathUnavailable(workspaceId)) return
  const provider = getProvider()
  if (!provider.getTaskWorkspaceIntegratePreview) return
  const generation = diffGenerations.get(workspaceId)
  try {
    const { preview } = await provider.getTaskWorkspaceIntegratePreview(workspaceId)
    if (isTaskWorkspacePathUnavailable(workspaceId) || diffGenerations.get(workspaceId) !== generation) return
    useReviewStore.setState((s) => ({
      workspaces: patchWorkspace(s.workspaces, workspaceId, {
        integratePreview: preview,
        integratePreviewLoaded: true
      })
    }))
  } catch {
    if (isTaskWorkspacePathUnavailable(workspaceId) || diffGenerations.get(workspaceId) !== generation) return
    useReviewStore.setState((s) => ({
      workspaces: patchWorkspace(s.workspaces, workspaceId, { integratePreviewLoaded: true })
    }))
  }
}

/**
 * Apply-patch or merge-branch integration. Returns the response so the
 * caller can open the result dialog; state/binding refresh happens here so
 * every client sees the same record.
 */
export async function integrateWorkspace(
  workspaceId: string,
  mode: TaskWorkspaceIntegrateMode
): Promise<TaskWorkspaceIntegrateResponse | null> {
  const provider = getProvider()
  if (!provider.integrateTaskWorkspace || isTaskWorkspacePathUnavailable(workspaceId)) return null
  useReviewStore.setState((s) => ({
    workspaces: patchWorkspace(s.workspaces, workspaceId, {
      actionPending: 'integrate',
      actionError: undefined
    })
  }))
  try {
    const token = useReviewStore.getState().workspaces[workspaceId]?.integratePreview?.previewToken
    const response = token
      ? await provider.integrateTaskWorkspace(workspaceId, mode, token)
      : await provider.integrateTaskWorkspace(workspaceId, mode)
    useReviewStore.setState((s) => ({
      workspaces: patchWorkspace(s.workspaces, workspaceId, { actionPending: undefined })
    }))
    publishTaskWorkspaceRecord(response.record)
    // The diff the user was reviewing just became the source checkout.
    void loadIntegratePreview(workspaceId)
    const ownerThreadId = response.record.ownerThreadId
    if (ownerThreadId) {
      void import('../topic-brief/topic-brief-store').then(({ useTopicBriefStore }) => {
        void useTopicBriefStore.getState().loadBrief(ownerThreadId)
      })
    }
    return response
  } catch (error) {
    useReviewStore.setState((s) => ({
      workspaces: patchWorkspace(s.workspaces, workspaceId, {
        actionPending: undefined,
        actionError: error instanceof Error ? error.message : String(error)
      })
    }))
    return null
  }
}

export async function discardWorkspace(
  workspaceId: string,
  version: string
): Promise<TaskWorkspaceRecord | null> {
  const provider = getProvider()
  if (!provider.discardTaskWorkspace || typeof version !== 'string' || !version.trim() ||
    isTaskWorkspacePathUnavailable(workspaceId) || useReviewStore.getState().workspaces[workspaceId]?.actionPending) return null
  useReviewStore.setState((s) => ({
    workspaces: patchWorkspace(s.workspaces, workspaceId, {
      actionPending: 'discard',
      actionError: undefined
    })
  }))
  try {
    const { record } = await provider.discardTaskWorkspace(workspaceId, version)
    if (record.workspaceId !== workspaceId || !isTaskWorkspaceGone(record)) throw new Error('Runtime did not confirm discard')
    publishTaskWorkspaceRecord(record)
    useReviewStore.setState((s) => ({
      workspaces: patchWorkspace(s.workspaces, workspaceId, { actionPending: undefined })
    }))
    return record
  } catch (error) {
    useReviewStore.setState((s) => ({
      workspaces: patchWorkspace(s.workspaces, workspaceId, {
        actionPending: undefined,
        actionError: error instanceof Error ? error.message : String(error)
      })
    }))
    return null
  }
}

/** Non-force worktree removal offered after a successful integrate. */
export async function cleanupWorkspace(workspaceId: string): Promise<TaskWorkspaceRecord | null> {
  const provider = getProvider()
  if (!provider.cleanupTaskWorkspace || isTaskWorkspacePathUnavailable(workspaceId)) return null
  useReviewStore.setState((s) => ({
    workspaces: patchWorkspace(s.workspaces, workspaceId, { actionPending: 'cleanup' })
  }))
  try {
    const { record } = await provider.cleanupTaskWorkspace(workspaceId)
    publishTaskWorkspaceRecord(record)
    useReviewStore.setState((s) => ({
      workspaces: patchWorkspace(s.workspaces, workspaceId, { actionPending: undefined })
    }))
    return record
  } catch {
    useReviewStore.setState((s) => ({
      workspaces: patchWorkspace(s.workspaces, workspaceId, { actionPending: undefined })
    }))
    return null
  }
}
