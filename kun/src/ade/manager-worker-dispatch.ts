import { WorkerBaselineSchema, isolatedBatchItem, resolveWorkerBaselines } from './manager-worker-baseline.js'
import { workerBatchResult } from './worker-batch-result.js'
import { withManagerDataMutex } from '../manager/data-mutex.js'
import {
  checkWorkerScopes, hasUltraMarker, isUltraIntent, UltraBatchSchema, ultraBatchInputs, ultraCall,
  ultraHandoff, ultraSlots, PARENT_OWNED, type UltraHandoff
} from './ultra-worker-admission.js'
import {
  defaultResearchArtifactPath,
  normalizeResearchArtifactPath
} from './research-artifact-sync.js'
import { stableAgentDispatchIntentId } from '../delegation/agent-dispatch-service.js'
import { workerCapacity, workerLimitReport } from './team-execution-policy.js'
import { workerResultSummary, clipWorkerResult } from './worker-result-summary.js'
import { replaceFailedBatchAssignment, replaceFailedWorkerDispatch } from './worker-dispatch-replacement.js'
import { assignmentFallbacks, workerDispatchIds } from './worker-dispatch-ids.js'
import { z } from 'zod'
import type { ToolHostContext } from '../ports/tool-host.js'
import {
  publicAgentDispatchIntent,
  type AgentDispatchAssignment,
  type AgentDispatchIntent
} from '../contracts/agent-dispatch-intents.js'
import { ChildSecuritySnapshot } from '../delegation/delegation-runtime-contracts.js'
import type { AgentDispatchReconciliation } from '../delegation/agent-dispatch-service.js'
import { childSecurity } from '../adapters/tool/delegation-tool-context.js'
import { checkHarnessAdmission } from '../harness/harness-admission.js'
import { authorityFromTurn, clampPermission } from './permission-clamp.js'
import { newManagerWorkRefusal } from './new-work-admission.js'
import { resolveManagerWorkerRoute } from './worker-route.js'
import { workerRouteHealth } from './worker-route-health.js'
import { WorkerCreateInputSchema, WorkerCreateBatchInputSchema, type WorkerCreateInput } from './manager-worker-inputs.js'
import { rebuildWorkerDispatchContext } from './worker-dispatch-security.js'
import type { ManagerRuntimeDeps, ManagerToolContext } from './manager-runtime-deps.js'
import type { ManagerRuntime, WorkerCreateResult } from './manager-runtime.js'

const SavedItemSchema = z.object({
  input: WorkerCreateInputSchema,
  selection: z.record(z.string(), z.unknown()).optional(),
  profileId: z.string().optional(),
  /** 1 once this assignment was rerouted after its worker failed. */
  fallbackCount: z.number().int().min(0).max(1).optional()
})
const PayloadSchema = z.object({
  ultra: UltraBatchSchema.optional(),
  autopilotScopes: z.boolean().optional(),
  items: z.array(SavedItemSchema).min(1).max(16),
  baselines: z.array(WorkerBaselineSchema).min(1).max(16).optional(),
  security: ChildSecuritySnapshot,
  threadPolicy: z.object({ approvalPolicy: z.string(), sandboxMode: z.string(), approvalReviewer: z.string() }),
  originalTitle: z.string(), originalTask: z.string(),
  originalAgentId: z.string(), originalModel: z.string().optional()
})

/** Current ids for one assignment, following its automatic reroute. */
function assignmentIds(intent: AgentDispatchIntent, index: number) {
  return workerDispatchIds(intent, index, assignmentFallbacks(intent)[index] ?? 0)
}

/** Durable start decisions for ordinary model-initiated Code dispatch. */
export class ManagerWorkerDispatch {
  private readonly replacing = new Set<string>()
  private readonly proposingBatches = new Map<string, Promise<WorkerCreateResult & { handoff?: UltraHandoff[] }>>()
  constructor(private readonly deps: ManagerRuntimeDeps, private readonly runtime: ManagerRuntime) {
    deps.agentDispatchService?.registerHandler('worker', {
      validate: (intent, signal) => this.validate(intent, signal),
      updatePayload: (intent, _recommendation, payload) => {
        if (payload && intent.payload.baselines) throw new Error('Batch execution payload is frozen.')
        return payload ?? intent.payload
      },
      ...(deps.reviewDispatch ? { review: deps.reviewDispatch } : {}),
      start: (intent, signal) => this.start(intent, signal),
      cancel: (intent) => this.cancel(intent),
      takeover: (intent) => this.takeover(intent),
      reconcile: (intent) => this.reconcile(intent)
    })
  }

  async create(ctx: ManagerToolContext, raw: unknown, context: ToolHostContext): Promise<WorkerCreateResult> {
    const input = WorkerCreateInputSchema.parse(raw)
    if (hasUltraMarker(input) || ultraCall(context.activeToolCallId)) {
      return { ok: false, refusal: 'admission', userReport: 'Ultra requires worker_create_batch.' }
    }
    if (!this.deps.agentDispatchService || !context.activeToolCallId) {
      return this.runtime.createWorkerNow(ctx, raw, context)
    }
    return this.propose(ctx, [input], context)
  }

