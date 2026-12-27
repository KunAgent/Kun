import { graphAdmissionError, initializeGraphPlanning } from './turn-service-graph-initialization.js'
import { replayNativeFollowUpRequest } from './native-followup-admission.js'
import { validateAttachmentAliases, type AttachmentAliases } from '../contracts/attachment-aliases.js'
import { restartSourceIsCurrent, insertRecoveryTurn } from '../domain/queue-execution-state.js'
import { isImmediatelyExecutableQueuedTurn, validateScheduledForInput } from '../domain/scheduled-turn.js'
import { runWithoutTurnMutationFence } from '../manager/turn-mutation-context.js'
import { resolveTurnReviewRequests } from './review-composer-context.js'
import { recoverWorkSessionTitle } from './work-session-title.js'
import { assertRoomTurnAdmission } from './room-thread-admission-policy.js'
import { promotePendingExecutionConfig } from './thread-service-execution-config.js'
import type { ThreadRecord } from '../contracts/threads.js'
import { goalRevision } from '../domain/remote-policy-revision.js'
import type {
  RewindThreadResponse,
  StartTurnRequest,
  StartTurnResponse,
  Turn
} from '../contracts/turns.js'
import { assertHistoryReferenceWorkspace } from './history-reference-workspace.js'
import { ThreadExecutionBusyError } from '../ports/thread-execution-lease.js'
import { makeUserItem } from '../domain/item.js'
import { appendTurnItem, createTurnRecord, startTurn as startTurnRecord } from '../domain/turn.js'
import { resolveThreadAgentSurface, touchThread } from '../domain/thread.js'
import { rewriteItemHistoryWithRetry } from './history-commit-coordinator.js'
import { withManagerDataMutex } from '../manager/data-mutex.js'
import { ComposerContextAttachmentSchema } from '../contracts/composer-context.js'
import { type TurnService, type TurnServiceDeps, TurnConflictError, TurnInProgressError, ThreadClosingError, TurnCapacityError, fingerprintStartTurnRequest, isActiveTurn, normalizeMaxConcurrentTurns, firstNonBlank, isPendingQueuedAdmission } from './turn-service-core.js'
import { resolveDesignTurnAdmission } from './turn-service-design-admission.js'
import { resolveSupportedAdmissionRoute } from './turn-harness-admission.js'
import {
  InternalTurnRuntimeContext,
  makeInternalTurnRuntimeContextSource
} from '../domain/internal-turn-runtime-context.js'

