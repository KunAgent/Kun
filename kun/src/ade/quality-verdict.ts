import { z } from 'zod'
import type {
  DispatchRecord,
  QualityCheck,
  QualityVerdict,
  SupersededVerdict,
  WorkerReport
} from '../contracts/ade.js'
import type { FileDispatchStore } from './dispatch-store.js'
import type { FileTeamStore } from './team-store.js'
import type { ManagerRuntimeDeps } from './manager-runtime-deps.js'
import { ULTRA_CALL_PREFIX, ultraQuality, verifyUltraEvidence, type QualityBlock } from './ultra-quality.js'
import { reportLanguage } from './user-report.js'
import type { ActivityStore } from '../services/activity-store.js'
import { refreshWorkerReviewActivity } from './worker-review-activity.js'
import type { TaskWorkspaceService } from '../workspace-tasks/task-workspace-service.js'
import type { TopicBriefService } from '../services/topic-brief-service.js'
import type { ReviewRevision } from '../contracts/review-revision.js'
import { noteAdeWorkspaceClosure, verifiedResearchDelivery } from './workspace-reclaim.js'
import { captureReviewRevision } from '../workspace-tasks/review-revision.js'

/** `worker_verdict` input: the manager records a quality decision. */
export const WorkerVerdictInputSchema = z
  .object({
    dispatchId: z.string().min(1).max(256),
    status: z.enum(['passed', 'needs_changes', 'rejected', 'waived']),
    notes: z.string().min(1).max(4_000).optional()
  })
  .strict()

export type VerdictStatus = z.infer<typeof WorkerVerdictInputSchema>['status']

export type VerdictResult = {
  ok: boolean
  dispatchId?: string
  verdict?: QualityVerdict
  refusal?: 'dispatch_not_found' | 'user_verdict_locked' | QualityBlock['refusal']
  userReport: string
}

export type QualityVerdictDeps = Pick<ManagerRuntimeDeps, 'agentDispatchService' | 'checks'> & {
  teams: Pick<FileTeamStore, 'list' | 'get'>
  dispatches: Pick<FileDispatchStore, 'get' | 'mutate' | 'listByWorker' | 'list'>
  activity?: Pick<ActivityStore, 'apply'>
  taskWorkspaces?: Pick<TaskWorkspaceService, 'get'> & Partial<Pick<TaskWorkspaceService,
    'withReclaimUse' | 'recordReclaimClosureEvidence' | 'noteReclaimClosure' | 'reevaluateReclaim'>>
  topicBriefs?: Pick<TopicBriefService, 'recordCompleted'>
  onVerdictChanged?: (workerId: string) => Promise<void> | void
  nowIso: () => string
  language?: () => string | undefined
}

const STATUS_LABEL: Record<VerdictStatus, { zh: string; en: string }> = {
  passed: { zh: '通过', en: 'passed' },
  needs_changes: { zh: '需修改', en: 'needs changes' },
  rejected: { zh: '驳回', en: 'rejected' },
  waived: { zh: '豁免', en: 'waived' }
}

/**
 * Quality verdicts: acceptance stays independent from execution
 * `state`, a later decision supersedes the earlier one into
 * `verdict.superseded` (both stay on record), and a user verdict is final —
 * manager writes afterwards are refused.
 */
export class QualityVerdicts {
  constructor(private readonly deps: QualityVerdictDeps) {}

  private language(): 'en' | 'zh' {
    return reportLanguage(this.deps.language?.())
  }

  private notFound(dispatchId: string): VerdictResult {
    return {
      ok: false,
      refusal: 'dispatch_not_found',
      userReport: this.language() === 'zh'
        ? `找不到派活 ${dispatchId}。`
        : `Dispatch ${dispatchId} was not found.`
    }
  }

  /** Routes only know the dispatch id; the team id scopes the store file. */
  async teamForDispatch(dispatchId: string): Promise<string | null> {
    for (const team of await this.deps.teams.list()) {
      if (await this.deps.dispatches.get(team.teamId, dispatchId)) return team.teamId
    }
    return null
  }

  /** `worker_verdict` tool entry — parses input, decides as the manager. */
  async workerVerdict(
    ctx: { threadId: string },
    rawInput: unknown
  ): Promise<VerdictResult> {
    const input = WorkerVerdictInputSchema.parse(rawInput)
    return this.setVerdict({
      teamId: ctx.threadId,
      dispatchId: input.dispatchId,
      status: input.status,
      decidedBy: 'manager',
      ...(input.notes ? { notes: input.notes } : {})
    })
  }