  async createBatch(ctx: ManagerToolContext, raw: unknown, context: ToolHostContext) {
    const { items } = WorkerCreateBatchInputSchema.parse(raw)
    const id = stableAgentDispatchIntentId({ kind: 'worker', source: {
      threadId: ctx.threadId, turnId: ctx.turnId, toolCallId: context.activeToolCallId!
    } })
    // Serialize automatic proposals across turns and runtimes, without holding the
    // worker creation lock during approval or changing the source tool call ID.
    const proposal = this.proposingBatches.get(id) ?? this.propose(ctx, items, context, true)
      .finally(() => this.proposingBatches.delete(id))
    this.proposingBatches.set(id, proposal)
    const result = await proposal
    const intent = result.dispatchIntentId ? await this.deps.agentDispatchService?.get(result.dispatchIntentId) : undefined
    return workerBatchResult(this.deps, result, intent, intent ? this.inputs(intent) : result.handoff ? [] : items)
  }

  private async resolve(ctx: ManagerToolContext, input: WorkerCreateInput, previousAgent?: SavedAgent) {
    let isolation = input.workspace?.isolation ?? (input.agent?.harnessId
      ? this.deps.harnessDefaults?.(input.agent.harnessId)?.isolation : undefined) ?? 'worktree'
    const resolved = await resolveManagerWorkerRoute(this.deps, ctx, input, isolation === 'worktree',
      (teamId, route) => workerRouteHealth(this.deps, teamId, route))
    if ('error' in resolved) throw new Error(resolved.error)
    const route = resolved.route
    const definition = this.deps.catalog.get(route.harnessId)
    if (!definition || this.deps.catalog.isDisabled(route.harnessId) || !this.deps.catalog.isProfileEnabled(route)) {
      throw new Error('The recommended Agent or credential profile is disabled.')
    }
    const effective = await this.deps.capabilitiesForRoute(route)
    // A card's saved local workspace belongs to its original Agent. A switched
    // engine without a sandbox needs a worktree, not an exemption from admission.
    if (isolation === 'local' && effective.facts.sandbox === 'none' && previousAgent &&
        (previousAgent.harnessId !== route.harnessId || previousAgent.credentialMode !== route.credentialMode)) {
      isolation = 'worktree'
    }
    const isolated = isolation === 'worktree'
    if (isolated && !this.deps.taskWorkspaces) throw new Error('Isolated task workspace service is unavailable.')
    const permission = clampPermission(definition, input.permissionMode ??
      this.deps.harnessDefaults?.(route.harnessId)?.permissionMode, ctx.authority)
    const admission = checkHarnessAdmission({
      usage: 'manager-worker', credentialMode: route.credentialMode,
      providerId: route.providerId,
      harness: definition, effective,
      status: await this.deps.detector.status(route.harnessId),
      workspace: { isolated }, requestedPermissionMode: permission.effective,
      unattended: !ctx.authority.interactive,
      allowUnattendedFullAccess: this.deps.allowUnattendedFullAccess?.() === true
    })
    if (!admission.ok) throw new Error(admission.message)
    return { ...resolved, permission: permission.effective, definition, isolation }
  }

  private async propose(ctx: ManagerToolContext, items: WorkerCreateInput[], context: ToolHostContext, batch = false) {
    const autopilot = Boolean(await Promise.resolve(
      this.deps.isAutopilot?.(ctx.threadId) ?? this.deps.topicBriefs?.isAutopilot(ctx.threadId)
    ).catch(() => false))
    const automatic = batch && ultraCall(context.activeToolCallId)
    const propose = () => this.proposeNow(ctx, items, context, batch, automatic, autopilot)
    return automatic || autopilot ? withManagerDataMutex(`ade-ultra:${ctx.threadId}`, propose) : propose()
  }

