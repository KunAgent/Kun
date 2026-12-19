import { z } from 'zod'
import { utf8PrefixWithinBytes } from '../shared/utf8-text-blocks.js'
import { ApprovalChoiceSchema, ApprovalPermissionOptionSchema } from './approval-choice.js'

export const ApprovalActionKindSchema = z.enum([
  'command',
  'file',
  'network',
  'mcp',
  'external-effect',
  'unknown'
])
export type ApprovalActionKind = z.infer<typeof ApprovalActionKindSchema>

const ApprovalTargetKindSchema = z.enum(['command', 'file', 'url', 'mcp', 'recipient', 'resource'])

// Leave room for other critical fields in the reviewer's 16 KiB input budget.
export function approvalTargetByteLimit(kind: z.infer<typeof ApprovalTargetKindSchema>): number {
  return kind === 'command' ? 8 * 1024 : 2_048
}

export const ApprovalActionTargetSchema = z.object({
  kind: ApprovalTargetKindSchema,
  value: z.string().min(1)
}).strict().refine(({ kind, value }) =>
  utf8PrefixWithinBytes(value, 0, approvalTargetByteLimit(kind)).end === value.length,
  { path: ['value'], message: 'Approval target exceeds its UTF-8 byte limit' }
)
export type ApprovalActionTarget = z.infer<typeof ApprovalActionTargetSchema>

/**
 * Bounded, host-authored data that is safe to persist and send to the
 * automatic reviewer. The runtime constructs this object; callers cannot
 * provide credentials or an unbounded transcript through it.
 */
export const ApprovalActionEnvelopeSchema = z.object({
  version: z.literal(1),
  kind: ApprovalActionKindSchema,
  toolName: z.string().min(1).max(256),
  providerId: z.string().min(1).max(256).optional(),
  providerKind: z.enum([
    'built-in',
    'mcp',
    'web',
    'skill',
    'memory',
    'gui',
    'delegation',
    'image',
    'audio',
    'video',
    'extension'
  ]).optional(),
  toolKind: z.enum(['tool_call', 'command_execution', 'file_change']).optional(),
  effects: z.object({
    network: z.boolean(),
    externalWrite: z.boolean(),
    processExecution: z.boolean(),
    guiAutomation: z.boolean()
  }).strict(),
  arguments: z.record(z.string(), z.unknown()),
  workspace: z.string().min(1).max(4_096),
  cwd: z.string().min(1).max(4_096).optional(),
  targets: z.array(ApprovalActionTargetSchema).max(16),
  reason: z.string().min(1).max(2_048),
  permissionOptions: z.array(ApprovalPermissionOptionSchema).max(32).optional(),
  /**
   * The action may only be authorized by a human. Full-access auto-allow,
   * configured hooks, and the automatic agent reviewer must not decide it
   * (for example promoting content into a standing user directive).
   */
  requiresUserDecision: z.boolean().optional(),
  /**
   * Who may resolve this request. 'user' is equivalent to requiresUserDecision:
   * the approval always waits for the human queue — auto policy and the agent
   * reviewer are skipped. ADE uses it for worker permission escalation, where
   * only the user may widen a worker's ceiling above the manager's authority.
   */
  reviewerRequirement: z.literal('user').optional()
}).strict()
export type ApprovalActionEnvelope = z.infer<typeof ApprovalActionEnvelopeSchema>

export const ApprovalReviewDecisionSchema = z.object({
  decision: z.enum(['allow', 'deny']),
  riskLevel: z.enum(['low', 'medium', 'high', 'critical']),
  rationale: z.string().trim().min(1).max(2_048)
}).strict()
export type ApprovalReviewDecision = z.infer<typeof ApprovalReviewDecisionSchema>

export const ApprovalReviewTerminalStatusSchema = z.enum([
  'approved',
  'denied',
  'timed-out',
  'failed-closed',
  'aborted'
])
export type ApprovalReviewTerminalStatus = z.infer<typeof ApprovalReviewTerminalStatusSchema>

export const ApprovalDecisionRequest = z.object({
  decision: z.enum(['allow', 'deny']),
  choice: ApprovalChoiceSchema.optional(),
  /** Optional human-readable reason stored alongside the resolution. */
  reason: z.string().trim().max(4096).optional().transform((value) => value || undefined)
})
export type ApprovalDecisionRequest = z.infer<typeof ApprovalDecisionRequest>

export const ApprovalDecisionResponse = z.object({
  approvalId: z.string().min(1),
  decision: z.enum(['allow', 'deny']),
  status: z.enum(['allowed', 'denied', 'expired']),
  alreadyResolved: z.boolean().optional()
})
export type ApprovalDecisionResponse = z.infer<typeof ApprovalDecisionResponse>
