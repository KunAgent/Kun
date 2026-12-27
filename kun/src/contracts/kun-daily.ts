import { z } from 'zod'

// No task mutation contract: the personal assistant owns the queue. The only
// user decision is the standing automation policy for this particular checkout.
export const DailyPolicyRequest = z.object({
  roomId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/),
  scope: z.string().regex(/^[0-9a-f]{64}$/),
  revision: z.number().int().min(-1),
  mode: z.enum(['observe', 'repair', 'paused'])
}).strict()
export type DailyPolicy = z.infer<typeof DailyPolicyRequest>
export const dailyConsentSubject = (p: DailyPolicy) =>
  `kun-daily-v1:${JSON.stringify([p.roomId, p.scope, p.revision, p.mode])}`

export type DailyRule = 'conflict' | 'json' | 'focused' | 'nan' | 'duplicateCase'
export type DailyPhase = 'queued' | 'working' | 'checking' | 'retry' | 'blocked' | 'verified'
export type DailyBlock = 'permission' | 'manual' | 'modified' | 'failed' | 'budget'
export type DailyEvent = { at: string; kind: DailyPhase | 'found' | 'carried' | 'changed'; attempt: number; reason?: DailyBlock }
export type DailyItem = {
  id: string; rule: DailyRule; path: string; line: number; count: number
  phase: DailyPhase; attempts: number; events: DailyEvent[]; block?: DailyBlock
}
export type DailyView = {
  roomId: string; scope: string; revision: number; day: string; project: string; workspace?: string
  mode: DailyPolicy['mode']; canRepair: boolean; items: DailyItem[]
  status: 'unconnected' | 'unavailable' | 'disabled' | 'paused' | 'pending' | 'scanning' | 'ready' | 'deferred'
  lastCheck?: string; nextCheck?: string; inspected: number
}
