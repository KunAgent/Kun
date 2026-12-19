import type { TurnItem, AssistantTextTurnItem } from '../contracts/items.js'
import type { RuntimeEvent } from '../contracts/events.js'
import { backfillDispatchTiming } from './dispatch-turn-timing.js'
import { workerResultSummary, clipWorkerResult } from './worker-result-summary.js'
import type {
  DispatchRecord,
  QualityCheck,
  TurnRunOutcome,
  WorkerNotice,
  WorkerRecord
} from '../contracts/ade.js'
import { noteAdeWorkspaceClosure, verifiedResearchDelivery } from './workspace-reclaim.js'
import { withAdeTeamMutex } from './ade-file.js'
import { syncResearchArtifact } from './research-artifact-sync.js'
import type { ManagerRuntimeDeps } from './manager-runtime.js'
import { reconcileRaces } from './race.js'
import type { TeamControls } from './team-controls.js'
import type { QualityVerdicts } from './quality-verdict.js'
import { refreshWorkerReviewActivity } from './worker-review-activity.js'
import { captureReviewRevision } from '../workspace-tasks/review-revision.js'
import { settleStrandedWorkerDispatches } from './worker-stranded-dispatch.js'
import { findTurnFailureCause, type SessionEventSource } from '../adapters/session-event-query.js'

const CHILD_TERMINAL_EVENTS: ReadonlySet<RuntimeEvent['kind']> = new Set([
  'turn_completed',
  'turn_failed',
  'turn_aborted'
])

/**
 * ADE worker lifecycle events (ephemeral release; startup
 * reconciliati). Extracted from ManagerRuntime; every method here runs
 * detached from the calling turn — event handling is fire-and-forget so the
 * runtime event pipeline is never held by workspace captures or store writes.
 */
export class ManagerWorkerLifecycle {
  constructor(
    private readonly deps: ManagerRuntimeDeps,
    private readonly teamControls: Pick<TeamControls, 'takeOverWorker' | 'notifyBudgetCheck'>,
    private readonly verdicts: Pick<QualityVerdicts, 'mergeReviewerFindings'>
  ) {}

  /**
   * Runtime-event observer hook. Wired onto the RuntimeEventRecorder's observer list; every
   * branch is fire-and-forget so the event pipeline is never held by
   * workspace captures or store writes.
   */
  handleRuntimeEvent(event: RuntimeEvent): void {
    if (event.child) {
      if (event.child.childLauncher === 'manager-worker' && CHILD_TERMINAL_EVENTS.has(event.kind)) {
        void this.handleWorkerChildSettled(event.child.parentThreadId, event.child.childId).catch((error) => {
          console.warn('[kun] ade stranded dispatch settlement failed:', error)
        })
      }
      return
    }
    if (!event.turnId) return
    const turnId = event.turnId
    switch (event.kind) {
      case 'turn_started':
        void this.backfillDispatchTurnId(event.threadId, turnId).catch((error) => {
          console.warn('[kun] ade dispatch turnId backfill failed:', error)
        })
        return
      case 'approval_requested':
        void this.handleWorkerApprovalRequested(event.threadId, event.approvalId, event.summary)
          .catch((error) => {
            console.warn('[kun] ade approval notice failed:', error)
          })
        return
      case 'turn_completed':
      case 'turn_failed':
      case 'turn_aborted':
        void this.handleWorkerTurnTerminal(
          event.threadId,
          turnId,
          event.kind === 'turn_completed'
            ? 'completed'
            : event.kind === 'turn_aborted'
              ? 'aborted'
              : 'failed'
        ).catch((error) => {
          console.warn('[kun] ade worker terminal handling failed:', error)
        })
        return
    }
  }

