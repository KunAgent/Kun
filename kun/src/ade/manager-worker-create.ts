import { mkdir } from 'node:fs/promises'
import { resolve } from 'node:path'
import { noteAdeWorkspaceClosure } from './workspace-reclaim.js'
import { withAdeTeamMutex, withAdeCreationMutex } from './ade-file.js'
import {
  defaultResearchArtifactPath,
  normalizeResearchArtifactPath,
  RESEARCH_ARTIFACT_DIR
} from './research-artifact-sync.js'
import { workerCapacity, workerLimitReport } from './team-execution-policy.js'
import type { ToolHostContext } from '../ports/tool-host.js'
import type { WorkerRecord, DispatchRecord } from '../contracts/ade.js'
import type { ParallelWorkerPin } from './manager-worker-baseline.js'
import type { HarnessId } from '../contracts/harness.js'
import type { ManagerRuntimeDeps, ManagerToolContext } from './manager-runtime-deps.js'
import type { WorkerCreateResult } from './manager-runtime.js'
import type { ManagerControls } from './manager-controls.js'
import { WorkerCreateInputSchema, type WorkerCreateInput } from './manager-worker-inputs.js'
import { newManagerWorkRefusal } from './new-work-admission.js'
import { budgetHardRefusal } from './team-budget.js'
import { resolveManagerWorkerRoute } from './worker-route.js'
import { workerRouteHealth } from './worker-route-health.js'
import { clampPermission } from './permission-clamp.js'
import { checkHarnessAdmission } from '../harness/harness-admission.js'
import { requestUserOnlyEscalation } from './escalation-approval.js'
import { childSecurity } from '../adapters/tool/delegation-tool-context.js'
import { workerWorkspaceSecurity } from './worker-security.js'
import { intersectChildSecurity } from '../delegation/delegation-runtime-support.js'
import { checkWorkerScopes, isUltraIntent, ultraSlots } from './ultra-worker-admission.js'
import { waitForTaskWorkspaceSettlement } from '../workspace-tasks/task-workspace-settlement.js'
import { reportWorkerCreated, reportLanguage } from './user-report.js'
import { kunToolPermissionModeSettings } from '../contracts/policy.js'
import { intersectDispatchPolicy } from './worker-dispatch-security.js'

export class ManagerWorkerCreator {
  constructor(private readonly deps: ManagerRuntimeDeps, private readonly controls: ManagerControls) {}

  private reportLanguage() { return reportLanguage(this.deps.language?.()) }
  private workerSecurity = workerWorkspaceSecurity
  private resolveRoute(ctx: ManagerToolContext, input: WorkerCreateInput, isolated: boolean) {
    return resolveManagerWorkerRoute(this.deps, ctx, input, isolated, (teamId, route) =>
      workerRouteHealth(this.deps, teamId, route))
  }

