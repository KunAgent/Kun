import type { RuntimeEvent } from '../contracts/events.js'
import type { SessionStore } from '../ports/session-store.js'
import type { ThreadStore } from '../ports/thread-store.js'
import { ContextEstimator } from '../loop/context-estimator.js'
import { effectiveHistoryAfterLatestCompaction } from '../loop/compaction-history.js'
import { executableHistory } from '../loop/executable-history.js'
import type { TopicBriefService } from './topic-brief-service.js'
import type { TurnService } from './turn-service.js'

/** Default phase-end auto-compaction floor for long-running Autopilot topics. */
export const DEFAULT_AUTOPILOT_COMPACT_MIN_TOKENS = 40_000
export const DEFAULT_AUTOPILOT_COMPACT_RATIO = 0.55

export type AutopilotPhaseCompactorDeps = {
  topicBriefs: TopicBriefService
  threads: Pick<ThreadStore, 'get'>
  sessionStore: Pick<SessionStore, 'loadItems'>
  turns: Pick<TurnService, 'compact'>
  /** Effective context window limit for a model; defaults to 128k when unknown. */
  contextWindowForModel?: (model: string | undefined, providerId?: string) => number | undefined
  minTokens?: number
  occupancyRatio?: number
}

/**
 * Observes turn settlements on Autopilot wishing-well threads:
 * 1. Applies deferred `collaboration: { enabled: true }` if the user switched
 *    Autopilot on while a turn was running.
 * 2. Runs non-blocking phase-end summary compaction once the topic wraps up an
 *    idle turn and effective transcript occupancy crosses the soft ratio, while
 *    leaving the externalized Topic Brief and Project Board untouched.
 */
export class AutopilotPhaseCompactor {
  private readonly inFlight = new Set<string>()
  private readonly estimator = new ContextEstimator()

  constructor(private readonly deps: AutopilotPhaseCompactorDeps) {}

  observe(event: RuntimeEvent): void {
    if (
      event.kind !== 'turn_completed' &&
      event.kind !== 'turn_failed' &&
      event.kind !== 'turn_aborted'
    ) {
      return
    }
    const turnId = event.turnId
    if (!turnId) return
    void this.handleSettlement(event.threadId, turnId, event.kind).catch((error) => {
      const message = error instanceof Error ? error.message : String(error)
      console.warn(`[kun] autopilot phase observer skipped for ${event.threadId}: ${message}`)
    })
  }

  async handleSettlement(
    threadId: string,
    turnId: string,
    kind: 'turn_completed' | 'turn_failed' | 'turn_aborted'
  ): Promise<boolean> {
    if (this.inFlight.has(threadId)) return false
    const brief = await this.deps.topicBriefs.get(threadId).catch(() => null)
    if (!brief?.autopilot) return false

    await this.deps.topicBriefs.ensureCollaborationEnabledWhenIdle(threadId)
    if (kind !== 'turn_completed') return false
    if (brief.lastAutoCompactedTurnId === turnId) return false

    const thread = await this.deps.threads.get(threadId).catch(() => null)
    if (!thread) return false
    if (thread.executionUnit?.kind === 'worker' || thread.relation === 'side') return false
    const harnessId = thread.turns.at(-1)?.harnessId ?? thread.harnessId
    if (harnessId && harnessId !== 'kun') return false
    if (thread.turns.some((turn) => turn.status === 'running' || turn.status === 'queued')) {
      return false
    }

    this.inFlight.add(threadId)
    try {
      const items = await this.deps.sessionStore.loadItems(threadId)
      const effectiveItems = effectiveHistoryAfterLatestCompaction(executableHistory(items, thread))
      const estimatedTokens = this.estimator.estimateItems(effectiveItems)
      const windowLimit = Math.min(
        200_000,
        this.deps.contextWindowForModel?.(thread.model, thread.providerId) ?? 128_000
      )
      const ratio = this.deps.occupancyRatio ?? DEFAULT_AUTOPILOT_COMPACT_RATIO
      const minTokens = this.deps.minTokens ?? DEFAULT_AUTOPILOT_COMPACT_MIN_TOKENS
      const threshold = Math.max(minTokens, Math.floor(windowLimit * ratio))
      if (estimatedTokens < threshold) return false

      const response = await this.deps.turns.compact({
        threadId,
        request: { reason: 'autopilot-phase-wrap' },
        auto: true
      })
      if (response.replacedTokens > 0) {
        await this.deps.topicBriefs.recordAutoCompaction(threadId, turnId)
        return true
      }
      return false
    } finally {
      this.inFlight.delete(threadId)
    }
  }
}