  /**
   * `turn_started` on a worker thread: the admitted turn's clientRequestId
   * is the dispatchId — backfill `turnId` on the accepted dispatch.
   * A turn without a dispatch is a user message: implicit take-over.
   */
  private async backfillDispatchTurnId(workerThreadId: string, turnId: string): Promise<void> {
    const thread = await (
      this.deps.threads.getMetadata?.(workerThreadId) ?? this.deps.threads.get(workerThreadId)
    ).catch(() => null)
    const unit = thread?.executionUnit
    if (!thread || unit?.kind !== 'worker') return
    const turn = await this.deps.turns.getTurn(workerThreadId, turnId).catch(() => null)
      ?? thread.turns.find((entry) => entry.id === turnId)
    const key = turn?.clientRequestId
    const dispatch = key
      ? await this.deps.dispatches.findByClientRequestId(unit.teamId, key)
      : null
    if (!dispatch) {
      // User typing in a worker thread takes it over; the notice
      // tells the manager and the queue holds until hand-back.
      await this.teamControls.takeOverWorker(workerThreadId)
      return
    }
    if (turn) await backfillDispatchTiming(this.deps.dispatches, unit.teamId, dispatch.dispatchId, turn)
  }

  /**
   * `approval_requested` on a worker thread: the request itself
   * stays user-only, but the manager sees a "waiting for approval" notice so
   * it can tell the user — or answer it via `worker_approve` when
   * `managerMayApprove` is on.
   */
  private async handleWorkerApprovalRequested(
    workerThreadId: string,
    approvalId: string,
    summary?: string
  ): Promise<void> {
    // /: the notice exists so the manager can `worker_approve`
    // — with the gate off the request is user-only and nothing is reported.
    if (this.deps.managerMayApprove?.() !== true) return
    const thread = await this.deps.threads.get(workerThreadId).catch(() => null)
    const unit = thread?.executionUnit
    if (unit?.kind !== 'worker') return
    const team = await this.deps.teams.get(unit.teamId)
    const worker = team?.workers.find((entry) => entry.workerId === workerThreadId)
    if (!team || !worker) return
    await this.deps.notices.enqueue({
      noticeId: `ntc_appr_${approvalId}`,
      teamId: team.teamId,
      workerId: workerThreadId,
      kind: 'worker_approval',
      title: worker.label,
      harnessLabel: this.harnessLabel(worker),
      approvalId,
      ...(summary ? { detail: summary.slice(0, 4_000) } : {}),
      attempts: 0,
      createdAt: this.deps.nowIso()
    }).catch((error) => {
      console.warn(`[kun] ade approval notice enqueue failed for ${workerThreadId}:`, error)
    })
  }

