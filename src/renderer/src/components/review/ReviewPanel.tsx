import { useEffect, useRef, useState, type ReactElement } from 'react'
import { GitBranch, Loader2, RefreshCw } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import {
  taskWorkspacePathUnavailable, type ChangeRequestSnapshot, type TaskWorkspaceIntegrateMode,
  type TaskWorkspaceIntegrateResponse, type TaskWorkspaceRecord
} from '@shared/task-workspace'
import { TaskWorkspaceRetention } from '../TaskWorkspaceRetention'
import { TaskWorkspaceHistory } from '../TaskWorkspaceHistory'
import { useChatStore } from '../../store/chat-store'
import {
  ensureThreadBinding, latestTaskWorkspaceRecord, loadReviewComments, loadWorkspaceDiff,
  unwatchReviewWorkspace, useReviewStore, watchReviewWorkspace, type WorkspaceReview
} from '../../store/review-store'
import { ReviewFiles, type ReviewNavigator } from './ReviewFiles'
import { ReviewDetachedComments } from './ReviewCommentThread'
import { ReviewPrimaryAction } from './ReviewPrimaryAction'
import { IntegrateResultDialog } from './IntegrateResultDialog'
import { ChangeRequestPanel } from './ChangeRequestPanel'
import { ReviewRevisionSummary } from './ReviewRevisionSummary'
import { ReviewSendMenu } from './ReviewSendMenu'
import './review-panel.css'
import './review-diff.css'
import './review-interactions.css'

function HistoricalReview({ binding, review }: { binding: TaskWorkspaceRecord; review?: WorkspaceReview }): ReactElement {
  const { t } = useTranslation('common')
  return (
    <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4 text-[12px] text-ds-muted" data-review-history>
      {taskWorkspacePathUnavailable(binding) && <p role="status">{t(binding.reclamation?.status === 'reclaiming' ? 'workspaceReclaimStatus_reclaiming' : 'workspaceReclaimHistory')}</p>}
      {binding.changeRequest?.url && <button type="button" className="text-accent hover:underline" onClick={() => void window.kunGui?.openExternal?.(binding.changeRequest!.url)}>{t('reviewCrView')}</button>}
      {binding.changedFiles.length > 0 && <details>
        <summary className="cursor-pointer">{t('changesFileCount', { count: binding.changedFiles.length })}</summary>
        <ul className="mt-1 space-y-0.5 pl-3 font-mono">{binding.changedFiles.map((path) => <li key={path} className="break-all">{path}</li>)}</ul>
      </details>}
      {review?.comments.filter((comment) => comment.body.trim()).map((comment) => (
        <article key={comment.commentId} className="break-words rounded-lg border border-ds-border-muted p-2">
          <p className="break-all font-mono">{comment.path}:{comment.line}</p>
          <p className="whitespace-pre-wrap">{comment.body}</p>
        </article>
      ))}
      {review?.requests.map((request) => (
        <article key={request.requestId} className="break-words rounded-lg border border-ds-border-muted p-2">
          <p>{request.title || request.requestId} · <time dateTime={request.sentAt}>{request.sentAt}</time></p>
          {request.note && <p className="whitespace-pre-wrap">{request.note}</p>}
          {request.userReport && <p className="whitespace-pre-wrap">{request.userReport}</p>}
        </article>
      ))}
    </div>
  )
}

