import { z } from 'zod'
import type { ApprovalActionEnvelope } from '../contracts/approvals.js'
import { reviewRevisionValidity } from '../contracts/review-revision.js'
import { createApprovalRequest } from '../domain/approval.js'
import type { TaskWorkspaceIntegrateOutcome } from '../contracts/task-workspace.js'
import type { TaskWorkspaceRecord } from '../contracts/task-workspace.js'
import { captureReviewRevision } from '../workspace-tasks/review-revision.js'
import type { ManagerRuntimeDeps, ManagerToolContext } from './manager-runtime.js'
import { reportLanguage } from './user-report.js'
import { integrationQuality, verifyUltraIntegration, type QualityBlock } from './ultra-quality.js'
import { WorkspaceIntegrationBlocked } from '../workspace-tasks/task-workspace-integration.js'
import { pendingUserWaitingUpsert, waitingItemMatchesWorkspace } from '../services/topic-brief-workspace-waiting.js'

/**
 * `workspace_integrate`: merging a task worktree back into
 * the user's source checkout requires interactive confirmation unless the
 * turn grants full access. Unattended turns require user-enabled Autopilot.
 */

export const WorkspaceIntegrateInputSchema = z.object({
  workspaceId: z.string().min(1).max(128).optional(),
  mode: z.enum(['apply-patch', 'merge-branch']).default('apply-patch')
}).strict()
export type WorkspaceIntegrateInput = z.infer<typeof WorkspaceIntegrateInputSchema>

export type WorkspaceIntegrateResult = {
  ok: boolean
  workspaceId?: string
  outcome?: TaskWorkspaceIntegrateOutcome
  refusal?:
    | 'unavailable'
    | 'workspace_not_found'
    | 'workspace_ambiguous'
    | 'pending_user'
    | 'user_declined'
    | 'verdict_required'
    | 'checks_failed'
    | 'integrate_failed'
  reason?: string
  recovery?: string[]
  userReport: string
}

/** Workspaces whose state still allows integration. */
const INTEGRABLE = new Set(['ready', 'captured', 'conflict'])

export class WorkspaceIntegrations {
  constructor(
    private readonly deps: ManagerRuntimeDeps,
    private readonly onIntegrated?: (workerId: string) => Promise<void> | void
  ) {}

  private refuse(
    refusal: NonNullable<WorkspaceIntegrateResult['refusal']>,
    userReport: string,
    extra: Partial<WorkspaceIntegrateResult> = {}
  ): WorkspaceIntegrateResult {
    return { ok: false, refusal, userReport, ...extra }
  }

