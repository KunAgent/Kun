import { latestExecutedTurn, hasRunningTurn, restartSourceIsCurrent } from '../domain/queue-execution-state.js'
import { touchThread } from '../domain/thread.js'
import { isExternalChat } from '../services/agent-chat-recovery.js'
import type { ThreadStore } from '../ports/thread-store.js'
import type { RuntimeEventRecorder } from '../services/runtime-event-recorder.js'
import type { StartTurnRequest, Turn } from '../contracts/turns.js'
import type { TurnItem } from '../contracts/items.js'
import type { TurnService } from '../services/turn-service.js'
import {
  InterruptedTurnResumeCoordinator,
  type InterruptedTurnResumeCoordinatorDeps
} from './interrupted-turn-resume-coordinator.js'
import type { TurnRunOutcome } from './turn-execution-types.js'
import { resolveTurnClientSurface } from './turn-context-resolver.js'
import type { ChildRunFailure, ProactiveRetryStatus } from '../contracts/subagent-retry.js'
import { computeShortHash } from './compaction-marker.js'
import { launchContinuationTurn } from './continuation-turn-launch.js'
import { readRestartCandidate, type RestartRecoverySource } from './restart-recovery-source.js'
import { dispatchRoomContinuation } from '../rooms/room-continuation-dispatch.js'

/**
 * Prompt used for the synthetic continuation turn launched after a restart
 * interrupted an ordinary (non-goal) thread. The `interruption_note` system
 * record carries the concrete checkpoint (original request, latest progress,
 * recent tool work); this message points the model at it.
 */
const INTERRUPTED_RESUME_PROMPT = [
  'Continue the task that was interrupted in this conversation.',
  'The previous attempt stopped before it was finished (the runtime stopped or restarted).',
  'Review the interruption note and the conversation history, verify the current state, and pick up where the work left off.',
  'Keep going until the original request is genuinely complete or clearly blocked.'
].join(' ')

export const DEFAULT_INTERRUPTED_RESUME_COOLDOWN_MS = 10 * 60_000

export type InterruptedTurnResumeOptions = Pick<
  InterruptedTurnResumeCoordinatorDeps,
  'setTimer' | 'log' | 'baseDelayMs' | 'maxDelayMs'
> & {
  /** Master switch; defaults to enabled. */
  enabled?: boolean
  /** Minimum gap between auto-resumes of one thread across restarts. */
  cooldownMs?: number
}

export type InterruptedSubagentRecoveryCandidate = {
  parentThreadId: string
  parentTurnId: string
  childId: string
  label?: string
  error?: string
  failure?: ChildRunFailure
  resumeCount: number
  proactiveRetry: ProactiveRetryStatus
  detached: boolean
}

export type InterruptedTurnCoordinatorDeps = {
  threadStore: ThreadStore
  turns: Pick<TurnService, 'startTurn' | 'finishTurn'>
  events: Pick<RuntimeEventRecorder, 'record'>
  nowIso: () => string
  nowMs: () => number
  runTurn: (threadId: string, turnId: string) => Promise<TurnRunOutcome>
  /**
   * Canonical session items for one thread. The resume policy needs them to
   * prove the interrupted turn produced work worth continuing.
   */
  loadSessionItems: (threadId: string) => Promise<readonly TurnItem[]>
  interruptedResume?: InterruptedTurnResumeOptions
}

/**
 * Owns the restart auto-resume policy for ordinary (non-goal) threads. Goal
 * threads keep using the goal resume coordinator; this service handles the
 * "翻帖/聊到一半" case the goal path never covered.
 */
export class InterruptedTurnCoordinator {
  private readonly resume: InterruptedTurnResumeCoordinator
  private readonly childRecoveryByThread = new Map<string, InterruptedSubagentRecoveryCandidate[]>()
  private readonly recoverySourceTurnByThread = new Map<string, string>()

  constructor(private readonly deps: InterruptedTurnCoordinatorDeps) {
    const options = deps.interruptedResume ?? {}
    this.resume = new InterruptedTurnResumeCoordinator({
      launch: (threadId) => this.launchResumeTurn(threadId),
      canResume: async (threadId) => this.canResume(threadId),
      // This early exit is optional. canResume checks the complete record
      // immediately afterwards, including when the metadata read fails.
      isThreadBusy: async (threadId) =>
        hasRunningTurn(await deps.threadStore.getMetadata?.(threadId).catch(() => null)),
      markResumed: async (threadId) => this.markResumed(threadId),
      ...(options.setTimer ? { setTimer: options.setTimer } : {}),
      ...(options.log ? { log: options.log } : {}),
      ...(options.baseDelayMs !== undefined ? { baseDelayMs: options.baseDelayMs } : {}),
      ...(options.maxDelayMs !== undefined ? { maxDelayMs: options.maxDelayMs } : {})
    })
    this.enabled = options.enabled !== false
    this.cooldownMs = options.cooldownMs ?? DEFAULT_INTERRUPTED_RESUME_COOLDOWN_MS
  }