  private async proposeNow(ctx: ManagerToolContext, items: WorkerCreateInput[], context: ToolHostContext,
    batch: boolean, automatic: boolean, autopilot: boolean): Promise<WorkerCreateResult & { handoff?: UltraHandoff[] }> {
    const refused = await newManagerWorkRefusal(this.deps, ctx.threadId, ctx.turnId)
    if (refused) return refused
    if (!this.deps.delegation) return { ok: false, refusal: 'admission', userReport: 'The delegation runtime is unavailable.' }
    if (!automatic && items.some(hasUltraMarker)) return { ok: false, refusal: 'admission',
      userReport: 'Ultra requires an automatic batch tool call ID.' }
    const service = this.deps.agentDispatchService!
    const existing = await service.get(stableAgentDispatchIntentId({
      kind: 'worker', source: { threadId: ctx.threadId, turnId: ctx.turnId, toolCallId: context.activeToolCallId! }
    })) ?? (automatic ? (await service.list(ctx.threadId)).find(intent =>
      intent.source.turnId === ctx.turnId && isUltraIntent(intent)) : undefined)
    const capacity = await workerCapacity(this.deps, ctx.threadId)
    if (existing) return {
      ok: !['failed', 'cancelled'].includes(existing.state), capacity,
      dispatchIntentId: existing.intentId, dispatchIntent: publicAgentDispatchIntent(existing),
      dispatched: existing.state === 'running',
      ...(existing.target?.workerIds?.[0] ? { workerId: existing.target.workerIds[0] } : {}),
      ...(existing.target?.dispatchIds?.[0] ? { dispatchId: existing.target.dispatchIds[0] } : {}),
      userReport: dispatchReport(existing, this.deps.language?.(), Date.parse(this.deps.nowIso()))
    }
    if (!automatic && !capacity.available) return { ok: false, refusal: 'worker_limit', capacity,
      userReport: workerLimitReport(capacity, this.deps.language?.()) }
    try {
      const saved: Array<{ input: WorkerCreateInput & { agent: import('../contracts/harness.js').HarnessRoute };
        selection?: import('../contracts/ade.js').WorkerRecord['selection']; profileId?: string;
        definition: import('../contracts/harness.js').HarnessDefinition }> = []
      let ultra: z.infer<typeof UltraBatchSchema> | undefined
      const autopilotScopes = !automatic && autopilot && items.some(item => item.taskKind !== 'research')
      if (automatic) {
        const noSlots = (handoff: UltraHandoff[]) => ({ ok: true, capacity, handoff,
          userReport: this.deps.language?.()?.startsWith('zh') ? '未创建 worker。' : 'No worker created.' })
        const prior = await this.deps.teams.ultraHandoff(ctx.threadId, ctx.turnId)
        if (prior) return noSlots(prior)
        items = ultraBatchInputs(items)
        if (!this.deps.taskWorkspaces?.resolveParallelStart || !this.deps.taskWorkspaces.create) {
          return { ok: false, refusal: 'workspace_unavailable', userReport: 'Ultra requires isolated Git worktrees.' }
        }
        const slots = ultraSlots(capacity, await checkWorkerScopes(this.deps, ctx.threadId, items))
        const omitted = items.slice(slots).map(ultraHandoff)
        if (!slots) return noSlots((await this.deps.teams.ultraHandoff(ctx.threadId, ctx.turnId, omitted))!)
        ultra = { omitted }
        items = items.slice(0, slots)
      } else if (autopilotScopes) {
        await checkWorkerScopes(this.deps, ctx.threadId, items)
      }
      if (batch) items = items.map(isolatedBatchItem)
      for (const input of items) {
        const resolved = await this.resolve(ctx, input)
        const normalizedArtifactPath = input.taskKind === 'research'
          ? (input.artifactPath ? normalizeResearchArtifactPath(input.artifactPath) : null) ??
            defaultResearchArtifactPath(input.label)
          : input.artifactPath
        saved.push({
          input: {
            ...input,
            ...(normalizedArtifactPath ? { artifactPath: normalizedArtifactPath } : {}),
            agent: resolved.route,
            permissionMode: resolved.permission,
            workspace: { ...input.workspace, isolation: resolved.isolation }
          },
          selection: resolved.selection,
          profileId: resolved.profileId,
          definition: resolved.definition
        })
      }
      const first = saved[0]
      const assignments: AgentDispatchAssignment[] = saved.map(({ input, definition, profileId }) => ({
        label: input.label, agentId: input.agent.harnessId, agentName: definition.displayName,
        ...(profileId ? { profileId } : {}),
        ...(input.agent.model ? { model: input.agent.model } : {}),
        ...(input.agent.providerId ? { providerId: input.agent.providerId } : {}),
        credentialMode: input.agent.credentialMode
      }))
      const title = items.length === 1 ? first.input.label : items.map((item) => item.label).join(' / ').slice(0, 512)
      const task = items.map((item) => items.length === 1 ? item.task : `${item.label}\n${item.task}`).join('\n\n').slice(0, 128_000)
      const thread = await this.deps.threads.get(ctx.threadId)
      const policySnapshot = {
        approvalPolicy: context.approvalPolicy, sandboxMode: context.sandboxMode ?? 'workspace-write',
        approvalReviewer: context.approvalReviewer ?? 'user'
      } as const
      let intent = await this.deps.agentDispatchService!.propose({
        kind: 'worker',
        source: {
          threadId: ctx.threadId, turnId: ctx.turnId, toolCallId: context.activeToolCallId!,
          ...(context.actingModelRoute ? { actingModelRoute: context.actingModelRoute } : {}),
          ...(context.approvalIntent ? { userIntent: context.approvalIntent.slice(0, 32_000) } : {})
        },
        policySnapshot,
        recommendation: {
          title, task, agentId: first.input.agent.harnessId, agentName: first.definition.displayName,
          model: first.input.agent.model, workspace: ctx.workspace,
          ...(first.input.taskKind ? { taskKind: first.input.taskKind } : {}),
          ...(first.input.artifactPath ? { artifactPath: first.input.artifactPath } : {}),
          ...(first.input.parentTaskSeq !== undefined ? { parentTaskSeq: first.input.parentTaskSeq } : {}),
          acceptanceCriteria: items.flatMap((item) => item.context?.constraints ?? []),
          permissionMode: ctx.authority.kunPermissionMode,
          effectivePermissionMode: first.definition.permissionModes.find((mode) => mode.id === first.input.permissionMode)?.kunPermissionMode ?? ctx.authority.kunPermissionMode,
          agentSelection: items.some((item, index) => item.agentSelection === 'user' ||
            userNamedAgent(context.approvalIntent, saved[index].input.agent.harnessId, saved[index].definition.displayName)) ? 'user' : 'auto',
          assignments
        },
        payload: {
          items: saved.map(({ definition: _definition, ...entry }) => entry),
          ...(batch ? { baselines: await resolveWorkerBaselines(this.deps, ctx, items) } : {}),
          ...(ultra ? { ultra } : {}),
          ...(autopilotScopes ? { autopilotScopes } : {}),
          security: childSecurity(context),
          threadPolicy: { approvalPolicy: thread?.approvalPolicy ?? policySnapshot.approvalPolicy,
            sandboxMode: thread?.sandboxMode ?? policySnapshot.sandboxMode,
            approvalReviewer: thread?.approvalReviewer ?? policySnapshot.approvalReviewer },
          originalTitle: title, originalTask: task, originalAgentId: first.input.agent.harnessId,
          originalModel: first.input.agent.model
        },
        ...(items.length > 1 ? { batchId: `worker_batch_${ctx.turnId}_${context.activeToolCallId}` } : {})
      })
      if (!automatic && autopilot && (intent.state === 'countdown' || intent.state === 'pending_confirmation')) {
        intent = await this.deps.agentDispatchService!.act(intent.intentId, {
          action: 'start_now',
          expectedRevision: intent.revision,
          requestId: `${intent.intentId}:autopilot-start`
        }).catch(() => intent)
      }
      const taskSeq = await this.deps.ensureDispatchSeq?.(ctx.workspace, intent.intentId).catch(() => undefined)
      if (autopilot || taskSeq !== undefined) {
        await this.deps.topicBriefs?.recordDispatch(ctx.threadId, {
          title,
          userIntent: context.approvalIntent,
          ...(taskSeq !== undefined ? { taskSeq } : {}),
          dispatchIntentId: intent.intentId
        }).catch(() => undefined)
      }
      const baseReport = dispatchReport(intent, this.deps.language?.(), Date.parse(this.deps.nowIso()))
      return {
        capacity,
        ok: !['failed', 'cancelled'].includes(intent.state),
        ...(taskSeq !== undefined ? { taskSeq } : {}),
        dispatchIntentId: intent.intentId, dispatchIntent: publicAgentDispatchIntent(intent),
        dispatched: intent.state === 'running',
        ...(intent.target?.workerIds?.[0] ? { workerId: intent.target.workerIds[0] } : {}),
        ...(intent.target?.dispatchIds?.[0] ? { dispatchId: intent.target.dispatchIds[0] } : {}),
        route: first.input.agent,
        ...(['failed', 'cancelled', 'running'].includes(intent.state) ? {} : {
          followUp: `No worker exists yet. Check dispatch_intent_status with intentId=${intent.intentId} before ` +
            'telling the user it is running; a refusal or failed start also arrives as a worker notice.'
        }),
        userReport: taskSeq !== undefined ? `#${taskSeq} ${baseReport}` : baseReport
      }
    } catch (error) {
      return { ok: false, refusal: 'admission', userReport: error instanceof Error ? error.message : String(error) }
    }
  }

