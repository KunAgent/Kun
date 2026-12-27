import { z } from 'zod'
import { UserInputAnswerSchema } from '../../contracts/items.js'
const Id = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/)
export const ApprovalParamSchemas = {
  'approval.list': z
    .object({ threadId: Id.optional(), agentId: Id.optional(), notificationEventId: Id.optional() })
    .strict().refine(p => !p.notificationEventId || (!!p.threadId && !p.agentId)),
  'approval.prepare': z.object({ approvalId: Id }).strict(),
  'approval.resolve': z
    .object({
      approvalId: Id,
      challenge: z.string().max(256),
      decision: z.enum(['allow', 'deny']),
      choice: z.unknown().optional()
    })
    .strict(),
  'input.resolve': z
    .object({ inputId: Id, answers: z.array(UserInputAnswerSchema).max(20),
      notification: z.object({ eventId: Id, threadId: Id, itemId: Id, turnId: Id }).strict().optional() })
    .strict()
} as const