  async integrate(
    ctx: ManagerToolContext,
    rawInput: unknown
  ): Promise<WorkspaceIntegrateResult> {
    const language = reportLanguage(this.deps.language?.())
    const zh = language === 'zh'
    const input = WorkspaceIntegrateInputSchema.parse(rawInput)
    if (!this.deps.taskWorkspaces) {
      return this.refuse('unavailable', zh
        ? '无法合入：任务工作区服务未启用。'
        : 'Cannot integrate: the task workspace service is unavailable.')
    }
    const record = this.resolveWorkspace(ctx, input.workspaceId)
    if (Array.isArray(record)) {
      return this.refuse('workspace_ambiguous', zh
        ? `该团队有 ${record.length} 个可合入的任务工作区；请指定 workspaceId。`
        : `This team has ${record.length} integrable task workspaces; pass workspaceId.`)
    }
    if (!record) {
      return this.refuse('workspace_not_found', zh
        ? '找不到可合入的任务工作区。'
        : 'No integrable task workspace found.')
    }
    // A parallel batch requires the user's choice in the workspace preview UI.
    if ('parallelGroupId' in record && record.parallelGroupId !== undefined) {
      const userReport = zh
        ? `请在任务工作区中选择并预览并行结果，再手动确认是否合入 ${record.workspaceId}。`
        : `Choose and review the parallel result in Task Workspaces before manually integrating ${record.workspaceId}.`
      await this.recordPendingUserWaiting(ctx, record, userReport)
      return this.refuse('pending_user', userReport, { workspaceId: record.workspaceId })
    }
    const autopilot = Boolean(
      await Promise.resolve(
        this.deps.isAutopilot?.(ctx.threadId) ?? this.deps.topicBriefs?.isAutopilot(ctx.threadId)
      ).catch(() => false)
    )
    if (!autopilot && !ctx.authority.interactive) {
      const userReport = zh
        ? `工作区 ${record.workspaceId} 已准备好合入 ${record.sourceRoot}；无人值守模式不能替你合入，待你确认。`
        : `Workspace ${record.workspaceId} is ready to integrate into ${record.sourceRoot}; unattended mode cannot merge for you — pending your confirmation.`
      await this.recordPendingUserWaiting(ctx, record, userReport)
      return this.refuse('pending_user', userReport, { workspaceId: record.workspaceId })
    }
    const workspaceId = record.workspaceId
    const quality = await this.verifyUltra(record, zh)
    if ('refusal' in quality) return { ok: false, workspaceId, ...quality }
    // Ultra already enforces the Autopilot gate plus approved checks and a complete live revision.
    if (autopilot && !quality.ultra) {
      const gate = await this.verifyAutopilotQualityGate(ctx.threadId, record, zh)
      if (gate) return gate
    } else if (!autopilot && ctx.authority.kunPermissionMode !== 'full-access') {
      if (!await this.askUser(ctx, record, input.mode)) {
        return this.refuse('user_declined', zh
          ? '你已拒绝合入；工作区保持原样。'
          : 'Integration declined; the workspace is unchanged.',
          { workspaceId: record.workspaceId })
      }
      // A decision can be revoked, or a different worker bound, while the prompt is open.
      const fresh = this.deps.taskWorkspaces.get(workspaceId)
      if (fresh && fresh.ownerThreadId === ctx.threadId && fresh.unitId === record.unitId) {
        const after = await this.verifyUltra(fresh, zh)
        if ('refusal' in after) return { ok: false, workspaceId, ...after }
        if (after.ultra !== quality.ultra || after.previewToken !== quality.previewToken || after.dispatchId !== quality.dispatchId) {
          return this.refuse('verdict_required', zh ? '审批期间工作区已变化，请重新审查。' : 'Workspace changed during approval; review it again.', { workspaceId })
        }
      } else {
        return this.refuse('workspace_not_found', zh ? '工作区已变化，请刷新后重试。' : 'Workspace changed; refresh and retry.', { workspaceId })
      }
    }
    let result
    try {
      result = quality.previewToken
        ? await this.deps.taskWorkspaces.integrate(workspaceId, input.mode, quality.previewToken)
        : await this.deps.taskWorkspaces.integrate(workspaceId, input.mode)
    } catch (error) {
      if (error instanceof WorkspaceIntegrationBlocked) return { ok: false, workspaceId, ...error.block }
      return this.refuse('integrate_failed', zh
        ? `合入失败：${(error as Error).message}`
        : `Integration failed: ${(error as Error).message}`,
        { workspaceId: record.workspaceId })
    }
    const done = result.outcome === 'applied' || result.outcome === 'merged'
    if (done) {
      const team = await this.deps.teams.get(ctx.threadId).catch(() => null)
      const worker = record.unitId ? team?.workers.find((entry) => entry.workerId === record.unitId) : undefined
      await this.deps.topicBriefs?.recordCompleted(ctx.threadId, {
        title: record.label ?? record.workspaceId,
        summary: result.outcome === 'applied' ? 'Applied patch to local branch' : 'Merged branch into local branch',
        ...(worker?.dispatchIntentId ? { dispatchIntentId: worker.dispatchIntentId, clearWaitingForIntentId: worker.dispatchIntentId } : {}),
        ...(record.unitId ? { clearWaitingForWorkerId: record.unitId } : {}),
        integrated: true
      }).catch(() => undefined)
      if (record.unitId && this.onIntegrated) {
        await Promise.resolve(this.onIntegrated(record.unitId)).catch(() => undefined)
      }
    }
    const userReport = done
      ? (zh
          ? `已合入 ${record.sourceRoot}（${result.outcome === 'applied' ? '应用补丁' : '合并分支'}）。`
          : `Integrated into ${record.sourceRoot} (${result.outcome}).`)
      : (zh
          ? `合入需要你处理：${result.reason ?? ''}`
          : `Integration needs you: ${result.reason ?? ''}`)
    return {
      ok: done,
      workspaceId: record.workspaceId,
      outcome: result.outcome,
      ...(result.reason ? { reason: result.reason } : {}),
      ...(result.recovery ? { recovery: result.recovery } : {}),
      userReport
    }
  }

