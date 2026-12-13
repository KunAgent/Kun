import { useEffect, useId, useState, type ReactNode } from 'react'
import { ChevronDown } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { useActivityStore } from '../../store/activity-store'
import { AgentIcon } from '../agent-icon'
import { agentIconId } from '../../lib/agent-icon-aliases'
import { AgentDispatchAssignmentList, WorkerNotice, type AssignmentProps } from './AgentDispatchAssignmentList'
import { dispatchGroupElapsed, dispatchRollup, formatDispatchClock, workerProgress } from './agent-dispatch-card-model'

/** One clock per dispatch intent; only batches have a group disclosure. */
export function AgentDispatchWorkerGroup({ status, board, ...props }: AssignmentProps & { status: ReactNode; board: ReactNode }) {
  const { t } = useTranslation('common')
  const id = useId()
  const rows = useActivityStore((state) => state.rows)
  const progresses = props.assignments.map((_, index) => workerProgress(props.intent, index, rows, props.dispatches))
  const [expanded, setExpanded] = useState(true)
  const [now, setNow] = useState(Date.now)
  const ticking = progresses.some((progress) => progress.startedAt && !progress.finishedAt &&
    ['working', 'waiting'].includes(progress.executionState))
  useEffect(() => {
    if (!ticking) return
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 1_000)
    return () => clearInterval(timer)
  }, [ticking])
  if (props.assignments.length === 1) return <AgentDispatchAssignmentList {...props} progresses={progresses}
    now={now} board={board} status={status} />

  const open = props.editable || expanded
  const elapsed = dispatchGroupElapsed(progresses, now)
  const counts = dispatchRollup(progresses)
  // When the whole batch has stopped executing, the review verdict is more useful than “N done”.
  const summarize = ['running', 'completed', 'awaiting_parent', 'cancelled', 'failed'].includes(props.intent.state) &&
    counts.unknown !== progresses.length && !(counts.done === progresses.length && props.intent.state !== 'running')
  return <>
    <header className="flex min-w-0 flex-wrap items-center gap-2 px-4 py-2.5">
      <button type="button" aria-expanded={open} aria-controls={id} disabled={props.editable}
        onClick={() => setExpanded((value) => !value)}
        className="flex min-w-0 items-center gap-2 rounded-lg text-left focus-visible:ring-2 focus-visible:ring-accent disabled:cursor-default">
        <span className="flex shrink-0 -space-x-2" aria-hidden>
          {props.assignments.slice(0, 3).map((assignment, index) => <span key={index}
            className="flex size-7 items-center justify-center rounded-full border border-ds-card bg-ds-subtle">
            <AgentIcon harnessId={agentIconId(assignment.agentId)} size={15} />
          </span>)}
        </span>
        <span className="truncate text-[14px] font-semibold text-ds-ink" title={props.intent.recommendation.title}>
          {t('dispatchIntent.group.title', { count: props.assignments.length })}
        </span>
        {!props.editable ? <ChevronDown size={14} aria-hidden className={`shrink-0 text-ds-muted transition-transform motion-reduce:transition-none ${open ? 'rotate-180' : ''}`} /> : null}
      </button>
      <div className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-x-3 gap-y-1 text-[12px] text-ds-muted">
        {summarize ? <span className="flex flex-wrap gap-x-2" data-dispatch-rollup>
          {Object.entries(counts).map(([state, count]) => count ? <span key={state} className={state === 'waiting'
            ? 'text-ds-status-warning' : ['failed', 'refused'].includes(state) ? 'text-ds-status-danger' : undefined}>
            {t(`dispatchIntent.group.${state}`, { count })}
          </span> : null)}
        </span> : status}
        {elapsed !== null ? <span className="tabular-nums" title={t('dispatchIntent.group.elapsed')} data-dispatch-group-elapsed>{formatDispatchClock(elapsed)}</span> : null}
      </div>
    </header>
    <div id={id} hidden={!open}>
      {open ? <AgentDispatchAssignmentList {...props} progresses={progresses} now={now} /> : null}
    </div>
    {!open ? progresses.map((progress, index) => <WorkerNotice key={index} progress={progress}
      label={props.assignments[index].label} onOpenWorker={props.onOpenWorker} />) : null}
  </>
}
