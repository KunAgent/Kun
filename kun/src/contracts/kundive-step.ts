import { z } from 'zod'

export const KUNDIVE_STEP_TIMEOUT_MS = 30_000
export const KUNDIVE_IMAGE_BYTES = 1024 * 1024

const identifier = (max: number) => z.string().min(1).max(max).refine((value) => value === value.trim())
const content = z.string().min(1).refine((text) => Boolean(text.trim()))

/** Internal Main → Runtime only. Never union this with ModelUtilityRequestSchema. */
export const KundiveStepRequestSchema = z.object({
  purpose: z.literal('kundive-step'),
  providerId: identifier(128),
  accountId: identifier(128),
  revision: z.number().int().nonnegative(),
  metadataRevision: z.number().int().nonnegative().optional(),
  model: identifier(512),
  messages: z.tuple([
    z.object({ role: z.literal('system'), content }).strict(),
    z.object({ role: z.literal('user'), content }).strict()
  ]),
  image: z.object({
    mimeType: z.literal('image/jpeg'),
    data: z.string().min(1).max(4 * Math.ceil(KUNDIVE_IMAGE_BYTES / 3))
  }).strict().optional(),
  timeoutMs: z.literal(KUNDIVE_STEP_TIMEOUT_MS)
}).strict()
export type KundiveStepRequest = z.infer<typeof KundiveStepRequestSchema>
