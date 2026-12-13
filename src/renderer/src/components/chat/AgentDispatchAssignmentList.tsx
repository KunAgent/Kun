import type { ReactNode } from 'react'
import type { AdeDispatchRecord } from '@shared/ade-teams'
import { useTranslation } from 'react-i18next'
import { ChevronRight, CircleCheck, CircleSlash, CircleX, Loader2, TriangleAlert } from 'lucide-react'
import { KubaiClock as Clock3, KubaiHand as Hand } from '../icons/kubai-main-icons'
import type { AgentDispatchAssignmentRoute, AgentDispatchAssignmentView, AgentDispatchIntentView } from '@shared/agent-dispatch'
import { AgentIcon } from '../agent-icon'
import { agentIconId } from '../../lib/agent-icon-aliases'
import { AgentDispatchRouteLabel, AgentDispatchRoutePicker } from './AgentDispatchRoutePicker'
import { TaskWorkspaceRetention } from '../TaskWorkspaceRetention'
import { useTaskWorktreeRecord } from '../use-task-worktree-record'
import { dispatchRoutesEditable, formatDispatchClock, originalDispatch, workerElapsed, type WorkerProgress } from './agent-dispatch-card-model'

function ProgressChip({ progress }: { progress: WorkerProgress }) {
  const { t } = useTranslation('common')
  const label = progress.waitingReason ? t(`dispatchIntent.waitingReason.${progress.waitingReason}`) : t(`dispatchIntent.worker.${progress.state}`)
  const base = 'inline-flex min-w-0 max-w-full items-center gap-1 text-[12px]'
  switch (progress.state) {
    case 'working': return <span className={`${base} text-ds-status-running`} title={progress.detail}>
      <Loader2 size={13} className="shrink-0 animate-spin motion-reduce:animate-none" aria-hidden />{label}</span>
    case 'waiting': return <span className={`${base} text-ds-status-warning`}><Hand size={13} aria-hidden />{label}</span>
    case 'passed': case 'waived': return <span className={`${base} text-ds-status-success`}><CircleCheck size={13} aria-hidden />{label}</span>
    case 'needs_changes': case 'awaiting_review': return <span className={`${base} text-ds-status-warning`}><Clock3 size={13} aria-hidden />{label}</span>
    case 'refused': case 'rejected': case 'failed': return <span className={`${base} text-ds-status-danger`}><CircleX size={13} aria-hidden />{label}</span>
    case 'cancelled': return <span className={`${base} text-ds-muted`}><CircleSlash size={13} aria-hidden />{label}</span>
    default: return <span className={`${base} text-ds-muted`}><Clock3 size={13} aria-hidden />{label}</span>
  }
}

export type AssignmentProps = {
  intent: AgentDispatchIntentView
  dispatches?: readonly AdeDispatchRecord[]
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
  const review = progress.state === 'rejected' || progress.state === 'needs_changes'
  const report = progress.reportOutcome === 'failed' || progress.reportOutcome === 'partial'
  if (!review && !report && !['waiting', 'failed', 'refused'].includes(progress.state)) return null
  const detail = review ? progress.detail || progress.summary : progress.summary || progress.detail
  const reason = report && !review ? t(`dispatchIntent.group.report.${progress.reportOutcome}`)
    : label ? progress.waitingReason ? t(`dispatchIntent.waitingReason.${progress.waitingReason}`) : t(`dispatchIntent.worker.${progress.state}`) : ''
  if (!reason && !detail) return null
  const danger = ['failed', 'refused', 'rejected'].includes(progress.state) || progress.reportOutcome === 'failed'
  return <div role="status" className={`flex min-w-0 items-center gap-2 px-4 py-2 text-[12px] leading-5 ${danger
    ? 'bg-ds-danger-soft text-ds-status-danger' : 'bg-ds-subtle text-ds-status-warning'}`}>
    <TriangleAlert size={14} className="shrink-0" aria-hidden />
    <span className="min-w-0 flex-1 break-words">{label ? `${label} · ` : ''}{[reason, detail].filter(Boolean).join(' — ')}</span>
    {label && progress.workerId ? <button type="button" className="shrink-0 rounded px-2 py-1 text-accent hover:bg-ds-hover"
      onClick={() => onOpenWorker(progress.workerId!, label)}>{t('dispatchIntent.view')}</button> : null}
  </div>
}

