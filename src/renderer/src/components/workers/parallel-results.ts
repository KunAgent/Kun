import type { AdeDispatchRecord, AdeTeamOverview } from '@shared/ade-teams'
import { taskWorkspacePathUnavailable, type TaskWorkspaceRecord } from '@shared/task-workspace'

type Workspace = TaskWorkspaceRecord & { parallelGroupId?: string }
export type ParallelResult = {
  dispatch: AdeDispatchRecord
  label: string
  workspace?: Workspace
  reviewable: boolean
}

export function reportedCount(value?: number): number | undefined {
  return value !== undefined && Number.isSafeInteger(value) && value >= 0 ? value : undefined
}

/** Never join a historical dispatch to the worker's mutable current checkout by label or position. */
export function parallelGroups({ team, dispatches }: AdeTeamOverview, records: Workspace[]) {
  const groups = new Map<string, ParallelResult[]>()
  const entries = dispatches.filter(d => d.teamId === team.teamId)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  for (const dispatch of entries) {
    const { workerId, dispatchIntentId, revision, capture } = dispatch
    const workers = team.workers.filter(w => w.workerId === workerId)
    const worker = workers.length === 1 ? workers[0] : undefined
    const siblings = entries.filter(d => d.workerId === workerId && d !== dispatch)
    const latest = siblings.every(d => Date.parse(d.createdAt) < Date.parse(dispatch.createdAt))
    const target = revision?.target.kind === 'task-workspace' ? revision.target.workspaceId : undefined
    const candidates = records.filter(record => {
      if (record.ownerThreadId !== team.managerThreadId || (record.unitId && record.unitId !== workerId)) return false
      if (record.parallelGroupId && dispatchIntentId && record.parallelGroupId !== dispatchIntentId) return false
      if (target) return record.workspaceId === target
      if (!latest) return !!dispatchIntentId && record.parallelGroupId === dispatchIntentId && record.unitId === workerId
      return worker?.taskWorkspaceId ? record.workspaceId === worker.taskWorkspaceId :
        !!dispatchIntentId && record.parallelGroupId === dispatchIntentId && record.unitId === workerId
    })
    const workspace = candidates.length === 1 ? candidates[0] : undefined
    const current = workspace && worker?.taskWorkspaceId === workspace.workspaceId && latest &&
      !entries.some(d => d !== dispatch && d.dispatchId === dispatch.dispatchId) &&
      !team.workers.some(w => w.workerId !== workerId && w.taskWorkspaceId === workspace.workspaceId) &&
      // Reused checkouts need positive proof of the latest capture, not just a newer timestamp.
      (!siblings.length || !!revision || (!!capture?.patchArtifactId && capture.patchArtifactId === workspace.patchArtifactId)) &&
      (!revision || target === workspace.workspaceId) &&
      (!capture?.patchArtifactId || !workspace.patchArtifactId || capture.patchArtifactId === workspace.patchArtifactId)
    const reviewable = !!workspace && !!current && workspace.isolation === 'worktree' &&
      !taskWorkspacePathUnavailable(workspace) && ['ready', 'captured', 'conflict'].includes(workspace.state) &&
      dispatch.state === 'completed' && !dispatch.prelaunchDisposition &&
      (!dispatch.outcome || dispatch.outcome === 'completed') && dispatch.workerReport?.outcome !== 'failed'
    const id = dispatchIntentId || workspace?.parallelGroupId || dispatch.parentTurnId || dispatch.dispatchId
    const key = `${dispatchIntentId || workspace?.parallelGroupId ? 'intent' : dispatch.parentTurnId ? 'turn' : 'dispatch'}:${id}`
    const group = groups.get(key) ?? []
    group.push({ dispatch, label: worker?.label || workerId, workspace, reviewable })
    groups.set(key, group)
  }
  return groups
}
