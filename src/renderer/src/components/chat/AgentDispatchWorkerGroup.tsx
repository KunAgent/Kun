import { useEffect, useState, type ReactNode } from 'react'
import { InlineAgentToggle } from './InlineAgentToggle'
import { CircleCheck } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { AdeQuestionRecord } from '@shared/ade-teams'
import { harnessDisplayName } from '../../lib/harness-display-name'
import { useActivityStore } from '../../store/activity-store'
import { AgentIcon } from '../agent-icon'
import { AgentGroupActivity, AgentGroupToggle, AgentPortrait, useAgentDisclosure, type TeamUpdate } from './AgentGroup'
import { AgentDispatchAssignmentList, DispatchAgentIcon, WorkerNotice, type AssignmentProps } from './AgentDispatchAssignmentList'
import { dispatchGroupElapsed, dispatchRollup, formatDispatchClock, workerProgress, type WorkerProgress } from './agent-dispatch-card-model'
import { dispatchGroupEvents } from './agent-group-events'

type GroupProps = AssignmentProps & {
  status: ReactNode
  board: ReactNode
  lead: string
  questions?: readonly AdeQuestionRecord[]
}

const updateKind = {
  assignment: 'assigned', question: 'question', reply: 'reply', userReply: 'reply',
  progress: 'progress', report: 'result', failure: 'issue'
} as const

function workerUpdates(props: GroupProps, progresses: WorkerProgress[]): TeamUpdate[] {
  const { intent, dispatches = [], questions = [], assignments } = props
  const members = assignments.map(({ agentId, agentName, label }) => ({
    name: agentName || harnessDisplayName(agentId), task: label, icon: <AgentIcon harnessId={agentId} size={14} />
  }))
  // The shared activity view expects insertion order (oldest first for equal timestamps).
  return dispatchGroupEvents(intent, dispatches, questions, progresses).reverse().flatMap(event => {
    const member = members[event.memberIndex]
    return member ? [{ key: event.id, member, kind: updateKind[event.kind],
      message: event.text, time: event.at, fromUser: event.fromUser }] : []
  })
}

/** One clock per dispatch intent; only batches have a group disclosure. */
export function AgentDispatchWorkerGroup(props: GroupProps) {
  const { status, board, lead, questions, ...list } = props
  const { intent, assignments, dispatches } = list
  const { t } = useTranslation('common')
  const disclosure = useAgentDisclosure(true, props.editable)
  const rows = useActivityStore((state) => state.rows)
  const progresses = assignments.map((_, index) => workerProgress(intent, index, rows, dispatches, questions))
  const [now, setNow] = useState(Date.now)
  const ticking = progresses.some((progress) => progress.startedAt && !progress.finishedAt &&
    ['working', 'waiting'].includes(progress.executionState))
  useEffect(() => {
    if (!ticking) return
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 1_000)
    return () => clearInterval(timer)
  }, [ticking])
  if (assignments.length === 1) return <AgentDispatchAssignmentList {...list} progresses={progresses}
    now={now} board={board} status={status} />

  const { open, id, root } = disclosure
  const elapsed = dispatchGroupElapsed(progresses, now)
  const counts = dispatchRollup(progresses)
  const allDone = counts.done === progresses.length && ['running', 'completed', 'awaiting_parent'].includes(intent.state)
  const summarize = ['running', 'completed', 'awaiting_parent', 'cancelled', 'failed'].includes(intent.state) &&
    counts.unknown !== progresses.length && counts.done !== progresses.length
  const rollup = allDone ? <span className="inline-flex items-center gap-1 rounded-full bg-ds-success-soft px-2.5 py-1 font-medium text-ds-status-success">
    <CircleCheck size={13} aria-hidden />{t('dispatchIntent.group.done', { count: counts.done })}
  </span> : summarize ? <span className="flex flex-wrap gap-x-2" data-dispatch-rollup>
    {Object.entries(counts).map(([state, count]) => count ? <span key={state} className={state === 'waiting' || state === 'incomplete'
      ? 'order-first text-ds-status-warning' : ['failed', 'refused'].includes(state) ? 'text-ds-status-danger'
        : state === 'working' ? 'ds-crew-live' : state === 'done' ? 'text-ds-status-success' : undefined}>
      {t(`dispatchIntent.group.${state}`, { count })}
    </span> : null)}
  </span> : status
  return <div ref={root} className="ds-crew min-w-0">
    <header className="flex min-w-0 px-2 py-1">
      <AgentGroupToggle disclosure={disclosure} lead={lead} count={assignments.length}
        title={intent.recommendation.title} subtitle={t('dispatchIntent.group.title', { count: assignments.length })}
        portraits={assignments.slice(0, 3).map((assignment, index) => (
          <AgentPortrait key={index} index={index} running={progresses[index].state === 'working'}>
            <DispatchAgentIcon agentId={assignment.agentId} compact />
          </AgentPortrait>
        ))}
        status={rollup} elapsed={elapsed !== null ? <span className="tabular-nums" title={t('dispatchIntent.group.elapsed')}
          data-dispatch-group-elapsed>{formatDispatchClock(elapsed)}</span> : null} />
    </header>
    <div id={id} hidden={!open}>
      {open ? <>
        <AgentDispatchAssignmentList {...list} progresses={progresses} now={now} />
        <AgentGroupActivity updates={workerUpdates(props, progresses)} lead={lead} />
      </> : null}
    </div>
    {!open ? progresses.map((progress, index) => <WorkerNotice key={index} progress={progress}
      label={assignments[index].label} onOpenWorker={props.onOpenWorker} />) : null}
  </div>
}

/** Reuse the original interactive dispatch card as the expanded view. */
export function InlineWorkers({ intent, assignments, dispatches, questions, onOpenWorker, children }:
  Pick<GroupProps, 'intent' | 'assignments' | 'dispatches' | 'questions' | 'onOpenWorker'> & { children: ReactNode }) {
  const { t } = useTranslation('common')
  const disclosure = useAgentDisclosure(false)
  const rows = useActivityStore(state => state.rows)
  const progresses = assignments.map((_, index) => workerProgress(intent, index, rows, dispatches, questions))
  const counts = dispatchRollup(progresses)
  const summary = (counts.pending === assignments.length && ['starting', 'queued'].includes(intent.state)) ||
      (counts.unknown === assignments.length && ['failed', 'cancelled'].includes(intent.state))
    ? t(`dispatchIntent.status.${intent.state}`)
    : Object.entries(counts).filter(([, count]) => count).map(([state, count]) => t(`dispatchIntent.group.${state}`, { count })).join(' · ')
  return <div ref={disclosure.root} className="ds-crew min-w-0">
    <InlineAgentToggle disclosure={disclosure} labels={assignments.map(a => a.label)}
      portraits={assignments.slice(0, 3).map((a, i) => (
        <AgentPortrait key={i} index={i} running={progresses[i].state === 'working'}>
          <AgentIcon harnessId={a.agentId} size={18} />
        </AgentPortrait>
      ))} status={summary} />
    <div id={disclosure.id} hidden={!disclosure.open}>{disclosure.open && children}</div>
    {!disclosure.open && progresses.map((progress, i) => <WorkerNotice key={i} progress={progress}
      label={assignments[i].label} onOpenWorker={onOpenWorker} />)}
  </div>
}
