import type { TurnItem, UserTurnItem } from '../contracts/items.js'
import { userMessageTextWithComposerContexts } from '../domain/composer-context.js'
import { ContextEstimator } from '../loop/context-estimator.js'
import type { HandoffBudgets } from './handoff-types.js'

/** Transient target facts, never copied into the prompt, route identity or event. */
export type HandoffContext = {
  contextWindowTokens?: number
  instructionBlocks?: readonly string[]
  toolTokens?: number
  outputTokens?: number
  occupiedTokens?: number
}

const estimator = new ContextEstimator()
const MAX_BRIEF_BYTES = 48 * 1024

function tokens(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value) && value >= 0 ? Math.ceil(value) : fallback
}

export function handoffBudgets(
  context: HandoffContext | undefined,
  items: readonly TurnItem[],
  currentTurnId: string,
  overrides?: Partial<HandoffBudgets>,
  pending: readonly UserTurnItem[] = []
): Partial<HandoffBudgets> | undefined {
  const window = Math.floor(context?.contextWindowTokens ?? 0)
  if (!Number.isFinite(window) || window <= 0) return overrides
  // Failed native resume can carry undelivered requests into a fresh session.
  // Allow for sessionUserItem's preamble and per-message labels as well as the bodies.
  let prompt = pending.length ? 40 : 0
  for (const item of pending) prompt += estimator.estimateText(userMessageTextWithComposerContexts(item)) + 12
  for (const item of items) {
    if (item.kind === 'user_message' && item.turnId === currentTurnId) {
      // Charge the actual request, not displayText. It is sent separately, never clipped here.
      prompt += estimator.estimateText(userMessageTextWithComposerContexts(item))
    }
  }
  for (const block of context?.instructionBlocks ?? []) prompt += estimator.estimateText(block) + 2
  const tools = Math.max(tokens(context?.toolTokens, 0), Math.min(4096, Math.ceil(window / 8)))
  const output = tokens(context?.outputTokens, Math.min(8192, Math.ceil(window / 4)))
  // Reserve framing and a minimal history-tool pointer even when the user input alone
  // is too large. An empty brief would fall back to a much larger portable transcript.
  const free = window - prompt - tools - output - tokens(context?.occupiedTokens, 0) - 32
  // At most a third of the target window. 1.5 UTF-8 bytes/token is conservative
  // even for alternating single ASCII runs and two-byte characters (ContextEstimator).
  const available = Math.floor(Math.min(window / 3, free - 1) * 1.5)
  return {
    ...overrides,
    totalCap: Math.min(overrides?.totalCap ?? MAX_BRIEF_BYTES, MAX_BRIEF_BYTES,
      Math.max('read_thread_history'.length, available))
  }
}
