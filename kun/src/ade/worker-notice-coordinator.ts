import { runWithoutTurnMutationFence } from '../manager/turn-mutation-context.js'
import { createHash } from 'node:crypto'
import type { DispatchRecord, WorkerNotice } from '../contracts/ade.js'
import type { StartTurnResponse } from '../contracts/turns.js'
import type { ThreadStore } from '../ports/thread-store.js'
import type { TurnService } from '../services/turn-service.js'
import type { FileTeamStore } from './team-store.js'
import type { FileWorkerNoticeStore, WorkerNoticeSink } from './worker-notice-store.js'
import { kunToolPermissionModeFromSettings, type KunToolPermissionSettings } from '../contracts/policy.js'
import { intersectDispatchPolicy } from './worker-dispatch-security.js'
import type { FileDispatchStore } from './dispatch-store.js'
import { renderWorkerUpdates } from './notice-render.js'
import { replacedWorkerIds } from './worker-dispatch-ids.js'
import { hasRunningTurn, isQueueExecutionBlocked } from '../domain/queue-execution-state.js'

type RunTurn = (threadId: string, turnId: string) => Promise<unknown>

export const WORKER_NOTICE_MERGE_WINDOW_MS = 3_000
export const WORKER_NOTICE_MAX_HOLD_MS = 60_000
const MAX_RETRY_DELAY_MS = 30_000
/**
 * Facts the manager need not act on (a release 30 s after completion, a user
 * takeover or cancellation). They never start a turn on their own; they ride
 * the next wake-up or the user's next message.
 */
const QUIET_NOTICE_KINDS: ReadonlySet<WorkerNotice['kind']> = new Set([
  'worker_released', 'worker_detached', 'worker_taken_over', 'dispatch_cancelled'
])

/**
 * Completion notices whose dispatch already carries a host-recorded handling
 * credential. The association must be complete: a missing dispatch, a worker
 * or terminal-state mismatch, or an absent credential never counts as handled.
 */
function handledCompletionNoticeIds(
  managerThreadId: string,
  pending: readonly WorkerNotice[],
  reads: ReadonlyMap<string, DispatchRecord | null>
): string[] {
  const handled: string[] = []
  for (const notice of pending) {
    if (notice.kind !== 'dispatch_completed' && notice.kind !== 'dispatch_failed') continue
    if (notice.teamId !== managerThreadId || !notice.dispatchId) continue
    const dispatch = reads.get(notice.dispatchId)
    if (!dispatch?.completionHandledAt) continue
    if (dispatch.teamId !== managerThreadId || dispatch.workerId !== notice.workerId) continue
    const terminal = notice.kind === 'dispatch_completed' ? 'completed' : 'failed'
    if (dispatch.state !== terminal) continue
    handled.push(notice.noticeId)
  }
  return handled
}

/**
 * Manager wake-up coordinator. Wraps the notice store so every
 * enqueue also schedules delivery: notices arriving inside a 3-second merge
 * window collapse into a single worker_update turn keyed by a deterministic
 * batch clientRequestId (same pending set → same key → idempotent replay).
 * A busy manager or an active composer hold backs off exponentially; the
 * store's persisted attempts drive the delay and restart replay.
 */
export class WorkerNoticeCoordinator implements WorkerNoticeSink {
  private readonly mergeTimers = new Map<string, NodeJS.Timeout>()
  private readonly retryTimers = new Map<string, NodeJS.Timeout>()
  private readonly holds = new Map<string, number>()
  /** In-memory busy/hold deferral count; persisted attempts cover errors. */
  private readonly deferrals = new Map<string, number>()
  private readonly deliveries = new Map<string, Promise<void>>()

  constructor(private readonly options: {
    notices: FileWorkerNoticeStore
    teams: Pick<FileTeamStore, 'list'> & Partial<Pick<FileTeamStore, 'get'>>
    threads: Pick<ThreadStore, 'get'>
    dispatches?: Pick<FileDispatchStore, 'get'>
    agentDispatchService?: Pick<import('../delegation/agent-dispatch-service.js').AgentDispatchService, 'get'>
    turns: Pick<TurnService, 'startTurn'> & Partial<Pick<TurnService, 'getTurn'>>
    runTurn: () => RunTurn | null
    nowIso: () => string
    nowMs?: () => number
    /** Manager UI language for the rendered batch (zh* → zh, else en). */
    language?: () => string | undefined
    /** `ade.managerModel` override; falls back to the manager thread route. */
    managerModel?: () => { providerId: string; model: string } | undefined
    mergeWindowMs?: () => number
  }) {}

