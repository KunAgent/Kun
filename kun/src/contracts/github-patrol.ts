import { z } from 'zod'

export const KUN_PATROL_AGENT = 'agent-default-kun'
export const PatrolRepository = z.string().max(140).regex(/^[a-z\d][a-z\d-]{0,38}\/[a-z\d_.-]{1,100}$/i)
  .refine(value => !['.', '..'].includes(value.split('/')[1]))
export const PATROL_MINUTES = { quarterHour: 15, halfHour: 30, hour: 60 } as const
export function patrolMinutes(every: string): number | undefined {
  return Object.hasOwn(PATROL_MINUTES, every) ? PATROL_MINUTES[every as keyof typeof PATROL_MINUTES] : undefined
}
export const PatrolSchedule = z.object({
  every: z.enum(['day', 'weekday', 'week', 'quarterHour', 'halfHour', 'hour']),
  time: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/),
  timeZone: z.string().min(1).max(100).refine(zone => {
    try { new Intl.DateTimeFormat('en', { timeZone: zone }); return true } catch { return false }
  }),
  weekday: z.number().int().min(0).max(6).optional()
}).strict().refine(value => value.every === 'week' ? value.weekday !== undefined : value.weekday === undefined)
export const PatrolConfig = z.object({ repository: PatrolRepository, check: z.enum(['issues', 'ci']), schedule: PatrolSchedule }).strict()
export type PatrolConfig = z.infer<typeof PatrolConfig>
export type PatrolSchedule = z.infer<typeof PatrolSchedule>
export type PatrolEventData = { key: string; number: number; title: string; url: string }
export type Patrol = PatrolConfig & {
  id: string; roomId: string; agentId: string; memberId: string; status: 'proposed' | 'active' | 'paused' | 'dismissed';
  repositoryId?: number; startedAt?: number; watermark?: number; nextAt?: string;
  last?: PatrolResult; history?: PatrolResult[]; incidentAt?: string
}
export type PatrolResult = {
  at: string; status: 'quiet' | 'new' | 'permission' | 'connection' | 'network' | 'query'; count?: number
}
export type PatrolEvent = PatrolEventData & {
  id: string; roomId: string; agentId: string; repository: string; repositoryId: number; check: PatrolConfig['check'];
  patrolId: string; status: 'new' | 'ignored' | 'handed_off'; linkId?: string
}
export type PatrolEntry = Patrol & { revision: number }
