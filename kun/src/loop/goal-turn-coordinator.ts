import { latestExecutedTurn, hasRunningTurn, isQueueExecutionBlocked, restartSourceIsCurrent } from '../domain/queue-execution-state.js'
import { ThreadExecutionBusyError } from '../ports/thread-execution-lease.js'
import type { ThreadGoal, ThreadRecord } from '../contracts/threads.js'
import { touchThread } from '../domain/thread.js'
import type { ThreadStore } from '../ports/thread-store.js'
import type { RuntimeEventRecorder } from '../services/runtime-event-recorder.js'
import { withThreadStoreMutation } from '../services/thread-mutation-coordinator.js'
import { TurnCapacityError, type TurnService } from '../services/turn-service.js'
import { GoalProgressEvidence } from './goal-progress-evidence.js'
import { goalBudgetStatus, goalProgressLimit } from './goal-execution-budget.js'
import { goalRevision } from '../domain/remote-policy-revision.js'
import {
  GoalResumeCoordinator,
  DEFAULT_MAX_GOAL_RESUME_NO_PROGRESS_ATTEMPTS,
  type GoalResumeCoordinatorDeps
} from './goal-resume-coordinator.js'
import type { TurnExecutionStatus, TurnRunOutcome } from './turn-execution-types.js'
import { resolveTurnClientSurface } from './turn-context-resolver.js'
import type { ToolCallLike, ToolHostResult } from '../ports/tool-host.js'
import { launchContinuationTurn } from './continuation-turn-launch.js'
import { readRestartCandidate, type RestartRecoverySource } from './restart-recovery-source.js'
import { dispatchRoomContinuation } from '../rooms/room-continuation-dispatch.js'

const GOAL_RESUME_PROMPT = [
  'Continue working toward the active goal.',
  'The previous attempt stopped before the goal was complete (it was interrupted, truncated, or the runtime restarted, or it simply stopped early).',
  'Review the current state, pick up where the work left off, and keep going until the goal is genuinely achieved or blocked.'
].join(' ')

export type GoalElapsedTimer = Readonly<{
  startedAtMs: number
  createdAt: string
  objective: string
  revision: string
  userWait?: { count: number; pausedMs: number; sinceMs?: number }
}>

export type GoalTurnCoordinatorOptions = Pick<
  GoalResumeCoordinatorDeps,
  'setTimer' | 'log' | 'maxNoProgressAttempts' | 'baseDelayMs' | 'maxDelayMs'
>

export type GoalTurnCoordinatorDeps = {
  threadStore: ThreadStore
  turns: Pick<TurnService, 'startTurn' | 'finishTurn'>
  events: Pick<RuntimeEventRecorder, 'record'>
  nowIso: () => string
  nowMs: () => number
  runTurn: (threadId: string, turnId: string) => Promise<TurnRunOutcome>
  goalResume?: GoalTurnCoordinatorOptions
}

/**
 * Owns goal-specific accounting and cross-turn continuation state. Terminal
 * turn settlement remains outside this service; it only reacts after the
 * durable winner is known.
 */
export class GoalTurnCoordinator {
  private readonly progress = new GoalProgressEvidence()
  private readonly elapsedByThread = new Map<string, GoalElapsedTimer>()
  private readonly resumeSuppressedByTurn = new Map<string, 'stalled' | 'deliberate'>()
  private readonly restartSourceTurnByThread = new Map<string, string>()
  private readonly resume: GoalResumeCoordinator

  constructor(private readonly deps: GoalTurnCoordinatorDeps) {
    this.resume = new GoalResumeCoordinator({
      launch: (threadId, key) => this.launchResumeTurn(threadId, key),
      getActiveGoalKey: async (threadId) => {
        const thread = await this.deps.threadStore.get(threadId)
        if (!thread || thread.status === 'archived' || thread.queueControl?.reason === 'user_stop') return null
        if (thread?.roomContext && thread.roomContext.kind !== 'conversation') return null
        const expectedSource = this.restartSourceTurnByThread.get(threadId)
        const latest = latestExecutedTurn(thread)
        if (latest?.paperContext) return null
        if (expectedSource && !restartSourceIsCurrent(thread, expectedSource)) {
          return null
        }
        const goal = thread?.goal
        return goal && goal.status === 'active' ? goalRevision(goal, thread.goalPolicyRevision) : null
      },
      isThreadBusy: async (threadId) => {
        const thread = await this.deps.threadStore.get(threadId)
        // The hydrated history can contain turns missing from the metadata prefilter.
        const expectedSource = this.restartSourceTurnByThread.get(threadId)
        if (expectedSource) return hasRunningTurn(thread) || !restartSourceIsCurrent(thread, expectedSource)
        if (!thread) return false
        return hasRunningTurn(thread) || (thread.status === 'running' && !isQueueExecutionBlocked(thread))
      },
      ...this.deps.goalResume
    })
  }

