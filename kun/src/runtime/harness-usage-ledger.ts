import type { RuntimeEventDraft } from '../services/runtime-event-recorder.js'
import type { UsageService } from '../services/usage-service.js'
import type { UsageSnapshot } from '../contracts/usage.js'
import type { HarnessTransport } from '../contracts/harness.js'
import { diffUsage, hasUsage } from '../domain/usage.js'
import { collectSessionEventsOfKind } from '../adapters/session-event-query.js'
import type { SessionStore } from '../ports/session-store.js'

/**
 * How a transport reports usage on its `usage` drafts.
 * - `increment`: each draft is new consumption (one model call, one SDK
 *   query, one ACP prompt result). Drafts are summed.
 * - `turn-snapshot`: each draft is the running total of the current turn;
 *   only the growth since the previous draft of the same turn is counted.
 */
export type HarnessUsageMode = 'increment' | 'turn-snapshot'

export const HARNESS_USAGE_MODES: Readonly<Record<HarnessTransport, HarnessUsageMode>> = {
  'native-loop': 'increment',
  // Result `usage` covers one query's main loop; cost is converted to an
  // increment in sdk-session-cost.ts because `total_cost_usd` is cumulative.
  'agent-sdk': 'increment',
  'antigravity-cli': 'increment',
  // @cursor/sdk: "Per-turn token usage, emitted once at turn end".
  'cursor-sdk': 'turn-snapshot',
  acp: 'increment',
  'codex-app-server': 'increment',
  'pi-rpc': 'increment',
  terminal: 'increment',
  application: 'increment'
}

type Recorder = { record(draft: RuntimeEventDraft): unknown; clearThread?(threadId: string): void }
type UsageDraft = Extract<RuntimeEventDraft, { kind: 'usage' }>

const CHECKPOINT_THREAD_LIMIT = 256

/**
 * Kun's usage ledger stores every `usage` event as the thread-cumulative
 * snapshot (the native loop routes each response through
 * `UsageService.record`, and the usage index diffs consecutive rows of a
 * thread). External agents report per-call or per-turn numbers, so recording
 * them raw made later turns look like shrinking totals: they were clamped to
 * ~0 tokens, cache exceeded input (100% hit), and `turns` stayed 0.
 *
 * This wraps the recorder handed to a delegated runtime: each usage draft is
 * converted to its increment, folded into the shared ledger, and recorded as
 * the cumulative snapshot tagged `source: 'harness-reported'` + `harnessId`.
 * Every other draft passes through untouched.
 */