  async create(
    ctx: ManagerToolContext,
    rawInput: unknown,
    /** The calling turn's security view (tool context), for the worker ceiling. */
    toolContext: ToolHostContext,
    allocation?: { workerId: string; dispatchId: string; intentId: string; selection?: WorkerRecord['selection']; profileId?: string; reasoningEffort?: WorkerRecord['reasoningEffort'] },
    parallel?: ParallelWorkerPin
  ): Promise<WorkerCreateResult> {
    const language = this.reportLanguage()
    const input = WorkerCreateInputSchema.parse(rawInput)
    const refused = await newManagerWorkRefusal(this.deps, ctx.threadId, ctx.turnId)
    if (refused) return refused
    if (!this.deps.delegation) {
      return {
        ok: false,
        refusal: 'admission',
        userReport: language === 'zh'
          ? '未创建 worker：子代理运行时未启用。'
          : 'Worker not created: the delegation runtime is not enabled.'
      }
    }
    const managerThread = await this.deps.threads.get(ctx.threadId)
    const execution = managerThread?.pendingExecutionConfig ?? managerThread?.executionConfig
    const effectiveLimits = execution?.limits ?? this.deps.teamLimits?.()
    const effectiveBudget = execution ? execution.budget : this.deps.teamBudgetPolicy?.()
    let team = await this.deps.teams.ensure(
      ctx.threadId,
      effectiveLimits,
      effectiveBudget
    )
    if (execution && effectiveLimits) {
      team = await this.deps.teams.updatePolicy(ctx.threadId, effectiveLimits, effectiveBudget) ?? team
    }
    if (allocation) {
      const existing = await this.deps.teams.worker(team.teamId, allocation.workerId)
      const dispatch = await this.deps.dispatches.get(team.teamId, allocation.dispatchId)
      if (existing && dispatch) {
        const delivered = await this.deps.deliverer.tryDeliver(team.teamId, dispatch.dispatchId)
        return { ok: true, workerId: existing.workerId, dispatchId: dispatch.dispatchId,
          dispatched: delivered.accepted, route: existing.route,
          ...(existing.taskWorkspaceId ? { taskWorkspaceId: existing.taskWorkspaceId } : {}),
          userReport: 'Dispatch reconciled with its existing worker.' }
      }
    }
    const capacity = await workerCapacity(this.deps, ctx.threadId)
    const allocated = allocation && team.workers.some(worker => worker.workerId === allocation.workerId && worker.state === 'active')
    if (!capacity.available && !allocated) return { ok: false, refusal: 'worker_limit', capacity,
      userReport: workerLimitReport(capacity, language) }
    const budgetCheck = this.deps.teamBudget?.check(team)
    const budgetRefusal = budgetHardRefusal(budgetCheck, language)
    if (budgetRefusal) return budgetRefusal
    this.controls.notifyBudgetCheck(team, budgetCheck)
    const reuseId = input.workspace?.reuseTaskWorkspaceId
    const reused = reuseId ? this.deps.taskWorkspaces?.get(reuseId) : undefined
    if (parallel && (input.workspace?.isolation !== 'worktree' || (reuseId && !parallel.replacement))) {
      return { ok: false, refusal: 'workspace_unavailable', userReport: 'Parallel workers require independent worktrees.' }
    }
    if (reuseId && (!reused || !['ready', 'captured', 'conflict'].includes(reused.state) ||
      reused.reclamation?.status === 'reclaiming' || reused.reclamation?.status === 'reclaimed')) {
      return {
        ok: false,
        refusal: 'workspace_unavailable',
        userReport: language === 'zh'
          ? `任务工作区 ${reuseId} 不可复用，未创建 worker。`
          : `Task workspace ${reuseId} is not reusable; worker not created.`
      }
    }
    // an explicitly pinned harness's `defaults.isolation` applies
    // when the caller left isolation unspecified (a selector-picked harness
    // is not known early enough to feed its own default into selection).
    const isolation = reused?.isolation ?? input.workspace?.isolation ??
      (input.agent?.harnessId
        ? this.deps.harnessDefaults?.(input.agent.harnessId as HarnessId)?.isolation
        : undefined) ??
      'worktree'
    const resolved = await this.resolveRoute(ctx, input, isolation === 'worktree')
    if ('error' in resolved) {
      return { ok: false, refusal: 'invalid_agent', userReport: resolved.error }
    }
    const { route } = resolved
    const profileId = allocation?.profileId ?? resolved.profileId
    const selection = allocation?.selection ?? resolved.selection
    const definition = this.deps.catalog.get(route.harnessId)
    if (!definition || this.deps.catalog.isDisabled?.(route.harnessId) || this.deps.catalog.isProfileEnabled?.(route) === false) {
      return { ok: false, refusal: 'invalid_agent', userReport: `unknown harness ${route.harnessId}` }
    }
    if (isolation === 'worktree' && !this.deps.taskWorkspaces) {
      // Admission would report `isolated` for a run that would actually write
      // into the manager's own workspace — refuse instead.
      return {
        ok: false,
        refusal: 'admission',
        userReport: language === 'zh'
          ? '未创建 worker：任务工作区服务不可用，无法提供 worktree 隔离。'
          : 'Worker not created: task workspaces are unavailable, so worktree isolation cannot be provided.'
      }
    }
    if (isolation === 'worktree' && !reused) {
      try { this.deps.taskWorkspaces?.assertWorktreeCapacity?.() }
      catch (error) {
        return { ok: false, refusal: 'workspace_unavailable', userReport: error instanceof Error ? error.message : String(error) }
      }
    }
    const permission = clampPermission(
      definition,
      input.permissionMode ?? this.deps.harnessDefaults?.(route.harnessId)?.permissionMode,
      ctx.authority
    )
    const effective = await this.deps.capabilitiesForRoute(route)
    const status = await this.deps.detector.status(route.harnessId)
    const admission = checkHarnessAdmission({
      usage: 'manager-worker',
      credentialMode: route.credentialMode,
      providerId: route.providerId,
      harness: definition,
      effective,
      status,
      workspace: { isolated: isolation === 'worktree' },
      requestedPermissionMode: permission.effective,
      unattended: !ctx.authority.interactive,
      allowUnattendedFullAccess: this.deps.allowUnattendedFullAccess?.() === true
    })
    if (!admission.ok) {
      return {
        ok: false,
        refusal: 'admission',
        admission,
        route,
        permissionMode: {
          ...(permission.requestedMode ? { requested: permission.requestedMode.id } : {}),
          effective: permission.effective,
          downgraded: permission.downgraded
        },
        userReport: language === 'zh'
          ? `未创建 worker：${admission.message}`
          : `Worker not created: ${admission.message}`
      }
    }
    let effectivePermissionMode = permission.effective
    if (!allocation && permission.needsUserConfirmation && permission.requestedMode) {
      const confirmed = await requestUserOnlyEscalation(
        {
          threadId: ctx.threadId,
          turnId: ctx.turnId,
          nextId: (prefix) => this.deps.ids.next(prefix),
          awaitApproval: ctx.awaitApproval
        },
        {
          workerLabel: input.label,
          harnessName: definition.displayName,
          workspacePath: ctx.workspace,
          mode: permission.requestedMode
        }
      )
      if (!confirmed) {
        return {
          ok: false,
          refusal: 'escalation_declined',
          route,
          userReport: language === 'zh'
            ? `用户未确认 worker「${input.label}」的权限升级，未创建。`
            : `Permission escalation for worker "${input.label}" was not confirmed; nothing was created.`
        }
      }
      // User confirmed: the worker runs at the requested mode.
      effectivePermissionMode = permission.requestedMode.id
    }
    // Approval is settled above; serialize the final slot check through worker persistence.
    const created = await withAdeCreationMutex(team.teamId, async (): Promise<WorkerCreateResult | { worker: WorkerRecord; dispatch: DispatchRecord }> => {
      if (allocation) {
        const worker = await this.deps.teams.worker(team.teamId, allocation.workerId)
        const dispatch = await this.deps.dispatches.get(team.teamId, allocation.dispatchId)
        if (worker && dispatch) return { worker, dispatch }
        const intent = await this.deps.agentDispatchService?.get(allocation.intentId)
        if (intent?.cancellationRequested || intent?.takenOver || ctx.signal.aborted) {
          return { ok: false, refusal: 'admission', userReport: 'Worker creation was cancelled or taken over.' }
        }
      }
      const capacity = await workerCapacity(this.deps, ctx.threadId)
      const allocated = allocation && (await this.deps.teams.worker(team.teamId, allocation.workerId))?.state === 'active'
      if (!capacity.available && !allocated) return { ok: false, refusal: 'worker_limit', capacity,
        userReport: workerLimitReport(capacity, language) }
      const workerId = allocation?.workerId ?? this.deps.ids.next('child')
      let tws = reused ?? (this.deps.taskWorkspaces
        ? await this.deps.taskWorkspaces.create({
            ownerThreadId: ctx.threadId,
            unitId: workerId,
            label: input.label,
            sourceRoot: ctx.workspace,
            isolation,
            startFrom: parallel ? { kind: 'commit', sha: parallel.sha } : input.workspace?.startFrom ?? { kind: 'default-branch' }
          }, ctx.signal, ...(parallel ? [parallel] as const : [] as const))
        : null)
      if (tws && !reused) {
        if (isolation === 'worktree') {
          await this.deps.taskWorkspaces?.registerAdeOwnership?.(tws.workspaceId, {
            kind: 'worker', ownerId: workerId, reusable: input.lifecycle === 'persistent'
          })
        }
        // `create` returns a provisional record: `path` still names the source
        // root until the async checkout finishes. The snapshot must name the
        // real task workspace — it is both the worker's only write root
        // and its thread workspace (delegation-runtime-run).
        tws = (await waitForTaskWorkspaceSettlement(
          this.deps.taskWorkspaces!, tws.workspaceId, ctx.signal)) ?? tws
        if (!['ready', 'captured', 'conflict'].includes(tws.state)) {
          await noteAdeWorkspaceClosure(this.deps.taskWorkspaces, tws.workspaceId, workerId)
          // The promised isolation could not be materialized — refuse rather
          // than scope the worker to the manager's own workspace.
          return {
            ok: false,
            refusal: 'workspace_unavailable',
            userReport: language === 'zh'
              ? `任务工作区创建失败（${tws.lastError ?? tws.state}），未创建 worker。`
              : `Task workspace could not be created (${tws.lastError ?? tws.state}); worker not created.`
          }
        }
      }
      if (parallel && (!tws || tws.parallelGroupId !== parallel.parallelGroupId || tws.isolation !== 'worktree' ||
          tws.baseRevision !== parallel.sha || tws.targetBranch !== parallel.targetBranch || resolve(tws.path) === resolve(ctx.workspace))) {
        return { ok: false, refusal: 'workspace_unavailable', userReport: 'The isolated checkout does not match the pinned batch baseline.' }
      }
      if (isolation === 'worktree' && (!tws || resolve(tws.path) === resolve(tws.sourceRoot))) {
        return { ok: false, refusal: 'workspace_unavailable', userReport: 'An isolated checkout was not established.' }
      }
      let workerPersisted = false
      const closeUnusedWorkspace = async (): Promise<void> => {
        if (tws && !reused && !workerPersisted) {
          await noteAdeWorkspaceClosure(this.deps.taskWorkspaces, tws.workspaceId, workerId)
        }
      }
      try {
        const persist = () => withAdeTeamMutex(team.teamId, async (): Promise<WorkerCreateResult | { worker: WorkerRecord; dispatch: DispatchRecord }> => {
        const current = allocation ? await this.deps.agentDispatchService?.get(allocation.intentId) : undefined
        if (ctx.signal.aborted || current?.cancellationRequested || current?.takenOver) {
          return { ok: false, refusal: 'admission' as const, userReport: 'Worker creation was cancelled or taken over.' }
        }
        const existingWorker = allocation ? await this.deps.teams.worker(team.teamId, allocation.workerId) : undefined
        if (existingWorker && (existingWorker.state !== 'active' || existingWorker.control !== 'manager')) {
          return { ok: false, refusal: 'admission' as const, userReport: 'Worker control changed during workspace preparation.' }
        }
        const finalCapacity = await workerCapacity(this.deps, ctx.threadId)
        if (!finalCapacity.available && existingWorker?.state !== 'active') {
          return { ok: false, refusal: 'worker_limit' as const, capacity: finalCapacity,
            userReport: workerLimitReport(finalCapacity, language) }
        }
        const ultra = current && isUltraIntent(current)
        if (current && (ultra || (current.payload.autopilotScopes === true && input.taskKind !== 'research'))) {
          // A new dispatch may have arrived during checkout. Check under the same
          // team mutex that publishes this worker, including pending reservations.
          try {
            const reservations = await checkWorkerScopes(this.deps, team.teamId, [input], { intentId: current.intentId, workerId })
            if (ultra && !existingWorker && !ultraSlots(finalCapacity, reservations)) {
              return { ok: false, refusal: 'worker_limit', capacity: finalCapacity,
                userReport: 'Pending workers have reserved all remaining worker capacity.' }
            }
          } catch (error) {
            return { ok: false, refusal: 'admission', userReport: error instanceof Error ? error.message : String(error) }
          }
        }
        const workspacePath = tws?.path ?? ctx.workspace
        const resolvedArtifactPath = input.taskKind === 'research'
          ? (input.artifactPath ? normalizeResearchArtifactPath(input.artifactPath) : null) ??
            defaultResearchArtifactPath(input.label)
          : undefined
        if (input.taskKind === 'research') {
          await mkdir(resolve(workspacePath, RESEARCH_ARTIFACT_DIR), { recursive: true }).catch(() => undefined)
        }
        const inherited = childSecurity(toolContext)
        const baseSecurity = this.workerSecurity(ultra
          ? intersectChildSecurity(inherited, { ...inherited, allowedWritePaths: input.context?.files })
          : inherited, workspacePath)
        const security = input.taskKind === 'research'
          ? { ...baseSecurity, allowedWritePaths: [resolve(workspacePath, RESEARCH_ARTIFACT_DIR)] }
          : baseSecurity
        const nativeMode = definition.permissionModes.find((mode) => mode.id === effectivePermissionMode)
        const policySource = !allocation && effectivePermissionMode !== permission.effective
          ? kunToolPermissionModeSettings(nativeMode?.kunPermissionMode ?? ctx.authority.kunPermissionMode)
          : toolContext.approvalPolicy ? toolContext : kunToolPermissionModeSettings(ctx.authority.kunPermissionMode)
        const inheritedPolicy = intersectDispatchPolicy(policySource, nativeMode?.kunPermissionMode ?? ctx.authority.kunPermissionMode)
        const worker: WorkerRecord = {
          workerId,
          label: input.label,
          ...(input.role ? { role: input.role } : {}),
          ...(input.taskKind ? { taskKind: input.taskKind } : {}),
          route,
          ...(allocation?.reasoningEffort ? { reasoningEffort: allocation.reasoningEffort } : {}),
          ...(profileId ? { profileId } : {}),
          ...(selection ? { selection } : {}),
          permissionMode: effectivePermissionMode,
          permissionSnapshot: inheritedPolicy,
          ...(allocation ? { dispatchIntentId: allocation.intentId } : {}),
          lifecycle: input.lifecycle ?? 'persistent',
          ...(tws ? { taskWorkspaceId: tws.workspaceId } : {}),
          securitySnapshot: security,
          control: 'manager',
          state: 'active',
          createdAt: this.deps.nowIso()
        }
        if (reused) {
          const service = this.deps.taskWorkspaces
          const owner = service?.get(reused.workspaceId)?.adeOwnership
          // Explicit reuse protects the checkout without transferring the ADE ownership record.
          if (owner) {
            await service?.registerAdeOwnership(reused.workspaceId, {
              kind: owner.kind, ownerId: owner.ownerId, reusable: true
            })
          }
          if (reused.unitId !== workerId) service?.bindUnit(reused.workspaceId, workerId)
        }
        await this.deps.teams.upsertWorker(team.teamId, worker)
        workerPersisted = true
        this.deps.activity?.register({
          unitId: workerId,
          kind: 'worker',
          threadId: workerId,
          parentThreadId: ctx.threadId,
          teamId: team.teamId,
          harnessId: route.harnessId,
          title: input.label,
          workspace: {
            path: workspacePath,
            kind: isolation === 'worktree' ? 'worktree' : isolation === 'directory' ? 'directory' : 'local'
          },
          reviewRequired: input.taskKind !== 'research',
          reviewStatus: 'pending'
      })
      const dispatch: DispatchRecord = {
        ...(allocation ? { dispatchIntentId: allocation.intentId } : {}),
        dispatchId: allocation?.dispatchId ?? this.deps.ids.next('dsp'),
        teamId: team.teamId,
        workerId,
        parentTurnId: ctx.turnId,
        title: input.label,
        task: input.task,
        ...(input.taskKind ? { taskKind: input.taskKind } : {}),
        ...(resolvedArtifactPath ? { artifactPath: resolvedArtifactPath } : {}),
        ...(input.parentTaskSeq !== undefined ? { parentTaskSeq: input.parentTaskSeq } : {}),
        ...(input.context ? { context: input.context } : {}),
        mode: input.mode ?? 'queue',
        state: 'pending',
        verdict: { status: 'pending', checks: [] },
        createdAt: this.deps.nowIso(),
        updatedAt: this.deps.nowIso()
      }
      await this.deps.dispatches.create(dispatch)
      return { worker, dispatch }
      })
        let admitted = !tws || !this.deps.taskWorkspaces?.withReclaimUse
        const result = tws && this.deps.taskWorkspaces?.withReclaimUse
          ? await this.deps.taskWorkspaces.withReclaimUse(tws.workspaceId, () => {
              admitted = true
              return persist()
            }).catch((error: unknown): WorkerCreateResult => {
              if (admitted) throw error
              return { ok: false, refusal: 'workspace_unavailable', userReport: 'The task workspace is no longer available.' }
            })
          : await persist()
        if (!('worker' in result)) await closeUnusedWorkspace()
        return result
      } catch (error) {
        await closeUnusedWorkspace()
        throw error
      }
    })
    if (!('worker' in created)) return created
    const { worker, dispatch } = created
    const workerId = worker.workerId
    const delivered = await this.deps.deliverer.tryDeliver(team.teamId, dispatch.dispatchId)
    return {
      ok: true,
      capacity: await workerCapacity(this.deps, ctx.threadId),
      workerId,
      dispatchId: dispatch.dispatchId,
      ...(worker.taskWorkspaceId ? { taskWorkspaceId: worker.taskWorkspaceId } : {}),
      dispatched: delivered.accepted,
      ...(delivered.pendingReason ? { deliveryPending: delivered.pendingReason } : {}),
      route,
      ...(selection ? { selection: { ...selection, ...(profileId ? { profileId } : {}) } } : {}),
      permissionMode: {
        ...(permission.requestedMode ? { requested: permission.requestedMode.id } : {}),
        effective: effectivePermissionMode,
        // After a confirmed escalation the worker runs at the requested mode.
        downgraded: permission.downgraded && effectivePermissionMode === permission.effective
      },
      userReport: reportWorkerCreated(
        {
          worker,
          dispatch,
          pendingReason: delivered.pendingReason,
          permission: {
            ...permission,
            downgraded: permission.downgraded && effectivePermissionMode === permission.effective
          },
          harnessLabel: definition.displayName,
          selectionReason: selection?.reason
        },
        language
      )
    }
  }

}