  private inputs(intent: AgentDispatchIntent): WorkerCreateInput[] {
    const payload = PayloadSchema.parse(intent.payload)
    if (intent.recommendation.workspace !== payload.security.sandboxRoot) {
      throw new Error('The source workspace is frozen; propose a new dispatch to change it.')
    }
    const assignments = intent.recommendation.assignments
    if (assignments && assignments.length !== payload.items.length) {
      throw new Error('The card routes no longer match its workers; propose a new dispatch.')
    }
    if (payload.items.length > 1) {
      if (!assignments && (intent.recommendation.agentId !== payload.originalAgentId || intent.recommendation.model !== payload.originalModel)) {
        throw new Error('Batch Agent routes are fixed; propose a new batch to change the execution Agents.')
      }
      return payload.items.map(({ input }, index) => ({ ...input,
        ...(assignments ? { agent: assignmentAgent(input.agent, assignments[index]),
          ...assignmentProfile(input, assignments[index]), ...assignmentWorkspace(input, assignments[index]) } : {}),
        ...(intent.recommendation.title !== payload.originalTitle ? { label: `${intent.recommendation.title} ${index + 1}`.slice(0, 64) } : {}),
        ...(intent.recommendation.task !== payload.originalTask
          ? { task: `${input.task}\n\nUser adjustment for this dispatch batch:\n${intent.recommendation.task}`.slice(0, 32_000) } : {})
      }))
    }
    const saved = payload.items[0].input
    if (assignments) {
      return [{ ...saved, label: intent.recommendation.title.slice(0, 64), task: intent.recommendation.task.slice(0, 32_000),
        agent: assignmentAgent(saved.agent, assignments[0]), ...assignmentProfile(saved, assignments[0]),
        ...assignmentWorkspace(saved, assignments[0]) }]
    }
    const changedAgent = intent.recommendation.agentId !== payload.originalAgentId
    return [{ ...saved, label: intent.recommendation.title.slice(0, 64), task: intent.recommendation.task.slice(0, 32_000),
      agent: changedAgent
        ? { harnessId: intent.recommendation.agentId, ...(intent.recommendation.model ? { model: intent.recommendation.model } : {}) }
        : { ...saved.agent, model: intent.recommendation.model ?? saved.agent?.model }
    }]
  }

  private async context(intent: AgentDispatchIntent, signal: AbortSignal) {
    const context = await rebuildWorkerDispatchContext(this.deps, intent, signal)
    const thread = await this.deps.threads.get(context.threadId)
    const turn = await this.deps.turns.getTurn(context.threadId, context.turnId).catch(() => null)
    const authority = authorityFromTurn({
      approvalPolicy: context.approvalPolicy, sandboxMode: context.sandboxMode ?? 'workspace-write',
      approvalReviewer: context.approvalReviewer ?? 'user'
    }, turn ? { ...turn, approvalPolicy: context.approvalPolicy, sandboxMode: context.sandboxMode, approvalReviewer: context.approvalReviewer } : undefined)
    if (!thread) throw new Error('Source task is no longer available.')
    return { context, ctx: { threadId: context.threadId, turnId: context.turnId, workspace: context.workspace,
      authority, signal, awaitApproval: context.awaitApproval } as ManagerToolContext }
  }