  shutdown(): void {
    this.resume.shutdown()
    this.progress.clear()
    this.elapsedByThread.clear()
    this.restartSourceTurnByThread.clear()
  }

  async resumeInterruptedGoals(sources: readonly RestartRecoverySource[]): Promise<number> {
    let resumed = 0
    for (const source of sources) {
      const latest = latestExecutedTurn(await readRestartCandidate(this.deps.threadStore, source))
      if (latest?.id !== source.turnId || latest.status !== 'failed' || latest.paperContext) continue
      this.restartSourceTurnByThread.set(source.threadId, source.turnId)
      if (await this.resume.resumeInterrupted(source.threadId)) resumed += 1
    }
    return resumed
  }

  async begin(threadId: string): Promise<GoalElapsedTimer | null> {
    const thread = await this.deps.threadStore.get(threadId)
    const goal = thread?.goal
    if (!thread || !goal || goal.status !== 'active') return null
    this.progress.begin(threadId, goalResumeKey(threadId, goal))
    const timer = {
      startedAtMs: this.deps.nowMs(),
      createdAt: goal.createdAt,
      objective: goal.objective,
      revision: goalRevision(goal, thread.goalPolicyRevision),
      userWait: { count: 0, pausedMs: 0 }
    }
    this.elapsedByThread.set(threadId, timer)
    return timer
  }

  activeElapsedSeconds(threadId: string, goal: ThreadGoal): number | undefined {
    const timer = this.elapsedByThread.get(threadId)
    if (!timer || timer.createdAt !== goal.createdAt || timer.objective !== goal.objective) return undefined
    return this.elapsedSeconds(timer)
  }

  /** Parallel interactive gates share one parked interval. Automatic review
   * still spends compute time and does not call this hook. */
  pauseForUser(threadId: string): () => void {
    const wait = this.elapsedByThread.get(threadId)?.userWait
    if (!wait) return () => undefined
    if (wait.count++ === 0) wait.sinceMs = this.deps.nowMs()
    let resumed = false
    return () => {
      if (resumed) return
      resumed = true
      if (--wait.count === 0) {
        wait.pausedMs += Math.max(0, this.deps.nowMs() - (wait.sinceMs ?? this.deps.nowMs()))
        delete wait.sinceMs
      }
    }
  }

  private elapsedSeconds(timer: GoalElapsedTimer): number {
    const now = this.deps.nowMs(), wait = timer.userWait
    const parked = (wait?.pausedMs ?? 0) + (wait?.sinceMs === undefined ? 0 : Math.max(0, now - wait.sinceMs))
    return Math.floor(Math.max(0, now - timer.startedAtMs - parked) / 1_000)
  }

  /** Account elapsed time and evaluate resume without letting one mask the other. */
  async afterTerminal(input: {
    threadId: string
    turnId: string
    finalStatus: TurnExecutionStatus
    timer: GoalElapsedTimer | null
  }): Promise<void> {
    const restartSource = this.restartSourceTurnByThread.get(input.threadId)
    if (restartSource && restartSource !== input.turnId) {
      this.restartSourceTurnByThread.delete(input.threadId)
    }
    await this.finishElapsedTimer(input.threadId, input.timer).catch(() => undefined)
    await this.evaluateResume(input.threadId, input.turnId, input.finalStatus, input.timer?.revision).catch(() => undefined)
  }

  /** Account a reliable graceful-suspension slice without terminal resume policy. */
  async afterSuspended(threadId: string, timer: GoalElapsedTimer | null): Promise<void> {
    await this.finishElapsedTimer(threadId, timer)
  }

  noteToolExecuted(turnId: string, toolName: string, result: ToolHostResult, call?: ToolCallLike): void {
    this.progress.note(turnId, toolName, result, call)
  }

  hasMadeProgress(turnId: string): boolean {
    return this.progress.hasProgress(turnId)
  }

  remainingProgressCalls(turnId: string, thread: ThreadRecord): number {
    return Math.max(0, goalProgressLimit(thread) - this.progress.withoutProgress(turnId))
  }

  async checkProgressBudget(threadId: string, turnId: string, expectedRevision?: string): Promise<boolean> {
    const thread = await (this.deps.threadStore.getMetadata?.(threadId) ?? this.deps.threadStore.get(threadId))
    if (!thread || thread.goal?.status !== 'active') {
      // A terminal update_goal still needs a final model response.
      return !expectedRevision || thread?.goal?.status === 'complete' || thread?.goal?.status === 'blocked'
    }
    if (expectedRevision && goalRevision(thread.goal, thread.goalPolicyRevision) !== expectedRevision) return false
    if (this.remainingProgressCalls(turnId, thread) > 0) return true
    this.suppressResume(turnId)
    await this.transitionGoalStatus(threadId, turnId, 'blocked', goalRevision(thread.goal, thread.goalPolicyRevision),
      `Goal stopped after ${goalProgressLimit(thread)} tool calls without new outcome evidence. Review the last result before resuming.`)
    return false
  }