  private readonly enabled: boolean
  private readonly cooldownMs: number

  shutdown(): void {
    this.resume.shutdown()
  }

  /**
   * Resume threads whose in-flight turn was just reconciled to `failed` after
   * a restart. Goal threads and threads still inside the cooldown window are
   * skipped; each process start resumes a given thread at most once.
   */
  async resumeInterruptedTurns(
    sources: readonly RestartRecoverySource[],
    childRecoveryCandidates: readonly InterruptedSubagentRecoveryCandidate[] = []
  ): Promise<number> {
    if (!this.enabled) return 0
    for (const candidate of childRecoveryCandidates) {
      const entries = this.childRecoveryByThread.get(candidate.parentThreadId) ?? []
      entries.push(candidate)
      this.childRecoveryByThread.set(candidate.parentThreadId, entries)
    }
    let resumed = 0
    for (const source of sources) {
      const thread = await readRestartCandidate(this.deps.threadStore, source)
      if (thread?.roomContext && thread.roomContext.kind !== 'conversation') continue
      const latest = latestExecutedTurn(thread)
      if (latest?.id !== source.turnId || latest.status !== 'failed' || latest.paperContext) continue
      this.recoverySourceTurnByThread.set(source.threadId, source.turnId)
      if (await this.resume.resumeInterrupted(source.threadId)) resumed += 1
    }
    return resumed
  }

  private async canResume(threadId: string): Promise<boolean> {
    if (!this.enabled) return false
    // Hydration can add a running or newer turn present only in messages.jsonl.
    // Check both conditions on the full record on every attempt, including retries.
    const thread = await this.deps.threadStore.get(threadId)
    if (!thread || hasRunningTurn(thread) || thread.queueControl?.reason === 'user_stop' ||
      thread.roomContext && thread.roomContext.kind !== 'conversation') return false
    if (thread.relation === 'side' && thread.roomContext?.kind !== 'conversation') return false
    const sourceTurnId = this.recoverySourceTurnByThread.get(threadId)
    const latest = latestExecutedTurn(thread)
    if (!latest || latest.paperContext || !sourceTurnId || !restartSourceIsCurrent(thread, sourceTurnId)) return false
    // A continuation turn that dies must not spawn another continuation. Each
    // restart hop re-sends the whole history, so an interrupted auto-resume
    // stays failed and waits for the user instead of resuming unattended.
    // External chat continuations require a fresh, source-specific user choice.
    if (isExternalChat(thread, latest) || latest.interruptedResume || latest.clientRequestId?.startsWith('canvas-browser:')) return false
    // Without assistant or tool output the interrupted turn never started real
    // work (a lease race or a quit during the first model call). Resuming it
    // would replay the entire history to "continue" nothing.
    if (!interruptedTurnHasWork(await this.deps.loadSessionItems(threadId), latest.id)) return false
    // A still-active goal normally owns restart recovery. A failed child needs
    // the structured parent decision context instead, so reconciliation omits
    // that parent from goal auto-resume and allows this one continuation turn.
    if (
      thread.goal?.status === 'active' &&
      !this.childRecoveryByThread.has(threadId)
    ) return false
    const lastResumeAt = thread.lastAutoResumeAt
    if (!lastResumeAt) return true
    const elapsedMs = this.deps.nowMs() - Date.parse(lastResumeAt)
    if (!Number.isFinite(elapsedMs)) return true
    return elapsedMs >= this.cooldownMs
  }

  private async markResumed(threadId: string): Promise<void> {
    const thread = await this.deps.threadStore.get(threadId)
    if (!thread) return
    const now = this.deps.nowIso()
    await this.deps.threadStore.upsert(
      touchThread({ ...thread, lastAutoResumeAt: now }, now)
    ).catch(() => undefined)
    this.childRecoveryByThread.delete(threadId)
    this.recoverySourceTurnByThread.delete(threadId)
  }

