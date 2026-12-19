import { initializeGraphPlanning } from './turn-service-graph-initialization.js'
import type { NativeFollowUpAdmission } from '../contracts/native-followup-requests.js'
import { prepareNativeFollowUpRequest, commitQueuedTurnPromotion } from './native-followup-admission.js'
import { PRIVATE_QUEUE_LOCKED, withPrivateQueueAdmission, privateQueuedTurnAllowed } from '../rooms/private-turn-lifecycle.js'
import { validateAttachmentAliases, type AttachmentAliases } from '../contracts/attachment-aliases.js'
import { queueRevision, requirePolicyRevision } from '../domain/remote-policy-revision.js'
import { isQueueExecutionBlocked, latestExecutedTurn, threadStatusForRecord } from '../domain/queue-execution-state.js'
import {
  findNewlyMissedScheduledTurns,
  isScheduledQueuedTurn,
  pickNextEligibleQueuedTurn,
  validateScheduledForInput
} from '../domain/scheduled-turn.js'
import { runWithoutTurnMutationFence } from '../manager/turn-mutation-context.js'
import { executableHistory } from '../loop/executable-history.js'
import { resolveTurnReviewRequests } from './review-composer-context.js'
import type { ThreadRecord } from '../contracts/threads.js'
import { enqueueTurnDurably, reconcilePendingQueueAdmissions } from './queue-admission.js'
import type { TurnItem } from '../contracts/items.js'
import type {
  ScheduleMissedPolicy,
  StartTurnRequest,
  StartTurnResponse,
  Turn
} from '../contracts/turns.js'
import { makeUserItem } from '../domain/item.js'
import { appendTurnItem, createTurnRecord, finishTurn, startTurn as startTurnRecord } from '../domain/turn.js'
import { resolveThreadAgentSurface, touchThread } from '../domain/thread.js'
import { ComposerContextAttachmentSchema } from '../contracts/composer-context.js'
import { withManagerDataMutex } from '../manager/data-mutex.js'
import {
  type TurnService,
  TurnConflictError,
  TaskSurfaceLockedError,
  DesignProfileLockedError,
  threadStatusAfterTurnTransition,
  firstNonBlank,
  fingerprintStartTurnRequest
} from './turn-service-core.js'
import {
  defaultCredentialMode
} from '../harness/resolve-turn-harness.js'
import { resolveDesignTurnAdmission } from './turn-service-design-admission.js'
import { resolveSupportedAdmissionHarness } from './turn-harness-admission.js'
import { submittedDesignTaskProfile } from '../domain/design-task-profile.js'

export const QUEUE_CANCELLED_TURN_CODE = 'queue_cancelled'
export const QUEUE_ADMISSION_FAILED_CODE = 'queue_admission_failed'
export const WRITE_CONTEXT_STALE_CODE = 'write_context_stale'
/** Backstop against unbounded per-thread queue growth. */
export const MAX_QUEUED_TURNS_PER_THREAD = 50

function queuedTurns(thread: ThreadRecord): Turn[] {
  return thread.turns.filter((turn) => turn.status === 'queued')
}

function assertQueueCapacity(thread: ThreadRecord, threadId: string): void {
  if (queuedTurns(thread).length >= MAX_QUEUED_TURNS_PER_THREAD) {
    throw new TurnConflictError(
      `queued turn limit reached (${MAX_QUEUED_TURNS_PER_THREAD}) for thread ${threadId}`
    )
  }
}

function userItemId(turnId: string): string {
  return `item_${turnId}_user`
}

export function queuedResponse(thread: ThreadRecord, turn: Turn): StartTurnResponse {
  const position = queuedTurns(thread).findIndex((candidate) => candidate.id === turn.id) + 1
  return {
    threadId: thread.id,
    turnId: turn.id,
    userMessageItemId: userItemId(turn.id),
    status: 'queued',
    queuedPosition: Math.max(1, position),
    ...(turn.scheduledFor ? { scheduledFor: turn.scheduledFor } : {}),
    threadAgentSurface: resolveThreadAgentSurface(thread),
    ...(turn.agentSurface ? { agentSurface: turn.agentSurface } : {}),
    ...(turn.designProfile ? { designProfile: turn.designProfile } : {}),
    ...(turn.designDocumentTarget ? { designDocumentTarget: turn.designDocumentTarget } : {})
  }
}

/** Keep executed turns strictly ahead of any still-queued turns on the thread timeline. */
function placePromotedTurnBeforeQueued(turns: readonly Turn[], turnId: string, promoted: Turn): Turn[] {
  const without = turns.filter((turn) => turn.id !== turnId)
  const firstQueued = without.findIndex((turn) => turn.status === 'queued')
  return firstQueued < 0
    ? [...without, promoted]
    : [...without.slice(0, firstQueued), promoted, ...without.slice(firstQueued)]
}

