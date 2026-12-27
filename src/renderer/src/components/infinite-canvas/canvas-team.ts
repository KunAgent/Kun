import type { AdeDispatchRecord, AdeTeamOverview } from '@shared/ade-teams'
import { getProvider } from '../../agent/registry'
import type { ThreadDetail } from '../../agent/provider-types'
import { workspaceDirectoryExists } from '../../lib/workspace-availability'
import { useActivityStore } from '../../store/activity-store'
import { threadWorkspaceBlocksSend } from '../../store/task-workspace-store'
import { pendingRequests } from './canvas-activity'
import { workerTurnRunning } from '../workers/use-worker-transcript'
import type { WorkerInputGuard } from '../workers/worker-local-input'
import { workerStatus } from '../workers/worker-presentation'
import type { WorkerRowData } from '../workers/worker-row-data'
import { canvasThread } from './canvas-agent-session'
import type { Phase } from './canvas-attention'

export type TeamTask = { row: WorkerRowData; dispatch?: AdeDispatchRecord }
export type TeamPhase = { phase?: Phase; startedAt?: number; turnId?: string }

// The collaboration hook also returns children and provisional workers. Neither
// is sufficient authority to open a transcript, even with a matching teamId.
export function teamTasks(managerId: string, overview: AdeTeamOverview | null, rows: WorkerRowData[]): TeamTask[] {
  if (!overview || overview.team.managerThreadId !== managerId || !overview.team.teamId) return []
  const { team } = overview
  const latest = new Map<string, AdeDispatchRecord>()
  for (const dispatch of overview.dispatches) {
    if (dispatch.teamId !== team.teamId) continue
    const last = latest.get(dispatch.workerId)
    if (!last || Date.parse(dispatch.updatedAt) >= Date.parse(last.updatedAt)) latest.set(dispatch.workerId, dispatch)
  }
  const members = new Map(team.workers.map(worker => [worker.workerId, worker]))
  const tasks: TeamTask[] = []
  for (const entry of rows) {
    const id = entry.workerId
    const member = members.get(id)
    if (!member || !id.trim() || id === managerId || entry.child) continue
    members.delete(id)
    const activity = entry.activityRow
    if (activity && (activity.parentThreadId !== managerId || activity.threadId !== id ||
      (activity.teamId && activity.teamId !== team.teamId) || (activity.childLauncher && activity.childLauncher !== 'manager-worker'))) continue
    const dispatch = latest.get(id)
    const row: WorkerRowData = { ...entry, state: team.status === 'ended' ? 'released' : member.state, control: member.control }
    if (!dispatch) {
      row.diffStats = undefined
      row.dispatchState = undefined
    }
    // An accepted dispatch is not necessarily finished. Conversely an unused
    // seat must not keep the team's clock ticking without an actual task.
    if (!activity || activity.restoredUnconfirmed) {
      row.waitingReason = undefined
      if (!dispatch) row.bucket = 'idle'
      else if (dispatch.state === 'failed') row.bucket = 'needs-you'
      else if (dispatch.state === 'cancelled' || dispatch.state === 'completed' || dispatch.finishedAt) row.bucket = 'done'
      else row.bucket = 'working'
    }
    tasks.push({ row, dispatch })
  }
  return tasks
}

export function timestamp(value?: string): number | undefined {
  const time = Date.parse(value ?? '')
  return time > 0 ? time : undefined
}

export function taskStart({ row, dispatch }: TeamTask) {
  const live = row.activityRow
  const differentTurn = live?.turnId && dispatch?.turnId && live.turnId !== dispatch.turnId
  return (!differentTurn && timestamp(dispatch?.startedAt)) || timestamp(live?.stateSince)
}

export function teamPhase(tasks: TeamTask[]): TeamPhase {
  let result: TeamPhase = {}
  const rank = { waiting: 4, failed: 3, running: 2, completed: 1 }
  for (const task of tasks) {
    const { row, dispatch } = task
    const { tone } = workerStatus(row)
    const phase = tone === 'warning' ? 'waiting' : tone === 'danger' ? 'failed' : tone === 'running' ? 'running'
      : tone === 'success' || dispatch?.state === 'completed' ? 'completed' : undefined
    if (!phase || (result.phase && rank[phase] < rank[result.phase])) continue
    const startedAt = phase === 'waiting' || phase === 'running' ? taskStart(task) : undefined
    if (result.phase === phase && result.startedAt && (!startedAt || result.startedAt <= startedAt)) continue
    result = { phase, startedAt, turnId: row.activityRow?.turnId ?? dispatch?.turnId ?? dispatch?.dispatchId }
  }
  return result
}

