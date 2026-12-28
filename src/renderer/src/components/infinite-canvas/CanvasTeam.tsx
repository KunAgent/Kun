import { useEffect, useLayoutEffect, useRef, useState, type ReactElement } from 'react'
import { ArrowUpRight, RefreshCw } from 'lucide-react'
import type { ThreadDetail } from '../../agent/provider-types'
import { useChatStore } from '../../store/chat-store'
import { useTeamWorkers } from '../workers/use-team-workers'
import { useWorkerClock } from '../workers/use-worker-clock'
import { formatWorkerClock, formatWorkerTokens, workerIsLive, workerMetaParts, workerStatus } from '../workers/worker-presentation'
import { summarizeWorkerRows } from '../workers/worker-row-data'
import { WorkerAvatar } from '../workers/WorkerParts'
import { WorkerSession } from '../workers/WorkerSessionPanel'
import { ActivityBar, CanvasActivity, type AgentView } from './CanvasActivity'
import { activityText } from './canvas-activity'
import { canvasThread, unavailable } from './canvas-agent-session'
import type { Phase } from './canvas-attention'
import { pendingDecision, taskStart, teamPhase, teamTasks, timestamp, workerGuard, workerPhase, type TeamPhase, type TeamTask } from './canvas-team'
import './canvas-team.css'

export type CanvasTeamProps = {
  root: string
  managerId: string
  draftScope?: string
  active: boolean
  zh: boolean
  workerId?: string
  onShowWorkers: (workers: { id: string; label: string }[]) => void
  onPhase: (phase?: Phase, startedAt?: number, turnId?: string) => void
}

export function CanvasTeam(props: CanvasTeamProps) {
  const ready = useChatStore(state => state.runtimeConnection === 'ready')
  const { root, managerId, workerId, active, zh } = props
  if (!active) return null
  return <div className="canvas-team" onKeyDown={event => event.stopPropagation()} onKeyUp={event => event.stopPropagation()}>
    {ready && root.trim() && managerId.trim() && (workerId === undefined || workerId.trim())
      ? <Binding key={JSON.stringify([root, managerId, workerId, props.draftScope])} {...props} />
      : <div className="ct-empty" role="alert">{zh ? '请检查目录及运行时连接。' : 'Check the folder and runtime connection.'}</div>}
  </div>
}

function Binding(props: CanvasTeamProps) {
  const { root, managerId, zh } = props
  const [retry, setRetry] = useState(0)
  const [manager, setManager] = useState<string | null>()
  useEffect(() => {
    let current = true
    void canvasThread(root, managerId).then(thread => {
      if (current) setManager(thread ? activityText(thread.title) : null)
    }, () => { if (current) setManager(null) })
    return () => { current = false }
  }, [root, managerId, retry])
  if (manager === null) return <Notice zh={zh} retry={() => { setManager(undefined); setRetry(n => n + 1) }}>{unavailable(zh)}</Notice>
  if (manager === undefined) return <Notice zh={zh} />
  return <Roster {...props} manager={manager} />
}

function Notice({ zh, children, retry }: { zh: boolean; children?: string; retry?: () => void }) {
  return <div className="ct-empty" role="status">
    {children ?? (zh ? '正在加载团队…' : 'Loading team…')}
    {retry && <button type="button" onClick={retry}>{zh ? '重试' : 'Retry'}</button>}
  </div>
}

function Report({ onPhase, value: { phase, startedAt, turnId } }: Pick<CanvasTeamProps, 'onPhase'> & { value: TeamPhase }) {
  useEffect(() => { onPhase(phase, startedAt, turnId) }, [onPhase, phase, startedAt, turnId])
  useEffect(() => () => onPhase(), [onPhase])
  return null
}

