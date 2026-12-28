import { createHash } from 'node:crypto'
import type { DispatchRecord, TeamRecord } from '../contracts/ade.js'
import { reviewRevisionValidity, type ReviewRevision } from '../contracts/review-revision.js'
import type { TaskWorkspaceRecord } from '../contracts/task-workspace.js'
import type { ApprovedSetupStep } from '../workspace-tasks/setup-runner.js'
import type { IntegrationBlock } from '../workspace-tasks/task-workspace-integration.js'
import type { ManagerRuntimeDeps } from './manager-runtime-deps.js'

export const ULTRA_CALL_PREFIX = 'call_kun_ultra_workers_'

export type QualityBlock = IntegrationBlock

type QualityDeps = Pick<ManagerRuntimeDeps, 'agentDispatchService' | 'checks'> & {
  dispatches: Pick<ManagerRuntimeDeps['dispatches'], 'list'>
}

function unknownProvenance(zh: boolean): QualityBlock {
  return { refusal: 'verdict_required', userReport: zh
    ? '无法核实工作区派发来源。请恢复派发记录和服务后重试。'
    : 'Cannot verify workspace provenance. Restore the dispatch records and service, then retry.' }
}

export type UltraQuality = {
  latest: DispatchRecord
  history: DispatchRecord[]
  approved: readonly ApprovedSetupStep[]
}

// The check schema has no command field. Bind host evidence to the approved
// invocation without persisting potentially sensitive command arguments.
export function checkFingerprint(step: ApprovedSetupStep): string {
  return createHash('sha256').update(JSON.stringify([step.name, step.command, step.args, step.timeoutMs])).digest('hex')
}

export function approvalHint(zh: boolean): string {
  return zh
    ? '请在 .kun/project.json 配置 worktree.checks，由用户批准当前配置，再运行 workspace_run_checks（不指定 names）。'
    : 'Configure worktree.checks in .kun/project.json, have the user approve the current configuration, then run workspace_run_checks without names.'
}

/** worker_send has no intent, and reuse can rebind unitId. Resolve provenance
 * from all dispatches for the checkout, not just the latest worker or verdict. */
export async function ultraQuality(
  deps: QualityDeps,
  team: TeamRecord | null,
  workspace: TaskWorkspaceRecord,
  zh: boolean
): Promise<UltraQuality | QualityBlock | undefined> {
  const bound = team?.workers.filter(w => w.taskWorkspaceId === workspace.workspaceId && !w.reviewOf) ?? []
  const workers = new Set(bound.map(w => w.workerId))
  const managed = workspace.parallelGroupId || workspace.adeOwnership?.kind === 'worker'
  const unknown = unknownProvenance(zh)
  if (managed && !workers.has(workspace.unitId ?? '')) return unknown
  if (workspace.unitId) workers.add(workspace.unitId)
  if (workspace.adeOwnership?.kind === 'worker') workers.add(workspace.adeOwnership.ownerId)
  const rows = await deps.dispatches.list(workspace.ownerThreadId, true).catch(() => null)
  if (!rows) return unknown
  const history = rows.filter(d => workers.has(d.workerId) && d.prelaunchDisposition !== 'skipped')
  if (managed && !history.some(d => d.workerId === workspace.unitId)) return unknown
  const ids = new Set(history.flatMap(d => d.dispatchIntentId ? [d.dispatchIntentId] : []))
  // A real parallel pin names the originating intent, even after worker_send
  // or history pruning. Only the legacy no-intent batch path uses worker_batch_*.
  const group = workspace.parallelGroupId
  if (group && !group.startsWith('worker_batch_') && !ids.has(group)) return unknown
  if (managed || deps.agentDispatchService) {
    for (const worker of bound) if (worker.dispatchIntentId) ids.add(worker.dispatchIntentId)
  }
  const ultraIds = new Set<string>()
  for (const id of ids) {
    const intent = await deps.agentDispatchService?.get(id).catch(() => null)
    if (!intent || (intent.source.threadId && intent.source.threadId !== workspace.ownerThreadId)) return unknown
    if (intent.source.toolCallId.startsWith(ULTRA_CALL_PREFIX) || intent.payload?.ultra !== undefined) ultraIds.add(id)
  }
  if (!ultraIds.size) return undefined
  if (!bound.some(w => w.workerId === workspace.unitId) ||
      !history.some(d => d.dispatchIntentId && ultraIds.has(d.dispatchIntentId))) return unknown
  // FileDispatchStore.list sorts by creation, retaining insertion order on ties.
  const latest = history.at(-1)
  if (!latest || latest.workerId !== workspace.unitId || latest.state !== 'completed' ||
      (latest.outcome && latest.outcome !== 'completed') ||
      history.some(d => ['pending', 'delivering', 'uncertain', 'accepted'].includes(d.state))) {
    return { refusal: 'verdict_required', userReport: zh
      ? '请等待该工作区所有派发结束；如任务失败，用 worker_send 修复，完成后重新运行 workspace_run_checks 并验收。'
      : 'Wait for all workspace dispatches to finish. Use worker_send to fix failed work, then run workspace_run_checks and review the completed dispatch.' }
  }
  const approved = await deps.checks?.approvedChecks(workspace.sourceRoot).catch(() => [])
  if (!approved?.length) return { refusal: 'checks_failed', userReport: approvalHint(zh) }
  return { latest, history, approved }
}

