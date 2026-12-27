import { z } from 'zod'

export const UltraAssessment = z.object({
  intent: z.enum(['conversation', 'explanation', 'investigation', 'implementation', 'architecture', 'review', 'mixed', 'unknown']),
  complexity: z.enum(['trivial', 'small', 'medium', 'large']),
  uncertainty: z.enum(['low', 'medium', 'high']),
  strategy: z.enum(['direct', 'explore', 'parallel_research', 'parallel_implementation']),
  risk: z.enum(['low', 'medium', 'high']).optional(),
  confidence: z.number().min(0).max(1).optional()
}).strict()
export type UltraAssessment = z.infer<typeof UltraAssessment>

// Scopes are repository-relative hints, never file grants or shell patterns.
export function scopePath(value: string): string | undefined {
  const path = value.normalize('NFKC').trim().replace(/\\/g, '/').replace(/^(?:\.\/)+/, '').replace(/\/+$/, '')
  if (!path || path.length > 256 || /[\p{Cc}\p{Cf}:*?"<>|]/u.test(path) ||
      path.split('/').some(part => !part || part === '.' || part === '..' || part.trim() !== part)) return
  return path
}

export const UltraResearchTask = z.object({
  title: z.string().trim().min(1).max(64),
  scope: z.array(z.string().trim().min(1).max(256)).min(1).max(6),
  acceptance: z.string().trim().min(1).max(400)
}).strict()
export type UltraResearchTask = z.infer<typeof UltraResearchTask>

export const UltraPlan = UltraAssessment.extend({ tasks: z.array(UltraResearchTask).max(6) })
export type UltraPlan = z.infer<typeof UltraPlan>

export const UltraEvent = z.enum(['turn_started', 'context_ready', 'plan_submitted', 'user_steered', 'scope_expanded',
  'investigation_completed', 'verification_failed', 'worker_completed', 'before_completion'])
export type UltraEvent = z.infer<typeof UltraEvent>

/** Safe, bounded projection shared by the live renderer and replay. No task text or tool arguments. */
export const UltraRunDetails = z.object({
  version: z.literal(2),
  assessment: UltraAssessment.optional(),
  events: z.array(UltraEvent).max(12).optional(),
  batches: z.number().int().nonnegative().optional()
})
export type UltraRunDetails = z.infer<typeof UltraRunDetails>