  suppressResume(turnId: string, reason: 'stalled' | 'deliberate' = 'deliberate'): void {
    this.resumeSuppressedByTurn.set(turnId, reason)
  }

  clearTurn(turnId: string): void {
    this.progress.clearTurn(turnId)
    this.resumeSuppressedByTurn.delete(turnId)
  }

  async recordUsage(threadId: string, tokenDelta: number): Promise<void> {
    const delta = Math.max(0, Math.floor(tokenDelta))
    if (delta === 0) return
    const timer = this.elapsedByThread.get(threadId)
    const goal = await this.mutateThread(threadId, async (thread) => {
      if (!thread.goal || thread.goal.status !== 'active') return null
      if (timer && (timer.createdAt !== thread.goal.createdAt || timer.objective !== thread.goal.objective)) return null
      const tokensUsed = thread.goal.tokensUsed + delta
      const next: ThreadGoal = {
        ...thread.goal,
        tokensUsed,
        status: goalBudgetStatus(thread, { ...thread.goal, tokensUsed }),
        updatedAt: this.deps.nowIso()
      }
      await this.deps.threadStore.upsert(touchThread({ ...thread, goal: next }, next.updatedAt))
      return next
    })
    if (!goal) return
    await this.deps.events.record({ kind: 'goal_updated', threadId, goal })
  }

  private async finishElapsedTimer(
    threadId: string,
    timer: GoalElapsedTimer | null
  ): Promise<void> {
    if (!timer) return
    if (this.elapsedByThread.get(threadId) === timer) this.elapsedByThread.delete(threadId)
    const elapsedSeconds = this.elapsedSeconds(timer)
    if (elapsedSeconds <= 0) return

    const goal = await this.mutateThread(threadId, async (current) => {
      const currentGoal = current.goal
      if (!currentGoal) return null
      if (currentGoal.createdAt !== timer.createdAt || currentGoal.objective !== timer.objective) {
        return null
      }
      const now = this.deps.nowIso()
      const next: ThreadGoal = {
        ...currentGoal,
        timeUsedSeconds: (currentGoal.timeUsedSeconds ?? 0) + elapsedSeconds,
        updatedAt: now
      }
      next.status = goalBudgetStatus(current, next)
      await this.deps.threadStore.upsert(touchThread({ ...current, goal: next }, now))
      return next
    })
    if (!goal) return
    await this.deps.events.record({ kind: 'goal_updated', threadId, goal })
  }

  private async evaluateResume(
    threadId: string,
    turnId: string,
    finalStatus: TurnExecutionStatus,
    expectedRevision?: string
  ): Promise<void> {
    const thread = await this.deps.threadStore.get(threadId)
    const goal = thread?.goal
    if (!thread || thread.roomContext && thread.roomContext.kind !== 'conversation' || !goal || goal.status !== 'active') {
      this.resume.clear(threadId)
      this.progress.clearGoal(threadId)
      return
    }
    const turn = thread.turns.find((candidate) => candidate.id === turnId)
    const wasPlanTurn = turn?.mode === 'plan' || Boolean(turn?.guiPlan)
    if (latestExecutedTurn(thread)?.id !== turnId) return
    const stop = this.resumeSuppressedByTurn.get(turnId)
    const revision = goalRevision(goal, thread.goalPolicyRevision)
    if (expectedRevision && expectedRevision !== revision) return
    if (finalStatus === 'aborted' || wasPlanTurn || stop || thread.queueControl?.reason === 'user_stop') {
      this.resume.clear(threadId)
      if (stop === 'stalled' && !wasPlanTurn && finalStatus !== 'aborted') {
        await this.transitionGoalStatus(threadId, turnId, 'blocked', revision)
      }
      return
    }
    const outcome = this.resume.noteGoalTurnSettled({
      threadId,
      goalKey: revision,
      madeProgress: this.progress.hasProgress(turnId)
    })
    if (outcome === 'exhausted') {
      await this.transitionGoalStatus(
        threadId,
        turnId,
        'blocked',
        revision,
        `Goal auto-resume stopped: ${1 + (this.deps.goalResume?.maxNoProgressAttempts ?? DEFAULT_MAX_GOAL_RESUME_NO_PROGRESS_ATTEMPTS)} consecutive attempts made no progress. Set the goal active again to retry.`
      )
    }
  }