  async enqueue(notice: WorkerNotice): Promise<WorkerNotice> {
    const stored = await this.options.notices.enqueue(notice)
    if (!QUIET_NOTICE_KINDS.has(stored.kind)) this.scheduleMerge(stored.teamId)
    return stored
  }

  /**
   * Composer hold: the renderer renews while the user is typing so
   * a wake-up never interrupts composition; pending notices ride the user's
   * next message instead. Hold expiry is capped at 60 s.
   */
  holdNotices(managerThreadId: string, holdMs: number): { heldUntil: string } {
    const clamped = Math.min(WORKER_NOTICE_MAX_HOLD_MS, Math.max(1, Math.floor(holdMs)))
    const expiresAt = this.nowMs() + clamped
    this.holds.set(managerThreadId, expiresAt)
    return { heldUntil: new Date(expiresAt).toISOString() }
  }

  holdActive(managerThreadId: string): boolean {
    const expiresAt = this.holds.get(managerThreadId)
    if (expiresAt === undefined) return false
    if (expiresAt > this.nowMs()) return true
    this.holds.delete(managerThreadId)
    return false
  }

  /** Restart replay: every team with unacknowledged notices gets one delivery. */
  async replayPending(): Promise<number> {
    let replayed = 0
    for (const team of await this.options.teams.list()) {
      if (!(await this.options.notices.pending(team.teamId)).length) continue
      replayed += 1
      this.requestDelivery(team.teamId)
    }
    return replayed
  }

  /** Clean per-manager state when the manager thread is deleted. */
  clearManager(managerThreadId: string): void {
    this.clearTimer(this.mergeTimers, managerThreadId)
    this.clearTimer(this.retryTimers, managerThreadId)
    this.holds.delete(managerThreadId)
    this.deferrals.delete(managerThreadId)
  }

  private scheduleMerge(managerThreadId: string): void {
    if (this.mergeTimers.has(managerThreadId)) return
    const delay = Math.max(0, this.options.mergeWindowMs?.() ?? WORKER_NOTICE_MERGE_WINDOW_MS)
    const timer = setTimeout(() => {
      this.mergeTimers.delete(managerThreadId)
      this.requestDelivery(managerThreadId)
    }, delay)
    timer.unref?.()
    this.mergeTimers.set(managerThreadId, timer)
  }

  private scheduleRetry(managerThreadId: string, attempts: number): void {
    if (this.retryTimers.has(managerThreadId)) return
    const delay = Math.min(MAX_RETRY_DELAY_MS, 1_000 * 2 ** Math.min(5, attempts))
    const timer = setTimeout(() => {
      this.retryTimers.delete(managerThreadId)
      this.requestDelivery(managerThreadId)
    }, delay)
    timer.unref?.()
    this.retryTimers.set(managerThreadId, timer)
  }

  /** Serialize deliveries per manager so concurrent triggers share one pass. */
  private requestDelivery(managerThreadId: string): void {
    const queued = runWithoutTurnMutationFence(() => (this.deliveries.get(managerThreadId) ?? Promise.resolve())
      .then(() => this.deliverForManager(managerThreadId))
      .catch((error) => {
        console.warn(`[kun] ade worker-notice delivery failed for ${managerThreadId}:`, error)
      })
      .finally(() => {
        if (this.deliveries.get(managerThreadId) === queued) {
          this.deliveries.delete(managerThreadId)
        }
      }))
    this.deliveries.set(managerThreadId, queued)
  }