  private async verifyUltra(record: TaskWorkspaceRecord, zh: boolean): Promise<
    QualityBlock | { ultra: boolean; dispatchId?: string; previewToken?: string }
  > {
    const quality = await integrationQuality(this.deps, record, zh)
    if (!quality) return { ultra: false }
    if ('refusal' in quality) return quality
    // The real service validates this token again under its repository write lock.
    const service = this.deps.taskWorkspaces!
    const preview = await service.integratePreview?.(record.workspaceId).catch(() => undefined)
    const previewToken = preview?.previewToken
    // A preview can take seconds. Do not use a decision revoked during the scan.
    const fresh = service.get(record.workspaceId)
    if (!fresh || fresh.ownerThreadId !== record.ownerThreadId || fresh.unitId !== record.unitId || fresh.parallelGroupId) {
      return { refusal: 'verdict_required', userReport: zh
        ? '预览期间派发已变化，请重新审查最新结果。'
        : 'Dispatch changed during preview; review the latest result again.' }
    }
    const dispatchId = quality.latest.dispatchId
    const blocked = await verifyUltraIntegration(this.deps, fresh, previewToken ? preview?.targetRevision : undefined, zh, dispatchId)
    return blocked ?? { ultra: true, dispatchId, previewToken }
  }

  /**
   * Under explicit user-enabled Autopilot (Option B), host-level quality gates
   * replace interactive click confirmation: the worker's latest dispatch must
   * be completed with a decided `passed` verdict and zero failed checks.
   */
  private async verifyAutopilotQualityGate(
    teamId: string,
    record: TaskWorkspaceRecord,
    zh: boolean
  ): Promise<WorkspaceIntegrateResult | null> {
    if (!record.unitId) {
      return this.refuse('verdict_required', zh
        ? `托管模式下自动合入前，必须先完成检查/审查并调用 worker_verdict 记录 passed（工作区 ${record.workspaceId}）。`
        : `Autopilot integration requires a completed dispatch with worker_verdict status "passed" first (workspace ${record.workspaceId}).`,
        { workspaceId: record.workspaceId })
    }
    const dispatches = await this.deps.dispatches.listByWorker(teamId, record.unitId).catch(() => [])
    const relevant = dispatches.filter((entry) => entry.prelaunchDisposition !== 'skipped')
    const hasOpenDispatch = relevant.some((entry) =>
      entry.state === 'pending' ||
      entry.state === 'delivering' ||
      entry.state === 'uncertain' ||
      entry.state === 'accepted'
    )
    if (hasOpenDispatch) {
      return this.refuse('verdict_required', zh
        ? `托管自动合入被拦截：该 Worker 仍有未结束的派发任务（工作区 ${record.workspaceId}）。`
        : `Autopilot integration blocked: worker still has an active dispatch (workspace ${record.workspaceId}).`,
        { workspaceId: record.workspaceId })
    }
    const ordered = [...relevant].sort(
      (a, b) => b.createdAt.localeCompare(a.createdAt) || b.updatedAt.localeCompare(a.updatedAt)
    )
    const latest = ordered[0]
    if (!latest || latest.state !== 'completed' || latest.verdict?.status !== 'passed') {
      return this.refuse('verdict_required', zh
        ? `托管模式下自动合入前，最新派发必须已完成且通过 worker_verdict 记录 passed（工作区 ${record.workspaceId}）。`
        : `Autopilot integration requires the worker's latest dispatch to be completed with worker_verdict status "passed" (workspace ${record.workspaceId}).`,
        { workspaceId: record.workspaceId })
    }
    const decidedRev = latest.verdict.revision
    const reportRev = latest.workerReport?.revision
    const headMismatch = Boolean(
      decidedRev?.headRevision &&
      reportRev?.headRevision &&
      decidedRev.headRevision !== reportRev.headRevision
    )
    const reportStale = reviewRevisionValidity(decidedRev, reportRev) === 'stale'
    let liveStale = false
    if (!headMismatch && !reportStale && decidedRev?.completeness === 'complete' && record.path) {
      const liveRev = await captureReviewRevision(record.workspaceId, record.path)
      liveStale = reviewRevisionValidity(decidedRev, liveRev) === 'stale'
    }
    if (headMismatch || reportStale || liveStale) {
      return this.refuse('verdict_required', zh
        ? `托管自动合入被拦截：worker_verdict 对应的代码版本已过期，请对最新提交重新审查并记录结论（工作区 ${record.workspaceId}）。`
        : `Autopilot integration blocked: worker_verdict revision is stale relative to the current workspace (workspace ${record.workspaceId}).`,
        { workspaceId: record.workspaceId })
    }
    const failedCheck = (latest.verdict.checks ?? []).find((check) => check.status === 'failed')
    if (failedCheck) {
      return this.refuse('checks_failed', zh
        ? `托管自动合入被拦截：检查项 "${failedCheck.name}" 未通过。请先通过 worker_send 修复后再合入。`
        : `Autopilot integration blocked: check "${failedCheck.name}" failed. Send a revision via worker_send before integrating.`,
        { workspaceId: record.workspaceId })
    }
    return null
  }

