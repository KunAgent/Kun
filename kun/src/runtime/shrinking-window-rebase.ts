/**
 * Shared shrinking-window rebase policy for delegated native sessions.
 *
 * When a thread stays on the same harness with `modelScope: 'session'` and
 * switches to an explicit model whose context window is strictly smaller than
 * the previous `sdk-managed` snapshot's window while occupancy is already at
 * or above 85% of the target window, switching `modelScope` to `'pinned'`
 * parks the larger-window session cleanly and starts a fresh native session
 * with Kun's deterministic handoff brief.
 */
import type { DelegatedSessionBindingStore } from './delegated-session-binding.js'
import type { DelegatedProviderKind } from './delegated-session-route.js'

export const SHRINKING_WINDOW_REBASE_RATIO = 0.85
const MAX_OBSERVED_MODEL_WINDOWS = 256
const DEFAULT_MODELS = new Set(['default', 'claude-default', 'auto'])

export type ContextOccupancyHint = {
  model?: string
  contextWindowTokens: number
  estimatedInputTokens: number
  contextManagement?: 'kun-managed' | 'sdk-managed'
}

function normalizeModelId(model: string | undefined): string {
  return (model ?? '')
    .trim()
    .toLowerCase()
    .replace(/^kun\/[^/]+\//u, '')
    .replace(/^models\//u, '')
}

function modelWindowKey(harnessId: string, model: string | undefined): string | undefined {
  const normalized = normalizeModelId(model)
  if (!normalized || DEFAULT_MODELS.has(normalized)) return undefined
  return `${harnessId.trim().toLowerCase()}\u0000${normalized}`
}

/** Bounded LRU-like map of live `(harnessId, model) -> contextWindowTokens`. */
export class ObservedModelWindows {
  private readonly entries = new Map<string, number>()

  observe(harnessId: string, model: string | undefined, windowTokens: number): void {
    const key = modelWindowKey(harnessId, model)
    if (!key || !Number.isFinite(windowTokens) || windowTokens <= 0) return
    if (this.entries.has(key)) {
      this.entries.delete(key)
    } else if (this.entries.size >= MAX_OBSERVED_MODEL_WINDOWS) {
      const oldest = this.entries.keys().next().value
      if (oldest !== undefined) this.entries.delete(oldest)
    }
    this.entries.set(key, Math.trunc(windowTokens))
  }

  get(harnessId: string, model: string | undefined): number | undefined {
    const key = modelWindowKey(harnessId, model)
    if (!key) return undefined
    const value = this.entries.get(key)
    return value && value > 0 ? value : undefined
  }
}

/** Static context window fallback for Claude Agent SDK models (live `modelUsage` always overrides). */
export function claudeModelContextWindowFallback(model: string | undefined): number | undefined {
  const normalized = normalizeModelId(model)
  if (!normalized || DEFAULT_MODELS.has(normalized)) return undefined
  if (/\[1m\]/u.test(normalized)) return 1_000_000
  if (/^claude-(?:opus|sonnet|haiku)-/u.test(normalized) || /^(?:opus|sonnet|haiku)$/u.test(normalized)) {
    return 200_000
  }
  return undefined
}

export async function shouldRebaseForShrinkingWindow(input: {
  threadId: string
  providerKind: DelegatedProviderKind
  providerId: string
  requestedModel: string | undefined
  targetWindow: number | undefined
  store: (Pick<DelegatedSessionBindingStore, 'load'> & Partial<Pick<DelegatedSessionBindingStore, 'peek'>>) | undefined
  loadLatestContextSnapshot?: () => Promise<ContextOccupancyHint | null | undefined>
}): Promise<boolean> {
  const requested = normalizeModelId(input.requestedModel)
  if (!requested || DEFAULT_MODELS.has(requested)) return false
  const targetWindow = typeof input.targetWindow === 'number' && Number.isFinite(input.targetWindow) && input.targetWindow > 0
    ? Math.trunc(input.targetWindow)
    : undefined
  if (!targetWindow || !input.store || !input.loadLatestContextSnapshot) return false
  const existing = input.store.peek
    ? await input.store.peek(input.threadId).catch(() => null)
    : await input.store.load(input.threadId).catch(() => null)
  if (!existing || existing.providerKind !== input.providerKind || existing.providerId !== input.providerId) {
    return false
  }
  const existingModel = normalizeModelId(existing.model)
  if (existingModel === requested) return false
  const snapshot = await input.loadLatestContextSnapshot().catch(() => null)
  if (!snapshot || snapshot.contextManagement !== 'sdk-managed') return false
  if (snapshot.model && normalizeModelId(snapshot.model) !== existingModel) return false
  return snapshot.contextWindowTokens > targetWindow &&
    snapshot.estimatedInputTokens >= Math.floor(targetWindow * SHRINKING_WINDOW_REBASE_RATIO)
}
