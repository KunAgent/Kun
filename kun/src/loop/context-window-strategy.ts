import type { ContextWindowMode } from '../contracts/context-windows.js'
import type { ContextWindowTransitionCoordinator } from '../services/context-window-transition-coordinator.js'
import type { ContextWindowStateRestore } from '../services/context-window-state.js'
import type { ContextWindowBudget, WindowBudgetState } from './context-window-budget.js'
import { projectHistoryAfterCut } from './compaction-history.js'
import { repairModelHistoryItemsForModel } from '../domain/model-history-repair.js'
import type { SessionStore } from '../ports/session-store.js'
import type { ThreadStore } from '../ports/thread-store.js'
import { windowHandoff } from './context-window-handoff.js'
import { WINDOW_INIT_ITEM_PREFIX } from './context-window-instructions.js'
import { estimateTurnItemsTokens } from './model-request-estimator.js'
import { executableHistory } from './executable-history.js'
import {
  HistoryCompactionService,
  type CompactIfNeededInput,
  type HistoryCompactionOutcome
} from './history-compaction-service.js'

const OUTPUT_RESERVE_CAP_RATIO = 0.85
const DEFAULT_CAPACITY = 256_000

export type CompactionDispatch = {
  modeFor?(threadId: string, turnId: string | undefined): ContextWindowMode
  compactIfNeeded(input: CompactIfNeededInput): Promise<HistoryCompactionOutcome>
}

export type ContextWindowStrategyDeps = {
  summary: HistoryCompactionService
  /** Accepted per-turn mode; absence means summary mode everywhere. */
  mode?: (threadId: string, turnId: string | undefined) => ContextWindowMode
  transition?: ContextWindowTransitionCoordinator
  budget?: ContextWindowBudget
  /** Effective context capacity for a model route (profile or fallback). */
  capacityTokens?: (model: string, providerId?: string) => number | undefined
  /** Active window identity per thread, when window mode has started one. */
  window?: (threadId: string) => { windowId: string; windowSeq: number } | undefined
  /** Establishes the active window identity (modes registry) for persistence. */
  establishWindow?: (threadId: string, window: { windowId: string; windowSeq: number }) => void
  sessionStore?: SessionStore
  threadStore?: Pick<ThreadStore, 'get' | 'getMetadata'>
  stateRestore?: ContextWindowStateRestore
  ids?: { next(prefix: string): string }
}

/**
 * Single strategy entry consulted by every automatic compaction path
 * (auto preflight, send-boundary fallback, memory-pressure sweep, provider
 * overflow recovery). Summary mode delegates unchanged to
 * HistoryCompactionService. Window and model_compact modes never auto-compact
 * at the 192k soft threshold: soft pressure produces a deduped budget notice.
 * Hard pressure in windows performs one no-summary transition; in
 * model_compact it force-runs the existing summary compact path. A request
 * whose non-history portion cannot fit fails only the current turn through the
 * `unrecoverable` outcome marker — never a silent summary fallback.
 */
export class ContextWindowStrategyCoordinator implements CompactionDispatch {
  constructor(private readonly deps: ContextWindowStrategyDeps) {}

  modeFor(threadId: string, turnId: string | undefined): ContextWindowMode {
    return this.deps.mode?.(threadId, turnId) ?? 'summary'
  }

  async compactIfNeeded(input: CompactIfNeededInput): Promise<HistoryCompactionOutcome> {
    const mode = this.modeFor(input.threadId, input.turnId)
    if (mode !== 'windows' && mode !== 'model_compact') {
      return this.deps.summary.compactIfNeeded(input)
    }
    return this.compactPressure(input, mode)
  }

  private capacityFor(input: CompactIfNeededInput): number {
    const capacity = this.deps.capacityTokens?.(input.model, input.providerId)
    return capacity !== undefined && capacity > 0 ? Math.floor(capacity) : DEFAULT_CAPACITY
  }