  /**
   * Worker turn terminal hook: resolves the owning dispatch,
   * captures the task-workspace diff, persists outcome + excerpt, enqueues
   * a manager notice, then delivers the worker's next queued dispatch.
   * User-originated worker turns (no dispatch) return silently. Idempotent:
   * only `accepted` rows settle. A replay can fill a missing failed or
   * cancelled capture but never repeats settlement side effects.
   */
  async handleWorkerTurnTerminal(
    workerThreadId: string,
    turnId: string,
    outcome: TurnRunOutcome
  ): Promise<void> {
    if (outcome !== 'completed' && outcome !== 'failed' && outcome !== 'aborted') return
    const thread = await (
      this.deps.threads.getMetadata?.(workerThreadId) ?? this.deps.threads.get(workerThreadId)
    ).catch(() => null)
    const unit = thread?.executionUnit
    if (!thread || unit?.kind !== 'worker') return
    const team = await this.deps.teams.get(unit.teamId)
    const worker = team?.workers.find((entry) => entry.workerId === workerThreadId)
    if (!team || !worker) return
    const turn = await this.deps.turns.getTurn(workerThreadId, turnId).catch(() => null)
      ?? thread.turns.find((entry) => entry.id === turnId)
    let dispatch = await this.deps.dispatches.findByTurn(team.teamId, turnId)
    if (!dispatch && turn?.clientRequestId) {
      dispatch = await this.deps.dispatches.findByClientRequestId(team.teamId, turn.clientRequestId)
    }
    if (!dispatch || dispatch.workerId !== workerThreadId || (dispatch.turnId && dispatch.turnId !== turnId)) return
    if (turn) await backfillDispatchTiming(this.deps.dispatches, team.teamId, dispatch.dispatchId, turn)
    // Cancellation or admission failure can win the race with the turn hook.
    // Never attribute a subsequent turn's worktree to an older dispatch.
    const canRetain = (row: DispatchRecord) =>
      (row.state === 'cancelled' || row.state === 'failed') && !row.capture &&
      (row.turnId === turnId || (!row.turnId && turn?.clientRequestId === row.dispatchId)) &&
      outcome !== 'completed' && !worker.reviewOf && !!worker.taskWorkspaceId
    if (dispatch.state !== 'accepted' && dispatch.state !== 'delivering' && dispatch.state !== 'uncertain') {
      if (!canRetain(dispatch)) return
      const latest = await this.deps.threads.get(workerThreadId).catch(() => null)
      if (latest?.turns.at(-1)?.id !== turnId) return
    }
    // Reviewer workers share the reviewed workspace read-only: a
    // capture here would only re-read the reviewed worker's diff.
    const capture = worker.taskWorkspaceId && !worker.reviewOf && this.deps.taskWorkspaces
      ? await this.deps.taskWorkspaces
          .captureForDispatch(worker.taskWorkspaceId)
          .then((result) => result.stat)
          .catch(() => undefined)
      : undefined
    const workspace = worker.taskWorkspaceId && !worker.reviewOf
      ? this.deps.taskWorkspaces?.get(worker.taskWorkspaceId)
      : undefined
    const withWorkspace = async <T>(operation: () => Promise<T>): Promise<T | undefined> => {
      if (!worker.taskWorkspaceId) return operation()
      if (!workspace) return undefined
      const service = this.deps.taskWorkspaces
      return service?.withReclaimUse
        ? service.withReclaimUse(workspace.workspaceId, operation).catch(() => undefined)
        : operation()
    }
    const revision = workspace
      ? await withWorkspace(() => captureReviewRevision(workspace.workspaceId, workspace.path))
      : undefined
    const resultExcerpt = dispatch.workerReport
      ? undefined
      : await this.lastAssistantExcerpt(workerThreadId, turnId)
    const isResearch = dispatch.taskKind === 'research' || worker.taskKind === 'research'
    const completedDispatch = dispatch
    const currentDispatchId = dispatch.dispatchId
    const researchSync = isResearch && outcome === 'completed'
      ? await withWorkspace(() => withAdeTeamMutex(team.teamId, async () => {
          const currentWorker = await this.deps.teams.worker(team.teamId, worker.workerId)
          if (currentWorker?.control !== 'manager' || await this.intentUserOwned(currentWorker)) return undefined
          return syncResearchArtifact({
            worktreePath: workspace?.path,
            sourceRoot: workspace?.sourceRoot ?? thread.workspace,
            artifactPath: completedDispatch.artifactPath,
            changedFiles: capture ? workspace?.changedFiles ?? [] : [],
            title: completedDispatch.title,
            summary: completedDispatch.workerReport?.summary ?? resultExcerpt
          })
        }).catch((error) => {
          console.warn(`[kun] research artifact sync failed for ${currentDispatchId}:`, error)
          return undefined
        }))
      : undefined
    const researchChecks: QualityCheck[] = []
    if (researchSync) {
      if (researchSync.unexpectedSourceFiles.length > 0) {
        researchChecks.push({
          name: 'research-source-clean',
          status: 'failed',
          source: 'host',
          detail: `Research task modified files outside .kun/research/: ${researchSync.unexpectedSourceFiles.slice(0, 8).join(', ')}`.slice(0, 2_000)
        })
      }
      if (researchSync.error) {
        researchChecks.push({
          name: 'research-artifact-synced',
          status: 'failed',
          source: 'host',
          detail: researchSync.error.slice(0, 2_000)
        })
      } else if (researchSync.synced) {
        researchChecks.push({
          name: 'research-artifact-synced',
          status: 'passed',
          source: 'host',
          detail: researchSync.artifactPath
        })
        if (researchSync.verifiedOid && capture && researchSync.unexpectedSourceFiles.length === 0) {
          researchChecks.push({ name: 'research-artifact-content-synced', status: 'passed', source: 'host',
            detail: `${researchSync.artifactPath}\n${researchSync.verifiedOid}` })
        }
      }
    }
    // A step/time budget stop is otherwise reported only as the last sentence.
    const failureReason = outcome === 'failed' && !dispatch.failureReason
      ? await this.turnFailureCause(workerThreadId, turnId)
      : undefined
    // A turn admitted but terminated before the deliverer marked `accepted`
    // is still completing a dispatch; normalize through 'accepted' first so
    // the terminal transition is legal.
    if (dispatch.state === 'delivering' || dispatch.state === 'uncertain') {
      dispatch = (await this.deps.dispatches.update(team.teamId, dispatch.dispatchId, {
        state: 'accepted',
        turnId
      }, { expect: ['delivering', 'uncertain'] })) ?? dispatch
    }
    let settled = false
    let retained = false
    const updated = await this.deps.dispatches.mutate(team.teamId, dispatch.dispatchId, (current) => {
      if (current.turnId && current.turnId !== turnId) return null
      if (current.state !== 'accepted') {
        if (!canRetain(current) || !capture) return null
        retained = true
        return {
          capture,
          ...(revision && !current.revision ? { revision } : {}),
          ...(resultExcerpt && !current.resultExcerpt && !current.workerReport ? { resultExcerpt } : {})
        }
      }
      settled = true
      const verdict = current.verdict ?? { status: 'pending' as const, checks: [] }
      return {
        state: outcome === 'completed' ? 'completed' : outcome === 'aborted' ? 'cancelled' : 'failed',
        outcome,
        turnId,
        ...(capture ? { capture } : {}),
        ...(revision ? { revision } : {}),
        ...(revision && current.workerReport
          ? { workerReport: { ...current.workerReport, revision } }
          : {}),
        ...(researchSync?.artifactPath ? { artifactPath: researchSync.artifactPath } : {}),
        ...(researchChecks.length ? {
          verdict: { ...verdict, checks: [...verdict.checks, ...researchChecks].slice(-64) }
        } : {}),
        ...(resultExcerpt ? { resultExcerpt } : {}),
        ...(failureReason ? { failureReason: failureReason.slice(0, 4_000) } : {})
      }
    })
    if (!updated || (!settled && !retained)) return
    if (!worker.reviewOf) {
      await refreshWorkerReviewActivity(
        this.deps.dispatches, this.deps.activity, team.teamId, worker.workerId, workspace
      ).catch((error) => {
        console.warn(`[kun] ade worker review projection failed for ${worker.workerId}:`, error)
      })
    }
    if (!settled) return
    // A reviewer's submit_result merges into the reviewed dispatch's
    // verdict.checks (source 'reviewer'); status/decision stay untouched.
    if (worker.reviewOf && updated.workerReport) {
      await this.verdicts.mergeReviewerFindings({
        teamId: team.teamId,
        dispatchId: worker.reviewOf,
        reviewerWorkerId: worker.workerId,
        report: updated.workerReport,
        ...(updated.revision ? { revision: updated.revision } : {})
      }).catch((error) => {
        console.warn(`[kun] ade reviewer merge failed for ${worker.reviewOf}:`, error)
      })
    }
    const settledWorker = await this.deps.teams.worker(team.teamId, worker.workerId)
    const userOwned = !settledWorker || settledWorker.control === 'user' || await this.intentUserOwned(settledWorker)
    if (!userOwned) {
      await this.deps.notices.enqueue(this.noticeForDispatch(updated, worker)).catch((error) => {
        console.warn(`[kun] ade worker notice enqueue failed for ${updated.dispatchId}:`, error)
      })
    }
    // a soft-cap crossing discovered at terminal still reaches the
    // manager once even if no new dispatch is sent afterwards.
    this.teamControls.notifyBudgetCheck(team, this.deps.teamBudget?.check(team))
    // Race contenders resolve their shared race when the last one lands.
    if (this.deps.races) {
      await reconcileRaces(
        {
          races: this.deps.races,
          dispatches: this.deps.dispatches,
          notices: this.deps.notices,
          teams: this.deps.teams,
          language: this.deps.language,
          nowIso: this.deps.nowIso
        },
        team.teamId
      ).catch((error) => {
        console.warn(`[kun] ade race reconcile failed for ${team.teamId}:`, error)
      })
    }
    if (userOwned) return
    const report = verifiedResearchDelivery(updated)
    if (workspace && report) {
      await noteAdeWorkspaceClosure(this.deps.taskWorkspaces, workspace.workspaceId, worker.workerId, report)
    }
    await this.deps.deliverer.tryDeliverNext(team.teamId, worker.workerId).catch((error) => {
      console.warn(`[kun] ade next-dispatch delivery failed for ${worker.workerId}:`, error)
    })
    if (
      worker.lifecycle === 'ephemeral' &&
      (outcome === 'completed' || outcome === 'failed' || outcome === 'aborted')
    ) {
      this.scheduleRelease(team.teamId, worker.workerId)
    }
  }