  private async validate(intent: AgentDispatchIntent, signal: AbortSignal) {
    const sourceTurn = await this.deps.turns.getTurn(intent.source.threadId, intent.source.turnId).catch(() => null)
    if (sourceTurn?.status === 'aborted') throw new Error('The source turn was stopped; its pending dispatch cannot start.')
    const refused = await newManagerWorkRefusal(this.deps, intent.source.threadId, intent.source.turnId)
    if (refused) throw new Error(refused.userReport)
    const { ctx } = await this.context(intent, signal)
    if (intent.recommendation.workspace !== ctx.workspace) throw new Error('The dispatch workspace cannot differ from its source task.')
    const payload = PayloadSchema.parse(intent.payload)
    if ((payload.baselines || payload.items.length > 1) && payload.baselines?.length !== payload.items.length) {
      throw new Error('Batch baseline missing; propose a new batch rather than using a moving ref.')
    }
    const inputs = this.inputs(intent)
    if (payload.ultra) {
      if (!payload.baselines || !this.deps.taskWorkspaces?.create || inputs.some(input =>
        !hasUltraMarker(input) || input.taskKind !== 'implement' || input.workspace?.isolation !== 'worktree')) {
        throw new Error('Ultra requires pinned isolated implementation worktrees.')
      }
      if (!ultraCall(intent.source.toolCallId) || inputs.length > 2) throw new Error('Invalid Ultra dispatch source or size.')
      ultraBatchInputs(inputs)
    }
    if (payload.ultra || payload.autopilotScopes) {
      await checkWorkerScopes(this.deps, ctx.threadId, inputs, { intentId: intent.intentId })
    }
    for (const [index, input] of inputs.entries()) {
      const resolved = await this.resolve(ctx, input, payload.items[index].input.agent)
      const assignment = intent.recommendation.assignments?.[index] ?? (payload.items.length === 1
        ? { label: input.label, agentId: resolved.route.harnessId, profileId: resolved.profileId } : undefined)
      if (assignment) {
        // Persist isolation with the route so start uses the same workspace that
        // passed validation, including after a restart or capability refresh.
        intent.recommendation.assignments ??= []
        intent.recommendation.assignments[index] = { label: assignment.label, agentId: resolved.route.harnessId,
          agentName: resolved.definition.displayName, workspaceIsolation: resolved.isolation,
          ...(assignment.profileId ? { profileId: assignment.profileId } : {}),
          ...(assignment.reasoningEffort ? { reasoningEffort: assignment.reasoningEffort } : {}),
          ...(resolved.route.model ? { model: resolved.route.model } : {}),
          ...(resolved.route.providerId ? { providerId: resolved.route.providerId } : {}),
          credentialMode: resolved.route.credentialMode }
      }
      if (index === 0) {
        intent.recommendation.agentName = resolved.definition.displayName
        intent.recommendation.model = resolved.route.model
        intent.recommendation.effectivePermissionMode = resolved.definition.permissionModes
          .find((mode) => mode.id === resolved.permission)?.kunPermissionMode
      }
    }
  }

  private async start(intent: AgentDispatchIntent, signal: AbortSignal) {
    const { ctx, context } = await this.context(intent, signal)
    const inputs = this.inputs(intent)
    const workerIds: string[] = []
    const dispatchIds: string[] = []
    const payload = PayloadSchema.parse(intent.payload)
    for (let index = 0; index < inputs.length; index += 1) {
      // A route the user switched on the card has no selector rationale or credential profile.
      const savedRoute = !intent.recommendation.assignments ||
        sameAssignmentRoute(payload.items[index]?.input.agent, intent.recommendation.assignments[index])
      // A role picked on the card replaces the saved one; the saved one survives an unchanged route.
      const cardProfileId = intent.recommendation.assignments?.[index]?.profileId
      const allocation = { ...assignmentIds(intent, index), intentId: intent.intentId,
        ...(intent.recommendation.assignments?.[index]?.reasoningEffort
          ? { reasoningEffort: intent.recommendation.assignments[index].reasoningEffort } : {}),
        ...(savedRoute ? {
          selection: payload.items[index]?.selection as import('../contracts/ade.js').WorkerRecord['selection'],
          profileId: cardProfileId ?? payload.items[index]?.profileId
        } : cardProfileId ? { profileId: cardProfileId } : {}) }
      const current = await this.deps.agentDispatchService?.get(intent.intentId)
      if (current?.cancellationRequested || current?.takenOver || signal.aborted) break
      // A crash between two prelaunch rows must not refill the rest of the batch.
      const prior = payload.ultra && await this.deps.dispatches.get(ctx.threadId, allocation.dispatchId)
      const pin = payload.baselines?.[index]
      const result: WorkerCreateResult = prior?.prelaunchDisposition ? {
        ok: false, refusal: prior.failureReason?.startsWith(PARENT_OWNED) ? 'worker_limit' : 'admission',
        userReport: prior.failureReason ?? 'Dispatch did not start.'
      } : await this.runtime.createWorkerNow(ctx, inputs[index], context, allocation,
        pin ? { ...pin, parallelGroupId: intent.intentId,
          replacement: payload.items[index].fallbackCount === 1 || (inputs.length === 1 && intent.replacementCount === 1) } : undefined)
      if (!result.ok || !result.workerId || !result.dispatchId) {
        for (let skipped = index; skipped < inputs.length; skipped += 1) {
          const skippedIds = assignmentIds(intent, skipped)
          const handoff = payload.ultra && result.refusal === 'worker_limit' ? ultraHandoff(inputs[skipped]) : undefined
          await this.deps.dispatches.create({ ...skippedIds, dispatchIntentId: intent.intentId, teamId: ctx.threadId, parentTurnId: ctx.turnId,
            title: inputs[skipped].label, task: inputs[skipped].task, mode: 'queue', state: 'failed',
            ...(payload.ultra ? { context: inputs[skipped].context, taskKind: 'implement' } : {}),
            prelaunchDisposition: skipped !== index || handoff ? 'skipped' : 'refused',
            failureReason: handoff
              ? `${PARENT_OWNED}No worker capacity; not started. Do not retry. Parent to handle within existing authorization: ${JSON.stringify(handoff)}`.slice(0, 4000)
              : skipped === index ? result.userReport : `Skipped after dispatch refusal: ${result.userReport}`,
            createdAt: this.deps.nowIso(), updatedAt: this.deps.nowIso() })
          const failed = await this.deps.dispatches.get(ctx.threadId, skippedIds.dispatchId)
          if (failed) await this.deps.deliverer.notifyFailure(failed)
        }
        break
      }
      workerIds.push(result.workerId)
      dispatchIds.push(result.dispatchId)
    }
    return { threadId: ctx.threadId, workerIds, dispatchIds }
  }