  private async loadExecutableHistory(input: CompactIfNeededInput, availableTokens: number) {
    const items = this.deps.sessionStore
      ? await this.deps.sessionStore.loadItems(input.threadId)
      : input.items
    const store = this.deps.threadStore
    const thread = store
      ? await (store.getMetadata?.(input.threadId) ?? store.get(input.threadId))
      : null
    if (store && !thread) throw new Error(`thread not found during context window preparation: ${input.threadId}`)
    // Reloading canonical history also reloads unexecuted queue inputs. Apply
    // the current ownership projection before slicing or repairing history.
    const visible = executableHistory(items, thread)
    const { history: tail, window: cut } = projectHistoryAfterCut(visible)
    const active = cut !== undefined && cut.reason !== 'manual-summary' &&
      cut.turnId === input.turnId && cut.threadId === input.threadId && availableTokens > 0
    const history = repairModelHistoryItemsForModel(tail.filter(item => item.kind !== 'runtime_context_source' ||
      (active && item.id === `${WINDOW_INIT_ITEM_PREFIX}${cut.operationId}` && item.turnId === input.turnId)))
    if (!active) return { history, extraTokens: 0 }
    // Preflight sees only the visible tail. Account for the request-only handoff
    // and the active initialization once, including after restart.
    const initTokens = estimateTurnItemsTokens(history.filter(item => item.kind === 'runtime_context_source'))
    // A pressure cut happens before the caller restates the full environment.
    // Reserve that cost even when no model_context item has landed yet.
    const contextTokens = estimateTurnItemsTokens(history.filter(item => item.kind === 'model_context'))
    const remaining = availableTokens - initTokens - (contextTokens || input.windowContextTokens?.() || 0)
    const handoff = windowHandoff(items, cut, thread?.executionTasks?.tasks ?? [], remaining, thread?.turns)
    const anchor = handoff[0]
    return {
      history: [...handoff, ...history], extraTokens: initTokens + estimateTurnItemsTokens(handoff),
      ...(anchor?.kind === 'user_message' ? { windowAnchor: { itemId: cut.id, userId: anchor.id } } : {})
    }
  }

  private budgetState(
    input: CompactIfNeededInput,
    capacity: number,
    mode: ContextWindowMode
  ): WindowBudgetState | undefined {
    if (!this.deps.budget) return undefined
    const window = this.deps.window?.(input.threadId)
    const windowId = window?.windowId ?? 'win-0'
    const existing = this.deps.budget.stateFor(input.threadId, windowId)
    if (existing) {
      if (existing.model !== input.model || existing.capacityTokens !== capacity || existing.maxInputTokens !== input.requestMaxInputTokens) {
        this.deps.budget.switchModel(input.threadId, windowId, input.model, capacity, input.requestMaxInputTokens)
      }
      return this.deps.budget.stateFor(input.threadId, windowId)
    }
    if (!window && mode === 'windows') {
      // First enable (window 0): establish the identity in the modes registry
      // so covered-threshold marks can be persisted and survive restart.
      this.deps.establishWindow?.(input.threadId, { windowId, windowSeq: 0 })
    }
    const created = this.deps.budget.startWindow({
      threadId: input.threadId,
      windowId,
      windowSeq: window?.windowSeq ?? 0,
      model: input.model,
      capacityTokens: capacity,
      maxInputTokens: input.requestMaxInputTokens
    })
    // Restart hydration: restore is read-only for the budget (capacity comes
    // from the live model profile), so persisted threshold marks are applied
    // here, on top of the freshly computed capacity.
    const marks = this.deps.stateRestore?.takeBudgetMarks(input.threadId)
    if (marks) {
      created.coveredThresholds = [
        ...new Set([...created.coveredThresholds, ...marks.coveredThresholds])
      ].sort((left, right) => left - right)
      created.noticeTokens += marks.noticeTokens
    }
    return created
  }