  /**
   * Worker child settled (child-run event or startup replay): a dispatch
   * whose turn never started is settled from the child record and reported
   * to the manager, then the worker's next queued dispatch is delivered.
   */
  async handleWorkerChildSettled(managerThreadId: string, workerId: string): Promise<boolean> {
    const settlement = await settleStrandedWorkerDispatches(this.deps, managerThreadId, workerId)
    if (!settlement) return false
    const { team, worker } = settlement
    const userOwned = worker.control === 'user' || await this.intentUserOwned(worker)
    if (!userOwned) {
      for (const dispatch of settlement.dispatches) {
        await this.deps.notices.enqueue(this.noticeForDispatch(dispatch, worker)).catch((error) => {
          console.warn(`[kun] ade stranded dispatch notice failed for ${dispatch.dispatchId}:`, error)
        })
      }
      await this.deps.deliverer.tryDeliverNext(team.teamId, worker.workerId).catch((error) => {
        console.warn(`[kun] ade next-dispatch delivery failed for ${worker.workerId}:`, error)
      })
    }
    return true
  }

  private async intentUserOwned(worker: WorkerRecord): Promise<boolean> {
    if (!worker.dispatchIntentId) return false
    const intent = await this.deps.agentDispatchService?.get(worker.dispatchIntentId).catch(() => null)
    return Boolean(intent?.cancellationRequested || intent?.takenOver)
  }