  private resolveWorkspace(
    ctx: ManagerToolContext,
    workspaceId: string | undefined
  ): TaskWorkspaceRecord | TaskWorkspaceRecord[] | undefined {
    const svc = this.deps.taskWorkspaces
    if (!svc) return undefined
    if (workspaceId) {
      const record = svc.get(workspaceId)
      return record && record.ownerThreadId === ctx.threadId ? record : undefined
    }
    const candidates = svc.list({ ownerThreadId: ctx.threadId })
      .filter((entry) => INTEGRABLE.has(entry.state))
    return candidates.length === 1 ? candidates[0] : candidates.length ? candidates : undefined
  }

  private async recordPendingUserWaiting(
    ctx: ManagerToolContext,
    record: TaskWorkspaceRecord,
    detail: string
  ): Promise<void> {
    if (!this.deps.topicBriefs) return
    const brief = await this.deps.topicBriefs.get(ctx.threadId).catch(() => null)
    const alreadyWaiting = brief?.waitingOnYou.some((item) => waitingItemMatchesWorkspace(item, record))
    if (alreadyWaiting) return
    await this.deps.topicBriefs.patch(ctx.threadId, {
      upsertWaiting: [pendingUserWaitingUpsert({ record, turnId: ctx.turnId, detail })]
    }).catch(() => undefined)
  }

  /** User-only approval: file envelope pinned to the source checkout. */
  private async askUser(
    ctx: ManagerToolContext,
    record: TaskWorkspaceRecord,
    mode: WorkspaceIntegrateInput['mode']
  ): Promise<boolean> {
    const source = record.sourceRoot
    const action: ApprovalActionEnvelope = {
      version: 1,
      kind: 'file',
      toolName: 'ade.workspace_integrate',
      providerKind: 'delegation',
      effects: {
        network: false,
        externalWrite: true,
        processExecution: true,
        guiAutomation: false
      },
      arguments: {
        workspaceId: record.workspaceId,
        mode,
        branch: record.branch,
        changedFiles: record.changedFiles
      },
      workspace: source,
      targets: [{ kind: 'file', value: source }],
      reason:
        `Integrate task workspace "${record.label ?? record.workspaceId}" into ` +
        `the source checkout ${source} (${mode}).`,
      requiresUserDecision: true,
      reviewerRequirement: 'user'
    }
    const request = createApprovalRequest({
      id: this.deps.ids.next('int'),
      threadId: ctx.threadId,
      turnId: ctx.turnId,
      toolName: action.toolName,
      summary:
        `Integrate "${record.label ?? record.workspaceId}" into ${source}`,
      action
    })
    const decision = await ctx.awaitApproval(request).catch(() => 'deny' as const)
    const resolved = typeof decision === 'string' ? decision : decision.decision
    return resolved === 'allow'
  }
}