  /**
   * `setVerdict`: writes a decided verdict. A prior decided
   * verdict moves into `superseded`; checks/reviewer linkage carry over.
   * Once `decidedBy: 'user'` exists only the user may decide again.
   */
  async setVerdict(input: {
    dispatchId: string
    status: VerdictStatus
    decidedBy: 'manager' | 'user'
    notes?: string
    /** Manager ctx passes it; the route resolves it via teamForDispatch. */
    teamId?: string
  }): Promise<VerdictResult> {
    const language = this.language()
    const teamId = input.teamId ?? (await this.teamForDispatch(input.dispatchId))
    if (!teamId) return this.notFound(input.dispatchId)
    const [team, dispatch] = await Promise.all([
      this.deps.teams.get(teamId),
      this.deps.dispatches.get(teamId, input.dispatchId)
    ])
    const worker = team?.workers.find((entry) => entry.workerId === dispatch?.workerId)
    const workspace = worker?.taskWorkspaceId
      ? this.deps.taskWorkspaces?.get(worker.taskWorkspaceId)
      : undefined
    if (!dispatch) return this.notFound(input.dispatchId)
    const validate = input.status === 'passed' && this.deps.agentDispatchService &&
      !(dispatch.verdict?.decidedBy === 'user' && input.decidedBy !== 'user')
    if (validate && !workspace && dispatch.dispatchIntentId) {
      const intent = await this.deps.agentDispatchService?.get(dispatch.dispatchIntentId).catch(() => null)
      if (!intent || intent.source.toolCallId.startsWith(ULTRA_CALL_PREFIX)) {
        return { ok: false, refusal: 'verdict_required', userReport: language === 'zh'
          ? '无法验证派发版本。请恢复任务工作区并重新运行 workspace_run_checks。'
          : 'Cannot verify the dispatch revision. Restore the task workspace and rerun workspace_run_checks.' }
      }
    }
    const quality = validate && workspace ? await ultraQuality(this.deps, team, workspace, language === 'zh') : undefined
    if (quality && 'refusal' in quality) return { ok: false, ...quality }
    let revision: ReviewRevision | undefined
    if (workspace && workspace.reclamation?.status !== 'reclaimed' && workspace.reclamation?.status !== 'reclaiming') {
      const capture = () => captureReviewRevision(workspace.workspaceId, workspace.path)
      revision = await (this.deps.taskWorkspaces?.withReclaimUse?.(workspace.workspaceId, capture) ?? capture()).catch(() => undefined)
    }
    let blocked: QualityBlock | undefined
    let locked = false
    const updated = await this.deps.dispatches.mutate(
      teamId,
      input.dispatchId,
      (current) => {
        const existing = current.verdict
        if (existing?.decidedBy === 'user' && input.decidedBy !== 'user') {
          locked = true
          return null
        }
        if (quality) {
          blocked = verifyUltraEvidence(quality, current, revision, language === 'zh', input.decidedBy)
          if (blocked) return null
        }
        const superseded = previousDecision(existing)
        const decidedAt = this.deps.nowIso()
        // The decision also consumes the matching completion notice, but only
        // once execution actually settled. An early decision on a running
        // dispatch must not swallow the result that arrives later. Keep the
        // first handled timestamp when a later decision supersedes it.
        const completionHandledAt =
          current.state === 'completed' || current.state === 'failed'
            ? current.completionHandledAt ?? decidedAt
            : undefined
        return {
          verdict: {
            status: input.status,
            decidedBy: input.decidedBy,
            ...(existing?.reviewerWorkerId
              ? { reviewerWorkerId: existing.reviewerWorkerId }
              : {}),
            checks: existing?.checks ?? [],
            ...(revision ? { revision } : {}),
            ...(input.notes ? { notes: input.notes } : {}),
            decidedAt,
            ...(superseded?.length ? { superseded } : {})
          },
          ...(completionHandledAt ? { completionHandledAt } : {})
        }
      }
    )
    if (blocked) return { ok: false, ...blocked }
    if (locked) {
      return {
        ok: false,
        refusal: 'user_verdict_locked',
        userReport: language === 'zh'
          ? '验收结论已由用户给出，总管不能覆盖。'
          : 'The verdict was already decided by the user and cannot be overridden.'
      }
    }
    if (!updated?.verdict) return this.notFound(input.dispatchId)
    const isResearch = updated.taskKind === 'research' || worker?.taskKind === 'research'
    const hasFailedChecks = updated.verdict.checks.some((check) => check.status === 'failed')
    if (input.status === 'passed' && isResearch && !hasFailedChecks) {
      const summary = (
        input.notes ??
        updated.workerReport?.summary ??
        updated.resultExcerpt ??
        (updated.artifactPath ? `Research report: ${updated.artifactPath}` : 'Research completed')
      ).slice(0, 2_000)
      await this.deps.topicBriefs?.recordCompleted(teamId, {
        title: updated.title,
        summary,
        ...(worker?.dispatchIntentId
          ? { dispatchIntentId: worker.dispatchIntentId, clearWaitingForIntentId: worker.dispatchIntentId }
          : {}),
        clearWaitingForWorkerId: updated.workerId,
        integrated: false
      }).catch((error) => {
        console.warn(`[kun] research verdict topic brief completion failed for ${updated.dispatchId}:`, error)
      })
      const report = verifiedResearchDelivery(updated)
      if (worker?.taskWorkspaceId && report) {
        const currentTeam = await this.deps.teams.get(teamId)
        if (currentTeam?.workers.find((entry) => entry.workerId === worker.workerId)?.control === 'manager') {
          await noteAdeWorkspaceClosure(this.deps.taskWorkspaces, worker.taskWorkspaceId, worker.workerId, report)
        }
      }
    }
    await refreshWorkerReviewActivity(
      this.deps.dispatches, this.deps.activity, teamId, updated.workerId, workspace
    ).catch((error) => {
      console.warn(`[kun] ade review activity projection failed for ${updated.workerId}:`, error)
    })
    if (this.deps.onVerdictChanged) {
      await Promise.resolve(this.deps.onVerdictChanged(updated.workerId)).catch((error) => {
        console.warn(`[kun] ade verdict dispatch refresh failed for ${updated.workerId}:`, error)
      })
    }
    return {
      ok: true,
      dispatchId: input.dispatchId,
      verdict: updated.verdict,
      userReport: language === 'zh'
        ? `验收结论已记录：${STATUS_LABEL[input.status].zh}。`
        : `Verdict recorded: ${STATUS_LABEL[input.status].en}.`
    }
  }