function Roster(props: CanvasTeamProps & { manager: string }) {
  const { managerId, workerId, zh, manager, onShowWorkers, onPhase } = props
  const { overview, rows, loaded, loadFailed, reload } = useTeamWorkers(managerId, true)
  const tasks = teamTasks(managerId, overview, rows)
  const stats = summarizeWorkerRows(tasks.map(task => task.row))
  const selected = tasks.find(entry => entry.row.workerId === workerId)
  const live = workerId ? !!selected && workerIsLive(selected.row) : !!(stats.running || stats.waiting)
  const now = useWorkerClock(!workerId && live)
  // Activity changes are debounced by the shared hook. Repair missed events
  // during a run without polling the entire settled roster indefinitely.
  useEffect(() => {
    if (!live) return
    const timer = window.setInterval(() => void reload(), 5000)
    return () => window.clearInterval(timer)
  }, [live, reload])
  if (loadFailed || (overview && overview.team.managerThreadId !== managerId)) {
    return <Notice zh={zh} retry={reload}>{zh ? '无法验证团队。' : 'Cannot verify team.'}</Notice>
  }
  if (!loaded) return <Notice zh={zh} />
  if (workerId) {
    return selected && overview
      ? <WorkerCard key={overview.team.teamId} {...props} task={selected} teamId={overview.team.teamId} reload={reload} />
      : <Notice zh={zh} retry={reload}>{zh ? '此成员不在当前团队中。' : 'Worker not on this team.'}</Notice>
  }
  const refresh = zh ? '刷新' : 'Refresh'
  const links = tasks.map(({ row }) => ({ id: row.workerId, label: activityText(row.label) || (zh ? '成员' : 'Worker') }))
  return <>
    <Report onPhase={onPhase} value={teamPhase(tasks)} />
    <div className="ct-heading">
      <strong title={manager}>{manager || (zh ? '团队任务' : 'Team tasks')}</strong>
      <button type="button" title={refresh} aria-label={refresh} onClick={() => void reload()}><RefreshCw size={14} /></button>
      <button type="button" className="ct-all" disabled={!links.length} onClick={() => onShowWorkers(links)}>
        {zh ? '展开全部' : 'Show all'} · {stats.total}
      </button>
    </div>
    <div className="ct-stats">
      <span>{zh ? '执行中' : 'Running'} {stats.running}</span>
      <span>{zh ? '等待' : 'Waiting'} {stats.waiting}</span>
      <span>{zh ? '结束或空闲' : 'Done or idle'} {stats.done}</span>
      <span>{zh ? '失败' : 'Failed'} {stats.failed}</span>
      {overview?.usage && <span>{formatWorkerTokens(overview.usage.totalTokens)} tok</span>}
    </div>
    {!tasks.length && <Notice zh={zh}>{zh ? '暂无成员，派发任务后会在这里显示。' : 'Workers will appear here when assigned.'}</Notice>}
    {!!tasks.length && <div className="ct-list">
      {tasks.map((task, index) => {
        const { row } = task
        const link = links[index]
        const { kind, tone } = workerStatus(row)
        const status = {
          working: ['运行中', 'Running'], question: ['待回答', 'Question'], waiting: ['等待', 'Waiting'],
          approval: ['待审批', 'Approval'], failed: ['失败', 'Failed'], done: ['完成', 'Done'],
          released: ['已释放', 'Released'], idle: ['空闲', 'Idle']
        }[kind][zh ? 0 : 1]
        const meta = workerMetaParts(row).join(' · ')
        return <article className="ct-member" key={link.id}>
          <div className="ct-line">
            <WorkerAvatar workerId={link.id} size={24} />
            <strong title={link.label}>{link.label}</strong>
            <span className="ds-worker-tone ds-worker-tone-pill" data-tone={tone}>{status}</span>
            <button type="button" aria-label={`${zh ? '展开' : 'Show'} ${link.label}`} onClick={() => onShowWorkers([link])}>
              {zh ? '展开' : 'Show'} <ArrowUpRight size={13} />
            </button>
          </div>
          <TaskSummary task={task} zh={zh} now={now} />
          {meta && <small>{meta}</small>}
        </article>
      })}
    </div>}
  </>
}

function TaskSummary({ task, zh, now }: { task: TeamTask; zh: boolean; now: number }) {
  const { row, dispatch } = task
  const title = activityText(dispatch?.title || row.role || '')
  const live = workerIsLive(row)
  const start = taskStart(task)
  const end = live ? now : timestamp(dispatch?.finishedAt)
  const update = activityText(row.openQuestion?.question || (live && (row.progressNote || row.activityRow?.currentTool)) ||
    dispatch?.failureReason || dispatch?.workerReport?.summary || dispatch?.resultExcerpt || row.lastMessagePreview || row.progressNote || '')
  const changes = row.diffStats
  return <div className="ct-task">
    <div className="ct-line">
      <span title={title}>{title || (zh ? '暂无任务' : 'No assignment')}</span>
      {start && end && end >= start ? <time>{formatWorkerClock(end - start)}</time> : null}
      {changes && <small>{changes.changedFiles} {zh ? '个文件' : 'files'} <span className="text-ds-diff-added">+{changes.insertions}</span> <span className="text-ds-diff-removed">−{changes.deletions}</span></small>}
    </div>
    {update && update !== title && <p title={update}>{update}</p>}
  </div>
}

function WorkerCard({ root, draftScope, managerId, teamId, task, reload, zh, onPhase }: CanvasTeamProps & {
  teamId: string; task: TeamTask; reload: () => Promise<void>
}) {
  const { row } = task
  const mounted = useRef(false)
  useLayoutEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])
  const guard = workerGuard(root, managerId, teamId, row.workerId, () => mounted.current, zh)
  return <WorkerSession className="ct-session" row={row} reload={() => mounted.current ? reload() : Promise.resolve()} embedded={{
    draftKey: JSON.stringify(['canvas', root, draftScope, managerId, teamId, row.workerId]),
    guard,
    inputRestriction: detail => {
      if (row.state !== 'active') return
      if (!detail) return zh ? '等待会话验证…' : 'Waiting for conversation…'
      if (pendingDecision(detail) || row.waitingReason === 'approval' || row.waitingReason === 'user_input' ||
        (row.waitingReason === 'question' && !row.openQuestion)) {
        return zh ? '请在 Code 中处理待确认事项。' : 'Review the pending request in Code.'
      }
    },
    renderTranscript: (detail, transcript, open) => <WorkerViews task={task} detail={detail} transcript={transcript}
      root={row.activityRow?.workspace.path || root} zh={zh} open={open} onPhase={onPhase} />
  }} />
}

function WorkerViews({ task, detail, transcript, root, zh, open, onPhase }: Pick<CanvasTeamProps, 'root' | 'zh' | 'onPhase'> & {
  task: TeamTask; detail: ThreadDetail | null; transcript: ReactElement; open: () => void
}) {
  const [view, select] = useState<AgentView>('chat')
  const phase = workerPhase(task, detail)
  const now = useWorkerClock(!!phase.startedAt)
  return <>
    <Report value={phase} onPhase={onPhase} />
    <TaskSummary task={task} zh={zh} now={now} />
    <ActivityBar view={view} select={select} zh={zh} blocks={detail?.blocks} needs={phase.phase === 'waiting' ? 1 : 0} />
    {view === 'chat' || !detail ? transcript : <CanvasActivity view={view} detail={detail} root={root} zh={zh} open={open} />}
  </>
}
