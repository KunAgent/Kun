import { z } from 'zod'
import { TurnReasoningEffortSchema } from './turn-reasoning.js'
import { HarnessIdSchema, type HarnessDefinition } from './harness.js'

// A stored ID is only a reference. Never infer access to native credentials from transport alone.
export function memoryNativeAdapter(d: Pick<HarnessDefinition, 'id' | 'transport' | 'builtin' | 'derivedFrom' | 'extension' | 'availability' | 'credentialModes'>) {
  if (!d.builtin || d.extension || d.derivedFrom || d.availability === 'retired' || !d.credentialModes.includes('native-login')) return undefined
  if (d.transport === 'codex-app-server' && d.id === 'codex') return 'responses'
  if (d.transport === 'agent-sdk' && d.id === 'claude-code') return 'claude-sdk'
  return undefined
}

// Never serialize credentials, arbitrary endpoints or a whole chat/Agent session here.
const id = z.string().trim().min(1).max(128)
const model = z.string().trim().min(1).max(512)
const effort = TurnReasoningEffortSchema.exclude(['ultra', 'ultracode', 'kun-ultra', 'persistent'])
const serviceTier = z.enum(['priority', 'ultrafast']).optional()
export const MemoryExtractionTargetSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('provider'), providerId: id, accountId: id, model,
    /** Picker provenance only. Dispatch always pins the exact HTTP provider and account. */
    sourceHarnessId: HarnessIdSchema.optional(),
    reasoningEffort: effort.optional(), serviceTier
  }).strict(),
  z.object({
    kind: z.literal('harness'), harnessId: HarnessIdSchema,
    /** Omitted for system login. Named Claude logins use the harness account ID. */
    accountId: id.optional(), model, reasoningEffort: effort.exclude(['off']).optional(), serviceTier
  }).strict()
]).superRefine((target, ctx) => {
  if (target.kind !== 'harness') return
  if (target.harnessId === 'codex' && target.accountId !== undefined) {
    ctx.addIssue({ code: 'custom', message: 'Codex extraction requires the system subscription' })
  }
  if (target.harnessId === 'claude-code' && (target.serviceTier || target.accountId === 'default')) {
    ctx.addIssue({ code: 'custom', message: 'Invalid Claude Code extraction route' })
  }
})
export type MemoryExtractionTarget = z.infer<typeof MemoryExtractionTargetSchema>
export type MemoryExtractionHarnessTarget = Extract<MemoryExtractionTarget, { kind: 'harness' }>

/** Replace the complete selection atomically; `auto` never retains stale account fields. */
export const MemoryExtractionSettingsSchema = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('auto') }).strict(),
  z.object({ mode: z.literal('custom'), primary: MemoryExtractionTargetSchema,
    fallback: MemoryExtractionTargetSchema.optional() }).strict()
])
export type MemoryExtractionSettings = z.infer<typeof MemoryExtractionSettingsSchema>
