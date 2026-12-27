import { z } from 'zod'
import { ProviderQuotaTargetIdSchema } from './provider-quota.js'

export const quotaStrategies = ['fixed', 'remaining', 'reset', 'least-used', 'same-agent'] as const
export type QuotaStrategy = typeof quotaStrategies[number]
const id = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,191}$/)
const time = z.number().int().nonnegative().safe()
export const QuotaTargetSchema = z.object({
  harnessId: z.enum(['kun', 'claude-code', 'codex', 'cursor', 'devin', 'grok']),
  providerId: ProviderQuotaTargetIdSchema,
  accountId: ProviderQuotaTargetIdSchema.optional(),
  credentialMode: z.enum(['native-login', 'provider']),
  model: z.string().trim().min(1).max(512),
  preset: z.string().max(128).optional()
}).strict()
export type QuotaTarget = z.infer<typeof QuotaTargetSchema>
export const HealthSchema = z.object({
  version: z.string().uuid().optional(), running: z.number().int().nonnegative(), reserved: z.boolean(),
  confidence: z.enum(['live', 'cached', 'unknown']), left: z.number().min(0).max(100).optional(),
  observedAt: time.optional(), resetsAt: time.optional(), cooldownUntil: time.optional(), lastSuccess: time.optional(),
  reason: z.enum(['auth', 'network', 'quota', 'unverified']).optional()
}).strict()
export type AccountHealth = z.infer<typeof HealthSchema>
export const QuotaJobSchema = z.object({ threadId: id, turnId: id, status: z.enum(['waiting', 'ready', 'review']),
  nextCheck: time, createdAt: time }).strict()
export type QuotaJob = z.infer<typeof QuotaJobSchema>
export const MergeRevisionSchema = z.string().regex(/^[a-f0-9]{64}$/)
export const MergeAttentionCommandSchema = z.object({
  action: z.enum(['dismiss', 'restore']), threadId: id,
  revisions: z.array(MergeRevisionSchema).min(1).max(10_000)
}).strict()
export type MergeAttentionCommand = z.infer<typeof MergeAttentionCommandSchema>
export const AttentionSnapshotSchema = z.object({
  jobs: z.array(QuotaJobSchema), exhausted: z.array(z.object({ threadId: id, turnId: id })),
  approvals: z.array(z.string()), questions: z.array(z.string()),
  merges: z.array(z.object({ threadId: z.string(), workspaceId: z.string(), revision: MergeRevisionSchema.optional() }))
}).strict()
export type AttentionSnapshot = z.infer<typeof AttentionSnapshotSchema>
const source = { threadId: id, turnId: id }
export const QuotaCommandSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('health'), threadId: id, target: QuotaTargetSchema, probe: z.enum(['peek', 'read', 'refresh']) }).strict(),
  z.object({ action: z.literal('reserve'), ...source, target: QuotaTargetSchema, version: z.string().uuid() }).strict(),
  z.object({ action: z.literal('release'), lease: z.string().uuid() }).strict(),
  z.object({ action: z.literal('watch'), ...source, target: QuotaTargetSchema, version: z.string().uuid() }).strict(),
  z.object({ action: z.literal('dismiss'), ...source }).strict()
])
export type QuotaCommand = z.infer<typeof QuotaCommandSchema>

const quotaCode = /^(?:insufficient_quota|quota_(?:exhausted|exceeded)|quotaExceeded|account_quota_exceeded|exceeded_current_quota|usage_limit_(?:reached|exceeded)|billing_hard_limit|hard_limit_exceeded)$/i
const explicitLimit = /\b(?:hit|reached|exceeded) (?:your |the )?(?:current )?(?:usage limit|plan limit|quota)\b|\b(?:usage limit|plan limit|quota) (?:has been |is )?(?:reached|exceeded|exhausted)\b|(?:额度|套餐|用量)(?:已|已经)?(?:用尽|耗尽|用完|超限|达到上限)/iu

export function isQuotaFailure(code: string, message: string,
  failure?: { requestState?: string; model?: string; providerId?: string; category?: string; providerCode?: string; reason?: string },
  harnessId?: string, turn?: { model: string; providerId: string }) {
  if (/interrupt|abort|cancel|orphaned|lease_expired|rate.limit|throttl|^extension_|^tool_/i.test(code)) return false
  if (failure) {
    if (failure.requestState !== 'provider_responded' || (turn && failure.model && failure.model !== turn.model) ||
        (turn && failure.providerId && turn.providerId && failure.providerId !== turn.providerId)) return false
    if (failure.reason) return failure.reason === 'quota' || failure.reason === 'credit'
    if (failure.category && !['unknown', 'quota'].includes(failure.category)) return false
    return failure.category === 'quota' || quotaCode.test(failure.providerCode ?? '')
  }
  // Native agents sometimes expose only the terminal message. Do not parse
  // tool results, assistant text, arbitrary response bodies, or generic 429s.
  if (/context|token.limit|throttl|rate.limit|too many requests|频率|限流|上下文|interrupt|abort|cancel|disk quota|storage quota/i.test(`${code} ${message}`)) return false
  if (quotaCode.test(code) || explicitLimit.test(message)) return true
  if (harnessId === 'claude-code' && /\bhit your (?:session |weekly )?limit\b.{0,32}\bresets?\b/i.test(message)) return true
  return /\b(?:usage_limit_reached|insufficient_quota|quota_exhausted)\b/i.test(message)
}