  private async launchResumeTurn(threadId: string): Promise<void> {
    const thread = await this.deps.threadStore.get(threadId)
    const sourceTurnId = this.recoverySourceTurnByThread.get(threadId)
    if (!thread || !sourceTurnId || thread.turns.find(turn => turn.id === sourceTurnId)?.sessionWatch) return
    const lastTurn = latestExecutedTurn(thread)
    const recoveryContext = childRecoveryContext(this.childRecoveryByThread.get(threadId) ?? [])
    if (thread.roomContext) {
      await dispatchRoomContinuation(this.deps.threadStore, {
        threadId, sourceTurnId, kind: 'restart', key: sourceTurnId,
        prompt: [INTERRUPTED_RESUME_PROMPT, recoveryContext].filter(Boolean).join('\n\n')
      })
      this.recoverySourceTurnByThread.delete(threadId)
      return
    }
    const recoveryRequestId = recoveryContext
      ? `subagent-recovery:${computeShortHash(`${sourceTurnId}\0${recoveryContext}`, 32)}`
      : undefined
    const started = await this.deps.turns.startTurn({
      threadId,
      request: {
        prompt: INTERRUPTED_RESUME_PROMPT,
        ...(recoveryRequestId ? { clientRequestId: recoveryRequestId } : {}),
        interruptedResume: { sourceTurnId },
        mode: lastTurn?.mode ?? thread.mode,
        // Freeze the permission snapshot the interrupted turn was admitted
        // under. Without it, admission falls back to the thread record, which
        // an HTTP client can widen while the turn is running.
        ...(lastTurn?.approvalPolicy ? { approvalPolicy: lastTurn.approvalPolicy } : {}),
        ...(lastTurn?.sandboxMode ? { sandboxMode: lastTurn.sandboxMode } : {}),
        ...(lastTurn?.approvalReviewer ? { approvalReviewer: lastTurn.approvalReviewer } : {}),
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
        ...(lastTurn?.disableUserInput ? { disableUserInput: true } : {}),
        // Resume on the engine that was interrupted. Without the frozen route
        // admission falls back to the thread pin or the default provider, so an
        // external Agent's task restarted on the Kun loop.
        ...(lastTurn ? interruptedTurnRoute(lastTurn) : {})
      }
    }, {
      expectedLatestFailedTurnId: sourceTurnId,
      ...(recoveryContext
        ? { runtimeContext: { kind: 'host-control' as const, content: recoveryContext } }
        : {})
    })
    this.recoverySourceTurnByThread.delete(threadId)
    launchContinuationTurn({
      threadId, turnId: started.turnId,
      runTurn: this.deps.runTurn,
      finishTurn: (input) => this.deps.turns.finishTurn(input),
      events: this.deps.events,
      diagnostic: {
        kind: 'error', threadId, turnId: started.turnId,
        message: 'Auto-resuming the interrupted task after a runtime restart.',
        code: 'interrupted_turn_auto_resume', severity: 'warning'
      }
    })
  }
}

function interruptedTurnRoute(turn: Turn): Partial<StartTurnRequest> {
  return {
    ...(turn.harnessId ? { harnessId: turn.harnessId } : {}),
    ...(turn.providerId ? { providerId: turn.providerId } : {}),
    ...(turn.model ? { model: turn.model } : {}),
    ...(turn.credentialMode ? { credentialMode: turn.credentialMode } : {}),
    ...(turn.harnessAgentId ? { harnessAgentId: turn.harnessAgentId } : {}),
    ...(turn.harnessSettings ? { harnessSettings: turn.harnessSettings } : {}),
    ...(turn.gatewayBinding ? { gatewayBinding: turn.gatewayBinding } : {}),
    ...(turn.accountId ? { accountId: turn.accountId } : {}),
    ...(turn.reasoningEffort ? { reasoningEffort: turn.reasoningEffort } : {}),
    ...(turn.serviceTier ? { serviceTier: turn.serviceTier } : {})
  }
}

function childRecoveryContext(candidates: readonly InterruptedSubagentRecoveryCandidate[]): string | undefined {
  if (candidates.length === 0) return undefined
  return [
    'One or more ordinary delegated children were interrupted by the runtime restart.',
    'Inspect each candidate and decide whether to continue the exact child with delegate_task.',
    'Do not create a replacement child. Respect proactiveRetry eligibility and remaining attempts.',
    '<subagent_recovery_candidates>',
    ...candidates.map((candidate) => JSON.stringify({
      childId: candidate.childId,
      parentTurnId: candidate.parentTurnId,
      label: candidate.label,
      error: candidate.error,
      failure: candidate.failure,
      resumeCount: candidate.resumeCount,
      proactiveRetry: candidate.proactiveRetry,
      detached: candidate.detached
    })),
    '</subagent_recovery_candidates>'
  ].join('\n')
}

/** Item kinds that prove the interrupted turn actually produced work. */
const WORK_ITEM_KINDS: ReadonlySet<string> = new Set([
  'assistant_text',
  'assistant_reasoning',
  'tool_call',
  'tool_result'
])

/**
 * Restart auto-resume is only worth a model request when the interrupted turn
 * left something to continue. A turn killed before its first assistant or tool
 * output (a lease race, a quit during the first model request) has no
 * unfinished work, so resuming it would replay the whole history to continue
 * nothing and bill the user for it.
 */
export function interruptedTurnHasWork(items: readonly TurnItem[], turnId: string): boolean {
  return items.some((item) => item.turnId === turnId && WORK_ITEM_KINDS.has(item.kind))
}
