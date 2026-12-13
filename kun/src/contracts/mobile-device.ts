import { z } from 'zod'

const text = z.string().trim().min(1).max(160).regex(/^[^\p{Cc}\p{Cf}]+$/u)
export const MobileStep = z.strictObject({
  action: z.enum(['snapshot', 'tap', 'wait']),
  source: z.enum(['tree', 'ocr']).default('tree'),
  target: text.optional(), row: z.int().nonnegative().optional(),
  expect: text.optional(), gone: z.boolean().optional()
}).refine(step => (step.action !== 'tap' || !!step.target) && (step.action === 'snapshot' || !!step.expect))
export const MobileRequest = z.strictObject({
  kind: z.literal('mobile'), requestId: z.uuid(), issuedAt: z.iso.datetime(),
  threadId: z.string().min(1).max(256), step: MobileStep
})