  /**
   * Delayed ephemeral-worker release: the workspace stays for
   * review; the worker stops accepting dispatches and leaves the live roster.
   */
  private scheduleRelease(teamId: string, workerId: string): void {
    const delay = this.deps.ephemeralReleaseDelayMs?.() ?? 30_000
    const timer = setTimeout(() => {
      void this.releaseEphemeral(teamId, workerId).catch((error) => {
        console.warn(`[kun] ade ephemeral worker release failed for ${workerId}:`, error)
      })
    }, delay)
    timer.unref?.()
  }

  private async releaseEphemeral(teamId: string, workerId: string): Promise<void> {
    const worker = await this.deps.teams.worker(teamId, workerId)
    if (!worker || worker.state !== 'active' || worker.control !== 'manager') return
    this.deps.deliverer.abortWorker(workerId)
    await this.deps.teams.updateWorker(teamId, workerId, {
      state: 'released',
      releasedAt: this.deps.nowIso()
    })
    this.deps.activity?.apply(workerId, { residency: 'dormant' }, 'hook')
    await this.deps.notices.enqueue({
      noticeId: `ntc_release_${workerId}`,
      teamId,
      workerId,
      kind: 'worker_released',
      title: worker.label,
      harnessLabel: this.harnessLabel(worker),
      attempts: 0,
      createdAt: this.deps.nowIso()
    }).catch(() => undefined)
  }