export const turnServiceAdmissionOperations = {
updateRuntimeConfig(this: TurnService,
    patch: Partial<Pick<TurnServiceDeps, 'model' | 'defaultModel' | 'contextCompaction' | 'maxConcurrentTurns'>>
  ): void {
    this['deps'] = {
      ...this['deps'],
      ...patch
    }
    if ('maxConcurrentTurns' in patch) {
      this['maxConcurrentTurns'] = normalizeMaxConcurrentTurns(patch.maxConcurrentTurns)
    }
  },

async startTurn(this: TurnService, input: {
    threadId: string
    request: StartTurnRequest
  }, options: {
    /** Host-authored attachment view; never accepted from StartTurnRequest. */
    attachmentAliases?: AttachmentAliases
    /** Internal extension-broker accounting baseline; not part of StartTurnRequest. */
    extensionBudgetTokenBaseline?: number
    /** Private host-authored context; never accepted from HTTP or projected to clients. */
    runtimeContext?: import('../domain/internal-turn-runtime-context.js').InternalTurnRuntimeContext
    /** Atomically bind an automatic restart continuation to its proven failed source. */
    expectedLatestFailedTurnId?: string
    expectedRecoveryRevision?: number
    expectedGoalRevision?: string
    /** Revalidate a private delegation inside the thread mutation fence, just before persistence. */
    sessionWatch?: { origin: NonNullable<Turn['sessionWatch']>; check: (current: ThreadRecord) => Promise<void> }
    /** Runs only for a newly admitted turn, never for an idempotent replay. */
    onAdmitted?: (response: StartTurnResponse) => void | Promise<void>
  } = {}): Promise<StartTurnResponse> {
    return runWithoutTurnMutationFence(async () => {
    if (input.request.quotaLease && (!this['deps'].quotaCoordinator || input.request.expectedLatestTurnId === undefined ||
        input.request.enqueueIfBusy || input.request.scheduledFor || input.request.orchestration === 'graph')) {
      throw new TurnConflictError('Invalid recovery reservation')
    }
    const attachmentAliases = validateAttachmentAliases(options.attachmentAliases, input.request.attachmentIds ?? [])
    const runtimeContext = options.runtimeContext
      ? InternalTurnRuntimeContext.parse(options.runtimeContext)
      : undefined
    const requestFingerprint = fingerprintStartTurnRequest(input.request)
    const replay = options.expectedLatestFailedTurnId
      ? null
      : await this['findIdempotentStart'](input, requestFingerprint)
    if (replay) return replay
    if (input.request.scheduledFor !== undefined) {
      if (options.expectedLatestFailedTurnId) {
        throw new TurnConflictError('restart recovery turn cannot be scheduled')
      }
      const nowMs = Date.parse(this['deps'].nowIso())
      const validated = validateScheduledForInput(input.request.scheduledFor, nowMs)
      if (!validated.ok) throw new TurnConflictError(validated.message)
      if (validated.dueAtMs > nowMs) {
        return this.enqueueTurn({
          threadId: input.threadId,
          request: { ...input.request, scheduledFor: validated.iso }
        }, { attachmentAliases })
      }
    }
    if (
      !options.expectedLatestFailedTurnId &&
      input.request.enqueueIfBusy === true &&
      await this['deps'].executionLeases?.owner(input.threadId)
    ) {
      return this.enqueueTurn(input, { attachmentAliases })
    }
    const admit = async (): Promise<StartTurnResponse> => {
    const finishAdmission = this['beginExecutionAdmission']()
    try {
    if (this['deps'].migrationMaintenance?.isLocked()) {
      throw new TurnConflictError('runtime migration maintenance is in progress')
    }
    const currentOwner = await this['deps'].executionLeases?.owner(input.threadId)
    if (currentOwner) throw new ThreadExecutionBusyError(currentOwner)
    let attemptedTurnId: string | undefined
    let admissionAccepted = false
    try {
      const started = await withManagerDataMutex(`thread:${input.threadId}`, () =>
        this['withThreadMutation'](input.threadId, async () => {
        if (this['deps'].lifecycleFence?.isClosing(input.threadId)) {
          throw new ThreadClosingError(input.threadId)
        }
        let thread = await this['deps'].threadStore.get(input.threadId)
        if (!thread) throw new Error(`thread not found: ${input.threadId}`)
        if (thread.remoteRewind?.phase === 'pending') throw new TurnConflictError('history reconciliation required')
        await assertHistoryReferenceWorkspace(thread)
        assertRoomTurnAdmission(thread, input.request)
        const admissionNowMs = Date.parse(this['deps'].nowIso())
        if (thread.turns.some((turn) => turn.status === 'running' || isImmediatelyExecutableQueuedTurn(turn, admissionNowMs))) {
          if (
            !options.expectedLatestFailedTurnId &&
            input.request.enqueueIfBusy === true
          ) {
            // Release this lock before entering the one durable admission
            // path. An idle transition is safe: enqueue commits and wakes.
            return { kind: 'queued' as const }
          }
        }
        if (options.expectedGoalRevision !== undefined && (
          thread.goal?.status !== 'active' || thread.queueControl?.reason === 'user_stop' ||
          thread.status === 'archived' || goalRevision(thread.goal, thread.goalPolicyRevision) !== options.expectedGoalRevision
        )) {
          throw new TurnConflictError('goal continuation is no longer current')
        }
        if (options.expectedLatestFailedTurnId) {
          if ((options.expectedRecoveryRevision !== undefined && (thread.revision ?? 0) !== options.expectedRecoveryRevision) ||
            !restartSourceIsCurrent(thread, options.expectedLatestFailedTurnId)) {
            throw new TurnConflictError(
              `restart recovery source is no longer latest: ${options.expectedLatestFailedTurnId}`
            )
          }
        }
        const replay = this['idempotentStartFromThread'](thread, input.request, requestFingerprint)
        if (replay) return { kind: 'replay' as const, response: replay }
        const graphError = graphAdmissionError(input.request)
        if (graphError) throw graphError
        // Archival is an overlay on the execution-derived thread state. It
        // deliberately permits an already-running turn to settle, but it
        // must not admit a new one while the thread remains archived.
        if (thread.status === 'archived') {
          throw new TurnConflictError(`thread is archived: ${input.threadId}`)
        }
        if (thread.turns.some((turn) => turn.status === 'running' ||
          (isImmediatelyExecutableQueuedTurn(turn, admissionNowMs) && !options.expectedLatestFailedTurnId))) {
          throw new TurnConflictError(`thread already has an active turn: ${input.threadId}`)
        }
        thread = promotePendingExecutionConfig(thread)
        // Allocate only an in-memory id before admission. A rejected request
        // still has no turn record, item, or event to persist.
        const turnId = this['deps'].ids.next('turn')
        const designAdmission = resolveDesignTurnAdmission({
          thread,
          request: input.request,
          turnId
        })
        const { harnessId: turnHarnessId, providerId: turnProviderId, accountId: turnAccountId,
            credentialMode: turnCredentialMode, gatewayBinding } = resolveSupportedAdmissionRoute({
          request: input.request, thread, effectiveSurface: designAdmission.effectiveSurface,
          providerKinds: this['deps'].providerKinds?.(), harnessCatalog: this['deps'].harnessCatalog
        })
        if (!this['tryAdmitTurn'](turnId, input.threadId)) {
          throw new TurnCapacityError(this['maxConcurrentTurns'])
        }
        attemptedTurnId = turnId
        // Freeze the accepted context-window mode now: hot config updates
        // only affect turns admitted after this point, and child/forked
        // threads inherit the parent's last accepted mode.
        this['deps'].contextWindowModes?.freeze({
          threadId: input.threadId,
          turnId,
          parentThreadId: thread.parentThreadId ?? null
        })
        // Window-mode and model-initiated compact admission are fail-closed
        // on route capability: a route that cannot execute tools can never
        // run new_context, compact_context, or the history tools. Reject
        // BEFORE the turn starts: no context clear, no strategy change, and
        // summary mode stays usable for later turns on other routes.
        const acceptedMode = this['deps'].contextWindowModes
          ?.snapshot(input.threadId, turnId).mode
        if (
          (acceptedMode === 'windows' || acceptedMode === 'model_compact') &&
          this['deps'].modelCapabilities
        ) {
          const routeModel = input.request.model ?? thread.model
          const routeProviderId = input.request.providerId ?? thread.providerId ?? undefined
          const capabilities = this['deps'].modelCapabilities(routeModel, routeProviderId)
          if (!capabilities.supportsToolCalling) {
            const kind = acceptedMode === 'windows'
              ? 'window-mode context'
              : 'model-initiated context compression'
            throw new TurnConflictError(
              `${kind} requires a route with tool support, but ${JSON.stringify(routeModel)} ` +
              'cannot execute tools; switch model/provider or disable this setting for this thread'
            )
          }
        }
        try {
          if (this['deps'].executionLeases) {
            const lease = await this['deps'].executionLeases.acquire(input.threadId, turnId)
            this['leasedTurns'].set(turnId, lease)
          }
          return await this.withTurnMutationFence(input.threadId, turnId, async () => {
          const composerContexts = ComposerContextAttachmentSchema.array().parse(
            input.request.composerContexts ?? []
          )
          const reviewRequests = await resolveTurnReviewRequests(
            thread, composerContexts, this['deps'].resolveReviewRequests
          )
          const attachmentIds = [...new Set(
            (input.request.attachmentIds ?? []).map((id) => id.trim()).filter(Boolean)
          )]
          if (attachmentIds.length > 0) {
            const attachmentStore = this['deps'].attachmentStore?.()
            if (!attachmentStore) throw new Error('attachment store is unavailable')
            await attachmentStore.bindScopes(attachmentIds, {
              threadId: input.threadId,
              ...(thread.workspace ? { workspace: thread.workspace } : {})
            })
          }
          // Scope unattended authority to this turn, never rewrite the user's thread defaults.
          const follow = options.sessionWatch?.origin
          // The watch check below revalidates the original turn AND the DM grant. A host
          // marker alone must never upgrade a restricted thread or an interactive turn.
          const inherit = follow?.inheritAccess && thread.approvalPolicy === 'auto' && thread.sandboxMode === 'danger-full-access'
          const approvalPolicy = follow ? inherit ? 'auto' : 'on-request' : input.request.approvalPolicy ?? thread.approvalPolicy
          const verifyOnly = follow?.phase === 'verify' && !!follow.verificationPaths?.length
          const sandboxMode = options.sessionWatch
            ? verifyOnly && thread.sandboxMode === 'danger-full-access' ? thread.sandboxMode : 'workspace-write'
            : input.request.sandboxMode ?? thread.sandboxMode
          const approvalReviewer = options.sessionWatch ? 'user' : input.request.approvalReviewer ?? thread.approvalReviewer
          const graphPlanningLifecycle =
            input.request.orchestration === 'graph'
              ? await initializeGraphPlanning(this['deps'], {
                  threadId: input.threadId,
                  sourceTurnId: turnId,
                  goal: input.request.prompt,
                  workspace: thread.workspace
                })
              : undefined
          // Snapshot the effective selection at admission. Some clients omit
          // fields that merely inherit the thread. Without this copy a model
          // picker change could mutate `thread.model` between tool steps and
          // silently move an already-running turn onto a different protocol.
          let turnModel = firstNonBlank(
            input.request.model,
            thread.model,
            this['deps'].defaultModel,
            this['deps'].model?.model
          )
          if (gatewayBinding && !this['deps'].gatewayAliasProfilesEnabled?.()) throw new Error('Gateway alias profiles require the Agent router')
          if (gatewayBinding) {
            if (input.request.providerId?.trim() && input.request.providerId !== 'default') throw new Error('Choose a provider connection or a gateway alias, not both')
            if (turnCredentialMode !== 'kun-gateway' || turnHarnessId === 'kun') throw new Error('Alias bindings require an external Agent in gateway mode')
            const alias = this['deps'].resolveGatewayAliasModel?.(gatewayBinding)
            if (!alias) throw new Error('The selected Agent gateway alias is unavailable')
            if (input.request.model && input.request.model !== 'default' && input.request.model !== alias) throw new Error('The model does not match the selected gateway alias')
            turnModel = alias
          }
          const turn = createTurnRecord({
            id: turnId,
            threadId: input.threadId,
            clientRequestId: input.request.clientRequestId,
            clientRequestFingerprint: requestFingerprint,
            admissionPending: true,
            prompt: input.request.prompt,
            paperContext: input.request.paperContext,
            messageSource: input.request.messageSource,
            subagentResume: input.request.subagentResume,
            interruptedResume: input.request.interruptedResume,
            model: turnModel,
            providerId: turnProviderId,
            harnessId: turnHarnessId,
            // Unattended watch turns are direct continuations, never new manager dispatches.
            collaborationEnabled: follow ? false : thread.collaboration?.enabled ?? thread.workspaceMode === 'ade',
            credentialMode: turnCredentialMode,
            harnessAgentId: input.request.harnessAgentId,
            harnessSettings: input.request.harnessSettings,
            gatewayBinding,
            accountId: turnAccountId,
            reasoningEffort: input.request.reasoningEffort,
            serviceTier: input.request.serviceTier,
            clientSurface: input.request.clientSurface,
            approvalPolicy,
            sandboxMode,
            approvalReviewer,
            attachmentIds,
            attachmentAliases,
            composerContexts,
            guiPlan: input.request.guiPlan,
            guiDesignCanvas: input.request.guiDesignCanvas,
            guiExcalidrawCanvas: input.request.guiExcalidrawCanvas,
            guiDesignMode: input.request.guiDesignMode,
            guiBlender: input.request.guiBlender,
            guiCodeLearning: input.request.guiCodeLearning,
            agentSurface: designAdmission.effectiveSurface,
            designProfile: designAdmission.effectiveProfile,
            designDocumentTarget: designAdmission.effectiveDocumentTarget,
            persona: input.request.persona,
            guiDesignArtifact: input.request.guiDesignArtifact,
            mode: input.request.mode ?? thread.mode,
            orchestration: input.request.orchestration,
            graphPlanningLifecycle,
            disableUserInput: input.request.disableUserInput,
            imContext: input.request.imContext,
            planBuild: input.request.planBuild,
            workspaceCheckpointId: input.request.workspaceCheckpointId,
            workspaceCheckpointRequestId: input.request.workspaceCheckpointRequestId,
            ...(options.extensionBudgetTokenBaseline !== undefined
              ? { extensionBudgetTokenBaseline: options.extensionBudgetTokenBaseline }
              : {})
          })
          const userItem = makeUserItem({
            id: `item_${turnId}_user`,
            turnId,
            threadId: input.threadId,
            text: input.request.prompt,
            displayText: input.request.displayText,
            messageSource: input.request.messageSource,
            attachmentIds,
            attachmentAliases,
            composerContexts,
            reviewRequests,
            fileReferences: input.request.fileReferences ?? [],
            workspaceCheckpointId: input.request.workspaceCheckpointId,
            workspace: thread.workspace,
            historyRefId: thread.historyRefId,
            threadAgentSurface: designAdmission.locksSurface && designAdmission.effectiveSurface
              ? designAdmission.effectiveSurface
              : resolveThreadAgentSurface(thread),
            agentSurface: designAdmission.effectiveSurface,
            designProfile: designAdmission.effectiveProfile,
            designDocumentTarget: designAdmission.effectiveDocumentTarget,
            designImagePlacementTarget: input.request.designImagePlacementTarget
          })
          const controller = new AbortController()
          if (options.sessionWatch) {
            if (turn.harnessId !== 'kun' || input.request.enqueueIfBusy || input.request.scheduledFor ||
                thread.turns.at(-1)?.id !== options.sessionWatch.origin.parent) throw new TurnConflictError('stale session watch')
            if (verifyOnly && (sandboxMode !== 'danger-full-access' || thread.approvalPolicy !== 'auto')) {
              throw new TurnConflictError('verification requires existing command access')
            }
            await options.sessionWatch.check(thread)
            turn.sessionWatch = options.sessionWatch.origin
            if (userItem.kind === 'user_message') userItem.watchAction = options.sessionWatch.origin.phase
          }
          const startedTurn = startTurnRecord(appendTurnItem(turn, userItem))
          const coordinator = this['deps'].quotaCoordinator
          if (coordinator && !await coordinator.admit(thread, startedTurn, input.request)) {
            throw new TurnConflictError('The recovery reservation, account, or original task changed. Check before continuing.')
          }
          const pendingThreadSurface = designAdmission.locksSurface
            ? undefined
            : thread.agentSurface
          const next = {
            ...touchThread(thread, this['deps'].nowIso()),
            status: 'running' as const,
            ...(pendingThreadSurface ? { agentSurface: pendingThreadSurface } : {}),
            turns: options.expectedLatestFailedTurnId || thread.turns.some((existing) => existing.status === 'queued')
              ? insertRecoveryTurn(thread.turns, startedTurn) : [...thread.turns, startedTurn]
          }
          await this['deps'].threadStore.upsert({ ...next, updatedAt: this['deps'].nowIso() })
          if (runtimeContext) {
            await this['deps'].sessionStore.appendItem(input.threadId, makeInternalTurnRuntimeContextSource({
              threadId: input.threadId,
              turnId,
              context: runtimeContext,
              createdAt: this['deps'].nowIso()
            }))
          }
          await this['deps'].sessionStore.appendItem(input.threadId, userItem)
          this.registerInflightTurn(turnId, controller)
          this['deps'].inflight.begin({ id: turnId, kind: 'model', threadId: input.threadId, turnId })
          return {
            kind: 'admitted' as const,
            turnId,
            userItem,
            turn: startedTurn,
            designAdmission,
            pendingThreadSurface
          }
          })
        } catch (error) {
          // A failed start has no loop to perform lifecycle cleanup. Release
          // its slot immediately; the outer catch best-effort marks any
          // already-persisted turn aborted so it cannot strand the thread.
          this['clearRuntimeTurnState'](input.threadId, turnId, {
            abort: true,
            releaseLease: false
          })
          throw error
        }
      })
      )
      if (started.kind === 'replay') return started.response
      if (started.kind === 'queued') {
        return this.enqueueTurn(input, { attachmentAliases })
      }
      return await this.withTurnMutationFence(input.threadId, started.turnId, async () => {
      const committedThread = await this['markTurnAdmissionCompleted'](
        input.threadId,
        started.turnId,
        {
          ...(started.designAdmission.locksSurface && started.designAdmission.effectiveSurface
            ? { agentSurface: started.designAdmission.effectiveSurface }
            : started.pendingThreadSurface
              ? { agentSurface: started.pendingThreadSurface }
            : {}),
          ...(started.designAdmission.locksProfile && started.designAdmission.effectiveProfile
            ? { designProfile: started.designAdmission.effectiveProfile }
            : {}),
          ...(input.request.approvalPolicy !== undefined
            ? { approvalPolicy: input.request.approvalPolicy }
            : {}),
          ...(input.request.sandboxMode !== undefined
            ? { sandboxMode: input.request.sandboxMode }
            : {}),
          ...(input.request.approvalReviewer !== undefined
            ? { approvalReviewer: input.request.approvalReviewer }
            : {})
        }
      )
      admissionAccepted = true
      if (input.request.quotaLease) this['deps'].quotaCoordinator?.committed(started.turnId)
      const committedTurn = committedThread.turns.find((turn) => turn.id === started.turnId)
      if (!committedTurn) throw new Error(`turn not found after admission commit: ${started.turnId}`)
      const threadAgentSurface = resolveThreadAgentSurface(committedThread)
      await this['deps'].events.record({
        kind: 'turn_started',
        threadId: input.threadId,
        turnId: started.turnId,
        ...(committedTurn.model ? { model: committedTurn.model } : {}),
        ...(committedTurn.providerId ? { providerId: committedTurn.providerId } : {}),
        ...(committedTurn.accountId ? { accountId: committedTurn.accountId } : {}),
        ...(input.request.reasoningEffort ? { reasoningEffort: input.request.reasoningEffort } : {}),
        ...(input.request.serviceTier ? { serviceTier: input.request.serviceTier } : {}),
        ...(committedTurn.clientSurface ? { clientSurface: committedTurn.clientSurface } : {}),
        ...(committedTurn.approvalPolicy ? { approvalPolicy: committedTurn.approvalPolicy } : {}),
        ...(committedTurn.sandboxMode ? { sandboxMode: committedTurn.sandboxMode } : {}),
        ...(committedTurn.approvalReviewer ? { approvalReviewer: committedTurn.approvalReviewer } : {}),
        ...(committedTurn.mode ? { mode: committedTurn.mode } : {}),
        threadAgentSurface,
        ...(committedTurn.agentSurface ? { agentSurface: committedTurn.agentSurface } : {}),
        ...(committedTurn.designProfile ? { designProfile: committedTurn.designProfile } : {}),
        ...(committedTurn.designDocumentTarget
          ? { designDocumentTarget: committedTurn.designDocumentTarget }
          : {})
      }).catch((error) => {
        console.warn(
          `[kun] turn_started event persistence failed after admission commit for ${started.turnId}: ` +
          `${error instanceof Error ? error.message : String(error)}`
        )
      })
      await this['deps'].events.record({
        kind: 'item_created',
        threadId: input.threadId,
        turnId: started.turnId,
        itemId: started.userItem.id,
        item: started.userItem
      }).catch((error) => {
        console.warn(
          `[kun] user item event persistence failed after admission commit for ${started.turnId}: ` +
          `${error instanceof Error ? error.message : String(error)}`
        )
      })
      if (threadAgentSurface === 'write' && started.userItem.kind === 'user_message' &&
        committedThread.turns.find((turn) => !turn.messageSource)?.id === started.turnId) {
        await recoverWorkSessionTitle(this['deps'], input.threadId, started.userItem).catch((error) => {
          console.warn('[kun] Work session title could not be generated:', error instanceof Error ? error.message : String(error))
        })
      }
      const response = {
        threadId: input.threadId,
        turnId: started.turnId,
        userMessageItemId: started.userItem.id,
        threadAgentSurface,
        ...(committedTurn.agentSurface ? { agentSurface: committedTurn.agentSurface } : {}),
        ...(committedTurn.designProfile ? { designProfile: committedTurn.designProfile } : {}),
        ...(committedTurn.designDocumentTarget
          ? { designDocumentTarget: committedTurn.designDocumentTarget }
          : {})
      }
      try {
        await options.onAdmitted?.(response)
      } catch (error) {
        console.warn(
          `[kun] turn dispatch callback failed after admission commit for ${started.turnId}: ` +
          `${error instanceof Error ? error.message : String(error)}`
        )
        await this.finishTurn({
          threadId: input.threadId,
          turnId: started.turnId,
          status: 'failed',
          error: 'The accepted turn could not be dispatched for execution.',
          code: 'turn_dispatch_failed',
          severity: 'error'
        }).catch(() => undefined)
      }
      return response
      })
    } catch (error) {
      if (attemptedTurnId && !admissionAccepted) {
        this['deps'].quotaCoordinator?.rollback(attemptedTurnId)
        const rolledBack = await this['rollbackPendingAdmission'](
          input.threadId,
          attemptedTurnId
        ).catch(() => false)
        if (!rolledBack) {
          // Fall back to a terminal pending marker. Idempotency and first-Design
          // resolution deliberately ignore this marker so a retry can proceed.
          await this.interruptTurn({
            threadId: input.threadId,
            turnId: attemptedTurnId
          }).catch(() => undefined)
        }
        this['clearRuntimeTurnState'](input.threadId, attemptedTurnId, { abort: true })
      }
      throw error
    }
    } finally {
      finishAdmission()
    }
    }
    return this['deps'].withWorkspaceAdmission
      ? this['deps'].withWorkspaceAdmission(input.threadId, admit)
      : admit()
    })
  },

async findIdempotentStart(this: TurnService, input: {
    threadId: string
    request: StartTurnRequest
  }, requestFingerprint: string | undefined): Promise<StartTurnResponse | null> {
    const clientRequestId = input.request.clientRequestId?.trim()
    if (!clientRequestId) return null
    const projection = this['deps'].threadStore.getMetadata
      ? await this['deps'].threadStore.getMetadata(input.threadId)
      : await this['deps'].threadStore.get(input.threadId)
    if (projection?.nativeFollowUpRequests?.some((row) => row.admission.requestId === clientRequestId)) {
      return replayNativeFollowUpRequest(projection, input.request, requestFingerprint)
    }
    const projectedTurn = projection?.turns.find((turn) =>
      turn.clientRequestId === clientRequestId && !this['isRetryableFailedAdmission'](turn) && !isPendingQueuedAdmission(turn)
    )
    if (!projectedTurn) return null
    if (projectedTurn.prompt) {
      return this['idempotentStartFromTurn'](
        projectedTurn,
        input.request,
        requestFingerprint,
        projection ? resolveThreadAgentSurface(projection) : undefined
      )
    }
    const hydrated = await this['deps'].threadStore.get(input.threadId)
    const turn = hydrated?.turns.find((candidate) =>
      candidate.clientRequestId === clientRequestId && !this['isRetryableFailedAdmission'](candidate) && !isPendingQueuedAdmission(candidate)
    )
    return turn
      ? this['idempotentStartFromTurn'](
          turn,
          input.request,
          requestFingerprint,
          hydrated ? resolveThreadAgentSurface(hydrated) : undefined
        )
      : null
  },

idempotentStartFromThread(this: TurnService,
    thread: ThreadRecord,
    request: StartTurnRequest,
    requestFingerprint: string | undefined,
    allowNativeRetry = false
  ): StartTurnResponse | null {
    const native = replayNativeFollowUpRequest(thread, request, requestFingerprint, allowNativeRetry)
    if (native) return native
    const clientRequestId = request.clientRequestId?.trim()
    if (!clientRequestId) return null
    const turn = thread.turns.find((candidate) =>
      candidate.clientRequestId === clientRequestId && !this['isRetryableFailedAdmission'](candidate) && !isPendingQueuedAdmission(candidate)
    )
    return turn
      ? this['idempotentStartFromTurn'](
          turn,
          request,
          requestFingerprint,
          resolveThreadAgentSurface(thread)
        )
      : null
  },

isRetryableFailedAdmission(this: TurnService, turn: Turn): boolean {
    return !turn.admissionCompletedAt && (turn.status === 'aborted' || turn.status === 'failed')
  },

idempotentStartFromTurn(this: TurnService,
    turn: Turn,
    request: StartTurnRequest,
    requestFingerprint: string | undefined,
    threadAgentSurface?: ThreadRecord['agentSurface']
  ): StartTurnResponse | null {
    const userItem = turn.items.find((item) => item.kind === 'user_message')
    const originalPrompt = userItem?.text || turn.prompt
    // A different runtime may observe the metadata write in the narrow window
    // before the canonical user item is durable. Treat that as not yet
    // admitted so the execution lease remains authoritative for the retry.
    if (!originalPrompt) return null
    if (turn.clientRequestFingerprint) {
      if (turn.clientRequestFingerprint !== requestFingerprint) {
        throw new TurnConflictError('clientRequestId is already associated with a different request')
      }
    } else if (originalPrompt !== request.prompt) {
      throw new TurnConflictError('clientRequestId is already associated with a different prompt')
    }
    return {
      threadId: turn.threadId,
      turnId: turn.id,
      ...(turn.status === 'queued' ? { status: 'queued' as const } : {}),
      userMessageItemId: userItem?.id ?? `item_${turn.id}_user`,
      ...(threadAgentSurface ? { threadAgentSurface } : {}),
      ...(turn.agentSurface ? { agentSurface: turn.agentSurface } : {}),
      ...(turn.designProfile ? { designProfile: turn.designProfile } : {}),
      ...(turn.designDocumentTarget ? { designDocumentTarget: turn.designDocumentTarget } : {})
    }
  },

async rewindThread(this: TurnService, input: {
    threadId: string
    turnId: string
  }): Promise<RewindThreadResponse> {
    return this['withThreadMutation'](input.threadId, async () => {
      const thread = await this['deps'].threadStore.get(input.threadId)
      if (!thread) throw new Error(`thread not found: ${input.threadId}`)
      if (thread.remoteRewind?.phase === 'pending') throw new TurnConflictError('history reconciliation required')
      // `archived` is an overlay, so checking the thread marker alone lets a
      // caller rewrite history while a turn is still queued/running. The turn
      // records are the source of truth for execution state.
      if (thread.turns.some(isActiveTurn)) {
        throw new TurnInProgressError(`cannot rewind while a turn is active: ${input.threadId}`)
      }
      const targetIndex = thread.turns.findIndex((turn) => turn.id === input.turnId)
      if (targetIndex < 0) throw new Error(`turn not found: ${input.turnId}`)

      const keptTurns = thread.turns.slice(0, targetIndex)
      const keptTurnIds = new Set(keptTurns.map((turn) => turn.id))
      const history = await rewriteItemHistoryWithRetry({
        sessionStore: this['deps'].sessionStore,
        threadId: input.threadId,
        maxAttempts: 3,
        build: (snapshot) => {
          const keptItems = snapshot.items.filter((item) => keptTurnIds.has(item.turnId))
          return {
            changed: keptItems.length !== snapshot.items.length,
            items: keptItems,
            value: undefined
          }
        }
      })
      if (history.status === 'closed') {
        throw new ThreadClosingError(input.threadId)
      }
      if (history.status === 'conflict') {
        throw new TurnConflictError(`history changed while rewinding: ${input.threadId}`)
      }
      const now = this['deps'].nowIso()
      const nextQueueControl = thread.queueControl && keptTurnIds.has(thread.queueControl.sourceTurnId)
        ? thread.queueControl : undefined
      const nextResumeSourceId = thread.queueResumeSourceTurnId && keptTurnIds.has(thread.queueResumeSourceTurnId)
        ? thread.queueResumeSourceTurnId : undefined
      await this['deps'].threadStore.upsert({
        ...touchThread(thread, now),
        queueControl: nextQueueControl,
        queueResumeSourceTurnId: nextResumeSourceId,
        // Rewind must not implicitly unarchive a completed conversation.
        status: thread.status === 'archived' ? 'archived' : 'idle',
        turns: keptTurns,
        updatedAt: now
      })
      return {
        threadId: input.threadId,
        turnId: input.turnId,
        removedTurns: thread.turns.length - targetIndex,
        remainingTurns: keptTurns.length
      }
    })
  },
}