  /**
   * Reviewer findings: the reviewer worker's `submit_result` merges
   * into the reviewed dispatch — checks keep their entries, risks become
   * failed checks, all tagged `source: 'reviewer'`. Status/decision stay
   * untouched; the manager or user still decides.
   */
  async mergeReviewerFindings(input: {
    teamId: string
    dispatchId: string
    reviewerWorkerId: string
    report: WorkerReport
    revision?: ReviewRevision
  }): Promise<QualityVerdict | undefined> {
    const updated = await this.deps.dispatches.mutate(
      input.teamId,
      input.dispatchId,
      (current) => {
        const existing = current.verdict ?? { status: 'pending' as const, checks: [] }
        const findings: QualityCheck[] = [
          ...(input.report.checks ?? []).map((check) => ({
            ...check,
            source: 'reviewer' as const,
            ...(input.revision ? { revision: input.revision } : {})
          })),
          ...(input.report.risks ?? []).map((risk) => ({
            name: 'risk',
            status: 'failed' as const,
            source: 'reviewer' as const,
            detail: risk.slice(0, 2_000),
            ...(input.revision ? { revision: input.revision } : {})
          }))
        ]
        return {
          verdict: {
            ...existing,
            reviewerWorkerId: input.reviewerWorkerId,
            checks: [...existing.checks, ...findings].slice(-64)
          }
        }
      }
    )
    if (updated) {
      const team = await this.deps.teams.get(input.teamId)
      const worker = team?.workers.find((entry) => entry.workerId === updated.workerId)
      const workspace = worker?.taskWorkspaceId
        ? this.deps.taskWorkspaces?.get(worker.taskWorkspaceId)
        : undefined
      await refreshWorkerReviewActivity(
        this.deps.dispatches, this.deps.activity, input.teamId, updated.workerId, workspace
      ).catch((error) => {
        console.warn(`[kun] ade review activity projection failed for ${updated.workerId}:`, error)
      })
    }
    return updated?.verdict
  }
}

/** Prior decided verdict → superseded entry (newest first, capped). */
function previousDecision(existing: DispatchRecord['verdict']): SupersededVerdict[] | undefined {
  if (!existing) return undefined
  const prior =
    existing.decidedBy && existing.status !== 'pending'
      ? [
          {
            status: existing.status as SupersededVerdict['status'],
            decidedBy: existing.decidedBy,
            ...(existing.notes ? { notes: existing.notes } : {}),
            ...(existing.decidedAt ? { decidedAt: existing.decidedAt } : {}),
            ...(existing.revision ? { revision: existing.revision } : {})
          }
        ]
      : []
  return [...prior, ...(existing.superseded ?? [])].slice(0, 8)
}
