import { useEffect, useMemo, useState, type ReactElement } from 'react'
import { GitBranch, ListTree, Loader2, RefreshCw } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { taskWorkspacePathUnavailable, type TaskWorkspaceIntegrateMode, type TaskWorkspaceIntegrateResponse, type TaskWorkspaceRecord } from '@shared/task-workspace'
import { TaskWorkspaceRetention } from '../TaskWorkspaceRetention'
import { TaskWorkspaceHistory } from '../TaskWorkspaceHistory'
import { useChatStore } from '../../store/chat-store'
import {
  ensureThreadBinding,
  latestTaskWorkspaceRecord,
  loadReviewComments,
  loadWorkspaceDiff,
  setReviewViewMode,
  unwatchReviewWorkspace,
  useReviewStore,
  watchReviewWorkspace,
  type ReviewViewMode
} from '../../store/review-store'
import { ReviewFileTree } from './ReviewFileTree'
import { ReviewDiffBlock } from './ReviewDiffBlock'
import { ReviewPrimaryAction } from './ReviewPrimaryAction'
import { IntegrateResultDialog } from './IntegrateResultDialog'
import { ChangeRequestPanel } from './ChangeRequestPanel'
import { ReviewRevisionSummary } from './ReviewRevisionSummary'
import { ReviewSendMenu } from './ReviewSendMenu'

/**
 * ADE review surface: workspace header on top, then a
 * directory file tree beside the per-file diff blocks. The primary action
 * row is reserved integrate controls.
 */
