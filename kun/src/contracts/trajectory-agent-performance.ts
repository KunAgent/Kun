import { z } from 'zod'

const duration = z.number().int().nonnegative().nullable()

/** No prompts, tool payloads, or free-form errors cross the diagnostics boundary. */
export const AgentPerformanceSchema = z.object({
  partial: z.boolean(),
  runs: z.array(z.object({
    turnId: z.string().min(1),
    harnessId: z.string().min(1),
    startedAt: z.number().nullable(),
    status: z.enum(['running', 'completed', 'failed', 'aborted']),
    failureCode: z.string().nullable(),
    // Optional runtime-local evidence; absent after restart or eviction.
    poolState: z.enum(['new', 'reused']).optional(),
    acquireMs: duration.optional(),
    startupMs: duration,
    firstTextMs: duration,
    toolWaitMs: duration,
    totalMs: duration,
    session: z.enum(['portable', 'resumed', 'rebased']).nullable(),
    recovery: z.enum(['restart', 'fallback', 'retry', 'continuationFailed', 'recreated', 'recreationFailed']).nullable(),
    recoveryStage: z.string().nullable()
  }))
})
export type AgentPerformance = z.infer<typeof AgentPerformanceSchema>
export type AgentPerformanceRun = AgentPerformance['runs'][number]