export function ReviewPanel({ className, threadId, workspace, sourcePicker }: {
  className?: string
  threadId?: string
  /** Explicit review target wins over the selected thread's binding. */
  workspace?: TaskWorkspaceRecord
  sourcePicker?: ReactElement
}): ReactElement {
  const { t } = useTranslation('common')
  const activeThreadId = useChatStore((s) => s.activeThreadId)
  const targetThreadId = threadId ?? activeThreadId
  const storedBinding = useReviewStore((s) => targetThreadId ? s.bindings[targetThreadId] : undefined)
  const initial = workspace ?? storedBinding
  const workspaceId = initial?.workspaceId
  const latest = useReviewStore((s) => workspaceId ? s.lifecycleRecords[workspaceId] : undefined)
  const binding = initial ? latestTaskWorkspaceRecord(initial, latest) : initial
  const historyOnly = Boolean(binding && (taskWorkspacePathUnavailable(binding) || ['integrated', 'preserved', 'failed', 'orphaned'].includes(binding.state)))
  const review = useReviewStore((s) => workspaceId ? s.workspaces[workspaceId] : undefined)
  const navigator = useRef<ReviewNavigator>(null)
  const panel = useRef<HTMLElement>(null)
  const [layout, setLayout] = useState<'compact' | 'regular' | 'wide'>('regular')
  const [historyFor, setHistoryFor] = useState<string>()
  const [result, setResult] = useState<{ mode: TaskWorkspaceIntegrateMode; response: TaskWorkspaceIntegrateResponse }>()
  const [forge, setForge] = useState<{ workspaceId: string; request?: ChangeRequestSnapshot }>()

  // Size both the actions and file navigator from the actual pane, even while the diff loads.
  useEffect(() => {
    if (!panel.current || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(([entry]) => {
      const { width } = entry.contentRect
      if (width > 0) setLayout(width > 820 ? 'wide' : width <= 620 ? 'compact' : 'regular')
    })
    observer.observe(panel.current)
    return () => observer.disconnect()
  }, [workspaceId])

  useEffect(() => {
    if (!workspace && targetThreadId) void ensureThreadBinding(targetThreadId)
  }, [targetThreadId, workspace])

  useEffect(() => {
    if (workspaceId && !historyOnly && !review?.loaded && !review?.loading && !review?.error) {
      void loadWorkspaceDiff(workspaceId)
    }
    if (workspaceId && !review?.commentsLoaded) void loadReviewComments(workspaceId)
  }, [workspaceId, historyOnly, review?.loaded, review?.loading, review?.error, review?.commentsLoaded])

  useEffect(() => {
    if (!workspaceId || historyOnly) return
    watchReviewWorkspace(workspaceId, binding ?? undefined)
    return () => unwatchReviewWorkspace(workspaceId)
  }, [workspaceId, binding, historyOnly])

  if (!binding) return <div className="rv-empty h-full">{binding === null ? t('reviewNoWorkspace') : t('reviewLoading')}</div>
  const title = binding.label || binding.branch || binding.workspaceId
  const actions = ['ready', 'captured', 'conflict'].includes(binding.state)
  const worktree = binding.isolation === 'worktree'
  return (
    <section ref={panel} className={`rv-panel ${className ?? ''}`} data-review-workspace-id={workspaceId}>
      <header className="rv-head">
        <div className="rv-source">
          <span className="rv-mark"><GitBranch /></span>
          <div className="min-w-0 flex-1">
            {sourcePicker ?? <h2 className="rv-title truncate" title={title}>{title}</h2>}
            {historyOnly ? <div className="rv-meta">{t(`reviewWorkspaceState.${binding.state}`)}</div>
              : <ReviewRevisionSummary binding={binding} />}
          </div>
        </div>
        {!historyOnly && <ReviewPrimaryAction key={workspaceId} binding={binding} compact={layout === 'compact'}
          request={forge?.workspaceId === workspaceId ? forge?.request : undefined}
          onIntegrateResult={(mode, response) => setResult({ mode, response })} />}
        {!historyOnly && !actions && <button className="rv-icon" type="button" title={t('reviewRefresh')}
          aria-label={t('reviewRefresh')} disabled={review?.loading} onClick={() => { void loadWorkspaceDiff(binding.workspaceId); void loadReviewComments(binding.workspaceId) }}><RefreshCw /></button>}
      </header>
      {!taskWorkspacePathUnavailable(binding) && result && result.response.record.workspaceId === workspaceId && (
        <IntegrateResultDialog binding={binding} mode={result.mode} response={result.response} onClose={() => setResult(undefined)} />
      )}
      {historyOnly ? <HistoricalReview binding={binding} review={review} />
        : review?.error ? <div role="alert" className="rv-empty rv-del">{t('reviewLoadError')}: {review.error}</div>
          : !review || (!review.files.length && review.loading) ? <div className="rv-empty"><Loader2 className="animate-spin" />{t('reviewLoading')}</div>
            : !review.files.length ? <div className="rv-empty flex-col"><span>{t('reviewEmpty')}</span>
              <ReviewDetachedComments workspaceId={binding.workspaceId} comments={review.comments} requests={review.requests} />
            </div>
              : <ReviewFiles key={workspaceId} review={review} binding={binding} wide={layout === 'wide'} ref={navigator} />}
      {worktree && historyFor === binding.workspaceId && (
        <div className="rv-history"><TaskWorkspaceHistory key={workspaceId} projectPath={binding.repositoryRoot || binding.sourceRoot} readOnly /></div>
      )}
      {(worktree || !historyOnly) && <footer className="rv-footer">
        {worktree && <TaskWorkspaceRetention key={workspaceId} record={binding} reviewFooter
          onViewHistory={() => setHistoryFor(historyFor === workspaceId ? undefined : workspaceId)} />}
        {!historyOnly && <>
          <ChangeRequestPanel key={`pr-${workspaceId}`} binding={binding} onSnapshot={setForge} />
          <ReviewSendMenu key={`send-${workspaceId}`} binding={binding} onJump={comment => navigator.current?.jump(comment)} />
        </>}
      </footer>}
    </section>
  )
}
