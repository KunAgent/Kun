import { useCallback, useEffect, useMemo, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { ExternalLink, Loader2, RefreshCw, Square, Unplug } from 'lucide-react'
import { useChatStore } from '../../store/chat-store'
import { taskWorkspacePathUnavailable } from '@shared/task-workspace'
import { TaskWorkspaceRetention } from '../TaskWorkspaceRetention'
import { composerPredictionMessages } from '../chat/composer-prediction'
import { useTaskWorktreeRecord } from '../use-task-worktree-record'
import type { ThreadDetail } from '../../agent/provider-types'
import type { WorkerInputGuard } from './worker-local-input'
import type { WorkerRowData } from './worker-row-data'
import {
  workerEngineName,
  workerIsLive,
  workerMetaParts,
  workerStatus,
  workerTimeLabel
} from './worker-presentation'
import { WorkerAvatar, WorkerStatusIcon } from './WorkerParts'
import { WorkerMoreMenu } from './WorkerMoreMenu'
import { WorkerTranscript } from './WorkerTranscript'
import { WorkerComposer } from './WorkerComposer'
import { WorkerActionError } from './WorkerActionError'
import { useTeamWorkers } from './use-team-workers'
import { useWorkerActions } from './use-worker-actions'
import { useWorkerTranscript } from './use-worker-transcript'
import { useWorkerClock } from './use-worker-clock'
import { EMPTY_WORKER_DRAFT, rememberWorkerLabel, updateWorkerViewDraft, useWorkerViewStore, type WorkerDraft } from './worker-view-store'
import './workers-panel.css'

/**
 * One worker's own right-panel tab: a status bar (state, clock, agent,
 * usage, controls), its conversation, and a composer addressed only to it.
 * The main thread and its composer are never touched.
 */
export function WorkerSessionPanel({
  workerId,
  active = true,
  className
}: {
  workerId: string
  active?: boolean
  className?: string
}): ReactElement {
  const { t } = useTranslation('common')
  const managerThreadId = useChatStore((s) => s.activeThreadId)
  const { rows, loaded, loadFailed, reload } = useTeamWorkers(managerThreadId, active)
  const row = rows.find((entry) => entry.workerId === workerId)

  useEffect(() => {
    if (row) rememberWorkerLabel(workerId, row.label)
  }, [row, workerId])

  if (!active) return <div className={className} data-worker-inspector={workerId} data-worker-inactive />
  if (!row) {
    return (
      <div role="status" className={`flex h-full flex-col items-center justify-center gap-2 px-6 text-center text-[12.5px] text-ds-faint ${className ?? ''}`} data-worker-inspector={workerId}>
        {loadFailed ? t('workersUnavailable') : loaded ? t('workerTab.missing') : <><Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />{t('workersLoading')}</>}
        {(loadFailed || loaded) && managerThreadId ? <button type="button" onClick={() => void reload()}
          className="rounded-md px-3 py-1.5 text-accent hover:bg-ds-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          data-worker-membership-retry>{t('workersRetry')}</button> : null}
      </div>
    )
  }
  return <WorkerSession key={`${managerThreadId}:${workerId}`} row={row} reload={reload} className={className} />
}

/** For embedded views the caller owns membership, draft scope and command validation. */
export function WorkerSession({
  row,
  reload,
  className,
  embedded
}: {
  row: WorkerRowData
  reload: () => Promise<void>
  className?: string
  embedded?: {
    draftKey: string
    guard: WorkerInputGuard
    renderTranscript: (detail: ThreadDetail | null, transcript: ReactElement, open: () => void) => ReactElement
    inputRestriction: (detail: ThreadDetail | null) => string | undefined
  }
}): ReactElement {
  const { t } = useTranslation('common')
  const workerId = row.workerId
  const threadId = row.child?.threadId ?? workerId
  const taskWorktree = useTaskWorktreeRecord(workerId, row.activityRow?.updatedAt)
  const pathUnavailable = Boolean(taskWorktree && taskWorkspacePathUnavailable(taskWorktree))
  const selectThread = useChatStore((s) => s.selectThread)
  const draftKey = embedded?.draftKey ?? workerId
  const draft = useWorkerViewStore((s) => s.drafts[draftKey]) ?? EMPTY_WORKER_DRAFT
  const updateDraft = useCallback(
    (update: (current: WorkerDraft) => WorkerDraft) => updateWorkerViewDraft(draftKey, update),
    [draftKey]
  )
  const { busy, error: actionError, dismissError, stop, detach, answer } = useWorkerActions(reload, embedded?.guard)
  const { detail, predictionTurnId, loading, error, loadingOlder, loadOlder, refresh, refreshLive } =
    useWorkerTranscript(threadId, row.activityRow?.updatedAt)
  const predictionCompletion = useMemo(() => predictionTurnId && detail ? {
    id: predictionTurnId, messages: composerPredictionMessages(detail.blocks, predictionTurnId)
  } : null, [detail, predictionTurnId])
  const open = () => void selectThread(threadId).catch(() => undefined)
  const restriction = embedded?.inputRestriction(detail)
  const transcript = <WorkerTranscript
    threadId={threadId}
    workspaceRoot={pathUnavailable ? '' : (row.activityRow?.workspace.path ?? '')}
    detail={detail}
    loading={loading}
    loadingOlder={loadingOlder}
    error={error}
    onLoadOlder={loadOlder}
  />
  const status = workerStatus(row)
  const engine = workerEngineName(row)
  const live = workerIsLive(row)
  const now = useWorkerClock(live)
  const time = workerTimeLabel(row, now, t)
  const meta = workerMetaParts(row)
  const canStop = live && (row.child ? Boolean(row.child.turnId) : row.state === 'active')

  return (
    <section className={`ds-no-drag flex h-full min-h-0 flex-col ${className ?? ''}`} data-worker-inspector={workerId}>
      <div className="flex shrink-0 items-center gap-3 border-b border-ds-border-muted py-3 pl-4 pr-2.5">
        <WorkerAvatar workerId={workerId} size={36} />
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-baseline gap-2">
            <div className="min-w-0 flex-1 truncate text-[14.5px] font-semibold leading-5 text-ds-ink" title={row.label}>{row.label}</div>
            {engine ? (
              <span className="max-w-[45%] shrink-0 truncate text-[11.5px] text-ds-muted" data-worker-engine title={engine}>
                {engine}
              </span>
            ) : null}
          </div>
          <div className="mt-0.5 flex min-w-0 items-center gap-1.5 text-[11.5px] leading-4 text-ds-muted">
            <span className="ds-worker-tone inline-flex shrink-0 items-center gap-1 font-semibold" data-tone={status.tone} data-worker-status={status.kind}>
              <WorkerStatusIcon kind={status.kind} />
              {t(`workersStatus.${status.kind}`)}
            </span>
            {time ? <span className="shrink-0 font-medium tabular-nums">· {time}</span> : null}
            <span className="min-w-0 truncate" title={meta.join(' · ')}>
              {meta.length ? `· ${meta.join(' · ')}` : ''}
              {row.diffStats ? (
                <span className="font-mono tabular-nums" data-worker-preview-diff>
                  {meta.length ? ' · ' : ''}
                  <span className="text-ds-diff-added">+{row.diffStats.insertions}</span>{' '}
                  <span className="text-ds-diff-removed">−{row.diffStats.deletions}</span>
                </span>
              ) : null}
            </span>
          </div>
        </div>
        {canStop ? (
          <button
            type="button"
            disabled={busy?.action === 'stop'}
            onClick={() => stop(row)}
            aria-label={t('workersStop')}
            title={t('workersStop')}
            data-worker-stop-action
            className="inline-flex h-[30px] shrink-0 items-center gap-1.5 rounded-lg border border-ds-border px-2.5 text-[12px] font-semibold text-ds-ink transition hover:bg-ds-hover disabled:opacity-40"
          >
            <Square className="h-3 w-3" strokeWidth={2.2} aria-hidden />
            {t('workersStop')}
          </button>
        ) : null}
        <button
          type="button"
          onClick={open}
          aria-label={t('workersAction.openInMain')}
          title={t('workersAction.openInMain')}
          data-worker-full-open={workerId}
          className="grid h-[30px] w-[30px] shrink-0 place-items-center rounded-lg text-ds-muted transition hover:bg-ds-hover hover:text-ds-ink"
        >
          <ExternalLink className="h-3.5 w-3.5" strokeWidth={2} aria-hidden />
        </button>
        <WorkerMoreMenu
          size="md"
          label={t('workersAction.more')}
          items={[
            {
              id: 'refresh',
              label: t('reviewRefresh'),
              icon: <RefreshCw className="h-3.5 w-3.5" strokeWidth={1.9} />,
              onSelect: () => {
                refresh()
                void reload()
              }
            },
            ...(row.state === 'active' && !row.child ? [{
              id: 'detach',
              label: t('workersDetach'),
              confirmLabel: t('workersDetachConfirm'),
              icon: <Unplug className="h-3.5 w-3.5" strokeWidth={1.9} />,
              onSelect: () => detach(row)
            }] : [])
          ]}
        />
      </div>
      {actionError ? (
        <div className="shrink-0 px-3 pt-2"><WorkerActionError message={actionError} onDismiss={dismissError} /></div>
      ) : null}
      {taskWorktree ? <div className="shrink-0 border-b border-ds-border-muted px-4 py-2">
        <TaskWorkspaceRetention key={taskWorktree.workspaceId} record={taskWorktree} readOnly={!!embedded} />
      </div> : null}
      {embedded ? embedded.renderTranscript(detail, transcript, open) : transcript}
      {restriction ? <p role="status" className="shrink-0 px-3 py-2 text-xs text-ds-muted">{restriction}</p>
        : !pathUnavailable ? <WorkerComposer
        guard={embedded?.guard}
        row={row}
        draft={draft}
        predictionCompletion={predictionCompletion}
        updateDraft={updateDraft}
        answerBusy={busy?.action === 'answer'}
        onAnswer={answer}
        onRefreshTeam={reload}
        onSent={refreshLive}
      /> : null}
    </section>
  )
}