  private async cancel(intent: AgentDispatchIntent) {
    const payload = PayloadSchema.parse(intent.payload)
    for (let index = 0; index < payload.items.length; index += 1) {
      const { workerId, dispatchId } = assignmentIds(intent, index)
      const dispatch = await this.deps.dispatches.get(intent.source.threadId, dispatchId)
      if (dispatch?.state === 'pending') {
        await this.deps.dispatches.update(intent.source.threadId, dispatchId, { state: 'cancelled' }, { expect: ['pending'] })
      }
      await this.deps.deliverer.stopWorker(workerId)
    }
  }

  private async takeover(intent: AgentDispatchIntent) {
    for (const workerId of intent.target?.workerIds ?? []) {
      await this.runtime.teamControls.takeOverWorker(workerId)
    }
  }

  async cancelPendingSource(threadId: string, turnId: string): Promise<void> {
    const service = this.deps.agentDispatchService
    if (!service) return
    for (const intent of await service.list(threadId)) {
      if (intent.kind !== 'worker' || intent.source.turnId !== turnId ||
          !['pending_confirmation', 'reviewing', 'countdown', 'paused', 'queued', 'starting'].includes(intent.state)) continue
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const current = attempt === 0 ? intent : await service.get(intent.intentId)
        if (!current || current.cancellationRequested || current.takenOver ||
            ['completed', 'failed', 'cancelled'].includes(current.state)) break
        try {
          await service.act(intent.intentId, { action: 'cancel', requestId: `source-abort:${turnId}`,
            expectedRevision: current.revision })
          break
        } catch {
          // A simultaneous host start may claim the next revision; reconcile once with that claim.
        }
      }
    }
  }

  /** Recover the gap between persisting a failed intent and persisting its notice. */
  async reconcileFailuresOnStartup(): Promise<void> {
    for (const intent of await this.deps.agentDispatchService?.list() ?? []) {
      if (intent.kind !== 'worker' || intent.state !== 'failed') continue
      // Reuse stable notice IDs and the live suppression checks; never restart admission.
      await this.reportPrelaunchFailure(intent.intentId).catch((error) => {
        console.warn(`[kun] ade intent failure replay failed for ${intent.intentId}:`, error)
      })
    }
  }

  async reportPrelaunchFailure(intentId: string): Promise<void> {
    const intent = await this.deps.agentDispatchService?.get(intentId)
    if (!intent || intent.kind !== 'worker' || intent.state !== 'failed' ||
      intent.cancellationRequested || intent.takenOver) return
    const source = await this.deps.threads.get(intent.source.threadId).catch(() => null)
    if (!source || source.status === 'archived' || source.status === 'deleted') return
    const turn = source.turns.find((entry) => entry.id === intent.source.turnId) ??
      await this.deps.turns.getTurn(intent.source.threadId, intent.source.turnId).catch(() => null)
    if (!turn || turn.status === 'aborted') return
    const records = await Promise.all(PayloadSchema.parse(intent.payload).items.map((_item, index) =>
      this.deps.dispatches.get(intent.source.threadId, assignmentIds(intent, index).dispatchId)))
    if (records.some(Boolean)) {
      for (const record of records) {
        if (record?.state === 'failed' && !record.turnId && !record.outcome) await this.deps.deliverer.notifyFailure(record)
      }
      return
    }
    const team = await this.deps.teams.get(intent.source.threadId)
    if (team?.workers.some((worker) => worker.dispatchIntentId === intent.intentId)) return
    await this.deps.teams.ensure(intent.source.threadId)
    await this.deps.notices.enqueue({ noticeId: `${intent.intentId}:failed:${intent.replacementCount}`,
      teamId: intent.source.threadId, workerId: workerDispatchIds(intent, 0).workerId,
      kind: 'dispatch_failed', dispatchIntentId: intent.intentId, parentTurnId: intent.source.turnId,
      title: intent.recommendation.title.slice(0, 240), createdAt: this.deps.nowIso(), attempts: 0,
      detail: (`Inspect dispatch_intent_status with intentId=${intent.intentId}; report the cause without widening permissions. ` +
        `No worker was started. ${intent.error ?? intent.decision?.reason ?? 'Dispatch was rejected.'}`).slice(0, 4000) })
  }

  async refreshForWorker(workerId: string): Promise<void> {
    const service = this.deps.agentDispatchService
    if (!service) return
    const thread = await (
      this.deps.threads.getMetadata?.(workerId) ?? this.deps.threads.get(workerId)
    ).catch(() => null)
    const teamId = thread?.executionUnit?.kind === 'worker' ? thread.executionUnit.teamId : undefined
    if (!teamId) return
    for (const intent of await service.list(teamId)) {
      if (intent.kind !== 'worker') continue
      if (intent.state === 'completed' || intent.state === 'failed' || intent.state === 'cancelled') continue
      const targetWorkers = intent.target?.workerIds
      if (targetWorkers?.length && !targetWorkers.includes(workerId)) {
        const parsed = PayloadSchema.safeParse(intent.payload)
        const matchesPayload = parsed.success && parsed.data.items.some(
          (_item, index) => assignmentIds(intent, index).workerId === workerId
        )
        if (!matchesPayload) continue
      }
      const reconciliation = await this.reconcile(intent)
      if (reconciliation && reconciliation.state !== 'absent' && reconciliation.state !== 'resume') {
        await service.updateTarget(intent.intentId, reconciliation, intent.revision)
      }
    }
  }

  async reconcile(intent: AgentDispatchIntent): Promise<AgentDispatchReconciliation | null> {
    const inputs = PayloadSchema.parse(intent.payload).items
    const records = await Promise.all(inputs.map((_item, index) =>
      this.deps.dispatches.get(intent.source.threadId, assignmentIds(intent, index).dispatchId)))
    if (!records.some(Boolean)) return { state: 'absent' }
    const present = records.filter((record): record is NonNullable<typeof record> => Boolean(record))
    const ultra = isUltraIntent(intent)
    const live = ultra ? present.filter(record => record.prelaunchDisposition !== 'skipped') : present
    const started = ultra ? live.filter(record => !record.prelaunchDisposition) : live
    const target = { threadId: intent.source.threadId, workerIds: started.map(record => record.workerId), dispatchIds: started.map(record => record.dispatchId) }
    if (intent.cancellationRequested || intent.takenOver) {
      const busy = await Promise.all(live.map(async (record) => {
        const run = await this.deps.childRuns.get(record.workerId).catch(() => null)
        return await this.deps.deliverer.workerBusy(record.workerId) || run?.status === 'running' || run?.status === 'queued'
      }))
      return { state: intent.cancellationRequested
        ? busy.some(Boolean) ? 'stopping' : 'cancelled'
        : busy.some(Boolean) ? 'running' : 'completed', target }
    }
    if (present.length < inputs.length) return { state: 'resume' }
    if (!live.length) return { state: 'failed', target, error: 'No worker started. ' + present.map(row => row.failureReason).join('\n').slice(0, 8100) }
    if (live.some((record) => record.state === 'uncertain' || record.state === 'delivering')) {
      return { state: 'starting', target }
    }
    // A failed assignment of an automatic batch moves to its next route while its siblings keep running.
    // While one pass reroutes, a concurrent pass holds a stale card and must not publish its state.
    const failedAssignments = records.flatMap((record, index) => record?.state === 'failed' && live.includes(record) ? [index] : [])
    if (inputs.length > 1 && this.replacing.has(intent.intentId)) return null
    if (!ultra && inputs.length > 1 && failedAssignments.length) {
      this.replacing.add(intent.intentId)
      try {
        for (const index of failedAssignments) {
          const item = inputs[index]!
          // A route the user picked on the card is theirs; never swap it behind their back.
          if (item.fallbackCount || !sameAssignmentRoute(item.input.agent, intent.recommendation.assignments?.[index])) continue
          if (await settleReplacement(intent, () => replaceFailedBatchAssignment(this.deps, intent, index, records[index]!, item))) return null
        }
      } finally { this.replacing.delete(intent.intentId) }
    }
    // Keep every sibling represented within the card's total budget.
    const resultBudget = Math.floor(32_000 / live.length) - 2
    const resultSummary = live.map((record) => clipWorkerResult(record.state === 'cancelled'
      ? `Cancelled: ${record.title}`
      : `### ${record.title}\n\n${workerResultSummary(record) ?? 'No result text returned.'}`, resultBudget)).join('\n\n')
    const failed = live.find((record) => record.state === 'failed')
    if (failed && live.some((record) => record.state === 'accepted' || record.state === 'pending')) {
      return { state: live.some((record) => record.state === 'accepted') ? 'running' : 'queued', target,
        error: failed.failureReason ?? 'Some assignments could not start; admitted work is still running.' }
    }
    if (failed) {
      if (!ultra && inputs.length === 1 && !this.replacing.has(intent.intentId)) {
        this.replacing.add(intent.intentId)
        try {
          if (await settleReplacement(intent, () => replaceFailedWorkerDispatch(this.deps, intent, failed, inputs[0].input))) return null
        } finally { this.replacing.delete(intent.intentId) }
      }
      return { state: 'failed', target, error: failed.failureReason ?? 'Worker execution failed.', resultSummary }
    }
    if (live.every((record) => record.state === 'completed' || record.state === 'cancelled')) {
      // Cancelled siblings have no result to review, but completed work still
      // needs the parent's verdict before this partially cancelled batch settles.
      const reviewed = live.filter((record) => record.state === 'completed')
        .every((record) => (record.verdict?.status ?? 'pending') !== 'pending')
      const settled = live.some((record) => record.state === 'cancelled') ? 'cancelled' : 'completed'
      return { state: reviewed ? settled : 'awaiting_parent', target, resultSummary }
    }
    return { state: live.some((record) => record.state === 'accepted') ? 'running' : 'queued', target }
  }
}