type IntegrationDeps = QualityDeps & { teams: Pick<ManagerRuntimeDeps['teams'], 'get'> }

/** Strict reads: an unreadable team must not look like an ordinary workspace. */
export async function integrationQuality(deps: IntegrationDeps, record: TaskWorkspaceRecord, zh: boolean) {
  try {
    const team = await deps.teams.get(record.ownerThreadId, true)
    return await ultraQuality(deps, team, record, zh)
  } catch {
    return unknownProvenance(zh)
  }
}

/** Re-resolve after preview. The service supplies only a token-validated revision. */
export async function verifyUltraIntegration(
  deps: IntegrationDeps, record: TaskWorkspaceRecord, reviewed: ReviewRevision | undefined,
  zh: boolean, expectedDispatchId?: string
): Promise<QualityBlock | undefined> {
  const quality = await integrationQuality(deps, record, zh)
  if (quality && 'refusal' in quality) return quality
  if (expectedDispatchId && quality?.latest.dispatchId !== expectedDispatchId) return unknownProvenance(zh)
  if (!quality) return undefined
  if (!reviewed || reviewed.target.workspaceId !== record.workspaceId) {
    return { refusal: 'verdict_required', userReport: zh
      ? '合入前请预览并确认当前工作区版本。'
      : 'Ultra integration requires a reviewed preview token for the current workspace.' }
  }
  return verifyUltraEvidence(quality, quality.latest, reviewed, zh, 'integrate')
}

/** Used both before recording passed and immediately before integrating. */
export function verifyUltraEvidence(
  quality: UltraQuality,
  dispatch: DispatchRecord,
  live: ReviewRevision | undefined,
  zh: boolean,
  decision: 'manager' | 'user' | 'integrate'
): QualityBlock | undefined {
  const verdict = dispatch.verdict
  const current = (rev?: ReviewRevision) => live?.target.kind === 'task-workspace' &&
    reviewRevisionValidity(rev, live) === 'current' && rev?.headRevision === live.headRevision
  const stale: QualityBlock = { refusal: 'verdict_required', userReport: zh
    ? '版本已变化或无法验证。请用 worker_send 提交最新结果，重新运行 workspace_run_checks，审查后调用 worker_verdict。'
    : 'Revision changed or unverifiable. Submit the latest result via worker_send, rerun workspace_run_checks, review it and call worker_verdict.' }
  if (dispatch.dispatchId !== quality.latest.dispatchId || dispatch.state !== 'completed' || !current(live) ||
      (dispatch.revision && !current(dispatch.revision)) || (dispatch.workerReport?.revision && !current(dispatch.workerReport.revision))) return stale

  for (const prior of quality.history.slice(0, -1)) {
    const previous = prior.verdict
    if (previous?.status !== 'rejected' && previous?.status !== 'needs_changes') continue
    const rejected = previous.revision ?? prior.revision ?? prior.workerReport?.revision
    if (reviewRevisionValidity(rejected, live) !== 'stale' ||
        (previous.decidedBy === 'user' && (decision === 'integrate' ? verdict?.decidedBy : decision) !== 'user')) {
      return { refusal: 'verdict_required', userReport: zh
        ? `派发 ${prior.dispatchId} 未通过验收。请修复后重新检查和验收；用户驳回的结果需用户重新确认。`
        : `Dispatch ${prior.dispatchId} was not accepted. Fix the rejected revision and repeat checks and review. User rejections require renewed user acceptance.` }
    }
  }
  const checks = verdict?.checks ?? []
  const failed = checks.find(c => c.status === 'failed' || (c.source === 'host' && c.status !== 'passed'))
  const host = checks.filter(c => c.source === 'host')
  const missing = quality.approved.find(step => !host.some(c =>
    c.name === step.name && c.detail?.endsWith(`check-sha256:${checkFingerprint(step)}`)))
  if (failed || missing) {
    const name = failed?.name ?? missing?.name
    return { refusal: 'checks_failed', userReport: zh
      ? `检查「${name}」未通过或缺少已批准的主机证据。请用 worker_send 修复后运行 workspace_run_checks 全部检查，再调用 worker_verdict。`
      : `Check "${name}" failed or lacks approved host evidence. Fix via worker_send, run all workspace_run_checks, then call worker_verdict.` }
  }
  const acceptedAt = decision === 'integrate' ? verdict?.revision?.capturedAt : live?.capturedAt
  if (host.some(c => !c.revision || !current(c.revision) ||
      (dispatch.finishedAt && c.revision.capturedAt < dispatch.finishedAt))) return stale
  const checksAfterReview = host.some(c => (c.revision?.capturedAt ?? '') > (acceptedAt ?? ''))
  if (decision !== 'integrate') return checksAfterReview ? stale : undefined
  if (verdict?.status !== 'passed' || !verdict.decidedAt || !['manager', 'user'].includes(verdict.decidedBy ?? '') || checksAfterReview) {
    return { refusal: 'verdict_required', userReport: zh
      ? `请由父级审查派发 ${dispatch.dispatchId} 的结果和检查证据，确认通过后调用 worker_verdict(status: "passed")。`
      : `Have the parent review dispatch ${dispatch.dispatchId} and its checks, then explicitly record worker_verdict(status: "passed") if accepted.` }
  }
  if (!current(verdict.revision)) return stale
}
