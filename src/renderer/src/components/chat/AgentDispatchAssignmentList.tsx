import type { ReactNode } from 'react'
import type { AdeDispatchRecord, AdeTeamUsage } from '@shared/ade-teams'
import { useTranslation } from 'react-i18next'
import { ChevronRight, CircleCheck, CircleSlash, CircleX, Loader2, TriangleAlert } from 'lucide-react'
import { KubaiClock as Clock3, KubaiHand as Hand } from '../icons/kubai-main-icons'
import type { AgentDispatchAssignmentRoute, AgentDispatchAssignmentView, AgentDispatchIntentView } from '@shared/agent-dispatch'
import { AgentIcon } from '../agent-icon'
import { formatWorkerTokens, previewLine, workerToolActivity } from '../workers/worker-presentation'
import { AgentPortrait, useBranchFilter } from './AgentGroup'
import { SwarmBranch, type SwarmBranchProps } from './SwarmBranch'
import { AgentDispatchRouteLabel, AgentDispatchRoutePicker } from './AgentDispatchRoutePicker'
import { TaskWorkspaceRetention } from '../TaskWorkspaceRetention'
import { useTaskWorktreeRecord } from '../use-task-worktree-record'
import { completedReview, dispatchRoutesEditable, formatDispatchClock, originalDispatch, workerElapsed, type WorkerProgress } from './agent-dispatch-card-model'

/** Match the sidebar: the icon identifies the engine, not the worker session. */
export function DispatchAgentIcon({ agentId, compact }: { agentId: string; compact?: boolean }) {
  return <span className={`inline-flex shrink-0 items-center justify-center ${compact ? 'size-7 rounded-lg bg-ds-card-muted text-ds-ink' : 'size-6 rounded-full bg-ds-subtle'}`} aria-hidden>
    <AgentIcon harnessId={agentId} size={compact ? 18 : 15} />
  </span>
}

function ProgressChip({ progress }: { progress: WorkerProgress }) {
  const { t } = useTranslation('common')
  const label = progress.waitingReason ? t(`dispatchIntent.waitingReason.${progress.waitingReason}`) : t(`dispatchIntent.worker.${progress.state}`)
  const base = 'inline-flex min-w-0 max-w-full items-center gap-1 text-[12px]'
  switch (progress.state) {
    case 'working': return <span className={`${base} text-ds-status-running`} title={progress.detail}>
      <Loader2 size={13} className="shrink-0 animate-spin motion-reduce:animate-none" aria-hidden />{label}</span>
    case 'waiting': return <span className={`${base} text-ds-status-warning`}><Hand size={13} aria-hidden />{label}</span>
    case 'done': return <span className={`${base} text-ds-status-success`}><CircleCheck size={13} aria-hidden />{label}</span>
    case 'partial': case 'incomplete': case 'checks_failed': return <span className={`${base} text-ds-status-warning`}><TriangleAlert size={13} aria-hidden />{label}</span>
    case 'refused': case 'rejected': case 'failed': return <span className={`${base} text-ds-status-danger`}><CircleX size={13} aria-hidden />{label}</span>
    case 'cancelled': return <span className={`${base} text-ds-muted`}><CircleSlash size={13} aria-hidden />{label}</span>
    default: return <span className={`${base} text-ds-muted`}><Clock3 size={13} aria-hidden />{label}</span>
  }
}

const branchState: Record<WorkerProgress['state'], SwarmBranchProps['status']> = {
  pending: 'queued', unknown: 'unrecorded', working: 'running', waiting: 'awaiting-permission',
  done: 'done', failed: 'failed', rejected: 'failed', refused: 'failed', cancelled: 'stopped', skipped: 'stopped',
  incomplete: 'attention', partial: 'attention', checks_failed: 'attention'
}

export type AssignmentProps = {
  intent: AgentDispatchIntentView
  dispatches?: readonly AdeDispatchRecord[]
  usage?: AdeTeamUsage
  assignments: readonly AgentDispatchAssignmentView[]
  editable: boolean
  readOnly?: boolean
  busy: boolean
  onRouteChange: (index: number, route: AgentDispatchAssignmentRoute) => void
  onInteract?: () => void
  onPendingChange?: (index: number, pending: boolean) => void
  onOpenWorker: (workerId: string, label?: string) => void
}

