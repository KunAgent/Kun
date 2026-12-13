import { z } from 'zod'

/** Shared request enum kept independent of turn/item schemas to avoid cycles. */
export const TurnReasoningEffortSchema = z.enum([
  'auto',
  'off',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
  'persistent',
  'ultra',
  'ultracode',
  'kun-ultra'
])
export type TurnReasoningEffort = z.infer<typeof TurnReasoningEffortSchema>

/** These two selections require the agent runtime that implements them. */
export function nativeReasoningHarness(effort: TurnReasoningEffort | undefined): 'codex' | 'claude-code' | undefined {
  if (effort === 'ultra') return 'codex'
  if (effort === 'ultracode') return 'claude-code'
  return undefined
}
