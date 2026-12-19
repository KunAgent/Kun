import { z } from 'zod'
import { HarnessCredentialModeSchema, HarnessIdSchema } from './harness.js'

/**
 * External coding Agents that may join conversations. Their native tools are
 * gated by an engine sandbox or permission mode that Kun can force read-only;
 * engines without such a gate stay Code-task only.
 */
export const CONVERSATION_HARNESS_IDS = ['claude-code', 'codex', 'opencode', 'codemaker', 'deveco-code'] as const
export const ConversationHarnessIdSchema = z.enum(CONVERSATION_HARNESS_IDS)
export type ConversationHarnessId = z.infer<typeof ConversationHarnessIdSchema>

export function isBuiltinConversationHarnessId(id: string): id is ConversationHarnessId {
  return (CONVERSATION_HARNESS_IDS as readonly string[]).includes(id)
}

/** User-defined ACP Agents derived from a vetted builtin conversation engine inherit its permission gate. */
export function isDerivedConversationHarness(definition: { id: string; derivedFrom?: string } | undefined): boolean {
  return Boolean(definition && !isBuiltinConversationHarnessId(definition.id) &&
    definition.derivedFrom && isBuiltinConversationHarnessId(definition.derivedFrom))
}

export function isConversationHarnessDefinition(definition: { id: string; derivedFrom?: string } | undefined): boolean {
  return Boolean(definition && (isBuiltinConversationHarnessId(definition.id) || isDerivedConversationHarness(definition)))
}

/**
 * Who runs an Agent identity's turns. Absent means Kun's own loop; `harness`
 * pins one external engine route, validated by the same catalog as Code tasks.
 */
export const AgentExecutorSchema = z.object({
  kind: z.literal('harness'),
  harnessId: HarnessIdSchema,
  credentialMode: HarnessCredentialModeSchema,
  model: z.string().min(1).max(256),
  providerId: z.string().min(1).max(256).optional(),
  accountId: z.string().min(1).max(256).optional()
}).strict()
export type AgentExecutor = z.infer<typeof AgentExecutorSchema>

/** The fixed engine route; the model may change without creating a new identity. */
export function agentExecutorRouteKey(executor: AgentExecutor): string {
  return JSON.stringify([executor.harnessId, executor.credentialMode, executor.providerId ?? '', executor.accountId ?? ''])
}

/** Only private chats and read-only discussion may run on an engine-native gate. */
export function isConversationalRoomEngine(kind: string, harnessId: string, derivedFrom?: string): boolean {
  return (kind === 'conversation' || kind === 'discussion') &&
    isConversationHarnessDefinition({ id: harnessId, derivedFrom })
}