export function withHarnessUsageLedger<R extends Recorder>(
  events: R,
  deps: { usage: UsageService; mode: HarnessUsageMode; harnessId?: string; sessionStore?: SessionStore }
): R {
  const checkpoints = new Map<string, { turnId?: string; seq: number; scopes: Map<string, UsageSnapshot | true> }>()
  const tails = new Map<string, Promise<unknown>>()
  const checkpointKey = (draft: Pick<UsageDraft, 'harnessId' | 'providerId' | 'accountId' | 'usageCheckpoint'>) => JSON.stringify([
    draft.harnessId ?? deps.harnessId, draft.providerId, draft.accountId,
    draft.usageCheckpoint?.mode, draft.usageCheckpoint?.id
  ])
  const persist = (draft: UsageDraft, delta: UsageSnapshot | undefined, countRequest = true): unknown => {
    if (!delta || !hasUsage(delta)) return undefined
    const cumulative = deps.usage.record(draft.threadId, delta, undefined, draft.turnId, countRequest)
    const harnessId = draft.harnessId ?? deps.harnessId
    return events.record({
      ...draft,
      source: draft.source ?? 'harness-reported',
      ...(harnessId ? { harnessId } : {}),
      usage: cumulative
    } as RuntimeEventDraft)
  }
  const record = (draft: RuntimeEventDraft): unknown => {
    if (draft.kind !== 'usage' || draft.source === 'harness-gateway') return events.record(draft)
    if (!draft.usageCheckpoint && deps.mode === 'turn-snapshot' && draft.turnId) {
      draft = { ...draft, usageCheckpoint: { mode: 'response-snapshot', id: draft.turnId, counters: draft.usage } }
    }
    const checkpoint = draft.usageCheckpoint
    if (!checkpoint) return deps.mode === 'increment' ? persist(draft, draft.usage) : undefined
    const threadId = draft.threadId
    const pending = (tails.get(threadId) ?? Promise.resolve()).catch(() => undefined).then(async () => {
      const cached = checkpoints.get(threadId)
      const state = cached ?? { seq: 0, scopes: new Map<string, UsageSnapshot | true>() }
      if (deps.sessionStore && (!cached || state.turnId !== draft.turnId)) {
        const history = deps.sessionStore.loadUsageCheckpoints
          ? await deps.sessionStore.loadUsageCheckpoints(threadId, state.seq)
          : await collectSessionEventsOfKind(deps.sessionStore, threadId, 'usage', state.seq)
        for (const event of history) {
          state.seq = Math.max(event.seq, state.seq)
          const entry = event.usageCheckpoint
          if (!entry) continue
          const key = checkpointKey(event)
          const previous = state.scopes.get(key)
          if (entry.mode === 'increment') state.scopes.set(key, true)
          else if (!previous || (previous !== true && !countersRegressed(entry.counters, previous))) {
            state.scopes.set(key, entry.counters)
          }
        }
        const latest = history.at(-1)?.usage
        if (latest && (latest.totalTokens > deps.usage.forThread(threadId).totalTokens ||
          latest.turns > deps.usage.forThread(threadId).turns)) deps.usage.seedThread(threadId, latest)
      }
      state.turnId = draft.turnId
      checkpoints.delete(threadId)
      if (checkpoints.size >= CHECKPOINT_THREAD_LIMIT) checkpoints.delete(checkpoints.keys().next().value!)
      checkpoints.set(threadId, state)
      const key = checkpointKey(draft)
      const previous = state.scopes.get(key)
      let delta = draft.usage
      if (checkpoint.mode === 'increment') {
        if (previous) return
      } else if (previous && previous !== true) {
        if (countersRegressed(checkpoint.counters, previous)) return
        delta = diffUsage(checkpoint.counters, previous)
        if (checkpoint.mode === 'response-snapshot') delta.turns = 0
      } else if (checkpoint.mode === 'response-snapshot') {
        delta = checkpoint.counters
      }
      // The first session report uses only the latest call: a resumed native
      // session can include consumption from before it was bound to Kun.
      if (!hasUsage(delta)) return
      const before = deps.usage.forThread(threadId)
      try {
        const event = await persist(draft, delta, checkpoint.mode !== 'response-snapshot' || !previous)
        if (event && typeof event === 'object' && 'seq' in event && typeof event.seq === 'number') state.seq = event.seq
      } catch (error) {
        // Reconcile an uncertain append with the canonical log before retrying.
        deps.usage.seedThread(threadId, before)
        checkpoints.delete(threadId)
        throw error
      }
      state.scopes.set(key, checkpoint.mode === 'increment' ? true : checkpoint.counters)
    }).finally(() => {
      if (tails.get(threadId) === pending) tails.delete(threadId)
    })
    tails.set(threadId, pending)
    return pending
  }
  return new Proxy(events, {
    get(target, property, receiver) {
      if (property === 'record') return record
      if (property === 'clearThread' && typeof target.clearThread === 'function') return (threadId: string) => {
        checkpoints.delete(threadId)
        target.clearThread!(threadId)
      }
      const value = Reflect.get(target, property, receiver) as unknown
      return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(target) : value
    }
  })
}

function countersRegressed(current: UsageSnapshot, previous: UsageSnapshot): boolean {
  // A smaller observation alone cannot establish a new accounting epoch.
  // That needs a new source id (e.g. a new Codex thread or response id).
  return current.totalTokens < previous.totalTokens ||
    current.promptTokens < previous.promptTokens ||
    current.completionTokens < previous.completionTokens ||
    (current.cacheHitTokens ?? 0) < (previous.cacheHitTokens ?? 0) ||
    (current.cacheWriteTokens ?? 0) < (previous.cacheWriteTokens ?? 0)
}