  private noticeForDispatch(dispatch: DispatchRecord, worker: WorkerRecord): WorkerNotice {
    const baseDetail = workerResultSummary(dispatch)
    const artifactNote = dispatch.taskKind === 'research' && dispatch.artifactPath && !baseDetail?.includes(dispatch.artifactPath)
      ? `Research report: ${dispatch.artifactPath}`
      : undefined
    const detail = [artifactNote, baseDetail].filter(Boolean).join('\n\n').slice(0, 4_000) || undefined
    return {
      noticeId: `ntc_${dispatch.dispatchId}`,
      teamId: dispatch.teamId,
      workerId: dispatch.workerId,
      kind: dispatch.state === 'completed'
        ? worker.reviewOf ? 'review_completed' : 'dispatch_completed'
        : dispatch.state === 'cancelled'
          ? 'dispatch_cancelled'
          : 'dispatch_failed',
      // For reviewers the actionable ref is the dispatch under review.
      dispatchId: worker.reviewOf ?? dispatch.dispatchId,
      title: dispatch.title,
      harnessLabel: this.harnessLabel(worker),
      ...(detail ? { detail } : {}),
      ...(dispatch.capture
        ? {
            capture: {
              changedFiles: dispatch.capture.changedFiles,
              insertions: dispatch.capture.insertions,
              deletions: dispatch.capture.deletions
            }
          }
        : {}),
      attempts: 0,
      createdAt: this.deps.nowIso()
    }
  }

  private harnessLabel(worker: WorkerRecord): string | undefined {
    const name = this.deps.catalog.get(worker.route.harnessId)?.displayName ?? worker.route.harnessId
    const label = worker.route.model ? `${name} · ${worker.route.model}` : name
    return label.length <= 160 ? label : label.slice(0, 160)
  }

  private async turnFailureCause(workerThreadId: string, turnId: string): Promise<string | undefined> {
    const store = this.deps.sessionStore
    if (!store.loadEventsSince) return undefined
    const cause = await findTurnFailureCause(
      store as SessionEventSource, workerThreadId, turnId
    ).catch(() => null)
    return cause ?? undefined
  }

  /** Opening conclusion of the worker's last assistant message for this turn (<=1500). */
  private async lastAssistantExcerpt(
    workerThreadId: string,
    turnId: string
  ): Promise<string | undefined> {
    const items = await this.deps.sessionStore.loadItems(workerThreadId).catch((): TurnItem[] => [])
    const texts = items
      .filter((item): item is AssistantTextTurnItem =>
        item.kind === 'assistant_text' && item.turnId === turnId)
      .map((item) => item.text)
      .filter((text) => text.trim().length > 0)
    const last = texts.at(-1)
    return last ? clipWorkerResult(last, 1_500) : undefined
  }

  /**
   * Startup reconciliation: re-resolve stuck `delivering`/`uncertain`
   * dispatches against the worker thread's turns, then replay the terminal
   * hook for `accepted` dispatches whose turns ended while the app was off.
   * Accepted dispatches whose turn never started are settled from the worker
   * child record (the restart orphan sweep may already have failed it).
   */
  async reconcileOnStartup(): Promise<void> {
    await this.deps.deliverer.reconcileAll()
    for (const team of await this.deps.teams.list()) {
      const unstarted = new Set<string>()
      for (const dispatch of await this.deps.dispatches.list(team.teamId)) {
        if (dispatch.state !== 'accepted' && (!dispatch.turnId || (dispatch.startedAt && dispatch.finishedAt))) continue
        const thread = await this.deps.threads.get(dispatch.workerId).catch(() => null)
        const turn = (dispatch.turnId
          ? await this.deps.turns.getTurn(dispatch.workerId, dispatch.turnId).catch(() => null)
          : null)
          ?? thread?.turns.find((entry) => entry.clientRequestId === dispatch.dispatchId)
        if (!turn) {
          if (dispatch.state === 'accepted') unstarted.add(dispatch.workerId)
          continue
        }
        await backfillDispatchTiming(this.deps.dispatches, team.teamId, dispatch.dispatchId, turn)
        if (dispatch.state !== 'accepted') continue
        if (turn.status === 'completed' || turn.status === 'failed' || turn.status === 'aborted') {
          await this.handleWorkerTurnTerminal(dispatch.workerId, turn.id, turn.status)
            .catch((error) => {
              console.warn(`[kun] ade terminal replay failed for ${dispatch.dispatchId}:`, error)
            })
        }
      }
      for (const workerId of unstarted) {
        await this.handleWorkerChildSettled(team.managerThreadId, workerId).catch((error) => {
          console.warn(`[kun] ade stranded dispatch replay failed for ${workerId}:`, error)
        })
      }
    }
  }
}