  async deliverForManager(managerThreadId: string): Promise<void> {
    const stored = await this.options.notices.pending(managerThreadId)
    const team = await this.options.teams.get?.(managerThreadId)
    const pending: WorkerNotice[] = []
    const suppressed: string[] = []
    for (const notice of stored) {
      const worker = team?.workers.find((entry) => entry.workerId === notice.workerId)
      const intentId = notice.dispatchIntentId ?? worker?.dispatchIntentId
      const intent = intentId ? await this.options.agentDispatchService?.get(intentId) : undefined
      const completion = notice.kind === 'dispatch_completed' || notice.kind === 'dispatch_failed'
      // A failure the card already rerouted to another Agent needs nothing from the manager.
      const rerouted = notice.kind === 'dispatch_failed' && Boolean(intent && replacedWorkerIds(intent).includes(notice.workerId))
      const prelaunchFailure = !worker && notice.kind === 'dispatch_failed'
      const source = prelaunchFailure ? await this.options.threads.get(managerThreadId) : undefined
      const sourceTurn = source?.turns.find(turn => turn.id === notice.parentTurnId) ??
        (source && notice.parentTurnId ? await this.options.turns.getTurn?.(managerThreadId, notice.parentTurnId) : undefined)
      const stopped = sourceTurn?.status === 'aborted'
      const unavailable = prelaunchFailure && (!source || source.status === 'archived' || source.status === 'deleted')
      if (stopped || unavailable || rerouted || (completion && (worker?.control === 'user' || intent?.takenOver || intent?.cancellationRequested))) {
        suppressed.push(notice.noticeId)
      } else pending.push(notice)
    }
    if (suppressed.length) await this.options.notices.ack(managerThreadId, suppressed)
    if (!pending.some((notice) => !QUIET_NOTICE_KINDS.has(notice.kind))) return
    const thread = await this.options.threads.get(managerThreadId).catch(() => null)
    if (!thread) {
      await this.options.notices.ack(managerThreadId, pending.map((entry) => entry.noticeId))
      return
    }
    const hasQueued = thread.turns.some((turn) => turn.status === 'queued')
    const queueBlocked = isQueueExecutionBlocked(thread)
    const busy = hasRunningTurn(thread) || (hasQueued && !queueBlocked)
    const blockedFromStarting = (hasQueued && queueBlocked) || thread.queueControl?.reason === 'user_stop'
    if (busy || blockedFromStarting || this.holdActive(managerThreadId)) {
      const deferral = (this.deferrals.get(managerThreadId) ?? 0) + 1
      this.deferrals.set(managerThreadId, deferral)
      this.scheduleRetry(
        managerThreadId,
        blockedFromStarting ? 5 : Math.max(...pending.map((entry) => entry.attempts)) + deferral
      )
      return
    }
    const runner = this.options.runTurn()
    if (!runner) {
      this.scheduleRetry(managerThreadId, Math.max(...pending.map((entry) => entry.attempts)) + 1)
      return
    }
    // Read the latest dispatch rows only after the manager is known to be idle,
    // so a verdict written during the busy backoff is visible here. A read
    // failure keeps every notice pending and retries instead of delivering (or
    // silently consuming) a result whose handling state is unknown.
    let reads: Map<string, DispatchRecord | null>
    try {
      reads = await this.readDispatches(managerThreadId, pending)
    } catch (error) {
      await this.recordRetry(managerThreadId, pending, error)
      return
    }
    let remaining = pending
    const handled = handledCompletionNoticeIds(managerThreadId, pending, reads)
    if (handled.length) {
      try {
        await this.options.notices.ack(managerThreadId, handled)
      } catch (error) {
        await this.recordRetry(managerThreadId, pending, error)
        return
      }
      const consumed = new Set(handled)
      remaining = pending.filter((notice) => !consumed.has(notice.noticeId))
      // Only releases and other quiet facts left: they ride the next wake-up.
      if (!remaining.some((notice) => !QUIET_NOTICE_KINDS.has(notice.kind))) return
    }
    const batchId = `wnb_${createHash('sha256')
      .update(remaining.map((entry) => entry.noticeId).join(','))
      .digest('hex')
      .slice(0, 24)}`
    const rendered = renderWorkerUpdates(remaining, this.options.language?.())
    const originating = remaining.map((notice) => notice.dispatchId
      ? reads.get(notice.dispatchId) ?? null : null)
    const sourceTurnId = remaining.find((notice) => notice.parentTurnId)?.parentTurnId ?? originating.find(Boolean)?.parentTurnId
    const sourceTurn = thread.turns.find((turn) => turn.id === sourceTurnId) ??
      (sourceTurnId ? await this.options.turns.getTurn?.(managerThreadId, sourceTurnId).catch(() => null) : null)
    const execution = thread.pendingExecutionConfig ?? thread.executionConfig
    const route = sourceTurn ? {
      harnessId: sourceTurn.harnessId ?? thread.harnessId,
      model: sourceTurn.model ?? thread.model, providerId: sourceTurn.providerId ?? thread.providerId,
      credentialMode: sourceTurn.credentialMode, gatewayBinding: sourceTurn.gatewayBinding, harnessAgentId: sourceTurn.harnessAgentId
    } : execution?.route ?? {
      providerId: thread.providerId, model: thread.model, harnessId: thread.harnessId,
      credentialMode: thread.turns.at(-1)?.credentialMode,
      gatewayBinding: thread.turns.at(-1)?.gatewayBinding
    }
    const sourcePolicy: KunToolPermissionSettings | undefined = sourceTurn ? {
      approvalPolicy: sourceTurn.approvalPolicy ?? thread.approvalPolicy,
      sandboxMode: sourceTurn.sandboxMode ?? thread.sandboxMode,
      approvalReviewer: sourceTurn.approvalReviewer ?? thread.approvalReviewer ?? 'user'
    } : undefined
    const authority = sourcePolicy ? intersectDispatchPolicy(sourcePolicy, kunToolPermissionModeFromSettings({
      approvalPolicy: thread.approvalPolicy, sandboxMode: thread.sandboxMode,
      approvalReviewer: thread.approvalReviewer
    })) : undefined
    let admittedTurnId: string | undefined
    await this.options.turns.startTurn({
      threadId: managerThreadId,
      request: {
        prompt: rendered.prompt,
        displayText: rendered.displayText,
        messageSource: 'worker_update',
        clientRequestId: batchId,
        ...(route.providerId ? { providerId: route.providerId } : {}),
        ...(route.model ? { model: route.model } : {}),
        ...(route.harnessId ? { harnessId: route.harnessId } : {}),
        ...('harnessAgentId' in route && route.harnessAgentId ? { harnessAgentId: route.harnessAgentId } : {}),
        ...(route.credentialMode ? { credentialMode: route.credentialMode } : {}),
        ...(route.gatewayBinding ? { gatewayBinding: route.gatewayBinding } : {}),
        ...(sourceTurn?.accountId ? { accountId: sourceTurn.accountId } : {}),
        ...(sourceTurn?.clientSurface ? { clientSurface: sourceTurn.clientSurface } : {}),
        ...(sourceTurn?.reasoningEffort ? { reasoningEffort: sourceTurn.reasoningEffort } : {}),
        ...(sourceTurn?.harnessSettings ? { harnessSettings: sourceTurn.harnessSettings } : {}),
        ...(sourceTurn?.serviceTier ? { serviceTier: sourceTurn.serviceTier } : {}),
        ...authority
      }
    }, {
      onAdmitted: (response: StartTurnResponse) => { admittedTurnId = response.turnId }
    }).then(async () => {
      this.deferrals.delete(managerThreadId)
      if (admittedTurnId) {
        void runner(managerThreadId, admittedTurnId).catch(() => undefined)
      }
      await this.options.notices.ack(managerThreadId, remaining.map((entry) => entry.noticeId))
    }, async (error: unknown) => {
      await this.recordRetry(managerThreadId, remaining, error)
    })
  }