export function pendingDecision(detail: ThreadDetail | null): boolean {
  if (!detail || !workerTurnRunning(detail)) return false
  const turnId = detail.activeTurn?.id ?? detail.latestTurnId
  return pendingRequests(detail.blocks, turnId).length > 0
}

export function workerPhase(task: TeamTask, detail: ThreadDetail | null): TeamPhase {
  const base = teamPhase([task])
  if (!detail || task.row.state !== 'active') return base
  const turnId = detail.activeTurn?.id ?? detail.latestTurnId
  if (workerTurnRunning(detail)) {
    const startedAt = detail.latestTurnStartedAtMs
    return { phase: pendingDecision(detail) || base.phase === 'waiting' ? 'waiting' : 'running', turnId: turnId ?? base.turnId,
      startedAt: startedAt && startedAt > 0 && (!detail.latestTurnId || detail.latestTurnId === turnId) ? startedAt : base.startedAt }
  }
  const observed = task.row.activityRow?.turnId ?? task.dispatch?.turnId
  if (base.phase === 'waiting' || !turnId || (observed && turnId !== observed)) return base
  if (detail.latestTurnStatus === 'completed' || detail.latestTurnStatus === 'failed') return { phase: detail.latestTurnStatus, turnId }
  return base
}

// Workers may run in a separate checkout. The validated manager, exact team
// roster and host-written execution unit bind them, not workspace path equality.
export function workerGuard(root: string, managerId: string, teamId: string, workerId: string,
  current: () => boolean, zh: boolean): WorkerInputGuard {
  return async (action, questionId) => {
    const invalid = new Error(zh ? '成员或权限已变更，请在 Code 中检查。' : 'Worker or permissions changed. Check in Code.')
    if (!current() || !await canvasThread(root, managerId) || !current()) throw invalid
    const provider = getProvider()
    const overview = await provider.getTeamOverview?.(managerId)
    const team = overview?.team
    const worker = team?.workers.find(member => member.workerId === workerId)
    if (!current() || !overview || !team || team.managerThreadId !== managerId || team.teamId !== teamId ||
      team.status !== 'active' || worker?.state !== 'active') throw invalid
    if (action === 'answer') {
      if (!provider.answerTeamQuestion || !overview.questions.some(q => q.workerId === workerId && q.questionId === questionId &&
        (q.state === 'open' || q.state === 'escalated'))) throw invalid
      return {}
    }
    if (action !== 'send' && action !== 'admit') return {}
    if (action === 'admit' && worker.control !== 'user') throw invalid
    if (overview.questions.some(q => q.workerId === workerId && (q.state === 'open' || q.state === 'escalated'))) throw invalid
    const thread = await provider.getThreadSummary?.(workerId)
    const unit = thread?.executionUnit
    if (!current() || !thread || thread.id !== workerId || thread.archived || thread.status === 'deleted' || thread.status === 'archived' ||
      unit?.kind !== 'worker' || unit.managerThreadId !== managerId || unit.teamId !== teamId ||
      (thread.parentThreadId && thread.parentThreadId !== managerId) || thread.roomContext ||
      (thread.agentSurface && thread.agentSurface !== 'code') || (thread.lockedTaskSurface && thread.lockedTaskSurface !== 'code') ||
      (worker.taskWorkspaceId && worker.taskWorkspaceId !== unit.taskWorkspaceId) ||
      !thread.approvalPolicy || !thread.sandboxMode || !thread.approvalReviewer ||
      threadWorkspaceBlocksSend(workerId, { threads: [thread], adeThreads: [] }) ||
      !thread.workspace || !await workspaceDirectoryExists(root) || !current() ||
      (thread.workspace !== root && !await workspaceDirectoryExists(thread.workspace)) || !current()) throw invalid
    // The worker can reach an approval while control is changing, before
    // the activity subscription has delivered its next update.
    if (action === 'admit') {
      const fresh = await provider.getThreadDetail(workerId, { priority: 'foreground' })
      if (!current() || pendingDecision(fresh)) throw invalid
    }
    const activity = useActivityStore.getState().rows[workerId]
    if (activity?.waitingReason) throw invalid
    return { approvalPolicy: thread.approvalPolicy, sandboxMode: thread.sandboxMode, approvalReviewer: thread.approvalReviewer }
  }
}
