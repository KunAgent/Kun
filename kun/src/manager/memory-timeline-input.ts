import { z } from 'zod'
import { MemoryTimelineRequest } from '../contracts/memory-timeline.js'

const scopePath = z.string().max(4096).refine(path => Boolean(path.trim()) && !path.includes('\0'))

// Only host scope paths cross the wire. Agent access and derived project identities are not inputs.
export const MemoryTimelineInput = z.object({
  id: z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,127}$/u),
  request: MemoryTimelineRequest,
  access: z.object({ workspace: scopePath.optional(), project: scopePath.optional() }).strict()
}).strict()