/** Keep actionable explanations visible even when the parent hides its worker rows. */
export function WorkerNotice({ progress, label, onOpenWorker }: {
  progress: WorkerProgress; label?: string; onOpenWorker: AssignmentProps['onOpenWorker']
}) {
  const { t } = useTranslation('common')
  const { state, reportOutcome, waitingReason } = progress
  const report = reportOutcome === 'failed' || reportOutcome === 'partial'
  if (!report && !['waiting', 'failed', 'refused', 'rejected', 'incomplete', 'checks_failed'].includes(state)) return null
  const detail = progress.detail || progress.summary
  const reason = report && (state === 'failed' || state === 'partial') ? t(`dispatchIntent.group.report.${reportOutcome}`)
    : label ? waitingReason ? t(`dispatchIntent.waitingReason.${waitingReason}`) : t(`dispatchIntent.worker.${state}`) : ''
  if (!reason && !detail) return null
  const danger = ['failed', 'refused', 'rejected'].includes(state) || reportOutcome === 'failed'
  return <div role="status" className={`flex min-w-0 items-center gap-2 px-4 py-2 text-[12px] leading-5 ${danger
    ? 'bg-ds-danger-soft text-ds-status-danger' : 'bg-ds-subtle text-ds-status-warning'}`}>
    <TriangleAlert size={14} className="shrink-0" aria-hidden />
    <span className="min-w-0 flex-1 break-words">{label ? `${label} · ` : ''}{[reason, detail].filter(Boolean).join(' — ')}</span>
    {label && progress.workerId ? <button type="button" className="shrink-0 rounded px-2 py-1 text-accent hover:bg-ds-hover"
      onClick={() => onOpenWorker(progress.workerId!, label)}>{t(state === 'waiting' ? 'dispatchIntent.timeline.viewRequest' : 'dispatchIntent.view')}</button> : null}
  </div>
}

export function AgentDispatchAssignmentList({ intent, assignments, dispatches, usage, editable, busy, onRouteChange, onInteract, onPendingChange,
  onOpenWorker, progresses, now, board, status }: AssignmentProps & {
  progresses: readonly WorkerProgress[]; now: number; board?: ReactNode; status?: ReactNode
}) {
  const { t } = useTranslation('common')
  const batch = assignments.length > 1
  const pending = dispatchRoutesEditable(intent)
  const { hideDone, control } = useBranchFilter(assignments.length, pending ? 0 : progresses.filter(p => p.state === 'done').length)
  const visible = assignments.map((_, index) => index).filter(i => !hideDone || progresses[i].state !== 'done')
  const rows = visible.map((index, position) => {
    const assignment = assignments[index]
    const progress = progresses[index]
    const elapsed = workerElapsed(progress, now)
    const record = batch ? originalDispatch(intent, index, dispatches ?? []) : undefined
    const capture = record?.capture
    const review = progress.state === 'done' && record?.state === 'completed' && record.verdict ? completedReview(record) : undefined
    // Usage belongs to the whole worker session, not just this dispatch.
    const tokens = batch && progress.workerId ? usage?.perWorker.find(row => row.workerId === progress.workerId)?.totalTokens : undefined
    const title = batch ? assignment.label : intent.recommendation.title
    const open = () => onOpenWorker(progress.workerId!, assignment.label)
    const view = batch ? (progress.state === 'waiting' ? 'dispatchIntent.timeline.viewRequest' : 'dispatchIntent.view')
      : progress.executionState === 'done' ? 'dispatchIntent.viewResult'
      : ['working', 'waiting', 'pending'].includes(progress.state) ? 'dispatchIntent.viewProgress' : 'dispatchIntent.viewHistory'
    const preview = progress.state === 'working'
      ? batch && progress.tool ? workerToolActivity(progress.tool, t) : progress.detail
      : progress.state !== 'done' ? undefined
        : batch ? previewLine(progress.summary?.trim().split('\n', 1)[0])
          : !intent.resultSummary?.trim() ? progress.summary : undefined
    const usePhase = !batch && (pending || ['reviewing', 'starting', 'queued', 'stopping', 'uncertain'].includes(intent.state) ||
      (progress.state === 'unknown' && intent.state !== 'running'))
    const Row = batch ? 'li' : 'header'
    const titleClass = `min-w-0 truncate text-left text-ds-ink ${batch ? 'text-[13px] font-medium' : 'text-[14px] font-semibold'}`
    return <Row key={index} className="min-w-0" data-dispatch-assignment={index} data-branch-state={batch ? progress.state : undefined}>
      {batch ? <SwarmBranch status={branchState[progress.state]} last={position === visible.length - 1} /> : null}
      <div className={batch ? 'ds-crew-task py-2' : 'px-4 pt-3 pb-1'}>
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
          <div className="flex min-w-0 flex-1 basis-36 items-center gap-2">
            {batch ? <AgentPortrait index={index} running={progress.state === 'working'}>
              <DispatchAgentIcon agentId={assignment.agentId} compact />
            </AgentPortrait> : <DispatchAgentIcon agentId={assignment.agentId} />}
            {progress.workerId ? <button type="button" onClick={open} className={`${titleClass} rounded hover:text-accent`} title={title}>{title}</button>
              : <span className={titleClass} title={title}>{title}</span>}
            {board}
            {batch && !editable ? <span className="flex min-w-0 max-w-[45%] overflow-hidden"><AgentDispatchRouteLabel compact route={assignment} agentName={assignment.agentName} /></span> : null}
            {!batch && preview ? <span className="min-w-0 max-w-[35%] truncate text-[12px] text-ds-muted" title={preview} data-dispatch-preview>{preview}</span> : null}
          </div>
          <div className="ml-auto flex max-w-full flex-wrap items-center justify-end gap-x-3 gap-y-1">
            {usePhase ? status : !pending ? <ProgressChip progress={progress} /> : null}
            {!pending ? <span className="text-[12px] tabular-nums text-ds-muted" title={t(elapsed === null ? 'dispatchIntent.group.timingUnknown' : 'dispatchIntent.group.elapsed')} data-dispatch-elapsed>
              {elapsed === null ? '—' : formatDispatchClock(elapsed)}
            </span> : null}
            {progress.workerId ? <button type="button" onClick={open} className="inline-flex items-center gap-0.5 rounded-md px-1.5 py-1 text-[12px] font-medium text-accent hover:bg-ds-hover"
              aria-label={batch ? `${t(progress.state === 'waiting' ? view : 'dispatchIntent.viewProcess')} · ${title}` : t(view)}>
              {t(view)}<ChevronRight size={13} aria-hidden />
            </button> : null}
          </div>
        </div>
        {batch && preview ? <div className="ds-crew-steps ms-9 min-w-0 text-[12px] leading-5 text-ds-muted">
          {progress.note ? <span className="block truncate" title={progress.note}>{progress.note}</span> : null}
          <span key={progress.tool ?? progress.state} className="block truncate" title={progress.state === 'done' ? progress.summary?.slice(0, 300) : progress.tool || preview} data-dispatch-preview>
            {preview}
          </span>
        </div> : null}
        {batch && (tokens || capture?.changedFiles || review) ? (
          <div className="ms-9 mt-0.5 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5 text-[11.5px] text-ds-muted">
            {review ? <span className={review === 'passed' ? 'text-ds-status-success' : review === 'needs_changes' ? 'text-ds-status-warning' : ''}>
              {t(`dispatchIntent.worker.${review}`)}
            </span> : null}
            {tokens && tokens > 0 ? <span className="tabular-nums" title={t('dispatchIntent.group.sessionUsage', { tokens })}>
              {t('dispatchIntent.group.sessionUsage', { tokens: formatWorkerTokens(tokens) })}
            </span> : null}
            {capture && capture.changedFiles > 0 ? <span className="inline-flex gap-1.5 tabular-nums">
              {t('dispatchIntent.group.files', { count: capture.changedFiles })}
              <span className="text-ds-status-success">+{capture.insertions}</span>
              <span className="text-ds-status-danger">−{capture.deletions}</span>
            </span> : null}
          </div>
        ) : null}
        {editable ? <div className="mt-2 flex min-w-0 flex-wrap items-center gap-2">
          <AgentDispatchRoutePicker route={assignment} disabled={busy} roleUse="worker" workspace={intent.recommendation.workspace}
            onChange={(route) => onRouteChange(index, route)} onInteract={onInteract}
            onPendingChange={onPendingChange ? (value) => onPendingChange(index, value) : undefined} />
        </div> : null}
        {pending && assignment.workspaceIsolation === 'worktree' ? <p className="mt-1 text-[12px] leading-5 text-ds-muted"
          data-dispatch-workspace-isolation="worktree">{t('dispatchIntent.isolatedWorkspaceHint')}</p> : null}
      </div>
      <WorkerNotice progress={progress} onOpenWorker={onOpenWorker} />
    </Row>
  })
  return batch ? <>
    <ol className="ds-crew-tree" data-dispatch-assignments>{rows}</ol>
    {control}
  </> : rows[0]
}