type SavedAgent = WorkerCreateInput['agent']

/**
 * A replacement attempt that throws (an uninspectable checkout, a store
 * error) must not block the card: it settles on the ordinary failure instead
 * of retrying the same attempt on every scan.
 */
async function settleReplacement(intent: AgentDispatchIntent, attempt: () => Promise<boolean>): Promise<boolean> {
  try {
    return await attempt()
  } catch (error) {
    console.warn(`[kun] dispatch replacement skipped intent=${intent.intentId}: ${error instanceof Error ? error.message : String(error)}`)
    return false
  }
}

function sameAssignmentRoute(saved: SavedAgent, assignment: AgentDispatchAssignment | undefined): boolean {
  if (!saved || !assignment) return !assignment
  return saved.harnessId === assignment.agentId && (saved.model ?? '') === (assignment.model ?? '') &&
    (saved.providerId ?? '') === (assignment.providerId ?? '') &&
    (saved.credentialMode ?? '') === (assignment.credentialMode ?? '')
}

/** Keep the proposed route (and its gateway binding) unless the user switched it on the card. */
function assignmentAgent(saved: SavedAgent, assignment: AgentDispatchAssignment): NonNullable<SavedAgent> {
  if (saved && sameAssignmentRoute(saved, assignment)) return saved
  return { harnessId: assignment.agentId, ...(assignment.model ? { model: assignment.model } : {}),
    ...(assignment.providerId ? { providerId: assignment.providerId } : {}),
    ...(assignment.credentialMode ? { credentialMode: assignment.credentialMode } : {}) }
}