/**
 * Per-thread durable turn queue. Queued turns are ordinary turn records with
 * status `queued`; they hold no execution lease and no global admission slot
 * until `startNextQueuedTurn` promotes the oldest one to running.
 */
export const turnServiceQueueOperations = {
  /**
   * Serialize a shared-data queue mutation across Runtime processes (Manager
   * lease when available, process-local resource queue otherwise) and across
   * this process's ThreadStore writers. Lock order is mutex -> mutation and
   * matches enqueue/promote/prune so no writer can read a stale queue snapshot.
   */
  async withQueueDataMutation<T>(this: TurnService, threadId: string, operation: () => Promise<T>): Promise<T> {
    return withManagerDataMutex(`thread:${threadId}`, () =>
      this['withThreadMutation'](threadId, operation))
  },

  /**
   * Durable queue-record write. Prefers the atomic `upsertIfRevision` port and
   * falls back to plain `upsert` for stores that do not implement it. Callers
   * must re-read the record and re-check their precondition on `applied: false`.
   */
  async commitThreadRecordCAS(
    this: TurnService,
    next: ThreadRecord,
    expectedRevision: number
  ): Promise<{ applied: boolean }> {
    const conditionalWrite = this['deps'].threadStore.upsertIfRevision
    if (!conditionalWrite) {
      await this['deps'].threadStore.upsert(next)
      return { applied: true }
    }
    const result = await conditionalWrite.call(this['deps'].threadStore, next, expectedRevision)
    return { applied: result.applied }
  },

  /**
   * Shared queue-write core. MUST run inside the caller's `withThreadMutation`
   * so the busy decision and the durable queue commit are one atomic section;
   * otherwise a turn settling in between makes the follow-up fail instead of
   * queueing. Performs Phase 1 of the two-phase admission (pending record +
   * session user item); the caller completes the commit phase.
   */
  async persistQueuedTurnRecord(this: TurnService, thread: ThreadRecord, input: {
    threadId: string
    request: StartTurnRequest
  }, allocatedTurnId?: string, aliases?: AttachmentAliases, nativeFollowUp?: NativeFollowUpAdmission): Promise<{ turnId: string; userItem: TurnItem }> {
    assertQueueCapacity(thread, input.threadId)
    const turnId = allocatedTurnId ?? this['deps'].ids.next('turn')
    const designAdmission = resolveDesignTurnAdmission({
      thread,
      request: input.request,
      turnId
    })
    const turnHarnessId = resolveSupportedAdmissionHarness({
      request: input.request, thread, effectiveSurface: designAdmission.effectiveSurface,
      providerKinds: this['deps'].providerKinds?.(), harnessCatalog: this['deps'].harnessCatalog
    })
    const composerContexts = ComposerContextAttachmentSchema.array().parse(
      input.request.composerContexts ?? []
    )
    const reviewRequests = await resolveTurnReviewRequests(
      thread, composerContexts, this['deps'].resolveReviewRequests
    )
    const attachmentAliases = validateAttachmentAliases(aliases, input.request.attachmentIds ?? [])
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
    let turnModel = firstNonBlank(
      input.request.model,
      thread.model,
      this['deps'].defaultModel,
      this['deps'].model?.model
    )
    const requestedProviderId = firstNonBlank(input.request.providerId)
    const threadProviderId = firstNonBlank(thread.providerId)
    const turnProviderId = requestedProviderId ?? threadProviderId ?? 'default'
    const turnCredentialMode =
      input.request.credentialMode ??
      (turnHarnessId === thread.executionConfig?.route.harnessId
        ? thread.executionConfig.route.credentialMode : undefined) ??
      defaultCredentialMode(turnHarnessId, this['deps'].harnessCatalog?.get(turnHarnessId))
    const turnAccountId = firstNonBlank(input.request.accountId) ?? (
      !requestedProviderId || requestedProviderId === threadProviderId
        ? firstNonBlank(thread.accountId)
        : undefined
    )
    const gatewayBinding = input.request.gatewayBinding ?? (!input.request.providerId?.trim() && turnCredentialMode === 'kun-gateway' && turnHarnessId === thread.executionConfig?.route.harnessId
              ? thread.executionConfig.route.gatewayBinding : undefined)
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
      clientRequestFingerprint: fingerprintStartTurnRequest(input.request),
      admissionPending: true,
      prompt: input.request.prompt,
      paperContext: input.request.paperContext,
      messageSource: input.request.messageSource,
      subagentResume: input.request.subagentResume,
      interruptedResume: input.request.interruptedResume,
      model: turnModel,
      providerId: turnProviderId,
      harnessId: turnHarnessId,
      collaborationEnabled: thread.collaboration?.enabled ?? thread.workspaceMode === 'ade',
      credentialMode: turnCredentialMode,
      harnessAgentId: input.request.harnessAgentId,
      harnessSettings: input.request.harnessSettings,
            gatewayBinding,
      accountId: turnAccountId,
      reasoningEffort: input.request.reasoningEffort,
      serviceTier: input.request.serviceTier,
      clientSurface: input.request.clientSurface,
      approvalPolicy: input.request.approvalPolicy ?? thread.approvalPolicy,
      sandboxMode: input.request.sandboxMode ?? thread.sandboxMode,
      approvalReviewer: input.request.approvalReviewer ?? thread.approvalReviewer,
      attachmentIds,
      attachmentAliases,
      composerContexts,
      guiPlan: input.request.guiPlan,
      guiDesignCanvas: input.request.guiDesignCanvas,
      guiExcalidrawCanvas: input.request.guiExcalidrawCanvas,
      guiDesignMode: input.request.guiDesignMode,
      agentSurface: designAdmission.effectiveSurface,
      designProfile: designAdmission.effectiveProfile,
      designDocumentTarget: designAdmission.effectiveDocumentTarget,
      writeContext: input.request.writeContext,
      persona: input.request.persona,
      guiDesignArtifact: input.request.guiDesignArtifact,
      mode: input.request.mode ?? thread.mode,
      orchestration: input.request.orchestration,
      disableUserInput: input.request.disableUserInput,
      imContext: input.request.imContext,
      planBuild: input.request.planBuild,
      workspaceCheckpointId: input.request.workspaceCheckpointId,
      workspaceCheckpointRequestId: input.request.workspaceCheckpointRequestId,
      scheduledFor: input.request.scheduledFor,
      scheduleTimeZone: input.request.scheduleTimeZone,
      scheduleMissedPolicy: input.request.scheduleMissedPolicy
    })
    const userItem = makeUserItem({
      id: userItemId(turnId),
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
    const now = this['deps'].nowIso()
    const queuedTurn = appendTurnItem(turn, userItem)
    // Phase 1: persist the queued turn as a pending admission. Its user
    // item has not crossed the durable commit boundary yet. Use a revision
    // CAS so a non-mutex writer (or a racing Runtime) cannot be silently
    // overwritten; on conflict, re-read and re-check the queue limit.
    let current = thread
    for (let attempt = 0; attempt < 3; attempt += 1) {
      assertQueueCapacity(current, input.threadId)
      const stopped = latestExecutedTurn(current)
      const stoppedRecoverably = stopped?.status === 'aborted' || (stopped?.status === 'failed' &&
        ['orphaned_after_restart', 'owner_lease_expired'].includes(stopped.terminalCode ?? ''))
      const freshAfterStop = queuedTurns(current).length === 0 && Boolean(stopped && stoppedRecoverably)
      const nextTurns = [...current.turns, { ...queuedTurn,
        ...(freshAfterStop && stopped ? { queueResumeSourceTurnId: stopped.id } : {}) }]
      const next: ThreadRecord = {
        ...touchThread(current, now),
        status: threadStatusForRecord({ ...current, turns: nextTurns }),
        turns: nextTurns,
        updatedAt: now
      }
      const prepared = nativeFollowUp ? prepareNativeFollowUpRequest({ current, next, request: input.request,
        admission: nativeFollowUp, turnId, userMessageItemId: userItem.id,
        requestFingerprint: fingerprintStartTurnRequest(input.request) }) : next
      const committed = await this['commitThreadRecordCAS'](prepared, current.revision ?? 0)
      if (committed.applied) {
        // Phase 2: persist the session user item, the commit boundary.
        await this['deps'].sessionStore.appendItem(input.threadId, userItem)
        return { turnId, userItem }
      }
      const latest = await this['deps'].threadStore.get(input.threadId)
      if (!latest) throw new Error(`thread not found: ${input.threadId}`)
      current = latest
    }
    throw new TurnConflictError(
      `thread changed while the queued turn was being committed for ${input.threadId}`
    )
  },

  /**
   * Complete the two-phase queued admission after `persistQueuedTurnRecord`
   * committed its durable record: mark the admission completed, record the
   * turn_queued/item_created events, and fire the dispatcher hook. Runs the
   * same rollback as a failed enqueueTurn on error.
   */
  async completeQueuedTurnAdmission(this: TurnService, input: {
    threadId: string
    request: StartTurnRequest
    attemptedTurnId: string
    userItem: TurnItem
  }): Promise<StartTurnResponse> {
    const committedThread = await this['markTurnAdmissionCompleted'](input.threadId, input.attemptedTurnId, {})
    const committed = committedThread.turns.find((candidate) => candidate.id === input.attemptedTurnId)
    if (!committed) throw new Error(`queued turn not found after commit: ${input.attemptedTurnId}`)
    await this['deps'].events.record({
      kind: 'turn_queued',
      threadId: input.threadId,
      turnId: input.attemptedTurnId,
      text: input.request.prompt,
      ...(input.request.displayText ? { displayText: input.request.displayText } : {}),
      ...(committed.scheduledFor ? { scheduledFor: committed.scheduledFor } : {}),
      ...(committed.scheduleTimeZone ? { scheduleTimeZone: committed.scheduleTimeZone } : {}),
      ...(committed.scheduleMissedPolicy ? { scheduleMissedPolicy: committed.scheduleMissedPolicy } : {}),
      ...(committed.model ? { model: committed.model } : {}),
      ...(committed.providerId ? { providerId: committed.providerId } : {}),
      ...(committed.accountId ? { accountId: committed.accountId } : {}),
      ...(committed.mode ? { mode: committed.mode } : {}),
      threadAgentSurface: resolveThreadAgentSurface(committedThread),
      ...(committed.agentSurface ? { agentSurface: committed.agentSurface } : {})
    }).catch(() => undefined)
    // The user item is durable but not executable yet. Publishing it here
    // makes renderer consumers mistake queue admission for a running turn.
    return queuedResponse(committedThread, committed)
  },

  /**
   * Persist a start request as a queued turn. Used when the thread already
   * has an active turn and the caller passed `enqueueIfBusy`. The durable
   * record freezes the model/provider/profile snapshot at enqueue time, and
   * its user item is appended to the session so the queued message is
   * visible to every client immediately.
   */
  async enqueueTurn(this: TurnService, input: {
    threadId: string
    request: StartTurnRequest
  }, options: { attachmentAliases?: AttachmentAliases; nativeFollowUp?: NativeFollowUpAdmission } = {}): Promise<StartTurnResponse> {
    const finishAdmission = this['beginExecutionAdmission']()
    try {
      if (this['deps'].migrationMaintenance?.isLocked()) {
        throw new TurnConflictError('runtime migration maintenance is in progress')
      }
      const enqueue = () => enqueueTurnDurably(this, input, options.attachmentAliases, options.nativeFollowUp)
      const response = this['deps'].withWorkspaceAdmission
        ? await this['deps'].withWorkspaceAdmission(input.threadId, enqueue)
        : await enqueue()
      this['notifyTurnQueued'](input.threadId)
      return response
    } finally {
      finishAdmission()
    }
  },

  /**
   * Promote the oldest queued turn to running. Returns the promoted turn id,
   * or null when no queued turn can start right now (no queue, another turn
   * still running, capacity exhausted, or execution owned elsewhere). A
   * queued turn whose durable admission snapshot can no longer be applied
   * (surface/profile lock moved on) is failed in place and the next queued
   * candidate is tried instead.
   */
  async startNextQueuedTurn(this: TurnService, threadIdOrInput: string | {
    threadId: string
  }): Promise<{ turnId: string } | null> {
    const input = typeof threadIdOrInput === 'string' ? { threadId: threadIdOrInput } : threadIdOrInput
    if (typeof threadIdOrInput !== 'object' || !(PRIVATE_QUEUE_LOCKED in threadIdOrInput)) {
      const promote = () => withPrivateQueueAdmission(this['deps'].threadStore, input.threadId, () =>
        this.startNextQueuedTurn(Object.assign({ threadId: input.threadId }, { [PRIVATE_QUEUE_LOCKED]: true })))
      return this['deps'].withWorkspaceAdmission
        ? this['deps'].withWorkspaceAdmission(input.threadId, promote)
        : promote()
    }
    const finishAdmission = this['beginExecutionAdmission']()
    try {
      await reconcilePendingQueueAdmissions(this, input.threadId)
      await this.reconcileQueuedEdits(input.threadId)
      return await this['withQueueDataMutation'](input.threadId, async () => {
        const failCandidateInPlace = async (
          thread: ThreadRecord,
          candidate: Turn,
          message: string,
          code: string = QUEUE_ADMISSION_FAILED_CODE
        ): Promise<void> => {
          const now = this['deps'].nowIso()
          const failedTurn = finishTurn(candidate, 'failed', now)
          const turns = thread.turns.map((turn) =>
            turn.id === candidate.id
              ? {
                  ...this['finalizeOpenItems'](failedTurn, 'failed'),
                  error: message,
                  terminalCode: code
                }
              : turn
          )
          await this['deps'].threadStore.upsert({
            ...touchThread(thread, now),
            turns,
            status: threadStatusAfterTurnTransition(thread.status, turns, thread),
            updatedAt: now
          })
          await this['deps'].events.record({
            kind: 'turn_failed',
            threadId: input.threadId,
            turnId: candidate.id,
            message,
            code,
            severity: 'warning'
          }).catch(() => undefined)
        }
        while (true) {
          if (this['deps'].lifecycleFence?.isClosing(input.threadId)) return null
          let thread = await this['deps'].threadStore.get(input.threadId)
          if (!thread || thread.status === 'archived') return null
          const nowIso = this['deps'].nowIso()
          const nowMs = Date.parse(nowIso)
          const newlyMissed = findNewlyMissedScheduledTurns(thread.turns, nowMs)
          if (newlyMissed.length > 0) {
            const missedIds = new Set(newlyMissed.map((turn) => turn.id))
            const nextTurns = thread.turns.map((turn) =>
              missedIds.has(turn.id) ? { ...turn, scheduleMissedAt: nowIso } : turn
            )
            const missedRecord: ThreadRecord = {
              ...touchThread(thread, nowIso),
              turns: nextTurns,
              status: threadStatusAfterTurnTransition(thread.status, nextTurns, thread),
              updatedAt: nowIso
            }
            const missedCommitted = await this['commitThreadRecordCAS'](missedRecord, thread.revision ?? 0)
            if (!missedCommitted.applied) continue
            for (const missed of newlyMissed) {
              await this['deps'].events.record({
                kind: 'turn_schedule_missed',
                threadId: input.threadId,
                turnId: missed.id,
                ...(missed.scheduledFor ? { scheduledFor: missed.scheduledFor } : {}),
                ...(missed.scheduleTimeZone ? { scheduleTimeZone: missed.scheduleTimeZone } : {}),
                ...(missed.scheduleMissedPolicy ? { scheduleMissedPolicy: missed.scheduleMissedPolicy } : {}),
                scheduleMissedAt: nowIso
              }).catch(() => undefined)
            }
            thread = missedRecord
          }
          if (thread.turns.some((turn) => turn.status === 'running')) return null
          if (await this['deps'].executionLeases?.owner(input.threadId)) return null
          const candidate = pickNextEligibleQueuedTurn(thread, nowMs, isQueueExecutionBlocked(thread))
          if (!candidate || thread.remoteRewind?.phase === 'pending' ||
            !await privateQueuedTurnAllowed(this['deps'].threadStore, thread, candidate)) return null
          // A new admission may have arrived between the two mutex scopes.
          // Leave it to the next pass; never promote an uncommitted row.
          if (candidate.admissionPending || candidate.queueEdit?.pending) return null
          const requestSnapshot: StartTurnRequest = {
            prompt: candidate.prompt,
            paperContext: candidate.paperContext,
            orchestration: candidate.orchestration ?? 'direct',
            attachmentIds: candidate.attachmentIds ?? [],
            composerContexts: candidate.composerContexts ?? [],
            fileReferences: [],
            ...(candidate.agentSurface ? { agentSurface: candidate.agentSurface } : {}),
            ...(candidate.designProfile ? { designProfile: submittedDesignTaskProfile(candidate.designProfile) } : {}),
            ...(candidate.designDocumentTarget
              ? { designDocumentTarget: candidate.designDocumentTarget }
              : {}),
            ...(candidate.writeContext ? { writeContext: candidate.writeContext } : {})
          }
          let designAdmission
          try {
            designAdmission = resolveDesignTurnAdmission({
              thread,
              request: requestSnapshot,
              turnId: candidate.id
            })
          } catch (error) {
            if (
              error instanceof TaskSurfaceLockedError ||
              error instanceof DesignProfileLockedError
            ) {
              await failCandidateInPlace(thread, candidate, error.message)
              continue
            }
            throw error
          }
          if (candidate.writeContext && this['deps'].writeDocumentGuard) {
            const staleReason = await this['deps'].writeDocumentGuard(candidate.writeContext)
            if (staleReason) {
              await failCandidateInPlace(thread, candidate, staleReason, WRITE_CONTEXT_STALE_CODE)
              continue
            }
          }
          if (!this['tryAdmitTurn'](candidate.id, input.threadId)) {
            return null
          }
          try {
            if (this['deps'].executionLeases) {
              const lease = await runWithoutTurnMutationFence(() =>
                this['deps'].executionLeases!.acquire(input.threadId, candidate.id)
              )
              this['leasedTurns'].set(candidate.id, lease)
            }
            const promotedResult = await this.withTurnMutationFence(input.threadId, candidate.id, async () => {
              const now = this['deps'].nowIso()
              const graphPlanningLifecycle = candidate.orchestration === 'graph'
                ? await initializeGraphPlanning(this['deps'], {
                    threadId: input.threadId,
                    sourceTurnId: candidate.id,
                    goal: candidate.prompt,
                    workspace: thread.workspace
                  }, candidate.graphPlanningLifecycle)
                : undefined
              const promotedTurn = candidate.admissionPending
                ? (() => {
                    const { admissionPending: _pending, ...committed } = startTurnRecord(candidate, now)
                    return { ...committed, admissionCompletedAt: now }
                  })()
                : startTurnRecord(candidate, now)
              const history = executableHistory(await this['deps'].sessionStore.loadItems(input.threadId), thread)
              const { scheduleMissedAt: _clearedMissedAt, ...promotedWithoutMissed } = promotedTurn
              const startedTurn = {
                ...promotedWithoutMissed,
                ...(graphPlanningLifecycle ? { graphPlanningLifecycle } : {}),
                queueExecutionAnchorItemId: history.at(-1)?.id
              }
              const next: ThreadRecord = {
                ...touchThread(thread, now),
                ...(designAdmission.locksSurface && designAdmission.effectiveSurface
                  ? { agentSurface: designAdmission.effectiveSurface }
                  : {}),
                ...(designAdmission.locksProfile && designAdmission.effectiveProfile
                  ? { designProfile: designAdmission.effectiveProfile }
                  : {}),
                status: 'running',
                turns: placePromotedTurnBeforeQueued(thread.turns, candidate.id, startedTurn),
                updatedAt: now
              }
              const committed = await commitQueuedTurnPromotion(this, thread, candidate, next)
              if (!committed.applied) {
                // Another writer changed the record after we read it (e.g. a
                // cross-Runtime cancel/move). Roll back the admission/lease we
                // just took and re-read from the top before deciding again.
                this['clearRuntimeTurnState'](input.threadId, candidate.id, {
                  abort: true,
                  releaseLease: true
                })
                return null
              }
              await this['deps'].events.record({
                kind: 'turn_started',
                threadId: input.threadId,
                turnId: candidate.id,
                ...(startedTurn.model ? { model: startedTurn.model } : {}),
                ...(startedTurn.providerId ? { providerId: startedTurn.providerId } : {}),
                ...(startedTurn.accountId ? { accountId: startedTurn.accountId } : {}),
                ...(startedTurn.mode ? { mode: startedTurn.mode } : {}),
                threadAgentSurface: resolveThreadAgentSurface(next),
                ...(startedTurn.agentSurface ? { agentSurface: startedTurn.agentSurface } : {}),
                ...(startedTurn.designProfile ? { designProfile: startedTurn.designProfile } : {}),
                ...(startedTurn.designDocumentTarget
                  ? { designDocumentTarget: startedTurn.designDocumentTarget }
                  : {})
              }).catch(() => undefined)
              const userItem = startedTurn.items.find((item) => item.kind === 'user_message')
              if (userItem) {
                await this['deps'].events.record({
                  kind: 'item_created', threadId: input.threadId, turnId: candidate.id,
                  itemId: userItem.id, item: userItem, turnStartedAt: startedTurn.startedAt
                }).catch(() => undefined)
              }
              return { turnId: candidate.id }
            })
            if (!promotedResult) continue
            return promotedResult
          } catch (error) {
            this['clearRuntimeTurnState'](input.threadId, candidate.id, {
              abort: true,
              releaseLease: true
            })
            throw error
          }
        }
      })
    } finally {
      finishAdmission()
    }
  },

  /**
   * Cancel only a committed queued turn. Retrying a confirmed queue cancellation
   * is idempotent; running turns and unrelated terminal states remain conflicts.
   */
  async cancelQueuedTurn(this: TurnService, input: {
    expectedQueueRevision?: string
    threadId: string
    turnId: string
  }): Promise<{ threadId: string; turnId: string; status: 'aborted' }> {
    return this['withQueueDataMutation'](input.threadId, async () => {
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const thread = await this['deps'].threadStore.get(input.threadId)
        if (!thread) throw new Error(`thread not found: ${input.threadId}`)
        requirePolicyRevision(queueRevision(thread), input.expectedQueueRevision)
        const turn = thread.turns.find((candidate) => candidate.id === input.turnId)
        if (!turn) throw new Error(`turn not found: ${input.turnId}`)
        if (turn.admissionPending) {
          throw new TurnConflictError(`turn admission is still pending: ${input.turnId}`)
        }
        if (turn.status === 'aborted' && turn.terminalCode === QUEUE_CANCELLED_TURN_CODE) {
          return { threadId: input.threadId, turnId: input.turnId, status: 'aborted' }
        }
        if (turn.status !== 'queued') {
          throw new TurnConflictError(`turn is not queued: ${input.turnId}`)
        }
        const now = this['deps'].nowIso()
        const abortedTurn = this['finalizeOpenItems'](finishTurn(turn, 'aborted', now), 'aborted')
        const turns = thread.turns.map((candidate) =>
          candidate.id === input.turnId
            ? { ...abortedTurn, terminalCode: QUEUE_CANCELLED_TURN_CODE }
            : candidate
        )
        const hasRemainingQueued = turns.some((candidate) => candidate.status === 'queued')
        const nextQueueControl = !hasRemainingQueued && thread.queueControl?.reason === 'restart_recovery'
          ? undefined
          : thread.queueControl
        const next: ThreadRecord = {
          ...touchThread(thread, now),
          turns,
          queueControl: nextQueueControl,
          status: threadStatusAfterTurnTransition(thread.status, turns, {
            ...thread,
            queueControl: nextQueueControl
          }),
          updatedAt: now
        }
        const committed = await this['commitThreadRecordCAS'](next, thread.revision ?? 0)
        if (committed.applied) {
          await this['deps'].events.record({
            kind: 'turn_aborted',
            threadId: input.threadId,
            turnId: input.turnId,
            code: QUEUE_CANCELLED_TURN_CODE
          }).catch(() => undefined)
          return { threadId: input.threadId, turnId: input.turnId, status: 'aborted' }
        }
      }
      throw new TurnConflictError(
        `thread changed while the queued turn was being cancelled for ${input.threadId}`
      )
    })
  },

  /**
   * Reorder a queued turn relative to a queued sibling. Only queued turns
   * may move; terminal/running records keep their history order. Requires
   * exactly one of `beforeTurnId`/`afterTurnId`, and that target must not be
   * the moving turn itself (self-reference would otherwise reorder the turn
   * into an unintended position).
   */
  async moveQueuedTurn(this: TurnService, input: {
    threadId: string
    turnId: string
    beforeTurnId?: string
    afterTurnId?: string
  }): Promise<{ threadId: string; turnId: string; queuedPosition: number }> {
    if (Boolean(input.beforeTurnId) === Boolean(input.afterTurnId)) {
      throw new Error('exactly one of beforeTurnId or afterTurnId is required')
    }
    const targetId = input.beforeTurnId ?? input.afterTurnId!
    if (targetId === input.turnId) {
      throw new TurnConflictError(`queue position target cannot be the moving turn: ${input.turnId}`)
    }
    return this['withQueueDataMutation'](input.threadId, async () => {
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const thread = await this['deps'].threadStore.get(input.threadId)
        if (!thread) throw new Error(`thread not found: ${input.threadId}`)
        const moving = thread.turns.find((candidate) => candidate.id === input.turnId)
        if (!moving) throw new Error(`turn not found: ${input.turnId}`)
        if (moving.status !== 'queued') {
          throw new TurnConflictError(`turn is not queued: ${input.turnId}`)
        }
        const target = thread.turns.find((candidate) => candidate.id === targetId)
        if (!target) throw new Error(`turn not found: ${targetId}`)
        if (target.status !== 'queued') {
          throw new TurnConflictError(`queue position target is not queued: ${targetId}`)
        }
        if (isScheduledQueuedTurn(moving) || isScheduledQueuedTurn(target)) {
          throw new TurnConflictError('scheduled turns are ordered by scheduledFor and cannot be manually reordered')
        }
        const remaining = thread.turns.filter((candidate) => candidate.id !== moving.id)
        const targetIndex = remaining.findIndex((candidate) => candidate.id === target.id)
        if (targetIndex < 0) {
          throw new Error(`queue position target missing after filter: ${targetId}`)
        }
        const insertionIndex = input.beforeTurnId ? targetIndex : targetIndex + 1
        const turns = [
          ...remaining.slice(0, insertionIndex),
          moving,
          ...remaining.slice(insertionIndex)
        ]
        const queuedPosition =
          turns.filter((turn) => turn.status === 'queued')
            .findIndex((turn) => turn.id === moving.id) + 1
        if (turns.every((turn, index) => turn === thread.turns[index])) {
          return { threadId: input.threadId, turnId: moving.id, queuedPosition }
        }
        const now = this['deps'].nowIso()
        const next: ThreadRecord = {
          ...touchThread(thread, now),
          turns,
          updatedAt: now
        }
        const committed = await this['commitThreadRecordCAS'](next, thread.revision ?? 0)
        if (committed.applied) {
          return { threadId: input.threadId, turnId: moving.id, queuedPosition }
        }
      }
      throw new TurnConflictError(
        `thread changed while the queue reorder was being committed for ${input.threadId}`
      )
    })
  },

  /**
   * Reschedule a durable queued turn or promote it immediately (`sendNow: true`).
   */
  async updateQueuedTurnSchedule(this: TurnService, input: {
    threadId: string
    turnId: string
    sendNow?: boolean
    scheduledFor?: string
    scheduleTimeZone?: string
    scheduleMissedPolicy?: ScheduleMissedPolicy
  }): Promise<{
    threadId: string
    turnId: string
    status: Turn['status']
    scheduledFor?: string
    scheduleTimeZone?: string
    scheduleMissedPolicy?: ScheduleMissedPolicy
  }> {
    if (Boolean(input.sendNow) === Boolean(input.scheduledFor)) {
      throw new TurnConflictError('either sendNow=true or scheduledFor is required')
    }
    const result = await this['withQueueDataMutation'](input.threadId, async () => {
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const thread = await this['deps'].threadStore.get(input.threadId)
        if (!thread) throw new Error(`thread not found: ${input.threadId}`)
        if (thread.status === 'archived') throw new TurnConflictError(`thread is archived: ${input.threadId}`)
        const turn = thread.turns.find((candidate) => candidate.id === input.turnId)
        if (!turn) throw new Error(`turn not found: ${input.turnId}`)
        if (turn.admissionPending) {
          throw new TurnConflictError(`turn admission is still pending: ${input.turnId}`)
        }
        if (turn.status !== 'queued') {
          throw new TurnConflictError(`turn is not queued: ${input.turnId}`)
        }
        const now = this['deps'].nowIso()
        const nowMs = Date.parse(now)
        let nextTurn: Turn
        if (input.sendNow) {
          const {
            scheduledFor: _sf,
            scheduleTimeZone: _stz,
            scheduleMissedPolicy: _smp,
            scheduleMissedAt: _sma,
            ...unscheduled
          } = turn
          nextTurn = unscheduled
        } else {
          const validated = validateScheduledForInput(input.scheduledFor!, nowMs)
          if (!validated.ok) throw new TurnConflictError(validated.message)
          const { scheduleMissedAt: _sma, ...withoutMissed } = turn
          nextTurn = {
            ...withoutMissed,
            scheduledFor: validated.iso,
            ...(input.scheduleTimeZone?.trim()
              ? { scheduleTimeZone: input.scheduleTimeZone.trim() }
              : turn.scheduleTimeZone
                ? { scheduleTimeZone: turn.scheduleTimeZone }
                : {}),
            ...(input.scheduleMissedPolicy
              ? { scheduleMissedPolicy: input.scheduleMissedPolicy }
              : turn.scheduleMissedPolicy
                ? { scheduleMissedPolicy: turn.scheduleMissedPolicy }
                : {})
          }
        }
        const turns = thread.turns.map((candidate) =>
          candidate.id === input.turnId ? nextTurn : candidate
        )
        const hasOtherImmediateQueued = thread.turns.some(
          (candidate) =>
            candidate.id !== input.turnId &&
            candidate.status === 'queued' &&
            !isScheduledQueuedTurn(candidate)
        )
        const shouldClearStopBarrier =
          Boolean(input.sendNow) &&
          thread.queueControl?.reason !== 'restart_recovery' &&
          !hasOtherImmediateQueued &&
          isQueueExecutionBlocked(thread)
        const latestExecuted = shouldClearStopBarrier ? latestExecutedTurn(thread) : undefined
        const nextQueueControl = shouldClearStopBarrier ? undefined : thread.queueControl
        const nextQueueResumeSourceTurnId = shouldClearStopBarrier
          ? (latestExecuted?.id ?? thread.queueResumeSourceTurnId)
          : thread.queueResumeSourceTurnId
        const next: ThreadRecord = {
          ...touchThread(thread, now),
          turns,
          queueControl: nextQueueControl,
          ...(nextQueueResumeSourceTurnId
            ? { queueResumeSourceTurnId: nextQueueResumeSourceTurnId }
            : {}),
          status: threadStatusAfterTurnTransition(thread.status, turns, {
            queueControl: nextQueueControl,
            queueResumeSourceTurnId: nextQueueResumeSourceTurnId
          }),
          updatedAt: now
        }
        const committed = await this['commitThreadRecordCAS'](next, thread.revision ?? 0)
        if (committed.applied) {
          await this['deps'].events.record({
            kind: 'turn_schedule_updated',
            threadId: input.threadId,
            turnId: input.turnId,
            ...(nextTurn.scheduledFor ? { scheduledFor: nextTurn.scheduledFor } : {}),
            ...(nextTurn.scheduleTimeZone ? { scheduleTimeZone: nextTurn.scheduleTimeZone } : {}),
            ...(nextTurn.scheduleMissedPolicy ? { scheduleMissedPolicy: nextTurn.scheduleMissedPolicy } : {})
          }).catch(() => undefined)
          return {
            threadId: input.threadId,
            turnId: input.turnId,
            status: nextTurn.status,
            ...(nextTurn.scheduledFor ? { scheduledFor: nextTurn.scheduledFor } : {}),
            ...(nextTurn.scheduleTimeZone ? { scheduleTimeZone: nextTurn.scheduleTimeZone } : {}),
            ...(nextTurn.scheduleMissedPolicy ? { scheduleMissedPolicy: nextTurn.scheduleMissedPolicy } : {})
          }
        }
      }
      throw new TurnConflictError(
        `thread changed while updating turn schedule for ${input.threadId}`
      )
    })
    this['notifyTurnQueued'](input.threadId)
    return result
  }
}