  private async readDispatches(
    managerThreadId: string,
    pending: readonly WorkerNotice[]
  ): Promise<Map<string, DispatchRecord | null>> {
    const reads = new Map<string, DispatchRecord | null>()
    const store = this.options.dispatches
    if (!store) return reads
    for (const notice of pending) {
      if (!notice.dispatchId || reads.has(notice.dispatchId)) continue
      reads.set(notice.dispatchId, await store.get(managerThreadId, notice.dispatchId))
    }
    return reads
  }

  /** Persist a failed pass so backoff and restart replay retry the same IDs. */
  private async recordRetry(
    managerThreadId: string,
    pending: readonly WorkerNotice[],
    error: unknown
  ): Promise<void> {
    const message = error instanceof Error ? error.message : String(error)
    await this.options.notices
      .markAttempt(managerThreadId, pending.map((entry) => entry.noticeId), message)
      .catch(() => undefined)
    this.scheduleRetry(managerThreadId, Math.max(...pending.map((entry) => entry.attempts)) + 1)
  }

  private nowMs(): number {
    return this.options.nowMs?.() ?? Date.now()
  }

  private clearTimer(map: Map<string, NodeJS.Timeout>, key: string): void {
    const timer = map.get(key)
    if (timer) clearTimeout(timer)
    map.delete(key)
  }
}