export function AgentDispatchAssignmentList({ intent, assignments, editable, busy, onRouteChange, onInteract, onPendingChange,
  onOpenWorker, progresses, now, board, status }: AssignmentProps & {
  progresses: readonly WorkerProgress[]; now: number; board?: ReactNode; status?: ReactNode
}) {
  const { t } = useTranslation('common')
  const batch = assignments.length > 1
  const pending = dispatchRoutesEditable(intent)
  const rows = assignments.map((assignment, index) => {
    const progress = progresses[index]
    const elapsed = workerElapsed(progress, now)
    const title = batch ? assignment.label : intent.recommendation.title
    const open = () => onOpenWorker(progress.workerId!, assignment.label)
    const view = batch ? 'dispatchIntent.view' : progress.executionState === 'done' ? 'dispatchIntent.viewResult'
      : ['working', 'waiting', 'pending'].includes(progress.state) ? 'dispatchIntent.viewProgress' : 'dispatchIntent.viewHistory'
    const preview = progress.state === 'working' ? progress.detail : progress.executionState === 'done' &&
      !['rejected', 'needs_changes'].includes(progress.state) && (!progress.reportOutcome || progress.reportOutcome === 'succeeded') &&
      (batch || !intent.resultSummary?.trim()) ? progress.summary : undefined
    const usePhase = !batch && (pending || ['reviewing', 'starting', 'queued', 'stopping', 'uncertain'].includes(intent.state) ||
      (progress.state === 'unknown' && intent.state !== 'running'))
    const Row = batch ? 'li' : 'header'
    const titleClass = `min-w-0 truncate text-left text-ds-ink ${batch ? 'text-[13px] font-medium' : 'text-[14px] font-semibold'}`
    return <Row key={index} className="min-w-0" data-dispatch-assignment={index}>
      <div className={batch ? 'px-4 py-1.5' : 'px-4 pt-3 pb-1'}>
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
          <div className="flex min-w-0 flex-1 basis-36 items-center gap-2">
            <span className={batch ? 'shrink-0 text-ds-muted' : 'flex size-7 shrink-0 items-center justify-center rounded-full bg-ds-subtle'} aria-hidden>
              <AgentIcon harnessId={agentIconId(assignment.agentId)} size={batch ? 16 : 15} />
            </span>
            {progress.workerId ? <button type="button" onClick={open} className={`${titleClass} rounded hover:text-accent`} title={title}>{title}</button>
              : <span className={titleClass} title={title}>{title}</span>}
            {board}
            {batch && !editable ? <span className="flex min-w-0 max-w-[45%] overflow-hidden"><AgentDispatchRouteLabel compact route={assignment} agentName={assignment.agentName} /></span> : null}
            {preview ? <span className="min-w-0 max-w-[35%] truncate text-[12px] text-ds-muted" title={preview} data-dispatch-preview>{preview}</span> : null}
          </div>
          <div className="ml-auto flex max-w-full flex-wrap items-center justify-end gap-x-3 gap-y-1">
            {usePhase ? status : !pending ? <ProgressChip progress={progress} /> : null}
            {!pending ? <span className="text-[12px] tabular-nums text-ds-muted" title={t(elapsed === null ? 'dispatchIntent.group.timingUnknown' : 'dispatchIntent.group.elapsed')} data-dispatch-elapsed>
              {elapsed === null ? '—' : formatDispatchClock(elapsed)}
            </span> : null}
            {progress.workerId ? <button type="button" onClick={open} className="inline-flex items-center gap-0.5 rounded-md px-1.5 py-1 text-[12px] font-medium text-accent hover:bg-ds-hover"
              aria-label={batch ? `${t('dispatchIntent.viewProcess')} ${index + 1}` : t(view)}>
              {t(view)}<ChevronRight size={13} aria-hidden />
            </button> : null}
          </div>
        </div>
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
  return batch ? <ol className="divide-y divide-ds-border-muted border-t border-ds-border-muted" data-dispatch-assignments>{rows}</ol> : rows[0]
}

export function DispatchWorktreeStatus({ intent, dispatches = [], index, readOnly }: Pick<AssignmentProps, 'intent' | 'dispatches' | 'readOnly'> & { index: number }) {
  const original = originalDispatch(intent, index, dispatches)
  const target = (original?.verdict?.revision ?? original?.revision)?.target
  const workspaceId = target?.kind === 'task-workspace' ? target.workspaceId : undefined
  const workerId = original?.prelaunchDisposition || (!original && intent.target?.dispatchIds?.[index]) ? undefined : intent.target?.workerIds?.[index]
  const record = useTaskWorktreeRecord(workerId, `${original?.state}:${original?.finishedAt ?? ''}`, workspaceId)
  // Legacy rows without a workspace ID must not act on a later assignment.
  const matches = workerId && record && (workspaceId || !original?.finishedAt || record.createdAt <= original.finishedAt)
  return matches ? <div className="mt-1"><TaskWorkspaceRetention key={record.workspaceId} record={record} readOnly={readOnly} /></div> : null
}