  private async compactPressure(
    input: CompactIfNeededInput,
    mode: 'windows' | 'model_compact'
  ): Promise<HistoryCompactionOutcome> {
    await this.deps.stateRestore?.restore(input.threadId)
    const capacity = this.capacityFor(input)
    // The caller's request hard cap is authoritative too: without model
    // capability metadata it falls back to the configured compaction hard
    // threshold, which can sit far below capacity * 0.85. Using only the
    // capacity-derived cap would skip a transition the send-boundary guard
    // then fails on, losing the turn instead of freeing space.
    const callerCap = Math.max(0, Math.floor(input.requestHardCapTokens ?? 0))
    const hardCap = callerCap > 0
      ? Math.min(Math.floor(capacity * OUTPUT_RESERVE_CAP_RATIO), callerCap)
      : Math.floor(capacity * OUTPUT_RESERVE_CAP_RATIO)
    const overhead = Math.max(0, Math.floor(input.requestOverheadTokens ?? 0))
    const outputReserve = Math.max(0, Math.floor(input.outputBudgetTokens ?? 0))
    const state = this.budgetState(input, capacity, mode)
    // Restore may discover a committed boundary whose initialization append
    // was interrupted. Build the initialization only after the current model
    // capacity and persisted threshold marks are hydrated, then refresh the
    // history snapshot that this call returns to ModelStepService.
    await this.deps.stateRestore?.ensureRestoredInitialization(input.threadId)
    const availableTokens = mode === 'windows'
      ? Math.max(0, Math.min(input.requestMaxInputTokens ?? Infinity, hardCap - outputReserve) - overhead)
      : 0
    const { history: currentHistory, extraTokens, windowAnchor } = await this.loadExecutableHistory(input, availableTokens)
    const current = { history: currentHistory, ...(windowAnchor ? { windowAnchor } : {}) }
    const estimatedInput = Math.max(0, Math.floor(input.requestInputTokens ?? 0)) +
      (input.includesWindowHandoff ? 0 : extraTokens)

    // Unrecoverable: the fresh window's initial context (everything that is
    // not conversation history) plus the output reservation already exceeds
    // the hard capacity. Fail only this turn; no repeated reset, no replay.
    const overheadExceedsInput = overhead > (input.requestMaxInputTokens ?? Infinity)
    if (overhead > 0 && (overheadExceedsInput || overhead + outputReserve > hardCap)) {
      return {
        ...current,
        triggered: true,
        compacted: false,
        replacedTokens: 0,
        unrecoverable: true,
        notice: overheadExceedsInput
          ? `[context window: the initial request needs about ${overhead} input tokens but maximum input is ${input.requestMaxInputTokens}; reduce tools/attachments or switch to a larger model]`
          : `[context window: the initial request needs about ${overhead + outputReserve} tokens but the hard capacity is ${hardCap}; reduce tools/attachments or switch to a larger model]`
      }
    }

    // Hard pressure (or forced overflow recovery).
    if (input.force !== undefined || (estimatedInput > 0 && (estimatedInput > (input.requestMaxInputTokens ?? Infinity) || estimatedInput + outputReserve > hardCap))) {
      if (mode === 'model_compact') {
        return this.deps.summary.compactIfNeeded({
          ...input,
          force: input.force ?? { reason: 'model_compact hard pressure' }
        })
      }
      const result = await this.transitionWindow(input, availableTokens)
      if (result) return result
      return {
        ...current,
        triggered: true,
        compacted: false,
        replacedTokens: 0,
        notice: '[context window: transition deferred (pending interactions or concurrent changes); retrying without summarizing]'
      }
    }

    // Soft pressure: warn through the dedup budget notice only.
    if (state) {
      const notice = this.deps.budget!.thresholdNotice(state, {
        estimatedInputTokens: estimatedInput,
        outputReserveTokens: outputReserve,
        actionHint: mode === 'model_compact' ? 'compact_context' : 'new_context'
      })
      if (notice.notice) {
        await this.deps.stateRestore?.persist(input.threadId, 'threshold-notice')
        return {
          ...current,
          triggered: true,
          compacted: false,
          replacedTokens: 0,
          notice: notice.notice
        }
      }
    }
    return { ...current, triggered: false, compacted: false, replacedTokens: 0 }
  }

  private async transitionWindow(input: CompactIfNeededInput, availableTokens: number): Promise<HistoryCompactionOutcome | null> {
    if (!this.deps.transition) return null
    // Idempotency is per WINDOW: retrying the same crossing replays, but a
    // new transition in the same turn (after the first one committed) must
    // commit its own boundary instead of replaying the previous operation.
    const windowId = this.deps.window?.(input.threadId)?.windowId ?? 'win-0'
    const result = await this.deps.transition.transition({
      threadId: input.threadId,
      turnId: input.turnId,
      reason: input.force !== undefined ? 'overflow' : 'pressure',
      operationId: input.force
        ? `overflow_${input.threadId}_${input.turnId}_${windowId}`
        : `pressure_${input.threadId}_${input.turnId}_${windowId}`,
      model: input.model,
      signal: input.signal
    })
    if (result.status !== 'committed') return null
    const noticeTokens = Math.ceil((result.notice?.length ?? 0) / 4)
    const { history, windowAnchor } = await this.loadExecutableHistory(input, availableTokens - noticeTokens)
    return {
      history,
      ...(windowAnchor ? { windowAnchor } : {}),
      triggered: true,
      compacted: true,
      replacedTokens: 0,
      notice: result.notice,
      windowTransition: { windowId: result.windowId, windowSeq: result.windowSeq, itemId: result.itemId }
    }
  }
}