  private async launchResumeTurn(threadId: string, expectedRevision: string): Promise<void> {
    const thread = await this.deps.threadStore.get(threadId)
    const goal = thread?.goal
    const sourceTurnId = this.restartSourceTurnByThread.get(threadId)
    if (!thread || thread.roomContext && thread.roomContext.kind !== 'conversation' || !goal || goal.status !== 'active') return
    if (thread.status === 'archived' || thread.queueControl?.reason === 'user_stop' ||
      goalRevision(goal, thread.goalPolicyRevision) !== expectedRevision) return
    const lastTurn = latestExecutedTurn(thread)
    if (!lastTurn || lastTurn.paperContext || hasRunningTurn(thread)) return
    if (thread.roomContext) {
      try {
        if (lastTurn) await dispatchRoomContinuation(this.deps.threadStore, {
          threadId, sourceTurnId: lastTurn.id, key: goalResumeKey(threadId, goal),
          kind: 'goal', prompt: GOAL_RESUME_PROMPT
        })
      } catch (error) {
        if (error instanceof TurnCapacityError || error instanceof ThreadExecutionBusyError) {
          this.resume.defer(threadId)
          return
        }
        throw error
      }
      this.restartSourceTurnByThread.delete(threadId)
      return
    }
    let started
    try {
      const startRequest = {
        threadId,
        request: {
          prompt: GOAL_RESUME_PROMPT,
          mode: 'agent' as const,
          ...(lastTurn ? { clientSurface: resolveTurnClientSurface(lastTurn) } : {}),
          ...(lastTurn?.agentSurface ? { agentSurface: lastTurn.agentSurface } : {}),
          ...(lastTurn?.agentSurface === 'design'
            ? {
                messageSource: 'design_continuation' as const,
                ...(lastTurn.guiDesignCanvas ? { guiDesignCanvas: true } : {}),
                ...(lastTurn.guiExcalidrawCanvas ? { guiExcalidrawCanvas: true } : {}),
                ...(lastTurn.guiDesignMode ? { guiDesignMode: true } : {})
              }
            : {}),
          ...(lastTurn?.disableUserInput ? { disableUserInput: true } : {})
        }
      }
      started = await this.deps.turns.startTurn(startRequest, {
        expectedGoalRevision: expectedRevision,
        ...(sourceTurnId ? { expectedLatestFailedTurnId: sourceTurnId } : {})
      })
    } catch (error) {
      if (error instanceof TurnCapacityError || error instanceof ThreadExecutionBusyError) {
        this.resume.defer(threadId)
        return
      }
      throw error
    }
    this.restartSourceTurnByThread.delete(threadId)
    launchContinuationTurn({
      threadId, turnId: started.turnId,
      runTurn: this.deps.runTurn,
      finishTurn: (input) => this.deps.turns.finishTurn(input),
      events: this.deps.events,
      diagnostic: {
        kind: 'error', threadId, turnId: started.turnId,
        message: 'Auto-resuming the active goal after an interrupted turn.',
        code: 'goal_auto_resume', severity: 'warning'
      }
    })
  }

  private async transitionGoalStatus(
    threadId: string,
    turnId: string,
    status: ThreadGoal['status'],
    expectedRevision: string,
    message?: string
  ): Promise<void> {
    const next = await this.mutateThread(threadId, async (current) => {
      const goal = current.goal
      if (goal?.status !== 'active' || goalRevision(goal, current.goalPolicyRevision) !== expectedRevision ||
        latestExecutedTurn(current)?.id !== turnId) return null
      const now = this.deps.nowIso()
      const updated: ThreadGoal = { ...goal, status, updatedAt: now }
      await this.deps.threadStore.upsert(touchThread({ ...current, goal: updated,
        goalPolicyRevision: (current.goalPolicyRevision ?? 0) + 1 }, now))
      return updated
    })
    if (!next) return
    await this.deps.events.record({ kind: 'goal_updated', threadId, goal: next })
    if (message) {
      await this.deps.events.record({
        kind: 'error',
        threadId,
        turnId,
        message,
        code: 'goal_auto_resume_exhausted',
        severity: 'warning'
      })
    }
  }

  private async mutateThread<T>(
    threadId: string,
    operation: (thread: ThreadRecord) => T | Promise<T>
  ): Promise<T | null> {
    return withThreadStoreMutation<T | null>(this.deps.threadStore, threadId, async () => {
      const current = await this.deps.threadStore.get(threadId)
      if (!current) return null
      return operation(current)
    })
  }
}

function goalResumeKey(threadId: string, goal: ThreadGoal): string {
  return `${threadId}::${goal.createdAt}::${goal.objective}`
}