export function ReviewPanel({
  className,
  threadId,
  workspace
}: {
  className?: string
  threadId?: string
  /** Explicit review target wins over the selected thread's binding. */
  workspace?: TaskWorkspaceRecord
}): ReactElement {
  const { t } = useTranslation('common')
  const activeThreadId = useChatStore((s) => s.activeThreadId)
  const targetThreadId = threadId ?? activeThreadId
  const storedBinding = useReviewStore((s) =>
    targetThreadId ? s.bindings[targetThreadId] : undefined)
  const initial = workspace ?? storedBinding
  const workspaceId = initial?.workspaceId
  const latest = useReviewStore((s) => workspaceId ? s.lifecycleRecords[workspaceId] : undefined)
  const binding = initial ? latestTaskWorkspaceRecord(initial, latest) : initial
  const pathUnavailable = Boolean(binding && taskWorkspacePathUnavailable(binding))
  const historyOnly = Boolean(binding && (pathUnavailable || ['integrated', 'preserved', 'failed', 'orphaned'].includes(binding.state)))
  const review = useReviewStore((s) =>
    workspaceId ? s.workspaces[workspaceId] : undefined)
  const [treeOpen, setTreeOpen] = useState(true)
  const [historyFor, setHistoryFor] = useState<string>()
  const [result, setResult] = useState<{ mode: TaskWorkspaceIntegrateMode; response: TaskWorkspaceIntegrateResponse }>()

  useEffect(() => {
    if (!workspace && targetThreadId) void ensureThreadBinding(targetThreadId)
  }, [targetThreadId, workspace])

  useEffect(() => {
    if (workspaceId && !historyOnly && !review?.loaded && !review?.loading && !review?.error) {
      void loadWorkspaceDiff(workspaceId)
    }
    if (workspaceId && !review?.commentsLoaded) {
      void loadReviewComments(workspaceId)
    }
  }, [workspaceId, historyOnly, review?.loaded, review?.loading, review?.error, review?.commentsLoaded])

  // Live refresh: settled work on the bound unit reloads the diff.
  useEffect(() => {
    if (!workspaceId || historyOnly) return
    watchReviewWorkspace(workspaceId, binding ?? undefined)
    return () => unwatchReviewWorkspace(workspaceId)
  }, [workspaceId, binding, historyOnly])

  const viewMode = review?.viewMode ?? 'unified'
  const modeButton = (mode: ReviewViewMode, label: string): ReactElement => (
    <button
      type="button"
      onClick={() => workspaceId && setReviewViewMode(workspaceId, mode)}
      className={`rounded px-2 py-1 text-[11px] ${
        viewMode === mode ? 'bg-ds-card text-ds-ink shadow-sm' : 'text-ds-muted hover:text-ds-ink'
      }`}
    >
      {label}
    </button>
  )
  const shortSha = useMemo(() => binding?.baseRevision?.slice(0, 8), [binding?.baseRevision])

  return (
    <div className={`flex h-full min-h-0 flex-col bg-ds-sidebar ${className ?? ''}`} data-review-workspace-id={workspaceId}>
      <div className="flex h-10 shrink-0 items-center gap-2 border-b border-ds-border-muted px-3">
        <GitBranch className="h-3.5 w-3.5 shrink-0 text-ds-faint" strokeWidth={1.8} />
        <span className="min-w-0 flex-1 truncate text-[12px] font-semibold text-ds-ink">
          {binding?.label ?? binding?.branch ?? binding?.workspaceId ?? ''}
        </span>
        {shortSha ? (
          <span className="shrink-0 font-mono text-[10.5px] text-ds-faint">@{shortSha}</span>
        ) : null}
        {binding ? (
          <span className="shrink-0 rounded-full bg-ds-hover px-2 py-0.5 text-[10.5px] text-ds-muted">
            {t(`reviewWorkspaceState.${binding.state}`)}
          </span>
        ) : null}
        {binding && !historyOnly ? <ReviewSendMenu binding={binding} /> : null}
        {!historyOnly ? <>
        <div className="ml-1 flex shrink-0 items-center rounded-[7px] border border-ds-border-muted p-0.5">
          {modeButton('unified', t('reviewUnified'))}
          {modeButton('split', t('reviewSplit'))}
        </div>
        <button
          type="button"
          onClick={() => workspaceId && void loadWorkspaceDiff(workspaceId)}
          aria-label={t('reviewRefresh')}
          title={t('reviewRefresh')}
          className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-[7px] text-ds-faint hover:bg-ds-hover hover:text-ds-ink"
        >
          <RefreshCw className="h-3.5 w-3.5" strokeWidth={1.8} />
        </button>
        <button
          type="button"
          onClick={() => setTreeOpen((v) => !v)}
          aria-label={t('rightPanelFiles')}
          title={t('rightPanelFiles')}
          className={`inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-[7px] ${
            treeOpen ? 'text-ds-ink' : 'text-ds-faint'
          } hover:bg-ds-hover`}
        >
          <ListTree className="h-3.5 w-3.5" strokeWidth={1.8} />
        </button>
        </> : null}
      </div>

      {binding && !historyOnly ? <ReviewRevisionSummary binding={binding} /> : null}
      {binding?.isolation === 'worktree' ? <div className="px-3 py-1">
        <TaskWorkspaceRetention key={workspaceId} record={binding}
          onViewHistory={() => setHistoryFor(historyFor === workspaceId ? undefined : workspaceId)} />
        {historyFor === workspaceId ? <TaskWorkspaceHistory key={workspaceId} projectPath={binding.repositoryRoot || binding.sourceRoot} readOnly /> : null}
      </div> : null}
      {binding && !historyOnly ? <ReviewPrimaryAction key={workspaceId} binding={binding}
        onIntegrateResult={(mode, response) => setResult({ mode, response })} /> : null}
      {binding && !pathUnavailable && result && result.response.record.workspaceId === workspaceId ? (
        <IntegrateResultDialog binding={binding} mode={result.mode} response={result.response} onClose={() => setResult(undefined)} />
      ) : null}
      {binding && !historyOnly ? <ChangeRequestPanel binding={binding} /> : null}

      {!binding ? (
        <div className="flex flex-1 items-center justify-center px-6 text-center text-[12px] text-ds-muted">
          {binding === null ? t('reviewNoWorkspace') : t('reviewLoading')}
        </div>
      ) : historyOnly ? (
        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3 text-[12px] text-ds-muted" data-review-history>
          {pathUnavailable ? <p role="status">{t(binding.reclamation?.status === 'reclaiming' ? 'workspaceReclaimStatus_reclaiming' : 'workspaceReclaimHistory')}</p> : null}
          {binding.changeRequest?.url ? <button type="button" className="text-accent hover:underline" onClick={() => void window.kunGui?.openExternal?.(binding.changeRequest!.url)}>{t('reviewCrView')}</button> : null}
          {binding.changedFiles.length ? <details>
            <summary className="cursor-pointer">{t('changesFileCount', { count: binding.changedFiles.length })}</summary>
            <ul className="mt-1 space-y-0.5 pl-3 font-mono">{binding.changedFiles.map((path) => <li key={path} className="break-all">{path}</li>)}</ul>
          </details> : null}
          {review?.comments.filter((comment) => comment.body.trim()).map((comment) => (
            <article key={comment.commentId} className="rounded-lg border border-ds-border-muted p-2">
              <p className="break-all font-mono">{comment.path}:{comment.line}</p>
              <p className="whitespace-pre-wrap break-words">{comment.body}</p>
            </article>
          ))}
          {review?.requests.map((request) => (
            <article key={request.requestId} className="rounded-lg border border-ds-border-muted p-2">
              <p>{request.title || request.requestId} · <time dateTime={request.sentAt}>{request.sentAt}</time></p>
              {request.note ? <p className="whitespace-pre-wrap break-words">{request.note}</p> : null}
              {request.userReport ? <p className="whitespace-pre-wrap break-words">{request.userReport}</p> : null}
            </article>
          ))}
        </div>
      ) : review?.error ? (
        <div className="flex flex-1 items-center justify-center px-6 text-center text-[12px] text-red-600 dark:text-red-400">
          {t('reviewLoadError')}: {review.error}
        </div>
      ) : review?.loading && !review.files.length ? (
        <div className="flex flex-1 items-center justify-center gap-2 text-[12px] text-ds-muted">
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
          {t('reviewLoading')}
        </div>
      ) : !review?.files.length ? (
        <div className="flex flex-1 items-center justify-center px-6 text-center text-[12px] text-ds-muted">
          {t('reviewEmpty')}
        </div>
      ) : (
        <div className="flex min-h-0 flex-1">
          {treeOpen ? (
            <div className="w-44 shrink-0 overflow-hidden border-r border-ds-border-muted max-[800px]:w-32">
              <ReviewFileTree files={review.files} />
            </div>
          ) : null}
          <div className="min-w-0 flex-1 overflow-y-auto">
            {review.files.map((file) => (
              <ReviewDiffBlock key={file.path} workspaceId={binding.workspaceId} file={file} />
            ))}
            {/* attribution is best-effort — only Kun-observable writes. */}
            <div className="px-3 py-2 text-[10.5px] text-ds-faint">
              {t('reviewAttributionNote')}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