export function DispatchAssignmentDetails({ intent, dispatches = [], index, readOnly }: Pick<AssignmentProps, 'intent' | 'dispatches' | 'readOnly'> & { index: number }) {
  const { t } = useTranslation('common')
  const original = originalDispatch(intent, index, dispatches)
  const review = original?.state === 'completed' ? completedReview(original) : undefined
  const target = (original?.verdict?.revision ?? original?.revision)?.target
  const workspaceId = target?.kind === 'task-workspace' ? target.workspaceId : undefined
  const workerId = original?.prelaunchDisposition || (!original && intent.target?.dispatchIds?.[index]) ? undefined : intent.target?.workerIds?.[index]
  const record = useTaskWorktreeRecord(workerId, `${original?.state}:${original?.finishedAt ?? ''}`, workspaceId)
  // Legacy rows without a workspace ID must not act on a later assignment.
  const matches = workerId && record && (workspaceId || !original?.finishedAt || record.createdAt <= original.finishedAt)
  return <>
    {review ? <p className="mt-1 whitespace-pre-wrap leading-5" data-dispatch-review={review}>
      {t(`dispatchIntent.worker.${review}`)}{original?.verdict?.notes?.trim() ? ` · ${original.verdict.notes.trim()}` : null}
    </p> : null}
    {matches ? <div className="mt-1"><TaskWorkspaceRetention key={record.workspaceId} record={record} readOnly={readOnly} /></div> : null}
  </>
}