/** A host-approved worktree survives reconstruction; never downgrade the original workspace. */
function assignmentWorkspace(saved: WorkerCreateInput, assignment: AgentDispatchAssignment): Pick<WorkerCreateInput, 'workspace'> {
  return assignment.workspaceIsolation === 'worktree'
    ? { workspace: { ...saved.workspace, isolation: 'worktree' } } : {}
}

/** The roster role a card assignment names, replacing the proposed one when the user switched it. */
function assignmentProfile(saved: WorkerCreateInput, assignment: AgentDispatchAssignment | undefined): { profile?: string } {
  const profile = assignment?.profileId ?? (sameAssignmentRoute(saved.agent, assignment) ? saved.profile : undefined)
  return profile ? { profile } : {}
}

function countdownReport(intent: AgentDispatchIntent, now: number): string {
  const seconds = intent.deadline ? Math.max(1, Math.round((Date.parse(intent.deadline) - now) / 1000)) : 0
  const window = seconds >= 120 && seconds % 60 === 0 ? `${seconds / 60} minutes` : `${seconds} seconds`
  return intent.recommendation.permissionMode === 'full-access'
    ? `Dispatch saved. It will start in ${window} unless the user adjusts or cancels it.`
    : `Dispatch saved. Waiting for the user's confirmation; it starts automatically if there is no response within ${window}.`
}

function userNamedAgent(intent: string | undefined, id: string, name: string): boolean {
  if (!intent) return false
  const text = intent.toLowerCase()
  const labels = [id, name].map((value) => value.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  return labels.some((label) => new RegExp(`(?:use|using|with|assign to|delegate to|用|使用|调用|派给|交给)\\s*(?:the\\s+)?${label}(?:\\b|$|[\\s，。])`, 'i').test(text))
}

function dispatchReport(intent: AgentDispatchIntent, language: string | undefined, now: number): string {
  const zh = language?.toLowerCase().startsWith('zh')
  if (intent.state === 'cancelled') return zh ? '派发已取消，不会启动新任务。' : 'Dispatch cancelled. No new work will start.'
  if (intent.state === 'failed') return intent.error ?? (zh ? '派发失败。' : 'Dispatch failed.')
  if (intent.state === 'running') return zh ? '派发已启动，结果将送回主会话审核。' : 'Dispatch started. The parent Agent will receive the result for review.'
  const settled = {
    completed: ['派发已完成。', 'Dispatch completed.'],
    awaiting_parent: ['worker 结果已送回，等待主会话审核。', 'Worker results are awaiting parent review.'],
    queued: ['派发等待宿主准入。', 'Dispatch is waiting for host admission.'],
    starting: ['宿主正在启动派发。', 'The host is starting the dispatch.'],
    uncertain: ['启动状态待核实，请查询派发状态。', 'Start status is uncertain; check dispatch_intent_status.'],
    stopping: ['派发正在停止。', 'Dispatch is stopping.']
  }
  if (intent.state in settled) return settled[intent.state as keyof typeof settled][zh ? 0 : 1]
  const capacity = zh ? '尚未启动；启动时将复核 worker 容量。' : 'Not started yet; worker capacity is checked again at admission.'
  if (intent.state === 'countdown') return zh
    ? `派发已保存，等待启动倒计时（${intent.deadline ?? ''}）；可调整或取消。${capacity}`
    : `${countdownReport(intent, now)} ${capacity}`
  return (zh ? '派发已保存，等待确认或自动审核。' : 'Dispatch saved. Waiting for confirmation or automatic review. ') + capacity
}
